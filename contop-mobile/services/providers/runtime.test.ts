import * as FileSystem from 'expo-file-system/legacy';
import OpenAI from 'openai-react-native';
import Anthropic from 'anthropic-react-native';
import { OpenAISTT, createSTTProvider } from './sttProvider';
import { OpenAIProvider } from './openaiProvider';
import { AnthropicProvider } from './anthropicProvider';

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64' },
  FileSystemUploadType: { MULTIPART: 1 },
  FileSystemSessionType: { FOREGROUND: 0 },
  writeAsStringAsync: jest.fn(),
  uploadAsync: jest.fn(),
  deleteAsync: jest.fn(),
}));
jest.mock('openai-react-native', () => jest.fn().mockImplementation(() => ({})));
jest.mock('anthropic-react-native', () => jest.fn().mockImplementation(() => ({})));

describe('native provider runtime contracts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(FileSystem.writeAsStringAsync).mockResolvedValue(undefined);
    jest.mocked(FileSystem.deleteAsync).mockResolvedValue(undefined);
    jest.mocked(FileSystem.uploadAsync).mockResolvedValue({ status: 200, body: '{"text":" 你好 "}', headers: {}, mimeType: 'application/json' });
  });

  it('uploads WAV as native multipart to the documented endpoint, then clears only its recording', async () => {
    await expect(new OpenAISTT('test-only-key').transcribe('AAAA')).resolves.toBe('你好');
    const uri = jest.mocked(FileSystem.writeAsStringAsync).mock.calls[0][0];
    expect(uri).toMatch(/^file:\/\/\/cache\/jerry-stt-[\w-]+\.wav$/);
    expect(FileSystem.writeAsStringAsync).toHaveBeenCalledWith(uri, 'AAAA', { encoding: 'base64' });
    expect(FileSystem.uploadAsync).toHaveBeenCalledWith('https://api.openai.com/v1/audio/transcriptions', uri, {
      httpMethod: 'POST', uploadType: 1, fieldName: 'file', mimeType: 'audio/wav',
      parameters: { model: 'whisper-1' }, headers: { Authorization: 'Bearer test-only-key' }, sessionType: 0,
    });
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(uri, { idempotent: true });
  });

  it('does not upload empty audio', async () => {
    await expect(new OpenAISTT('test-only-key').transcribe('')).resolves.toBe('');
    expect(FileSystem.writeAsStringAsync).not.toHaveBeenCalled();
    expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
  });

  it('cleans recordings and fails closed on HTTP error, without echoing server body', async () => {
    jest.mocked(FileSystem.uploadAsync).mockResolvedValue({ status: 401, body: 'private upstream error', headers: {}, mimeType: 'text/plain' });
    await expect(new OpenAISTT('test-only-key').transcribe('AAAA')).rejects.toThrow('HTTP 401');
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(1);
  });

  it.each(['{}', '{"text":42}', 'not-json'])('cleans recording on invalid response %s', async (body) => {
    jest.mocked(FileSystem.uploadAsync).mockResolvedValue({ status: 200, body, headers: {}, mimeType: 'application/json' });
    await expect(new OpenAISTT('test-only-key').transcribe('AAAA')).rejects.toThrow();
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(1);
  });

  it('cleans a partial cache write if writing fails', async () => {
    jest.mocked(FileSystem.writeAsStringAsync).mockRejectedValue(new Error('disk full'));
    await expect(new OpenAISTT('test-only-key').transcribe('AAAA')).rejects.toThrow('disk full');
    expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(1);
  });

  it('keeps unsupported legacy OpenRouter speech explicit without sending audio', async () => {
    await expect(createSTTProvider('openrouter', 'test-only-key')?.transcribe('AAAA')).rejects.toThrow('此版本不支持');
    expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
    expect(createSTTProvider('disabled', '')).toBeNull();
  });

  it('provides required base URLs and preserves gateway on reinitialize', () => {
    new OpenAIProvider('test-only-key');
    expect(OpenAI).toHaveBeenLastCalledWith({ apiKey: 'test-only-key', baseURL: 'https://api.openai.com/v1' });
    const gateway = new OpenAIProvider('test-only-key', 'https://openrouter.ai/api/v1');
    gateway.initialize('rotated-test-key');
    expect(OpenAI).toHaveBeenLastCalledWith({ apiKey: 'rotated-test-key', baseURL: 'https://openrouter.ai/api/v1' });
    const anthropic = new AnthropicProvider('test-only-key');
    anthropic.initialize('rotated-test-key');
    expect(Anthropic).toHaveBeenLastCalledWith({ apiKey: 'rotated-test-key', baseURL: 'https://api.anthropic.com' });
  });
});
