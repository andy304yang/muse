import { GoogleGenAI } from '@google/genai';
import * as FileSystem from 'expo-file-system/legacy';
import { GEMINI_TEXT_MODEL } from '../../constants/providerConfig';
import type { STTProvider as STTProviderType } from '../../types';

export interface STTProvider {
  transcribe(wavBase64: string): Promise<string>;
}

/** Gemini STT - sends audio to generateContent with a transcription prompt */
export class GeminiSTT implements STTProvider {
  private ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async transcribe(wavBase64: string): Promise<string> {
    const response = await this.ai.models.generateContent({
      model: GEMINI_TEXT_MODEL,
      contents: [{
        role: 'user',
        parts: [
          { inlineData: { data: wavBase64, mimeType: 'audio/wav' } },
          { text: 'Transcribe the audio exactly. Output only the transcription text, nothing else.' },
        ],
      }],
    });
    return response.text?.trim() ?? '';
  }
}

/** OpenAI Whisper - dedicated STT endpoint */
export class OpenAISTT implements STTProvider {
  constructor(private readonly apiKey: string) {}

  async transcribe(wavBase64: string): Promise<string> {
    if (!wavBase64) return '';
    if (!FileSystem.cacheDirectory) throw new Error('语音缓存不可用，请使用文字输入。');
    // RN does not support Blob(ArrayBuffer); upload a scoped native cache file.
    const uri = `${FileSystem.cacheDirectory}jerry-stt-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`;
    try {
      await FileSystem.writeAsStringAsync(uri, wavBase64, { encoding: FileSystem.EncodingType.Base64 });
      const response = await FileSystem.uploadAsync('https://api.openai.com/v1/audio/transcriptions', uri, {
        httpMethod: 'POST',
        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
        fieldName: 'file',
        mimeType: 'audio/wav',
        parameters: { model: 'whisper-1' },
        headers: { Authorization: `Bearer ${this.apiKey}` },
        sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
      });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`语音转写失败（HTTP ${response.status}），请检查语音服务设置。`);
      }
      const body: unknown = JSON.parse(response.body);
      if (!body || typeof body !== 'object' || !('text' in body) || typeof body.text !== 'string') {
        throw new Error('语音服务返回了无效结果，请重试或使用文字输入。');
      }
      return body.text.trim();
    } finally {
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {
        console.warn('[STT] Could not clear temporary recording cache');
      });
    }
  }
}

/** Preserve old saved selections without pretending this client supports them. */
export class OpenRouterSTT implements STTProvider {
  async transcribe(): Promise<string> {
    throw new Error('此版本不支持 OpenRouter 语音转写，请在设置中选择 Gemini 或 OpenAI，或使用文字输入。');
  }
}

export function createSTTProvider(provider: STTProviderType, apiKey: string): STTProvider | null {
  switch (provider) {
    case 'openai': return new OpenAISTT(apiKey);
    case 'gemini': return new GeminiSTT(apiKey);
    case 'openrouter': return new OpenRouterSTT();
    case 'disabled': return null;
    default: return null;
  }
}
