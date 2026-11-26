import React, { useState, useCallback, useEffect, useRef } from 'react';
import { View, Pressable, TextInput, Modal } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Camera } from 'expo-camera';
import { revokeDeviceOrNotify } from '../../services/revokeDevice';
import {
  savePairingToken,
  saveApiKeysFromPayload,
  clearPairingToken,
  clearAllApiKeys,
  getPairingToken,
} from '../../services/secureStorage';
import QRScanner from '../../components/QRScanner';
import { ScreenContainer, Text, ContopIcon } from '../../components';
import { setTempPayload } from '../../services/tempPayloadBridge';
import useAIStore from '../../stores/useAIStore';
import { DEFAULT_STUN_CONFIG } from '../../services/pairingPayload';
import type { PairingPayload, ProviderAuth } from '../../types';

import { redeemConnectionCode } from '../../services/connectionCode';

type Mode = 'chooser' | 'qr' | 'manual' | 'code';

export default function ConnectScreen(): React.JSX.Element {
  const router = useRouter();
  const { message } = useLocalSearchParams<{ message?: string }>();
  const [mode, setMode] = useState<Mode>('chooser');
  const [scanError, setScanError] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [isReturningUser, setIsReturningUser] = useState(false);
  const [isTempScan, setIsTempScan] = useState(false);
  const [showForgetConfirm, setShowForgetConfirm] = useState(false);
  const [isForgetting, setIsForgetting] = useState(false);
  const storedPayloadRef = useRef<PairingPayload | null>(null);

  // Check if user has stored permanent credentials
  useEffect(() => {
    (async () => {
      const stored = await getPairingToken();
      if (stored && stored.connection_type !== 'temp') {
        setIsReturningUser(true);
        storedPayloadRef.current = stored;
      }
    })();
  }, []);

  // Manual entry fields
  const [connectionCode, setConnectionCode] = useState('');
  const [manualToken, setManualToken] = useState('');
  const [hostIp, setHostIp] = useState('');
  const [port, setPort] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [showApiKeys, setShowApiKeys] = useState(false);

  // Reconnect with stored credentials (returning user only)
  const handleReconnect = useCallback(async () => {
    setErrorMessage('');

    router.replace('/(connect)/reconnecting');
  }, [router]);

  // Start a temp QR scan flow
  const handleTempConnect = useCallback(async () => {
    setIsTempScan(true);
    setMode('qr');
    setErrorMessage('');

    const { status } = await Camera.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      setErrorMessage(
        "扫码需要相机权限，请在系统设置中允许访问相机。",
      );
      return;
    }
    setCameraReady(true);
  }, []);

  // Camera access is requested only after the user chooses QR pairing.
  const handleQRSelect = useCallback(async () => {
    setIsTempScan(false);
    setMode('qr');
    setErrorMessage('');

    const { status } = await Camera.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      setErrorMessage(
        "扫码需要相机权限，请在系统设置中允许访问相机。",
      );
      return;
    }
    setCameraReady(true);
  }, []);

  function handleBack() {
    setMode('chooser');
    setErrorMessage('');
    setScanError('');
    setCameraReady(false);
    setIsTempScan(false);
  }

  async function handleForgetConfirm() {
    if (isForgetting) return;
    setIsForgetting(true);

    // Best-effort server notification (3s timeout - don't block the user)
    try {
      const payload = storedPayloadRef.current;
      if (payload) {
        await revokeDeviceOrNotify(payload);
      }
    } catch { /* Ignore - local cleanup proceeds regardless */ }

    // Reset UI state before hardReset to avoid setters on potentially unmounted component
    setIsForgetting(false);
    setShowForgetConfirm(false);
    setIsReturningUser(false);
    storedPayloadRef.current = null;

    try {
      await clearPairingToken();
      await clearAllApiKeys();
      useAIStore.getState().hardReset();
    } catch { /* Best effort */ }
  }

  async function handleScanSuccess(payload: PairingPayload) {
    // Pairing/video/manual control do not require model credentials.

    // Apply provider auth from QR pa field into store immediately so subscription
    // mode is active even before the WebSocket state_update arrives.
    if (payload.pa) {
      const providerAuth: ProviderAuth = {
        gemini: { mode: payload.pa.g === 'sub' ? 'cli_proxy' : 'api_key', available: payload.pa.g === 'sub' },
        anthropic: { mode: payload.pa.a === 'sub' ? 'cli_proxy' : 'api_key', available: payload.pa.a === 'sub' },
        openai: { mode: payload.pa.o === 'sub' ? 'cli_proxy' : 'api_key', available: payload.pa.o === 'sub' },
      };
      useAIStore.getState().setProviderAuth(providerAuth);
      // Pre-set mobile auth preference for subscription providers - only if the user
      // hasn't already made an explicit manual choice (don't silently override preferences).
      const existingPrefs = useAIStore.getState().mobileAuthPreference;
      if (payload.pa.g === 'sub' && !existingPrefs.gemini) useAIStore.getState().setMobileAuthPreference('gemini', 'cli_proxy');
      if (payload.pa.a === 'sub' && !existingPrefs.anthropic) useAIStore.getState().setMobileAuthPreference('anthropic', 'cli_proxy');
      if (payload.pa.o === 'sub' && !existingPrefs.openai) useAIStore.getState().setMobileAuthPreference('openai', 'cli_proxy');
    }

    setIsConnecting(true);

    const isTemp = isTempScan || payload.connection_type === 'temp';

    if (isTemp) {
      // Temp connections: hold payload in memory only via bridge module
      const tempPayload = { ...payload, connection_type: 'temp' as const };
      setTempPayload(tempPayload);
      router.replace('/(connect)/reconnecting');
      return;
    }

    // Keep the paired relay endpoint for cellular reconnection. Temporary
    // connections are handled above and are never persisted.
    const permanentPayload = { ...payload };
    if (!permanentPayload.connection_type) {
      permanentPayload.connection_type = 'permanent';
    }

    try {
      await savePairingToken(permanentPayload);
      await saveApiKeysFromPayload(payload);
    } catch {
      await clearPairingToken().catch(() => { });
      setScanError("保存配对凭据失败，请重试。");
      setIsConnecting(false);
      return;
    }

    router.replace('/(connect)/reconnecting');
  }

  function handleScanError(error: string) {
    setScanError(error);
    setTimeout(() => setScanError(''), 3000);
  }

  async function handleManualConnect() {
    const trimmedToken = manualToken.trim();
    const trimmedIp = hostIp.trim();
    const trimmedPort = port.trim();

    if (!trimmedToken || !trimmedIp || !trimmedPort) {
      setErrorMessage("请填写配对令牌、主机地址和端口。");
      return;
    }

    const portNum = parseInt(trimmedPort, 10);
    if (isNaN(portNum) || portNum < 1 || portNum > 65535) {
      setErrorMessage("端口必须是 1 到 65535 之间的数字。");
      return;
    }

    setIsConnecting(true);
    setErrorMessage('');

    // Build the same payload structure that a QR scan would produce
    const payload: PairingPayload = {
      token: trimmedToken,
      dtls_fingerprint: '',
      stun_config: DEFAULT_STUN_CONFIG,
      server_host: trimmedIp,
      server_port: portNum,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };

    const trimmedGemini = geminiKey.trim();
    const trimmedOpenai = openaiKey.trim();
    const trimmedAnthropic = anthropicKey.trim();
    const trimmedOpenrouter = openrouterKey.trim();
    if (trimmedGemini) payload.gemini_api_key = trimmedGemini;
    if (trimmedOpenai) payload.openai_api_key = trimmedOpenai;
    if (trimmedAnthropic) payload.anthropic_api_key = trimmedAnthropic;
    if (trimmedOpenrouter) payload.openrouter_api_key = trimmedOpenrouter;

    // Same flow as QR scan (skip key check - API keys are optional for manual entry)
    await handleScanSuccess(payload);
  }

  return (
    <ScreenContainer className="px-8">
      <Pressable accessibilityLabel="返回聊天" onPress={() => router.replace('/(session)')} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12, gap: 6 }}>
        <Ionicons name="chevron-back" size={20} color="#242427" /><Text style={{ color: '#74747C', fontSize: 14 }}>返回聊天</Text>
      </Pressable>
      <View className="flex-1 justify-center pt-6">
        {/* Header */}
        <View className="items-center mb-8">
          <ContopIcon size={56} color="#095BB9" />
          <Text className="text-lg text-slate-800 mt-3" style={{ fontFamily: 'IBMPlexSans_500Medium' }}>
            jerry助手
          </Text>
          {message ? (
            <View testID="info-message" className="mt-4 px-4 py-3 bg-space-blue/20 rounded-xl">
              <Text className="text-sm text-slate-600 text-center">{message}</Text>
            </View>
          ) : null}
        </View>

        {/* Error display */}
        {errorMessage ? (
          <View testID="error-message" className="mb-4 px-4 py-3 bg-red-900/60 rounded-xl">
            <Text className="text-sm text-center text-white">{errorMessage}</Text>
          </View>
        ) : null}

        {/* Chooser - context-dependent buttons */}
        {mode === 'chooser' && (
          <View testID="chooser-content" className="gap-4">
            {isReturningUser ? (
              <>
                <Pressable
                  testID="reconnect-button"
                  onPress={handleReconnect}
                  className="py-4 bg-space-blue rounded-xl items-center"
                >
                  <Text className="text-white text-base font-semibold">重新连接</Text>
                </Pressable>
                <Pressable
                  testID="refresh-pairing-button"
                  onPress={handleQRSelect}
                  className="py-4 bg-slate-100 rounded-xl items-center"
                  accessibilityLabel="重新扫码更新配置"
                  accessibilityHint="扫描本机的新二维码，更新模型密钥，不撤销现有配对"
                >
                  <Text className="text-slate-600 text-base font-semibold">重新扫码更新配置</Text>
                </Pressable>
                <Pressable
                  testID="temp-connect-button"
                  onPress={handleTempConnect}
                  className="py-4 bg-slate-100 rounded-xl items-center"
                >
                  <Text className="text-slate-600 text-base font-semibold">临时连接</Text>
                </Pressable>
                <Pressable
                  testID="forget-connection-button"
                  onPress={() => setShowForgetConfirm(true)}
                  className="py-3 items-center"
                >
                  <Text className="text-red-400 text-sm font-medium">忘记连接</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Pressable
                  testID="qr-select-button"
                  onPress={handleQRSelect}
                  className="py-4 bg-space-blue rounded-xl items-center"
                >
                  <Text className="text-white text-base font-semibold">连接</Text>
                </Pressable>
                <Pressable
                  testID="temp-connect-button"
                  onPress={handleTempConnect}
                  className="py-4 bg-slate-100 rounded-xl items-center"
                >
                  <Text className="text-slate-600 text-base font-semibold">临时连接</Text>
                </Pressable>
              </>
            )}
            <Pressable testID="code-select-button" accessibilityRole="button" onPress={() => {setMode('code'); setErrorMessage('');}} className="py-4 bg-space-blue rounded-xl items-center">
              <Text className="text-white text-base font-semibold">输入连接码</Text>
            </Pressable>
            <Pressable
              testID="manual-select-button"
              onPress={() => { setMode('manual'); setErrorMessage(''); }}
              className="py-3 items-center"
            >
              <Text className="text-slate-600 text-sm font-medium">手动输入</Text>
            </Pressable>
          </View>
        )}

        {/* QR Scanner view */}
        {mode === 'qr' && (
          <View testID="qr-content" className="flex-1">
            {cameraReady ? (
              <View className="flex-1 rounded-2xl overflow-hidden">
                <QRScanner
                  onScanSuccess={handleScanSuccess}
                  onScanError={handleScanError}
                />
                {scanError ? (
                  <View
                    testID="scan-error"
                    className="absolute bottom-4 left-4 right-4 bg-red-900/80 rounded-xl p-4"
                  >
                    <Text className="text-center text-white">{scanError}</Text>
                  </View>
                ) : null}
              </View>
            ) : (
              <View className="flex-1 items-center justify-center">
                <Text className="text-slate-600 text-center px-8">
                  正在验证身份…
                </Text>
              </View>
            )}
            <Pressable
              testID="back-button"
              onPress={handleBack}
              className="mt-4 py-3 items-center"
            >
              <Text className="text-slate-600 text-sm font-medium">返回</Text>
            </Pressable>
          </View>
        )}

        {mode === 'code' && <View>
          <Text className="text-slate-600 mb-4">输入电脑首页显示的 8 位连接码。无需 API Key，原配对不会被撤销。</Text>
          <TextInput testID="connection-code-input" accessibilityLabel="8 位连接码" value={connectionCode} onChangeText={value => setConnectionCode(value.replace(/[^0-9]/g, '').slice(0,8))} keyboardType="number-pad" maxLength={8} placeholder="8 位数字连接码" autoCorrect={false} style={{fontSize:28,letterSpacing:5,padding:18,borderWidth:1,borderColor:'#ddd',borderRadius:16,color:'#242427'}} />
          <Pressable testID="code-connect-button" accessibilityRole="button" disabled={isConnecting || connectionCode.length !== 8} onPress={async () => {
            setIsConnecting(true); setErrorMessage('');
            try { await handleScanSuccess(await redeemConnectionCode(connectionCode)); }
            catch (error) {setIsConnecting(false); setErrorMessage(error instanceof Error ? error.message : '连接失败，原配对未改动。');}
          }} className="py-4 bg-space-blue rounded-xl items-center mt-4"><Text className="text-white">{isConnecting ? '正在连接…' : '连接电脑'}</Text></Pressable>
          <Pressable onPress={handleBack} className="py-4 items-center"><Text>返回</Text></Pressable>
        </View>}

        {/* Manual Entry view */}
        {mode === 'manual' && (
          <View testID="manual-content">
            <View className="gap-4">
              <View>
                <Text className="text-sm text-slate-600 mb-2">配对令牌</Text>
                <TextInput
                  testID="token-input"
                  value={manualToken}
                  onChangeText={setManualToken}
                  placeholder="填写电脑配对页面中的令牌"
                  placeholderTextColor="#666"
                  autoCapitalize="none"
                  autoCorrect={false}
                  className="bg-slate-100 border border-slate-200 rounded-xl px-4 py-3 text-slate-800 text-sm"
                />
              </View>
              <View>
                <Text className="text-sm text-slate-600 mb-2">主机 IP 地址</Text>
                <TextInput
                  testID="host-ip-input"
                  value={hostIp}
                  onChangeText={setHostIp}
                  placeholder="192.168.1.100"
                  placeholderTextColor="#666"
                  keyboardType="decimal-pad"
                  autoCapitalize="none"
                  className="bg-slate-100 border border-slate-200 rounded-xl px-4 py-3 text-slate-800 text-sm"
                />
              </View>
              <View>
                <Text className="text-sm text-slate-600 mb-2">端口</Text>
                <TextInput
                  testID="port-input"
                  value={port}
                  onChangeText={setPort}
                  placeholder="8000"
                  placeholderTextColor="#666"
                  keyboardType="number-pad"
                  className="bg-slate-100 border border-slate-200 rounded-xl px-4 py-3 text-slate-800 text-sm"
                />
              </View>

              {/* API Keys - opens modal */}
              <Pressable
                testID="api-keys-toggle"
                onPress={() => setShowApiKeys(true)}
                className="flex-row items-center justify-between bg-slate-100 border border-slate-200 rounded-xl px-4 py-3"
              >
                <Text className="text-sm text-slate-600">
                  API 密钥 <Text className="text-gray-600">（选填）</Text>
                </Text>
                <Ionicons name="chevron-forward" size={16} color="#666" />
              </Pressable>

              {/* Connection help */}
              <View className="bg-slate-100 rounded-xl px-4 py-3">
                <Text className="text-xs text-slate-600 mb-1" style={{ fontFamily: 'IBMPlexSans_500Medium' }}>
                  连接方法
                </Text>
                <Text className="text-xs text-gray-500">
                  局域网：使用电脑的本地 IP（例如 192.168.x.x）{'\n'}
                  Tailscale：使用 Tailscale IP（100.x.x.x）{'\n'}
                  端口请填写电脑配对页面中显示的值。
                </Text>
              </View>
            </View>

            <Pressable
              testID="connect-button"
              onPress={handleManualConnect}
              disabled={isConnecting}
              className={`mt-8 py-4 rounded-xl items-center ${isConnecting ? 'bg-space-blue/50' : 'bg-space-blue'
                }`}
            >
              <Text className="text-white text-base font-semibold">
                {isConnecting ? "正在连接…" : "连接"}
              </Text>
            </Pressable>

            <Pressable
              testID="back-button"
              onPress={handleBack}
              className="mt-4 py-3 items-center"
            >
              <Text className="text-slate-600 text-sm font-medium">返回</Text>
            </Pressable>
          </View>
        )}

        {/* API Keys Modal */}
        <Modal
          visible={showApiKeys}
          transparent
          animationType="slide"
          statusBarTranslucent
          onRequestClose={() => setShowApiKeys(false)}
        >
          <View className="flex-1 justify-end bg-black/70">
            <View className="bg-white border-t border-slate-200 rounded-t-2xl px-6 pt-5 pb-10">
              <View className="flex-row items-center justify-between mb-5">
                <Text className="text-base text-slate-800" style={{ fontFamily: 'IBMPlexSans_500Medium' }}>
                  API 密钥
                </Text>
                <Pressable onPress={() => setShowApiKeys(false)} className="p-1">
                  <Ionicons name="close" size={20} color="#999" />
                </Pressable>
              </View>
              <View className="gap-4">
                <View>
                  <Text className="text-xs text-gray-500 mb-1">Gemini</Text>
                  <TextInput
                    testID="gemini-key-input"
                    value={geminiKey}
                    onChangeText={setGeminiKey}
                    placeholder="Gemini API 密钥"
                    placeholderTextColor="#555"
                    autoCapitalize="none"
                    secureTextEntry
                    className="bg-slate-100 border border-slate-200 rounded-lg px-3 py-2.5 text-slate-800 text-sm"
                  />
                </View>
                <View>
                  <Text className="text-xs text-gray-500 mb-1">OpenAI</Text>
                  <TextInput
                    testID="openai-key-input"
                    value={openaiKey}
                    onChangeText={setOpenaiKey}
                    placeholder="OpenAI API 密钥"
                    placeholderTextColor="#555"
                    autoCapitalize="none"
                    secureTextEntry
                    className="bg-slate-100 border border-slate-200 rounded-lg px-3 py-2.5 text-slate-800 text-sm"
                  />
                </View>
                <View>
                  <Text className="text-xs text-gray-500 mb-1">Anthropic</Text>
                  <TextInput
                    testID="anthropic-key-input"
                    value={anthropicKey}
                    onChangeText={setAnthropicKey}
                    placeholder="Anthropic API 密钥"
                    placeholderTextColor="#555"
                    autoCapitalize="none"
                    secureTextEntry
                    className="bg-slate-100 border border-slate-200 rounded-lg px-3 py-2.5 text-slate-800 text-sm"
                  />
                </View>
                <View>
                  <Text className="text-xs text-gray-500 mb-1">OpenRouter</Text>
                  <TextInput
                    testID="openrouter-key-input"
                    value={openrouterKey}
                    onChangeText={setOpenrouterKey}
                    placeholder="OpenRouter API 密钥"
                    placeholderTextColor="#555"
                    autoCapitalize="none"
                    secureTextEntry
                    className="bg-slate-100 border border-slate-200 rounded-lg px-3 py-2.5 text-slate-800 text-sm"
                  />
                </View>
              </View>
              <Pressable
                onPress={() => setShowApiKeys(false)}
                className="mt-6 py-3 bg-space-blue rounded-xl items-center"
              >
                <Text className="text-white text-sm font-semibold">完成</Text>
              </Pressable>
            </View>
          </View>
        </Modal>
      </View>
      {/* Forget Connection Confirmation Modal */}
      <Modal
        visible={showForgetConfirm}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => { if (!isForgetting) setShowForgetConfirm(false); }}
      >
        <View
          className="flex-1 items-center justify-center bg-black/70"
          accessibilityLiveRegion="assertive"
        >
          <View className="bg-white border border-red-500/30 rounded-2xl mx-8 p-6 items-center w-full max-w-sm gap-3">
            <View className="w-12 h-12 rounded-full bg-red-500/10 items-center justify-center mb-1">
              <Ionicons name="trash-outline" size={24} color="#EF4444" />
            </View>
            <Text
              className="text-lg font-bold text-slate-800 text-center"
              style={{ fontFamily: 'IBMPlexSans_700Bold' }}
            >
              忘记连接？
            </Text>
            <Text className="text-sm text-slate-600 text-center">
              这会清除已保存的配对凭据，之后需要重新扫描二维码。
            </Text>
            <View className="flex-row gap-3 w-full mt-2">
              <Pressable
                testID="forget-cancel-button"
                onPress={() => setShowForgetConfirm(false)}
                disabled={isForgetting}
                className="flex-1 py-3 bg-slate-100 rounded-xl items-center"
                accessibilityRole="button"
                accessibilityLabel="取消忘记连接"
              >
                <Text className="text-slate-600 text-sm font-medium">取消</Text>
              </Pressable>
              <Pressable
                testID="forget-confirm-button"
                onPress={() => { void handleForgetConfirm(); }}
                disabled={isForgetting}
                className={`flex-1 py-3 rounded-xl items-center bg-red-500${isForgetting ? ' opacity-50' : ''}`}
                accessibilityRole="button"
                accessibilityLabel="确认忘记连接"
              >
                <Text className="text-white text-sm font-semibold">
                  {isForgetting ? 'Forgetting\u2026' : "忘记连接"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </ScreenContainer>
  );
}
