import { promptHash } from '@/floor/storage';
import { randomUuid } from '@/randomUuid';
import type { STContext } from '@/st/context';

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
  tail: Promise<unknown>;
}

const accountKey = 'bbi.legacyGallery.namespace';
const storeName = 'images';
const accountIndexes = new Map<string, Index>();
const sessionIndexes = new WeakMap<object, Index>();

function newIndex(namespace?: string): Index {
  return { namespace, persistent: false, rows: new Map(), tail: Promise.resolve() };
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

function openDatabase(namespace: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('bbi.legacyGallery.' + namespace, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'key' });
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
  database: IDBDatabase, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => () => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, mode);
    tx.onabort = tx.onerror = () => reject(tx.error);
    const result = operation(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(result());
  });
}

// 本页串行提交读写，跨标签页增删交由 IndexedDB 单条键事务合并。
function withIndex<T>(
  ctx: STContext, persistent: (db: IDBDatabase) => Promise<void | LegacyImage[]>, local: (index: Index) => T,
): Promise<T> {
  const index = indexFor(ctx);
  const next = index.tail.then(async () => {
    if (index.namespace) {
      try {
        index.database ??= openDatabase(index.namespace);
        const saved = await persistent(await index.database);
        if (saved) {
          index.rows.clear();
          for (const row of saved) index.rows.set(row.key, row);
        }
        index.persistent = true;
      } catch {
        // 保留成功读取的数据与随后的会话修改，不用后续磁盘读取覆盖它们。
        void index.database?.then(db => db.close(), () => {});
        index.namespace = undefined;
        index.persistent = false;
      }
    }
    return local(index);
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
  return withIndex(ctx, db => transact(db, 'readonly', store => {
    const request = store.getAll();
    return () => {
      const clean: LegacyImage[] = [];
      for (const value of request.result) {
        const image = storedImage(value);
        if (image) clean.push(image);
      }
      return clean;
    };
  }), index => Array.from(index.rows.values(), row => ({ ...row })));
}

export function saveLegacyImages(ctx: STContext, rows: LegacyImage[]): Promise<void> {
  const clean: LegacyImage[] = [];
  for (const row of rows) {
    const image = storedImage(row);
    if (image) clean.push(image);
  }
  return withIndex(ctx, db => transact(db, 'readwrite', store => {
    for (const image of clean) store.put(image);
    return () => {};
  }), index => { for (const image of clean) index.rows.set(image.key, image); });
}

export function removeLegacyImages(ctx: STContext, keys: string[]): Promise<void> {
  const clean = keys.filter(isLegacyImagePath).map(key => key.replace(/^\//, ''));
  return withIndex(ctx, db => transact(db, 'readwrite', store => {
    for (const key of clean) store.delete(key);
    return () => {};
  }), index => { for (const key of clean) index.rows.delete(key); });
}
