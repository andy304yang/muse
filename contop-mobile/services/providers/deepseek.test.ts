import OpenAI from 'openai-react-native';
import * as SecureStore from 'expo-secure-store';
import { createProvider } from './index';
import { getProviderForModel, findModel } from '../../constants/modelRegistry';
import { expandPayload } from '../pairingPayload';
import { saveApiKeysFromPayload, getDeepSeekApiKey, clearAllApiKeys, getApiKeyAvailability } from '../secureStorage';

jest.mock('openai-react-native', () => jest.fn());
jest.mock('expo-secure-store');
jest.mock('./geminiProvider', () => ({ GeminiProvider: jest.fn() }));
jest.mock('./anthropicProvider', () => ({ AnthropicProvider: jest.fn() }));

describe('DeepSeek direct provider', () => {
  beforeEach(() => jest.clearAllMocks());

  it('pins credentials to DeepSeek, strips only the provider prefix and disables thinking', async () => {
    const create = jest.fn().mockResolvedValue({ choices: [{ message: { content: "确定" } }] });
    jest.mocked(OpenAI).mockImplementation(() => ({ chat: { completions: { create } } }) as any);
    const provider = createProvider('deepseek', 'test-only-deepseek-key');
    await expect(provider.generateContent({ model: 'deepseek/deepseek-flash', messages: [{ role: 'user', content: "测试" }], systemPrompt: "测试", tools: true })).resolves.toEqual({ text: "确定", toolCalls: null });
    expect(OpenAI).toHaveBeenCalledWith({ apiKey: 'test-only-deepseek-key', baseURL: 'https://api.deepseek.com' });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ model: 'deepseek-flash', thinking: { type: 'disabled' }, tools: expect.any(Array) }));
    provider.initialize('rotated-test-key');
    expect(OpenAI).toHaveBeenLastCalledWith({ apiKey: 'rotated-test-key', baseURL: 'https://api.deepseek.com' });
    expect(getProviderForModel('deepseek/deepseek-flash')).toBe('deepseek');
    expect(findModel('deepseek/deepseek-flash')?.thinking).toBe('none');
  });

  it('expands pairing credentials into isolated secure storage and clears them on forget', async () => {
    const payload = expandPayload({ ds: 'test-only-deepseek-key' });
    await saveApiKeysFromPayload(payload);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('DEEPSEEK_API_KEY', 'test-only-deepseek-key');
    await getDeepSeekApiKey();
    expect(SecureStore.getItemAsync).toHaveBeenLastCalledWith('DEEPSEEK_API_KEY');
    await clearAllApiKeys();
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('DEEPSEEK_API_KEY');
  });

  it('counts a DeepSeek-only key for model badges and the keyless banner', async () => {
    jest.mocked(SecureStore.getItemAsync).mockImplementation(async (name) =>
      name === 'DEEPSEEK_API_KEY' ? 'test-only-deepseek-key' : null);
    const availability = await getApiKeyAvailability();
    expect(availability).toEqual({ gemini: false, openai: false, anthropic: false, openrouter: false, deepseek: true });
    expect(Object.values(availability).some(Boolean)).toBe(true);
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
    expect(Object.values(await getApiKeyAvailability()).some(Boolean)).toBe(false);
  });
});
