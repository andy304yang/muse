import { act, renderHook, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { useCloudConnection, validCloudAccess } from './useCloudConnection';

jest.mock('expo-secure-store',()=>({getItemAsync:jest.fn(),setItemAsync:jest.fn(async()=>{}),deleteItemAsync:jest.fn(async()=>{})}));
const access={url:'wss://cloud.example/ws/cloud',token:'a'.repeat(64),expires_at:Math.floor(Date.now()/1000)+3600};
class Socket {
 static OPEN=1; static instances:Socket[]=[];
 readyState=1;bufferedAmount=0;onopen:any;onmessage:any;onclose:any;onerror:any;
 sent:string[]=[];
 constructor(public url:string){Socket.instances.push(this);}
 send(s:string){this.sent.push(s);}
 close(){this.readyState=3;this.onclose?.({code:1000});}
}
beforeEach(()=>{
 Socket.instances=[];(global as any).WebSocket=Socket;
 jest.clearAllMocks();
 (SecureStore.getItemAsync as jest.Mock).mockImplementation(async(k:string)=>k==='jerry_cloud_access_v1'?JSON.stringify(access):'phone-existing-device');
});

test('cold start connects directly while Mac is offline and never sends cloud operations to Mac',async()=>{
 const local=jest.fn();const h=renderHook(()=>useCloudConnection(false,local));
 await waitFor(()=>expect(Socket.instances).toHaveLength(1));
 const ws=Socket.instances[0];expect(ws.url).toBe(access.url);
 act(()=>{ws.onopen();ws.onmessage({data:JSON.stringify({type:'cloud_ready',payload:{}})});});
 expect(h.result.current.connected).toBe(true);
 expect(JSON.parse(ws.sent[0])).toEqual({type:'auth',token:access.token});
 act(()=>h.result.current.send('cloud_desktop_control',{action:'takeover',request_id:'a'}));
 expect(JSON.parse(ws.sent[1]).type).toBe('cloud_desktop_control');
 expect(local).not.toHaveBeenCalled();
 h.unmount();
});

test('first enrollment uses existing paired channel and stores separate cloud access',async()=>{
 (SecureStore.getItemAsync as jest.Mock).mockImplementation(async(k:string)=>k==='jerry_cloud_access_v1'?null:'phone-existing-device');
 const local=jest.fn();const h=renderHook(()=>useCloudConnection(true,local));
 await waitFor(()=>expect(local).toHaveBeenCalledWith('cloud_access_request',{device_id:'phone-existing-device'}));
 expect(Socket.instances).toHaveLength(0);
 await act(async()=>h.result.current.onEnrollment({type:'cloud_access',id:'x',payload:access}));
 expect(SecureStore.setItemAsync).toHaveBeenCalledWith('jerry_cloud_access_v1',JSON.stringify(access));
 expect(Socket.instances).toHaveLength(1);h.unmount();
});

test('untrusted or expired configurations are not accepted',()=>{
 for(const value of [{...access,url:'ws://cloud.example/ws/cloud'},{...access,url:'wss://cloud.example/admin'}, {...access,expires_at:1}, {...access,token:'worker-secret'}]) expect(validCloudAccess(value)).toBe(false);
});

test('temporary rate limiting retains authorization and reconnects',async()=>{
 const h=renderHook(()=>useCloudConnection(false,jest.fn()));
 await waitFor(()=>expect(Socket.instances).toHaveLength(1));
 const ws=Socket.instances[0];
 act(()=>{ws.onopen();ws.onmessage({data:JSON.stringify({type:'cloud_ready',payload:{}})});});
 jest.useFakeTimers();
 act(()=>ws.onclose({code:1013}));
 expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();expect(h.result.current.configured).toBe(true);
 act(()=>jest.advanceTimersByTime(1000));expect(Socket.instances).toHaveLength(2);
 h.unmount();jest.useRealTimers();
});
