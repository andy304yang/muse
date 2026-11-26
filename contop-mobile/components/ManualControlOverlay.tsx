import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import PointerPad from './PointerPad';
interface Props {
  sendMessage: (type: string, payload: Record<string, unknown>) => void;
  sendFastMessage: (type: string, payload: Record<string, unknown>) => void;
  onClose: () => void; visible: boolean; hostPlatform?: string; docked?: boolean;
}
export default function ManualControlOverlay(p: Props) {
  if (!p.visible) return null;
  return <View style={p.docked ? s.docked : s.overlay}>
    <PointerPad enabled onMove={(dx,dy)=>p.sendFastMessage('manual_control',{action:'mouse_move',dx:Math.round(dx*2),dy:Math.round(dy*2)})}
      onTap={()=>p.sendMessage('manual_control',{action:'click'})} style={s.pad}>
      <View pointerEvents="none" style={s.hint}><Text style={s.title}>滑动移动鼠标</Text><Text style={s.detail}>轻点一下，点击鼠标所在位置</Text></View>
    </PointerPad>
  </View>;
}
const s=StyleSheet.create({docked:{height:170,padding:12,backgroundColor:'#FFF'},overlay:{position:'absolute',bottom:12,left:12,right:12,height:170},pad:{flex:1,borderRadius:22,backgroundColor:'#EDEAF2',borderWidth:1,borderColor:'#DDD7E6'},hint:{flex:1,alignItems:'center',justifyContent:'center'},title:{fontSize:17,fontWeight:'600',color:'#4A4355'},detail:{fontSize:12,color:'#92899F',marginTop:9}});
