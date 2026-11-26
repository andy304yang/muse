import type { OpenAIMessage } from './types.js';

/** Only inline, bounded PNG/JPEG; never fetch arbitrary URLs or local paths. */
export function prepareImageInput(messages: OpenAIMessage[], provider: string): { messages: OpenAIMessage[]; images: Buffer[] } {
  const images: Buffer[] = [];
  const cleaned = messages.map(message => {
    if (!Array.isArray(message.content)) return message;
    const parts = message.content as {type: string; text?: string; image_url?: {url?: string}}[];
    const text = parts.map(part => {
      if (part.type === 'text') return part.text || '';
      if (part.type !== 'image_url' || provider !== 'codex') throw new Error('This subscription provider does not support image input.');
      const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(part.image_url?.url || '');
      if (!match || match[2].length > 2_800_000) throw new Error('Invalid or oversized inline image.');
      const bytes = Buffer.from(match[2], 'base64');
      if (!(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || bytes.subarray(0,3).equals(Buffer.from([255,216,255])))) throw new Error('Invalid image signature.');
      images.push(bytes);
      if (images.length > 2) throw new Error('At most two screenshots per request.');
      return `[Attached screenshot ${images.length}; use only visible evidence.]`;
    }).join('\n');
    return {...message, content:text};
  });
  return {messages:cleaned, images};
}
