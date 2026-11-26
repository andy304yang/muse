import { act, renderHook } from '@testing-library/react-native';
import { useCloudChat } from './useCloudChat';
const snapshot = {ok:true,target:'cloud',configured:true,running:false,stopping:false,events:[],confirmations:[]};
function reply(h: ReturnType<typeof renderHook<ReturnType<typeof useCloudChat>, any>>, id: string, value: any) {
 act(()=>h.result.current.handleMessage({type:'cloud_chat_snapshot',payload:{request_id:id,index:0,total:1,data:JSON.stringify(value)}}));
}
beforeEach(()=>jest.useFakeTimers()); afterEach(()=>jest.useRealTimers());
test('cloud messages use cloud protocol only and clear draft only after acknowledged cloud response',()=>{
 const send=jest.fn(); const h=renderHook(()=>useCloudChat(send,true,false));
 act(()=>h.result.current.setDraft('云任务')); act(()=>h.result.current.request('send',{text:'云任务'}));
 expect(send).toHaveBeenCalledWith('cloud_chat_request',expect.objectContaining({action:'send',text:'云任务'}));
 expect(h.result.current.draft).toBe('云任务'); reply(h,send.mock.calls[0][1].request_id,snapshot); expect(h.result.current.draft).toBe('');
 expect(send.mock.calls.every(([type])=>type==='cloud_chat_request')).toBe(true);h.unmount();
});
test('uncertain sends reuse request id instead of duplicating the cloud task',()=>{
 const send=jest.fn();const h=renderHook(()=>useCloudChat(send,true,false));
 act(()=>h.result.current.request('send',{text:'task'})); const first=send.mock.calls[0][1].request_id;
 act(()=>jest.advanceTimersByTime(12000));act(()=>h.result.current.request('send',{text:'task'}));
 expect(send.mock.calls[1][1].request_id).toBe(first);h.unmount();
});
test('offline requests never fall back to the local execution channel',()=>{
 const send=jest.fn();const h=renderHook(()=>useCloudChat(send,false,true));act(()=>h.result.current.request('send',{text:'test'}));expect(send).not.toHaveBeenCalled();h.unmount();
});
test('only complete, matching chunked cloud snapshots replace state',()=>{
 const send=jest.fn();const h=renderHook(()=>useCloudChat(send,true,true));const id=send.mock.calls[0][1].request_id;const data=JSON.stringify(snapshot);
 act(()=>h.result.current.handleMessage({type:'cloud_chat_snapshot',payload:{request_id:id,index:1,total:2,data:data.slice(20)}}));expect(h.result.current.state).toBeNull();
 act(()=>h.result.current.handleMessage({type:'cloud_chat_snapshot',payload:{request_id:id,index:0,total:2,data:data.slice(0,20)}}));expect(h.result.current.state?.configured).toBe(true);h.unmount();
});
