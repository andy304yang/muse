import React from 'react';
import { View, Text, Image, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ExecutionEntry } from '../types';

type Props = {
  entries: ExecutionEntry[];
  target?: 'local' | 'cloud';
  isActive: boolean;
  connected?: boolean;
  controlMode?: string;
  onOpenComputer?: () => void;
};

/** A task's real desktop activity, kept in its conversation rather than a separate feed. */
export default function ComputerActivityCard({ entries, isActive, connected, controlMode, onOpenComputer, target = 'local' }: Props) {
  const steps = entries.filter(e => e.type === 'agent_progress');
  const result = [...entries].reverse().find(e => e.type === 'agent_result');
  const pending = entries.some(e => e.type === 'agent_confirmation' && e.metadata?.status === 'pending');
  const cancelled = steps.some(e => e.metadata?.status === 'cancelled');
  const lastFinishedStep = [...steps].reverse().find(e => e.metadata?.status === 'failed' || e.metadata?.status === 'completed');
  const failed = !!result?.metadata?.error_code || lastFinishedStep?.metadata?.status === 'failed';
  const human = !result && (controlMode === 'manual' || controlMode === 'waiting_for_human' || controlMode === 'pausing');
  const running = isActive && !result && !pending && !human && connected !== false;
  const title = pending ? '需要你确认' : result ? cancelled ? '电脑任务已停止' : failed ? '电脑任务遇到问题' : '电脑任务已结束'
    : connected === false ? '电脑连接已断开' : human ? '等待你处理' : running ? 'jerry助手 正在使用电脑' : '电脑操作记录';
  const latest = steps[steps.length - 1];
  const tool = String(latest?.metadata?.tool ?? '');
  const detail = pending ? '请查看下方操作，确认后再继续。' : human ? '打开电脑画面，处理后可让 jerry助手 继续。'
    : connected === false && !result ? '重新连接电脑后查看任务状态。'
    : running ? tool === 'observe_screen' ? '正在查看屏幕' : tool === 'get_ui_context' ? '正在读取当前界面'
      : tool.includes('browser') ? '正在浏览网页' : tool.includes('cli') ? '正在电脑上执行任务' : '正在处理你的任务'
    : `${steps.length} 个操作步骤，展开可查看详情。`;
  const screenshot = [...steps].reverse().find(e => e.metadata?.tool === 'observe_screen' && typeof e.metadata?.image_b64 === 'string' && e.metadata.image_b64.length > 0)?.metadata?.image_b64 as string | undefined;
  return <View testID="computer-activity-card" style={s.card}>
    <Text style={{fontSize:11,color:'#8B8396',marginBottom:12}}>{target === 'cloud' ? '云端设备 · 我的云电脑' : '本地设备 · 我的 Mac'}</Text>
    <View style={s.top}><View style={s.icon}><Ionicons name="desktop-outline" size={22} color="#53515D" /></View>
      <View style={s.flex}><Text style={s.title}>{title}</Text><Text style={s.detail}>{detail}</Text></View>
      {running ? <ActivityIndicator size="small" color="#777080" /> : <Ionicons name={pending || human ? 'hand-left-outline' : failed ? 'alert-circle-outline' : result && !cancelled ? 'checkmark-circle-outline' : 'desktop-outline'} size={20} color="#777080" />}
    </View>
    <View style={s.window}>
      <View style={s.bar}><View style={s.dots}><View style={s.dot}/><View style={s.dot}/><View style={s.dot}/></View><Text style={s.caption}>{screenshot ? '最近的任务画面' : '电脑工作区'}</Text><Ionicons name="laptop-outline" size={13} color="#97949E" /></View>
      {screenshot ? <Image testID="computer-task-screenshot" accessibilityLabel="本次任务最近一次屏幕截图" source={{ uri: `data:image/jpeg;base64,${screenshot}` }} style={s.preview} resizeMode="contain" />
        : <View style={s.placeholder}><Ionicons name="desktop-outline" size={46} color="#AAA5B5" /><Text style={s.placeholderText}>{running ? '电脑上的进展，会显示在这里' : '本次任务暂无屏幕截图'}</Text></View>}
    </View>
    {onOpenComputer && <Pressable accessibilityRole="button" accessibilityLabel="查看电脑" onPress={onOpenComputer} style={s.open}><Text style={s.openText}>{target === 'cloud' ? '查看并接管云电脑' : '查看并接管本地电脑'}</Text><Ionicons name="arrow-forward-outline" size={17} color="#494650" /></Pressable>}
  </View>;
}
const s=StyleSheet.create({
  card:{paddingHorizontal:14,paddingBottom:14},flex:{flex:1},top:{flexDirection:'row',alignItems:'center',gap:10,paddingTop:3,paddingBottom:15},icon:{width:42,height:42,borderRadius:14,backgroundColor:'#F0EDF5',alignItems:'center',justifyContent:'center'},title:{fontSize:15,fontWeight:'600',color:'#29272F'},detail:{fontSize:12,lineHeight:18,color:'#8D8996',marginTop:4},
  window:{borderRadius:16,overflow:'hidden',borderWidth:1,borderColor:'#EAE7EF',backgroundColor:'#F5F3F8'},bar:{height:30,flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:11,backgroundColor:'#EEECF2'},dots:{flexDirection:'row',gap:4},dot:{width:5,height:5,borderRadius:3,backgroundColor:'#CBC6D4'},caption:{fontSize:10,color:'#928C9D'},preview:{width:'100%',aspectRatio:16/10,backgroundColor:'#EAE7EF'},placeholder:{height:135,alignItems:'center',justifyContent:'center',gap:12},placeholderText:{fontSize:12,color:'#A09AAA'},open:{marginTop:12,paddingVertical:10,paddingHorizontal:13,borderRadius:13,backgroundColor:'#F0EDF5',flexDirection:'row',alignItems:'center',justifyContent:'space-between'},openText:{fontSize:13,fontWeight:'500',color:'#494650'},
});
