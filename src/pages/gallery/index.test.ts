import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as Vue from 'vue';
import { createRenderer, nextTick, ssrContextKey } from 'vue';
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc';
import Gallery from './index.vue';
import { getContext, type STContext } from '@/st/context';
import { readLegacyIndex } from './legacyImages';
import { listUserImageFolders, listUserImages, probeUserImage } from '@/st/images';
import { deleteImageFileOnly, promptHash, sidecarPathFor } from '@/floor/storage';
import { isImageMissing, resetMissingImages } from '@/floor/missingImages';
import { galleryFileRevision } from '@/floor/galleryRevision';
import { openLightbox } from '@/floor/lightbox';
import { confirmDialog } from '@/components/confirm';
import { settings, toggleFavoriteImage } from '@/state/settings';

declare const toastr: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

// The browser probe uses the real virtual grid. Expose its component contract to the Node renderer.
vi.mock('./GalleryGrid.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({
    props: ['images', 'name', 'density', 'selecting', 'selected'],
    emits: ['activate'],
    setup(props, { emit, expose }) {
      expose({ getAnchor: () => null, restoreAnchor: async () => false, focusImage: async () => true });
      return () => h('ul', { class: 'gal-grid' }, props.images.map((item: { key: string; src: string }) =>
        h('button', {
          class: 'gal-thumb', 'data-image-key': item.key,
          'aria-pressed': props.selecting ? props.selected.has(item.key) : undefined,
          onClick: () => emit('activate', item),
        }, [h('img', { src: item.src })]),
      ));
    },
  }) };
});

vi.mock('@/components/Icon.vue', () => ({ default: () => null }));
vi.mock('@/components/confirm', () => ({ confirmDialog: vi.fn() }));
vi.mock('@/floor/lightbox', () => ({ openLightbox: vi.fn() }));
vi.mock('@/floor/storage', async importOriginal => ({
  ...(await importOriginal<typeof import('@/floor/storage')>()),
  sidecarPathFor: vi.fn(),
  deleteImageFileOnly: vi.fn(),
}));
vi.mock('@/st/context', () => ({ getContext: vi.fn() }));
vi.mock('@/st/images', () => ({
  ARTIST_PREVIEW_FOLDER: 'artist-previews',
  listUserImageFolders: vi.fn(),
  listUserImages: vi.fn(),
  probeUserImage: vi.fn(),
}));
vi.mock('vue', async importOriginal => {
  const vue = await importOriginal<typeof import('vue')>();
  // Keep Vue's real rendering and events; CSS transitions and native input listeners need a browser.
  return { ...vue, Transition: vue.BaseTransition, vModelText: {} };
});

// Vitest's Node pipeline supplies SSR output; compile the same template for client-side node checks.
const { descriptor } = parse(readFileSync(new URL('./index.vue', import.meta.url), 'utf8'));
const template = compileTemplate({
  source: descriptor.template!.content,
  filename: 'index.vue',
  id: 'gallery-test',
  compilerOptions: {
    mode: 'function',
    hoistStatic: false, // Keep static <option> elements inspectable in the in-memory renderer.
    bindingMetadata: compileScript(descriptor, { id: 'gallery-test' }).bindings,
  },
});
if (template.errors.length) throw new Error(template.errors.join('\n'));
const ClientGallery = { ...Gallery, render: new Function('Vue', template.code)(Vue) };

interface TestNode {
  type: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
  closest: () => null;
}

function node(type: string, text = ''): TestNode {
  return { type, text, props: {}, children: [], parent: null, closest: () => null };
}

function remove(child: TestNode): void {
  if (!child.parent) return;
  child.parent.children.splice(child.parent.children.indexOf(child), 1);
  child.parent = null;
}

function insert(child: TestNode, parent: TestNode, anchor?: TestNode | null): void {
  remove(child);
  parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, child);
  child.parent = parent;
}

// A small in-memory host lets the existing Node test suite count actual Vue-rendered nodes.
const renderer = createRenderer<TestNode, TestNode>({
  createElement: type => node(type),
  createText: text => node('#text', text),
  createComment: text => node('#comment', text),
  setText: (target, text) => { target.text = text; },
  setElementText: (target, text) => { target.text = text; target.children = []; },
  patchProp: (target, key, _previous, value) => { target.props[key] = value; },
  querySelector: () => null,
  parentNode: target => target.parent,
  nextSibling: target => {
    const siblings = target.parent?.children ?? [];
    return siblings[siblings.indexOf(target) + 1] ?? null;
  },
  insert,
  remove,
  insertStaticContent: (content, parent, anchor) => {
    const target = node('#static', content);
    insert(target, parent, anchor);
    return [target, target];
  },
});

function find(root: TestNode, selector: string): TestNode[] {
  const matches = selector.startsWith('.')
    ? String(root.props.class ?? '').split(' ').includes(selector.slice(1))
    : root.type === selector;
  return [...(matches ? [root] : []), ...root.children.flatMap(child => find(child, selector))];
}

/** \u6587\u672c\u5185\u5bb9\uff08\u542b\u5168\u90e8\u540e\u4ee3\uff09\u3002\u63d2\u503c\u4f1a\u5404\u81ea\u6210\u4e00\u4e2a #text \u8282\u70b9\uff0c\u9010\u5c42\u62fc\u8d77\u6765\u624d\u770b\u5f97\u5230\u6574\u53e5\u3002 */
function text(target: TestNode): string {
  return target.text + target.children.map(text).join('');
}

/** \u6392\u7a7a\u5fae\u4efb\u52a1 + \u4e00\u4e2a\u5b8f\u4efb\u52a1\uff1a\u7ec4\u4ef6\u91cc await \u8fc7\u7f51\u7edc\u7684\u90a3\u4e9b\u5206\u652f\u8981\u7b49\u5b83\u624d\u843d\u5230 DOM \u4e0a\u3002 */
async function flush(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
  await nextTick();
}

async function click(target: TestNode): Promise<void> {
  (target.props.onClick as () => void)();
  await nextTick();
}

async function change(target: TestNode, value: string): Promise<void> {
  (target.props.onChange as (event: object) => void)({ target: { value } });
  await nextTick();
}

function roles(root: TestNode): TestNode[] {
  return find(root, '.gal-role').filter(button => String(button.props['data-folder']).startsWith(prefix));
}

function roleCounts(root: TestNode): number[] {
  return roles(root).map(button => Number.parseInt(text(find(button, '.gal-role-count')[0]), 10));
}

async function openRole(root: TestNode, folder: string): Promise<void> {
  const button = find(root, '.gal-role').find(button => button.props['data-folder'] === folder);
  if (!button) throw Error('Role not found: ' + folder);
  await click(button);
}


const prefix = '\u67cf\u5b9d\u7ed8_';
const alpha = `${prefix}Alpha`;
const beta = `${prefix}Beta`;
/** 删除调用要的是归一化 key（解码、无前导斜杠），与组件 image.key、markImagesMissing 同一口径；<img> 用的编码 src 是另一回事（见 imageSrc）。 */
const keyOf = (folder: string, file: string) => `user/images/${folder}/${file}`;
let ctx: STContext;
let stored: Map<string, string>;
let app: ReturnType<typeof renderer.createApp> | undefined;

async function mount(): Promise<TestNode> {
  app?.unmount();
  const root = node('root');
  app = renderer.createApp(ClientGallery);
  app.provide(ssrContextKey, {});
  app.mount(root);
  await flush();
  return root;
}

beforeEach(() => {
  settings.favoriteImages = [];
  ctx = { chat: [], name2: 'Alpha', extensionSettings: {}, getCurrentChatId: () => 'Alpha chat', getRequestHeaders: () => ({}) } as unknown as STContext;
  vi.mocked(getContext).mockReturnValue(ctx);
  stored = new Map();
  resetMissingImages();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  vi.stubGlobal('toastr', { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() });
  vi.mocked(listUserImageFolders).mockResolvedValue([alpha, beta]);
  vi.mocked(listUserImages).mockImplementation(async folder =>
    Array.from({ length: folder === alpha ? 53 : 5 }, (_, i) => `image-${i}.png`),
  );
  vi.mocked(deleteImageFileOnly).mockResolvedValue(undefined);
  vi.mocked(confirmDialog).mockResolvedValue(true);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('continuous gallery albums', () => {
  it('limits simultaneous folder requests and keeps the other groups if one fails', async () => {
    const folders = Array.from({ length: 24 }, (_, i) => prefix + i);
    vi.mocked(listUserImageFolders).mockResolvedValue(folders);
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(listUserImages).mockImplementation(async folder => {
      peak = Math.max(peak, ++active);
      await pending;
      active--;
      if (folder === folders[0]) throw new Error('directory unavailable');
      return ['sample.png'];
    });
    const root = await mount();
    expect(peak).toBe(6);
    release();
    await flush();
    expect(roles(root)).toHaveLength(23);
    expect(find(root, '.gal-thumb')).toHaveLength(23);
    expect(text(root)).toContain('1 个角色目录读取失败');
  });

  it('opens all photos by default, ignoring the retired expansion and collapse preferences', async () => {
    stored.set('bbi.ui.galleryExpanded.v1', JSON.stringify([beta]));
    stored.set('bbi.ui.galleryCollapsed.v1', JSON.stringify([alpha]));
    const root = await mount();
    expect(text(find(root, '.gal-heading')[0])).toBe('全部图片');
    expect(text(find(root, '.gal-count')[0])).toContain('58 张');
    expect(find(root, '.gal-thumb')).toHaveLength(58);
    expect(find(root, '.gal-sort')[0].props.value).toBe('new');
    expect(find(root, '.gal-density')[0].props.value).toBe('standard');
    expect(find(root, '.gal-more')).toHaveLength(0);
    expect(find(root, '.gal-fold-trigger')).toHaveLength(0);
  });

  it('can change sorting and size when preferences cannot be saved', async () => {
    vi.stubGlobal('localStorage', {
      getItem() { throw Error('unavailable'); },
      setItem() { throw Error('unavailable'); },
    });
    const root = await mount();
    await change(find(root, '.gal-sort')[0], 'old');
    await change(find(root, '.gal-density')[0], 'compact');
    expect(find(root, '.gal-sort')[0].props.value).toBe('old');
    expect(find(root, '.gal-density')[0].props.value).toBe('compact');
    expect(find(root, '.gal-thumb')).toHaveLength(58);
  });

  it('searches role names, switches albums, and leaves the complete album accessible', async () => {
    const root = await mount();
    (find(root, '.gal-search')[0].props['onUpdate:modelValue'] as (query: string) => void)('BeTA');
    await nextTick();
    expect(roles(root).map(button => button.props['data-folder'])).toEqual([beta]);
    expect(find(root, '.gal-thumb')).toHaveLength(58);
    await openRole(root, beta);
    expect(text(find(root, '.gal-heading')[0])).toBe('Beta');
    expect(find(root, '.gal-thumb')).toHaveLength(5);
    await openRole(root, '');
    expect(find(root, '.gal-thumb')).toHaveLength(58);
    expect(listUserImages).toHaveBeenCalledTimes(2);
    expect(probeUserImage).not.toHaveBeenCalled();
  });

  it('sorts parseable generation timestamps across folders without requesting image metadata', async () => {
    const makeFile = (time: number) => 'bbi_1234567890abcd_0_0123456789abcd-g' + time.toString(36) + 'abcd.png';
    const early = makeFile(1700000000000);
    const late = makeFile(1710000000000);
    vi.mocked(listUserImages).mockImplementation(async folder => folder === alpha ? [early, 'unknown.png'] : [late]);
    const root = await mount();
    const keys = () => find(root, '.gal-thumb').map(button => button.props['data-image-key']);
    expect(keys()).toEqual([keyOf(beta, late), keyOf(alpha, early), keyOf(alpha, 'unknown.png')]);
    await change(find(root, '.gal-sort')[0], 'old');
    expect(keys()).toEqual([keyOf(alpha, early), keyOf(beta, late), keyOf(alpha, 'unknown.png')]);
    await change(find(root, '.gal-density')[0], 'large');
    const reopened = await mount();
    expect(find(reopened, '.gal-sort')[0].props.value).toBe('old');
    expect(find(reopened, '.gal-density')[0].props.value).toBe('large');
    expect(probeUserImage).not.toHaveBeenCalled();
  });

  it.each([
    ['source', 'old'], ['source-new', 'new'], ['old', 'old'], ['new', 'new'],
  ])('opens with %s mapped to the %s priority', async (saved, direction) => {
    stored.set('bbi.ui.gallerySort.v1', saved);
    const root = await mount();
    const sort = find(root, '.gal-sort')[0];
    expect(sort.props.value).toBe(direction);
    expect(find(sort, 'optgroup')).toHaveLength(0);
    expect(find(sort, 'option').map(option => [option.props.value, text(option)])).toEqual([
      ['new', '最新优先'], ['old', '最早优先'],
    ]);
  });

  it('groups images from an archived chat as soon as its local index is ready', async () => {
    const files = [0, 1, 2].map(i => 'bbi_1234567890abcd_0_0123456789abcd-g' + (1700000000000 + i).toString(36) + 'abcd.png');
    const [a, b, c] = files.map(file => keyOf(alpha, file));
    let finishIndex!: (index: Map<string, string>) => void;
    const pending = new Promise<Map<string, string>>(resolve => { finishIndex = resolve; });
    vi.spyOn(await import('./legacyImages'), 'readGallerySources').mockReturnValue(pending);
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue(files);
    const root = await mount();
    const keys = () => find(root, '.gal-thumb').map(button => button.props['data-image-key']);
    expect(keys()).toEqual([c, b, a]);
    finishIndex(new Map([[a, 'archived-slot'], [c, 'archived-slot']]));
    await flush();
    expect(keys()).toEqual([b, a, c]);
    await change(find(root, '.gal-sort')[0], 'old');
    expect(keys()).toEqual([a, c, b]);
    expect(listUserImages).toHaveBeenCalledOnce();
  });

  it('sorts groups by their first image, keeps rerolls after the original and reuses the sources of an unchanged chat', async () => {
    const readCurrent = vi.spyOn(await import('./imageSources'), 'collectImageSources');
    const readArchived = vi.spyOn(await import('./legacyImages'), 'readGallerySources');
    const initialPrompt = '<bbi_image><tag>blue lantern</tag></bbi_image>';
    const editedPrompt = '<bbi_image><tag>green lantern</tag></bbi_image>';
    function record(offset: number, slotSeq: number, prompt: string) {
      const createdAt = 1700000000000 + offset;
      const generationId = 'g' + createdAt.toString(36) + 'abcd';
      const file = 'bbi_1234567890abcd_0_' + promptHash(prompt) + '-' + generationId + '.png';
      return { file, path: keyOf(alpha, file), generationId, slotSeq, createdAt, prompt, seed: offset, status: 'ready' };
    }
    const a = record(1, 0, initialPrompt);
    const b = record(2, 1, initialPrompt);
    const c = record(3, 0, editedPrompt);
    const undated = { ...b, file: 'undated.png', path: keyOf(alpha, 'undated.png'), createdAt: 0 };
    const unknown = keyOf(alpha, 'unlinked.png');
    ctx.getCurrentChatId = () => 'lantern-story';
    ctx.characterId = 0;
    ctx.characters = [{ name: 'Alpha', avatar: 'Alpha.png' }];
    ctx.chat = [{
      name: 'Alpha', mes: editedPrompt + initialPrompt, is_user: false, is_system: false,
      send_date: '2026-12-06T08:00:00.000Z', swipe_id: 0,
      extra: { bbiImage: { 0: { [promptHash(initialPrompt)]: [a, b, undated], [promptHash(editedPrompt)]: [c] } } },
    }];
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue([b.file, a.file, c.file, 'unlinked.png', undated.file]);
    const root = await mount();
    const keys = () => find(root, '.gal-thumb').map(button => button.props['data-image-key']);
    const sort = find(root, '.gal-sort')[0];
    expect(sort.props.value).toBe('new');
    expect(keys()).toEqual([b.path, undated.path, a.path, c.path, unknown]);
    await change(sort, 'old');
    expect(keys()).toEqual([a.path, c.path, b.path, undated.path, unknown]);
    await click(find(root, '.gal-thumb')[1]);
    const sequence = vi.mocked(openLightbox).mock.calls[0][0].sequence!;
    expect(sequence.initialIndex).toBe(1);
    expect(Array.from({ length: sequence.length }, (_, index) => sequence.getImage(index).key)).toEqual(keys());
    expect(find(root, '.gal-count').map(text).join('')).toContain('5 张');
    [a, b, c].forEach(image => toggleFavoriteImage(image.path));
    await openRole(root, 'favorites');
    expect(keys()).toEqual([a.path, c.path, b.path]);
    toggleFavoriteImage(a.path);
    await nextTick();
    expect(keys()).toEqual([c.path, b.path]);
    await change(sort, 'new');
    expect(keys()).toEqual([b.path, c.path]);
    expect(readCurrent).toHaveBeenCalledOnce();
    expect(readArchived).toHaveBeenCalledOnce();
    expect(listUserImages).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    expect(sidecarPathFor).not.toHaveBeenCalled();
    const reopened = await mount();
    expect(find(reopened, '.gal-thumb').map(button => button.props['data-image-key']))
      .toEqual([b.path, undated.path, a.path, c.path, unknown]);
    expect(readCurrent).toHaveBeenCalledOnce();
    expect(readArchived).toHaveBeenCalledOnce();
    expect(listUserImageFolders).toHaveBeenCalledOnce();
    expect(listUserImages).toHaveBeenCalledOnce();
  });

  it('opens an image immediately and only reads a sidecar when the displayed image asks for its prompt', async () => {
    const fetch = vi.fn(async () => Response.json({ prompt: 'paper lantern', seed: 38 }));
    vi.stubGlobal('fetch', fetch);
    vi.mocked(sidecarPathFor).mockImplementation(key => '/' + key + '.json');
    const root = await mount();
    await click(find(root, '.gal-thumb')[1]);
    const sequence = vi.mocked(openLightbox).mock.calls[0][0].sequence!;
    expect(sequence.length).toBe(58);
    expect(sequence.initialIndex).toBe(1);
    const image = sequence.getImage(1);
    expect(image.key).toBe(keyOf(alpha, 'image-1.png'));
    expect(fetch).not.toHaveBeenCalled();
    expect(sidecarPathFor).not.toHaveBeenCalled();
    expect(await image.loadPrompt!(new AbortController().signal)).toMatch(/paper lantern[\s\S]*Seed: 38/);
    expect(fetch).toHaveBeenCalledOnce();
    expect(probeUserImage).not.toHaveBeenCalled();
  });
});

describe('session gallery cache', () => {
  it('shares an unfinished directory read between consecutive opens', async () => {
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    let resolveFiles!: (files: string[]) => void;
    vi.mocked(listUserImages).mockReturnValue(new Promise(resolve => { resolveFiles = resolve; }));
    await mount();
    const reopened = await mount();
    resolveFiles(['shared.png']);
    await flush();
    expect(find(reopened, '.gal-thumb').map(button => button.props['data-image-key'])).toEqual([keyOf(alpha, 'shared.png')]);
    expect(listUserImageFolders).toHaveBeenCalledOnce();
    expect(listUserImages).toHaveBeenCalledOnce();
  });

  it('shows the previous directory while refreshing an expired listing', async () => {
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue(['previous.png']);
    await mount();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000);
    let resolveFiles!: (files: string[]) => void;
    vi.mocked(listUserImages).mockReturnValue(new Promise(resolve => { resolveFiles = resolve; }));
    const reopened = await mount();
    const keys = () => find(reopened, '.gal-thumb').map(button => button.props['data-image-key']);
    expect(keys()).toEqual([keyOf(alpha, 'previous.png')]);
    await click(find(reopened, '.gal-thumb')[0]);
    expect(vi.mocked(openLightbox).mock.calls[0][0].sequence!.getImage(0).key).toBe(keyOf(alpha, 'previous.png'));
    resolveFiles(['current.png']);
    await flush();
    expect(keys()).toEqual([keyOf(alpha, 'current.png')]);
    expect(listUserImages).toHaveBeenCalledTimes(2);
  });

  it('refreshes a modified directory on the next visit and reuses the new listing afterwards', async () => {
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue(['one.png']);
    await mount();
    app!.unmount();
    app = undefined;
    vi.mocked(listUserImages).mockResolvedValue(['one.png', 'two.png']);
    galleryFileRevision.value++;
    const updated = await mount();
    expect(find(updated, '.gal-thumb')).toHaveLength(2);
    const reopened = await mount();
    expect(find(reopened, '.gal-thumb')).toHaveLength(2);
    expect(listUserImages).toHaveBeenCalledTimes(2);
  });

  it('keeps the directory listing separate when the account changes', async () => {
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue(['first-account.png']);
    await mount();
    ctx = { ...ctx, extensionSettings: {}, chat: [] };
    vi.mocked(getContext).mockReturnValue(ctx);
    vi.mocked(listUserImages).mockResolvedValue(['other-account.png']);
    const other = await mount();
    expect(find(other, '.gal-thumb').map(button => button.props['data-image-key'])).toEqual([keyOf(alpha, 'other-account.png')]);
    expect(listUserImages).toHaveBeenCalledTimes(2);
  });
});

describe('gallery multi-select delete', () => {
  async function selectMode(): Promise<TestNode> {
    const root = await mount();
    await openRole(root, alpha);
    await click(find(root, '.gal-select-toggle')[0]);
    return root;
  }

  it('selects thumbnails without opening the viewer and clears selection when leaving the album', async () => {
    const root = await selectMode();
    await click(find(root, '.gal-thumb')[1]);
    expect(openLightbox).not.toHaveBeenCalled();
    expect(find(root, '.gal-thumb')[1].props['aria-pressed']).toBe(true);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('1 张');
    await openRole(root, beta);
    expect(find(root, '.gal-actionbar')).toHaveLength(0);
    await click(find(root, '.gal-select-toggle')[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('0 张');
  });

  it('deletes only picked images and their sidecars and updates visible counts in place', async () => {
    const root = await selectMode();
    await click(find(root, '.gal-thumb')[0]);
    await click(find(root, '.gal-thumb')[2]);
    await click(find(root, '.gal-delete')[0]);
    await flush();
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(vi.mocked(deleteImageFileOnly).mock.calls.map(call => call[0])).toEqual([
      keyOf(alpha, 'image-0.png'), keyOf(alpha, 'image-2.png'),
    ]);
    expect(listUserImages).toHaveBeenCalledTimes(2);
    expect(roleCounts(root)).toEqual([51, 5]);
    expect(isImageMissing(keyOf(alpha, 'image-0.png'))).toBe(true);
    expect(isImageMissing(keyOf(alpha, 'image-1.png'))).toBe(false);
    expect(find(root, '.gal-actionbar')).toHaveLength(0);
    const reopened = await mount();
    expect(roleCounts(reopened)).toEqual([51, 5]);
    expect(listUserImages).toHaveBeenCalledTimes(2);
  });

  it('selects all images from the current album and returns to all images after deleting an entire role', async () => {
    const root = await selectMode();
    await click(find(root, '.gal-select-album')[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('53 张');
    await click(find(root, '.gal-delete')[0]);
    await flush();
    expect(deleteImageFileOnly).toHaveBeenCalledTimes(53);
    expect(roleCounts(root)).toEqual([5]);
    expect(text(find(root, '.gal-heading')[0])).toBe('全部图片');
    expect(text(find(root, '.gal-count')[0])).toContain('5 张');
  });

  it('keeps files and selection when the confirmation is declined', async () => {
    vi.mocked(confirmDialog).mockResolvedValue(false);
    const root = await selectMode();
    await click(find(root, '.gal-thumb')[0]);
    await click(find(root, '.gal-delete')[0]);
    await flush();
    expect(deleteImageFileOnly).not.toHaveBeenCalled();
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('1 张');
    expect(roleCounts(root)).toEqual([53, 5]);
  });

  it('retains failed deletions for retry, marking only successful deletions missing', async () => {
    vi.mocked(deleteImageFileOnly).mockImplementation(async key => {
      if (key.endsWith('image-1.png')) throw new Error('EBUSY');
    });
    const root = await selectMode();
    await click(find(root, '.gal-thumb')[0]);
    await click(find(root, '.gal-thumb')[1]);
    await click(find(root, '.gal-delete')[0]);
    await flush();
    expect(roleCounts(root)).toEqual([52, 5]);
    expect(isImageMissing(keyOf(alpha, 'image-0.png'))).toBe(true);
    expect(isImageMissing(keyOf(alpha, 'image-1.png'))).toBe(false);
    expect(find(root, '.gal-thumb')[0].props['aria-pressed']).toBe(true);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('1 张');
    expect(toastr.error).toHaveBeenCalledOnce();
    expect(toastr.success).not.toHaveBeenCalled();
  });

  it('clears selection on exit and selects every role in the all-images album', async () => {
    const root = await mount();
    await click(find(root, '.gal-select-toggle')[0]);
    await click(find(root, '.gal-select-album')[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('58 张');
    await click(find(root, '.gal-select-toggle')[0]);
    await click(find(root, '.gal-select-toggle')[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('0 张');
    expect(find(root, '.gal-thumb').every(button => button.props['aria-pressed'] === false)).toBe(true);
  });
});

it('opens collected images as an album and unstars a selection without deleting originals', async () => {
  const a = keyOf(alpha, 'image-0.png');
  const b = keyOf(beta, 'image-0.png');
  toggleFavoriteImage(a);
  toggleFavoriteImage(b);
  const root = await mount();
  await openRole(root, 'favorites');
  expect(new Set(find(root, '.gal-thumb').map(button => button.props['data-image-key']))).toEqual(new Set([a, b]));
  await click(find(root, '.gal-select-toggle')[0]);
  await click(find(root, '.gal-thumb').find(button => button.props['data-image-key'] === a)!);
  await click(find(root, '.gal-unfavorite')[0]);
  expect(settings.favoriteImages).toEqual([b]);
  expect(deleteImageFileOnly).not.toHaveBeenCalled();
  await openRole(root, '');
  await openRole(root, alpha);
  expect(find(root, '.gal-thumb').some(button => button.props['data-image-key'] === a)).toBe(true);
});

describe('browsing favorites by character', () => {
  const a1 = keyOf(alpha, 'image-0.png');
  const a2 = keyOf(alpha, 'image-1.png');
  const b = keyOf(beta, 'image-0.png');

  beforeEach(() => {
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha, beta, prefix + 'Gamma']);
    [a1, a2, b].forEach(key => toggleFavoriteImage(key));
  });

  it('shows counts for starred characters and limits the preview sequence to that character', async () => {
    const root = await mount();
    await openRole(root, 'favorites');
    expect(roles(root).map(button => button.props['data-folder'])).toEqual([alpha, beta]);
    expect(roleCounts(root)).toEqual([2, 1]);
    await openRole(root, alpha);
    const thumbs = find(root, '.gal-thumb');
    expect(new Set(thumbs.map(button => button.props['data-image-key']))).toEqual(new Set([a1, a2]));
    await click(thumbs[0]);
    const sequence = vi.mocked(openLightbox).mock.calls[0][0].sequence!;
    expect(sequence.length).toBe(2);
    expect([sequence.getImage(0).key, sequence.getImage(1).key]).toEqual(thumbs.map(button => button.props['data-image-key']));

    await openRole(root, 'favorites');
    expect(new Set(find(root, '.gal-thumb').map(button => button.props['data-image-key']))).toEqual(new Set([a1, a2, b]));
    await openRole(root, '');
    expect(roleCounts(root)).toEqual([53, 5, 5]);
    expect(find(root, '.gal-thumb')).toHaveLength(63);
    expect(listUserImageFolders).toHaveBeenCalledOnce();
    expect(listUserImages).toHaveBeenCalledTimes(3);
    expect(probeUserImage).not.toHaveBeenCalled();
  });

  it('selects only this character’s favorites and returns to all favorites when the character is empty', async () => {
    const root = await mount();
    await openRole(root, 'favorites');
    await openRole(root, alpha);
    await click(find(root, '.gal-select-toggle')[0]);
    await click(find(root, '.gal-select-album')[0]);
    expect(text(find(root, '.gal-actionbar-count')[0])).toContain('2 张');
    await click(find(root, '.gal-unfavorite')[0]);
    expect(settings.favoriteImages).toEqual([b]);
    expect(text(find(root, '.gal-heading')[0])).toBe('已收藏');
    expect(roles(root).map(button => button.props['data-folder'])).toEqual([beta]);
    expect(find(root, '.gal-thumb').map(button => button.props['data-image-key'])).toEqual([b]);
    expect(deleteImageFileOnly).not.toHaveBeenCalled();
  });
});

describe('deleting the displayed gallery image', () => {
  async function showAlpha() {
    const root = await mount();
    await openRole(root, alpha);
    await click(find(root, '.gal-thumb')[0]);
    const sequence = vi.mocked(openLightbox).mock.calls[0][0].sequence!;
    return { root, sequence };
  }

  it('keeps the image in the album when the confirmation is cancelled or the file operation fails', async () => {
    const { root, sequence } = await showAlpha();
    const key = sequence.getImage(0).key;
    vi.mocked(confirmDialog).mockResolvedValueOnce(false);
    expect(await sequence.onDelete!(key)).toBe(false);
    expect(deleteImageFileOnly).not.toHaveBeenCalled();

    vi.mocked(deleteImageFileOnly).mockRejectedValueOnce(new Error('synthetic storage failure'));
    expect(await sequence.onDelete!(key)).toBe(false);
    expect(isImageMissing(key)).toBe(false);
    expect(roleCounts(root)).toEqual([53, 5]);
    expect(find(root, '.gal-thumb')[0].props['data-image-key']).toBe(key);

    expect(await sequence.onDelete!(key)).toBe(true);
    await flush();
    expect(isImageMissing(key)).toBe(true);
    expect(roleCounts(root)).toEqual([52, 5]);
    expect(deleteImageFileOnly).toHaveBeenCalledTimes(2);
    expect(listUserImages).toHaveBeenCalledTimes(2);
  });

  it('uses the displayed key after navigation and only deletes it once while the confirmation is pending', async () => {
    const { root, sequence } = await showAlpha();
    const next = sequence.getImage(2).key;
    let accept!: (value: boolean) => void;
    vi.mocked(confirmDialog).mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    const pending = sequence.onDelete!(next);
    expect(await sequence.onDelete!(next)).toBe(false);
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(deleteImageFileOnly).not.toHaveBeenCalled();
    accept(true);
    expect(await pending).toBe(true);
    await flush();
    expect(vi.mocked(deleteImageFileOnly).mock.calls.map(args => args[0])).toEqual([next]);
    expect(find(root, '.gal-thumb')[0].props['data-image-key']).toBe(sequence.getImage(0).key);
    expect(isImageMissing(next)).toBe(true);
  });
});


describe('legacy gallery from the user controls', () => {
  const file = 'bbi_First-Chat_0_0123456789abcd-g1abc.png';
  const key = 'user/files/' + file;

  function message(name = 'Alpha') {
    return {
      name, is_user: false, is_system: false, mes: 'synthetic message',
      extra: { bbiImage: { 0: { hash: [{
        path: '/' + key, status: 'ready', prompt: '<bbi_image><tag>blue heron</tag></bbi_image>',
        seed: 42, createdAt: 1234,
      }] } } },
    };
  }

  function host(files = new Set([key])) {
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      if (url === '/api/files/verify') {
        return Response.json(Object.fromEntries(body.urls.map((path: string) => [path, files.has(path)])));
      }
      if (url === '/api/files/delete') {
        files.delete(body.path);
        return new Response('', { status: 200 });
      }
      if (url === '/api/characters/chats') return Response.json([{ file_name: 'earlier.jsonl' }]);
      if (url === '/api/chats/get') return Response.json([message('Remote')]);
      throw new Error('Unexpected request to ' + url);
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  it('shows old and modern files with the same basename and previews the old prompt and seed directly', async () => {
    ctx.chat = [message()];
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue([file]);
    const fetch = host();
    const root = await mount();
    expect(roleCounts(root)).toEqual([2]);

    const thumbs = find(root, '.gal-thumb');
    const sources = thumbs.map(thumb => find(thumb, 'img')[0].props.src);
    expect(sources).toEqual(expect.arrayContaining(['/' + key, '/user/images/' + encodeURIComponent(alpha) + '/' + file]));
    fetch.mockClear();
    await click(thumbs[sources.indexOf('/' + key)]);
    await flush();
    const sequence = vi.mocked(openLightbox).mock.calls[0][0].sequence!;
    expect(sequence.getImage(sequence.initialIndex)).toEqual(expect.objectContaining({
      src: '/' + key, prompt: expect.stringMatching(/blue heron[\s\S]*Seed: 42/),
    }));
    expect(sidecarPathFor).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses the recovered character for a starred legacy file and updates the album after its star is removed', async () => {
    ctx.chat = [message()];
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue([file]);
    toggleFavoriteImage(key);
    const fetch = host();
    const root = await mount();
    fetch.mockClear();
    await openRole(root, 'favorites');
    expect(roleCounts(root)).toEqual([1]);
    await openRole(root, alpha);
    expect(find(root, '.gal-thumb').map(button => button.props['data-image-key'])).toEqual([key]);
    toggleFavoriteImage(key);
    await nextTick();
    expect(text(find(root, '.gal-heading')[0])).toBe('已收藏');
    expect(roles(root)).toHaveLength(0);
    expect(find(root, '.gal-thumb')).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('lets the user open modern images while old file verification is pending, then adds old images to the open group', async () => {
    ctx.chat = [message()];
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue(['modern.png']);
    let release!: (response: Response) => void;
    const verification = new Promise<Response>(resolve => { release = resolve; });
    const fetch = host();
    fetch.mockImplementationOnce(async () => verification);
    const root = await mount();
    try {
      expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/files/verify']);
      expect(roleCounts(root)).toEqual([1]);

      expect(find(root, 'img').map(img => img.props.src))
        .toEqual(['/user/images/' + encodeURIComponent(alpha) + '/modern.png']);
      await click(find(root, '.gal-thumb')[0]);
      expect(vi.mocked(openLightbox).mock.calls[0][0].sequence?.length).toBe(1);
    } finally {
      release(Response.json({ [key]: true }));
      await flush();
    }
    expect(roles(root)).toHaveLength(1);
    expect(roleCounts(root)).toEqual([2]);
    expect(find(root, 'img').map(img => img.props.src)).toContain('/' + key);
  });

  it('cancels a pending scan from the same button without issuing a second character listing', async () => {
    ctx.characters = [{ name: 'Remote', avatar: 'Remote.png' }];
    vi.mocked(listUserImageFolders).mockResolvedValue([]);
    const fetch = host();
    fetch.mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    const root = await mount();
    const button = find(root, '.gal-find-legacy')[0];
    await click(button);
    const actionLabel = () => [text(button), button.props.title, button.props['aria-label']].join(' ');
    expect(actionLabel()).toContain('取消');
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/characters/chats']);
    const [{ signal }] = fetch.mock.calls.map(call => call[1]);
    expect(signal!.aborted).toBe(false);
    await click(button);
    await flush();
    expect(signal!.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(actionLabel()).not.toContain('取消');
    expect(text(root)).toContain('已取消');
    expect(await readLegacyIndex(ctx)).toEqual([]);
  });

  it('looks up an inactive character only on demand and remembers that result when the gallery reopens', async () => {
    ctx.characters = [{ name: 'Remote', avatar: 'Remote.png' }];
    vi.mocked(listUserImageFolders).mockResolvedValue([]);
    const fetch = host();
    const root = await mount();
    expect(roles(root)).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    await click(find(root, '.gal-find-legacy')[0]);
    await flush();
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/characters/chats', '/api/chats/get', '/api/files/verify']);
    expect(roles(root).map(text).join('')).toContain('Remote');
    expect(roleCounts(root)).toEqual([1]);
    fetch.mockClear();
    const reopened = await mount();
    expect(roleCounts(reopened)).toEqual([1]);
    expect(fetch).not.toHaveBeenCalled();
    expect(listUserImageFolders).toHaveBeenCalledTimes(2); // Opening once, then an explicit scan.
  });

  it('checks legacy files discovered in a new chat without requesting the account’s directories again', async () => {
    const fetch = host();
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue(['modern.png']);
    await mount();
    ctx = { ...ctx, chat: [message('New')], name2: 'New', getCurrentChatId: () => 'new story' };
    vi.mocked(getContext).mockReturnValue(ctx);
    const changed = await mount();
    expect(find(changed, '.gal-thumb').map(button => button.props['data-image-key'])).toContain(key);
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/files/verify']);
    await mount();
    expect(fetch).toHaveBeenCalledOnce();
    expect(listUserImageFolders).toHaveBeenCalledOnce();
    expect(listUserImages).toHaveBeenCalledOnce();
  });

  it('recovers an existing original file without any surviving chat and finds it on the next visit', async () => {
    ctx.name2 = '';
    vi.mocked(listUserImageFolders).mockResolvedValue([]);
    const fetch = host();
    const root = await mount();
    await click(find(root, '.gal-find-legacy')[0]);
    await flush();
    const input = Object.assign(find(root, '.gal-legacy-input')[0], {
      click: vi.fn(), files: [new File(['synthetic png'], file, { type: 'image/png' })], value: file,
    });
    const picker = find(root, 'button').find(button => text(button).includes('从原图找回'))!;
    await click(picker);
    expect(input.click).toHaveBeenCalledOnce();
    const selectFiles = input.props.onChange as (event: object) => void;
    selectFiles({ target: input, currentTarget: input });
    await flush();
    expect(fetch.mock.calls.length).toBeGreaterThan(0);
    expect(fetch.mock.calls.every(call => call[0] === '/api/files/verify')).toBe(true);
    expect((await readLegacyIndex(ctx)).map(row => row.key)).toEqual([key]);
    fetch.mockClear();
    const reopened = await mount();
    expect(find(reopened, 'img').map(img => img.props.src)).toEqual(['/' + key]);
    expect(fetch).not.toHaveBeenCalled();
    expect(listUserImageFolders).toHaveBeenCalledTimes(2);
  });

  it('prunes a file confirmed missing after it was previously indexed, preserving the modern gallery', async () => {
    const files = new Set([key]);
    host(files);
    ctx.chat = [message()];
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue(['modern.png']);
    const root = await mount();
    expect(roleCounts(root)).toEqual([2]);
    expect((await readLegacyIndex(ctx)).map(row => row.key)).toEqual([key]);
    files.delete(key);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000);
    const reloaded = await mount();
    expect(roleCounts(reloaded)).toEqual([1]);
    expect(await readLegacyIndex(ctx)).toEqual([]);

    expect(find(reloaded, 'img')[0].props.src).toContain('modern.png');
  });

  it('deletes the old copy through files/delete, removes its index entry and leaves the same-named modern image selectable', async () => {
    const fetch = host();
    ctx.chat = [message()];
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue([file]);
    const root = await mount();
    await click(find(root, '.gal-select-toggle')[0]);

    const oldThumb = find(root, '.gal-thumb').find(thumb => find(thumb, 'img')[0].props.src === '/' + key)!;
    await click(oldThumb);
    fetch.mockClear();
    await click(find(root, '.gal-delete')[0]);
    await flush();
    expect(fetch.mock.calls.map(([path, request]) => [path, JSON.parse(String(request.body))]))
      .toEqual([['/api/files/delete', { path: key }]]);
    expect(deleteImageFileOnly).not.toHaveBeenCalled();
    expect(await readLegacyIndex(ctx)).toEqual([]);
    expect(isImageMissing(key)).toBe(true);
    expect(roleCounts(root)).toEqual([1]);
    expect(find(root, 'img')[0].props.src).toContain('/user/images/');
    fetch.mockClear();
    const reopened = await mount();
    expect(roleCounts(reopened)).toEqual([1]);
    expect(fetch).not.toHaveBeenCalled();
    expect(listUserImages).toHaveBeenCalledOnce();
  });

  it('removes a previewed legacy file from its index without deleting the modern file of the same name', async () => {
    const fetch = host();
    ctx.chat = [message()];
    vi.mocked(listUserImageFolders).mockResolvedValue([alpha]);
    vi.mocked(listUserImages).mockResolvedValue([file]);
    const root = await mount();
    const original = find(root, '.gal-thumb').find(thumb => thumb.props['data-image-key'] === key)!;
    await click(original);
    const sequence = vi.mocked(openLightbox).mock.calls[0][0].sequence!;
    fetch.mockClear();
    expect(await sequence.onDelete!(key)).toBe(true);
    await flush();
    expect(fetch.mock.calls.map(([url, options]) => [url, JSON.parse(String(options.body))]))
      .toEqual([['/api/files/delete', { path: key }]]);
    expect(deleteImageFileOnly).not.toHaveBeenCalled();
    expect(await readLegacyIndex(ctx)).toEqual([]);
    expect(find(root, '.gal-thumb').map(thumb => thumb.props['data-image-key'])).toEqual([keyOf(alpha, file)]);
  });
});
