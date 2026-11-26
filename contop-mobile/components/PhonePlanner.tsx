import React,{useState,useEffect,useRef} from 'react';
import {View,Text,Pressable,TextInput,ScrollView,Modal,StyleSheet,AppState,Linking,Platform} from 'react-native';
import {phonePermission,phoneCalendars,savePhoneItems} from '../services/phoneCalendar';
import {validatedPhoneDate,normalizePhoneTime,type PhonePlan,type PhoneTarget} from '../services/phonePlanner';

export function PhoneConnections({onDraft}:{onDraft:(text:string)=>void}) {
  const [states,setStates]=useState<Record<string,string>>({});
  const [error,setError]=useState('');
  const refresh=()=>{for(const t of ['reminder','event'] as const)void phonePermission(t).then(p=>{if(p){const state=p.granted?'已连接':p.canAskAgain?'未授权':'权限已关闭';setStates(s=>({...s,[t]:state}));}}).catch(()=>{});};
  useEffect(()=>{refresh();const s=AppState.addEventListener('change',state=>{if(state==='active')refresh();});return()=>s?.remove();},[]);
  if(Platform.OS!=='ios')return null;
  return <View style={s.card}><Text style={s.title}>这台 iPhone</Text><Text style={s.note}>直接保存到手机，不需要电脑在线。首次使用需系统授权；列表内容不上传模型。</Text>
    {(['reminder','event'] as const).map(t=><View key={t} style={s.row}><View style={{flex:1}}><Text style={s.label}>{t==='reminder'?'提醒事项':'日历'}</Text><Text style={s.note}>{states[t]??'检查中'}</Text></View><Pressable accessibilityLabel={`连接${t==='reminder'?'提醒事项':'日历'}`} style={s.button} onPress={async()=>{setError('');try {await phoneCalendars(t);refresh();}catch(e){setError(String((e as Error).message));refresh();}}}><Text style={s.buttonText}>{states[t]==='已连接'?'检查权限':'连接'}</Text></Pressable></View>)}
    {!!error&&<><Text style={s.error}>{error}</Text><Pressable onPress={()=>Linking.openSettings()}><Text style={s.link}>打开系统设置</Text></Pressable></>}
    <View style={s.row}><Pressable onPress={()=>onDraft('添加手机提醒事项，明天上午9点')}><Text style={s.link}>新建提醒 →</Text></Pressable><Pressable onPress={()=>onDraft('添加手机日历，明天上午9点')}><Text style={s.link}>新建日程 →</Text></Pressable></View>
    <Pressable onPress={()=>onDraft('把日报里没完成的事加到手机提醒事项，明天上午9点提醒我')}><Text style={s.link}>在聊天中导入日报待办 →</Text></Pressable>
  </View>;
}
export default function PhonePlanner({plan,onClose,onResult}:{plan:PhonePlan|null;onClose:()=>void;onResult:(text:string)=>void}) {
  const [items,setItems]=useState<PhonePlan['items']>([]),[selected,setSelected]=useState<boolean[]>([]);
  const [date,setDate]=useState(''),[time,setTime]=useState('');
  const [calendars,setCalendars]=useState<{id:string;title:string}[]>([]),[calendarId,setCalendarId]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [duration,setDuration]=useState('30');
  const generation=useRef(0),lock=useRef(false);
  useEffect(()=>{generation.current++;if(plan){setItems(plan.items);setSelected(plan.items.map(()=>true));setDate(plan.date);setTime(plan.time);setCalendars([]);setCalendarId('');setError('');setDuration('30');}},[plan]);
  const connect=async()=>{const g=generation.current;setBusy(true);setError('');try{const list=await phoneCalendars(plan!.target);if(g!==generation.current)return;if(!list.length)throw new Error('没有可写入的列表，请先在系统 App 中创建一个列表或日历。');setCalendars(list);setCalendarId(list[0].id);}catch(e){if(g===generation.current)setError((e as Error).message);}finally{setBusy(false);}};
  const save=async()=>{
    if(!plan||lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      const when=validatedPhoneDate(date,time);const chosen=items.filter((_,i)=>selected[i]);
      if(chosen.some(i=>!i.title.trim()))throw new Error('事项标题不能为空。');
      if(plan.target==='event'&&(!/^\d+$/.test(duration)||+duration<1||+duration>1440))throw new Error('日程时长需为 1–1440 分钟。');
      const results=await savePhoneItems(plan.target,chosen,calendarId,when,+duration);
      const failed=results.filter(r=>r.status==='failed');
      const message=`iPhone ${plan.target==='reminder'?'提醒事项':'日历'}：新增 ${results.filter(r=>r.status==='saved').length} 项，已有 ${results.filter(r=>r.status==='existing').length} 项（保留原时间，未重复添加）${failed.length?`，失败 ${failed.length} 项`:''}。\n本次新增事项时间：${date} ${time}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）\n${results.map(r=>`${r.status==='failed'?'失败：':r.status==='existing'?'已有：':'已保存：'}${r.title}`).join('\n')}`;
      onResult(message);
      if(failed.length)setError(`部分事项未保存，可重试；已保存的不会重复添加。\n${failed.map(f=>`${f.title}：${f.error}`).join('\n')}`);else onClose();
    }catch(e){setError((e as Error).message);}finally{setBusy(false);lock.current=false;}
  };
  return <Modal visible={!!plan} animationType="slide" presentationStyle="pageSheet" onRequestClose={()=>{if(!busy)onClose();}}>
    <View style={s.page}><View style={s.row}><Text style={s.title}>{plan?.target==='reminder'?'添加到提醒事项':'添加到日历'}</Text><Pressable disabled={busy} onPress={onClose}><Text style={s.link}>取消</Text></Pressable></View>
      <ScrollView keyboardShouldPersistTaps="handled"><Text style={s.note}>来源：{plan?.source}</Text><Text style={s.note}>请核对日报日期与事项。仅导入待办，不包含已完成或待确认。提醒时间按手机时区设置，不更改原任务的业务截止日期。</Text>
        {items.map((item,i)=><View key={item.key} style={s.row}><Pressable accessibilityRole="checkbox" accessibilityState={{checked:selected[i]}} accessibilityLabel={`选择${item.title}`} disabled={busy} onPress={()=>setSelected(v=>v.map((x,j)=>i===j?!x:x))}><Text style={s.check}>{selected[i]?'☑':'☐'}</Text></Pressable><TextInput multiline accessibilityLabel={`事项${i+1}`} editable={!busy} style={[s.input,{flex:1}]} value={item.title} onChangeText={title=>setItems(v=>v.map((x,j)=>i===j?{...x,title}:x))}/></View>)}
        <Text style={s.label}>提醒日期与时间 · {Intl.DateTimeFormat().resolvedOptions().timeZone}</Text><View style={s.row}><TextInput accessibilityLabel="提醒日期" placeholder="YYYY-MM-DD" value={date} onChangeText={setDate} editable={!busy} style={[s.input,{flex:1}]} keyboardType="numbers-and-punctuation"/><TextInput accessibilityLabel="提醒时间" placeholder="HH:mm" value={time} onChangeText={v=>setTime(normalizePhoneTime(v))} autoCorrect={false} autoCapitalize="none" editable={!busy} style={[s.input,{width:100}]} keyboardType="numbers-and-punctuation"/></View>
        {plan?.target==='event'&&<><Text style={s.note}>每项日程均从上述时间开始；批量安排时请留意重叠。</Text><Text style={s.label}>日程时长（分钟）</Text><TextInput accessibilityLabel="日程时长" value={duration} onChangeText={setDuration} editable={!busy} keyboardType="number-pad" style={s.input}/></>}
        {!calendars.length?<Pressable disabled={busy} style={s.button} onPress={connect}><Text style={s.buttonText}>{busy?'正在读取…':'授权并选择保存位置'}</Text></Pressable>:<><Text style={s.label}>保存到</Text>{calendars.map(c=><Pressable key={c.id} disabled={busy} style={s.row} onPress={()=>setCalendarId(c.id)}><Text style={s.label}>{calendarId===c.id?'●':'○'} {c.title}</Text></Pressable>)}</>}
        {!!error&&<Text accessibilityRole="alert" style={s.error}>{error}</Text>}
        <Pressable disabled={busy||!calendarId||!selected.some(Boolean)} style={[s.button,{marginVertical:20,opacity:busy||!calendarId?0.5:1}]} onPress={save}><Text style={s.buttonText}>{busy?'正在处理…':`确认添加 ${selected.filter(Boolean).length} 项`}</Text></Pressable>
      </ScrollView>
    </View>
  </Modal>;
}
const s=StyleSheet.create({page:{flex:1,padding:24,paddingTop:30,backgroundColor:'#FCFCFC'},card:{borderWidth:1,borderColor:'#E5E5E9',borderRadius:20,padding:16,marginBottom:16},title:{fontSize:21,fontWeight:'600',color:'#242427'},label:{fontSize:15,color:'#323237'},note:{fontSize:13,color:'#77777F',lineHeight:21,marginVertical:7},row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12,marginVertical:9},button:{backgroundColor:'#242427',borderRadius:22,padding:14,alignItems:'center'},buttonText:{color:'#FFF',fontSize:14},link:{color:'#315FA8',fontSize:14,paddingVertical:12},input:{borderWidth:1,borderColor:'#DDD',borderRadius:12,padding:12,color:'#242427',fontSize:15},check:{fontSize:25,color:'#315FA8'},error:{color:'#A33',fontSize:13,lineHeight:21,marginTop:10}});
