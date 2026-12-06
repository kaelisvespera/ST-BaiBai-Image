import { strFromU8, strToU8 } from 'fflate';
import { bytesToBase64 } from '@/base64';
import {
  MAX_ARTISTS, MAX_BACKUP_BYTES, MAX_MANIFEST_BYTES, MAX_PREVIEW_BYTES, PREVIEW_FILE,
  readArchive, writeArchive, type ZipJob, type ZipReply,
} from './artistBackup.worker';
import {
  clampVibeStrength,
} from '@/backends/vibeStore';
import { bumpArtistPreview } from '@/pages/backend/panels/artistPreview';
import { ARTIST_PREVIEW_FOLDER, uploadUserImage } from '@/st/images';
import {
  captureNaiParams,
  MAX_ARTIST_TAGS,
  newNaiArtist,
  newNaiQuickVibeGroup,
  normalizeArtistTags,
  type NaiArtistPreset,
  type NaiBoundParams,
  type NaiQuickVibeGroup,
  type NaiQuickVibeItem,
  type NaiVibe,
} from '@/state/settings';
import { PLUGIN_VERSION } from '@/version';

export { MAX_BACKUP_BYTES };

const yieldToPage = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function processZip(job: Extract<ZipJob, { action: 'read' }>, size: number): Promise<Record<string, Uint8Array>>;
function processZip(job: Extract<ZipJob, { action: 'build' }>, size: number): Promise<Uint8Array>;
async function processZip(job: ZipJob, size: number): Promise<Uint8Array | Record<string, Uint8Array>> {
  await yieldToPage();
  const local = () => job.action === 'read' ? readArchive(job.bytes) : writeArchive(job.files);
  if ((job.action === 'build' && size < 512 * 1024) || typeof Worker === 'undefined') return local();
  let worker: Worker;
  try {
    worker = new Worker(new URL('./artistBackup.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return local();
  }
  try {
    return await new Promise<Uint8Array | Record<string, Uint8Array>>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<ZipReply>) => {
        if ('error' in data) reject(new Error(data.error));
        else resolve(data.result);
      };
      worker.onerror = event => {
        event.preventDefault();
        // 部分 WebView 提供 Worker 构造器，但会阻止加载扩展脚本。
        try { resolve(local()); } catch (error) { reject(error); }
      };
      worker.postMessage(job);
    });
  } finally {
    worker.terminate();
  }
}

/**
 * 画师串备份包（.zip）导入与导出。
 *
 * 包结构：
 * - manifest.json：备份版本、导出时间、画师串列表（含标签、绑定采样参数、绑定导演模式、绑定快捷 Vibe 组引用）
 * - previews/<index>.<ext>：对应的预览图二进制文件
 */

export interface BackupQuickVibeRefItem {
  vibeId: string;
  vibeFingerprint: string;
  vibeName: string;
  strength?: number;
}

export interface BackupQuickVibeGroup {
  id: string;
  name: string;
  items: BackupQuickVibeRefItem[];
}

export interface ArtistBackupEntry {
  name: string;
  prompt: string;
  quality: string;
  negative: string;
  tags?: string[];
  boundParams?: NaiBoundParams;
  boundDirectorMode?: string;
  boundQuickVibeGroup?: BackupQuickVibeGroup;
  sourceSeed?: string;
  /** ZIP 包内的相对路径，如 previews/0.jpg */
  previewFile?: string;
}

export interface ArtistBackupManifest {
  format: 'bbi-artist-backup';
  version: 1;
  pluginVersion: string;
  exportedAt: string;
  artists: ArtistBackupEntry[];
}

export interface ParsedArtistBackup {
  manifest: ArtistBackupManifest;
  /** 上传到本地图库时才逐张转换为 base64。 */
  previews: Map<string, { bytes: Uint8Array; ext: string }>;
  /** 存在同名冲突的条目数量（与当前自建库按 trim 后名字大小写精确匹配） */
  duplicateNames: string[];
}

export type ArtistDuplicateStrategy = 'skip' | 'overwrite' | 'copy';

function guessExtFromPath(path: string): string {
  const m = path.split('?')[0].match(/\.([a-z0-9]+)$/i);
  const ext = m?.[1]?.toLowerCase() ?? 'jpg';
  return ext === 'jpeg' ? 'jpg' : ext;
}

async function fetchPreviewBytes(previewPath: string): Promise<{ bytes: Uint8Array; ext: string } | null> {
  try {
    const parts = previewPath.replace(/^\//, '').split('/').map(decodeURIComponent);
    if (parts.length !== 4 || parts[0] !== 'user' || parts[1] !== 'images' || parts[2] !== ARTIST_PREVIEW_FOLDER ||
      /[\\/%?#\u0000-\u001f]/u.test(parts[3]) || !/\.(png|jpe?g|webp|gif|avif)$/i.test(parts[3])) return null;
    const resp = await fetch('/' + parts.map(encodeURIComponent).join('/'), { cache: 'no-store', redirect: 'error' });
    if (!resp.ok) return null;
    const assertSize = (n: number) => {
      if (n > MAX_PREVIEW_BYTES) throw new RangeError('单张预览图超过 8 MiB，请缩小后重试');
    };
    assertSize(Number(resp.headers?.get('content-length') ?? 0));
    let bytes: Uint8Array;
    if (resp.body) {
      const reader = resp.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          assertSize(size);
          chunks.push(value);
        }
      } finally {
        if (size > MAX_PREVIEW_BYTES) await reader.cancel();
        reader.releaseLock();
      }
      bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
    } else {
      bytes = new Uint8Array(await resp.arrayBuffer());
      assertSize(bytes.length);
    }
    return bytes.length ? { bytes, ext: guessExtFromPath(parts[3]) } : null;
  } catch (error) {
    if (error instanceof RangeError) throw error;
    return null;
  }
}

/**
 * 构建选定画师串的备份 ZIP 二进制（Uint8Array）。
 */
export async function buildArtistBackupZip(
  presets: readonly NaiArtistPreset[],
  quickVibeGroups: readonly NaiQuickVibeGroup[],
  vibes: readonly NaiVibe[],
): Promise<Uint8Array> {
  if (presets.length > MAX_ARTISTS) throw new Error('每个备份包最多包含 2048 条画师串');
  const files: Record<string, Uint8Array> = {};
  let totalBytes = 0;
  const vibeById = new Map(vibes.map(v => [v.id, v]));
  const groupById = new Map(quickVibeGroups.map(g => [g.id, g]));

  const entries: ArtistBackupEntry[] = [];
  for (let i = 0; i < presets.length; i++) {
    if (i && i % 32 === 0) await yieldToPage();
    const p = presets[i];
    let previewFile: string | undefined;
    if (p.previewPath) {
      const fetched = await fetchPreviewBytes(p.previewPath);
      if (fetched) {
        totalBytes += fetched.bytes.length;
        if (totalBytes > MAX_BACKUP_BYTES) throw new Error('预览图合计超过 64 MiB，请减少本次选择的画师串');
        previewFile = `previews/${i}.${fetched.ext}`;
        files[previewFile] = fetched.bytes;
      }
    }

    let boundQuickVibeGroup: BackupQuickVibeGroup | undefined;
    if (p.boundQuickVibeGroupId) {
      const qg = groupById.get(p.boundQuickVibeGroupId);
      if (qg) {
        boundQuickVibeGroup = {
          id: qg.id,
          name: qg.name,
          items: qg.items.map(it => {
            const v = vibeById.get(it.vibeId);
            return {
              vibeId: it.vibeId,
              vibeFingerprint: v?.fingerprint ?? '',
              vibeName: v?.name ?? '',
              ...(typeof it.strength === 'number' ? { strength: it.strength } : {}),
            };
          }),
        };
      }
    }

    entries.push({
      name: p.name,
      prompt: p.prompt,
      quality: p.quality,
      negative: p.negative,
      ...(p.tags?.length ? { tags: [...p.tags].slice(0, MAX_ARTIST_TAGS) } : {}),
      ...(p.boundParams ? { boundParams: { ...p.boundParams } } : {}),
      ...(p.boundDirectorMode ? { boundDirectorMode: p.boundDirectorMode } : {}),
      ...(boundQuickVibeGroup ? { boundQuickVibeGroup } : {}),
      ...(p.sourceSeed?.trim() ? { sourceSeed: p.sourceSeed.trim() } : {}),
      ...(previewFile ? { previewFile } : {}),
    });
  }

  const manifest: ArtistBackupManifest = {
    format: 'bbi-artist-backup',
    version: 1,
    pluginVersion: PLUGIN_VERSION,
    exportedAt: new Date().toISOString(),
    artists: entries,
  };
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  const manifestSize = files['manifest.json'].length;
  if (manifestSize > MAX_MANIFEST_BYTES) throw new Error('画师串配置超过 2 MiB，请拆分备份');
  return processZip({ action: 'build', files }, totalBytes + manifestSize);
}

/**
 * 解析画师串备份 ZIP 文件并检测与现有库的同名情况。
 */
export async function parseArtistBackupZip(
  zipBytes: Uint8Array,
  existingPresets: readonly Pick<NaiArtistPreset, 'name'>[],
): Promise<ParsedArtistBackup> {
  if (zipBytes.length > MAX_BACKUP_BYTES) throw new Error('备份包超过 64 MiB，请拆分后再导入');
  const archive = await processZip({ action: 'read', bytes: zipBytes }, zipBytes.length);

  const manifestBytes = archive['manifest.json'];
  if (!manifestBytes) {
    throw new Error('备份包内缺少 manifest.json');
  }

  let parsed: Partial<ArtistBackupManifest>;
  try {
    parsed = JSON.parse(strFromU8(manifestBytes)) as Partial<ArtistBackupManifest>;
  } catch {
    throw new Error('manifest.json 格式损坏');
  }

  if (!parsed || parsed.format !== 'bbi-artist-backup' || parsed.version !== 1 || !Array.isArray(parsed.artists)) {
    throw new Error('不是柏宝绘画师串备份包');
  }
  if (parsed.artists.length > MAX_ARTISTS) throw new Error('每个备份包最多包含 2048 条画师串');

  const previews = new Map<string, { bytes: Uint8Array; ext: string }>();
  for (const entry of parsed.artists) {
    if (!entry || typeof entry !== 'object' || typeof entry.previewFile !== 'string') continue;
    const f = entry.previewFile;
    const raw = PREVIEW_FILE.test(f) ? archive[f] : undefined;
    if (raw && raw.byteLength > 0 && !previews.has(f)) {
      previews.set(f, { bytes: raw, ext: guessExtFromPath(f) });
    }
  }

  const existingNames = new Set(existingPresets.map(p => p.name.trim()).filter(Boolean));
  const dupSet = new Set<string>();
  for (const entry of parsed.artists) {
    const n = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (n && existingNames.has(n)) dupSet.add(n);
  }

  return {
    manifest: parsed as ArtistBackupManifest,
    previews,
    duplicateNames: [...dupSet],
  };
}

/** 在本地 Vibe 库中还原快捷 Vibe 组引用（优先匹配 ID，其次匹配指纹，找不到自动跳过不报错）。 */
function restoreQuickVibeGroup(
  refGroup: BackupQuickVibeGroup,
  quickVibeGroups: NaiQuickVibeGroup[],
  vibes: readonly NaiVibe[],
): string | undefined {
  if (!Array.isArray(refGroup.items)) return undefined;
  const name = typeof refGroup.name === 'string' ? refGroup.name.trim() : '';
  const vibeById = new Map(vibes.map(v => [v.id, v]));
  const vibeByFp = new Map<string, NaiVibe>();
  for (const v of vibes) {
    if (v.fingerprint && !vibeByFp.has(v.fingerprint)) vibeByFp.set(v.fingerprint, v);
  }

  const resolvedItems: NaiQuickVibeItem[] = [];
  const seen = new Set<string>();
  for (const item of refGroup.items) {
    if (!item || typeof item !== 'object') continue;
    const hit =
      vibeById.get(item.vibeId) ??
      (item.vibeFingerprint ? vibeByFp.get(item.vibeFingerprint) : undefined);
    if (!hit || seen.has(hit.id)) continue;
    seen.add(hit.id);
    resolvedItems.push({
      vibeId: hit.id,
      ...(typeof item.strength === 'number' && Number.isFinite(item.strength)
        ? { strength: clampVibeStrength(item.strength) }
        : {}),
    });
  }
  if (!resolvedItems.length) return undefined;

  // 若本地已有同 ID 或同名同配置的快捷 Vibe 组则直接复用，否则新建一组
  const existingById = quickVibeGroups.find(g => g.id === refGroup.id);
  if (existingById) return existingById.id;

  const sameSig = (items: NaiQuickVibeItem[]) =>
    items.map(i => `${i.vibeId}:${i.strength ?? 'lib'}`).join('|');
  const targetSig = sameSig(resolvedItems);
  const existingSame = quickVibeGroups.find(
    g => g.name.trim() === name && sameSig(g.items) === targetSig,
  );
  if (existingSame) return existingSame.id;

  const created = newNaiQuickVibeGroup(name || '导入的快捷 Vibe 组');
  created.items = resolvedItems;
  quickVibeGroups.push(created);
  return created.id;
}

export interface ArtistBackupImportSummary {
  imported: number;
  overwritten: number;
  skipped: number;
  previewUploaded: number;
  previewFailed: number;
}

interface ArtistBackupImportOptions {
  mode?: 'merge' | 'replace';
  selectedIndices?: ReadonlySet<number>;
}

/**
 * 执行画师串备份导入落盘（含上传预览图到 user/images/柏宝绘_画师串/、同步全局标签池与快捷 Vibe 组引用）。
 */
export async function applyArtistBackupImport(
  parsed: ParsedArtistBackup,
  strategy: ArtistDuplicateStrategy,
  targetPresets: NaiArtistPreset[],
  globalTags: string[],
  quickVibeGroups: NaiQuickVibeGroup[],
  vibes: readonly NaiVibe[],
  isValidModeId?: (id: string) => boolean,
  options: ArtistBackupImportOptions = {},
): Promise<ArtistBackupImportSummary> {
  const replacing = options.mode === 'replace';
  const destination = replacing ? [] : targetPresets;
  const previousByName = new Map<string, NaiArtistPreset>();
  const byName = new Map<string, NaiArtistPreset>();
  for (const preset of targetPresets) {
    const name = preset.name.trim();
    if (!previousByName.has(name)) previousByName.set(name, preset);
    if (!replacing && !byName.has(name)) byName.set(name, preset);
  }
  let imported = 0;
  let overwritten = 0;
  let skipped = 0;
  let previewUploaded = 0;
  let previewFailed = 0;

  const ensureUniqueCopyName = (baseName: string): string => {
    if (!byName.has(baseName)) return baseName;
    let n = 1;
    while (byName.has(`${baseName} (${n})`)) n++;
    return `${baseName} (${n})`;
  };

  for (const [index, entry] of parsed.manifest.artists.entries()) {
    if (index && index % 32 === 0) await yieldToPage();
    if (options.selectedIndices && !options.selectedIndices.has(index)) continue;
    if (!entry || typeof entry !== 'object') continue;
    const rawName = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : '导入画师串';
    const existing = replacing ? undefined : byName.get(rawName);

    if (existing && strategy === 'skip') {
      skipped++;
      continue;
    }

    const tags = normalizeArtistTags(entry.tags);
    for (const t of tags) {
      if (!globalTags.includes(t)) globalTags.push(t);
    }

    const boundDirectorMode =
      typeof entry.boundDirectorMode === 'string' &&
      entry.boundDirectorMode.trim() &&
      (!isValidModeId || isValidModeId(entry.boundDirectorMode.trim()))
        ? entry.boundDirectorMode.trim()
        : undefined;

    const boundQuickVibeGroupId = entry.boundQuickVibeGroup
      ? restoreQuickVibeGroup(entry.boundQuickVibeGroup, quickVibeGroups, vibes)
      : undefined;

    const cleanBoundParams =
      entry.boundParams && typeof entry.boundParams === 'object'
        ? captureNaiParams(entry.boundParams as Parameters<typeof captureNaiParams>[0])
        : undefined;

    const cleanSourceSeed =
      typeof entry.sourceSeed === 'string' && entry.sourceSeed.trim()
        ? entry.sourceSeed.trim()
        : undefined;

    let target: NaiArtistPreset;
    if (existing && strategy === 'overwrite') {
      target = existing;
      target.prompt = typeof entry.prompt === 'string' ? entry.prompt : '';
      target.quality = typeof entry.quality === 'string' ? entry.quality : '';
      target.negative = typeof entry.negative === 'string' ? entry.negative : '';
      target.tags = tags.length ? tags : undefined;
      target.boundParams = cleanBoundParams;
      target.boundDirectorMode = boundDirectorMode;
      target.boundQuickVibeGroupId = boundQuickVibeGroupId;
      target.sourceSeed = cleanSourceSeed;
      overwritten++;
    } else {
      const finalName = existing && strategy === 'copy' ? ensureUniqueCopyName(`${rawName} 副本`) : rawName;
      const previous = replacing && !byName.has(rawName) ? previousByName.get(rawName) : undefined;
      target = {
        ...newNaiArtist(finalName),
        ...(previous ? { id: previous.id } : {}),
        prompt: typeof entry.prompt === 'string' ? entry.prompt : '',
        quality: typeof entry.quality === 'string' ? entry.quality : '',
        negative: typeof entry.negative === 'string' ? entry.negative : '',
        tags: tags.length ? tags : undefined,
        boundParams: cleanBoundParams,
        boundDirectorMode,
        boundQuickVibeGroupId,
        sourceSeed: cleanSourceSeed,
      };
      destination.push(target);
      if (!byName.has(finalName)) byName.set(finalName, target);
      imported++;
    }

    if (entry.previewFile) {
      const pic = parsed.previews.get(entry.previewFile);
      if (pic) {
        try {
          target.previewPath = await uploadUserImage(
            ARTIST_PREVIEW_FOLDER,
            target.id,
            bytesToBase64(pic.bytes),
            pic.ext,
          );
          bumpArtistPreview(target.id);
          previewUploaded++;
        } catch {
          previewFailed++;
        }
      }
    }
  }

  if (replacing && destination.length) targetPresets.splice(0, targetPresets.length, ...destination);
  return { imported, overwritten, skipped, previewUploaded, previewFailed };
}
