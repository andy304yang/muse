import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import useControlStore from '../stores/useControlStore';
import type { ControlAction } from '../types';

type Props = {
  onRequest: (action: ControlAction) => void;
  onType: (text: string) => boolean;
  compact?: boolean;
};

export default function HumanControlBar({ onRequest, compact = false }: Props) {
  const { state, pending, manualAck, ready, foreground, notice } = useControlStore();
  const manual = manualAck && ready && foreground;
  const waiting = state?.mode === 'waiting_for_human';
  const enabled = ready && foreground && !pending;
  const title = !ready ? '控制未连接' : !foreground ? '控制已关闭'
    : pending === 'takeover' || state?.mode === 'pausing' ? '正在暂停 Agent，等待电脑确认'
      : pending === 'resume' ? '正在请求继续任务'
        : manual ? '你正在操作这台电脑'
          : waiting ? '任务已暂停，需要你处理'
            : state?.mode === 'agent' ? 'Agent 控制中' : '控制已关闭';
  const reason = notice || (waiting
    ? `请在真实桌面完成验证或其他人工步骤。${state?.reason || '处理完成后，再继续任务。'}`
    : manual ? '在下方滑动移动鼠标，轻点点击。'
      : state?.reason || '接管后可操作同一桌面，确认前不会发送输入。');

  return (
    <View style={styles.bar} testID="human-control-bar">
      <View style={compact ? styles.compact : undefined}>
      <View style={compact ? { flex: 1 } : undefined}>
      <Text style={styles.brand}>jerry助手</Text>
      <Text style={[styles.title, waiting && styles.attention]} accessibilityLiveRegion="polite">{title}</Text>
      {(!compact || !manual) && <Text style={styles.reason}>{reason}</Text>}
      </View>
      <View style={styles.actions}>
        {!manual && (
          <Pressable accessibilityRole="button" testID="takeover-button" disabled={!enabled}
            style={[styles.button, waiting && styles.takeover, !enabled && styles.disabled]}
            onPress={() => onRequest('takeover')}>
            <Text style={styles.buttonText}>{pending === 'takeover' ? '等待接管确认…' : '我来接管'}</Text>
          </Pressable>
        )}
        {state?.resumable && (
          <Pressable accessibilityRole="button" testID="resume-control-button" disabled={!enabled}
            style={[styles.button, !enabled && styles.disabled]} onPress={() => onRequest('resume')}>
            <Text style={styles.buttonText}>处理好了，继续任务</Text>
          </Pressable>
        )}
        {(manual || pending) && (
          <Pressable accessibilityRole="button" testID="release-control-button" style={styles.secondary}
            onPress={() => onRequest('release')}>
            <Text style={styles.secondaryText}>{state?.resumable ? '关闭控制，保持暂停' : '关闭控制'}</Text>
          </Pressable>
        )}
      </View>
      </View>

    </View>
  );
}

const styles = StyleSheet.create({
  bar: { backgroundColor: '#FFFFFF', paddingHorizontal: 16, paddingVertical: 10, gap: 6 },
  compact: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  brand: { color: '#69717F', fontSize: 12, fontWeight: '600' },
  title: { color: '#20242C', fontSize: 16, fontWeight: '600' },
  attention: { color: '#A65F0C' },
  reason: { color: '#606A78', fontSize: 12, lineHeight: 18 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  button: { backgroundColor: '#2563EB', paddingHorizontal: 14, minHeight: 44, justifyContent: 'center', borderRadius: 10 },
  takeover: { backgroundColor: '#C2410C' },
  buttonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  secondary: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  secondaryText: { color: '#606A78', fontSize: 12 },
  disabled: { opacity: 0.45 },
});
