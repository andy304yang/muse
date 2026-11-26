import React from 'react';
import { Text } from 'react-native';
import { render, screen, fireEvent } from '@testing-library/react-native';
import DodoWorkspace from './DodoWorkspace';
import ChatComposer from './ChatComposer';
const props = () => ({ tab: 'chat' as const, onTab: jest.fn(), chat: <Text>聊天内容</Text>, device: <Text>电脑画面</Text>, connected: false, connecting: false, hasPairing: false, keyboardVisible: false, snapshot: null, refreshing: false, deviceScope: 'local' as const, onDeviceScope: jest.fn(), cloudDevice: null, cloudRefreshing: false, onCloudRefresh: jest.fn(), onRefresh: jest.fn(), onPair: jest.fn(), onRetry: jest.fn(), onDraft: jest.fn(), onNewChat: jest.fn(), onHistory: jest.fn(), onSettings: jest.fn() });
test('chat is the primary surface with five accessible tabs', () => {
 const p=props(); render(<DodoWorkspace {...p}/>); expect(screen.getByText('聊天内容')).toBeTruthy(); expect(screen.queryByText('电脑画面')).toBeNull();
 for (const [key,label] of [['chat','聊天'],['devices','设备'],['connections','连接'],['skills','Skill'],['ideas','点子']]) { fireEvent.press(screen.getByRole('tab',{name:label})); expect(p.onTab).toHaveBeenLastCalledWith(key); }
});
test('device pairing, reconnect and live viewport use the real callbacks', () => {
 const p=props(); const {rerender}=render(<DodoWorkspace {...p} tab="devices"/>); fireEvent.press(screen.getByText('扫码连接电脑')); expect(p.onPair).toHaveBeenCalled();
 rerender(<DodoWorkspace {...p} tab="devices" hasPairing/>); fireEvent.press(screen.getByText('重新连接')); expect(p.onRetry).toHaveBeenCalled();
 rerender(<DodoWorkspace {...p} tab="devices" connected/>); expect(screen.getByText('电脑画面')).toBeTruthy();
});
test('ideas prepare a draft without sending or executing it', () => {
 const p=props(); render(<DodoWorkspace {...p} tab="ideas"/>); fireEvent.press(screen.getByLabelText('让电脑里的文件有条理')); expect(p.onDraft).toHaveBeenCalledWith(expect.stringContaining('得到我的确认后再移动文件'));
});
test('real skills are searchable and disabled skills cannot be invoked', () => {
 render(<DodoWorkspace {...props()} tab="skills" connected snapshot={{connections:[],skills:[{name:'my-skill',description:'我的技能',enabled:false},{name:'active-skill',description:'已配置',enabled:true}]}}/>);
 fireEvent.changeText(screen.getByLabelText('搜索技能'),'my-skill'); expect(screen.queryByText('active-skill')).toBeNull(); fireEvent.press(screen.getByText('my-skill')); expect(screen.getByText(/尚未启用，请在电脑端/)).toBeTruthy(); expect(screen.queryByText('在聊天中使用')).toBeNull();
});
test('offline catalog does not present cached state as current', () => {
 render(<DodoWorkspace {...props()} tab="connections" snapshot={{connections:[{id:'x',name:'Example',state:'connected',message:'old'}],skills:[]}}/>); expect(screen.queryByText('Example')).toBeNull(); expect(screen.getByText('连接电脑后查看')).toBeTruthy();
});
test('keyboard hides the dock without removing chat', () => { render(<DodoWorkspace {...props()} keyboardVisible/>); expect(screen.queryByRole('tab')).toBeNull(); expect(screen.getByText('聊天内容')).toBeTruthy(); });
test('composer sends, records and stops; busy state prevents duplicate send', () => {
 const p={value:'',onChange:jest.fn(),onSend:jest.fn(),onMic:jest.fn(),onMore:jest.fn(),onStop:jest.fn(),busy:false,transcribing:false,recording:false,onCancelVoice:jest.fn(),onSendVoice:jest.fn()};
 const {rerender}=render(<ChatComposer {...p}/>); fireEvent.press(screen.getByLabelText('语音输入')); expect(p.onMic).toHaveBeenCalled();
 rerender(<ChatComposer {...p} value="hello"/>); fireEvent.press(screen.getByLabelText('发送消息')); expect(p.onSend).toHaveBeenCalledTimes(1);
 rerender(<ChatComposer {...p} value="hello" busy/>); fireEvent.press(screen.getByLabelText('发送消息')); expect(p.onSend).toHaveBeenCalledTimes(1); fireEvent.press(screen.getByLabelText('停止执行')); expect(p.onStop).toHaveBeenCalled();
 rerender(<ChatComposer {...p} recording/>); fireEvent.press(screen.getByLabelText('完成录音')); expect(p.onSendVoice).toHaveBeenCalled();
});

test('local and cloud selectors isolate the device views and never reuse local video as cloud', () => {
 const p=props(); const {rerender}=render(<DodoWorkspace {...p} tab="devices" connected/>);
 expect(screen.getByText('电脑画面')).toBeTruthy(); fireEvent.press(screen.getByRole('tab',{name:'云端设备'})); expect(p.onDeviceScope).toHaveBeenCalledWith('cloud');
 rerender(<DodoWorkspace {...p} tab="devices" connected={false} cloudConnected deviceScope="cloud" cloudDesktop={<Text>云端真实画面</Text>} cloudDevice={{state:'ready',name:'我的云电脑',message:'你的云端设备已连接。'}}/>);
 expect(screen.queryByText('电脑画面')).toBeNull(); expect(screen.getByText('云端真实画面')).toBeTruthy(); expect(screen.queryByText(/手机端云桌面画面暂未接入/)).toBeNull();
 fireEvent.press(screen.getByLabelText('刷新云端设备')); expect(p.onCloudRefresh).toHaveBeenCalled();
 fireEvent.press(screen.getByRole('tab',{name:'本地设备'})); expect(p.onDeviceScope).toHaveBeenLastCalledWith('local');
 rerender(<DodoWorkspace {...p} tab="devices" deviceScope="cloud" cloudDevice={{state:'ready',name:'cached cloud',message:'old'}}/>);
 expect(screen.queryByText('云电脑已就绪')).toBeNull(); expect(screen.queryByText('cached cloud')).toBeNull(); expect(screen.getByText('正在连接云电脑')).toBeTruthy();
});

test('services pair local and cloud with independent state and cloud draft routing', () => {
 const p=props(); const item={id:'ugc-local',service_key:'custom:github',name:'GitHub',state:'connected',message:'本地已登录',skill:'local-skill'};
 render(<DodoWorkspace {...p} tab="connections" connected cloudConnected snapshot={{connections:[item],skills:[]}} cloudSnapshot={{connections:[{...item,id:'ugc-cloud',message:'云端需要登录',state:'needs_user',skill:'cloud-skill'}],skills:[]}}/>);
 expect(screen.getAllByText('GitHub')).toHaveLength(1);
 expect(screen.getByText('本地已登录')).toBeTruthy(); expect(screen.getByText('云端需要登录')).toBeTruthy();
 fireEvent.press(screen.getByLabelText('GitHub · 云电脑'));
 fireEvent.press(screen.getByText('在聊天中使用'));
 expect(p.onDraft).toHaveBeenCalledWith(expect.stringContaining('cloud-skill'), 'cloud');
});
test('cloud catalog remains visible when Mac is offline and missing counterpart is explicit', () => {
 const p=props(); const cloud={connections:[{id:'qq-mail',name:'QQ 邮箱',state:'connected',message:'云端已登录'}],skills:[]};
 const {rerender}=render(<DodoWorkspace {...p} tab="connections" cloudConnected cloudSnapshot={cloud}/>);
 expect(screen.getByText('QQ 邮箱')).toBeTruthy(); expect(screen.getByText('电脑未连接，状态未确认。')).toBeTruthy();
 rerender(<DodoWorkspace {...p} tab="connections" connected cloudConnected snapshot={{connections:[],skills:[]}} cloudSnapshot={cloud}/>);
 expect(screen.getByText('尚未创建')).toBeTruthy();
});
