import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';
import SessionScreen from './index';

// Exercise the actual five-tab workspace and composer, including navigation.
// --- Mocks ---

jest.mock('../../stores/useAIStore', () => {
  const mockGetState = jest.fn().mockReturnValue({
    setLayoutMode: jest.fn(),
    setConnectionStatus: jest.fn(),
    setAIState: jest.fn(),
    setConnectionFlow: jest.fn(),
    addExecutionEntry: jest.fn(),
    updateExecutionEntry: jest.fn(),
    clearExecutionEntries: jest.fn(),
    setExecutionEntries: jest.fn(),
    executionEntries: [],
    activeSession: null,
    setActiveSession: jest.fn(),
    setSendConfirmationResponse: jest.fn(),
    connectionStatus: 'disconnected',
    connectionType: 'permanent',
    connectionPath: null,
    setProviderAuth: jest.fn(),
    setMobileAuthPreference: jest.fn(),
    mobileAuthPreference: null,
    softReset: jest.fn(),
  });
  const mockStore = jest.fn();
  mockStore.mockReturnValue({
    connectionStatus: 'disconnected',
    setConnectionStatus: jest.fn(),
    layoutMode: 'split-view',
    orientation: 'portrait',
    executionEntries: [],
    aiState: 'idle',
    suggestedActions: [],
    isManualMode: false,
    connectionPath: null,
    connectionType: 'permanent',
  });
  mockStore.getState = mockGetState;
  mockStore.subscribe = jest.fn(() => jest.fn());
  return {
    __esModule: true,
    default: mockStore,
  };
});

const mockDisconnect = jest.fn();
const mockConnect = jest.fn();

jest.mock('../../hooks/useWebRTC', () => ({
  useWebRTC: jest.fn().mockReturnValue({
    connect: mockConnect,
    disconnect: mockDisconnect,
    sendMessage: jest.fn(),
    setOnDataChannelMessage: jest.fn(),
    remoteStream: null,
  }),
}));

jest.mock('../../hooks/useConversation', () => ({
  useConversation: jest.fn().mockReturnValue({
    connect: jest.fn(() => Promise.resolve()),
    sendTextMessage: jest.fn(),
    sendUserIntent: jest.fn(),
    transcribeAudio: jest.fn(() => Promise.resolve('')),
    handleToolResult: jest.fn(),
    resetHistory: jest.fn(),
    restoreHistory: jest.fn(),
    setSendDataChannelMessage: jest.fn(),
    setOnTextResponse: jest.fn(),
    setOnError: jest.fn(),
    setOnToolCall: jest.fn(),
    close: jest.fn(),
  }),
}));

jest.mock('expo-router', () => ({
  useRouter: jest.fn().mockReturnValue({
    replace: jest.fn(),
    push: jest.fn(),
    back: jest.fn(),
  }),
  useFocusEffect: jest.fn(),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(() => Promise.resolve(null)),
  setItemAsync: jest.fn(() => Promise.resolve()),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../services/secureStorage', () => ({
  getApiKeyAvailability: jest.fn(() => Promise.resolve({})),
  getPairingToken: jest.fn(() => Promise.resolve(null)),
  getAllApiKeys: jest.fn(() => Promise.resolve({})),
  clearPairingToken: jest.fn(() => Promise.resolve()),
  clearAllApiKeys: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../services/tempPayloadBridge', () => ({
  consumeTempPayload: jest.fn(() => null),
  setTempPayload: jest.fn(),
}));

jest.mock('../../services/biometrics', () => ({
  checkBiometricAvailability: jest.fn(() => Promise.resolve({ available: false, enrolled: false })),
  authenticateWithBiometrics: jest.fn(() => Promise.resolve(false)),
}));

jest.mock('../../services/sessionStorage', () => ({
  upsertSessionMeta: jest.fn(() => Promise.resolve()),
  saveSessionEntries: jest.fn(() => Promise.resolve()),
  finalizeSession: jest.fn(() => Promise.resolve()),
  loadSessionEntries: jest.fn(() => Promise.resolve([])),
  loadSessionIndex: jest.fn(() => Promise.resolve([])),
  deleteSession: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../services/aiSettings', () => ({
  loadAISettings: jest.fn(() =>
    Promise.resolve({
      conversationModel: 'gemini-2.5-flash',
      executionModel: 'gemini-2.5-flash',
      computerUseBackend: 'omniparser',
      customInstructions: null,
      thinkingEnabled: null,
    }),
  ),
  saveAISettings: jest.fn(() => Promise.resolve()),
  getActiveSystemPrompt: jest.fn((s: any) => s.customInstructions ? 'default + ' + s.customInstructions : 'default-instruction'),
  DEFAULT_AI_SETTINGS: {
    conversationModel: 'gemini-2.5-flash',
    executionModel: 'gemini-2.5-flash',
    computerUseBackend: 'omniparser',
    customInstructions: null,
    thinkingEnabled: null,
  },
}));

jest.mock('../../services/deviceControl', () => ({
  registerDeviceControlSender: jest.fn(),
}));

jest.mock('../../hooks/useVoiceCapture', () => ({
  useVoiceCapture: jest.fn().mockReturnValue({
    audioLevel: { value: 0 },
    isCapturing: false,
    hasPermission: null,
    startCapture: jest.fn(() => Promise.resolve(true)),
    stopCapture: jest.fn(),
    getAudioBuffer: jest.fn(() => []),
    requestPermission: jest.fn(),
    setOnAudioData: jest.fn(),
  }),
}));

// Mock useOrientation to avoid Dimensions.addEventListener side effects in tests
jest.mock('../../hooks/useOrientation', () => ({
  useOrientation: jest.fn(),
}));

// Thread rendering has its own suite; this suite verifies session history wiring.
jest.mock('../../components', () => {
  const actual = jest.requireActual('../../components');
  const React = require('react');
  const { View } = require('react-native');
  return { ...actual, ExecutionThread: ({ variant }: { variant: string }) => <View testID="execution-thread" data-variant={variant} /> };
});

const useAIStoreMock = jest.requireMock('../../stores/useAIStore') as {
  default: jest.Mock;
};

const { useRouter: useRouterMock } = jest.requireMock('expo-router') as {
  useRouter: jest.Mock;
};

// CI runners (Ubuntu, 2-core) are slower - give hooks and tests more headroom
jest.setTimeout(15000);

describe('SessionScreen', () => {
  const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.requireMock('../../services/secureStorage').getPairingToken.mockResolvedValue(null);
    (useAIStoreMock.default as any).getState = jest.fn().mockReturnValue({
    setLayoutMode: jest.fn(),
    setConnectionStatus: jest.fn(),
    setAIState: jest.fn(),
    setConnectionFlow: jest.fn(),
    addExecutionEntry: jest.fn(),
    updateExecutionEntry: jest.fn(),
    clearExecutionEntries: jest.fn(),
    setExecutionEntries: jest.fn(),
    executionEntries: [],
    activeSession: null,
    setActiveSession: jest.fn(),
    setSendConfirmationResponse: jest.fn(),
    connectionStatus: 'disconnected',
    connectionType: 'permanent',
    connectionPath: null,
    setProviderAuth: jest.fn(),
    setMobileAuthPreference: jest.fn(),
    mobileAuthPreference: null,
    softReset: jest.fn(),
  });
    useAIStoreMock.default.mockReturnValue({
      connectionStatus: 'disconnected',
      setConnectionStatus: jest.fn(),
      layoutMode: 'split-view',
      orientation: 'portrait',
      executionEntries: [],
      aiState: 'idle',
      suggestedActions: [],
      isManualMode: false,
      connectionPath: null,
      connectionType: 'permanent',
    });
    useRouterMock.mockReturnValue(mockRouter);
    mockDisconnect.mockReset();
    mockConnect.mockReset();

    const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC') as {
      useWebRTC: jest.Mock;
    };
    useWebRTC.mockReturnValue({
      connect: mockConnect,
      disconnect: mockDisconnect,
      sendMessage: jest.fn(),
      setOnDataChannelMessage: jest.fn(),
      remoteStream: null,
    });

    const { useVoiceCapture } = jest.requireMock('../../hooks/useVoiceCapture') as {
      useVoiceCapture: jest.Mock;
    };
    useVoiceCapture.mockReturnValue({
      audioLevel: { value: 0 },
      isCapturing: false,
      hasPermission: null,
      startCapture: jest.fn(() => Promise.resolve(true)),
      stopCapture: jest.fn(),
      getAudioBuffer: jest.fn(() => []),
      requestPermission: jest.fn(),
      setOnAudioData: jest.fn(),
    });

    const { useConversation } = jest.requireMock('../../hooks/useConversation') as {
      useConversation: jest.Mock;
    };
    useConversation.mockReturnValue({
      connect: jest.fn(() => Promise.resolve()),
      sendTextMessage: jest.fn(),
      sendUserIntent: jest.fn(),
      transcribeAudio: jest.fn(() => Promise.resolve('')),
      handleToolResult: jest.fn(),
      resetHistory: jest.fn(),
      restoreHistory: jest.fn(),
      setSendDataChannelMessage: jest.fn(),
      setOnTextResponse: jest.fn(),
      setOnError: jest.fn(),
      setOnToolCall: jest.fn(),
      close: jest.fn(),
    });

    // Restore aiSettings mock after resetAllMocks
    const { loadAISettings } = jest.requireMock('../../services/aiSettings') as {
      loadAISettings: jest.Mock;
    };
    loadAISettings.mockResolvedValue({
      conversationModel: 'gemini-2.5-flash',
      executionModel: 'gemini-2.5-flash',
      computerUseBackend: 'omniparser',
      customInstructions: null,
      thinkingEnabled: null,
    });
  });

  afterEach(async () => { await act(async () => {}); });

  test('first launch opens chat without forcing an unpaired phone into the scanner', async () => {
    render(<SessionScreen />);
    expect(screen.getByText('今天，想做点什么？')).toBeTruthy();
    expect(screen.getByRole('tab', { name: '聊天' }).props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByRole('tab', { name: '设备' }));
    await waitFor(() => expect(screen.getByText('扫码连接电脑')).toBeTruthy());
    expect(mockRouter.replace).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText('扫码连接电脑'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/(connect)/connect');
  });

  test('tapping empty chat dismisses keyboard without losing or sending the draft', async () => {
    const { Keyboard } = require('react-native');
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    render(<SessionScreen />);
    fireEvent.changeText(screen.getByTestId('chat-text-input'), '还没有发送的内容');
    fireEvent.press(screen.getByTestId('chat-empty-background'));
    expect(dismiss).toHaveBeenCalled();
    expect(screen.getByTestId('chat-text-input').props.value).toBe('还没有发送的内容');
    expect(jest.requireMock('../../hooks/useConversation').useConversation().sendUserIntent).not.toHaveBeenCalled();
    dismiss.mockRestore();
    await act(async () => {});
  });

  test('leaving devices releases even a pending manual takeover', async () => {
    const control = jest.requireActual('../../stores/useControlStore').default;
    const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC');
    render(<SessionScreen />);
    fireEvent.press(screen.getByRole('tab', { name: '设备' }));
    act(() => control.setState({ pending: 'takeover' }));
    fireEvent.press(screen.getByRole('tab', { name: '聊天' }));
    expect(useWebRTC().sendMessage).toHaveBeenCalledWith('control_request', { action: 'release' });
    act(() => control.getState().reset());
    await act(async () => {});
  });

  test('switching to cloud devices releases local takeover and preserves chat draft', async () => {
    const control = jest.requireActual('../../stores/useControlStore').default;
    const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC');
    render(<SessionScreen />);
    fireEvent.changeText(screen.getByTestId('chat-text-input'), '保留草稿');
    fireEvent.press(screen.getByRole('tab', { name: '设备' }));
    act(() => control.setState({ pending: 'takeover' }));
    fireEvent.press(screen.getByRole('tab', { name: '云端设备' }));
    expect(useWebRTC().sendMessage).toHaveBeenCalledWith('control_request', { action: 'release' });
    expect(screen.getByRole('tab', { name: '云端设备' }).props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByRole('tab', { name: '聊天' }));
    expect(screen.getByTestId('chat-text-input').props.value).toBe('保留草稿');
    act(() => control.getState().reset());
    await act(async () => {});
  });

  test('chat destinations keep drafts separate and link to the matching device', async () => {
    render(<SessionScreen />);
    fireEvent.changeText(screen.getByTestId('chat-text-input'), '本地草稿');
    fireEvent.press(screen.getByRole('tab', {name:'云端电脑聊天'}));
    expect(screen.getByTestId('chat-text-input').props.value).toBe('');
    fireEvent.changeText(screen.getByTestId('chat-text-input'), '云端草稿');
    fireEvent.press(screen.getByLabelText('查看并接管云电脑'));
    expect(screen.getByRole('tab', {name:'云端设备'}).props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByRole('tab', {name:'聊天'}));
    expect(screen.getByTestId('chat-text-input').props.value).toBe('云端草稿');
    fireEvent.press(screen.getByRole('tab', {name:'本地电脑聊天'}));
    expect(screen.getByTestId('chat-text-input').props.value).toBe('本地草稿');
    fireEvent.press(screen.getByLabelText('查看并接管本地电脑'));
    expect(screen.getByRole('tab', {name:'本地设备'}).props.accessibilityState.selected).toBe(true);
    await act(async()=>{});
  });

  test('an idea stays in the draft across tab changes and does not execute', async () => {
    render(<SessionScreen />);
    fireEvent.press(screen.getByRole('tab', { name: '点子' }));
    fireEvent.press(screen.getByLabelText('一封更好读的邮件'));
    expect(screen.getByTestId('chat-text-input').props.value).toContain('帮我起草一封邮件');
    fireEvent.press(screen.getByRole('tab', { name: '连接' }));
    fireEvent.press(screen.getByRole('tab', { name: '聊天' }));
    expect(screen.getByTestId('chat-text-input').props.value).toContain('帮我起草一封邮件');
    const { useConversation } = jest.requireMock('../../hooks/useConversation');
    expect(useConversation().sendUserIntent).not.toHaveBeenCalled();
    await act(async () => {});
  });

  test.each([
    ['网络错误，无法连接 AI 服务，请检查网络连接。', 'network_error'],
    ['请求频率受限，请稍后重试。', 'rate_limit'],
    ['API 密钥错误，请在设置中检查密钥。', 'auth_error'],
    ['未找到模型，请在设置中检查所选模型。', 'model_not_found'],
    ['请求超时，请重试。', 'timeout'],
    ['API 配额已用尽，请检查用量限制。', 'quota_exceeded'],
  ])('Chinese error message preserves its error category: %s', (message, code) => {
    const { useConversation } = jest.requireMock('../../hooks/useConversation');
    const conversation = useConversation();
    render(<SessionScreen />);
    const handler = conversation.setOnError.mock.calls.find(([callback]: [unknown]) => typeof callback === 'function')[0];
    act(() => handler(message));
    const store = (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState();
    expect(store.addExecutionEntry).toHaveBeenCalledWith(expect.objectContaining({
      type: 'agent_result', content: message, metadata: { error_code: code },
    }));
  });

  describe('connection status display', () => {
    test('[P1] 1.4-UNIT-015a: session screen renders connection status from Zustand store', async () => {
      useAIStoreMock.default.mockReturnValue({connectionStatus:'connected',aiState:'idle'});
      render(<SessionScreen />);
      fireEvent.press(screen.getByRole('tab', {name:'设备'}));
      expect(screen.getByText('Mac 已连接')).toBeTruthy();
    });

  });

  describe('disconnect functionality', () => {
    test('[P2] 1.4-UNIT-015b: disconnect button triggers disconnect and navigates back', async () => {
      // Given - the session screen is rendered with an active connection
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
      });

      render(<SessionScreen />);

      // When - the disconnect button is pressed
      fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      const disconnectButton = screen.getByText('断开本地电脑');
      fireEvent.press(disconnectButton);

      // Then - disconnect() is called and navigation goes back to pairing
      await waitFor(() => {
        expect(mockDisconnect).toHaveBeenCalled();
      });
      expect(mockRouter.replace).toHaveBeenCalledWith('/(connect)/connect');
    });
  });

  describe('reconnection UI (Story 1.5)', () => {
    test('reconnecting keeps the chat composer available', async () => {
      // Given - the connection status is 'reconnecting' (just entered)
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'reconnecting',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      // When - the session screen is rendered (immediately within the 2s silent window)
      render(<SessionScreen />);

      // Then - no reconnecting banner is shown and the previous connection status text persists
      expect(screen.getByLabelText('消息')).toBeTruthy();
      // The status text should still show "Connected" (not "Reconnecting") during silent window
      expect(screen.queryByText(/reconnecting/i)).toBeNull();
    });

    test('device tab displays reconnecting status', async () => {
      useAIStoreMock.default.mockReturnValue({connectionStatus:'reconnecting',aiState:'idle'});
      render(<SessionScreen />);
      fireEvent.press(screen.getByRole('tab', {name:'设备'}));
      expect(screen.getByText('正在连接 Mac…')).toBeTruthy();
    });

    test('paired offline device offers retry and reconnects using stored pairing', async () => {
      const storage=jest.requireMock('../../services/secureStorage');
      storage.getPairingToken.mockResolvedValue({v:1});
      render(<SessionScreen />);
      fireEvent.press(screen.getByRole('tab', {name:'设备'}));
      await waitFor(()=>expect(screen.getByText('重新连接')).toBeTruthy());
      expect(screen.getByText('Mac 暂未连接')).toBeTruthy();
      mockConnect.mockClear();
      fireEvent.press(screen.getByText('重新连接'));
      await waitFor(()=>expect(mockConnect).toHaveBeenCalledWith({v:1}));
    });

    test('menu can end a reconnecting local session', async () => {
      useAIStoreMock.default.mockReturnValue({connectionStatus:'reconnecting',aiState:'idle'});
      render(<SessionScreen />);
      fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      fireEvent.press(screen.getByText('断开本地电脑'));
      await waitFor(()=>expect(mockDisconnect).toHaveBeenCalled());
      expect(mockRouter.replace).toHaveBeenCalledWith('/(connect)/connect');
    });

  });

  describe('remote video viewport (Story 2.3)', () => {
    test('local device viewer receives the real WebRTC stream', async () => {
      const mockStream = { toURL: () => 'mock-stream-url' };
      const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC') as {
        useWebRTC: jest.Mock;
      };
      useWebRTC.mockReturnValue({
        connect: mockConnect,
        disconnect: mockDisconnect,
        sendMessage: jest.fn(),
        setOnDataChannelMessage: jest.fn(),
        remoteStream: mockStream,
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
      });

      render(<SessionScreen />);

      fireEvent.press(screen.getByRole('tab',{name:'设备'}));
      const {RTCView}=require('react-native-webrtc');
      expect(screen.UNSAFE_getByType(RTCView).props.streamURL).toBe('mock-stream-url');
    });

    test('tabs separate chat composer from the device viewer', async () => {
      useAIStoreMock.default.mockReturnValue({connectionStatus:'connected',aiState:'idle'});
      render(<SessionScreen />);
      expect(screen.getByLabelText('消息')).toBeTruthy();
      expect(screen.queryByTestId('cloud-desktop-screen')).toBeNull();
      fireEvent.press(screen.getByRole('tab',{name:'设备'}));
      expect(screen.getByTestId('cloud-desktop-screen')).toBeTruthy();
      fireEvent.press(screen.getByRole('tab',{name:'设备'}));
      expect(screen.queryByLabelText('消息')).toBeNull();
    });

    test('[P1] 2.3-UNIT-007: orientation unlocked on session mount', async () => {
      const ScreenOrientation = jest.requireMock('expo-screen-orientation') as {
        unlockAsync: jest.Mock;
      };

      render(<SessionScreen />);

      expect(ScreenOrientation.unlockAsync).toHaveBeenCalled();
    });

    test('[P1] 2.3-UNIT-008: orientation locked to portrait on unmount', async () => {
      const ScreenOrientation = jest.requireMock('expo-screen-orientation') as {
        lockAsync: jest.Mock;
        OrientationLock: { PORTRAIT_UP: number };
      };

      const { unmount } = render(<SessionScreen />);
      unmount();

      expect(ScreenOrientation.lockAsync).toHaveBeenCalledWith(
        ScreenOrientation.OrientationLock.PORTRAIT_UP,
      );
    });

    test('missing stream shows waiting state and disables takeover', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
      });

      render(<SessionScreen />);

      fireEvent.press(screen.getByRole('tab',{name:'设备'}));
      expect(screen.getByText('连接中…')).toBeTruthy();
      expect(screen.getByLabelText('接管电脑').props.accessibilityState.disabled).toBe(true);
    });
  });

  describe('VoiceVisualizer integration (Story 2.4)', () => {
    test('[P0] 2.4-UNIT-001: mic button shown when connected, tapping it shows VoiceVisualizer', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      // VoiceVisualizer is NOT shown until mic button is tapped
      expect(screen.queryByText('正在聆听，轻点完成')).toBeNull();
      expect(screen.getByTestId('mic-button')).toBeTruthy();

      // Tap mic button to enter voice mode
      await act(async () => { fireEvent.press(screen.getByTestId('mic-button')); });
      expect(screen.getByText('正在聆听，轻点完成')).toBeTruthy();
    });

    test('[P0] 2.4-UNIT-002: VoiceVisualizer hidden when disconnected', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'disconnected',
        setConnectionStatus: jest.fn(),
        aiState: 'disconnected',
      });

      render(<SessionScreen />);
      expect(screen.queryByText('正在聆听，轻点完成')).toBeNull();
    });

    test('[P0] 2.4-UNIT-003: chat input bar shown during reconnecting (chat-only mode)', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'reconnecting',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);
      // Input bar is visible during reconnecting - user can chat with conversational model
      expect(screen.getByLabelText('消息')).toBeTruthy();
      expect(screen.getByTestId('mic-button')).toBeTruthy();
    });

    test('[P1] 2.4-UNIT-004: mic permission denied banner shown when connected', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      const { useVoiceCapture } = jest.requireMock('../../hooks/useVoiceCapture') as {
        useVoiceCapture: jest.Mock;
      };
      useVoiceCapture.mockReturnValue({
        audioLevel: { value: 0 },
        isCapturing: false,
        hasPermission: false,
        startCapture: jest.fn(() => Promise.resolve(false)),
        stopCapture: jest.fn(),
        getAudioBuffer: jest.fn(() => []),
        requestPermission: jest.fn(),
        setOnAudioData: jest.fn(),
      });

      render(<SessionScreen />);
      expect(screen.getByText(/麦克风权限未开启/)).toBeTruthy();
      await act(async () => { fireEvent.press(screen.getByLabelText('语音输入')); });
      expect(useVoiceCapture().startCapture).toHaveBeenCalled();
      expect(screen.queryByText('正在聆听，轻点完成')).toBeNull();
    });

    test('[P1] 2.4-UNIT-005: voice capture does NOT auto-start on connect (toggle required)', async () => {
      const mockStartCapture = jest.fn(() => Promise.resolve(true));
      const { useVoiceCapture } = jest.requireMock('../../hooks/useVoiceCapture') as {
        useVoiceCapture: jest.Mock;
      };
      useVoiceCapture.mockReturnValue({
        audioLevel: { value: 0 },
        isCapturing: false,
        hasPermission: null,
        startCapture: mockStartCapture,
        stopCapture: jest.fn(),
        getAudioBuffer: jest.fn(() => []),
        requestPermission: jest.fn(),
        setOnAudioData: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);
      // Voice capture should NOT auto-start - user must tap the voice button
      expect(mockStartCapture).not.toHaveBeenCalled();
    });

    test('[P0] 2.5-UNIT-025: mic button enters voice mode, cancel stops capture', async () => {
      const mockStartCapture = jest.fn(() => Promise.resolve(true));
      const mockStopCapture = jest.fn();
      const { useVoiceCapture } = jest.requireMock('../../hooks/useVoiceCapture') as {
        useVoiceCapture: jest.Mock;
      };
      useVoiceCapture.mockReturnValue({
        audioLevel: { value: 0 },
        isCapturing: false,
        hasPermission: null,
        startCapture: mockStartCapture,
        stopCapture: mockStopCapture,
        getAudioBuffer: jest.fn(() => []),
        requestPermission: jest.fn(),
        setOnAudioData: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      // Initially in text mode - no voice input bar
      expect(screen.getByLabelText('消息')).toBeTruthy();
      expect(screen.queryByText('正在聆听，轻点完成')).toBeNull();

      // Tap mic button to enter voice mode
      await act(async () => { fireEvent.press(screen.getByTestId('mic-button')); });
      expect(mockStartCapture).toHaveBeenCalledTimes(1);

      // Voice mode active - voice input bar shown, text input bar hidden
      expect(screen.getByText('正在聆听，轻点完成')).toBeTruthy();
      expect(screen.queryByLabelText('消息')).toBeNull();

      // Tap cancel to exit voice mode
      fireEvent.press(screen.getByLabelText('取消录音'));
      expect(mockStopCapture).toHaveBeenCalledTimes(1);

      // Back to text mode
      expect(screen.getByLabelText('消息')).toBeTruthy();
      expect(screen.queryByText('正在聆听，轻点完成')).toBeNull();
    });

    test('[P0] 2.5-UNIT-026: voice send button stops capture and exits voice mode', async () => {
      const mockStartCapture = jest.fn(() => Promise.resolve(true));
      const mockStopCapture = jest.fn();
      const { useVoiceCapture } = jest.requireMock('../../hooks/useVoiceCapture') as {
        useVoiceCapture: jest.Mock;
      };
      useVoiceCapture.mockReturnValue({
        audioLevel: { value: 0 },
        isCapturing: false,
        hasPermission: null,
        startCapture: mockStartCapture,
        stopCapture: mockStopCapture,
        getAudioBuffer: jest.fn(() => []),
        requestPermission: jest.fn(),
        setOnAudioData: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      // Enter voice mode
      await act(async () => { fireEvent.press(screen.getByTestId('mic-button')); });
      expect(mockStartCapture).toHaveBeenCalledTimes(1);

      // Tap send - stops capture and returns to text mode (async handler)
      await act(async () => {
        fireEvent.press(screen.getByLabelText('完成录音'));
      });
      expect(mockStopCapture).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText('消息')).toBeTruthy();
    });
  });

  describe('ExecutionThread integration (Story 5.3)', () => {
    test('[P0] 5.3-UNIT-040: ExecutionThread rendered when connected', async () => {
      useAIStoreMock.default.mockReturnValue({
        executionEntries: [{id:'history-1',type:'user_message',content:'之前的任务',timestamp:1}],
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);
      expect(screen.getByTestId('execution-thread')).toBeTruthy();
      expect(screen.queryByTestId('chat-empty-background')).toBeNull();
      expect(screen.getByLabelText('消息')).toBeTruthy();
    });

    test('[P0] 5.3-UNIT-041: ExecutionThread rendered in chat-only mode when disconnected', async () => {
      useAIStoreMock.default.mockReturnValue({
        executionEntries: [{id:'history-1',type:'user_message',content:'之前的任务',timestamp:1}],
        connectionStatus: 'disconnected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle', // Reset to idle for chat-only mode
      });

      render(<SessionScreen />);
      // Chat-only mode: thread IS rendered so user can continue chatting
      expect(screen.getByTestId('execution-thread')).toBeTruthy();
      expect(screen.queryByTestId('chat-empty-background')).toBeNull();
      expect(screen.getByLabelText('消息')).toBeTruthy();
    });

    test('[P0] 5.3-UNIT-042: setOnToolCall is wired on mount', async () => {
      const mockSetOnToolCall = jest.fn();
      const { useConversation } = jest.requireMock('../../hooks/useConversation') as {
        useConversation: jest.Mock;
      };
      useConversation.mockReturnValue({
        connect: jest.fn(() => Promise.resolve()),
        sendTextMessage: jest.fn(),
        sendUserIntent: jest.fn(),
        transcribeAudio: jest.fn(() => Promise.resolve('')),
        handleToolResult: jest.fn(),
        resetHistory: jest.fn(),
        setSendDataChannelMessage: jest.fn(),
        setOnTextResponse: jest.fn(),
        setOnError: jest.fn(),
        setOnToolCall: mockSetOnToolCall,
        close: jest.fn(),
      });

      render(<SessionScreen />);
      expect(mockSetOnToolCall).toHaveBeenCalledWith(expect.any(Function));
    });

    test('busy local chat exposes a stop action and progress', async () => {
      const mockStream = { toURL: () => 'mock-stream-url' };
      const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC') as {
        useWebRTC: jest.Mock;
      };
      useWebRTC.mockReturnValue({
        connect: mockConnect,
        disconnect: mockDisconnect,
        sendMessage: jest.fn(),
        setOnDataChannelMessage: jest.fn(),
        remoteStream: mockStream,
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'executing',
        layoutMode: 'video-focus',
        orientation: 'portrait',
        executionEntries: [],
        isManualMode: false,
        suggestedActions: [],
      });

      render(<SessionScreen />);
      expect(screen.getByLabelText('停止执行')).toBeTruthy();
      expect(screen.getByText('jerry助手 正在处理…')).toBeTruthy();
    });

    test('device tab hides chat controls with legacy video-focus preference', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
        layoutMode: 'video-focus',
        orientation: 'portrait',
        executionEntries: [],
        isManualMode: false,
        suggestedActions: [],
      });

      render(<SessionScreen />);
      fireEvent.press(screen.getByRole('tab',{name:'设备'}));
      expect(screen.queryByLabelText('消息')).toBeNull();
      expect(screen.queryByTestId('mic-button')).toBeNull();
      expect(screen.queryByTestId('chat-send-button')).toBeNull();
    });

    test('device tab hides chat controls in landscape', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
        layoutMode: 'fullscreen-video',
        orientation: 'landscape',
        executionEntries: [],
        isManualMode: false,
        suggestedActions: [],
      });

      render(<SessionScreen />);
      fireEvent.press(screen.getByRole('tab',{name:'设备'}));
      expect(screen.queryByLabelText('消息')).toBeNull();
      expect(screen.queryByTestId('mic-button')).toBeNull();
    });

    test('[P0] 5.3-UNIT-047: handleSend adds user_message and thinking execution entries', async () => {
      const mockAddExecutionEntry = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: mockAddExecutionEntry,
        updateExecutionEntry: jest.fn(),
        setExecutionEntries: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: jest.fn(),
        setSendConfirmationResponse: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      const textInput = screen.getByTestId('chat-text-input');
      fireEvent.changeText(textInput, 'Hello AI');
      fireEvent.press(screen.getByTestId('chat-send-button'));

      // Should add user_message entry then thinking entry
      expect(mockAddExecutionEntry).toHaveBeenCalledTimes(2);
      expect(mockAddExecutionEntry).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'user_message', content: 'Hello AI' }),
      );
      expect(mockAddExecutionEntry).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'thinking', content: "正在思考…" }),
      );
    });

    test('[P0] 5.3-UNIT-048: onTextResponse callback adds ai_response entry', async () => {
      const mockAddExecutionEntry = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: mockAddExecutionEntry,
        updateExecutionEntry: jest.fn(),
        setExecutionEntries: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: jest.fn(),
        setSendConfirmationResponse: jest.fn(),
      });

      const mockSetOnTextResponse = jest.fn();
      const { useConversation } = jest.requireMock('../../hooks/useConversation') as {
        useConversation: jest.Mock;
      };
      useConversation.mockReturnValue({
        connect: jest.fn(() => Promise.resolve()),
        sendTextMessage: jest.fn(),
        sendUserIntent: jest.fn(),
        transcribeAudio: jest.fn(() => Promise.resolve('')),
        handleToolResult: jest.fn(),
        resetHistory: jest.fn(),
        setSendDataChannelMessage: jest.fn(),
        setOnTextResponse: mockSetOnTextResponse,
        setOnError: jest.fn(),
        setOnToolCall: jest.fn(),
        close: jest.fn(),
      });

      render(<SessionScreen />);

      // Extract the handler passed to setOnTextResponse and invoke it
      const textHandler = mockSetOnTextResponse.mock.calls[0][0];
      textHandler('Hello from AI');

      expect(mockAddExecutionEntry).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ai_response', content: 'Hello from AI' }),
      );
    });

    test('[P0] 5.3-UNIT-049: tool_result data channel message updates tool_call status', async () => {
      const mockUpdateExecutionEntry = jest.fn();
      const mockAddExecutionEntry = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: mockAddExecutionEntry,
        updateExecutionEntry: mockUpdateExecutionEntry,
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: jest.fn(),
        setSendConfirmationResponse: jest.fn(),
      });

      let dataChannelHandler: ((msg: any) => void) | null = null;
      const mockSetOnDataChannelMessage = jest.fn((handler: any) => {
        dataChannelHandler = handler;
      });
      const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC') as {
        useWebRTC: jest.Mock;
      };
      useWebRTC.mockReturnValue({
        connect: mockConnect,
        disconnect: mockDisconnect,
        sendMessage: jest.fn(),
        setOnDataChannelMessage: mockSetOnDataChannelMessage,
        remoteStream: null,
      });

      render(<SessionScreen />);

      // Simulate a tool_result data channel message
      if (dataChannelHandler) {
        dataChannelHandler({
          type: 'tool_result',
          id: 'msg-1',
          payload: {
            gemini_call_id: 'call-1',
            name: 'execute_cli',
            result: { output: 'hello', execution_result: 'success' },
          },
        });
      }

      // Should add a tool_result execution entry
      expect(mockAddExecutionEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'tool_result',
          metadata: expect.objectContaining({ status: 'success' }),
        }),
      );
    });

    test('[P0] 5.3-UNIT-043: clearExecutionEntries called on leave session', async () => {
      const mockClearExecutionEntries = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: mockClearExecutionEntries,
        executionEntries: [],
        activeSession: null,
        setActiveSession: jest.fn(),
        setSendConfirmationResponse: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      const disconnectButton = screen.getByText('断开本地电脑');
      fireEvent.press(disconnectButton);

      await waitFor(() => {
        expect(mockClearExecutionEntries).toHaveBeenCalled();
      });
    });
  });

  describe('ExecutionInputBar integration (Story 5.4)', () => {
    test('[P0] 5.4-UNIT-050: ExecutionInputBar rendered when isConnected === true', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);
      expect(screen.getByLabelText('消息')).toBeTruthy();
    });

    test('[P0] 5.4-UNIT-051: handleStopExecution calls sendMessage with type execution_stop', async () => {
      const mockSendMessage = jest.fn();
      const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC') as {
        useWebRTC: jest.Mock;
      };
      useWebRTC.mockReturnValue({
        connect: mockConnect,
        disconnect: mockDisconnect,
        sendMessage: mockSendMessage,
        setOnDataChannelMessage: jest.fn(),
        remoteStream: null,
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'executing',
      });

      render(<SessionScreen />);

      fireEvent.press(screen.getByTestId('stop-execution-button'));

      expect(mockSendMessage).toHaveBeenCalledWith(
        'execution_stop',
        expect.objectContaining({ reason: 'user_cancelled' }),
      );
    });

    test('[P0] 5.4-UNIT-052: handleMicPress calls setAIState with recording', async () => {
      const mockSetAIState = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: mockSetAIState,
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: jest.fn(),
        setSendConfirmationResponse: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      await act(async () => { fireEvent.press(screen.getByTestId('mic-button')); });

      expect(mockSetAIState).toHaveBeenCalledWith('recording');
    });

    test('[P0] 5.4-UNIT-053: handleVoiceCancel calls setAIState with idle', async () => {
      const mockSetAIState = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: mockSetAIState,
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: jest.fn(),
        setSendConfirmationResponse: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      // Enter voice mode first
      await act(async () => { fireEvent.press(screen.getByTestId('mic-button')); });

      // Then cancel
      fireEvent.press(screen.getByLabelText('取消录音'));

      expect(mockSetAIState).toHaveBeenCalledWith('idle');
    });
  });

  describe('session persistence (Story 5.6)', () => {
    test('[P0] 5.6-UNIT-016: connectionStatus connected creates new session via setActiveSession', async () => {
      const mockSetActiveSession = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
        connectionStatus: 'connected', // required for M2 post-await guard
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({
            id: expect.any(String),
            startTime: expect.any(Number),
            entryCount: 0,
            modelUsed: 'gemini-2.5-flash',
          }),
        );
      });
    });

    test('[P0] 5.7-UNIT-030: session modelUsed reflects persisted non-default model (AC#3)', async () => {
      const { loadAISettings } = jest.requireMock('../../services/aiSettings') as {
        loadAISettings: jest.Mock;
      };
      loadAISettings.mockResolvedValue({
        conversationModel: 'gemini-2.5-pro',
        executionModel: 'gemini-2.5-pro',
        computerUseBackend: 'omniparser',
        customInstructions: null,
        thinkingEnabled: null,
      });

      const mockSetActiveSession = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
        connectionStatus: 'connected',
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({
            modelUsed: 'gemini-2.5-pro',
          }),
        );
      });
    });

    test('[P0] 5.6-UNIT-017: existing activeSession preserved on new connection (restore flow)', async () => {
      const sessionStorage = jest.requireMock('../../services/sessionStorage') as {
        finalizeSession: jest.Mock;
        upsertSessionMeta: jest.Mock;
      };

      const existingSession = { id: 'old-sess', startTime: 1000, entryCount: 2, modelUsed: 'gemini-2.5-flash' };
      const mockSetActiveSession = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [{ id: 'e1', type: 'user_message', content: 'hi', timestamp: 1 }],
        activeSession: existingSession,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      // Existing session should NOT be finalized - it's kept for restore/continue flow
      expect(sessionStorage.finalizeSession).not.toHaveBeenCalled();
      expect(mockSetActiveSession).not.toHaveBeenCalled();
      expect(sessionStorage.upsertSessionMeta).not.toHaveBeenCalled();
    });

    test('[P0] 5.6-UNIT-018: handleLeaveSession finalizes active session with entries', async () => {
      const sessionStorage = jest.requireMock('../../services/sessionStorage') as {
        finalizeSession: jest.Mock;
        saveSessionEntries: jest.Mock;
      };

      const activeSession = { id: 'active-sess', startTime: 2000, entryCount: 1, modelUsed: 'gemini-2.5-flash' };
      const mockSetActiveSession = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [{ id: 'e1', type: 'user_message', content: 'hi', timestamp: 1 }],
        activeSession: activeSession,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      const disconnectButton = screen.getByText('断开本地电脑');
      fireEvent.press(disconnectButton);

      await waitFor(() => {
        expect(sessionStorage.finalizeSession).toHaveBeenCalledWith('active-sess', expect.any(Number));
      });
    });

    test('handleLeaveSession skips persistence when entries are empty', async () => {
      const sessionStorage = jest.requireMock('../../services/sessionStorage') as {
        finalizeSession: jest.Mock;
        saveSessionEntries: jest.Mock;
        upsertSessionMeta: jest.Mock;
      };

      const activeSession = { id: 'empty-sess', startTime: 2000, entryCount: 0, modelUsed: 'gemini-2.5-flash' };
      const mockSetActiveSession = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: activeSession,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      const disconnectButton = screen.getByText('断开本地电脑');
      fireEvent.press(disconnectButton);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalledWith(null);
      });

      expect(sessionStorage.saveSessionEntries).not.toHaveBeenCalled();
      expect(sessionStorage.upsertSessionMeta).not.toHaveBeenCalled();
      expect(sessionStorage.finalizeSession).not.toHaveBeenCalled();
    });

    test('[P0] 5.6-UNIT-019: handleLeaveSession calls setActiveSession(null)', async () => {
      const activeSession = { id: 'active-sess', startTime: 2000, entryCount: 1, modelUsed: 'gemini-2.5-flash' };
      const mockSetActiveSession = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: activeSession,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      const disconnectButton = screen.getByText('断开本地电脑');
      fireEvent.press(disconnectButton);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalledWith(null);
      });
    });

    test('hamburger menu renders in session screen with new-session action', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);
      expect(screen.getByLabelText('打开聊天菜单')).toBeTruthy();

      await act(async () => {
        fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      });
      expect(screen.getByText('新建聊天')).toBeTruthy();
    });

    test('new-session via hamburger menu finalizes current session and creates fresh session', async () => {
      const sessionStorage = jest.requireMock('../../services/sessionStorage') as {
        finalizeSession: jest.Mock;
        saveSessionEntries: jest.Mock;
        upsertSessionMeta: jest.Mock;
      };

      const activeSession = { id: 'old-sess', startTime: 1000, entryCount: 2, modelUsed: 'gemini-2.5-flash' };
      const mockSetActiveSession = jest.fn();
      const mockClearExecutionEntries = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: mockClearExecutionEntries,
        executionEntries: [{ id: 'e1', type: 'user_message', content: 'hi', timestamp: 1 }],
        activeSession: activeSession,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      await act(async () => {
        fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      });
      await act(async () => {
        fireEvent.press(screen.getByText('新建聊天'));
      });

      // Old session finalized
      expect(sessionStorage.finalizeSession).toHaveBeenCalledWith('old-sess', expect.any(Number));
      // Thread cleared
      expect(mockClearExecutionEntries).toHaveBeenCalled();
      // New session created
      expect(mockSetActiveSession).toHaveBeenCalledWith(
        expect.objectContaining({
          id: expect.any(String),
          startTime: expect.any(Number),
          entryCount: 0,
          modelUsed: 'gemini-2.5-flash',
        }),
      );
    });

    test('new-session via hamburger menu skips persistence when current session has no entries', async () => {
      const sessionStorage = jest.requireMock('../../services/sessionStorage') as {
        finalizeSession: jest.Mock;
        saveSessionEntries: jest.Mock;
        upsertSessionMeta: jest.Mock;
      };

      const activeSession = { id: 'empty-sess', startTime: 1000, entryCount: 0, modelUsed: 'gemini-2.5-flash' };
      const mockSetActiveSession = jest.fn();
      const mockClearExecutionEntries = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: mockClearExecutionEntries,
        executionEntries: [],
        activeSession: activeSession,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      await act(async () => {
        fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      });
      await act(async () => {
        fireEvent.press(screen.getByText('新建聊天'));
      });

      // No persistence for empty session
      expect(sessionStorage.saveSessionEntries).not.toHaveBeenCalled();
      expect(sessionStorage.finalizeSession).not.toHaveBeenCalled();
      // But thread is cleared and new session is created
      expect(mockClearExecutionEntries).toHaveBeenCalled();
      expect(mockSetActiveSession).toHaveBeenCalledWith(
        expect.objectContaining({ entryCount: 0 }),
      );
    });

    test('hamburger history button navigates to history screen', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      await act(async () => {
        fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      });
      await act(async () => {
        fireEvent.press(screen.getByText('聊天记录'));
      });

      expect(mockRouter.push).toHaveBeenCalledWith('./history');
    });

    test('hamburger settings button navigates to settings screen', async () => {
      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      await act(async () => {
        fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      });
      await act(async () => {
        fireEvent.press(screen.getByText('模型与设置'));
      });

      expect(mockRouter.push).toHaveBeenCalledWith('./settings');
    });

    test('hamburger disconnect button triggers handleLeaveSession', async () => {
      const mockSetActiveSession = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: jest.fn(),
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: mockSetActiveSession,
        setSendConfirmationResponse: jest.fn(),
      });
      (useAIStoreMock.default as jest.Mock & { subscribe: jest.Mock }).subscribe = jest.fn(() => jest.fn());

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      await act(async () => {
        fireEvent.press(screen.getByLabelText('打开聊天菜单'));
      });
      await act(async () => {
        fireEvent.press(screen.getByText('断开本地电脑'));
      });

      expect(mockRouter.replace).toHaveBeenCalledWith('/(connect)/connect');
    });
  });

  test('first permission rejection never enters recording mode', async () => {
    const voice=jest.requireMock('../../hooks/useVoiceCapture').useVoiceCapture;
    voice.mockReturnValue({...voice(), hasPermission:null, startCapture:jest.fn(async()=>false)});
    render(<SessionScreen />);
    await act(async()=>{fireEvent.press(screen.getByLabelText('语音输入'));});
    expect(screen.queryByText('正在聆听，轻点完成')).toBeNull();
    expect(screen.getByLabelText('消息')).toBeTruthy();
    expect((useAIStoreMock.default as any).getState().setAIState).not.toHaveBeenCalledWith('recording');
  });

  test('leaving chat during microphone permission prevents late recording UI', async () => {
    let resolve!: (value:boolean)=>void;
    const voice=jest.requireMock('../../hooks/useVoiceCapture').useVoiceCapture;
    const startCapture=jest.fn(()=>new Promise<boolean>(r=>{resolve=r;}));
    voice.mockReturnValue({...voice(), startCapture});
    render(<SessionScreen />);
    fireEvent.press(screen.getByLabelText('语音输入'));
    fireEvent.press(screen.getByLabelText('语音输入'));
    expect(startCapture).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByRole('tab',{name:'连接'}));
    await act(async()=>{resolve(true);});
    fireEvent.press(screen.getByRole('tab',{name:'聊天'}));
    expect(screen.queryByText('正在聆听，轻点完成')).toBeNull();
    expect(voice().stopCapture).toHaveBeenCalled();
  });

  describe('AuroraVoice integration (Story 5.5)', () => {
    test('[P0] 5.5-UNIT-034: handleVoiceSend with empty audio buffer exits voice mode immediately', async () => {
      const mockStopCapture = jest.fn();
      const mockGetAudioBuffer = jest.fn(() => []); // empty buffer
      const { useVoiceCapture } = jest.requireMock('../../hooks/useVoiceCapture') as {
        useVoiceCapture: jest.Mock;
      };
      useVoiceCapture.mockReturnValue({
        audioLevel: { value: 0 },
        isCapturing: false,
        hasPermission: null,
        startCapture: jest.fn(() => Promise.resolve(true)),
        stopCapture: mockStopCapture,
        getAudioBuffer: mockGetAudioBuffer,
        requestPermission: jest.fn(),
        setOnAudioData: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      // Enter voice mode
      await act(async () => { fireEvent.press(screen.getByTestId('mic-button')); });
      expect(screen.getByText('正在聆听，轻点完成')).toBeTruthy();

      // Press send with empty buffer - should exit voice mode immediately
      await act(async () => {
        fireEvent.press(screen.getByLabelText('完成录音'));
      });

      expect(mockStopCapture).toHaveBeenCalled();
      expect(screen.getByLabelText('消息')).toBeTruthy();
    });

    test('[P0] 5.8-DC-008: device_control_result success adds tool_result entry to execution thread', async () => {
      const mockAddExecutionEntry = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: mockAddExecutionEntry,
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: jest.fn(),
        setSendConfirmationResponse: jest.fn(),
      });

      let dataChannelHandler: ((msg: any) => void) | null = null;
      const mockSetOnDataChannelMessage = jest.fn((handler: any) => {
        dataChannelHandler = handler;
      });
      const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC') as { useWebRTC: jest.Mock };
      useWebRTC.mockReturnValue({
        connect: mockConnect,
        disconnect: mockDisconnect,
        sendMessage: jest.fn(),
        setOnDataChannelMessage: mockSetOnDataChannelMessage,
        remoteStream: null,
      });

      render(<SessionScreen />);

      if (dataChannelHandler) {
        dataChannelHandler({
          type: 'device_control_result',
          id: 'msg-2',
          payload: { action: 'lock_screen', status: 'success', message: 'Screen locked.', voice_message: 'Screen locked.' },
        });
      }

      expect(mockAddExecutionEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'tool_result',
          content: 'Screen locked.',
          metadata: expect.objectContaining({ name: 'device_control', status: 'success' }),
        }),
      );
    });

    test('[P0] 5.8-DC-009: device_control_result error adds tool_result entry with error status', async () => {
      const mockAddExecutionEntry = jest.fn();
      (useAIStoreMock.default as jest.Mock & { getState: jest.Mock }).getState = jest.fn().mockReturnValue({
        setLayoutMode: jest.fn(),
        setConnectionStatus: jest.fn(),
        setAIState: jest.fn(),
        setConnectionFlow: jest.fn(),
        addExecutionEntry: mockAddExecutionEntry,
        updateExecutionEntry: jest.fn(),
        clearExecutionEntries: jest.fn(),
        executionEntries: [],
        activeSession: null,
        setActiveSession: jest.fn(),
        setSendConfirmationResponse: jest.fn(),
      });

      let dataChannelHandler: ((msg: any) => void) | null = null;
      const mockSetOnDataChannelMessage = jest.fn((handler: any) => {
        dataChannelHandler = handler;
      });
      const { useWebRTC } = jest.requireMock('../../hooks/useWebRTC') as { useWebRTC: jest.Mock };
      useWebRTC.mockReturnValue({
        connect: mockConnect,
        disconnect: mockDisconnect,
        sendMessage: jest.fn(),
        setOnDataChannelMessage: mockSetOnDataChannelMessage,
        remoteStream: null,
      });

      render(<SessionScreen />);

      if (dataChannelHandler) {
        dataChannelHandler({
          type: 'device_control_result',
          id: 'msg-3',
          payload: { action: 'keep_awake_on', status: 'error', message: 'Keep-awake process exited immediately.', voice_message: 'Keep awake failed to start.' },
        });
      }

      expect(mockAddExecutionEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'tool_result',
          content: 'Keep-awake process exited immediately.',
          metadata: expect.objectContaining({ name: 'device_control', status: 'error' }),
        }),
      );
    });

    test('[P0] 5.5-UNIT-035: handleVoiceSend exits voice mode immediately and populates chatInput', async () => {
      let resolveTranscription: (value: string) => void;
      const transcriptionPromise = new Promise<string>((resolve) => {
        resolveTranscription = resolve;
      });

      const mockStopCapture = jest.fn();
      const mockGetAudioBuffer = jest.fn(() => [new Uint8Array([1, 2, 3])]); // non-empty
      const { useVoiceCapture } = jest.requireMock('../../hooks/useVoiceCapture') as {
        useVoiceCapture: jest.Mock;
      };
      useVoiceCapture.mockReturnValue({
        audioLevel: { value: 0 },
        isCapturing: false,
        hasPermission: null,
        startCapture: jest.fn(() => Promise.resolve(true)),
        stopCapture: mockStopCapture,
        getAudioBuffer: mockGetAudioBuffer,
        requestPermission: jest.fn(),
        setOnAudioData: jest.fn(),
      });

      const mockTranscribeAudio = jest.fn(() => transcriptionPromise);
      const { useConversation } = jest.requireMock('../../hooks/useConversation') as {
        useConversation: jest.Mock;
      };
      useConversation.mockReturnValue({
        connect: jest.fn(() => Promise.resolve()),
        sendTextMessage: jest.fn(),
        sendUserIntent: jest.fn(),
        transcribeAudio: mockTranscribeAudio,
        handleToolResult: jest.fn(),
        resetHistory: jest.fn(),
        setSendDataChannelMessage: jest.fn(),
        setOnTextResponse: jest.fn(),
        setOnError: jest.fn(),
        setOnToolCall: jest.fn(),
        close: jest.fn(),
      });

      useAIStoreMock.default.mockReturnValue({
        connectionStatus: 'connected',
        setConnectionStatus: jest.fn(),
        aiState: 'idle',
      });

      render(<SessionScreen />);

      // Enter voice mode
      await act(async () => { fireEvent.press(screen.getByTestId('mic-button')); });
      expect(screen.getByText('正在聆听，轻点完成')).toBeTruthy();

      // Press send - starts transcription, voice mode stays active
      let sendPromise: Promise<void>;
      await act(async () => {
        sendPromise = (async () => {
          fireEvent.press(screen.getByLabelText('完成录音'));
        })();
      });

      // Voice mode exits immediately (before transcription resolves)
      expect(screen.getByLabelText('消息')).toBeTruthy();
      expect(screen.queryByText('正在聆听，轻点完成')).toBeNull();
      expect(mockTranscribeAudio).toHaveBeenCalled();

      // Resolve transcription
      await act(async () => {
        resolveTranscription!('hello world');
      });

      // chatInput populated with transcription
      expect(screen.getByTestId('chat-text-input').props.value).toBe('hello world');
    });
  });
});
