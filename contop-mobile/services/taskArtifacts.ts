/** Bounded, ordered-independent assembly; duplicate chunks are harmless. */
export type ReceivedArtifact = { id: string; name: string; size: number; base64: string; taskId: string };
type Transfer = { name: string; size: number; total: number; taskId: string; chunks: Map<number, string> };
const pending = new Map<string, Transfer>();
export function receiveArtifact(p: Record<string, unknown>): ReceivedArtifact | null {
  const { artifact_id: id, name, size, total, index, data, task_id: taskId } = p;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(id) || typeof taskId !== 'string'
    || typeof name !== 'string' || name.length > 255 || /[/\\\x00-\x1f]/.test(name)
    || typeof size !== 'number' || !Number.isInteger(size) || size < 0 || size > 1048576
    || typeof total !== 'number' || !Number.isInteger(total) || total < 1 || total > 86
    || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= total
    || typeof data !== 'string' || data.length > 16384 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
  let transfer = pending.get(id);
  if (!transfer) {
    if (pending.size >= 4) pending.delete(pending.keys().next().value!);
    transfer = { name, size, total, taskId, chunks: new Map() }; pending.set(id, transfer);
  }
  if (transfer.taskId !== taskId || transfer.size !== size || transfer.total !== total || transfer.name !== name) return null;
  transfer.chunks.set(index, data);
  if (transfer.chunks.size !== total) return null;
  const base64 = Array.from({ length: total }, (_, i) => transfer!.chunks.get(i)).join('');
  pending.delete(id);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  if (base64.length % 4 || base64.length / 4 * 3 - padding !== size) return null;
  return { id, name, size, base64, taskId };
}

export async function saveArtifact(artifact: ReceivedArtifact): Promise<string> {
  const fs = await import('expo-file-system/legacy');
  if (!fs.documentDirectory) throw new Error('File storage unavailable');
  const dir = fs.documentDirectory + 'task-files/';
  await fs.makeDirectoryAsync(dir, { intermediates: true });
  const uri = dir + artifact.id + '-' + artifact.name.replace(/[^a-zA-Z0-9\u4e00-\u9fff._-]/g, '_');
  await fs.writeAsStringAsync(uri, artifact.base64, { encoding: fs.EncodingType.Base64 });
  const info = await fs.getInfoAsync(uri);
  if (!info.exists || info.size !== artifact.size) throw new Error('File size mismatch');
  return uri;
}
