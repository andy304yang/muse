import { act, renderHook } from '@testing-library/react-native';
import { Alert, AppState } from 'react-native';
import { useCloudDesktop } from './useCloudDesktop';
let appChange: (state: any) => void;
beforeEach(() => { jest.useFakeTimers(); jest.spyOn(AppState,'addEventListener').mockImplementation((_n,fn)=>{appChange=fn;return {remove:jest.fn()};}); });
afterEach(()=>{jest.useRealTimers();jest.restoreAllMocks();});
function setup() {
 const send=jest.fn(()=>true); const h=renderHook(({active})=>useCloudDesktop(active,send),{initialProps:{active:true}});
 const receive=(type:string,payload:any)=>act(()=>h.result.current.onMessage({type,payload} as any));
 const frame=()=>{ const request=send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_frame_request').at(-1) as any; receive('cloud_desktop_frame',{request_id:request[1].request_id,index:0,total:1,jpeg:'abc',width:1280,height:720,control:{mode:'manual',epoch:2}}); };
 return {...h,send,receive,frame};
}
test('frame status alone never grants input; takeover ACK gates it, background revokes it',()=>{
 const h=setup(); h.frame(); expect(h.result.current.manual).toBe(false); expect(h.result.current.input({action:'key',key:'enter'})).toBe(false);
 act(()=>h.result.current.control('takeover'));
 const request=h.send.mock.calls.at(-1) as any;
 h.receive('cloud_desktop_result',{request_id:request[1].request_id,ok:true,control:{mode:'manual',epoch:2}});
 expect(h.result.current.manual).toBe(true);
 act(()=>{expect(h.result.current.input({action:'key',key:'enter'})).toBe(true);});
 expect(h.send).toHaveBeenLastCalledWith('cloud_desktop_input',expect.objectContaining({epoch:2}));
 act(()=>appChange('background')); expect(h.result.current.manual).toBe(false); expect(h.send).toHaveBeenLastCalledWith('cloud_desktop_control',expect.objectContaining({action:'release'}));
 h.unmount();
});
test('late takeover ACK after leaving cannot regrant control',()=>{
 const h=setup(); h.frame(); act(()=>h.result.current.control('takeover')); const request=h.send.mock.calls.at(-1) as any;
 h.rerender({active:false}); h.receive('cloud_desktop_result',{request_id:request[1].request_id,ok:true,control:{mode:'manual',epoch:2}});
 expect(h.result.current.manual).toBe(false); expect(h.result.current.frame).toBeNull(); h.unmount();
});
test('stale frames revoke manual input and clear the viewport',()=>{
 const h=setup();h.frame();act(()=>h.result.current.control('takeover'));const request=h.send.mock.calls.at(-1) as any;
 h.receive('cloud_desktop_result',{request_id:request[1].request_id,ok:true,control:{mode:'manual',epoch:2}});
 act(()=>jest.advanceTimersByTime(6500));expect(h.result.current.frame).toBeNull();expect(h.result.current.manual).toBe(false);h.unmount();
});
test('moves coalesce behind an ACK while preserving the final position before a click',()=>{
 const h=setup();h.frame();act(()=>h.result.current.control('takeover'));let request=h.send.mock.calls.at(-1) as any;
 h.receive('cloud_desktop_result',{request_id:request[1].request_id,ok:true,control:{mode:'manual',epoch:2}});
 act(()=>{h.result.current.input({action:'move',x:.2,y:.2});h.result.current.input({action:'move',x:.3,y:.3});h.result.current.input({action:'move',x:.4,y:.4});h.result.current.input({action:'click',x:.4,y:.4});});
 let inputs=h.send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_input') as any[];expect(inputs).toHaveLength(1);
 h.receive('cloud_desktop_result',{request_id:inputs[0][1].request_id,ok:true});act(()=>jest.advanceTimersByTime(50));inputs=h.send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_input') as any[];expect(inputs[1][1]).toMatchObject({action:'move',x:.4});
 h.receive('cloud_desktop_result',{request_id:inputs[1][1].request_id,ok:true});act(()=>jest.advanceTimersByTime(50));inputs=h.send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_input') as any[];expect(inputs[2][1]).toMatchObject({action:'click',x:.4});
 h.unmount();
});

test('takeover and resume cannot both be sent before pending renders',()=>{
 const h=setup();h.frame();
 act(()=>{h.result.current.control('takeover');h.result.current.control('resume');h.result.current.control('takeover');});
 const controls=h.send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_control') as any[];
 expect(controls.map(c=>c[1].action)).toEqual(['takeover']);
 h.unmount();
});
test('an older frame cannot revoke a newly acknowledged lease but a newer lease can',()=>{
 const h=setup();h.frame();act(()=>h.result.current.control('takeover'));const request=h.send.mock.calls.at(-1) as any;
 h.receive('cloud_desktop_result',{request_id:request[1].request_id,ok:true,control:{mode:'manual',epoch:4}});
 act(()=>jest.advanceTimersByTime(200));
 h.frame(); // in-flight frame still describes epoch 2
 expect(h.result.current.manual).toBe(true);
 act(()=>jest.advanceTimersByTime(200));
 const f=h.send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_frame_request').at(-1) as any;
 h.receive('cloud_desktop_frame',{request_id:f[1].request_id,index:0,total:1,jpeg:'abc',width:900,height:1600,control:{mode:'waiting_for_human',epoch:5}});
 expect(h.result.current.manual).toBe(false);h.unmount();
});

test('fresh frames do not erase a failed control request',()=>{
 const h=setup();h.frame();act(()=>h.result.current.control('takeover'));const request=h.send.mock.calls.at(-1) as any;
 h.receive('cloud_desktop_result',{request_id:request[1].request_id,ok:false,error:'云端操作未确认，请重试。'});
 act(()=>jest.advanceTimersByTime(200));h.frame();
 expect(h.result.current.error).toBe('云端操作未确认，请重试。');
 expect(h.result.current.manual).toBe(false);h.unmount();
});

test('switching from desktop requires an explicit action, then old ownership frames cannot undo it',()=>{
 const h=setup();
 const frame=(epoch:number,owner:string)=>{
  const f=h.send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_frame_request').at(-1) as any;
  h.receive('cloud_desktop_frame',{request_id:f[1].request_id,index:0,total:1,jpeg:'abc',width:1280,height:720,control:{mode:'manual',epoch,owner}});
 };
 frame(3,'desktop');expect(h.result.current.controller).toBe('desktop');
 expect(h.send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_control')).toHaveLength(0);
 act(()=>{h.result.current.onSwitchControl();h.result.current.control('resume');});
 const r=h.send.mock.calls.at(-1) as any;expect(r[1].action).toBe('switch');
 expect(h.result.current.manual).toBe(false);
 h.receive('cloud_desktop_result',{request_id:r[1].request_id,ok:true,control:{mode:'manual',epoch:6,owner:'phone'}});
 expect(h.result.current.manual).toBe(true);
 act(()=>jest.advanceTimersByTime(200));frame(3,'desktop');
 expect(h.result.current.manual).toBe(true);expect(h.result.current.controller).toBe('phone');
 act(()=>jest.advanceTimersByTime(200));frame(9,'desktop');
 expect(h.result.current.manual).toBe(false);expect(h.result.current.controller).toBe('desktop');
 expect(h.result.current.input({action:'click',x:.5,y:.5})).toBe(false);
 expect(h.result.current.error).toContain('切换到电脑');h.unmount();
});

test('rapid pointer moves are coalesced and paced without losing the final click',()=>{
 const h=setup();h.frame();act(()=>h.result.current.control('takeover'));const r=h.send.mock.calls.at(-1) as any;
 h.receive('cloud_desktop_result',{request_id:r[1].request_id,ok:true,control:{mode:'manual',epoch:2}});
 act(()=>{h.result.current.input({action:'move',x:.1,y:.1});h.result.current.input({action:'move',x:.2,y:.2});h.result.current.input({action:'click',x:.2,y:.2});});
 const inputs=()=>h.send.mock.calls.filter((c:any)=>c[0]==='cloud_desktop_input') as any[];
 h.receive('cloud_desktop_result',{request_id:inputs()[0][1].request_id,ok:true});
 expect(inputs()).toHaveLength(1);
 act(()=>jest.advanceTimersByTime(50));expect(inputs()).toHaveLength(2);
 h.receive('cloud_desktop_result',{request_id:inputs()[1][1].request_id,ok:true});
 act(()=>jest.advanceTimersByTime(50));expect(inputs()[2][1]).toMatchObject({action:'click',x:.2,y:.2});
 h.unmount();
});

test('power preflight cannot shut down until the user confirms; cancel leaves it running',()=>{
 const alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
 const h=setup(); h.frame(); act(()=>h.result.current.shutdown());
 let req=h.send.mock.calls.at(-1) as any;
 expect(req[1].action).toBe('power');
 h.receive('cloud_desktop_result',{request_id:req[1].request_id,ok:true,boot_id:'one'});
 expect(alert).toHaveBeenCalled();
 expect(h.send.mock.calls.some((c:any)=>c[1].action==='shutdown')).toBe(false);
 act(()=>alert.mock.calls.at(-1)![2]![0].onPress!());
 act(()=>h.result.current.shutdown()); req=h.send.mock.calls.at(-1) as any;
 h.receive('cloud_desktop_result',{request_id:req[1].request_id,ok:true,boot_id:'one'});
 act(()=>alert.mock.calls.at(-1)![2]![1].onPress!());
 req=h.send.mock.calls.at(-1) as any;
 expect(req[1]).toMatchObject({action:'shutdown',confirmed:true,boot_id:'one'});
 h.receive('cloud_desktop_result',{request_id:req[1].request_id,ok:true,state:'requested'});
 act(()=>jest.advanceTimersByTime(25000));
 expect(h.result.current.powerMessage).toContain('已请求 Windows 关机');
 expect(h.result.current.frame).toBeNull();
 act(()=>h.result.current.shutdown());
 expect(h.send.mock.calls.filter((c:any)=>c[1].action==='shutdown')).toHaveLength(1);
 h.unmount();
});
