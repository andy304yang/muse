import React, { useState } from 'react';
import { View, Text, Pressable, ScrollView, Modal, StyleSheet, RefreshControl } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MarkdownContent from './MarkdownContent';
import type { InboxController, InboxMessage } from '../hooks/useInbox';
const labels: Record<string, string> = { returned: '已返回结果', needs_review: '需要检查', waiting_for_user: '需要处理', interrupted: '执行中断', cancelled: '已停止' };
const attention = (m: InboxMessage) => ['needs_review', 'waiting_for_user', 'interrupted'].includes(m.status);
const date = (n: number) => new Date(n * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
export default function InboxPanel({ local, cloud, onOpen }: { local: InboxController; cloud: InboxController; onOpen: (scope: 'local' | 'cloud') => void }) {
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<{ message: InboxMessage; scope: 'local' | 'cloud' } | null>(null);
  const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  const insets = useSafeAreaInsets();
  const sources = { local, cloud };
  const count = (local.state?.unread_count || 0) + (cloud.state?.unread_count || 0);
  const messages = (['local', 'cloud'] as const).flatMap(scope => (sources[scope].state?.messages || []).map(message => ({ scope, message })))
    .sort((a, b) => b.message.created_at - a.message.created_at)
    .filter(({ message: m }) => filter === 'unread' ? !m.seen_at : filter === 'attention' ? attention(m) : true);
  const refresh = () => { void local.refresh(); void cloud.refresh(); };
  async function open(scope: 'local' | 'cloud', item: InboxMessage) {
    if (busy) return; setBusy(true); setNotice('');
    try { const message = await sources[scope].detail(item.id); setSelected({ message, scope }); await sources[scope].read(item.id); }
    catch (e) { setNotice((e as Error).message); } finally { setBusy(false); }
  }
  async function readAll() {
    if (busy) return; setBusy(true); setNotice('');
    const results = await Promise.allSettled([local, cloud].filter(s => s.connected && s.state).map(s => s.read()));
    if (results.some(r => r.status === 'rejected')) setNotice('部分已读状态未同步，请刷新重试。');
    setBusy(false);
  }
  return <View style={{ flex: 1 }}><ScrollView contentContainerStyle={s.list} refreshControl={<RefreshControl refreshing={local.pending || cloud.pending} onRefresh={refresh} />}>
    <View style={s.heading}><Text style={s.title}>消息中心</Text><Pressable accessibilityRole="button" disabled={busy || !count} onPress={() => void readAll()} style={s.action}><Text style={{ color: count ? '#5D5A8D' : '#aaa' }}>全部已读</Text></Pressable></View>
    <Text style={s.subtitle}>{count ? `${count} 条未读` : '任务结果与异常提醒，都在这里'}</Text>
    <View style={s.filters}>{[['all', '全部'], ['unread', '未读'], ['attention', '异常与待处理']].map(([value, label]) => <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: filter === value }} onPress={() => setFilter(value)} style={[s.filter, filter === value && s.active]}><Text style={s.filterText}>{label}</Text></Pressable>)}</View>
    {(['local', 'cloud'] as const).map(scope => sources[scope].error ? <Text key={scope} style={s.notice}>{scope === 'local' ? '本地电脑' : '云电脑'}：{sources[scope].error}</Text> : null)}
    {!!notice && <Text accessibilityRole="alert" style={s.notice}>{notice}</Text>}
    {!messages.length && <View style={s.empty}><Ionicons name="mail-open-outline" size={38} color="#aaa" /><Text style={s.subtitle}>{local.pending || cloud.pending ? '正在同步消息…' : filter === 'unread' ? '当前没有未读消息' : filter === 'attention' ? '当前没有异常提醒' : '任务返回结果后会显示在这里'}</Text></View>}
    {messages.map(({ message: m, scope }) => <Pressable accessibilityRole="button" disabled={busy} key={`${scope}:${m.id}`} onPress={() => void open(scope, m)} style={s.row}>
      <View style={[s.icon, attention(m) && { backgroundColor: '#fff1e5' }]}><Ionicons name={attention(m) ? 'alert-outline' : 'document-text-outline'} size={21} color={attention(m) ? '#b96a31' : '#85828e'} /></View>
      <View style={{ flex: 1, gap: 7 }}><View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>{!m.seen_at && <View style={s.dot} />}<Text numberOfLines={2} style={[s.rowTitle, !m.seen_at && { fontWeight: '700' }]}>{m.title}</Text></View><Text numberOfLines={2} style={s.preview}>{m.body.replace(/[#*`]/g, '')}</Text><Text style={s.meta}>{scope === 'cloud' ? '云电脑' : '本地电脑'} · {labels[m.status] || m.status}{'\n'}{date(m.created_at)}</Text></View>
    </Pressable>)}
    {(local.state?.next || cloud.state?.next) && <Pressable style={s.action} onPress={() => { void local.refresh(true); void cloud.refresh(true); }}><Text style={s.subtitle}>加载更早的消息</Text></Pressable>}
  </ScrollView>
  <Modal visible={!!selected} animationType="slide" onRequestClose={() => setSelected(null)}><View style={[s.detail, { paddingTop: Math.max(insets.top, 20), paddingBottom: Math.max(insets.bottom, 16) }]}>
    <View style={s.heading}><Text style={s.subtitle}>消息详情</Text><Pressable accessibilityRole="button" style={s.action} onPress={() => setSelected(null)}><Text>关闭</Text></Pressable></View>
    <ScrollView><Text style={s.title}>{selected?.message.title}</Text><Text style={s.subtitle}>{selected ? `${labels[selected.message.status] || selected.message.status} · ${date(selected.message.created_at)}` : ''}</Text><MarkdownContent>{selected?.message.body || ''}</MarkdownContent></ScrollView>
    {!!notice && <Text style={s.notice}>{notice}</Text>}
    <Pressable style={s.primary} onPress={() => { if (selected) onOpen(selected.scope); setSelected(null); }}><Text style={{ color: '#fff' }}>前往对应电脑聊天</Text></Pressable>
  </View></Modal></View>;
}
const s = StyleSheet.create({
  list: { paddingHorizontal: 24, paddingBottom: 30 }, heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }, title: { fontSize: 25, fontWeight: '700', color: '#222228' }, subtitle: { fontSize: 13, lineHeight: 21, color: '#92929d', marginVertical: 10 }, action: { padding: 12, minHeight: 44, alignItems: 'center', justifyContent: 'center' }, filters: { flexDirection: 'row', gap: 5, marginVertical: 12 }, filter: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 20 }, active: { backgroundColor: '#ececf0' }, filterText: { fontSize: 13, color: '#63636e' }, notice: { fontSize: 12, color: '#aa754c', lineHeight: 19, marginVertical: 5 }, empty: { alignItems: 'center', paddingVertical: 65 }, row: { flexDirection: 'row', gap: 13, paddingVertical: 20, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#e5e5eb' }, icon: { width: 36, height: 36, backgroundColor: '#f0eff4', borderRadius: 12, alignItems: 'center', justifyContent: 'center' }, rowTitle: { flex: 1, fontSize: 15, lineHeight: 22, color: '#303038', fontWeight: '500' }, preview: { fontSize: 13, lineHeight: 21, color: '#85858f' }, meta: { fontSize: 11, lineHeight: 18, color: '#aaaab4' }, dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#6c63db' }, detail: { flex: 1, paddingHorizontal: 24, backgroundColor: '#fff' }, primary: { minHeight: 48, borderRadius: 25, backgroundColor: '#28282e', alignItems: 'center', justifyContent: 'center', marginTop: 12 },
});
