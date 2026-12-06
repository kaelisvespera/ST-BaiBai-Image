import { unzipSync, zipSync } from 'fflate';

export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
export const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
export const MAX_ARTISTS = 2048;
export const PREVIEW_FILE = /^previews\/\d+\.(?:png|jpe?g|webp|gif|avif)$/i;

type Files = Record<string, Uint8Array>;
export type ZipJob = { action: 'build'; files: Files } | { action: 'read'; bytes: Uint8Array };
export type ZipReply = { result: Uint8Array | Files } | { error: string };

export function readArchive(bytes: Uint8Array): Files {
  if (bytes.length < 22) throw new Error('无法解压备份包，请选择有效的 .zip 文件');
  if (bytes.length > MAX_BACKUP_BYTES) throw new Error('备份包超过 64 MiB，请拆分后再导入');
  let count = 0;
  let total = 0;
  const names = new Set<string>();
  return unzipSync(bytes, {
    filter(file) {
      if (++count > MAX_ARTISTS + 16) throw new Error('备份包文件数量过多');
      const manifest = file.name === 'manifest.json';
      if (!manifest && !PREVIEW_FILE.test(file.name)) return false;
      if (names.has(file.name)) throw new Error('备份包包含重名文件');
      names.add(file.name);
      if (file.compression === 0 && file.size !== file.originalSize) throw new Error('备份包文件长度无效');
      total += file.originalSize;
      if (file.originalSize > (manifest ? MAX_MANIFEST_BYTES : MAX_PREVIEW_BYTES) || total > MAX_BACKUP_BYTES) {
        throw new Error('备份包解压后超过限制，请拆分备份或缩小预览图');
      }
      return true;
    },
  });
}

export function writeArchive(files: Files): Uint8Array {
  // JPEG、PNG 等预览图已经压缩；直接存储可减少二次压缩的 CPU 与内存开销。
  const zip = zipSync(files, { level: 0 });
  if (zip.length > MAX_BACKUP_BYTES) throw new Error('备份包超过 64 MiB，请减少本次选择的画师串');
  return zip;
}

if (typeof document === 'undefined' && typeof self !== 'undefined' && 'postMessage' in self) {
  const worker = self as unknown as {
    onmessage: ((event: MessageEvent<ZipJob>) => void) | null;
    postMessage: (reply: ZipReply, transfer?: Transferable[]) => void;
  };
  worker.onmessage = ({ data }) => {
    try {
      const result = data.action === 'read' ? readArchive(data.bytes) : writeArchive(data.files);
      const arrays = result instanceof Uint8Array ? [result] : Object.values(result);
      worker.postMessage({ result }, arrays.map(bytes => bytes.buffer as ArrayBuffer));
    } catch (error) {
      worker.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
  };
}
