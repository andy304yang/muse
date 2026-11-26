import React, { useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, TextInput, Modal, RefreshControl } from 'react-native';
import { PhoneConnections } from './PhonePlanner';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type WorkspaceTab = 'inbox' | 'chat' | 'devices' | 'connections' | 'skills' | 'ideas';
export type DeviceScope = 'local' | 'cloud';
export type CloudDevice = { state: 'ready' | 'unconfigured' | 'unavailable'; name: string; message: string };
export type WorkspaceSnapshot = {
  connections: { id: string; name: string; state: string; message: string; skill?: string; service_key?: string }[];
  skills: { name: string; description: string; enabled: boolean }[];
  error?: string;
};
export const WORKSPACE_TABS: { key: WorkspaceTab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'chat', label: '聊天', icon: 'chatbubble-outline' },
  { key: 'devices', label: '设备', icon: 'desktop-outline' },
  { key: 'connections', label: '连接', icon: 'link-outline' },
  { key: 'skills', label: 'Skill', icon: 'shapes-outline' },
  { key: 'ideas', label: '点子', icon: 'bulb-outline' },
];
const CONNECTION_LABELS: Record<string, string> = { connected: '已检测到登录', logged_in: '已检测到登录', checking: '检查中', waiting_scan: '等待扫码', needs_user: '需要处理', error: '检查失败', not_checked: '尚未检查', pending_verification: '待验证', unknown: '待确认' };
const IDEAS = [
  { icon: 'sunny-outline', title: '把今天安排得轻松一点', detail: '整理今天要做的事，排好先后顺序。', prompt: '帮我梳理今天要做的事。先问我有哪些安排，再一起排出优先级。' },
  { icon: 'globe-outline', title: '替我查清楚再做决定', detail: '比较资料、提炼差异，把来源一起留下。', prompt: '我想研究一个主题，请先问我主题和关注点，再帮我查找资料、比较结论并附上来源。' },
  { icon: 'mail-outline', title: '一封更好读的邮件', detail: '把零散想法整理成清楚、自然的表达。', prompt: '帮我起草一封邮件。先问我收件人、目的和需要包含的信息，完成后让我审阅。' },
  { icon: 'folder-open-outline', title: '让电脑里的文件有条理', detail: '先看看文件，给我一份整理建议。', prompt: '帮我整理电脑上的文件。先问我要整理的文件夹，只分析并提出方案，得到我的确认后再移动文件。' },
  { icon: 'color-palette-outline', title: '把一个想法变成作品', detail: '从一句灵感开始，一起把细节补完整。', prompt: '我有一个创意想法，请先和我讨论用途、风格与交付形式，再帮我把它完善成方案。' },
];

type Props = {
  tab: WorkspaceTab; onTab: (tab: WorkspaceTab) => void;
  chat: React.ReactNode; device: React.ReactNode; cloudDesktop?: React.ReactNode;
  inbox?: React.ReactNode; unreadCount?: number;
  connectionIssue?: string;
  cloudConnected?: boolean; connected: boolean; connecting: boolean; hasPairing: boolean;
  deviceScope: DeviceScope; onDeviceScope: (scope: DeviceScope) => void;
  cloudDevice: CloudDevice | null; cloudRefreshing: boolean; onCloudRefresh: () => void;
  cloudSnapshot?: WorkspaceSnapshot | null;
  keyboardVisible: boolean; snapshot: WorkspaceSnapshot | null; refreshing: boolean;
  onRefresh: () => void; onPair: () => void; onRetry: () => void;
  onDraft: (text: string, target?: DeviceScope) => void; onNewChat: () => void;
  onHistory: () => void; onDisconnect?: () => void; onSettings: () => void;
};

export function DodoAvatar({ large = false }: { large?: boolean }) {
  return <View style={[s.avatar, large && s.avatarLarge]} accessibilityLabel="jerry助手">
    <View style={s.face}><View style={s.eye} /><View style={s.eye} /></View>
    <View style={s.smile} />
  </View>;
}

export default function DodoWorkspace(p: Props) {
  const insets = useSafeAreaInsets();
  const [menu, setMenu] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<{ title: string; detail: string; prompt: string; target?: DeviceScope } | null>(null);
  const chooseTab = (tab: WorkspaceTab) => { setQuery(''); p.onTab(tab); };
  const empty = (icon: keyof typeof Ionicons.glyphMap, heading: string, detail: string) => <View style={s.empty}>
    <Ionicons name={icon} size={46} color="#B0B0B5" /><Text style={s.emptyTitle}>{heading}</Text><Text style={s.emptyText}>{detail}</Text>
  </View>;
  const skillTitle = (name: string) => {
    const connection = p.snapshot?.connections.find(item => item.skill === name);
    return connection ? `${connection.name} 连接` : name === 'iphone-mirroring' ? 'iPhone 镜像' : name;
  };
  const list = () => {
    if (p.tab === 'ideas') return <ScrollView contentContainerStyle={s.list} showsVerticalScrollIndicator={false}>
      <Text style={s.pageTitle}>从一个点子开始</Text><Text style={s.subtitle}>把想做的事，交给 jerry助手 一起完成。</Text>
      {IDEAS.map(item => <Pressable key={item.title} accessibilityRole="button" accessibilityLabel={item.title} style={s.idea} onPress={() => p.onDraft(item.prompt)}>
        <View style={s.ideaIcon}><Ionicons name={item.icon as keyof typeof Ionicons.glyphMap} size={26} color="#323237" /></View>
        <View style={s.flex}><Text style={s.rowTitle}>{item.title}</Text><Text style={s.rowDetail}>{item.detail}</Text></View>
        <Ionicons name="arrow-up-outline" size={19} color="#8E8E93" style={{ transform: [{ rotate: '45deg' }] }} />
      </Pressable>)}
    </ScrollView>;
    const isSkills = p.tab === 'skills';
    const snapshots = { local: p.connected ? p.snapshot : null, cloud: p.cloudConnected ? p.cloudSnapshot : null };
    const groups: { key: string; name: string; entries: Partial<Record<DeviceScope, WorkspaceSnapshot['connections'][number]>> }[] = [];
    for (const target of ['local', 'cloud'] as const) {
      const snapshot = snapshots[target];
      for (const item of snapshot?.error ? [] : snapshot?.connections ?? []) {
        const key = item.service_key || (item.id.startsWith('ugc-') ? `legacy:${item.name.trim().toLowerCase()}` : `builtin:${item.id}`);
        let group = groups.find(group => group.key === key && !group.entries[target]);
        if (!group) { group = { key, name: item.name, entries: {} }; groups.push(group); }
        group.entries[target] = item;
      }
    }
    const connections = groups.filter(group => `${group.name} ${Object.values(group.entries).map(item => item.message).join(' ')}`.toLowerCase().includes(query.toLowerCase()));
    const skills = p.snapshot?.skills.filter(c => `${c.name} ${c.description}`.toLowerCase().includes(query.toLowerCase())) ?? [];
    return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.list}
      refreshControl={<RefreshControl refreshing={p.refreshing} onRefresh={p.onRefresh} tintColor="#18181B" />}>
      <View style={s.headingRow}><Text style={s.pageTitle}>{isSkills ? 'jerry助手 的技能' : '连接你的世界'}</Text>
        <Pressable onPress={p.onRefresh} accessibilityLabel="刷新列表" style={s.smallButton}><Ionicons name="refresh-outline" size={21} color="#18181B" /></Pressable>
      </View>
      <Text style={s.subtitle}>{isSkills ? '来自你的电脑，随时用在对话里。' : '每个服务都有本地与云端，两端独立登录。'}</Text>
      {!isSkills && <PhoneConnections onDraft={text=>p.onDraft(text,'cloud')}/>}
      <View style={s.search}><Ionicons name="search-outline" size={19} color="#99999F" /><TextInput accessibilityLabel={isSkills ? '搜索技能' : '搜索连接'} placeholder={isSkills ? '搜索 Skill' : '搜索连接'} placeholderTextColor="#99999F" value={query} onChangeText={setQuery} style={s.searchInput} /></View>
      {(!p.connected && (isSkills || !p.cloudConnected)) ? <>{empty('cloud-offline-outline', '连接电脑后查看', isSkills ? '连接你的 Mac，查看已安装的 Skill。' : '连接你的 Mac，查看服务与登录状态。')}<Pressable onPress={() => chooseTab('devices')} style={s.primary}><Text style={s.primaryText}>前往设备</Text></Pressable></>
        : isSkills && p.snapshot?.error ? <>{empty('alert-circle-outline', '暂时无法加载', p.snapshot.error)}</>
        : (isSkills ? !p.snapshot : !p.snapshot && !p.cloudSnapshot) ? empty('sync-outline', p.refreshing ? '正在同步…' : '暂未收到电脑数据', '下拉刷新，重新读取电脑端列表。')
        : isSkills ? skills.length ? skills.map(item => <Pressable key={item.name} style={s.row} onPress={() => setSelected({ title: skillTitle(item.name), detail: `${item.description}\n\n${item.enabled ? '已在电脑端启用。' : '尚未启用，请在电脑端 Skill 页面启用后使用。'}`, prompt: item.enabled ? `请使用「${skillTitle(item.name)}」这个 Skill 帮我完成任务，先向我确认具体需求。` : '' })} accessibilityRole="button">
          <View style={s.listIcon}><Ionicons name="sparkles-outline" size={23} color="#55555C" /></View><View style={s.flex}><Text style={s.rowTitle}>{skillTitle(item.name)}</Text><Text numberOfLines={2} style={s.rowDetail}>{item.description}</Text><Text style={s.state}>{item.enabled ? '已启用' : '未启用'}</Text></View><Ionicons name="chevron-forward" size={17} color="#B5B5BB" />
        </Pressable>) : empty('search-outline', query ? '没有找到这个 Skill' : '还没有 Skill', query ? '换一个关键词试试。' : '在电脑端添加 Skill 后，它们会显示在这里。')
        : connections.length ? connections.map((group, index) => <View key={`${group.key}:${index}`} style={s.connectionCard}>
          <Text style={s.rowTitle}>{group.name}</Text>
          {(['local', 'cloud'] as const).map(target => {
            const item = group.entries[target];
            const label = target === 'local' ? '本地电脑' : '云电脑';
            const snapshot = snapshots[target];
            const available = target === 'local' ? p.connected : p.cloudConnected;
            const message = !available ? '电脑未连接，状态未确认。' : snapshot?.error || (!snapshot ? '尚未收到连接列表，请刷新重试。' : item?.message || '尚未创建此连接，请在电脑端添加。');
            return <Pressable key={target} style={s.connectionPanel} accessibilityRole="button" accessibilityLabel={`${group.name} · ${label}`} onPress={() => setSelected({
              title: `${group.name} · ${label}`, detail: message, target,
              prompt: item && available && !snapshot?.error ? `请使用 ${item.skill || group.name} 检查我的 ${group.name} 连接状态。如果需要登录，请告诉我如何完成。` : '',
            })}>
              <View style={s.headingRow}><Text style={s.connectionLabel}>{label}</Text><Ionicons name={target === 'local' ? 'laptop-outline' : 'cloud-outline'} size={19} color="#74747C" /></View>
              <Text style={s.state}>{item ? CONNECTION_LABELS[item.state] ?? '待确认' : !available || snapshot?.error ? '状态未确认' : snapshot ? '尚未创建' : '等待同步'}</Text>
              <Text style={s.rowDetail} numberOfLines={3}>{message}</Text>
              {!!item && available && !snapshot?.error && <Text style={s.connectionAction}>检查连接 ›</Text>}
            </Pressable>;
          })}
        </View>) : empty('link-outline', query ? '没有找到这个连接' : '还没有添加服务', query ? '换一个关键词试试。' : '在电脑端「连接」添加常用服务后，这里会同步显示。')}
      {!isSkills && (['local', 'cloud'] as const).map(target => snapshots[target]?.error ? <Text key={target} style={s.rowDetail}>{target === 'local' ? '本地电脑' : '云电脑'}：{snapshots[target]?.error}</Text> : null)}
      <Text style={s.footerNote}>{isSkills ? '安装与启停可在电脑端 Skill 页面管理。' : '本地与云端分别管理登录，操作会进入对应电脑的聊天。'}</Text>
    </ScrollView>;
  };
  return <View style={s.root}>
    <View style={s.header}>
      <Pressable testID="workspace-menu" accessibilityLabel="打开聊天菜单" onPress={() => setMenu(true)} style={s.circle}><Ionicons name="menu-outline" size={27} color="#18181B" /></Pressable>
      <View style={s.identity}><DodoAvatar /><Text style={s.name}>jerry助手</Text></View>
      <View style={{ flexDirection: 'row', gap: 8 }}><Pressable accessibilityLabel={`消息中心${p.unreadCount ? `，${p.unreadCount} 条未读` : ''}`} onPress={() => chooseTab('inbox')} style={s.circle}><Ionicons name="notifications-outline" size={23} color="#18181B" />{!!p.unreadCount && <View style={{ position: 'absolute', top: 5, right: 5, minWidth: 16, height: 16, paddingHorizontal: 3, borderRadius: 8, backgroundColor: '#7066C4', alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 10, color: '#fff' }}>{p.unreadCount > 99 ? '99+' : p.unreadCount}</Text></View>}</Pressable>
      <Pressable accessibilityLabel={p.tab === 'chat' ? '新建聊天' : '设置'} onPress={p.tab === 'chat' ? p.onNewChat : p.onSettings} style={s.circle}><Ionicons name={p.tab === 'chat' ? 'create-outline' : 'options-outline'} size={24} color="#18181B" /></Pressable></View>
    </View>
    <View style={s.content}>
      {p.tab === 'inbox' ? p.inbox : p.tab === 'chat' ? p.chat : p.tab === 'devices' ? <>
        <View accessibilityRole="tablist" style={s.deviceSwitcher}>
          {([{ key: 'local', label: '本地设备', icon: 'laptop-outline' }, { key: 'cloud', label: '云端设备', icon: 'cloud-outline' }] as const).map(item => <Pressable key={item.key} accessibilityRole="tab" accessibilityLabel={item.label} accessibilityState={{ selected: p.deviceScope === item.key }} onPress={() => p.onDeviceScope(item.key)} style={[s.deviceChoice, p.deviceScope === item.key && s.deviceSelected]}><Ionicons name={item.icon} size={20} color={p.deviceScope === item.key ? '#29272F' : '#93909A'} /><Text style={[s.deviceLabel, p.deviceScope === item.key && s.deviceLabelSelected]}>{item.label}</Text></Pressable>)}
        </View>
        {p.deviceScope === 'cloud' ? <ScrollView contentContainerStyle={s.cloudPage} refreshControl={<RefreshControl refreshing={p.cloudRefreshing} onRefresh={p.onCloudRefresh} tintColor="#777080" />}>
          <View style={s.headingRow}><Text style={s.pageTitle}>我的云电脑</Text><Pressable accessibilityLabel="刷新云端设备" onPress={p.onCloudRefresh} style={s.smallButton}><Ionicons name="refresh-outline" size={21} color="#55515D" /></Pressable></View>
          <Text style={s.subtitle}>查看云端设备与连接状态。</Text>
          {!(p.cloudConnected && p.cloudDevice?.state === 'ready' && p.cloudDesktop) && <View style={s.cloudCard}><View style={s.cloudIllustration}><Ionicons name="cloud-outline" size={76} color="#AAA4B7" /><View style={s.cloudComputer}><Ionicons name="desktop-outline" size={37} color="#686172" /></View></View>
            <Text style={s.cloudName}>{p.cloudConnected && p.cloudDevice ? p.cloudDevice.name : '云端设备'}</Text>
            <Text style={s.cloudStatus}>{!p.cloudConnected ? '正在连接云电脑' : p.cloudRefreshing ? '正在检查…' : p.cloudDevice?.state === 'ready' ? '云电脑已就绪' : p.cloudDevice?.state === 'unconfigured' ? '尚未配置' : p.cloudDevice?.state === 'unavailable' ? '暂时无法连接' : '等待同步'}</Text>
            <Text style={s.cloudDetail}>{!p.cloudConnected ? p.cloudDevice?.message ?? '正在直接连接云电脑。' : p.cloudDevice?.message ?? '下拉刷新，检查云端设备。'}</Text>
          </View>}
          {p.cloudConnected && p.cloudDevice?.state === 'ready' && p.cloudDesktop}
          {p.cloudDevice?.state === 'unconfigured' && <Pressable style={s.primary} onPress={() => p.onDeviceScope('local')}><Text style={s.primaryText}>首次同步云端授权</Text></Pressable>}
        </ScrollView> : <>
        <View style={s.deviceHeader}><View style={s.flex}><Text style={s.pageTitle}>我的本地电脑</Text><Text style={s.subtitle}>{p.connected ? 'Mac 已连接' : p.connecting ? '正在连接 Mac…' : p.hasPairing ? 'Mac 暂未连接' : '添加你的第一台电脑'}</Text></View>
          <Pressable accessibilityLabel="扫码添加或更新电脑" onPress={p.onPair} style={s.circle}><Ionicons name="qr-code-outline" size={23} color="#18181B" /></Pressable></View>
        {p.connected ? p.device : <View style={s.deviceEmpty}>{empty('desktop-outline', p.connecting ? '正在寻找你的电脑' : '把电脑装进口袋', '在 Mac 上打开 jerry助手，扫码配对后，就可以在这里查看桌面、接管操作。')}
          {!!p.connectionIssue && <Text style={s.secondaryText}>{p.connectionIssue}</Text>}
          <Pressable style={s.primary} onPress={p.hasPairing ? p.onRetry : p.onPair}><Text style={s.primaryText}>{p.hasPairing ? '重新连接' : '扫码连接电脑'}</Text></Pressable>
          {p.hasPairing && <Pressable onPress={p.onPair} style={s.textButton}><Text style={s.secondaryText}>输入连接码 / 扫码更新</Text></Pressable>}
          <Text style={s.footerNote}>支持同一 Wi-Fi 和蜂窝网络</Text></View>}
        </>}
      </> : list()}
    </View>
    {!p.keyboardVisible && <View style={[s.dockArea, { paddingBottom: Math.max(insets.bottom, 10) }]}><View accessibilityRole="tablist" style={s.dock}>
      {WORKSPACE_TABS.map(t => <Pressable key={t.key} testID={`workspace-tab-${t.key}`} accessibilityRole="tab" accessibilityLabel={t.label} accessibilityState={{ selected: t.key === p.tab }} onPress={() => chooseTab(t.key)} style={[s.tab, t.key === p.tab && s.activeTab]}><Ionicons name={t.icon} size={25} color={t.key === p.tab ? '#18181B' : '#717177'} /><Text style={[s.tabText, t.key === p.tab && s.activeText]}>{t.label}</Text></Pressable>)}
    </View></View>}
    <Modal visible={menu || !!selected} transparent animationType="fade" onRequestClose={() => { setMenu(false); setSelected(null); }}>
      <Pressable style={s.backdrop} accessibilityLabel="关闭面板" onPress={() => { setMenu(false); setSelected(null); }} />
      <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 24) }]}><View style={s.handle} />
        {selected ? <><Text style={s.sheetTitle}>{selected.title}</Text><ScrollView style={{ maxHeight: 300 }}><Text style={s.sheetBody}>{selected.detail}</Text></ScrollView>{!!selected.prompt && <Pressable style={s.primary} onPress={() => { p.onDraft(selected.prompt, selected.target); setSelected(null); }}><Text style={s.primaryText}>在聊天中使用</Text></Pressable>}</> : <><Text style={s.sheetTitle}>你的 jerry助手</Text>{[
          ['新建聊天', 'create-outline', p.onNewChat], ['聊天记录', 'time-outline', p.onHistory], ['模型与设置', 'options-outline', p.onSettings],
          ...(p.onDisconnect ? [['断开本地电脑', 'log-out-outline', p.onDisconnect]] : []),
        ].map(([label, icon, action]) => <Pressable key={label as string} style={s.menuRow} onPress={() => { setMenu(false); (action as () => void)(); }}><Ionicons name={icon as keyof typeof Ionicons.glyphMap} size={23} color="#18181B" /><Text style={s.rowTitle}>{label as string}</Text></Pressable>)}</>}
      </View>
    </Modal>
  </View>;
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#FCFCFC' }, flex: { flex: 1 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingHorizontal: 22, paddingTop: 10, paddingBottom: 16 },
  circle: { width: 44, height: 44, borderRadius: 24, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.035, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } },
  identity: { alignItems: 'center' }, name: { fontSize: 17, fontWeight: '600', color: '#18181B', marginTop: 7 },
  avatar: { width: 48, height: 48, borderRadius: 19, backgroundColor: '#E9E8F0', alignItems: 'center', justifyContent: 'center', borderWidth: 3, borderColor: '#F3F2F7' }, avatarLarge: { width: 70, height: 70, borderRadius: 27 },
  face: { flexDirection: 'row', gap: 13 }, eye: { width: 4, height: 6, borderRadius: 3, backgroundColor: '#39353F' }, smile: { width: 10, height: 5, borderBottomWidth: 1.5, borderColor: '#39353F', borderBottomLeftRadius: 7, borderBottomRightRadius: 7, marginTop: 5 },
  content: { flex: 1 }, list: { paddingHorizontal: 24, paddingBottom: 24 }, pageTitle: { fontSize: 25, fontWeight: '700', color: '#18181B', letterSpacing: -0.6 }, subtitle: { fontSize: 14, lineHeight: 21, color: '#8C8C92', marginTop: 8, marginBottom: 20 },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, smallButton: { padding: 10 },
  search: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderRadius: 25, backgroundColor: '#F0F0F3', marginBottom: 15, gap: 9 }, searchInput: { flex: 1, minHeight: 46, color: '#18181B', fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 19, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#E5E5E9' }, listIcon: { width: 43, height: 43, borderRadius: 15, backgroundColor: '#F0F0F3', alignItems: 'center', justifyContent: 'center' }, serviceLetter: { fontSize: 21, fontWeight: '600', color: '#55555C' }, rowTitle: { fontSize: 17, fontWeight: '600', lineHeight: 24, color: '#202024' }, rowDetail: { fontSize: 14, lineHeight: 21, color: '#8C8C92', marginTop: 6 }, state: { fontSize: 11, marginTop: 8, color: '#74747C' },
  connectionCard: { borderWidth: 1, borderColor: '#E5E5E9', borderRadius: 20, padding: 16, marginBottom: 16 },
  connectionPanel: { backgroundColor: '#F0F0F3', borderRadius: 14, padding: 14, marginTop: 12 },
  connectionLabel: { fontSize: 15, fontWeight: '600', color: '#323237' },
  connectionAction: { fontSize: 13, color: '#315FA8', marginTop: 12 },
  idea: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 23, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#E5E5E9' }, ideaIcon: { width: 32, paddingTop: 3 },
  empty: { alignItems: 'center', paddingHorizontal: 22, paddingVertical: 52 }, emptyTitle: { fontSize: 19, fontWeight: '600', color: '#77777F', marginTop: 20 }, emptyText: { fontSize: 14, color: '#99999F', textAlign: 'center', lineHeight: 23, marginTop: 10 }, footerNote: { color: '#A0A0A6', fontSize: 12, lineHeight: 19, textAlign: 'center', paddingTop: 25 },
  primary: { alignSelf: 'center', borderRadius: 25, paddingHorizontal: 30, minHeight: 48, justifyContent: 'center', backgroundColor: '#242427', marginTop: 15 }, primaryText: { color: '#FFFFFF', fontSize: 15, fontWeight: '600' }, secondaryText: { fontSize: 14, color: '#77777F' }, textButton: { padding: 17, alignSelf: 'center' },
  deviceSwitcher: { flexDirection: 'row', marginHorizontal: 24, marginBottom: 22, padding: 5, borderRadius: 24, backgroundColor: '#F0EEF3', gap: 5 }, deviceChoice: { flex: 1, flexDirection: 'row', gap: 7, minHeight: 43, alignItems: 'center', justifyContent: 'center', borderRadius: 20 }, deviceSelected: { backgroundColor: '#FFFFFF' }, deviceLabel: { fontSize: 14, color: '#93909A' }, deviceLabelSelected: { color: '#29272F', fontWeight: '600' },
  cloudPage: { paddingHorizontal: 24, paddingBottom: 28 }, cloudCard: { backgroundColor: '#F3F1F6', borderRadius: 28, alignItems: 'center', paddingHorizontal: 24, paddingVertical: 34 }, cloudIllustration: { height: 120, width: 140, alignItems: 'center', justifyContent: 'center', marginBottom: 16 }, cloudComputer: { position: 'absolute', bottom: 0, right: 4, width: 68, height: 60, backgroundColor: '#FCFBFE', borderRadius: 18, alignItems: 'center', justifyContent: 'center' }, cloudName: { color: '#302D36', fontSize: 21, fontWeight: '600' }, cloudStatus: { marginTop: 14, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 14, backgroundColor: '#E8E4EE', color: '#726A80', fontSize: 12 }, cloudDetail: { marginTop: 19, textAlign: 'center', fontSize: 14, lineHeight: 23, color: '#928B9E' }, cloudNotice: { flexDirection: 'row', gap: 9, marginTop: 22, paddingHorizontal: 5 }, cloudNoticeText: { flex: 1, color: '#96909E', fontSize: 13, lineHeight: 21 },
  deviceHeader: { flexDirection: 'row', paddingHorizontal: 24, alignItems: 'center' }, deviceEmpty: { flex: 1, paddingHorizontal: 24, justifyContent: 'center', paddingBottom: 30 },
  dockArea: { paddingHorizontal: 16, paddingTop: 10, backgroundColor: '#FCFCFC' }, dock: { flexDirection: 'row', backgroundColor: '#FFFFFF', padding: 5, borderRadius: 36, shadowColor: '#000000', shadowOpacity: 0.06, shadowRadius: 20, shadowOffset: { width: 0, height: 3 }, borderWidth: 1, borderColor: '#F4F4F6' }, tab: { flex: 1, minHeight: 59, alignItems: 'center', justifyContent: 'center', borderRadius: 29, gap: 4 }, activeTab: { backgroundColor: '#EDEDEF' }, tabText: { fontSize: 10, color: '#8C8C92', fontWeight: '500' }, activeText: { color: '#18181B' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.15)' }, sheet: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: '#FCFCFC', borderTopLeftRadius: 30, borderTopRightRadius: 30, paddingHorizontal: 27, paddingTop: 12 }, handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: '#D4D4D8', alignSelf: 'center', marginBottom: 24 }, sheetTitle: { fontSize: 24, fontWeight: '700', color: '#18181B', marginBottom: 18 }, sheetBody: { fontSize: 16, lineHeight: 26, color: '#75757D' }, menuRow: { minHeight: 62, flexDirection: 'row', gap: 17, alignItems: 'center' },
});
