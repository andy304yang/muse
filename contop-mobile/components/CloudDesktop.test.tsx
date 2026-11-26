import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import CloudDesktop from './CloudDesktop';
import PointerPad from './PointerPad';
jest.mock('react-native-webrtc',()=>({RTCView:'RTCView'}));
const frame={jpeg:'abc',width:720,height:1280};
test('keyboard is fenced before takeover, opens on editable focus and sends Unicode explicitly',()=>{
 const control=jest.fn(),input=jest.fn(()=>true);const {rerender}=render(<CloudDesktop frame={frame} manual={false} pending={false} error="" control={control} input={input}/>);
 fireEvent.press(screen.getByLabelText('键盘'));expect(screen.queryByLabelText('远程输入')).toBeNull();
 fireEvent.press(screen.getByLabelText('接管电脑'));expect(control).toHaveBeenCalledWith('takeover');
 rerender(<CloudDesktop frame={{...frame,editable:true}} manual pending={false} error="" control={control} input={input}/>);
 expect(screen.getByLabelText('退出全屏')).toBeTruthy();
 fireEvent.changeText(screen.getByLabelText('远程输入'),'你好');fireEvent.press(screen.getByLabelText('发送文字'));
 expect(input).toHaveBeenCalledWith({action:'text',text:'你好'});
 rerender(<CloudDesktop frame={frame} manual={false} pending={false} error="" control={control} input={input}/>);
 expect(screen.queryByLabelText('远程输入')).toBeNull();
});
test('only trackpad is available, taps click pointer position and local clicks use the host cursor',()=>{
 const input=jest.fn(()=>true),control=jest.fn();
 const {rerender,UNSAFE_getByType}=render(<CloudDesktop frame={frame} manual pending={false} error="" control={control} input={input}/>);
 expect(screen.queryByLabelText('指尖直点')).toBeNull();
 expect(screen.queryByLabelText('触控板')).toBeNull();
 expect(screen.getByTestId('remote-pointer')).toBeTruthy();
 fireEvent(UNSAFE_getByType(PointerPad),'tap',10,20);
 expect(input).toHaveBeenLastCalledWith({action:'click',x:.5,y:.5});
 rerender(<CloudDesktop local stream={{toURL:()=> 'local'} as any} frame={null} manual pending={false} error="" control={control} input={input}/>);
 expect(screen.queryByTestId('remote-pointer')).toBeNull();
 fireEvent(UNSAFE_getByType(PointerPad),'tap',10,20);
 expect(input).toHaveBeenLastCalledWith({action:'click'});
});

test('control and AI resume are separate actions; pending prevents the opposite command',()=>{
 const control=jest.fn(),input=jest.fn(()=>true);
 const {rerender}=render(<CloudDesktop frame={frame} manual={false} pending={false} error="" control={control} input={input}/>);
 fireEvent.press(screen.getByLabelText('接管电脑'));
 expect(control.mock.calls).toEqual([['takeover']]);
 rerender(<CloudDesktop frame={frame} manual={false} pending error="" control={control} input={input}/>);
 fireEvent.press(screen.getByLabelText('继续任务'));
 expect(control.mock.calls).toEqual([['takeover']]);
 rerender(<CloudDesktop frame={frame} manual pending={false} error="" control={control} input={input}/>);
 fireEvent.press(screen.getByLabelText('结束接管'));
 expect(control.mock.calls).toEqual([['takeover'],['release']]);
 fireEvent.press(screen.getByLabelText('继续任务'));
 expect(control.mock.calls).toEqual([['takeover'],['release'],['resume']]);
});

test('another controller offers explicit switching without resuming AI',()=>{
 const control=jest.fn(),onSwitchControl=jest.fn(),input=jest.fn(()=>true);
 render(<CloudDesktop frame={frame} manual={false} pending={false} error="" controller="desktop" onSwitchControl={onSwitchControl} control={control} input={input}/>);
 expect(screen.getByText('电脑端正在控制，可切换到手机')).toBeTruthy();
 fireEvent.press(screen.getByLabelText('继续任务'));expect(control).not.toHaveBeenCalled();
 fireEvent.press(screen.getByLabelText('切换到手机控制'));
 expect(onSwitchControl).toHaveBeenCalledTimes(1);expect(control).not.toHaveBeenCalled();
});

test('ordinary clicks keep keyboard closed; delayed input focus opens it and tapping again reopens after dismissal',()=>{
 jest.useFakeTimers();
 const control=jest.fn(),input=jest.fn(()=>true);
 const props={manual:true,pending:false,error:'',control,input};
 const {rerender,UNSAFE_getByType}=render(<CloudDesktop {...props} frame={{...frame,editable:false}}/>);
 fireEvent(UNSAFE_getByType(PointerPad),'tap',1,1);
 jest.advanceTimersByTime(400);
 rerender(<CloudDesktop {...props} frame={{...frame,editable:false}}/>);
 expect(screen.queryByLabelText('远程输入')).toBeNull();
 rerender(<CloudDesktop {...props} frame={{...frame,editable:true}}/>);
 expect(screen.getByLabelText('远程输入')).toBeTruthy();
 fireEvent.press(screen.getByLabelText('收起键盘'));
 rerender(<CloudDesktop {...props} frame={{...frame,editable:true}}/>);
 expect(screen.queryByLabelText('远程输入')).toBeNull();
 fireEvent(UNSAFE_getByType(PointerPad),'tap',1,1);
 jest.advanceTimersByTime(400);
 rerender(<CloudDesktop {...props} frame={{...frame,editable:true}}/>);
 expect(screen.queryByLabelText('远程输入')).toBeNull();
 rerender(<CloudDesktop {...props} frame={{...frame,editable:true}}/>);
 expect(screen.getByLabelText('远程输入')).toBeTruthy();
 jest.useRealTimers();
});

 test('a pre-click editable frame does not reopen the keyboard after clicking a non-editable area',()=>{
 const input=jest.fn(()=>true),control=jest.fn();
 const props={manual:true,pending:false,error:'',input,control};
 const {rerender,UNSAFE_getByType}=render(<CloudDesktop {...props} frame={{...frame,editable:true}}/>);
 fireEvent.press(screen.getByLabelText('收起键盘'));
 fireEvent(UNSAFE_getByType(PointerPad),'tap',1,1);
 rerender(<CloudDesktop {...props} frame={{...frame,editable:true}}/>);
 expect(screen.queryByLabelText('远程输入')).toBeNull();
 rerender(<CloudDesktop {...props} frame={{...frame,editable:false}}/>);
 expect(screen.queryByLabelText('远程输入')).toBeNull();
 });

test('shutdown is only available for the cloud computer',()=>{
 const shutdown=jest.fn(),props={frame,manual:false,pending:false,error:'',control:jest.fn(),input:jest.fn(),shutdown};
 const {rerender}=render(<CloudDesktop {...props}/>);
 fireEvent.press(screen.getByLabelText('关闭云电脑')); expect(shutdown).toHaveBeenCalledTimes(1);
 rerender(<CloudDesktop {...props} local/>);
 expect(screen.queryByLabelText('关闭云电脑')).toBeNull();
});

test('fullscreen control requests landscape and restores session orientation on close',()=>{
 const orientation=jest.requireMock('expo-screen-orientation');
 orientation.lockAsync.mockClear();orientation.unlockAsync.mockClear();
 render(<CloudDesktop local stream={{toURL:()=> 'local'} as any} frame={null} manual pending={false} error="" control={jest.fn()} input={jest.fn(()=>true)}/>);
 expect(orientation.lockAsync).toHaveBeenCalledWith(orientation.OrientationLock.LANDSCAPE);
 fireEvent.press(screen.getByLabelText('退出全屏'));
 expect(orientation.unlockAsync).toHaveBeenCalled();
});

test('fullscreen desktop fills the viewport with collapsible floating tools and no footer',()=>{
 render(<CloudDesktop local stream={{toURL:()=> 'local'} as any} frame={null} manual pending={false} error="" control={jest.fn()} input={jest.fn(()=>true)}/>);
 expect(screen.getByTestId('fullscreen-viewport')).toBeTruthy();
 expect(screen.queryByTestId('remote-ai-actions')).toBeNull();
 expect(screen.getByTestId('fullscreen-toolbar')).toBeTruthy();
 fireEvent.press(screen.getByLabelText('收起工具栏'));
 expect(screen.queryByTestId('fullscreen-toolbar')).toBeNull();
 expect(screen.queryByLabelText('远程输入')).toBeNull();
 fireEvent.press(screen.getByLabelText('显示工具栏'));
 expect(screen.getByLabelText('退出全屏')).toBeTruthy();
});

test('zoom bounds pan to the picture and adjusts mouse movement to zoom scale',()=>{
 const input=jest.fn(()=>true);
 const {UNSAFE_getByType}=render(<CloudDesktop frame={{...frame,width:1600,height:900}} manual pending={false} error="" control={jest.fn()} input={input}/>);
 fireEvent(screen.getByTestId('fullscreen-viewport'),'layout',{nativeEvent:{layout:{width:800,height:450}}});
 fireEvent(UNSAFE_getByType(PointerPad),'viewport',2,9999,-9999);
 const transform=screen.getByTestId('desktop-surface').props.style[1].transform;
 expect(transform).toEqual([{translateX:400},{translateY:-225},{scale:2}]);
 fireEvent(UNSAFE_getByType(PointerPad),'move',160,90);
 expect(input).toHaveBeenLastCalledWith({action:'move',x:.6,y:.6});
 fireEvent.press(screen.getByLabelText('适应屏幕'));
 expect(screen.getByTestId('desktop-surface').props.style[1].transform).toEqual([{translateX:0},{translateY:0},{scale:1}]);
});
