import { describeConnectionFailure } from '../../services/connectionCode';
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { StyleSheet, View, ScrollView, Pressable, StatusBar, Keyboard, Platform, AppState, Alert, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import * as ScreenOrientation from 'expo-screen-orientation';
import useAIStore from '../../stores/useAIStore';
import useControlStore from '../../stores/useControlStore';
import HumanControlBar from '../../components/HumanControlBar';
import DodoWorkspace, { type WorkspaceTab, type WorkspaceSnapshot, type DeviceScope, type CloudDevice, DodoAvatar } from '../../components/DodoWorkspace';
import ChatComposer from '../../components/ChatComposer';
import PhonePlanner from '../../components/PhonePlanner';
import {isPhoneRequest,planFromChat,type PhonePlan} from '../../services/phonePlanner';
import CloudChatPanel from '../../components/CloudChatPanel';
import { useCloudConnection } from '../../hooks/useCloudConnection';
import { useInbox } from '../../hooks/useInbox';
import InboxPanel from '../../components/InboxPanel';
import { useCloudChat } from '../../hooks/useCloudChat';
import CloudDesktop from '../../components/CloudDesktop';
import { useCloudDesktop } from '../../hooks/useCloudDesktop';
import { useWebRTC } from '../../hooks/useWebRTC';
import { useConversation } from '../../hooks/useConversation';
import { getPairingToken, getApiKeyAvailability, clearPairingToken, clearAllApiKeys } from '../../services/secureStorage';
import { RemoteScreen, ScreenContainer, Text, ViewLayoutManager, HamburgerMenu, ExecutionThread, ExecutionInputBar, QuickActionBar, ManualControlOverlay } from '../../components';
import { useVoiceCapture } from '../../hooks/useVoiceCapture';
import { useOrientation } from '../../hooks/useOrientation';
import { Ionicons } from '@expo/vector-icons';
import * as sessionStorage from '../../services/sessionStorage';
import { loadAISettings } from '../../services/aiSettings';
import { registerDeviceControlSender } from '../../services/deviceControl';
import { consumeTempPayload } from '../../services/tempPayloadBridge';
import type { DataChannelMessage, ExecutionEntry, LayoutMode, SessionMeta, ProviderAuth } from '../../types';

const generateId = () => Date.now().toString(36) + Math.random().toString(36).slice(2);

/** Build session_context entries from execution entries, including tool_summary prefix. */
function buildSessionContextEntries(entries: ExecutionEntry[]): { role: string; text: string }[] {
  return entries
    .filter((e) => e.type === 'user_message' || e.type === 'ai_response')
    .map((e) => {
      const role = e.type === 'user_message' ? 'user' : 'model';
      const ts = e.metadata?.toolSummary as string[] | undefined;
      const toolInfo = ts?.length ? `[Desktop agent used: ${ts.join('\n')}]\n\n` : '';
      return { role, text: toolInfo + e.content };
    });
}

function computeToolStats(entries: ExecutionEntry[]): {
  executed: number; blocked: number; errors: number;
  byTool?: Record<string, number>; byResult?: Record<string, number>;
} {
  const toolResults = entries.filter((e) => e.type === 'tool_result');
  const byTool: Record<string, number> = {};
  const byResult: Record<string, number> = {};
  for (const e of entries) {
    if (e.type !== 'agent_progress') continue;
    const tool = e.metadata?.tool as string | undefined;
    const result = e.metadata?.execution_result as string | undefined;
    if (tool) byTool[tool] = (byTool[tool] ?? 0) + 1;
    if (result) byResult[result] = (byResult[result] ?? 0) + 1;
  }
  return {
    executed: toolResults.filter((e) => e.metadata?.status === 'success').length,
    blocked: toolResults.filter((e) => e.metadata?.status === 'sandboxed').length,
    errors: toolResults.filter((e) => e.metadata?.status === 'error').length,
    byTool: Object.keys(byTool).length > 0 ? byTool : undefined,
    byResult: Object.keys(byResult).length > 0 ? byResult : undefined,
  };
}

export default function SessionScreen(): React.JSX.Element {
  const router = useRouter();
  const { connectionStatus, aiState, layoutMode, orientation, executionEntries = [], suggestedActions, providerAuth } = useAIStore();
  const isManualMode = useControlStore((s) => s.manualAck && s.ready && s.foreground);
  const localControlPending = useControlStore(s=>!!s.pending);
  const localControlNotice = useControlStore(s=>s.notice);
  const controlEpoch = useControlStore((s) => s.state?.epoch);
  const dataChannelReady = useControlStore((s) => s.ready);
  const hostPlatform = useControlStore((s) => s.state?.host_platform);
  const { connect, disconnect, sendMessage, sendFastMessage, setOnDataChannelMessage, remoteStream } = useWebRTC();
  const { audioLevel, hasPermission, startCapture, stopCapture, getAudioBuffer } = useVoiceCapture();
  const conversation = useConversation();
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('chat');
  const [chatTarget, setChatTarget] = useState<DeviceScope>('local');
  const chatTargetRef = useRef(chatTarget); chatTargetRef.current = chatTarget;
  const cloudConnection = useCloudConnection(connectionStatus === 'connected' && dataChannelReady, sendMessage);
  const [demonstrations,setDemonstrations]=useState<{id:string;name:string;phase:string;message:string}[]>([]);
  const [demoPending,setDemoPending]=useState(false);
  useEffect(()=>{
    if(!cloudConnection.connected || workspaceTab!=='devices'){setDemonstrations([]);setDemoPending(false);return;}
    const refresh=()=>cloudConnection.send('demonstrations_request',{});
    refresh();
    const interval=setInterval(refresh,3000);
    return ()=>clearInterval(interval);
  },[cloudConnection.connected,cloudConnection.send,workspaceTab]);
  const cloudChat = useCloudChat(cloudConnection.send, cloudConnection.connected, workspaceTab === 'chat');
  const localInbox = useInbox(sendMessage, connectionStatus === 'connected' && dataChannelReady, workspaceTab === 'inbox');
  const cloudInbox = useInbox(cloudConnection.send, cloudConnection.connected, workspaceTab === 'inbox');
  const [phonePlan,setPhonePlan]=useState<PhonePlan|null>(null);
  const [phoneNotice,setPhoneNotice]=useState('');
  const handlePhoneSend = useCallback((text:string) => {
    if(!isPhoneRequest(text))return false;
    Keyboard.dismiss();
    try {setPhonePlan(planFromChat(text,cloudChat.state?.reports??[]));setPhoneNotice('');}
    catch(e){setPhoneNotice((e as Error).message);}
    return true;
  },[cloudChat.state?.reports]);
  const [deviceScope, setDeviceScope] = useState<DeviceScope>('local');
  const [cloudDevice, setCloudDevice] = useState<CloudDevice | null>(null);
  const [cloudRefreshing, setCloudRefreshing] = useState(false);
  const cloudDesktop = useCloudDesktop(cloudConnection.connected && workspaceTab === 'devices' && deviceScope === 'cloud' && cloudDevice?.state === 'ready', cloudConnection.send);
  const [localEditable,setLocalEditable] = useState(false);
  const cloudMessageRef = useRef(cloudDesktop.onMessage);
  cloudMessageRef.current = cloudDesktop.onMessage;
  const [hasPairing, setHasPairing] = useState(false);
  const [workspaceSnapshot, setWorkspaceSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [cloudWorkspaceSnapshot, setCloudWorkspaceSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [workspaceRefreshing, setWorkspaceRefreshing] = useState(false);
  const [silentWindow, setSilentWindow] = useState(true);
  const [chatInput, setChatInput] = useState('');
  const [isVoiceActive, setIsVoiceActive] = useState(false);
  const voiceStartGeneration = useRef(0), voiceStarting = useRef(false);
  useEffect(() => () => {
    voiceStartGeneration.current++;
    voiceStarting.current = false;
    void stopCapture();
  }, [workspaceTab, chatTarget, stopCapture]);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isOverlayCollapsed, setIsOverlayCollapsed] = useState(false);
  const latestFrameRef = useRef<string | null>(null);
  const toolCallEntryMapRef = useRef<Map<string, string>>(new Map());
  const lastSentIntentRef = useRef<string | null>(null);
  const adkSessionIdRef = useRef<string | null>(null);
  const geminiConnectAttemptedRef = useRef(false);
  const persistDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [currentModel, setCurrentModel] = useState('');
  const [currentExecutionModel, setCurrentExecutionModel] = useState('');
  const [isSubscriptionOnly, setIsSubscriptionOnly] = useState(false);
  const [availableKeys, setAvailableKeys] = useState<Record<string, boolean>>({});

  const insets = useSafeAreaInsets();

  // Activate orientation detection - syncs orientation + preferred layout to Zustand
  useOrientation();

  // Reload current models on screen focus (e.g. returning from settings)
  useFocusEffect(
    useCallback(() => {
      loadAISettings().then((settings) => {
        setCurrentModel(settings.conversationModel);
        setCurrentExecutionModel(settings.executionModel);
        // Update active session's model if it changed
        const session = useAIStore.getState().activeSession;
        if (session && session.modelUsed !== settings.conversationModel) {
          useAIStore.getState().setActiveSession({ ...session, modelUsed: settings.conversationModel });
        }
      });
    }, []),
  );

  // Track keyboard height for manual keyboard avoidance (replaces KeyboardAvoidingView)
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(e.endCoordinates.height);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Payload ref for AppState listener - must be initialized before the listener
  const payloadRef = useRef<import('../../types').PairingPayload | null>(null);
  useEffect(() => {
    getPairingToken().then((p) => { payloadRef.current = p; });
  }, []);

  // Leaving the foreground ends user-started recording; returning never restarts it.
  useEffect(() => {
    const subscription = AppState.addEventListener?.('change', nextState => {
      if (nextState !== 'active') {
        void stopCapture();
        getAudioBuffer();
        setIsVoiceActive(false);
        if (useAIStore.getState().aiState === 'recording') useAIStore.getState().setAIState('idle');
      }
    });
    return () => subscription?.remove();
  }, [stopCapture, getAudioBuffer]);

  useEffect(() => {
    ScreenOrientation.unlockAsync();
    // Initialize default layout for session
    useAIStore.getState().setLayoutMode('split-view');
    registerDeviceControlSender(sendMessage);

    async function initConnection() {
      // Check the in-memory bridge first - the reconnecting screen passes the
      // correct payload (temp OR permanent) via the bridge before navigating here.
      // Fall back to SecureStore (permanent-only) if no bridge payload exists.
      const bridgePayload = consumeTempPayload();
      const payload = bridgePayload ?? await getPairingToken();
      setHasPairing(!!payload);
      if (!payload) {
        setAvailableKeys(await getApiKeyAvailability());
        useAIStore.getState().setConnectionStatus('disconnected');
        void conversation.connect();
        return;
      }

      // Track which providers have API keys for per-model indicators
      const keys = await getApiKeyAvailability();
      setAvailableKeys(keys);

      // Flag subscription-only mode so UI can show a hint to rescan for API keys
      const hasAnyKey = Object.values(keys).some((k) => !!k);
      const hasSubscriptionProvider = payload.pa && (payload.pa.g || payload.pa.a || payload.pa.o);
      if (!hasAnyKey && hasSubscriptionProvider) {
        setIsSubscriptionOnly(true);
      }

      // Restore provider auth from stored payload so subscription mode is active
      // before the WebRTC state_update arrives
      if (payload.pa) {
        const providerAuth: ProviderAuth = {
          gemini: { mode: payload.pa.g === 'sub' ? 'cli_proxy' : 'api_key', available: payload.pa.g === 'sub' },
          anthropic: { mode: payload.pa.a === 'sub' ? 'cli_proxy' : 'api_key', available: payload.pa.a === 'sub' },
          openai: { mode: payload.pa.o === 'sub' ? 'cli_proxy' : 'api_key', available: payload.pa.o === 'sub' },
        };
        useAIStore.getState().setProviderAuth(providerAuth);
        const existingPrefs = useAIStore.getState().mobileAuthPreference;
        if (payload.pa.g === 'sub' && !existingPrefs.gemini) useAIStore.getState().setMobileAuthPreference('gemini', 'cli_proxy');
        if (payload.pa.a === 'sub' && !existingPrefs.anthropic) useAIStore.getState().setMobileAuthPreference('anthropic', 'cli_proxy');
        if (payload.pa.o === 'sub' && !existingPrefs.openai) useAIStore.getState().setMobileAuthPreference('openai', 'cli_proxy');
      }

      try {
        useAIStore.getState().setConnectionStatus('connecting');
        await connect(payload);
      } catch {
        // Keep chat available; the device tab owns pairing and connection recovery.
        useAIStore.getState().setConnectionStatus('disconnected');
        void conversation.connect();
      }
    }

    initConnection();

    return () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      conversation.close();
      disconnect({ endSession: false });
      registerDeviceControlSender(null);
      // Clear persist debounce on unmount
      if (persistDebounceRef.current) clearTimeout(persistDebounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: run once on mount
  }, []);

  // Wire confirmation response sender so InterventionCard can send via data channel
  useEffect(() => {
    useAIStore.getState().setSendConfirmationResponse((requestId, approved) => {
      return sendMessage('agent_confirmation_response', { request_id: requestId, approved });
    });
    return () => {
      useAIStore.getState().setSendConfirmationResponse(null);
    };
  }, [sendMessage]);

  // Wire data channel send function and tool call callback to Gemini
  useEffect(() => {
    conversation.setSendDataChannelMessage(sendMessage);
    conversation.setOnToolCall((name, callId, args) => {
      const entryId = generateId();
      toolCallEntryMapRef.current.set(callId, entryId);
      useAIStore.getState().addExecutionEntry({
        id: entryId,
        type: 'tool_call',
        content: `${name}(${JSON.stringify(args)})`,
        timestamp: Date.now(),
        metadata: { callId, name, status: 'pending' },
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setSendDataChannelMessage/setOnToolCall are stable useCallback refs
  }, [sendMessage]);

  // Bridge data channel messages (frame, tool_result) to Gemini
  useEffect(() => {
    setOnDataChannelMessage((message: DataChannelMessage) => {
      if (message.type === 'inbox_snapshot') localInbox.handleMessage(message);
      if (message.type === 'cloud_access') cloudConnection.onEnrollment(message);
      if (message.type === 'manual_control_result') setLocalEditable(message.payload.editable === true);
      if (message.type === 'cloud_desktop_frame' || message.type === 'cloud_desktop_result') {
        cloudMessageRef.current(message);
      } else if (message.type === 'cloud_chat_snapshot') {
        cloudChat.handleMessage(message);
      } else if (message.type === 'workspace_snapshot') {
        const payload = message.payload;
        setWorkspaceSnapshot({ connections: Array.isArray(payload.connections) ? payload.connections as WorkspaceSnapshot['connections'] : [], skills: Array.isArray(payload.skills) ? payload.skills as WorkspaceSnapshot['skills'] : [], ...(typeof payload.error === 'string' ? { error: payload.error } : {}) });
        setWorkspaceRefreshing(false);
      } else if (message.type === 'cloud_device_snapshot') {
        const payload = message.payload;
        const state = payload.state === 'ready' || payload.state === 'unconfigured' ? payload.state : 'unavailable';
        setCloudDevice({ state, name: typeof payload.name === 'string' ? payload.name : '我的云电脑', message: typeof payload.message === 'string' ? payload.message : '暂时无法读取云端设备，请稍后刷新。' });
        setCloudRefreshing(false);
      } else if (message.type === 'frame') {
        const jpegBase64 = message.payload?.jpeg_b64 as string;
        if (jpegBase64) {
          latestFrameRef.current = jpegBase64;
        }
      } else if (message.type === 'tool_result') {
        const callId = message.payload?.gemini_call_id as string;
        const name = message.payload?.name as string;
        const result = (message.payload?.result as Record<string, unknown>) ?? {};
        if (callId && name) {
          conversation.handleToolResult(callId, name, result);

          // Update corresponding tool_call entry status
          const resultStatus = (result.execution_result === 'sandboxed') ? 'sandboxed'
            : (result.error || result.execution_result === 'error') ? 'error' : 'success';
          const toolCallEntryId = toolCallEntryMapRef.current.get(callId);
          if (toolCallEntryId) {
            useAIStore.getState().updateExecutionEntry(toolCallEntryId, {
              metadata: { status: resultStatus },
            });
            toolCallEntryMapRef.current.delete(callId);
          }
          // Add tool_result entry
          useAIStore.getState().addExecutionEntry({
            id: generateId(),
            type: 'tool_result',
            content: JSON.stringify(result.output ?? result),
            timestamp: Date.now(),
            metadata: { callId, name, status: resultStatus },
          });
        }
      } else if (message.type === 'agent_result') {
        // Display execution agent output directly to user (no extra API call).
        const answer = (message.payload?.answer as string) ?? '';
        const stepsTaken = (message.payload?.steps_taken as number) ?? 0;
        const durationMs = (message.payload?.duration_ms as number) ?? 0;
        const toolSummary = (message.payload?.tool_summary as string[]) ?? undefined;
        // Persist ADK session ID for session restoration after server restart
        const adkSessionId = message.payload?.session_id as string | undefined;
        if (adkSessionId) {
          adkSessionIdRef.current = adkSessionId;
          // Save to session meta so it survives screen remounts and app restarts
          const session = useAIStore.getState().activeSession;
          if (session && session.adkSessionId !== adkSessionId) {
            const updated = { ...session, adkSessionId };
            useAIStore.getState().setActiveSession(updated);
            void sessionStorage.upsertSessionMeta(updated);
          }
        }
        if (lastSentIntentRef.current) {
          const intentText = lastSentIntentRef.current;
          lastSentIntentRef.current = null;
          // Syncs history and fires onTextResponse callback
          conversation.processAgentResult(intentText, answer, stepsTaken, durationMs, toolSummary);
        } else if (answer) {
          // Reconnection case: intent ref was lost but server completed execution.
          const store = useAIStore.getState();
          const kept = store.executionEntries.filter((e) => e.type !== 'thinking');
          store.setExecutionEntries(kept);
          store.addExecutionEntry({
            id: generateId(),
            type: 'ai_response',
            content: answer,
            timestamp: Date.now(),
          });
          store.setAIState('idle');
        }
      } else if (message.type === 'device_control_result') {
        const status = message.payload?.status as string;
        const msg = message.payload?.message as string;
        useAIStore.getState().addExecutionEntry({
          id: generateId(),
          type: 'tool_result',
          content: msg ?? (status === 'success' ? "完成" : "错误"),
          timestamp: Date.now(),
          metadata: { name: 'device_control', status: status === 'success' ? 'success' : 'error' },
        });
      } else if (
        message.type === 'conversation_response' ||
        message.type === 'conversation_stream_delta' ||
        message.type === 'conversation_stream_end'
      ) {
        conversation.handleDataChannelMessage(
          message.type,
          message.payload as Record<string, unknown>,
        );
      }
    });

    return () => setOnDataChannelMessage(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleToolResult is a stable useCallback ref
  }, [setOnDataChannelMessage]);

  // Initialize Gemini AI instance when WebRTC connects, or re-initialize
  // on disconnect for chat-only mode (conversational model without desktop).
  useEffect(() => {
    if (connectionStatus === 'connected' && !geminiConnectAttemptedRef.current) {
      geminiConnectAttemptedRef.current = true;
      conversation.connect();
    } else if (connectionStatus === 'disconnected') {
      // Re-initialize conversational model for chat-only mode, but only once per disconnect
      if (geminiConnectAttemptedRef.current) {
        geminiConnectAttemptedRef.current = false;
        conversation.connect();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- connect is a stable useCallback ref; guard via ref prevents loops
  }, [connectionStatus]);

  // Create session in memory when WebRTC connects (NOT persisted until first entry)
  useEffect(() => {
    if (connectionStatus !== 'connected' && connectionStatus !== 'disconnected') return;
    const existingSession = useAIStore.getState().activeSession;
    // Reconnection: existing session with entries → rebuild Gemini context and
    // sync conversation backstory to the fresh server-side ADK agent.
    if (existingSession) {
      const entries = useAIStore.getState().executionEntries;
      if (entries.length > 0 && connectionStatus === 'connected') {
        // Restore ADK session ID from persisted meta if ref was lost (screen remount / app restart)
        if (!adkSessionIdRef.current && existingSession.adkSessionId) {
          adkSessionIdRef.current = existingSession.adkSessionId;
        }
        conversation.restoreHistory(entries);
        sendMessage('session_context', {
          adk_session_id: adkSessionIdRef.current,
          entries: buildSessionContextEntries(entries),
        });
      }
      return;
    }
    async function init() {
      const aiSettings = await loadAISettings();
      // M2: re-check after async load - user may have disconnected during settings fetch
      if (useAIStore.getState().activeSession) return;
      const newSession: SessionMeta = {
        id: generateId(),
        startTime: Date.now(),
        entryCount: 0,
        modelUsed: aiSettings.conversationModel,
        connectionType: useAIStore.getState().connectionType ?? 'permanent',
      };
      useAIStore.getState().setActiveSession(newSession);
    }
    void init();
    // Don't persist yet - the debounced subscription will save on first entry
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: fires only when connectionStatus changes to 'connected'
  }, [connectionStatus]);

  // Debounced persistence via Zustand subscription (avoids re-renders)
  useEffect(() => {
    const unsubscribe = useAIStore.subscribe((state, prevState) => {
      if (state.executionEntries === prevState.executionEntries) return;
      const session = state.activeSession;
      if (!session || state.executionEntries.length === 0) return;
      if (persistDebounceRef.current) clearTimeout(persistDebounceRef.current);
      persistDebounceRef.current = setTimeout(() => {
        const toolStats = computeToolStats(state.executionEntries);
        void sessionStorage.saveSessionEntries(session.id, state.executionEntries);
        void sessionStorage.upsertSessionMeta({ ...session, entryCount: state.executionEntries.length, toolStats });
      }, 500);
    });
    return () => {
      unsubscribe();
      if (persistDebounceRef.current) clearTimeout(persistDebounceRef.current);
    };
  }, []); // intentional empty deps - set up once on mount

  // Reset or restore Gemini history when activeSession changes
  // (e.g., from history "Continue" or "New Session") to prevent context leak.
  const activeSessionRef = useRef<string | null>(null);
  useEffect(() => {
    const unsubscribe = useAIStore.subscribe((state) => {
      const newId = state.activeSession?.id ?? null;
      if (activeSessionRef.current && newId && newId !== activeSessionRef.current) {
        // Clear stale mappings from the previous session
        toolCallEntryMapRef.current.clear();
        if (state.executionEntries.length > 0) {
          // Restored from history - rebuild Gemini context from saved entries
          conversation.restoreHistory(state.executionEntries);
          // Restore ADK session ID so the server can resume the execution session
          adkSessionIdRef.current = state.activeSession?.adkSessionId ?? null;
          sendMessage('session_context', {
            adk_session_id: adkSessionIdRef.current,
            entries: buildSessionContextEntries(state.executionEntries),
          });
        } else {
          conversation.resetHistory();
          sendMessage('new_session', {});
          adkSessionIdRef.current = null;
        }
      }
      activeSessionRef.current = newId;
    });
    return () => unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable refs
  }, []);

  // On disconnect: stop voice, expire pending confirmations, enable chat-only mode.
  // The server kills execution on disconnect, so any pending confirmation
  // cards are stale - mark them expired so the UI stops showing action buttons.
  useEffect(() => {
    if (connectionStatus === 'disconnected') {
      stopCapture();
      setIsVoiceActive(false);
      const store = useAIStore.getState();
      // Reset aiState to idle so input bar and chat-only mode work
      if (store.aiState === 'disconnected' || store.aiState === 'executing' || store.aiState === 'processing') {
        store.setAIState('idle');
      }
      // Single-pass mutation: expire confirmations, cancel running steps, remove thinking.
      // Using one setExecutionEntries call avoids earlier updateExecutionEntry changes
      // being overwritten by a subsequent setExecutionEntries.
      const entries = store.executionEntries;
      if (entries.length > 0) {
        const hasThinking = entries.some((e) => e.type === 'thinking');
        const hasPending = entries.some((e) => e.type === 'agent_confirmation' && e.metadata?.status === 'pending');
        const hasRunning = entries.some((e) => e.type === 'agent_progress' && e.metadata?.status === 'running');
        if (hasThinking || hasPending || hasRunning) {
          const updated = entries
            .filter((e) => e.type !== 'thinking')
            .map((e) => {
              if (e.type === 'agent_confirmation' && e.metadata?.status === 'pending') {
                return { ...e, metadata: { ...e.metadata, status: 'expired' } };
              }
              if (e.type === 'agent_progress' && e.metadata?.status === 'running') {
                return { ...e, metadata: { ...e.metadata, status: 'cancelled' } };
              }
              return e;
            });
          store.setExecutionEntries(updated);
        }
      }
    }
  }, [connectionStatus, stopCapture]);

  // Receive text responses from Gemini
  useEffect(() => {
    conversation.setOnTextResponse((text: string, toolSummary?: string[]) => {
      const store = useAIStore.getState();
      // Remove stale thinking placeholder - we now have an actual response
      const kept = store.executionEntries.filter((e) => e.type !== 'thinking');
      store.setExecutionEntries(kept);
      store.addExecutionEntry({
        id: generateId(),
        type: 'ai_response',
        content: text,
        timestamp: Date.now(),
        metadata: toolSummary?.length ? { toolSummary } : undefined,
      });
    });
    return () => conversation.setOnTextResponse(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setOnTextResponse is a stable useCallback ref
  }, []);

  // Receive error messages from Gemini and display as error cards
  useEffect(() => {
    conversation.setOnError((message: string) => {
      const store = useAIStore.getState();
      store.setExecutionEntries(store.executionEntries.filter((e) => e.type !== 'thinking'));
      // Infer error_code from the classified message for icon selection
      const msgLower = message.toLowerCase();
      let errorCode = 'unknown_error';
      if (msgLower.includes('network') || msgLower.includes('网络错误')) errorCode = 'network_error';
      else if (msgLower.includes('rate limit') || msgLower.includes('频率受限') || msgLower.includes('频率超限')) errorCode = 'rate_limit';
      else if (msgLower.includes('api key') || msgLower.includes('密钥错误')) errorCode = 'auth_error';
      else if (msgLower.includes('model not found') || msgLower.includes('未找到模型')) errorCode = 'model_not_found';
      else if (msgLower.includes('timed out') || msgLower.includes('timeout') || msgLower.includes('超时')) errorCode = 'timeout';
      else if (msgLower.includes('quota') || msgLower.includes('配额')) errorCode = 'quota_exceeded';

      useAIStore.getState().addExecutionEntry({
        id: generateId(),
        type: 'agent_result',
        content: message,
        timestamp: Date.now(),
        metadata: { error_code: errorCode },
      });
    });
    return () => conversation.setOnError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setOnError is a stable useCallback ref
  }, []);

  // Enter voice mode: start audio capture
  const handleMicPress = useCallback(async () => {
    if (voiceStarting.current) return;
    voiceStarting.current = true;
    const generation = voiceStartGeneration.current;
    try {
      if (!await startCapture() || generation !== voiceStartGeneration.current) return;
      setIsVoiceActive(true);
      useAIStore.getState().setAIState('recording');
    } finally {
      if (generation === voiceStartGeneration.current) voiceStarting.current = false;
    }
  }, [startCapture]);

  // Exit voice mode: discard recording, back to text input
  const handleVoiceCancel = useCallback(() => {
    stopCapture();
    getAudioBuffer(); // discard accumulated audio
    setIsVoiceActive(false);
    useAIStore.getState().setAIState('idle');
  }, [stopCapture, getAudioBuffer]);

  // Stop recording, transcribe audio, and exit voice mode
  const handleVoiceSend = useCallback(async () => {
    await stopCapture();
    const chunks = getAudioBuffer();
    setIsVoiceActive(false);
    useAIStore.getState().setAIState('idle');
    if (chunks.length === 0) return;
    setIsTranscribing(true);
    const transcription = await conversation.transcribeAudio(chunks);
    setIsTranscribing(false);
    if (transcription) {
      if (chatTargetRef.current === 'cloud') cloudChat.setDraft(transcription);
      else setChatInput(transcription);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- transcribeAudio is a stable useCallback ref
  }, [stopCapture, getAudioBuffer]);

  // Send text message to server-side ADK agent
  const handleSend = useCallback(() => {
    const text = chatInput.trim();
    if (!text) return;
    if(handlePhoneSend(text)){setChatInput('');return;}
    Keyboard.dismiss();
    // Remove only the previous "thinking" placeholder - keep all conversation and desktop agent entries
    const store = useAIStore.getState();
    const kept = store.executionEntries.filter((e) => e.type !== 'thinking');
    store.setExecutionEntries(kept);
    store.addExecutionEntry({ id: generateId(), type: 'user_message', content: text, timestamp: Date.now() });
    store.addExecutionEntry({ id: generateId(), type: 'thinking', content: "正在思考…", timestamp: Date.now() + 1 });
    setChatInput('');
    lastSentIntentRef.current = text;
    conversation.sendUserIntent(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sendUserIntent is a stable useCallback ref
  }, [chatInput,handlePhoneSend]);

  // Undo last action: inject "Undo the last action" as a user message (subtask 6.1)
  const handleUndo = useCallback(() => {
    Keyboard.dismiss();
    const store = useAIStore.getState();
    const kept = store.executionEntries.filter((e) => e.type !== 'thinking');
    store.setExecutionEntries(kept);
    store.addExecutionEntry({ id: generateId(), type: 'user_message', content: "撤销上一步操作", timestamp: Date.now() });
    store.addExecutionEntry({ id: generateId(), type: 'thinking', content: "正在思考…", timestamp: Date.now() + 1 });
    lastSentIntentRef.current = "撤销上一步操作";
    conversation.sendUserIntent("撤销上一步操作");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sendUserIntent is a stable useCallback ref
  }, []);

  // Send execution_stop to server to cancel running tool call.
  // Optimistic UI: set idle immediately so the stop button is responsive,
  // then the server's state_update confirmation will reinforce the state.
  const handleStopExecution = useCallback(() => {
    sendMessage('execution_stop', { reason: 'user_cancelled' });
    useAIStore.getState().setAIState('idle');
  }, [sendMessage]);

  // ── Manual control ─────────────────────────────────────────────────────
  const handleToggleManualMode = useCallback(() => {
    sendMessage('control_request', { action: useControlStore.getState().manualAck ? 'release' : 'takeover' });
  }, [sendMessage]);

  const sendManualInput = useCallback((type: string, payload: Record<string, unknown>) =>
    sendMessage(type, { ...payload, epoch: controlEpoch }), [sendMessage, controlEpoch]);
  const sendManualMove = useCallback((type: string, payload: Record<string, unknown>) =>
    sendFastMessage(type, { ...payload, epoch: controlEpoch }), [sendFastMessage, controlEpoch]);

  // HUD mic: in video-focus, capture voice directly and send without confirmation.
  // First press starts recording; second press stops, transcribes, and sends - stays in video-focus.
  const handleHudMicPress = useCallback(async () => {
    if (isVoiceActive) {
      // Stop recording → transcribe → send directly (no confirmation)
      await stopCapture();
      const chunks = getAudioBuffer();
      setIsVoiceActive(false);
      useAIStore.getState().setAIState('idle');
      if (chunks.length === 0) return;

      setIsTranscribing(true);
      const transcription = await conversation.transcribeAudio(chunks);
      setIsTranscribing(false);

      if (transcription) {
        // Ensure overlay panel is visible before adding entries
        setIsOverlayCollapsed(false);
        // Remove only the previous "thinking" placeholder - keep all entries
        const store = useAIStore.getState();
        const kept = store.executionEntries.filter((e) => e.type !== 'thinking');
        store.setExecutionEntries(kept);
        store.addExecutionEntry({
          id: generateId(),
          type: 'user_message',
          content: transcription,
          timestamp: Date.now(),
        });
        store.addExecutionEntry({
          id: generateId(),
          type: 'thinking',
          content: "正在思考…",
          timestamp: Date.now() + 1,
        });
        lastSentIntentRef.current = transcription;
        conversation.sendUserIntent(transcription);
      }
      // Stay in video-focus - no layout change
    } else {
      // Start recording - stay in video-focus
      startCapture();
      setIsVoiceActive(true);
      useAIStore.getState().setAIState('recording');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- transcribeAudio/sendUserIntent are stable useCallback refs
  }, [isVoiceActive, startCapture, stopCapture, getAudioBuffer]);

  // Silent window timer: when entering 'reconnecting', hide UI changes for 2s
  useEffect(() => {
    if (connectionStatus === 'reconnecting') {
      setSilentWindow(true);
      const timer = setTimeout(() => {
        setSilentWindow(false);
      }, 2000);
      return () => clearTimeout(timer);
    }
    // Reset silent window when not reconnecting
    setSilentWindow(true);
  }, [connectionStatus]);


  async function handleNewSession() {
    if (['processing', 'executing', 'recording', 'sandboxed'].includes(useAIStore.getState().aiState) || useControlStore.getState().state?.resumable) {
      Alert.alert('任务还在进行', '请先停止当前任务或结束录音，再新建聊天。');
      return;
    }
    const control = useControlStore.getState();
    if (control.manualAck || control.pending === 'takeover') sendMessage('control_request', { action: 'release' });
    setWorkspaceTab('chat');
    setChatInput('');
    // FR29: gracefully close current session before starting a new one
    if (persistDebounceRef.current) {
      clearTimeout(persistDebounceRef.current);
      persistDebounceRef.current = null;
    }
    const session = useAIStore.getState().activeSession;
    if (session) {
      const finalEntries = useAIStore.getState().executionEntries;
      if (finalEntries.length > 0) {
        const toolStats = computeToolStats(finalEntries);
        await sessionStorage.saveSessionEntries(session.id, finalEntries);
        await sessionStorage.upsertSessionMeta({ ...session, entryCount: finalEntries.length, toolStats });
        await sessionStorage.finalizeSession(session.id, Date.now());
      }
    }
    // Clear thread and reset AI state for fresh session.
    // Note: resetHistory + sendMessage('new_session') are handled by the
    // activeSession subscription when setActiveSession fires below with empty entries.
    useAIStore.getState().setAIState('idle');
    useAIStore.getState().clearExecutionEntries();
    toolCallEntryMapRef.current.clear();
    const aiSettings = await loadAISettings();
    const newSession: SessionMeta = {
      id: generateId(),
      startTime: Date.now(),
      entryCount: 0,
      modelUsed: aiSettings.conversationModel,
      connectionType: useAIStore.getState().connectionType ?? 'permanent',
    };
    useAIStore.getState().setActiveSession(newSession);
  }

  async function handleLeaveSession() {
    // Flush pending debounce and finalize session
    if (persistDebounceRef.current) {
      clearTimeout(persistDebounceRef.current);
      persistDebounceRef.current = null;
    }
    const session = useAIStore.getState().activeSession;
    if (session) {
      const finalEntries = useAIStore.getState().executionEntries;
      if (finalEntries.length > 0) {
        const toolStats = computeToolStats(finalEntries);
        await sessionStorage.saveSessionEntries(session.id, finalEntries);
        await sessionStorage.upsertSessionMeta({ ...session, entryCount: finalEntries.length, toolStats });
        await sessionStorage.finalizeSession(session.id, Date.now());
      }
      useAIStore.getState().setActiveSession(null);
    }
    // Bug fix 6.5: explicitly stop voice capture before disconnect
    stopCapture();
    setIsVoiceActive(false);
    useAIStore.getState().clearExecutionEntries();
    toolCallEntryMapRef.current.clear();
    conversation.close();
    disconnect();
    // Credentials are preserved - user will see "Reconnect" on the connect screen.
    // Only "Forget Connection" in settings should clear credentials.
    router.replace('/(connect)/connect');
  }

  const [connectionIssue, setConnectionIssue] = useState('');
  async function handleRetry() {
    setConnectionIssue('');
    // Reset stale state from failed connection before retrying
    const store = useAIStore.getState();
    store.setAIState('idle');
    store.setConnectionStatus('connecting');
    const payload = await getPairingToken();
    if (payload) {
      try {
        await connect(payload);
      } catch (error) {
        setConnectionIssue(describeConnectionFailure(payload, error));
        // Connection failed - fall back to disconnected
        useAIStore.getState().setConnectionStatus('disconnected');
      }
    } else {
      store.setConnectionStatus('disconnected');
    }
  }

  // Undo button visibility: true only if an undoable tool (execute_cli, execute_gui,
  // execute_computer_use) has completed. Informational tools (observe_screen, etc.) are no-ops.
  const hasHistory = useMemo(() => executionEntries.some(
    (e) => e.type === 'agent_progress'
      && e.metadata?.status === 'completed'
      && ['execute_cli', 'execute_gui', 'execute_computer_use'].includes(e.metadata?.tool as string),
  ), [executionEntries]);

  const hasVideoStream = !!remoteStream;
  const isConnecting = connectionStatus === 'connecting';
  const isReconnectingSilent = connectionStatus === 'reconnecting' && silentWindow;
  const isReconnectingVisible = connectionStatus === 'reconnecting' && !silentWindow;
  const isConnectionLost = connectionStatus === 'disconnected' && aiState === 'disconnected';
  const isConnected = connectionStatus === 'connected';
  const isDisconnected = connectionStatus === 'disconnected';

  // Connection path label for the pill
  const connectionPath = useAIStore((s) => s.connectionPath);
  const connectionType = useAIStore((s) => s.connectionType);
  const pathLabel = connectionPath === 'lan' ? "局域网"
    : connectionPath === 'tailscale' ? 'Tailscale'
      : connectionPath === 'tunnel' ? "隧道"
        : '';

  // Connection status pill - small glassmorphic indicator in the video overlay
  function renderConnectionPill() {
    if (isConnected) {
      const isTemp = connectionType === 'temp';
      const pillLabel = isTemp ? `临时 · ${pathLabel}` : `已连接 · ${pathLabel}`;
      const dotStyle = isTemp ? pillStyles.dotTemp : pillStyles.dotConnected;

      return (
        <View className="absolute top-3 right-3" style={{ zIndex: 20 }}>
          <View testID="connection-pill" style={pillStyles.pill}>
            <View testID="connection-dot" style={[pillStyles.dot, dotStyle]} />
            <Text testID="connection-status" style={pillStyles.pillText}>{pillLabel}</Text>
          </View>
        </View>
      );
    }

    // Silent window: show "Connected" to mask brief reconnection (< 2s)
    if (isReconnectingSilent) {
      return (
        <View className="absolute top-3 right-3">
          <View testID="connection-pill" style={pillStyles.pill}>
            <View testID="connection-dot" style={[pillStyles.dot, pillStyles.dotConnected]} />
            <Text testID="connection-status" style={pillStyles.pillText}>已连接</Text>
          </View>
        </View>
      );
    }

    // After silent window: show reconnecting with dismiss option
    if (isReconnectingVisible) {
      return (
        <View className="absolute top-3 right-3 flex-row items-center gap-2">
          <View testID="reconnecting-banner" style={[pillStyles.pill, pillStyles.pillWarning]}>
            <View testID="connection-dot" style={[pillStyles.dot, pillStyles.dotReconnecting]} />
            <Text style={pillStyles.pillText}>正在重新连接…</Text>
          </View>
          <Pressable
            testID="cancel-reconnection-button"
            onPress={handleLeaveSession}
            style={pillStyles.dismissButton}
          >
            <Ionicons name="close" size={16} color="#EF4444" />
          </Pressable>
        </View>
      );
    }

    return null;
  }

  // Inline connection pill for thread-focus mode (no absolute positioning)
  function renderConnectionPillInline() {
    if (isConnected) {
      const isTemp = connectionType === 'temp';
      const pillLabel = isTemp ? `临时 · ${pathLabel}` : `已连接 · ${pathLabel}`;
      const dotStyle = isTemp ? pillStyles.dotTemp : pillStyles.dotConnected;
      return (
        <View testID="connection-pill-inline" style={pillStyles.pill}>
          <View style={[pillStyles.dot, dotStyle]} />
          <Text style={pillStyles.pillText}>{pillLabel}</Text>
        </View>
      );
    }
    if (isReconnectingSilent) {
      return (
        <View testID="connection-pill-inline" style={pillStyles.pill}>
          <View style={[pillStyles.dot, pillStyles.dotConnected]} />
          <Text style={pillStyles.pillText}>已连接</Text>
        </View>
      );
    }
    if (isReconnectingVisible) {
      return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View testID="connection-pill-inline" style={[pillStyles.pill, pillStyles.pillWarning]}>
            <View style={[pillStyles.dot, pillStyles.dotReconnecting]} />
            <Text style={pillStyles.pillText}>正在重新连接…</Text>
          </View>
          <Pressable onPress={handleLeaveSession} style={pillStyles.dismissButton}>
            <Ionicons name="close" size={16} color="#EF4444" />
          </Pressable>
        </View>
      );
    }
    return null;
  }

  // Full-screen state overlays (connecting, waiting for video, disconnected placeholder)
  function renderStateOverlay() {
    if (isDisconnected || connectionStatus === 'reconnecting' || isConnecting) {
      return (
        <View className="flex-1 items-center justify-center">
          <Ionicons name="desktop-outline" size={48} color="#69717F" />
          <Text style={{ color: '#69717F', fontSize: 13, marginTop: 8 }}>
            暂无桌面画面
          </Text>
        </View>
      );
    }

    if (isConnected && !hasVideoStream) {
      const isTemp = connectionType === 'temp';
      return (
        <View className="flex-1 items-center justify-center">
          {isTemp && (
            <View testID="temp-badge" style={pillStyles.tempBadge}>
              <Text style={pillStyles.tempBadgeText}>临时会话</Text>
            </View>
          )}
          <Text testID="connection-status" className="text-lg">
            已连接{pathLabel ? ` via ${pathLabel}` : ''}
          </Text>
          <Text className="text-sm text-slate-600 mt-2">正在等待桌面画面…</Text>
          <Pressable
            testID="disconnect-button"
            onPress={handleLeaveSession}
            className="mt-6 px-8 py-2 bg-slate-100 rounded-xl"
          >
            <Text className="text-sm font-medium text-slate-600">断开连接</Text>
          </Pressable>
        </View>
      );
    }

    // Connected with video - handled by renderConnectionPill()
    return null;
  }

  // Derive RemoteScreen display mode from current layout
  const isCompactVideo = !isManualMode && layoutMode === 'thread-focus';
  const isFillVideo = !isManualMode && (layoutMode === 'video-focus' || layoutMode === 'fullscreen-video');
  const isOverlayMode = isFillVideo;
  const isLandscape = orientation === 'landscape';

  // HUD pill state label - reflects actual aiState (not hardcoded)
  const hudStateLabel =
    aiState === 'processing' ? "正在思考"
      : aiState === 'executing' ? "正在执行"
        : aiState === 'recording' ? "正在录音"
          : aiState === 'listening' ? "正在聆听"
            : aiState === 'manual' ? "手动接管"
              : "已就绪";
  const showHudStopButton = aiState === 'processing' || aiState === 'executing';

  // Navigate from overlay/HUD to split view for full interaction
  const handleHudPress = useCallback(() => {
    const { orientation } = useAIStore.getState();
    useAIStore.getState().setLayoutMode(
      orientation === 'portrait' ? 'split-view' : 'side-by-side',
    );
  }, []);

  // Video content: RemoteScreen with connection pill + state overlays + HUD pill
  // In thread-focus: controls render OUTSIDE ViewLayoutManager (see return JSX below)
  // to avoid being clipped by the 160px miniVideoCard overflow:hidden.
  const videoContent = (
    <View style={{ flex: 1 }} onTouchStart={() => Keyboard.dismiss()}>
      <RemoteScreen
        stream={remoteStream}
        fillViewport={isFillVideo}
        compact={isCompactVideo}
      >
        {!isCompactVideo && (
          <>
            <View style={pillStyles.buttonRow}>
              <HamburgerMenu
                onNewSession={handleNewSession}
                onHistory={() => router.push('./history')}
                onSettings={() => router.push('./settings')}
                onDisconnect={handleLeaveSession}
              />
            </View>
            {renderConnectionPill()}
          </>
        )}
        {renderStateOverlay()}
      </RemoteScreen>
    </View>
  );

  // Thread content: empty in immersive overlay modes (overlay rendered separately), full UI otherwise.
  // Also shown when disconnected (chat-only mode - user can still talk to conversational model).
  const isReconnecting = connectionStatus === 'reconnecting';
  const showThread = (isConnected && !isOverlayMode) || isDisconnected || isReconnecting || isConnecting;
  const threadContent = (
    <>
      {showThread ? (
        <>
          {!Object.values(availableKeys).some(Boolean) && !Object.values(providerAuth ?? {}).some(p => p.available) && (
            <Pressable testID="configure-model-banner" onPress={() => router.push('./settings')}
              style={{ paddingHorizontal: 16, paddingVertical: 10, backgroundColor: '#F0F2F5' }}>
              <Text style={{ color: '#606A78', fontSize: 12, lineHeight: 18 }}>
                尚未配置模型，实时画面和手动接管可用。点此配置后再让 Agent 执行任务。
              </Text>
            </Pressable>
          )}
          {hasPermission === false && isConnected && (
            <View testID="mic-permission-banner" className="px-4 pt-2 items-center">
              <Text className="text-sm text-amber-warn text-center">
                无法访问麦克风，请在系统设置中授权后使用语音指令。
              </Text>
            </View>
          )}
          {isSubscriptionOnly && isConnected && (
            <View testID="subscription-only-banner" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16, backgroundColor: 'rgba(245,158,11,0.08)', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(245,158,11,0.2)' }}>
              <Ionicons name="information-circle-outline" size={16} color="#F59E0B" />
              <Text style={{ color: '#D97706', fontSize: 12, flex: 1 }}>
                未配置 API 密钥，目前仅使用订阅。若已在电脑添加密钥，请重新扫码同步。
              </Text>
            </View>
          )}
          {isDisconnected && (
            <View testID="disconnected-banner" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16, backgroundColor: 'rgba(239,68,68,0.1)', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(239,68,68,0.3)' }}>
              <Ionicons name="cloud-offline" size={16} color="#EF4444" />
              <Text style={{ color: '#EF4444', fontSize: 13, flex: 1 }}>
                已离线，仅可对话，无法操作电脑
              </Text>
              <Pressable testID="retry-button" onPress={handleRetry} style={{ paddingHorizontal: 12, paddingVertical: 4, backgroundColor: 'rgba(9,91,185,0.8)', borderRadius: 8 }}>
                <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>重试</Text>
              </Pressable>
              <Pressable testID="disconnect-button" onPress={handleLeaveSession} style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
                <Ionicons name="close" size={16} color="#EF4444" />
              </Pressable>
            </View>
          )}
          {isReconnecting && !silentWindow && (
            <View testID="reconnecting-thread-banner" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16, backgroundColor: 'rgba(245,158,11,0.1)', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(245,158,11,0.3)' }}>
              <Ionicons name="cloud-offline" size={16} color="#F59E0B" />
              <Text style={{ color: '#F59E0B', fontSize: 13, flex: 1 }}>
                正在重连，仅可对话，暂时无法操作电脑
              </Text>
              <Pressable testID="cancel-reconnect-button" onPress={handleLeaveSession} style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
                <Ionicons name="close" size={16} color="#EF4444" />
              </Pressable>
            </View>
          )}
          {isConnecting && (
            <View testID="connecting-thread-banner" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16, backgroundColor: 'rgba(9,91,185,0.1)', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(9,91,185,0.3)' }}>
              <Ionicons name="wifi-outline" size={16} color="#095BB9" />
              <Text style={{ color: '#095BB9', fontSize: 13, flex: 1 }}>
                正在连接，仅可对话，暂时无法操作电脑
              </Text>
              <Pressable testID="cancel-connect-button" onPress={handleLeaveSession} style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
                <Ionicons name="close" size={16} color="#EF4444" />
              </Pressable>
            </View>
          )}
          <View style={{ flex: 1, paddingBottom: keyboardHeight > 0 ? keyboardHeight + 8 : 0 }}>
            <ExecutionThread variant="full" />
            <ExecutionInputBar
              chatInput={chatInput}
              onChangeText={setChatInput}
              isVoiceActive={isVoiceActive}
              isTranscribing={isTranscribing}
              audioLevel={audioLevel}
              onSend={handleSend}
              onMicPress={handleMicPress}
              onVoiceCancel={handleVoiceCancel}
              onVoiceSend={handleVoiceSend}
              onStopExecution={handleStopExecution}
              onUndo={handleUndo}
              hasHistory={hasHistory}
              conversationModel={currentModel}
              executionModel={currentExecutionModel}
              onModelPress={() => router.push('./settings')}
              availableKeys={availableKeys}
            />
          </View>
        </>
      ) : null}
    </>
  );

  const refreshWorkspace = useCallback(() => {
    if (cloudConnection.connected) cloudConnection.send('workspace_request', {});
    if (connectionStatus !== 'connected' || !dataChannelReady) return;
    setWorkspaceRefreshing(true);
    sendMessage('workspace_request', {});
  }, [connectionStatus, dataChannelReady, sendMessage, cloudConnection.connected, cloudConnection.send]);
  useEffect(() => {
    if (connectionStatus === 'connected') refreshWorkspace();
    else { setWorkspaceSnapshot(null); setWorkspaceRefreshing(false); }
  }, [connectionStatus, refreshWorkspace]);
  useEffect(() => {
    if (!workspaceRefreshing) return;
    const timer = setTimeout(() => {
      setWorkspaceRefreshing(false);
      setWorkspaceSnapshot(current => current ?? { connections: [], skills: [], error: '电脑暂未响应，请更新电脑端并下拉重试。' });
    }, 8000);
    return () => clearTimeout(timer);
  }, [workspaceRefreshing]);
  useEffect(() => {
    cloudConnection.setOnMessage(message => {
      if (message.type === 'cloud_desktop_frame' || message.type === 'cloud_desktop_result') cloudMessageRef.current(message);
      else if (message.type === 'inbox_snapshot') cloudInbox.handleMessage(message);
      else if (message.type === 'demonstrations_snapshot') {
        setDemoPending(false);
        if(Array.isArray(message.payload.items))setDemonstrations(message.payload.items as typeof demonstrations);
        if(message.payload.error)Alert.alert('云电脑工作流',String(message.payload.error));
      }
      else if (message.type === 'cloud_chat_snapshot') cloudChat.handleMessage(message);
      else if (message.type === 'workspace_snapshot') {
        const payload = message.payload;
        setCloudWorkspaceSnapshot({ connections: Array.isArray(payload.connections) ? payload.connections as WorkspaceSnapshot['connections'] : [], skills: [], ...(typeof payload.error === 'string' ? { error: payload.error } : {}) });
      }
      else if (message.type === 'cloud_device_snapshot') {
        setCloudDevice({state:'ready', name:'我的云电脑', message:'已直接连接云电脑，Mac 关机也可使用。'});
        setCloudRefreshing(false);
      }
    });
  }, [cloudConnection.setOnMessage, cloudChat.handleMessage, cloudInbox.handleMessage]);
  useEffect(() => {
    if (cloudConnection.connected) cloudConnection.send('workspace_request', {});
    else setCloudWorkspaceSnapshot(null);
  }, [cloudConnection.connected, cloudConnection.send]);
  useEffect(() => {
    if (!cloudConnection.connected || cloudWorkspaceSnapshot) return;
    const timer = setTimeout(() => setCloudWorkspaceSnapshot(current => current ?? {connections: [], skills: [], error: '云端暂未返回列表，请更新云端服务后刷新。'}), 8000);
    return () => clearTimeout(timer);
  }, [cloudConnection.connected, cloudWorkspaceSnapshot]);
  const refreshCloudDevice = useCallback(() => {
    if (!cloudConnection.connected) return;
    setCloudRefreshing(true);
    cloudConnection.send('cloud_device_request', {});
  }, [cloudConnection.connected, cloudConnection.send]);
  useEffect(() => {
    if (cloudConnection.connected) refreshCloudDevice();
    else {
      setCloudRefreshing(false);
      setCloudDevice({state:cloudConnection.configured?'unavailable':'unconfigured', name:'我的云电脑',
        message:cloudConnection.error || (cloudConnection.configured?'正在直接连接云电脑…':'首次启用需连接已配对的电脑同步云端授权，之后 Mac 关机也可使用。')});
    }
  }, [cloudConnection.connected, cloudConnection.configured, cloudConnection.error, refreshCloudDevice]);
  useEffect(() => {
    if (!cloudRefreshing) return;
    const timer = setTimeout(() => setCloudRefreshing(false), 10000);
    return () => clearTimeout(timer);
  }, [cloudRefreshing]);
  const selectDeviceScope = (scope: DeviceScope) => {
    Keyboard.dismiss();
    if (isVoiceActive) handleVoiceCancel();
    const control = useControlStore.getState();
    if (scope !== 'local' && (isManualMode || control.pending === 'takeover' || control.state?.mode === 'manual')) sendMessage('control_request', { action: 'release' });
    setDeviceScope(scope);
  };
  const selectWorkspaceTab = (tab: WorkspaceTab) => {
    Keyboard.dismiss();
    if (isVoiceActive) handleVoiceCancel();
    const control = useControlStore.getState();
    if (workspaceTab === 'devices' && tab !== 'devices' && (isManualMode || control.pending === 'takeover' || control.state?.mode === 'manual')) {
      sendMessage('control_request', { action: 'release' });
    }
    setWorkspaceTab(tab);
    if (tab === 'connections' || tab === 'skills') refreshWorkspace();
  };
  const fillDraft = (text: string, target: DeviceScope = 'local') => {
    const apply = () => {
      setChatTarget(target);
      if (target === 'cloud') cloudChat.setDraft(text); else setChatInput(text);
      selectWorkspaceTab('chat');
    };
    if ((target === 'cloud' ? cloudChat.draft : chatInput).trim()) {
      Alert.alert('替换当前草稿？', '你还没发送的文字会被替换。', [
        { text: '取消', style: 'cancel' }, { text: '替换', onPress: apply },
      ]);
    } else apply();
  };
  const localChatContent = <View style={{ flex: 1, paddingBottom: keyboardHeight > 0 ? keyboardHeight : 0 }}>
    {!!phoneNotice && <ScrollView style={{maxHeight:150}}><Text style={{padding:16,color:'#323237'}}>{phoneNotice}</Text></ScrollView>}
    {executionEntries.length === 0 ? <Pressable testID="chat-empty-background" accessible={false} onPress={Keyboard.dismiss} style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 35, paddingBottom: 30 }}>
      <DodoAvatar large />
      <Text style={{ fontSize: 26, fontWeight: '600', color: '#242427', marginTop: 24 }}>今天，想做点什么？</Text>
      <Text style={{ fontSize: 15, lineHeight: 24, color: '#96969D', textAlign: 'center', marginTop: 12 }}>聊聊想法，查找资料，{`\n`}或把电脑上的事情交给我。</Text>
      <Pressable onPress={() => selectWorkspaceTab('ideas')} style={{ paddingHorizontal: 20, paddingVertical: 12, borderRadius: 24, backgroundColor: '#F0F0F3', marginTop: 26 }}><Text style={{ fontSize: 13, color: '#74747C' }}>看看可以做什么</Text></Pressable>
    </Pressable> : <ExecutionThread variant="full" onOpenComputer={() => { setDeviceScope('local'); selectWorkspaceTab('devices'); }} />}
    {!isConnected && <Pressable onPress={() => selectWorkspaceTab('devices')} style={{ paddingHorizontal: 26, paddingVertical: 6 }}><Text style={{ fontSize: 11, textAlign: 'center', color: '#96969D' }}>{isConnecting || isReconnecting ? '正在连接电脑，可先开始对话' : '电脑未连接 · 前往设备连接'}</Text></Pressable>}
    <ChatComposer value={chatInput} onChange={setChatInput} onSend={handleSend} onMic={handleMicPress} onMore={() => router.push('./settings')} onStop={handleStopExecution} busy={aiState === 'processing' || aiState === 'executing'} transcribing={isTranscribing} recording={isVoiceActive} onCancelVoice={handleVoiceCancel} onSendVoice={handleVoiceSend} />
  </View>;

  const openChatComputer = (target: DeviceScope) => { selectDeviceScope(target); selectWorkspaceTab('devices'); };
  const chatContent = <View style={{flex:1}}>
    <View style={{marginHorizontal:24,marginBottom:10,padding:4,borderRadius:24,backgroundColor:'#F0EEF3',flexDirection:'row'}}>
      {(['local','cloud'] as const).map(target=><Pressable key={target} accessibilityRole="tab" accessibilityLabel={target==='local'?'本地电脑聊天':'云端电脑聊天'} accessibilityState={{selected:chatTarget===target}} onPress={()=>{Keyboard.dismiss();if(isVoiceActive)handleVoiceCancel();setChatTarget(target);}} style={{flex:1,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:7,paddingVertical:12,borderRadius:20,backgroundColor:chatTarget===target?'#FFFFFF':'transparent'}}><Ionicons name={target==='local'?'laptop-outline':'cloud-outline'} size={19} color={chatTarget===target?'#3E3748':'#A09AA9'}/><Text style={{fontSize:14,fontWeight:chatTarget===target?'600':'400',color:chatTarget===target?'#3E3748':'#A09AA9'}}>{target==='local'?'本地电脑':'云端电脑'}</Text></Pressable>)}
    </View>
    <Pressable accessibilityLabel={chatTarget==='local'?'查看并接管本地电脑':'查看并接管云电脑'} onPress={()=>openChatComputer(chatTarget)} style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginHorizontal:28,paddingVertical:9,marginBottom:7}}><Text style={{fontSize:12,color:'#96909E'}}>{chatTarget==='local'?'消息发送到我的 Mac':'消息发送到我的云电脑'}</Text><Text style={{fontSize:12,color:'#776B88'}}>查看 · 接管 →</Text></Pressable>
    {hasPermission === false && <Text accessibilityRole="alert" style={{ paddingHorizontal: 24, color: "#9B4545", paddingVertical: 8 }}>麦克风权限未开启，请在系统设置中允许 jerry助手 使用麦克风。</Text>}
    {chatTarget==='local'?localChatContent:<CloudChatPanel {...cloudChat} onPhoneSend={handlePhoneSend} phoneNotice={phoneNotice} connected={cloudConnection.connected} keyboardHeight={keyboardHeight>0?keyboardHeight:0} onOpenComputer={()=>openChatComputer('cloud')} onMic={handleMicPress} recording={isVoiceActive} transcribing={isTranscribing} onCancelVoice={handleVoiceCancel} onSendVoice={handleVoiceSend}/>}
  </View>;

  return (
    <ScreenContainer edges={['top']}>
      <PhonePlanner plan={phonePlan} onClose={()=>setPhonePlan(null)} onResult={setPhoneNotice}/>
      <StatusBar hidden={false} barStyle="dark-content" />
      <DodoWorkspace tab={workspaceTab} onTab={selectWorkspaceTab} chat={chatContent}
        unreadCount={(localInbox.state?.unread_count || 0) + (cloudInbox.state?.unread_count || 0)}
        inbox={<InboxPanel local={localInbox} cloud={cloudInbox} onOpen={scope => { setChatTarget(scope); selectWorkspaceTab('chat'); }} />}
        cloudDesktop={<View>{demonstrations.map(flow=><Pressable key={flow.id} accessibilityRole="button" accessibilityLabel={'运行 '+flow.name}
          disabled={demoPending||flow.phase==='running'} onPress={()=>{if(cloudConnection.send('demonstrations_request',{action:'run',id:flow.id}))setDemoPending(true);}}
          style={{padding:14,marginBottom:8,borderRadius:12,backgroundColor:'#eef2ff'}}>
          <Text style={{fontWeight:'600'}}>▷ {flow.name}</Text><Text>{flow.message}</Text></Pressable>)}<CloudDesktop {...cloudDesktop} /></View>} cloudConnected={cloudConnection.connected}
        deviceScope={deviceScope} onDeviceScope={selectDeviceScope} cloudDevice={cloudDevice} cloudRefreshing={cloudRefreshing} onCloudRefresh={refreshCloudDevice}
        connected={isConnected} connecting={isConnecting || isReconnecting} hasPairing={hasPairing}
        keyboardVisible={keyboardHeight > 0} snapshot={workspaceSnapshot} cloudSnapshot={cloudWorkspaceSnapshot} refreshing={workspaceRefreshing}
        connectionIssue={connectionIssue} onRefresh={refreshWorkspace} onPair={() => router.replace('/(connect)/connect')} onRetry={handleRetry}
        onDisconnect={handleLeaveSession} onDraft={fillDraft} onNewChat={() => { if(chatTarget==='local') void handleNewSession(); else Alert.alert('云端电脑会话', '当前会话与 Mac 云电脑同步。你可以继续发送任务，记录会保留在云电脑。'); }} onHistory={() => { if(chatTarget==='local') router.push('./history'); else Alert.alert('云端电脑记录', '当前云端聊天已同步电脑端最近的会话记录。'); }} onSettings={() => router.push('./settings')}
        device={<CloudDesktop local frame={null} stream={remoteStream} manual={isManualMode} pending={localControlPending} error={localControlNotice} editable={localEditable}
          width={useControlStore.getState().state?.screen_width} height={useControlStore.getState().state?.screen_height}
          control={action=>{setLocalEditable(false);sendMessage('control_request',{action});}}
          input={payload=>{if(!isManualMode)return false;
            if(payload.action==='move') return sendManualMove('manual_control',{action:'mouse_move',dx:Math.round(Number(payload.dx)),dy:Math.round(Number(payload.dy))})!==false;
            if(payload.action==='click'){setLocalEditable(false);return sendManualInput('manual_control',{...payload,action:typeof payload.x==='number'&&typeof payload.y==='number'?'normalized_click':'click'})!==false;}
            if(payload.action==='text')return sendManualInput('manual_control',{action:'type_text',text:payload.text})!==false;
            if(payload.action==='key')return sendManualInput('manual_control',{action:'key_combo',keys:[payload.key]})!==false;
            return false;
          }}/>} />
    </ScreenContainer>
  );
}

const pillStyles = StyleSheet.create({
  threadFocusControls: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 4,
  },
  buttonRow: {
    position: 'absolute',
    top: 12,
    left: 12,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pill: {
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E0E4EA',
  },
  pillWarning: {
    borderColor: 'rgba(245,158,11,0.3)',
  },
  pillText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#69717F',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotConnected: {
    backgroundColor: '#22C55E',
  },
  dotReconnecting: {
    backgroundColor: '#F59E0B',
  },
  dotTemp: {
    backgroundColor: '#F59E0B',
  },
  tempBadge: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: 'rgba(245,158,11,0.2)',
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.4)',
    marginBottom: 12,
  },
  tempBadgeText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#F59E0B',
  },
  dismissButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#E0E4EA',
  },
});

// Single absolute container for exec overlay + HUD pill - avoids z-index/touch conflicts
const hudOverlayStyles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
  },
  stack: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  execWrapper: {
    width: '100%',
    marginBottom: 8,
  },
  landscapeExecPanel: {
    position: 'absolute',
    right: 8,
    bottom: 48,
    width: 240,
    maxHeight: 120,
  },
});

const hudStyles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 28,
    paddingVertical: 6,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#E0E4EA',
  },
  toggleBtn: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  orb: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#095BB9',
  },
  stateText: {
    fontSize: 14,
    fontWeight: '300',
    color: '#20242C',
  },
  micBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F0F2F5',
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.6,
  },
  micBtnActive: {
    backgroundColor: '#095BB9',
    opacity: 1,
  },
  manualBtnActive: {
    backgroundColor: '#D97706',
    opacity: 1,
  },
  stopBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(239,68,68,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
