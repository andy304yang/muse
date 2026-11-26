import React from 'react';
import { render, screen } from '@testing-library/react-native';
import ManualControlOverlay from './ManualControlOverlay';
test('manual controls are a single touchpad without keyboard, wheel or right click',()=>{
 render(<ManualControlOverlay visible docked onClose={()=>{}} sendMessage={jest.fn()} sendFastMessage={jest.fn()}/>);
 expect(screen.getByText('滑动移动鼠标')).toBeTruthy();expect(screen.getByTestId('pointer-pad')).toBeTruthy();
 for(const text of ['右键','左键','Enter','向上滚动','⌘ 复制'])expect(screen.queryByText(text)).toBeNull();
});
