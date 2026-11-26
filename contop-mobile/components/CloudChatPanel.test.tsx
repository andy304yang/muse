import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import CloudChatPanel from './CloudChatPanel';
jest.mock('./ChatComposer', () => (p: any) => {const {Pressable,Text}=require('react-native');return <Pressable onPress={p.onSend} disabled={p.sendDisabled}><Text>测试发送</Text></Pressable>;});
jest.mock('./ComputerActivityCard', () => () => null);
jest.mock('./MarkdownContent', () => ({ children }: { children: string }) => { const {Text}=require('react-native'); return <Text>{children}</Text>; });

test('daily reports remain separate from live cloud tasks and hide empty-chat hint', () => {
  const props: any = {state:{configured:true,running:false,stopping:false,events:[],confirmations:[],reports:[{id:'daily',title:'今日',body:'交付运营看板',created_at:1}]},connected:true,keyboardHeight:0,request:jest.fn(),draft:'',setDraft:jest.fn()};
  const view=render(<CloudChatPanel {...props}/>);
  expect(screen.getByText('每日待办 · 今日')).toBeTruthy();
  expect(screen.getByText('交付运营看板')).toBeTruthy();
  expect(screen.queryByText('交给云端的 jerry助手')).toBeNull();
  view.rerender(<CloudChatPanel {...props} state={{...props.state, events:[{id:1,type:'user',answer:'当前任务'},{id:2,type:'agent_result',answer:'任务结果'}]}}/>);
  expect(screen.getByText('交付运营看板')).toBeTruthy();
  expect(screen.getByText('任务结果')).toBeTruthy();
  expect(props.request).not.toHaveBeenCalled();
});

 test('phone request is handled on iPhone and never forwarded as a cloud computer command',()=>{const request=jest.fn(),setDraft=jest.fn(),onPhoneSend=jest.fn(()=>true);render(<CloudChatPanel {...({state:null,connected:false,keyboardHeight:0,request,setDraft,draft:'日报加入手机提醒事项，明天上午9点',onPhoneSend} as any)}/>);fireEvent.press(screen.getByText('测试发送'));expect(onPhoneSend).toHaveBeenCalled();expect(setDraft).toHaveBeenCalledWith('');expect(request).not.toHaveBeenCalled();});

test('subscription choice targets cloud only and displays Mac dependency', () => {
 const request=jest.fn();
 const props:any={state:{configured:true,provider:'openai',events:[],confirmations:[]},connected:true,keyboardHeight:0,request,draft:'',setDraft:jest.fn()};
 const view=render(<CloudChatPanel {...props}/>);
 fireEvent.press(screen.getByLabelText('云端使用 Codex 订阅'));
 expect(request).toHaveBeenCalledWith('model-config',{provider:'codex'});
 view.rerender(<CloudChatPanel {...props} state={{...props.state,provider:'codex',requires_mac:true}}/>);
 expect(screen.getByText('云端模型：Codex 订阅 · Mac 须在线')).toBeTruthy();
 expect(screen.queryByLabelText('云端使用 Codex 订阅')).toBeNull();
});

test('live QR remains visible on expiry and is removed after login',()=>{
 const event={id:1,type:'agent_login_qr',app:'微信',status:'waiting',message:'等待手机确认',qr_image:'aW1hZ2U=',expires_at:Date.now()/1000+30};
 const props:any={state:{configured:true,running:true,events:[event],confirmations:[]},connected:true,keyboardHeight:0,request:jest.fn(),draft:'',setDraft:jest.fn()};
 const view=render(<CloudChatPanel {...props}/>);
 expect(screen.getByLabelText('微信登录二维码')).toBeTruthy();
 view.rerender(<CloudChatPanel {...props} state={{...props.state,events:[{...event,status:'completed',message:'已登录，继续任务'}]}}/>);
 expect(screen.queryByLabelText('微信登录二维码')).toBeNull();
 expect(screen.getByText('已登录，继续任务')).toBeTruthy();
 view.rerender(<CloudChatPanel {...props} state={{...props.state,events:[{...event,expires_at:0}]}}/>);
 expect(screen.getByLabelText('微信登录二维码')).toBeTruthy();
 expect(screen.getByText('二维码已过期，正在刷新，请稍候…')).toBeTruthy();
});
