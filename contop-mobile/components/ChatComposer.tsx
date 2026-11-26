import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View, Text } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

type Props = { sendDisabled?: boolean; value: string; onChange: (text: string) => void; onSend: () => void; onMic: () => void; onMore: () => void; onStop: () => void; busy: boolean; transcribing: boolean; recording: boolean; onCancelVoice: () => void; onSendVoice: () => void };
export default function ChatComposer(p: Props) {
  return <View style={s.wrap}>
    {p.busy && <View style={s.activity}><ActivityIndicator size="small" color="#77777F" /><Text style={s.activityText}>jerry助手 正在处理…</Text><Pressable testID="stop-execution-button" onPress={p.onStop} accessibilityLabel="停止执行" style={s.stop}><Ionicons name="stop-circle-outline" size={25} color="#333338" /></Pressable></View>}
    <View style={s.inputRow}>
      <Pressable onPress={p.recording ? p.onCancelVoice : p.onMore} accessibilityLabel={p.recording ? '取消录音' : '聊天选项'} style={s.button}><Ionicons name={p.recording ? 'close-outline' : 'add-outline'} size={27} color="#303035" /></Pressable>
      {p.recording ? <View style={s.recording}><View style={s.dot}/><Text style={s.recordingText}>正在聆听，轻点完成</Text></View> : <TextInput testID="chat-text-input" accessibilityLabel="消息" value={p.value} onChangeText={p.onChange} placeholder={p.transcribing ? '正在转成文字…' : '发消息'} placeholderTextColor="#A0A0A6" editable={!p.transcribing} multiline style={s.input} />}
      {p.transcribing ? <ActivityIndicator style={s.button} color="#77777F" /> : p.recording ? <Pressable onPress={p.onSendVoice} accessibilityLabel="完成录音" style={s.send}><Ionicons name="checkmark" size={22} color="#FFFFFF" /></Pressable> : p.value.trim() ? <Pressable testID="chat-send-button" accessibilityLabel="发送消息" accessibilityRole="button" disabled={p.busy || p.sendDisabled} onPress={p.onSend} style={[s.send, (p.busy || p.sendDisabled) && { opacity: 0.35 }]}><Ionicons name="arrow-up" size={24} color="#FFFFFF" /></Pressable> : <Pressable testID="mic-button" disabled={p.busy} onPress={p.onMic} accessibilityLabel="语音输入" style={[s.button, p.busy && { opacity: 0.35 }]}><Ionicons name="mic-outline" size={25} color="#303035" /></Pressable>}
    </View>
  </View>;
}
const s=StyleSheet.create({
  wrap:{paddingHorizontal:20,paddingTop:8,paddingBottom:4},inputRow:{flexDirection:'row',alignItems:'center',backgroundColor:'#FFFFFF',borderRadius:30,minHeight:54,paddingHorizontal:7,paddingVertical:5,borderWidth:1,borderColor:'#F2F2F4',shadowColor:'#000',shadowOpacity:0.035,shadowRadius:14,shadowOffset:{width:0,height:3}},
  input:{flex:1,fontSize:17,lineHeight:23,minHeight:42,maxHeight:140,paddingVertical:10,paddingHorizontal:5,color:'#202024'},button:{width:42,minHeight:44,alignItems:'center',justifyContent:'center'},send:{width:38,height:38,borderRadius:20,backgroundColor:'#242427',alignItems:'center',justifyContent:'center',marginRight:3},
  activity:{flexDirection:'row',gap:8,alignItems:'center',paddingHorizontal:8,paddingBottom:6},activityText:{flex:1,fontSize:12,color:'#8C8C92'},stop:{padding:6},recording:{flex:1,flexDirection:'row',alignItems:'center',gap:8},dot:{width:7,height:7,borderRadius:4,backgroundColor:'#DD7777'},recordingText:{fontSize:14,color:'#77777F'},
});
