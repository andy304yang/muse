import React, { useState, useMemo } from 'react';
import {
  View,
  Pressable,
  Modal,
  ScrollView,
  Image,
  StyleSheet,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import Text from './Text';
import ExecutionEntryCard from './ExecutionEntryCard';
import TextShimmer from './TextShimmer';
import ComputerActivityCard from './ComputerActivityCard';
import type { ExecutionEntry } from '../types';

type Props = {
  entries: ExecutionEntry[];
  isActive: boolean;
  connected?: boolean;
  controlMode?: string;
  onOpenComputer?: () => void;
};

/**
 * Collapsible "CONTOP DESKTOP" group - terminal-style subprocess view.
 *
 * Collapsed: header with step count + status.
 * Expanded: terminal-style command boxes. Tap any step to open detail modal.
 */
export default function DesktopAgentGroup({ entries, isActive, connected, controlMode, onOpenComputer }: Props): React.JSX.Element {
  const [isManualExpanded, setIsManualExpanded] = useState(false);
  const [modalEntry, setModalEntry] = useState<ExecutionEntry | null>(null);

  const stepCount = entries.filter((e) => e.type === 'agent_progress').length;
  const resultEntry = entries.find((e) => e.type === 'agent_result');
  const hasError = entries.some(
    (e) => e.type === 'agent_progress' && e.metadata?.status === 'failed',
  );
  // Extract model from first entry; backend from last (can change mid-execution)
  const modelEntry = entries.find((e) => e.metadata?.model);
  const model = modelEntry?.metadata?.model as string | undefined;
  const lastBackendEntry = [...entries].reverse().find((e) => e.metadata?.backend);
  const backend = lastBackendEntry?.metadata?.backend as string | undefined;

  // Find the latest running tool detail for collapsed shimmer
  const runningDetail = useMemo(() => {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e.type === 'agent_progress' && e.metadata?.status === 'running') {
        return e.content;
      }
    }
    return null;
  }, [entries]);

  // Auto-expand when group contains a pending confirmation (AC #1, subtask 6.1)
  const hasPendingConfirmation = useMemo(
    () => entries.some((e) => e.type === 'agent_confirmation' && e.metadata?.status === 'pending'),
    [entries],
  );
  const isExpanded = isManualExpanded || hasPendingConfirmation;

  return (
    <View testID="desktop-agent-group" style={s.container}>
      {/* Header - always visible */}
      <Pressable onPress={() => setIsManualExpanded(!isManualExpanded)} style={s.header}>
        <View style={s.headerLeft}>
          <Ionicons name="desktop-outline" size={13} color="#6B7280" />
          {isActive
            ? <TextShimmer style={s.headerLabel} testID="group-active-shimmer">jerry助手 · 本地电脑</TextShimmer>
            : <Text style={s.headerLabel}>jerry助手 · 本地电脑</Text>
          }
          {stepCount > 0 && (
            <Text style={s.stepBadge}>{stepCount} 步</Text>
          )}
          {/* Amber indicator when collapsed with pending confirmation (subtask 6.2) */}
          {!isExpanded && hasPendingConfirmation && (
            <View testID="pending-confirmation-indicator" style={s.amberDot} />
          )}
        </View>
        <View style={s.headerRight}>
          {!isActive && !hasError && resultEntry && (
            <Ionicons name="checkmark-circle" size={14} color="#22C55E" />
          )}
          {!isActive && hasError && (
            <Ionicons name="warning" size={14} color="#F59E0B" />
          )}
          <Ionicons
            name={isExpanded ? 'chevron-up' : 'chevron-down'}
            size={14}
            color="#6B7280"
          />
        </View>
      </Pressable>

      {entries.some(e => e.type === 'agent_progress' || e.type === 'agent_confirmation') && <ComputerActivityCard entries={entries} isActive={isActive} connected={connected} controlMode={controlMode} onOpenComputer={onOpenComputer} />}

      {/* Running tool detail - visible when collapsed */}
      {!isExpanded && isActive && runningDetail && (
        <View style={s.runningDetail}>
          <Ionicons name="terminal-outline" size={11} color="#168348" />
          <TextShimmer style={s.runningDetailText} numberOfLines={1} testID="group-running-detail">
            {runningDetail}
          </TextShimmer>
        </View>
      )}

      {/* Model/backend subtitle - inside container, below header */}
      {isExpanded && (model || backend) && (
        <View style={s.modelSubtitle}>
          {model && (
            <Text style={s.modelSubtitleText} numberOfLines={1}>
              {model}
            </Text>
          )}
          {backend && (
            <Text style={s.backendSubtitleText} numberOfLines={1}>
              {backend}
            </Text>
          )}
        </View>
      )}

      {/* Expanded: terminal-style step list */}
      {isExpanded && (
        <View style={s.body}>
          {entries.map((entry) => (
            <ChildEntry key={entry.id} entry={entry} onPress={() => setModalEntry(entry)} />
          ))}
        </View>
      )}

      {/* Detail modal */}
      {modalEntry && (
        <CommandDetailModal entry={modalEntry} onClose={() => setModalEntry(null)} />
      )}
    </View>
  );
}

/** Truncatable result row with show more/less toggle. */
function ResultRow({ content }: { content: string }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const isTruncated = content.length > 200;
  const displayContent = isTruncated && !isExpanded
    ? content.slice(0, 200) + '...'
    : content;

  return (
    <View style={s.resultRow}>
      <Text style={s.resultLabel}>结果</Text>
      <Text style={s.resultText}>{displayContent}</Text>
      {isTruncated && (
        <Pressable testID="result-show-more" onPress={() => setIsExpanded(!isExpanded)}>
          <View style={s.showMoreRow}>
            <Text style={s.showMoreText}>
              {isExpanded ? "收起" : "展开"}
            </Text>
            <Ionicons
              name={isExpanded ? 'chevron-up' : 'chevron-down'}
              size={12}
              color="#095BB9"
            />
          </View>
        </Pressable>
      )}
    </View>
  );
}

/** Route entry to the right renderer. */
function ChildEntry({ entry, onPress }: { entry: ExecutionEntry; onPress: () => void }): React.JSX.Element {
  if (entry.type === 'agent_progress') {
    return <TerminalStep entry={entry} onPress={onPress} />;
  }
  if (entry.type === 'agent_result') {
    return <ResultRow content={entry.content} />;
  }
  if (entry.type === 'agent_confirmation' || entry.type === 'agent_artifact') {
    // Render the full interactive InterventionCard inside the group
    return <ExecutionEntryCard entry={entry} isLastThinking={false} />;
  }
  return <View />;
}

const STEP_ICON_COLOR: Record<string, string> = {
  running: '#4ADE80',
  completed: '#4ADE80',
  failed: '#EF4444',
  cancelled: '#6B7280',
};

/** Terminal-style command step - shows command, truncated output, status. */
function TerminalStep({ entry, onPress }: { entry: ExecutionEntry; onPress: () => void }) {
  const meta = entry.metadata ?? {};
  const tool = (meta.tool as string) ?? '';
  const status = (meta.status as string) ?? 'running';
  const command = (meta.command as string) || entry.content;
  const stdout = (meta.stdout as string) ?? '';
  const stderr = (meta.stderr as string) ?? '';
  const imageB64 = (meta.image_b64 as string) ?? '';
  const stepModel = (meta.model as string) ?? '';
  const stepBackend = (meta.backend as string) ?? '';
  const hasOutput = stdout.length > 0 || stderr.length > 0;
  const isScreen = tool === 'observe_screen';
  const isUIContext = tool === 'get_ui_context';
  const isObservation = isScreen || isUIContext;

  return (
    <Pressable onPress={onPress} style={s.termBox}>
      {/* Command line */}
      <View style={s.termHeader}>
        <Ionicons
          name={isScreen ? 'eye-outline' : isUIContext ? 'list-outline' : 'terminal-outline'}
          size={11}
          color={STEP_ICON_COLOR[status] ?? '#4ADE80'}
        />
        {status === 'running'
          ? <TextShimmer style={s.termCommand} numberOfLines={2}>
            {isScreen ? 'observe_screen（屏幕截图）' : isUIContext ? 'get_ui_context（辅助功能）' : command}
          </TextShimmer>
          : <Text style={s.termCommand} numberOfLines={2}>
            {isScreen ? 'observe_screen（屏幕截图）' : isUIContext ? 'get_ui_context（辅助功能）' : command}
          </Text>
        }
        <View style={s.termStatus}>
          {status === 'completed' && <Ionicons name="checkmark-circle" size={12} color="#22C55E" />}
          {status === 'failed' && <Ionicons name="close-circle" size={12} color="#EF4444" />}
          {status === 'cancelled' && <Ionicons name="stop-circle" size={12} color="#6B7280" />}
        </View>
      </View>

      {/* Model/backend per step */}
      {(stepModel || stepBackend) ? (
        <View style={s.termModelRow}>
          {stepModel ? <Text style={s.termModelText}>{stepModel}</Text> : null}
          {stepBackend ? <Text style={s.termBackendText}>{stepBackend}</Text> : null}
        </View>
      ) : null}

      {/* Screenshot thumbnail for observe_screen */}
      {isScreen && imageB64.length > 0 && (
        <Image
          source={{ uri: `data:image/jpeg;base64,${imageB64}` }}
          style={s.screenThumb}
          resizeMode="contain"
        />
      )}

      {/* Truncated output preview */}
      {hasOutput && (
        <Text style={s.termOutput} numberOfLines={3}>
          {stdout || stderr}
        </Text>
      )}

      {/* Cancelled indicator when no output was captured */}
      {status === 'cancelled' && !hasOutput && (
        <Text style={s.cancelledLabel}>已取消</Text>
      )}

      {/* Tap hint */}
      {(hasOutput || command.length > 60 || isObservation) && (
        <Text style={s.tapHint}>点击查看详情</Text>
      )}
    </Pressable>
  );
}

/** Full-screen modal showing command + output details. */
function CommandDetailModal({ entry, onClose }: { entry: ExecutionEntry; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const meta = entry.metadata ?? {};
  const tool = (meta.tool as string) ?? '';
  const step = meta.step as number | undefined;
  const status = (meta.status as string) ?? '';
  const command = (meta.command as string) || entry.content;
  const stdout = (meta.stdout as string) ?? '';
  const stderr = (meta.stderr as string) ?? '';
  const imageB64 = (meta.image_b64 as string) ?? '';
  const exitCode = meta.exit_code as number | undefined;
  const durationMs = meta.duration_ms as number | undefined;
  const isProgress = entry.type === 'agent_progress';
  const isScreen = tool === 'observe_screen';

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[m.container, { paddingTop: insets.top }]}>
        {/* Header bar */}
        <View style={m.header}>
          <View style={m.headerLeft}>
            <Ionicons name="terminal-outline" size={16} color="#69717F" />
            <Text style={m.headerTitle}>
              {step ? `步骤 ${step}` : '详情'} - {tool}
            </Text>
          </View>
          <Pressable onPress={onClose} hitSlop={12}>
            <Ionicons name="close" size={20} color="#69717F" />
          </Pressable>
        </View>

        {/* Status bar */}
        {isProgress && (
          <View style={m.statusBar}>
            {status === 'completed' && <Ionicons name="checkmark-circle" size={14} color="#22C55E" />}
            {status === 'failed' && <Ionicons name="close-circle" size={14} color="#EF4444" />}
            {status === 'cancelled' && <Ionicons name="stop-circle" size={14} color="#6B7280" />}
            {status === 'running'
              ? <TextShimmer style={[m.statusText, { color: STEP_ICON_COLOR[status] ?? '#22C55E' }]}>{status}</TextShimmer>
              : <Text style={[m.statusText, { color: STEP_ICON_COLOR[status] ?? '#22C55E' }]}>
                {status}
              </Text>
            }
            {exitCode !== undefined && (
              <Text style={m.metaText}>退出码 {exitCode}</Text>
            )}
            {durationMs !== undefined && (
              <Text style={m.metaText}>{durationMs}毫秒</Text>
            )}
          </View>
        )}

        <ScrollView style={m.scroll} contentContainerStyle={[m.scrollContent, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          {/* Command section */}
          {isProgress && command ? (
            <View style={m.section}>
              <Text style={m.sectionLabel}>命令</Text>
              <View style={m.codeBlock}>
                <Text style={m.codeText} selectable>{command}</Text>
              </View>
            </View>
          ) : null}

          {/* Screenshot section for observe_screen */}
          {isScreen && imageB64.length > 0 ? (
            <View style={m.section}>
              <Text style={m.sectionLabel}>屏幕截图</Text>
              <Image
                source={{ uri: `data:image/jpeg;base64,${imageB64}` }}
                style={m.screenshotImage}
                resizeMode="contain"
              />
            </View>
          ) : null}

          {/* stdout section */}
          {stdout ? (
            <View style={m.section}>
              <Text style={m.sectionLabel}>输出</Text>
              <View style={m.codeBlock}>
                <Text style={m.codeText} selectable>{stdout}</Text>
              </View>
            </View>
          ) : null}

          {/* stderr section */}
          {stderr ? (
            <View style={m.section}>
              <Text style={m.sectionLabel}>错误输出</Text>
              <View style={[m.codeBlock, { borderColor: '#7F1D1D' }]}>
                <Text style={[m.codeText, { color: '#B42332' }]} selectable>{stderr}</Text>
              </View>
            </View>
          ) : null}

          {/* Non-progress entries (result, confirmation) */}
          {!isProgress && entry.content ? (
            <View style={m.section}>
              <Text style={m.sectionLabel}>{entry.type.toUpperCase().replace('AGENT_', '')}</Text>
              <View style={m.codeBlock}>
                <Text style={m.codeText} selectable>{entry.content}</Text>
              </View>
            </View>
          ) : null}

          {/* Empty state */}
          {isProgress && !stdout && !stderr && !(isScreen && imageB64.length > 0) && (
            <Text style={m.emptyText}>暂无输出。</Text>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

// ── Inline styles ──────────────────────────────────────────────────────────

const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const s = StyleSheet.create({
  container: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E0E4EA',
    borderRadius: 24,
    marginBottom: 16,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: '#6B7280',
    letterSpacing: 1,
  },
  stepBadge: {
    fontSize: 10,
    color: '#4B5563',
  },
  modelSubtitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  modelSubtitleText: {
    fontSize: 10,
    color: '#69717F',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  backendSubtitleText: {
    fontSize: 10,
    color: '#095BB9',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  runningDetail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  runningDetailText: {
    flex: 1,
    fontSize: 12,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    color: '#6B7280',
  },
  amberDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#F59E0B',
    marginLeft: 4,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  body: {
    paddingHorizontal: 12,
    paddingBottom: 12,
    gap: 6,
    borderTopWidth: 1,
    borderTopColor: '#1a1a1a',
  },

  // ── Terminal step box ──
  termBox: {
    backgroundColor: '#F5F6F8',
    borderWidth: 1,
    borderColor: '#E0E4EA',
    borderRadius: 8,
    padding: 10,
    marginTop: 6,
  },
  termHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  termCommand: {
    flex: 1,
    fontSize: 12,
    fontFamily: mono,
    color: '#3E4958',
    lineHeight: 18,
  },
  termStatus: {
    width: 16,
    alignItems: 'center',
    paddingTop: 2,
  },
  termOutput: {
    fontSize: 11,
    fontFamily: mono,
    color: '#6B7280',
    lineHeight: 16,
    marginTop: 6,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#E0E4EA',
  },
  screenThumb: {
    width: '100%',
    height: 80,
    borderRadius: 4,
    marginTop: 6,
    backgroundColor: '#FFFFFF',
  },
  cancelledLabel: {
    fontSize: 11,
    fontFamily: mono,
    color: '#6B7280',
    fontStyle: 'italic',
    marginTop: 6,
  },
  termModelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
  termModelText: {
    fontSize: 9,
    color: '#69717F',
    fontFamily: mono,
  },
  termBackendText: {
    fontSize: 9,
    color: '#095BB9',
    fontFamily: mono,
  },
  tapHint: {
    fontSize: 9,
    color: '#4B5563',
    marginTop: 4,
    textAlign: 'right',
  },

  // ── Result / confirmation rows ──
  resultRow: {
    paddingTop: 6,
    marginTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#1a1a1a',
  },
  resultLabel: {
    fontSize: 10,
    fontWeight: '500',
    color: '#4B5563',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  resultText: {
    fontSize: 12,
    color: '#6B7280',
    lineHeight: 17,
  },
  showMoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  showMoreText: {
    fontSize: 12,
    color: '#095BB9',
  },
});

// ── Modal styles ──

const m = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#1a1a1a',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#3E4958',
  },
  statusBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#1a1a1a',
  },
  statusText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#22C55E',
    textTransform: 'capitalize',
  },
  metaText: {
    fontSize: 11,
    color: '#6B7280',
    fontFamily: mono,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 16,
  },
  section: {
    gap: 6,
  },
  sectionLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: '#6B7280',
    letterSpacing: 1,
  },
  codeBlock: {
    backgroundColor: '#F5F6F8',
    borderWidth: 1,
    borderColor: '#E0E4EA',
    borderRadius: 8,
    padding: 12,
  },
  codeText: {
    fontSize: 12,
    fontFamily: mono,
    color: '#3E4958',
    lineHeight: 18,
  },
  screenshotImage: {
    width: '100%',
    aspectRatio: 16 / 9,
    borderRadius: 8,
    backgroundColor: '#F5F6F8',
  },
  emptyText: {
    fontSize: 12,
    color: '#4B5563',
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: 24,
  },
});
