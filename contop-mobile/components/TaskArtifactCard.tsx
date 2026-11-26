import React, { useState } from 'react';
import { View, Pressable, Share } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import Text from './Text';
import type { ExecutionEntry } from '../types';

export default function TaskArtifactCard({ entry }: { entry: ExecutionEntry }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const meta = entry.metadata ?? {};
  async function share() {
    setBusy(true); setError('');
    try {
      const uri = String(meta.uri || '');
      if (!uri.startsWith(FileSystem.documentDirectory + 'task-files/')) throw new Error('Invalid file');
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists) throw new Error('Missing file');
      await Share.share({ url: uri, title: String(meta.name) });
    } catch { setError('文件打开失败，请重试。'); }
    finally { setBusy(false); }
  }
  return <View style={{ padding: 14, backgroundColor: '#F5F7FA', borderRadius: 12, marginVertical: 8 }}>
    <Text style={{ fontWeight: '600', color: '#20242A' }}>已收到文件 · {String(meta.name)}</Text>
    <Text style={{ color: '#667085', marginVertical: 6 }}>{Number(meta.size)} 字节 · 来自本地电脑</Text>
    <Pressable disabled={busy} onPress={() => void share()} accessibilityRole="button">
      <Text style={{ color: '#095BB9', paddingVertical: 6 }}>{busy ? '正在打开…' : '保存或分享文件'}</Text>
    </Pressable>
    {!!error && <Text>{error}</Text>}
  </View>;
}
