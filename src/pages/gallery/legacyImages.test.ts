import { afterEach, describe, expect, it, vi } from 'vitest';

import type { STContext } from '@/st/context';
import {
  collectLegacyImages, isLegacyImagePath, legacyIndexIsPersistent,
  readLegacyIndex, removeLegacyImages, saveLegacyImages, readGallerySources, saveGallerySources,
} from './legacyImages';

const first = 'user/files/bbi_Chat-2024_11_0_010a7b0d9e85f0-gm61jqu4x7b1a.png';
const second = 'user/files/bbi_001a2356abcd67_1_00abc123456def-gm61jrd945n0r.jpg';
const row = { key: first, name: '角色', prompt: '<bbi_image>lake</bbi_image>', seed: 0, createdAt: 1234 };
const extra = (entries: unknown[]) => ({ bbiImage: { 0: { '010a7b0d9e85f0': entries } } });
const entry = { path: '/' + first, prompt: row.prompt, seed: 0, status: 'ready', createdAt: 1234 };

afterEach(() => vi.unstubAllGlobals());

describe('旧版柏宝绘楼层图片', () => {
  it('合并楼层及切换回复保存的图片，按文件去重，并优先使用当前聊天归属', () => {
    const rows = collectLegacyImages([{
      name: '用户',
      extra: extra([entry]),
      swipe_info: [
        { extra: extra([{ path: first, status: 'ready' }]) },
        { extra: extra([{ ...entry, path: second, seed: 42 }]) },
      ],
    }], '角色');
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(row);
    expect(rows).toContainEqual({ ...row, key: second, seed: 42 });
    expect(collectLegacyImages([{ name: '楼层作者', extra: extra([entry]) }], '')[0]?.name).toBe('楼层作者');
  });

  it('0.1.12 角色哈希确认发言人归属，其余旧群聊记录保留群名', () => {
    // 0.1.12 的 imageFileName('Alice', ...) 使用角色名的 cyrb53 哈希。
    const alice = second.replace('001a2356abcd67', '08d113c149d30c');
    const messages = [{ name: 'Alice', extra: extra([{ ...entry, path: alice }, entry]) }];
    const images = collectLegacyImages(messages, '冒险团');
    expect(images.find(image => image.key === alice)?.name).toBe('Alice');
    expect(images.find(image => image.key === first)?.name).toBe('冒险团');
  });

  it('仅接受插件生成的本地平铺图片，跳过损坏、错误和无关记录', () => {
    const invalid = [
      'https://example.test/' + first, '/' + '/' + first,
      first.replace('files/', 'files/../files/'), first.replace('files/', 'files/%2f'),
      first.replace('.png', '.html'), first + '?size=1', first + '\n',
      'user/files/profile.png', first.replace('user/files', 'user/images/角色'),
    ];
    for (const path of invalid) expect(isLegacyImagePath(path)).toBe(false);
    expect(isLegacyImagePath('/' + first)).toBe(true);
    expect(collectLegacyImages([null, { extra: { bbiImage: { 1: null, 2: { a: {} } } } },
      { extra: extra([null, ...invalid.map(path => ({ ...entry, path })), { ...entry, status: 'error' }]) },
    ], '角色')).toEqual([]);
  });
});

describe('图库来源索引', () => {
  const modern = 'user/images/柏宝绘_角色 A/frame.png';
  const sourceA = '010a7b0d9e85f0';
  const sourceB = '00abc123456def';

  it('替换本账号的整份来源快照，返回独立 Map，并保留原有旧图记录', async () => {
    const ctx = { extensionSettings: {} } as STContext;
    const other = { extensionSettings: {} } as STContext;
    await saveLegacyImages(ctx, [row]);
    await saveGallerySources(ctx, new Map([[first, sourceA], [modern, sourceB]]));
    (await readGallerySources(ctx)).clear();
    expect(await readGallerySources({ ...ctx })).toEqual(new Map([[first, sourceA], [modern, sourceB]]));
    expect(await readGallerySources(other)).toEqual(new Map());
    await saveGallerySources(ctx, new Map([[modern, sourceA]]));
    expect(await readGallerySources(ctx)).toEqual(new Map([[modern, sourceA]]));
    await saveGallerySources(ctx, new Map());
    expect(await readGallerySources(ctx)).toEqual(new Map());
    expect(await readLegacyIndex(ctx)).toEqual([row]);
  });

  it('只接受柏宝绘图片的规范键及不含聊天原文的固定长度哈希', async () => {
    const ctx = { extensionSettings: {} } as STContext;
    const invalid = [
      '/' + modern, modern + '?v=1', modern.replace('角色 A', '角色%2Fa'),
      modern.replace('角色 A', '画师串'), modern.replace('frame.png', '../frame.png'),
      modern.replace('柏宝绘_角色 A', '别的目录'), modern.replace('.png', '.json'),
      'https://example.test/' + modern, 'user/files/other.png', '/' + first,
    ];
    const sources = new Map(invalid.map(key => [key, sourceA]));
    sources.set(first, '').set(second, 'private chat name').set(modern, sourceB);
    await saveGallerySources(ctx, sources);
    expect(await readGallerySources(ctx)).toEqual(new Map([[modern, sourceB]]));
  });
});

describe('旧图库本地索引', () => {
  it('无账号存储时在当前会话增量更新、删除并隔离不同上下文', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const ctx = { extensionSettings: {} } as STContext;
    const other = { extensionSettings: {} } as STContext;
    await saveLegacyImages(ctx, [row, { ...row, key: second }]);
    await saveLegacyImages({ ...ctx }, [{ ...row, prompt: '换词' }]);
    expect(await readLegacyIndex(ctx)).toHaveLength(2);
    expect(await readLegacyIndex(other)).toEqual([]);
    await removeLegacyImages(ctx, [second]);
    expect(await readLegacyIndex(ctx)).toEqual([{ ...row, prompt: '换词' }]);
    expect(legacyIndexIsPersistent(ctx)).toBe(false);
  });

  it('数据库打开失败时保住本次结果，账号存储只写隔离标识', async () => {
    vi.stubGlobal('indexedDB', { open() { throw new Error('unavailable'); } });
    const storage = new Map<string, string>();
    const ctx = { accountStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    } } as unknown as STContext;
    await saveLegacyImages(ctx, [row]);
    expect(await readLegacyIndex({ ...ctx })).toEqual([row]);
    expect(legacyIndexIsPersistent(ctx)).toBe(false);
    expect(Array.from(storage.values())).toEqual([expect.stringMatching(/^[a-f0-9-]{36}$/i)]);
  });
});
