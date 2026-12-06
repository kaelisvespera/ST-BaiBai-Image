import { promptHash } from '@/floor/storage';
import { randomUuid } from '@/randomUuid';
import type { STContext } from '@/st/context';
import { ARTIST_PREVIEW_FOLDER } from '@/st/images';

export interface LegacyImage {
  key: string;
  name: string;
  prompt: string;
  seed: number | null;
  createdAt: number;
}

// 0.1.0 用清洗过的 chatId，0.1.12 起改用角色名哈希，其余命名段保持一致。
const legacyPath = /^\/?user\/files\/bbi_[a-zA-Z0-9_-]+_\d+_[0-9a-f]{14}-g[a-z0-9]+\.(?:png|jpe?g|webp|gif|apng|avif|bmp|jxl)$/;

export function isLegacyImagePath(path: string): boolean {
  return typeof path === 'string' && legacyPath.test(path);
}

export function isGallerySourcePath(key: unknown): key is string {
  if (typeof key !== 'string' || key.startsWith('/') || /[\\?\u0000-\u001f\u007f]|%(?:2f|5c)/i.test(key)) return false;
  if (isLegacyImagePath(key)) return true;
  const parts = key.split('/');
  return parts.length === 4 && parts[0] === 'user' && parts[1] === 'images' &&
    parts[2].startsWith('柏宝绘_') && parts[2] !== ARTIST_PREVIEW_FOLDER &&
    /^.+\.(?:png|jpe?g|webp|gif|apng|avif|bmp|jxl)$/i.test(parts[3]);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function toImage(path: unknown, name: string, value: Record<string, unknown>): LegacyImage | undefined {
  if (typeof path !== 'string' || !isLegacyImagePath(path)) return;
  return {
    key: path.replace(/^\//, ''),
    name,
    prompt: typeof value.prompt === 'string' ? value.prompt : '',
    seed: typeof value.seed === 'number' && Number.isFinite(value.seed) ? value.seed : null,
    createdAt: typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) ? value.createdAt : 0,
  };
}

export function collectLegacyImages(messages: readonly unknown[], owner: string): LegacyImage[] {
  const images = new Map<string, LegacyImage>();
  const chatOwner = owner.trim();
  const speakerPrefixes = new Map<string, string>();
  function matchesSpeaker(key: string, speaker: string): boolean {
    if (!speaker) return false;
    let prefix = speakerPrefixes.get(speaker);
    if (!prefix) {
      prefix = 'user/files/bbi_' + promptHash(speaker) + '_';
      speakerPrefixes.set(speaker, prefix);
    }
    return key.startsWith(prefix);
  }

  function collect(extra: unknown, speaker: string) {
    if (!record(extra) || !record(extra.bbiImage)) return;
    for (const bucket of Object.values(extra.bbiImage)) {
      if (!record(bucket)) continue;
      for (const entries of Object.values(bucket)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (!record(entry) || (entry.status != null && entry.status !== 'ready')) continue;
          const image = toImage(entry.path, chatOwner || speaker || '未命名角色', entry);
          if (!image) continue;
          const previous = images.get(image.key);
          if (speaker !== chatOwner && matchesSpeaker(image.key, speaker)) image.name = speaker;
          else if (previous && matchesSpeaker(image.key, previous.name)) image.name = previous.name;
          if (previous) {
            image.prompt ||= previous.prompt;
            image.seed ??= previous.seed;
            image.createdAt ||= previous.createdAt;
          }
          images.set(image.key, image);
        }
      }
    }
  }

  for (const message of messages) {
    if (!record(message)) continue;
    const speaker = typeof message.name === 'string' ? message.name.trim() : '';
    if (Array.isArray(message.swipe_info)) {
      for (const snapshot of message.swipe_info) {
        if (record(snapshot)) collect(snapshot.extra, speaker);
      }
    }
    collect(message.extra, speaker);
  }
  return [...images.values()];
}

interface AccountStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface Index {
  namespace?: string;
  database?: Promise<IDBDatabase>;
  persistent: boolean;
  rows: Map<string, LegacyImage>;
  sources: Map<string, string>;
  memoryOnly: Set<StoreName>;
  tail: Promise<unknown>;
}

const accountKey = 'bbi.legacyGallery.namespace';
type StoreName = 'images' | 'sources';
const accountIndexes = new Map<string, Index>();
const sessionIndexes = new WeakMap<object, Index>();

function newIndex(namespace?: string): Index {
  return { namespace, persistent: false, rows: new Map(), sources: new Map(), memoryOnly: new Set(), tail: Promise.resolve() };
}

function indexFor(ctx: STContext): Index {
  const storage = (ctx as STContext & { accountStorage?: AccountStorage }).accountStorage;
  if (storage) {
    try {
      let id = storage.getItem(accountKey);
      if (!id) {
        id = randomUuid();
        storage.setItem(accountKey, id);
      }
      if (/^[a-f\d-]{36}$/i.test(id)) {
        let index = accountIndexes.get(id);
        if (!index) accountIndexes.set(id, index = newIndex(id));
        return index;
      }
    } catch { /* 旧宿主或账号设置不可写，降级为会话内索引。 */ }
  }
  const identity = storage || ctx.extensionSettings || ctx;
  let index = sessionIndexes.get(identity);
  if (!index) sessionIndexes.set(identity, index = newIndex());
  return index;
}

export function galleryAccountIdentity(ctx: STContext): object {
  return indexFor(ctx);
}

function openDatabase(namespace: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('bbi.legacyGallery.' + namespace, 2);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of ['images', 'sources']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'key' });
      }
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('旧图库索引被占用'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) { database.close(); return; }
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

function transact<T>(
  database: IDBDatabase, storeName: StoreName, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => () => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, mode);
    tx.onabort = tx.onerror = () => reject(tx.error);
    try {
      const result = operation(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(result());
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

// 同一账号串行提交。一个仓库写满后只在该仓库降级，另一个仍可访问已有数据。
function withIndex<T, V>(
  ctx: STContext, storeName: StoreName, mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => () => V, local: (index: Index, saved: V | undefined) => T,
): Promise<T> {
  const index = indexFor(ctx);
  const next = index.tail.then(async () => {
    let saved: V | undefined;
    if (index.namespace && !index.memoryOnly.has(storeName)) {
      try {
        index.database ??= openDatabase(index.namespace);
        saved = await transact(await index.database, storeName, mode, operation);
        if (storeName === 'images') index.persistent = true;
      } catch {
        // 保留成功读取的数据与随后的会话修改，不用后续磁盘读取覆盖它们。
        index.memoryOnly.add(storeName);
        if (storeName === 'images') index.persistent = false;
      }
    }
    return local(index, saved);
  });
  index.tail = next.catch(() => {});
  return next;
}

export function legacyIndexIsPersistent(ctx: STContext): boolean {
  return indexFor(ctx).persistent;
}

function storedImage(value: unknown): LegacyImage | undefined {
  if (!record(value) || typeof value.name !== 'string' || !value.name.trim() ||
      typeof value.prompt !== 'string' || typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) ||
      (value.seed !== null && (typeof value.seed !== 'number' || !Number.isFinite(value.seed)))) return;
  return toImage(value.key, value.name.trim(), value);
}

export function readLegacyIndex(ctx: STContext): Promise<LegacyImage[]> {
  return withIndex(ctx, 'images', 'readonly', store => {
    const request = store.getAll();
    return () => {
      const clean: LegacyImage[] = [];
      for (const value of request.result) {
        const image = storedImage(value);
        if (image) clean.push(image);
      }
      return clean;
    };
  }, (index, saved) => {
    if (saved) index.rows = new Map(saved.map(row => [row.key, row]));
    return Array.from(index.rows.values(), row => ({ ...row }));
  });
}

export function saveLegacyImages(ctx: STContext, rows: LegacyImage[]): Promise<void> {
  const clean: LegacyImage[] = [];
  for (const row of rows) {
    const image = storedImage(row);
    if (image) clean.push(image);
  }
  return withIndex(ctx, 'images', 'readwrite', store => {
    for (const image of clean) store.put(image);
    return () => {};
  }, index => { for (const image of clean) index.rows.set(image.key, image); });
}

export function removeLegacyImages(ctx: STContext, keys: string[]): Promise<void> {
  const clean = keys.filter(isLegacyImagePath).map(key => key.replace(/^\//, ''));
  return withIndex(ctx, 'images', 'readwrite', store => {
    for (const key of clean) store.delete(key);
    return () => {};
  }, index => { for (const key of clean) index.rows.delete(key); });
}

function addSource(sources: Map<string, string>, key: unknown, source: unknown): void {
  if (isGallerySourcePath(key) && typeof source === 'string' && /^[a-f\d]{14}$/.test(source)) sources.set(key, source);
}

export function readGallerySources(ctx: STContext): Promise<Map<string, string>> {
  return withIndex(ctx, 'sources', 'readonly', store => {
    const request = store.getAll();
    return () => request.result;
  }, (index, saved) => {
    if (saved) {
      const clean = new Map<string, string>();
      for (const row of saved) if (record(row)) addSource(clean, row.key, row.source);
      index.sources = clean;
    }
    return new Map(index.sources);
  });
}

/** 调用方合并已核实的归属后，原子替换当前账号的整份快照。 */
export function saveGallerySources(ctx: STContext, sources: ReadonlyMap<string, string>): Promise<void> {
  const clean = new Map<string, string>();
  for (const [key, source] of sources) addSource(clean, key, source);
  return withIndex(ctx, 'sources', 'readwrite', store => {
    store.clear();
    for (const [key, source] of clean) store.put({ key, source });
    return () => {};
  }, index => { index.sources = clean; });
}
