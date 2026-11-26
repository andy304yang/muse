import React from 'react';
import { render } from '@testing-library/react-native';
import { PanResponder } from 'react-native';
import PointerPad from './PointerPad';
test('drag moves relatively, never clicks; lift/reposition and cancellation do not move',()=>{
 let handlers:any;jest.spyOn(PanResponder,'create').mockImplementation(h=>{handlers=h;return {panHandlers:{}};});
 const move=jest.fn(),tap=jest.fn();const {rerender}=render(<PointerPad enabled onMove={move} onTap={tap}/>);
 handlers.onPanResponderGrant();handlers.onPanResponderMove(null,{dx:30,dy:12});handlers.onPanResponderMove(null,{dx:40,dy:10});handlers.onPanResponderRelease();
 expect(move.mock.calls).toEqual([[30,12],[10,-2]]);expect(tap).not.toHaveBeenCalled();
 handlers.onPanResponderGrant();handlers.onPanResponderRelease();expect(tap).toHaveBeenCalledTimes(1);
 handlers.onPanResponderGrant();handlers.onPanResponderTerminate();handlers.onPanResponderRelease();expect(tap).toHaveBeenCalledTimes(1);
 rerender(<PointerPad enabled={false} onMove={move} onTap={tap}/>);expect(handlers.onStartShouldSetPanResponder()).toBe(false);
 jest.restoreAllMocks();
});
test('tap preserves the touched location for direct screen clicks',()=>{
 let handlers:any;jest.spyOn(PanResponder,'create').mockImplementation(h=>{handlers=h;return {panHandlers:{}};});
 const tap=jest.fn();render(<PointerPad enabled onMove={jest.fn()} onTap={tap}/>);
 handlers.onPanResponderGrant();handlers.onPanResponderRelease({nativeEvent:{locationX:123,locationY:234}});
 expect(tap).toHaveBeenCalledWith(123,234);jest.restoreAllMocks();
});

test('two fingers zoom and pan the viewport without remote moves or accidental clicks',()=>{
 let h:any;jest.spyOn(PanResponder,'create').mockImplementation(v=>{h=v;return {panHandlers:{}};});
 const move=jest.fn(),tap=jest.fn(),viewport=jest.fn();
 render(<PointerPad enabled viewportEnabled onViewport={viewport} onMove={move} onTap={tap}/>);
 const pair=(a:number,b:number)=>({nativeEvent:{touches:[{pageX:a,pageY:10},{pageX:b,pageY:10}]}});
 h.onPanResponderGrant(pair(0,100));h.onPanResponderMove(pair(10,210),{dx:10,dy:0});
 expect(viewport).toHaveBeenCalledWith(2,60,0);
 h.onPanResponderMove({nativeEvent:{touches:[{pageX:40,pageY:10}]}},{dx:40,dy:0});
 h.onPanResponderRelease();expect(move).not.toHaveBeenCalled();expect(tap).not.toHaveBeenCalled();
 jest.restoreAllMocks();
});
