import { bytesToBase64 } from '@/base64';
import { promptHash } from '@/floor/storage';
import { uploadBase64File } from '@/floor/upload';
import type { STContext } from '@/st/context';
import { verifyLegacyFileBatch } from './legacyFiles';
import { isLegacyImagePath, type LegacyImage } from './legacyImages';

export interface LegacyFileImportResult {
  rows: LegacyImage[];
  restored: number;
  unverified: number;
  ignored: number;
  failed: number;
}

export async function importLegacyFiles(
  ctx: STContext, files: Iterable<File>, known: LegacyImage[], signal: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<LegacyFileImportResult> {
  const result: LegacyFileImportResult = { rows: [], restored: 0, unverified: 0, ignored: 0, failed: 0 };
  const selected = new Map<string, File>();
  for (const file of files) {
    const key = 'user/files/' + file.name;
    if (!isLegacyImagePath(key) || selected.has(key)) result.ignored++;
    else selected.set(key, file);
  }

  const previous = new Map(known.map(row => [row.key, row]));
  const names = new Map<string, string>();
  for (const character of ctx.characters ?? []) {
    const name = character?.name?.trim();
    if (name) names.set(promptHash(name), name);
  }

  const keys = [...selected.keys()];
  let done = 0;
  onProgress?.(done, keys.length);
  for (let offset = 0; offset < keys.length && !signal.aborted; offset += 100) {
    const batch = keys.slice(offset, offset + 100);
    let verified: Record<string, unknown>;
    try {
      verified = await verifyLegacyFileBatch(ctx, batch, signal);
    } catch {
      if (signal.aborted) break;
      result.unverified += batch.length;
      done += batch.length;
      onProgress?.(done, keys.length);
      continue;
    }
    for (const key of batch) {
      if (signal.aborted) break;
      const file = selected.get(key)!;
      const exists = verified[key];
      if (exists !== true && exists !== false) {
        result.unverified++;
      } else {
        try {
          if (!exists) {
            const data = new Uint8Array(await file.arrayBuffer());
            if (signal.aborted) break;
            if (!data.length) throw new Error('所选文件为空');
            const uploaded = await uploadBase64File(file.name, bytesToBase64(data));
            if (uploaded !== key && uploaded !== '/' + key) throw new Error('服务端返回的文件名与原件不符');
            result.restored++;
          }
          const hash = /^bbi_([a-f\d]{14})_/.exec(file.name)?.[1];
          result.rows.push(previous.get(key) ?? {
            key, name: (hash && names.get(hash)) || '未归类旧图',
            prompt: '', seed: null, createdAt: file.lastModified,
          });
        } catch {
          result.failed++;
        }
      }
      onProgress?.(++done, keys.length);
    }
  }
  return result;
}
