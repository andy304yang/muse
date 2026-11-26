import { act, renderHook } from '@testing-library/react-native';
import { useInbox } from './useInbox';
const snapshot = {ok:true,messages:[{id:'one',title:'任务',body:'结果',source:'chat',status:'returned',created_at:1,seen_at:null}],unread_count:1,as_of:2,next:null};
beforeEach(()=>jest.useFakeTimers()); afterEach(()=>jest.useRealTimers());
test('assembles matching complete chunks and reads only after server acknowledgement',async()=>{
 const send=jest.fn();const h=renderHook(()=>useInbox(send,true,true));const id=send.mock.calls[0][1].request_id;const raw=JSON.stringify(snapshot);
 await act(async()=>h.result.current.handleMessage({type:'inbox_snapshot',payload:{request_id:id,index:1,total:2,data:raw.slice(20)}}));expect(h.result.current.state).toBeNull();
 await act(async()=>h.result.current.handleMessage({type:'inbox_snapshot',payload:{request_id:id,index:0,total:2,data:raw.slice(0,20)}}));expect(h.result.current.state?.unread_count).toBe(1);
 let done:Promise<void>;act(()=>{done=h.result.current.read('one');});expect(h.result.current.state?.unread_count).toBe(1);
 await act(async()=>{h.result.current.handleMessage({type:'inbox_snapshot',payload:{request_id:send.mock.calls[1][1].request_id,index:0,total:1,data:JSON.stringify({ok:true})}});await done;});expect(h.result.current.state?.unread_count).toBe(0);h.unmount();
});
test('offline does not send and timeout exposes failure',async()=>{
 const send=jest.fn();const h=renderHook(({connected})=>useInbox(send,connected,true),{initialProps:{connected:false}});expect(send).not.toHaveBeenCalled();
 h.rerender({connected:true});await act(async()=>jest.advanceTimersByTime(12000));expect(h.result.current.error).toContain('超时');expect(h.result.current.state).toBeNull();h.unmount();
});
