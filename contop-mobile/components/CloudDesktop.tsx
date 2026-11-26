import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Image, Pressable, Modal, StyleSheet, TextInput, KeyboardAvoidingView, Platform, StatusBar } from 'react-native';
import { RTCView, type MediaStream } from 'react-native-webrtc';
import { Ionicons } from '@expo/vector-icons';
import type { CloudFrame } from '../hooks/useCloudDesktop';
import PointerPad from './PointerPad';
import * as ScreenOrientation from 'expo-screen-orientation';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
type Props = { frame: CloudFrame | null; manual: boolean; pending: boolean; error: string;
  stream?: MediaStream | null; local?: boolean; width?: number; height?: number; editable?: boolean;
  shutdown?: () => void; powerMessage?: string;
  controller?: string; onSwitchControl?: () => void;
  control: (action: 'takeover' | 'resume' | 'release') => void; input: (payload: Record<string, unknown>) => boolean };
export default function CloudDesktop(p: Props) {
  const [full,setFull]=useState(false), [typing,setTyping]=useState(false), [draft,setDraft]=useState('');
  const [toolsVisible,setToolsVisible]=useState(true);
  const [viewport,setViewport]=useState({scale:1,x:0,y:0});
  const [bounds,setBounds]=useState({width:1,height:1});
  const [cursor,setCursor]=useState({x:.5,y:.5});
  useEffect(() => {
    if (!full) return;
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    return () => { void ScreenOrientation.unlockAsync().catch(() => {}); };
  }, [full]);
  const clickedAt=useRef(0), framesAfterClick=useRef(0);
  const pointer=useRef({x:.5,y:.5}), keyboard=useRef<TextInput>(null);
  const ready=p.local?!!p.stream:!!p.frame;
  const otherController=!p.local&&!p.manual&&['desktop','phone'].includes(p.controller||'');
  const editable=p.local?p.editable:p.frame?.editable;
  const fw=p.local?(p.width??16):(p.frame?.width??900), fh=p.local?(p.height??10):(p.frame?.height??1600);
  const ratio=Math.min(bounds.width/fw,bounds.height/fh), dw=fw*ratio,dh=fh*ratio;
  useEffect(()=>{setViewport({scale:1,x:0,y:0});setToolsVisible(true);},[full,bounds.width,bounds.height]);
  const changeViewport=(factor:number,dx:number,dy:number)=>setViewport(v=>{
    const scale=Math.max(1,Math.min(4,v.scale*factor));
    const maxX=Math.max(0,(dw*scale-bounds.width)/2),maxY=Math.max(0,(dh*scale-bounds.height)/2);
    return {scale,x:Math.max(-maxX,Math.min(maxX,v.x+dx)),y:Math.max(-maxY,Math.min(maxY,v.y+dy))};
  });
  useEffect(()=>{if(p.manual)setFull(true);else {clickedAt.current=0;setTyping(false);setDraft('');}},[p.manual]);
  useEffect(()=>{if(p.manual&&editable===true&&(p.local||!clickedAt.current))setTyping(true);},[editable,p.manual,p.local]);
  useEffect(()=>{
    if(p.local||!clickedAt.current)return;
    // One frame may already be in flight before the tap. Wait for the next
    // completed observation so a dismissed address bar cannot reopen typing.
    framesAfterClick.current+=1;
    if(framesAfterClick.current>=2){
      clickedAt.current=0;
      if(p.manual&&editable===true)setTyping(true);
    }
  },[p.frame,p.local]);
  useEffect(()=>{if(typing){const t=setTimeout(()=>keyboard.current?.focus(),100);return()=>clearTimeout(t);}},[typing,full]);
  useEffect(()=>{if(p.frame?.pointer&&!p.manual){pointer.current=p.frame.pointer;setCursor(p.frame.pointer);}},[p.frame?.pointer]);
  const move=(dx:number,dy:number)=>{
    const next={x:Math.max(0,Math.min(1,pointer.current.x+dx/Math.max(1,dw*viewport.scale))),y:Math.max(0,Math.min(1,pointer.current.y+dy/Math.max(1,dh*viewport.scale)))};
    pointer.current=next;setCursor(next);
    p.input(p.local?{action:'move',dx:dx*fw/Math.max(1,dw*viewport.scale),dy:dy*fh/Math.max(1,dh*viewport.scale)}:{action:'move',...next});
  };
  const tap=()=>{
    if(p.input(p.local?{action:'click'}:{action:'click',...pointer.current})){clickedAt.current=Date.now();framesAfterClick.current=0;}
  };
  const icon=(name:React.ComponentProps<typeof Ionicons>['name'],label:string,action:()=>void,disabled=false,caption?:string)=><Pressable key={label} accessibilityLabel={label} accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} hitSlop={0} pressRetentionOffset={0} onPress={event=>{event?.stopPropagation();action();}} style={[s.icon,full&&s.compactIcon,disabled&&{opacity:.3}]}><Ionicons name={name} size={23} color="#EEE"/>{caption&&!full&&<Text style={s.buttonLabel}>{caption}</Text>}</Pressable>;
  const close=()=>{setFull(false);setTyping(false);};
  const content=(expanded:boolean)=><KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':undefined} style={expanded?s.expanded:s.card}>
    {expanded&&<StatusBar hidden/>}
    {(!expanded||toolsVisible)&&<SafeAreaView pointerEvents="box-none" edges={expanded?['top','left','right']:[]} style={expanded?s.floatingToolbar:undefined}>
    <View style={[s.toolbar,expanded&&s.overlayToolbar]} testID={expanded?'fullscreen-toolbar':'desktop-toolbar'}>
      {icon(expanded?'contract-outline':'expand-outline',expanded?'退出全屏':'全屏',()=>expanded?close():setFull(true),false,expanded?'缩小':'全屏')}
      <View style={s.controlAction}>
        {p.manual?icon('hand-left-outline','结束接管',()=>p.control('release'),p.pending,'退出控制'):otherController&&p.onSwitchControl?icon('swap-horizontal-outline','切换到手机控制',p.onSwitchControl,p.pending||!!p.powerMessage||!ready,p.pending?'切换中…':'切换到手机控制'):icon('hand-left-outline','接管电脑',()=>p.control('takeover'),p.pending||!!p.powerMessage||!ready,p.pending?'连接中…':'控制电脑')}
      </View>
      {!p.local && p.shutdown && icon('power-outline', '关闭云电脑', p.shutdown, p.pending || !!p.powerMessage, '关机')}
      {icon('keypad-outline','键盘',()=>setTyping(v=>!v),!p.manual,'键盘')}
      {expanded&&icon('scan-outline','适应屏幕',()=>setViewport({scale:1,x:0,y:0}))}
      {expanded&&icon('play-outline','继续任务',()=>p.control('resume'),p.pending||!!p.powerMessage||!ready||otherController)}
      {expanded&&icon('chevron-up-outline','收起工具栏',()=>setToolsVisible(false))}
    </View></SafeAreaView>}
    {expanded&&!toolsVisible&&<SafeAreaView pointerEvents="box-none" edges={['top','left','right']} style={s.floatingToolbar}><View style={s.showTools}>{icon('ellipsis-horizontal','显示工具栏',()=>setToolsVisible(true))}</View></SafeAreaView>}
    <View onLayout={e=>setBounds(e.nativeEvent.layout)} style={[s.screen,{overflow:'hidden'}]} testID={expanded?'fullscreen-viewport':'desktop-viewport'}>
      <PointerPad testID="cloud-desktop-screen" enabled={p.manual&&!p.pending&&ready} onMove={move} onTap={tap} viewportEnabled={expanded&&ready} onViewport={changeViewport} style={StyleSheet.absoluteFill}>
        <View testID="desktop-surface" pointerEvents="none" style={[StyleSheet.absoluteFill,{transform:[{translateX:viewport.x},{translateY:viewport.y},{scale:viewport.scale}]}]}>
          {p.local&&p.stream?<RTCView streamURL={p.stream.toURL()} objectFit="contain" style={StyleSheet.absoluteFill}/>:p.frame?<Image accessibilityLabel="云电脑实时截图" source={{uri:`data:image/jpeg;base64,${p.frame.jpeg}`}} style={StyleSheet.absoluteFill} resizeMode="contain"/>:<Text style={s.wait}>{p.powerMessage||p.error||'连接中…'}</Text>}
        {!p.local&&p.manual&&<View testID="remote-pointer" style={{position:'absolute',left:(bounds.width-dw)/2+cursor.x*dw-3,top:(bounds.height-dh)/2+cursor.y*dh-3}}><Ionicons name="navigate" size={23} color="#8055FF" style={{transform:[{rotate:'-90deg'}]}}/></View>}
        </View>
      </PointerPad>
    </View>
    {!expanded&&!!p.powerMessage&&<Text accessibilityLiveRegion="polite" style={s.controlStatus}>{p.powerMessage}</Text>}
    {!expanded&&!!p.error&&!p.powerMessage&&<Text accessibilityRole="alert" style={s.error}>{p.error}</Text>}
    {!expanded&&<View testID="remote-ai-actions" style={s.aiActions}>
      <Text accessibilityLiveRegion="polite" style={s.controlStatus}>{p.pending?'等待电脑确认…':p.manual?'你正在控制电脑':otherController?(p.controller==='desktop'?'电脑端正在控制，可切换到手机':'另一部手机正在控制，可切换到此手机'):'当前仅查看画面'}</Text>
      {icon('play-outline','继续任务',()=>p.control('resume'),p.pending||!!p.powerMessage||!ready||otherController,'AI 继续')}
    </View>}
    {expanded&&!!(p.error||p.powerMessage||p.pending)&&<View pointerEvents="none" style={s.floatingNotice}><Text style={s.controlStatus}>{p.powerMessage||p.error||'等待电脑确认…'}</Text></View>}
    {typing&&p.manual&&<View style={s.keyboard}>
      <TextInput ref={keyboard} accessibilityLabel="远程输入" value={draft} onChangeText={setDraft} secureTextEntry autoCorrect={false} autoCapitalize="none" placeholder="输入文字" placeholderTextColor="#999" style={s.input} maxLength={1000} onSubmitEditing={()=>{if(draft&&p.input({action:'text',text:draft}))setDraft('');}} blurOnSubmit={false}/>
      {icon('send-outline','发送文字',()=>{if(draft&&p.input({action:'text',text:draft}))setDraft('');})}
      {icon('backspace-outline','退格',()=>p.input({action:'key',key:'backspace'}))}
      {icon('return-down-back-outline','回车',()=>p.input({action:'key',key:'enter'}))}
      {icon('chevron-down-outline','收起键盘',()=>setTyping(false))}
    </View>}
  </KeyboardAvoidingView>;
  return <>{!full&&content(false)}<Modal visible={full} animationType="slide" supportedOrientations={['landscape-left','landscape-right']} onRequestClose={close}><SafeAreaProvider><View style={s.modal}>{content(true)}</View></SafeAreaProvider></Modal></>;
}
const s=StyleSheet.create({floatingToolbar:{position:'absolute',top:0,left:0,right:0,zIndex:20},overlayToolbar:{alignSelf:'flex-end',justifyContent:'flex-end',padding:6,gap:6,margin:6,borderRadius:16,backgroundColor:'rgba(20,20,26,0.82)'},compactIcon:{minWidth:42,minHeight:40,paddingHorizontal:9,paddingVertical:6},showTools:{alignSelf:'flex-end',margin:8},floatingNotice:{position:'absolute',bottom:12,left:24,right:24,zIndex:10,padding:8,borderRadius:8,backgroundColor:'rgba(20,20,26,0.8)'},card:{height:500,backgroundColor:'#15151A',borderRadius:20,overflow:'hidden'},expanded:{flex:1,backgroundColor:'#15151A'},modal:{flex:1,backgroundColor:'#15151A'},toolbar:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',padding:12,gap:16},controlAction:{flex:1,maxWidth:160},aiActions:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:16,padding:12,borderTopWidth:1,borderTopColor:'#36363F'},controlStatus:{flex:1,color:'#BBB',fontSize:12},icon:{minWidth:52,minHeight:48,borderRadius:10,borderWidth:1,borderColor:'#494953',backgroundColor:'#292930',alignItems:'center',justifyContent:'center',paddingHorizontal:12,paddingVertical:6},buttonLabel:{color:'#EEE',fontSize:11,marginTop:3},screen:{flex:1,backgroundColor:'#000'},wait:{color:'#AAA',padding:20},error:{color:'#FF8F9F',padding:8},keyboard:{flexDirection:'row',alignItems:'center'},input:{flex:1,color:'#FFF',padding:12,minWidth:60}});
