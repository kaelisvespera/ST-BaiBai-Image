import { isImageMissing } from '@/floor/missingImages';
import type { STContext } from '@/st/context';

type VerifyContext = Pick<STContext, 'getRequestHeaders'>;

export async function verifyLegacyFileBatch(
  ctx: VerifyContext, urls: string[], signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 8000);
  try {
    const response = await fetch('/api/files/verify', {
      method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ urls }), signal: controller.signal,
    });
    if (!response.ok) throw new Error('文件核验失败');
    const verified: unknown = await response.json();
    if (!verified || typeof verified !== 'object' || Array.isArray(verified)) throw new Error('文件核验结果无效');
    return verified as Record<string, unknown>;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function findMissingLegacyFiles(ctx: VerifyContext, keys: string[]): Promise<Set<string>> {
  const missing = new Set(keys.filter(isImageMissing));
  for (let offset = 0; offset < keys.length; offset += 100) {
    const urls = keys.slice(offset, offset + 100);
    try {
      const verified = await verifyLegacyFileBatch(ctx, urls);
      for (const key of urls) {
        if (verified[key] === false) missing.add(key);
        if (verified[key] === true) missing.delete(key);
      }
    } catch {
      // 无法核验时保留未知路径，仅沿用本次会话已确认的删除。
      break;
    }
  }
  return missing;
}
