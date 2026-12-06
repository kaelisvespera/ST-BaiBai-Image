<script lang="ts">
import type { STContext } from '@/st/context';
import type { GenerationMeta } from '@/generationMeta';
import type { LegacyImage } from './legacyImages';

interface GalleryImage {
  file: string;
  key: string;
  src: string;
  download: string;
  characterName: string;
  folder: string;
  createdAt: number;
  legacy?: LegacyImage;
}

interface GalleryGroup {
  folder: string;
  name: string;
  images: GalleryImage[];
}

interface GalleryRead<T> {
  expiresAt: number;
  result: Promise<T>;
}

interface ModernListing {
  groups: GalleryGroup[];
  failed: number;
}

type PromptRecord = { prompt: string; seed?: number | null; meta?: GenerationMeta };

interface GallerySession {
  modern?: GalleryRead<ModernListing> & { revision: number };
  legacy?: GalleryRead<LegacyImage[]>;
  archivedSources?: Promise<Map<string, string> | null>;
  currentChat?: {
    messages: STContext['chat'];
    length: number;
    id: string | undefined;
    owner: string;
    revision: number;
    expiresAt: number;
    sources: Map<string, string>;
    prompts: Map<string, PromptRecord>;
  };
  groups?: GalleryGroup[];
  displayedModern?: GallerySession['modern'];
  displayedLegacy?: GallerySession['legacy'];
}

const gallerySessions = new WeakMap<object, GallerySession>();
// 久未打开时核对磁盘上由其它设备改动的文件。期间仍可用上次的列表浏览。
const GALLERY_CACHE_MS = 2 * 60 * 1000;
</script>

<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import { confirmDialog } from '@/components/confirm';
import { vTtBack } from '@/components/tauriBack';
import { imageDownloadFileName } from '@/floor/download';
import { galleryFileRevision } from '@/floor/galleryRevision';
import { openLightbox } from '@/floor/lightbox';
import { deleteUploadedFile } from '@/floor/upload';
import { markImagesMissing, normalizeImagePath } from '@/floor/missingImages';
import { deleteImageFileOnly, readStore, sidecarPathFor, type BbiImageSidecar } from '@/floor/storage';
import { formatGenerationMeta } from '@/generationMeta';
import { mapLimit } from '@/pool';
import { randomUuid } from '@/randomUuid';
import { getContext } from '@/st/context';
import { removeFavoriteImages, settings } from '@/state/settings';
import { formatPromptText, parseImageTagContent } from '@/st/imageTagRegex';
import { ARTIST_PREVIEW_FOLDER, listUserImageFolders, listUserImages } from '@/st/images';
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import GalleryGrid from './GalleryGrid.vue';
import { collectImageSources } from './imageSources';
import { importLegacyFiles } from './legacyFileImport';
import { scanLegacyChats } from './legacyChatScan';
import { findMissingLegacyFiles } from './legacyFiles';
import { collectLegacyImages, galleryAccountIdentity, isLegacyImagePath, legacyIndexIsPersistent, readGallerySources, readLegacyIndex, removeLegacyImages, saveGallerySources, saveLegacyImages } from './legacyImages';

const FOLDER_PREFIX = '柏宝绘_';
const FAVORITES = 'favorites';
/** 打开预览后再请求当前图片的侧写，翻页时取消过时请求。 */
const SIDECAR_TIMEOUT_MS = 4000;
/**
 * 批量请求（列目录、删图）的并发上限。
 * 不开大:ST 是单进程,几十个请求一起压过去会把用户自己的聊天卡住;
 * 公网连接下更明显。6 路够快又不至于霸占连接池。
 */
const REQUEST_CONCURRENCY = 6;

const groups = shallowRef<GalleryGroup[]>([]);
let activeSession: GallerySession | undefined;
let observedRevision = galleryFileRevision.value;
const loading = ref(false);
const error = ref('');
/** 部分目录读取失败的条数:整页不失败,但要如实说明少了几组。 */
const partialFailed = ref(0);
const query = ref('');
const scanning = ref(false);
const scanStatus = ref('');
const temporaryIndex = ref(false);
let scanController: AbortController | undefined;
const importing = ref(false);
const showFileRecovery = ref(false);
const fileInput = ref<HTMLInputElement>();
let importController: AbortController | undefined;
onUnmounted(() => {
  scanController?.abort();
  importController?.abort();
});

/**
 * 静态路由 /user/images/* 服务端做 decodeURIComponent(users.js createRouteHandler),
 * 故逐段编码:中文名浏览器本会自动编码,但角色名里的 # ? 不编码会被当成 URL 片段/查询。
 */
function imageSrc(folder: string, file: string): string {
  return `/user/images/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
}

/** 从 bbi_<nameHash>_<swipe>_<promptHash>-<genId>.<ext> 里取 genId,取不到则回退原文件名。 */
function downloadName(characterName: string, file: string): string {
  const genId = file.match(/-([^-.]+)\.[a-z0-9]+$/i)?.[1];
  return genId ? imageDownloadFileName(file, characterName, genId) : file;
}

/* —— 提示词:当前聊天直接读 extra,其余走侧写 —— */

/** 当前聊天留存原始元数据，侧写按预览需要读取。不存在的侧写记为 null。 */
const promptCache = new Map<string, string | null>();
let currentPrompts = new Map<string, PromptRecord>();

/** 侧写/extra 里存的都是 tag 原文,统一在这里解析成人读的全文(与卡片同一口径)。
 *  meta(画师串/vibe/采样参数)是只读溯源信息,追加在后面;它不在可编辑的 tag 文本里。 */
function renderPrompt(rawTag: string, seed: number | null, meta?: GenerationMeta): string {
  const text = formatPromptText(parseImageTagContent(rawTag));
  if (!text) return '';
  const lines = [text];
  if (seed !== null) lines.push(`Seed: ${seed}`);
  if (meta) lines.push(formatGenerationMeta(meta));
  return lines.filter(Boolean).join('\n\n');
}

/**
 * 扫当前聊天的 extra,把 path → 提示词全部收进缓存。
 *
 * 只扫当前这一个聊天:跨全库反查提示词曾评估过,单个角色的 chats 目录就能到 GB 级、
 * 且 /api/chats/get 整文件返回无分页,扫下去必然卡死。本聊天已在内存里,白拿。
 */
function seedPromptsFromChat(ctx: STContext | null): void {
  const chat = ctx?.chat;
  currentPrompts = new Map();
  if (!Array.isArray(chat)) return;
  for (const message of chat) {
    if (!message || typeof message !== 'object') continue;
    const store = readStore(message);
    if (!store) continue;
    for (const bucket of Object.values(store)) {
      if (!bucket || typeof bucket !== 'object') continue;
      for (const list of Object.values(bucket)) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          if (typeof entry?.path !== 'string' || typeof entry.prompt !== 'string' || !entry.prompt || isLegacyImagePath(entry.path)) continue;
          currentPrompts.set(normalizeImagePath(entry.path), entry);
        }
      }
    }
  }
}

/**
 * 取侧写 json。走裸 fetch 不带 headers——静态路由不需要鉴权头
 * (与 backends/vibeStore.ts loadVibeData 同款)。
 * 任何失败(404 / 超时 / 不是 JSON)都返回 null 静默降级:老图本来就没有侧写,
 * 那是预期内的常态,不该报错也不该拦住灯箱。
 */
async function fetchSidecarPrompt(imagePath: string, signal: AbortSignal): Promise<string | null> {
  const sidecar = sidecarPathFor(imagePath);
  if (!sidecar) return null;
  if (signal.aborted) return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, SIDECAR_TIMEOUT_MS);
  try {
    const response = await fetch(sidecar, { signal: controller.signal });
    if (!response.ok) return null;
    const data = (await response.json()) as Partial<BbiImageSidecar>;
    if (!data || typeof data.prompt !== 'string' || !data.prompt) return null;
    return renderPrompt(data.prompt, typeof data.seed === 'number' ? data.seed : null, data.meta);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

// 柏宝绘的世代 ID 把 8 位 base36 毫秒时间戳写在随机尾码之前，无需逐张查 mtime。
function generationTime(file: string): number {
  const stamp = file.match(/-g([a-z0-9]{8})[a-z0-9]{0,4}\.[a-z0-9]+$/i)?.[1];
  const time = stamp ? Number.parseInt(stamp, 36) : 0;
  return time >= 1577836800000 ? time : 0;
}

async function listModernGroups(): Promise<ModernListing> {
  // 只列 /folders 报上来的目录:/api/images/list 对不存在的目录会 mkdir,
  // 凭空猜名字会在 user/images 下攒出空文件夹。
  const folders = (await listUserImageFolders()).filter(
    folder => folder.startsWith(FOLDER_PREFIX) && folder !== ARTIST_PREVIEW_FOLDER,
  );
  let failed = 0;
  const listings = await mapLimit(folders, REQUEST_CONCURRENCY, async folder => {
    try {
      return { folder, files: await listUserImages(folder) };
    } catch (error) {
      failed++;
      console.warn('[柏宝绘] 读取图库目录失败', folder, error);
      return null;
    }
  });

  const next: GalleryGroup[] = [];
  for (const listing of listings) {
    if (!listing?.files.length) continue; // 删空后的残留目录不占位
    const { folder, files } = listing;
    const name = folder.slice(FOLDER_PREFIX.length) || '未命名角色';
    next.push({
      folder,
      name,
      images: files.map(file => ({
        file,
        key: `user/images/${folder}/${file}`,
        src: imageSrc(folder, file),
        download: downloadName(name, file), characterName: name, folder, createdAt: generationTime(file),
      })),
    });
  }

  return { groups: next, failed };
}

async function loadLegacy(ctx: STContext, scanned: LegacyImage[]): Promise<LegacyImage[]> {
  const saved = await readLegacyIndex(ctx);
  const previous = new Map(saved.map(row => [row.key, row]));
  const rows = new Map(previous);
  const current = collectLegacyImages(ctx.chat ?? [], currentOwner(ctx));
  for (const row of [...scanned, ...current]) {
    const old = rows.get(row.key);
    rows.set(row.key, old ? {
      ...row, prompt: row.prompt || old.prompt, seed: row.seed ?? old.seed, createdAt: row.createdAt || old.createdAt,
    } : row);
  }
  const missing = await findMissingLegacyFiles(ctx, [...rows.keys()]);
  const keep: LegacyImage[] = [];
  const changed: LegacyImage[] = [];
  const expired: string[] = [];
  for (const row of rows.values()) {
    if (missing.has(row.key)) {
      if (previous.has(row.key)) expired.push(row.key);
      continue;
    }
    keep.push(row);
    const old = previous.get(row.key);
    if (!old || old.name !== row.name || old.prompt !== row.prompt || old.seed !== row.seed || old.createdAt !== row.createdAt) changed.push(row);
  }
  if (expired.length) await removeLegacyImages(ctx, expired);
  if (changed.length) await saveLegacyImages(ctx, changed);
  return keep;
}

function currentOwner(ctx: STContext | null): string {
  const group = ctx?.groupId == null ? undefined : ctx.groups?.find(item => String(item.id) === String(ctx.groupId));
  return (group?.name || ctx?.name2 || '').trim();
}

const collator = new Intl.Collator('zh-Hans-CN');
function sortedGroups(list: GalleryGroup[], current: string): GalleryGroup[] {
  return list.sort((a, b) => Number(b.name === current) - Number(a.name === current) || collator.compare(a.name, b.name));
}

function mergeGroups(modern: GalleryGroup[], legacy: LegacyImage[], current: string): GalleryGroup[] {
  const byFolder = new Map(modern.map(group => [group.folder, { ...group, images: [...group.images] }]));
  for (const row of legacy) {
    const name = row.name || '未命名角色';
    const folder = FOLDER_PREFIX + name;
    // ST 在上传时会去掉角色文件夹中的非法字符。优先合入宿主实际列出的目录。
    const diskFolder = folder.replace(/[<>:"\/\\|?*\u0000-\u001f\u0080-\u009f]/g, '').replace(/[. ]+$/, '');
    let group = byFolder.get(folder) ?? byFolder.get(diskFolder);
    if (!group) {
      group = { folder, name, images: [] };
      byFolder.set(folder, group);
    }
    const file = row.key.slice('user/files/'.length);
    group.images.push({
      file, key: row.key, src: '/user/files/' + encodeURIComponent(file),
      download: downloadName(name, file), legacy: row,
      characterName: group.name, folder: group.folder, createdAt: row.createdAt || generationTime(file),
    });
  }
  return sortedGroups([...byFolder.values()], current);
}

function sessionFor(ctx: STContext | null): GallerySession {
  if (!ctx) return {};
  const account = galleryAccountIdentity(ctx);
  let session = gallerySessions.get(account);
  if (!session) gallerySessions.set(account, session = {});
  return session;
}

function refreshModern(session: GallerySession) {
  const read = {
    revision: galleryFileRevision.value,
    expiresAt: Date.now() + GALLERY_CACHE_MS,
    result: listModernGroups(),
  };
  session.modern = read;
  const forget = () => { if (session.modern === read) session.modern = undefined; };
  void read.result.then(listing => { if (listing.failed) forget(); }, forget);
  return read;
}

async function load(scanned: LegacyImage[] = [], ctx = getContext(), refreshed?: GallerySession['modern']): Promise<void> {
  if (loading.value) return;
  const session = sessionFor(ctx);
  if (activeSession !== session) {
    groups.value = session.groups ?? [];
    archivedSources.value = null;
  }
  activeSession = session;
  loading.value = true;
  error.value = '';
  partialFailed.value = 0;
  const now = Date.now();
  const revision = refreshed?.revision ?? galleryFileRevision.value;
  observedRevision = revision;
  try {
    const current = currentOwner(ctx);
    const chat = session.currentChat;
    const chatId = ctx?.getCurrentChatId?.();
    const sameChat = !!chat && chat.messages === ctx?.chat && chat.id === chatId &&
      chat.length === ctx?.chat.length && chat.owner === current && chat.expiresAt > now;
    if (!sameChat || chat.revision !== revision || refreshed) {
      seedPromptsFromChat(ctx);
      const sources = collectImageSources(ctx?.chat ?? [], 'active');
      currentSources.value = sources;
      if (ctx) session.currentChat = {
        messages: ctx.chat, length: ctx.chat.length, id: chatId, owner: current,
        revision, expiresAt: now + GALLERY_CACHE_MS, sources, prompts: currentPrompts,
      };
    } else {
      currentPrompts = chat.prompts;
      currentSources.value = chat.sources;
    }
    const chatData = session.currentChat;
    refreshGallerySources(ctx, session);
    const cached = session.modern;
    const modernRead = refreshed ?? (cached && cached.expiresAt > now && cached.revision === revision
      ? cached : refreshModern(session));
    if (ctx && (!sameChat || !session.legacy || session.legacy.expiresAt <= now || refreshed)) {
      const read = { expiresAt: now + GALLERY_CACHE_MS, result: loadLegacy(ctx, scanned) };
      session.legacy = read;
      void read.result.catch(() => { if (session.legacy === read) session.legacy = undefined; });
    }
    const legacyRead = session.legacy;
    if (sameChat && session.displayedModern === modernRead && session.displayedLegacy === legacyRead) {
      groups.value = session.groups ?? [];
      temporaryIndex.value = !!ctx && groups.value.some(group => group.images.some(image => image.legacy)) && !legacyIndexIsPersistent(ctx);
      return;
    }
    const modernGroups = modernRead.result.then(listing => {
      // 旧图库可能包含数千张图片，已列出的新图可先浏览。
      if (!groups.value.length && listing.groups.length) groups.value = sortedGroups([...listing.groups], current);
      return listing;
    });
    const [modern, legacy] = await Promise.allSettled([modernGroups, legacyRead?.result ?? Promise.resolve([])]);
    const errors: string[] = [];
    if (modern.status === 'rejected') errors.push('角色目录读取失败，可重新读取图库。');
    if (legacy.status === 'rejected') errors.push('旧图读取失败，可稍后重试。');
    error.value = errors.join(' ');
    partialFailed.value = modern.status === 'fulfilled' ? modern.value.failed : 0;
    const visible = groups.value;
    const modernList = modern.status === 'fulfilled' ? modern.value.groups
      : visible.map(group => ({ ...group, images: group.images.filter(image => !image.legacy) })).filter(group => group.images.length);
    const legacyList = legacy.status === 'fulfilled' ? legacy.value
      : visible.flatMap(group => group.images.flatMap(image => image.legacy ? [image.legacy] : []));
    groups.value = mergeGroups(modernList, legacyList, current);
    // 快速离开又重开时，过时的请求不得覆盖另一页已经写入的缓存。
    if (session.currentChat === chatData && session.modern === modernRead && session.legacy === legacyRead) {
      session.groups = groups.value;
      session.displayedModern = modernRead;
      session.displayedLegacy = legacyRead;
    }
    temporaryIndex.value = !!ctx && legacyList.length > 0 && !legacyIndexIsPersistent(ctx);
  } catch (e) {
    console.warn('[柏宝绘] 读取图库失败', e);
    error.value = '暂时无法读取图库，请稍后重试。';
  } finally {
    loading.value = false;
  }
}

onMounted(() => load());

async function findOldImages(): Promise<void> {
  if (importing.value) { importController?.abort(); return; }
  if (scanning.value) {
    scanController?.abort();
    return;
  }
  const ctx = getContext();
  if (!ctx || loading.value || deleting.value) return;
  const controller = new AbortController();
  scanController = controller;
  scanning.value = true;
  scanStatus.value = '正在读取聊天列表…';
  showFileRecovery.value = false;
  partialFailed.value = 0;
  const session = sessionFor(ctx);
  const refreshed = refreshModern(session);
  const found = new Map<string, LegacyImage>();
  // 楼层序号会随聊天编辑变化。不同次查找的序号不能用来连接归属。
  const scanScope = randomUuid();
  const matchedSources = new Map<string, string>();
  let updatedSources = false;
  try {
    const { failed } = await scanLegacyChats(ctx, (messages, owner, { scope, startIndex }) => {
      for (const row of collectLegacyImages(messages, owner)) found.set(row.key, row);
      for (const [key, source] of collectImageSources(messages, scanScope + ':' + scope, startIndex)) {
        if (!matchedSources.has(key)) matchedSources.set(key, source);
      }
    }, (done, total) => {
      scanStatus.value = `已查找 ${done} / ${total} 个聊天`;
    }, controller.signal);
    if (controller.signal.aborted) return;
    try {
      // 查找负责补齐归属。之前已确认的图片即使原聊天已删除，也保留其归属。
      const sources = await readGallerySources(ctx);
      for (const [key, source] of matchedSources) sources.set(key, source);
      if (controller.signal.aborted) return;
      await saveGallerySources(ctx, sources);
      session.archivedSources = Promise.resolve(sources);
      archivedSources.value = sources;
      updatedSources = true;
    } catch (error) {
      console.warn('[柏宝绘] 无法更新图库归属索引', error);
    }
    if (controller.signal.aborted) return;
    scanStatus.value = '正在核对旧图文件…';
    await load([...found.values()], ctx, refreshed);
    const count = groups.value.reduce((n, group) => n + group.images.filter(image => image.legacy && found.has(image.key)).length, 0);
    const matched = updatedSources
      ? displayImages.value.filter(image => matchedSources.has(image.key)).length
      : 0;
    scanStatus.value = `本次找到 ${count} 张旧图。` +
      (matched ? `已确认当前图集里 ${matched} 张图片的所属。` : '') +
      (failed ? `有 ${failed} 项聊天或列表未能读取，可稍后重试。` : '');
  } catch (e) {
    if (!controller.signal.aborted) {
      console.warn('[柏宝绘] 查找旧图中断', e);
      scanStatus.value = '聊天未能读完，可稍后重试。';
    }
  } finally {
    if (controller.signal.aborted) scanStatus.value = '已取消查找。';
    scanning.value = false;
    scanController = undefined;
    showFileRecovery.value = true;
  }
}

async function recoverFromFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  const ctx = getContext();
  if (!files.length || !ctx || importing.value || scanning.value || deleting.value || loading.value) return;
  const controller = new AbortController();
  importController = controller;
  importing.value = true;
  try {
    const known = await readLegacyIndex(ctx);
    const result = await importLegacyFiles(ctx, files, known, controller.signal, (done, total) => {
      scanStatus.value = `正在找回原图 ${done} / ${total}`;
    });
    if (result.rows.length) {
      await saveLegacyImages(ctx, result.rows);
      const existing = new Map<string, LegacyImage>();
      const modern = groups.value.map(group => ({
        ...group,
        images: group.images.filter(image => {
          if (image.legacy) existing.set(image.key, image.legacy);
          return !image.legacy;
        }),
      })).filter(group => group.images.length);
      for (const row of result.rows) existing.set(row.key, row);
      const legacy = [...existing.values()];
      groups.value = mergeGroups(modern, legacy, currentOwner(ctx));
      const session = sessionFor(ctx);
      session.groups = groups.value;
      // 恢复操作已经核验原图，沿用本次访问的缓存期限。
      if (session.legacy) session.legacy.result = Promise.resolve(legacy);
      temporaryIndex.value = !legacyIndexIsPersistent(ctx);
    }
    const detail = [controller.signal.aborted ? '已停止。' : '', `已收录 ${result.rows.length} 张旧图。`];
    if (result.restored) detail.push(`其中 ${result.restored} 张已从所选文件恢复。`);
    if (result.ignored) detail.push(`${result.ignored} 个文件重名或不符合旧版文件名。`);
    if (result.unverified || result.failed) detail.push(`${result.unverified + result.failed} 个文件未能处理，可重试。`);
    scanStatus.value = detail.join('');
  } catch (e) {
    console.warn('[柏宝绘] 从原图找回失败', e);
    scanStatus.value = '暂时无法从所选文件找回旧图，请稍后重试。';
  } finally {
    importController = undefined;
    importing.value = false;
  }
}

type Density = 'compact' | 'standard' | 'large';
type SortOrder = 'new' | 'old';
interface GridAnchor { key: string; offset: number }
interface GridHandle {
  getAnchor(): GridAnchor | null;
  restoreAnchor(anchor: GridAnchor): Promise<boolean>;
  focusImage(key: string, behavior?: 'nearest' | 'start'): Promise<boolean>;
}

function readGalleryPreference(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeGalleryPreference(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* 私密模式仍可浏览。 */ }
}

const sortKey = 'bbi.ui.gallerySort.v1';
const densityKey = 'bbi.ui.galleryDensity.v1';
const savedDensity = readGalleryPreference(densityKey);
const density = ref<Density>(savedDensity === 'compact' || savedDensity === 'large' ? savedDensity : 'standard');
const savedSort = readGalleryPreference(sortKey);
// 旧版单列的「按所属」采用最早优先。
const sortOrder = ref<SortOrder>(savedSort === 'old' || savedSort === 'source' ? 'old' : 'new');
const currentSources = shallowRef(new Map<string, string>());
const archivedSources = shallowRef<Map<string, string> | null>(null);
const activeFolder = ref('');
const favoritesOpen = ref(false);
const albumKey = computed(() => favoritesOpen.value ? FAVORITES + activeFolder.value : activeFolder.value);
const narrow = ref(false);
const roleTarget = ref<HTMLElement>();
let mobileQuery: MediaQueryList | undefined;
function syncViewport(): void {
  narrow.value = mobileQuery?.matches ?? false;
  if (!narrow.value) rolesOpen.value = false;
}
onMounted(() => {
  mobileQuery = typeof window !== 'undefined' ? window.matchMedia?.('(max-width: 680px)') : undefined;
  mobileQuery?.addEventListener?.('change', syncViewport);
  syncViewport();
});
onUnmounted(() => mobileQuery?.removeEventListener?.('change', syncViewport));
const rolesOpen = ref(false);
const grid = ref<GridHandle>();
const page = ref<HTMLElement>();
const roleTrigger = ref<HTMLButtonElement>();
const searchInput = ref<HTMLInputElement>();
const albumHeading = ref<HTMLElement>();
const positions = new Map<string, GridAnchor>();
let navigation = 0;

const activeGroup = computed(() => groups.value.find(group => group.folder === activeFolder.value));
const albumName = computed(() => {
  const role = activeGroup.value?.name;
  if (favoritesOpen.value) return role ? `已收藏 · ${role}` : '已收藏';
  return role || '全部图片';
});

function refreshGallerySources(ctx: STContext | null, session: GallerySession): void {
  if (!ctx) {
    archivedSources.value = null;
    return;
  }
  const request = session.archivedSources ??= readGallerySources(ctx).catch(error => {
    console.warn('[柏宝绘] 无法读取图库归属索引', error);
    return null;
  });
  void request.then(sources => {
    if (session.archivedSources !== request || activeSession !== session) return;
    if (!sources) session.archivedSources = undefined;
    archivedSources.value = sources;
  });
}

function sourceOf(image: GalleryImage): string | undefined {
  return currentSources.value.get(image.key) ?? archivedSources.value?.get(image.key);
}

function compareImageTime(a: GalleryImage, b: GalleryImage, direction = 1): number {
  if (!a.createdAt || !b.createdAt) return Number(!!b.createdAt) - Number(!!a.createdAt);
  return (a.createdAt - b.createdAt) * direction;
}

const imageFamilies = computed(() => {
  const families = new Map<string, GalleryImage[]>();
  for (const group of groups.value) {
    for (const image of group.images) {
      const key = sourceOf(image) ?? image.key;
      const family = families.get(key);
      if (family) family.push(image);
      else families.set(key, [image]);
    }
  }
  for (const family of families.values()) {
    if (family.length > 1) family.sort(compareImageTime);
  }
  return [...families.values()];
});
const orderedImages = computed(() => {
  const direction = sortOrder.value === 'old' ? 1 : -1;
  // 只移动整组。两种方向都以首图定位置，补图始终接在同组的原图之后。
  return [...imageFamilies.value].sort((a, b) => compareImageTime(a[0]!, b[0]!, direction)).flat();
});
const favoriteImages = computed(() => {
  if (!settings.favoriteImages.length) return [];
  const keys = new Set(settings.favoriteImages);
  return orderedImages.value.filter(image => keys.has(image.key));
});
const favoritesByFolder = computed(() => {
  const folders = new Map<string, GalleryImage[]>();
  for (const image of favoriteImages.value) {
    const images = folders.get(image.folder);
    if (images) images.push(image);
    else folders.set(image.folder, [image]);
  }
  return folders;
});
const albumRoles = computed(() => {
  if (!favoritesOpen.value) return groups.value;
  const folders = favoritesByFolder.value;
  return groups.value.flatMap(group => {
    const images = folders.get(group.folder);
    return images ? [{ ...group, images }] : [];
  });
});
const filteredRoles = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? albumRoles.value.filter(group => group.name.toLowerCase().includes(q)) : albumRoles.value;
});
const displayImages = computed(() => {
  if (favoritesOpen.value) return activeFolder.value ? favoritesByFolder.value.get(activeFolder.value) ?? [] : favoriteImages.value;
  return activeFolder.value ? orderedImages.value.filter(image => image.folder === activeFolder.value) : orderedImages.value;
});
const totalImages = computed(() => orderedImages.value.length);

function setScrollTop(): void {
  const scroll = page.value?.closest('.bbi-body');
  if (scroll) scroll.scrollTop = 0;
}

async function toggleRoles(): Promise<void> {
  rolesOpen.value = !rolesOpen.value;
  await nextTick();
  if (rolesOpen.value) {
    const option = roleTarget.value?.querySelector<HTMLButtonElement>('.gal-role[aria-current]')
      ?? roleTarget.value?.querySelector<HTMLButtonElement>('.gal-role');
    (option || searchInput.value)?.focus({ preventScroll: true });
  } else roleTrigger.value?.focus({ preventScroll: true });
}

function closeRoles(event?: KeyboardEvent): void {
  if (!rolesOpen.value) return;
  event?.stopPropagation();
  void toggleRoles();
}

function dismissRoles(event: PointerEvent): void {
  if (rolesOpen.value && event.target instanceof Element && !event.target.closest('.gal-roles, .gal-roles-trigger')) {
    rolesOpen.value = false;
  }
}

async function changeAlbum(folder: string, favorites = false): Promise<void> {
  if (deleting.value) return;
  const wasOpen = rolesOpen.value;
  rolesOpen.value = false;
  if (folder === activeFolder.value && favorites === favoritesOpen.value) {
    if (wasOpen) roleTrigger.value?.focus({ preventScroll: true });
    return;
  }
  const anchor = grid.value?.getAnchor();
  if (anchor) positions.set(albumKey.value, anchor);
  else positions.delete(albumKey.value);
  const latest = ++navigation;
  if (favorites !== favoritesOpen.value) query.value = '';
  favoritesOpen.value = favorites;
  activeFolder.value = folder;
  selecting.value = false;
  selected.value = new Set();
  await nextTick();
  if (latest !== navigation) return;
  if (wasOpen) roleTrigger.value?.focus({ preventScroll: true });
  const previous = positions.get(albumKey.value);
  if (!previous || !await grid.value?.restoreAnchor(previous)) {
    if (latest === navigation) setScrollTop();
  }
}

async function changeDensity(event: Event): Promise<void> {
  const anchor = grid.value?.getAnchor();
  density.value = (event.target as HTMLSelectElement).value as Density;
  writeGalleryPreference(densityKey, density.value);
  await nextTick();
  if (anchor) await grid.value?.restoreAnchor(anchor);
}

function changeOrder(event: Event): void {
  sortOrder.value = (event.target as HTMLSelectElement).value as SortOrder;
  writeGalleryPreference(sortKey, sortOrder.value);
  positions.clear();
  setScrollTop();
}

/* —— 多选删除 —— */

/**
 * 选择模式。独立开关而非「长按进入」:图库的主用途是浏览,点图=放大必须是默认行为;
 * 选择态下点图改为勾选,两种语义靠这个开关明确分开,不让用户在放大和勾选之间猜。
 */
const selecting = ref(false);
/** 已勾选的图(归一化路径 key,跨分组唯一)。 */
const selected = shallowRef(new Set<string>());
const deleting = ref(false);

watch([displayImages, deleting, loading], ([images, busy, reading]) => {
  if (busy || reading) return;
  if (!images.length && activeFolder.value) {
    void changeAlbum('', favoritesOpen.value);
    return;
  }
  if (!images.length) selecting.value = false;
  if (selected.value.size) {
    selected.value = new Set(images.filter(image => selected.value.has(image.key)).map(image => image.key));
  }
});

watch([galleryFileRevision, loading, deleting, scanning, importing], ([revision, reading, removing, finding, restoring]) => {
  if (revision !== observedRevision && !reading && !removing && !finding && !restoring) void load();
});

const selectedCount = computed(() => selected.value.size);

function toggleSelecting(): void {
  selecting.value = !selecting.value;
  // 退出选择态一律清空:留着选中项,下次进来会对着一批不记得为何选中的图按删除
  if (!selecting.value) selected.value = new Set();
}

function toggleSelected(image: GalleryImage): void {
  const next = new Set(selected.value);
  if (next.has(image.key)) next.delete(image.key);
  else next.add(image.key);
  selected.value = next;
}

const entireAlbumSelected = computed(() => displayImages.value.length > 0 && selectedCount.value === displayImages.value.length);
function toggleAlbumSelection(): void {
  selected.value = entireAlbumSelected.value ? new Set() : new Set(displayImages.value.map(image => image.key));
}

/** 点图:选择态勾选,否则放大。 */
function onThumbClick(image: GalleryImage): void {
  if (selecting.value) toggleSelected(image);
  else open(image);
}

function deleteSelected(): Promise<Set<string>> {
  return deleteGalleryImages(displayImages.value.filter(image => selected.value.has(image.key)));
}

function unfavoriteSelected(): void {
  if (!favoritesOpen.value || deleting.value || !selectedCount.value) return;
  removeFavoriteImages(selected.value);
  toggleSelecting();
}

async function deleteGalleryImages(targets: GalleryImage[], abovePreview = false): Promise<Set<string>> {
  const done = new Set<string>();
  if (!targets.length || deleting.value) return done;
  if (scanning.value || importing.value || loading.value) {
    if (abovePreview) toastr.info('图库正在更新，请稍后再删除图片。', '柏宝绘');
    return done;
  }

  deleting.value = true;
  try {
    const ok = await confirmDialog({
      title: `删除 ${targets.length} 张图片`,
      text:
        `将从磁盘删除这 ${targets.length} 张原图及已有的提示词侧写文件，无法恢复。\n\n` +
        '聊天记录不会被改动，楼层卡片可以重新生成图片。',
      confirmText: '删除',
      tone: 'danger',
      ...(abovePreview ? { abovePreview: true } : {}),
    });
    if (!ok) return done;

    // 使用解码后的完整路径，避免现代图和同名旧图互相影响。
    await mapLimit(targets, REQUEST_CONCURRENCY, async image => {
      try {
        if (image.legacy) await deleteUploadedFile(image.key);
        else await deleteImageFileOnly(image.key);
        done.add(image.key);
      } catch (error) {
        console.warn('[柏宝绘] 删除图片失败', image.key, error);
      }
    });

    if (done.size) {
      markImagesMissing(done);
      removeFavoriteImages(done);
      for (const key of done) promptCache.delete(key);
      const removeDeleted = (list: GalleryGroup[]) => list
        .map(group => ({ ...group, images: group.images.filter(image => !done.has(image.key)) }))
        .filter(group => group.images.length > 0);
      groups.value = removeDeleted(groups.value);
      const legacyKeys = [...done].filter(isLegacyImagePath);
      const ctx = getContext();
      const session = sessionFor(ctx);
      session.groups = groups.value;
      if (session.modern) {
        const read = session.modern;
        read.result = read.result.then(listing => ({ ...listing, groups: removeDeleted(listing.groups) }));
      }
      if (session.legacy && legacyKeys.length) {
        const read = session.legacy;
        read.result = read.result.then(rows => rows.filter(row => !done.has(row.key)));
      }
      if (ctx && legacyKeys.length) {
        try {
          await removeLegacyImages(ctx, legacyKeys);
        } catch (error) {
          // 原件已经删除。即使本机索引暂时不可写，也要更新当前图集和预览序列。
          console.warn('[柏宝绘] 清理旧图索引失败', error);
        }
      }
    }

    selected.value = new Set([...selected.value].filter(key => !done.has(key)));
    if (!selected.value.size) selecting.value = false;
    const failed = targets.length - done.size;
    if (failed) toastr.error(`${failed} 张删除失败，请稍后重试`, '柏宝绘');
    else toastr.success(`已删除 ${done.size} 张图片`, '柏宝绘');
    return done;
  } finally {
    deleting.value = false;
  }
}

function open(image: GalleryImage): void {
  const sequence = displayImages.value;
  const initialIndex = sequence.findIndex(item => item.key === image.key);
  if (initialIndex < 0) return;
  openLightbox({
    src: image.src,
    sequence: {
      length: sequence.length,
      initialIndex,
      getImage(index) {
        const item = sequence[index]!;
        const current = currentPrompts.get(item.key);
        const prompt = item.legacy
          ? renderPrompt(item.legacy.prompt, item.legacy.seed)
          : current
            ? renderPrompt(current.prompt, current.seed ?? null, current.meta)
            : promptCache.get(item.key);
        return {
          key: item.key,
          src: item.src,
          filename: item.download,
          prompt: prompt ?? undefined,
          loadPrompt: prompt === undefined ? async signal => {
            const result = await fetchSidecarPrompt(item.key, signal);
            if (!signal.aborted) promptCache.set(item.key, result);
            return result;
          } : undefined,
        };
      },
      async onDelete(key) {
        const item = sequence.find(photo => photo.key === key);
        return item ? (await deleteGalleryImages([item], true)).has(key) : false;
      },
      async onClose(key) {
        if (key && await grid.value?.focusImage(key)) return;
        await nextTick();
        (albumHeading.value ?? page.value?.querySelector<HTMLElement>('.gal-find-legacy'))?.focus({ preventScroll: true });
      },
    },
  });
}
</script>

<template>
  <section ref="page" class="bbi-page gal-page" @keydown.esc="closeRoles" @pointerdown="dismissRoles">
    <div class="bbi-page-head gal-page-head">
      <h2 class="bbi-title bbi-title-sub">图库</h2>
      <button class="bbi-btn bbi-btn-sm gal-icon-btn gal-recovery-button gal-find-legacy" type="button"
        :title="importing ? '停止找回' : scanning ? '取消查找' : '重新读取图库并查找旧图'"
        :disabled="loading || deleting" @click="findOldImages">
        <Icon name="refresh" :size="15" :class="{ 'gal-spin': scanning || importing }" />
        {{ importing ? '停止找回' : scanning ? '取消查找' : '查找旧图' }}
      </button>
    </div>
    <hr class="bbi-rule" />

    <p v-if="scanStatus" class="gal-state-inline" role="status">{{ scanStatus }}</p>
    <div v-if="showFileRecovery && !scanning" class="gal-file-recovery">
      <span>聊天已删除？可选择保留原文件名的图片。缺少的原图会从所选文件恢复。</span>
      <button class="bbi-btn bbi-btn-sm gal-recovery-button gal-recover-file" type="button"
        :disabled="importing || loading || deleting" @click="fileInput?.click()">
        <Icon name="upload" :size="15" />从原图找回
      </button>
      <input ref="fileInput" type="file" class="gal-legacy-input" multiple accept="image/*,.jxl,.avif,.apng" hidden @change="recoverFromFiles" />
    </div>
    <p v-if="temporaryIndex" class="gal-warn">当前浏览器只能临时保存旧图索引。重新打开后，可再次查找旧图。</p>
    <p v-if="error && groups.length" class="gal-warn">{{ error }}</p>
    <p v-if="partialFailed" class="gal-warn">有 {{ partialFailed }} 个角色目录读取失败，可稍后重试。</p>

    <div v-if="loading && !groups.length" class="gal-state">
      <Icon name="refresh" :size="26" class="gal-spin" />
      <p class="gal-state-title">正在读取图库…</p>
    </div>
    <div v-else-if="error && !groups.length" class="gal-state">
      <Icon name="gallery" :size="34" />
      <p class="gal-state-title">读取失败</p>
      <p class="gal-state-hint">{{ error }}</p>
      <button class="bbi-btn bbi-btn-sm" type="button" @click="load()"><Icon name="refresh" /> 重试</button>
    </div>
    <div v-else-if="!groups.length" class="gal-state">
      <Icon name="gallery" :size="34" />
      <p class="gal-state-title">还没有图片</p>
      <p class="gal-state-hint">新生成的图片会按角色显示。要找回 v0.2.4 之前的图片，点「查找旧图」。</p>
    </div>

    <div v-else class="gal-layout" :class="{ 'is-narrow': narrow }">
      <Teleport :to="roleTarget || 'body'" :disabled="!narrow || !roleTarget">
        <aside v-if="!narrow || rolesOpen" id="bbi-gallery-roles" class="gal-roles" :class="{ 'is-popover': narrow }" aria-label="按角色浏览">
          <h3 v-if="!narrow" class="gal-roles-title">{{ favoritesOpen ? '收藏中的角色' : '角色' }}</h3>
          <input ref="searchInput" v-model="query" class="bbi-input gal-search" type="search" :placeholder="favoritesOpen ? '搜索收藏中的角色' : '搜索角色'" :aria-label="favoritesOpen ? '搜索收藏中的角色' : '搜索角色'" />
          <nav class="gal-role-list" aria-label="角色图集">
            <button class="gal-role" type="button" data-folder="" :aria-current="!favoritesOpen && !activeFolder ? 'true' : undefined" :disabled="deleting" @click="changeAlbum('')">
              <span>全部图片</span><span class="gal-role-count">{{ totalImages }} 张</span>
            </button>
            <button class="gal-role gal-favorites" type="button" :data-folder="FAVORITES"
              :aria-current="favoritesOpen && !activeFolder ? 'true' : undefined" :disabled="deleting" @click="changeAlbum('', true)">
              <span><Icon name="star" :size="13" />{{ favoritesOpen ? '全部收藏' : '已收藏' }}</span><span class="gal-role-count">{{ favoriteImages.length }} 张</span>
            </button>
            <button v-for="group in filteredRoles" :key="group.folder" class="gal-role" type="button" :data-folder="group.folder"
              :aria-current="activeFolder === group.folder ? 'true' : undefined" :disabled="deleting" @click="changeAlbum(group.folder, favoritesOpen)">
              <span>{{ group.name }}</span><span class="gal-role-count">{{ group.images.length }} 张</span>
            </button>
          </nav>
          <p v-if="query.trim() && !filteredRoles.length" class="gal-state-inline">没有找到该角色。</p>
        </aside>
      </Teleport>

      <div class="gal-main">
        <header class="gal-album">
          <h3 ref="albumHeading" class="gal-heading" tabindex="-1">{{ albumName }}</h3>
          <p class="gal-count"><template v-if="!activeFolder">{{ albumRoles.length }} 个角色 · </template>{{ displayImages.length }} 张</p>
        </header>
        <div class="gal-tools" :class="{ 'is-selecting': selecting }">
          <div class="gal-toolbar">
            <button v-if="narrow" ref="roleTrigger" class="bbi-btn bbi-btn-sm gal-roles-trigger" type="button" aria-controls="bbi-gallery-roles"
              :aria-expanded="rolesOpen" :disabled="deleting" @click="toggleRoles">
              <Icon name="characters" :size="16" />角色<Icon class="gal-role-arrow" name="chevron" :size="11" />
            </button>
            <label class="gal-preference">
              <span class="gal-pref-label">排序</span>
              <select class="gal-sort" aria-label="图片排序" :value="sortOrder" @change="changeOrder">
                <option value="new">最新优先</option>
                <option value="old">最早优先</option>
              </select>
              <Icon class="gal-pref-arrow" name="chevron" :size="11" />
            </label>
            <label class="gal-preference">
              <Icon class="gal-density-icon" name="grid" :size="15" /><span class="gal-pref-label">大小</span>
              <select class="gal-density" aria-label="缩略图大小" :value="density" @change="changeDensity">
                <option value="compact">紧凑</option>
                <option value="standard">标准</option>
                <option value="large">大图</option>
              </select>
              <Icon class="gal-pref-arrow" name="chevron" :size="11" />
            </label>
            <button class="bbi-btn bbi-btn-sm gal-select-toggle" type="button" :aria-pressed="selecting" :disabled="deleting || !displayImages.length" @click="toggleSelecting">
              <Icon class="gal-select-icon" :name="selecting ? 'close' : 'checklist'" :size="15" />
              {{ selecting ? '取消选择' : '选择' }}
            </button>
          </div>
          <div v-if="selecting" class="gal-actionbar">
            <span class="gal-actionbar-count" role="status">已选 {{ selectedCount }} 张</span>
            <button class="bbi-btn bbi-btn-sm gal-select-album" type="button" :disabled="deleting" @click="toggleAlbumSelection">
              {{ entireAlbumSelected ? '清空选择' : '选中本图集' }}
            </button>
            <button v-if="favoritesOpen" class="bbi-btn bbi-btn-sm gal-unfavorite" type="button"
              :disabled="!selectedCount || deleting" @click="unfavoriteSelected">取消收藏</button>
            <button class="bbi-btn bbi-btn-sm bbi-btn-danger gal-delete" type="button"
              :disabled="!selectedCount || deleting || scanning || importing || loading" @click="deleteSelected">
              {{ deleting ? '删除中…' : selectedCount ? `删除 ${selectedCount} 张` : '删除' }}
            </button>
          </div>
          <div v-if="narrow" ref="roleTarget" v-tt-back="closeRoles" class="gal-roles-host"></div>
        </div>

        <p v-if="favoritesOpen && !displayImages.length" class="gal-state-inline">打开图片预览，点星标即可收藏。</p>
        <GalleryGrid v-else ref="grid" :images="displayImages" :name="albumName" :density="density"
          :selecting="selecting" :selected="selected" @activate="onThumbClick" />
        <footer v-if="displayImages.length > 48" class="gal-end">
          <span>共 {{ displayImages.length }} 张</span>
          <button class="bbi-btn bbi-btn-sm" type="button" @click="setScrollTop(); albumHeading?.focus({ preventScroll: true })">回到开头</button>
        </footer>
      </div>
    </div>
  </section>
</template>

<style scoped>
.gal-page-head { align-items: center; }
.gal-find-legacy { margin-inline-start: auto; }
.gal-recovery-button {
  position: relative; isolation: isolate; min-height: 44px; padding: 0 11px;
  gap: 5px; border: 0; border-radius: var(--bbi-radius-pill); background: transparent; color: var(--bbi-ink-soft);
}
.gal-recovery-button::before {
  content: ''; position: absolute; z-index: -1; inset: 6px 0;
  border-radius: inherit; background: var(--bbi-surface-2);
}
.gal-recovery-button:not(:disabled):hover::before { background: var(--bbi-accent-soft); }
.gal-layout { display: grid; grid-template-columns: minmax(142px, 24%) minmax(0, 1fr); align-items: start; gap: 20px; }
.gal-layout.is-narrow { display: block; }
.gal-main { min-width: 0; }
.gal-roles {
  position: sticky; top: 0; min-width: 0; max-height: 60vh; max-height: 60dvh;
  overflow: auto; overscroll-behavior: contain; padding: 0 3px 6px;
}
.gal-roles-title { margin: 3px 0 8px; font-size: 15px; color: var(--bbi-ink); }
.gal-search { width: 100%; min-height: 36px; margin-bottom: 8px; }
.gal-role-list { display: grid; gap: 3px; }
.gal-role {
  display: flex; justify-content: space-between; align-items: center; gap: 6px; text-align: start; width: 100%;
  min-height: 36px; border: 1px solid transparent; border-radius: var(--bbi-radius-sm);
  background: transparent; color: var(--bbi-ink); padding: 6px 8px; font: inherit; font-size: 13px; cursor: pointer;
}
.gal-role > :first-child { overflow-wrap: anywhere; }
.gal-favorites > :first-child { display: inline-flex; align-items: center; gap: 5px; }
.gal-role:hover, .gal-role[aria-current] { background: var(--bbi-surface-2); }
.gal-role[aria-current] { border-color: var(--bbi-line-strong); color: var(--bbi-accent); font-weight: 600; }
.gal-role-count { flex: none; color: var(--bbi-ink-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.gal-roles-host { position: absolute; top: calc(100% + 5px); left: 0; right: 0; pointer-events: auto; }
.gal-roles.is-popover {
  position: static; background: var(--bbi-bg); border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius); box-shadow: var(--bbi-shadow); padding: 8px; max-height: 48vh; max-height: 48dvh;
}
.gal-album { margin-bottom: 10px; }
.gal-heading { color: var(--bbi-ink); margin: 0; font-size: 24px; line-height: 1.2; overflow-wrap: anywhere; }
.gal-count { margin: 4px 0 0; color: var(--bbi-ink-muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.gal-tools { position: sticky; top: 0; z-index: 2; padding-block: 2px 6px; margin-bottom: 4px; pointer-events: none; }
.gal-toolbar, .gal-actionbar, .gal-end, .gal-file-recovery { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.gal-toolbar, .gal-actionbar { background: var(--bbi-surface-2); pointer-events: auto; }
.gal-toolbar { gap: 2px; padding: 1px 4px; border-radius: var(--bbi-radius); }
.gal-tools.is-selecting .gal-toolbar { border-end-start-radius: 0; border-end-end-radius: 0; }
.gal-roles-trigger, .gal-select-toggle, .gal-preference {
  display: inline-flex; position: relative; align-items: center; justify-content: center; gap: 4px;
  min-height: 44px; min-width: 44px; padding: 0 8px; border: 0; border-radius: var(--bbi-radius-sm);
  background: transparent; color: var(--bbi-ink); font: inherit; font-size: 13px; white-space: nowrap;
}
.gal-pref-label, .gal-pref-arrow, .gal-role-arrow, .gal-density-icon { color: var(--bbi-ink-soft); }
.gal-density-icon { display: none; }
.gal-pref-label { font-size: 12px; }
.gal-preference { padding-inline-end: 0; }
.gal-pref-arrow { pointer-events: none; position: absolute; inset-inline-end: 5px; }
.gal-preference select {
  appearance: none; min-height: 44px; min-width: 44px; padding: 0 19px 0 0; border: 0;
  background: transparent; color: var(--bbi-ink); font: inherit; cursor: pointer;
}
.gal-preference select option { background: var(--bbi-surface); color: var(--bbi-ink); }
.gal-preference select:focus-visible, .gal-toolbar button:focus-visible { outline: 2px solid var(--bbi-accent); outline-offset: -2px; border-radius: var(--bbi-radius-sm); }
.gal-roles-trigger[aria-expanded="true"] { color: var(--bbi-accent); }
.gal-roles-trigger[aria-expanded="true"] .gal-role-arrow { transform: rotate(180deg); }
.gal-select-toggle { isolation: isolate; margin-inline-start: auto; font-weight: 600; }
.gal-select-toggle::before {
  content: ''; position: absolute; z-index: -1; inset: 5px 0;
  border-radius: var(--bbi-radius-pill); background: var(--bbi-accent-soft);
}
.gal-select-toggle[aria-pressed="true"]::before { box-shadow: inset 0 0 0 1px var(--bbi-accent); }
.gal-actionbar { padding: 0 8px 4px; border-radius: 0 0 var(--bbi-radius) var(--bbi-radius); }
.gal-actionbar-count { margin-inline-end: auto; color: var(--bbi-ink-soft); font-size: 13px; }
.gal-end { justify-content: center; padding: 12px 0 0; color: var(--bbi-ink-muted); font-size: 13px; }
.gal-file-recovery { margin: 0 0 14px; gap: 2px 10px; color: var(--bbi-ink-soft); font-size: 13px; }
.gal-file-recovery > span { flex: 1 1 23em; min-width: 0; overflow-wrap: anywhere; }
.gal-warn {
  margin: 0 0 12px; padding: 8px 12px; border-radius: var(--bbi-radius-sm);
  background: var(--bbi-warning-soft); color: var(--bbi-warning); font-size: 12px;
}
.gal-state { display: grid; place-items: center; gap: 9px; padding: 42px 12px; color: var(--bbi-ink-soft); text-align: center; }
.gal-state-title { margin: 0; color: var(--bbi-ink); font-weight: 600; }
.gal-state-hint, .gal-state-inline { margin: 4px 0; color: var(--bbi-ink-muted); font-size: 13px; }
.gal-spin { animation: gal-rotate 1s linear infinite; }
@keyframes gal-rotate { to { transform: rotate(1turn); } }
@media (max-width: 680px) {
  .gal-toolbar { gap: 0; }
  .gal-pref-label { display: none; }
  .gal-density-icon { display: block; }
  .gal-heading { font-size: 21px; }
  .gal-role, .gal-search { min-height: 44px; }
  .gal-roles-trigger, .gal-select-toggle { padding-inline: 6px; }
  .gal-actionbar button { min-height: 44px; }
}
@media (max-width: 360px) {
  .gal-preference { padding-inline-start: 3px; gap: 2px; }
  .gal-select-icon { display: none; }
}
@media (max-width: 340px) {
  .gal-role-arrow { display: none; }
}
@media (prefers-reduced-motion: reduce) { .gal-spin { animation: none; } }
</style>
