import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, type VNode } from 'vue';

import { openLightbox } from './lightbox';

vi.mock('vue', async importOriginal => ({ ...await importOriginal<typeof import('vue')>(), render: vi.fn() }));
vi.mock('./Lightbox.vue', () => ({ default: { name: 'Lightbox' } }));

function displayed() {
  return (vi.mocked(render).mock.lastCall?.[0] as VNode).props!;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('document', {
    getElementById: () => ({ shadowRoot: { appendChild: vi.fn() } }),
    createElement: () => ({ remove: vi.fn() }),
  });
});

describe('图库大图序列', () => {
  it('仅加载访问过的当前图，取消旧请求，最后返回展示中的原始路径', async () => {
    const getImage = vi.fn((i: number) => ({
      key: 'user/files/image-' + i, src: '/image-' + i, filename: i + '.jpg',
      loadPrompt: (signal: AbortSignal) => new Promise<string>(resolve => { requests.push({ signal, resolve }); }),
    }));
    const requests: Array<{ signal: AbortSignal; resolve: (value: string) => void }> = [];
    const onClose = vi.fn();
    openLightbox({ src: '/image-0', sequence: { initialIndex: 2, length: 1200, getImage, onClose } });
    expect(getImage.mock.calls).toEqual([[2]]);
    expect(displayed()).toMatchObject({ src: '/image-2', position: 3, total: 1200 });
    displayed().onMove(1);
    expect(requests[0].signal.aborted).toBe(true);
    expect(getImage.mock.calls).toEqual([[2], [3]]);
    requests[1].resolve('current');
    await Promise.resolve();
    requests[0].resolve('late');
    await Promise.resolve();
    expect(displayed()).toMatchObject({ src: '/image-3', filename: '3.jpg', prompt: 'current' });
    displayed().onClose();
    expect(requests[1].signal.aborted).toBe(true);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('user/files/image-3');
  });

  it('等待确认时锁住当前图，取消和失败保持位置，再次成功后顺次前移、退一张、删空关闭', async () => {
    const getImage = vi.fn((i: number) => ({ key: 'folder/' + i, src: '/' + i }));
    const onClose = vi.fn();
    let resolve!: (value: boolean) => void;
    const onDelete = vi.fn((key: string) => new Promise<boolean>(done => { resolve = done; }));
    openLightbox({ src: '/1', sequence: { length: 3, initialIndex: 1, getImage, onDelete, onClose } });
    const deleting = displayed().onDelete();
    displayed().onMove(1);
    displayed().onClose();
    await displayed().onDelete();
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('folder/1');
    expect(displayed()).toMatchObject({ deletable: true, deleting: true, src: '/1', position: 2, total: 3 });
    expect(onClose).not.toHaveBeenCalled();
    resolve(false);
    await deleting;
    expect(displayed()).toMatchObject({ deleting: false, position: 2, total: 3 });
    onDelete.mockRejectedValueOnce(Error('删除失败'));
    await displayed().onDelete();
    expect(displayed()).toMatchObject({ src: '/1', position: 2, total: 3 });
    onDelete.mockResolvedValue(true);
    await displayed().onDelete();
    expect(displayed()).toMatchObject({ src: '/2', position: 2, total: 2 });
    await displayed().onDelete();
    expect(displayed()).toMatchObject({ src: '/0', position: 1, total: 1 });
    await displayed().onDelete();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('');
    expect(vi.mocked(render).mock.lastCall?.[0]).toBe(null);
    expect(getImage.mock.calls).toEqual([[1], [2], [0]]);
  });

  it('旧灯箱的删除稍后结束时不会改写新打开的预览', async () => {
    let resolve!: (value: boolean) => void;
    const onDelete = () => new Promise<boolean>(done => { resolve = done; });
    openLightbox({ src: '/old', sequence: { length: 2, initialIndex: 0, getImage: () => ({ key: 'old', src: '/old' }), onDelete } });
    const pending = displayed().onDelete();
    openLightbox({ src: '/new' });
    resolve(true);
    await pending;
    expect(displayed().src).toBe('/new');
  });

  it('两端不回绕，旧式楼层调用保留下载、提示词和删除回调', () => {
    const getImage = vi.fn(() => ({ key: 'first', src: '/first', prompt: 'p' }));
    openLightbox({ src: '/first', sequence: { length: 1, initialIndex: 0, getImage } });
    displayed().onMove(-1);
    displayed().onMove(1);
    expect(getImage).toHaveBeenCalledTimes(1);
    const onDelete = vi.fn();
    openLightbox({ src: '/floor.jpg', filename: 'old.jpg', prompt: 'old', onDelete });
    expect(displayed()).toMatchObject({ src: '/floor.jpg', filename: 'old.jpg', prompt: 'old', deletable: true });
    displayed().onDelete();
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
