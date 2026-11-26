import React, { useRef, useEffect } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Keyboard, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import ChatComposer from './ChatComposer';
import ComputerActivityCard from './ComputerActivityCard';
import MarkdownContent from './MarkdownContent';
import type { useCloudChat, CloudEvent } from '../hooks/useCloudChat';
import type { ExecutionEntry } from '../types';

type Props = ReturnType<typeof useCloudChat> & { onPhoneSend?: (text: string) => boolean; phoneNotice?: string; connected: boolean; onOpenComputer: () => void; keyboardHeight: number; onMic: () => void; recording: boolean; transcribing: boolean; onCancelVoice: () => void; onSendVoice: () => void };
export default function CloudChatPanel(p: Props) {
  const scroll = useRef<ScrollView>(null);
  const events = p.state?.events ?? [];
  const loginCard = events.filter(e=>e.type==='agent_login_qr').at(-1)?.request_id;
  useEffect(()=>{
    if (!loginCard) return;
    const timer=setTimeout(()=>scroll.current?.scrollToEnd({animated:true}),150);
    return ()=>clearTimeout(timer);
  },[loginCard]);
  const busy = p.pending || !!p.state?.running || !!p.state?.stopping;
  const groups: {user?: CloudEvent; steps: CloudEvent[]}[] = [];
  for (const event of events) {
    if (event.type === 'user') groups.push({user:event,steps:[]});
    else { if (!groups.length) groups.push({steps:[]}); groups[groups.length-1].steps.push(event); }
  }
  return <View style={{flex:1,paddingBottom:p.keyboardHeight}}>
    <View style={{flexDirection:'row',alignItems:'center',paddingHorizontal:24,gap:12}}>
      <Text style={s.source}>云端模型：{p.state?.provider === 'codex' ? (p.state?.requires_mac ? 'Codex 订阅 · Mac 须在线' : 'Codex 订阅') : p.state?.model || '未连接'}</Text>
      {p.state?.provider !== 'codex' && <Pressable accessibilityRole="button" accessibilityLabel="云端使用 Codex 订阅" disabled={busy || !p.connected} onPress={() => p.request('model-config', {provider:'codex'})} style={s.action}><Text style={s.actionText}>使用 CLI 订阅</Text></Pressable>}
    </View>
    {!!p.phoneNotice && <ScrollView style={{maxHeight:150}}><Text style={[s.message,{padding:16}]}>{p.phoneNotice}</Text></ScrollView>}
    <ScrollView ref={scroll} style={{flex:1}} contentContainerStyle={s.messages} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      {(p.state?.reports ?? []).map(report => <View key={report.id} style={s.group}>
        <Text style={s.source}>每日待办 · {report.title}</Text>
        <View style={s.answer}><MarkdownContent>{report.body}</MarkdownContent></View>
      </View>)}
      {!groups.length && !(p.state?.reports?.length) && <Pressable onPress={Keyboard.dismiss} accessible={false} style={s.empty}><Ionicons name="cloud-outline" size={54} color="#B5AFC2"/><Text style={s.emptyTitle}>交给云端的 jerry助手</Text><Text style={s.emptyDetail}>这里的消息会发送到你的云电脑。{`\n`}任务与本地电脑会话分开保存。</Text></Pressable>}
      {groups.map((group, i) => {
        const entries: ExecutionEntry[] = group.steps.filter(e=>e.type==='agent_progress'||e.type==='agent_result').map(e=>({id:String(e.id),type:e.type as ExecutionEntry['type'],content:e.answer??e.detail??'',timestamp:0,metadata:{tool:e.tool,status:e.status,executionTarget:'cloud'}}));
        const result = group.steps.filter(e=>e.type==='agent_result').at(-1);
        const active = i === groups.length-1 && !!p.state?.running;
        return <View key={group.user?.id??`part-${i}`} style={s.group}>
          {group.user && <><Text style={s.userLabel}>你 · 发给云端电脑</Text><View style={s.userBubble}><Text style={s.message}>{group.user.answer}</Text></View></>}
          {(entries.length>0 || active) && <View style={s.card}><ComputerActivityCard entries={entries} isActive={active} connected={p.connected} controlMode={i===groups.length-1?p.state?.control?.mode:undefined} target="cloud" onOpenComputer={p.onOpenComputer}/></View>}
          {result && <><Text style={s.source}>jerry助手 · 云端电脑</Text><View style={s.answer}><MarkdownContent>{result.answer??'云端任务已结束。'}</MarkdownContent></View></>}
          {group.steps.filter(e=>e.type==='agent_login_qr').map(e=><View key={e.id} style={s.help}>
            <Text style={[s.message,{fontWeight:'600'}]}>{e.app}扫码登录</Text>
            {e.status==='waiting' && !!e.qr_image && e.qr_image.length<=150000 && /^[A-Za-z0-9+/=]+$/.test(e.qr_image) && <Image accessibilityLabel={`${e.app}登录二维码`} source={{uri:`data:image/png;base64,${e.qr_image}`}} style={{width:220,height:220,alignSelf:'center',marginVertical:12,backgroundColor:'#fff'}} resizeMode="contain"/>}
            <Text style={s.message}>{e.status==='waiting' && e.qr_image && (e.expires_at??0)*1000<=Date.now() ? '二维码已过期，正在刷新，请稍候…' : e.message}</Text>
            {e.status==='waiting' && <Text style={[s.source,{marginTop:8}]}>Windows 云电脑 · 可在 Mac 展示二维码，用手机对应 App 扫码并确认。</Text>}
          </View>)}
          {group.steps.filter(e=>e.type==='agent_human_help').map(e=><View key={e.id} style={s.help}><Text style={s.message}>{e.reason??e.message??'云端任务需要你处理'}</Text><Pressable onPress={p.onOpenComputer} style={s.action}><Text style={s.actionText}>查看并接管云电脑</Text></Pressable></View>)}
        </View>;
      })}
      {(p.state?.confirmations??[]).map(e=><View key={e.request_id} style={s.help}><Text style={s.source}>云端电脑 · 等待确认</Text><Text style={s.message}>{e.command??e.detail??e.reason??'是否允许这项操作？'}</Text><View style={s.actions}>{[false,true].map(approved=><Pressable key={String(approved)} disabled={p.pending||!p.connected} onPress={()=>p.request('confirm',{confirmation_id:e.request_id,approved})} style={s.action}><Text style={s.actionText}>{approved?'允许云端执行':'拒绝'}</Text></Pressable>)}</View></View>)}
    </ScrollView>
    {!!p.error && <Text accessibilityRole="alert" style={s.error}>{p.error}</Text>}
    {!p.connected && <Text style={s.error}>连接已断开，云端任务可能仍在运行。重新连接后可同步。</Text>}
    {p.connected && p.state?.configured === false && <Text style={s.error}>请先在电脑端配置云端模型。</Text>}
    <ChatComposer value={p.draft} onChange={p.setDraft} onSend={()=>{if(p.draft.trim()){Keyboard.dismiss();if(p.onPhoneSend?.(p.draft.trim())){p.setDraft('');return;}if(!p.connected)return;p.request('send',{text:p.draft.trim()});scroll.current?.scrollToEnd({animated:true});}}} onMore={()=>p.request('status')} onMic={p.onMic} onStop={()=>p.request('stop')} busy={busy} sendDisabled={(!p.connected || p.state?.configured !== true) && !/提醒事项|手机提醒|苹果日历|手机日历|加入日历|添加日历|创建日程/.test(p.draft)} transcribing={p.transcribing} recording={p.recording} onCancelVoice={p.onCancelVoice} onSendVoice={p.onSendVoice}/>
  </View>;
}
const s=StyleSheet.create({messages:{flexGrow:1,paddingHorizontal:24,paddingBottom:12},empty:{flex:1,alignItems:'center',justifyContent:'center',paddingVertical:40},emptyTitle:{fontSize:25,fontWeight:'600',color:'#302C36',marginTop:22},emptyDetail:{fontSize:14,lineHeight:23,textAlign:'center',color:'#96909E',marginTop:13},group:{marginBottom:20},userLabel:{color:'#9B96A2',fontSize:11,marginBottom:7,textAlign:'right'},userBubble:{backgroundColor:'#ECEAEF',borderRadius:24,padding:17,alignSelf:'flex-end',maxWidth:'94%',marginBottom:14},message:{fontSize:16,lineHeight:24,color:'#37313F'},card:{backgroundColor:'#FFFFFF',borderWidth:1,borderColor:'#EBE7F0',borderRadius:24,paddingTop:16,marginBottom:16},source:{fontSize:11,color:'#8A8297',marginBottom:9},answer:{backgroundColor:'#F1EFF4',borderRadius:22,padding:18},help:{padding:16,backgroundColor:'#F1EEF6',borderRadius:19,marginBottom:14},actions:{flexDirection:'row',gap:12},action:{paddingVertical:12,paddingHorizontal:15,borderRadius:17,backgroundColor:'#E7E2ED',marginTop:12},actionText:{color:'#645971',fontSize:13,fontWeight:'600'},error:{fontSize:12,lineHeight:18,color:'#978395',paddingHorizontal:25,paddingVertical:7}});
