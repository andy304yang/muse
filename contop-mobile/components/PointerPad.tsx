import React, { useRef } from 'react';
import { PanResponder, View, type StyleProp, type ViewStyle } from 'react-native';

type Props = { enabled: boolean; onMove: (dx: number, dy: number) => void; onTap: (x: number, y: number) => void;
  viewportEnabled?: boolean; onViewport?: (scale: number, dx: number, dy: number) => void;
  children?: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string };
/** Relative touchpad: lifting/repositioning never moves or clicks the pointer. */
export default function PointerPad(p: Props) {
  const current = useRef(p); current.current = p;
  const gesture = useRef({ x: 0, y: 0, moved: false, started: 0 });
  const multi = useRef<{distance:number;x:number;y:number}|null>(null);
  const multiUsed = useRef(false);
  const points = (e: any) => {
    const t = e?.nativeEvent?.touches;
    if (!t || t.length < 2) return null;
    return {distance: Math.max(1, Math.hypot(t[1].pageX-t[0].pageX,t[1].pageY-t[0].pageY)),
      x:(t[0].pageX+t[1].pageX)/2,y:(t[0].pageY+t[1].pageY)/2};
  };
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => current.current.enabled || !!current.current.viewportEnabled,
    onMoveShouldSetPanResponder: () => current.current.enabled || !!current.current.viewportEnabled,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => { multi.current = points(e); multiUsed.current = !!multi.current; gesture.current = { x: 0, y: 0, moved: false, started: Date.now() }; },
    onPanResponderMove: (e, g) => {
      const pair = points(e);
      if (pair) {
        multiUsed.current = true;
        if (current.current.viewportEnabled && multi.current) current.current.onViewport?.(pair.distance/multi.current.distance,pair.x-multi.current.x,pair.y-multi.current.y);
        multi.current = pair;
        return;
      }
      if (multiUsed.current || !current.current.enabled) return;
      const v = gesture.current;
      if (!v.moved && Math.hypot(g.dx, g.dy) < 4) return;
      v.moved = true;
      current.current.onMove(g.dx - v.x, g.dy - v.y);
      v.x = g.dx; v.y = g.dy;
    },
    onPanResponderRelease: (e) => {
      if (!multiUsed.current && current.current.enabled && !gesture.current.moved && Date.now() - gesture.current.started < 350) current.current.onTap(e?.nativeEvent.locationX ?? 0, e?.nativeEvent.locationY ?? 0);
    },
    onPanResponderTerminate: () => { gesture.current.moved = true; },
  })).current;
  return <View testID={p.testID ?? 'pointer-pad'} style={p.style} {...responder.panHandlers}>{p.children}</View>;
}
