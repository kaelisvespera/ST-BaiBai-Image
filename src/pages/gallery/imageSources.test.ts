import { describe, expect, it } from 'vitest';
import { promptHash } from '@/floor/storage';
import { collectImageSources } from './imageSources';

const folder = 'user/images/柏宝绘_甲/';
const oldFile = 'user/files/bbi_First-Chat_0_010a7b0d9e85f0-gm61jqu4x7b1a.png';
const image = (path: string, slotSeq?: number) => ({ path, slotSeq, status: 'ready' });
const extra = (bucket: object) => ({ bbiImage: { 0: bucket } });

describe('collectImageSources', () => {
  it('groups repeated images at one position across edited prompts, keeping identical prompts at another position separate', () => {
    const msg = { extra: extra({
      firstPrompt: [image('/' + folder + 'a.png', 0), image(folder + 'b.png', 1)],
      editedPrompt: [image(encodeURI('/' + folder + 'c.webp'), 0)],
    }) };
    const found = collectImageSources([msg], 'private character and chat', 12);
    const source = found.get(folder + 'a.png');
    expect(source).toBe(promptHash(JSON.stringify(['private character and chat', 12, 0, 0])));
    expect(source).toMatch(/^[a-f0-9]{14}$/);
    expect(found.get(folder + 'c.webp')).toBe(source);
    expect(found.get(folder + 'b.png')).not.toBe(source);
    expect(found.size).toBe(3);
  });

  it('keeps messages, chats and swipes distinct, including old entries without an explicit slot', () => {
    const sameSlot = (path: string) => ({ extra: extra({ hash: [{ path }] }) });
    const first = sameSlot(oldFile);
    const second = {
      ...sameSlot(folder + 'a.jpg'),
      swipe_info: [{}, { extra: { bbiImage: { 1: { hash: [image(folder + 'b.jpg', 0)] } } } }],
    };
    const archived = collectImageSources([first, second], 'chat A', 4);
    expect(archived.get(oldFile)).toBe(promptHash(JSON.stringify(['chat A', 4, 0, 0])));
    expect(new Set(archived.values()).size).toBe(3);
    expect(collectImageSources([second], 'chat A', 5).get(folder + 'a.jpg')).toBe(archived.get(folder + 'a.jpg'));
    expect(collectImageSources([first], 'chat B', 4).get(oldFile)).not.toBe(archived.get(oldFile));
  });

  it('uses current metadata before stale swipe snapshots when a generation moved within a message', () => {
    const path = folder + 'moved.png';
    const found = collectImageSources([{
      extra: extra({ newer: [image(path, 2)] }),
      swipe_info: [{ extra: extra({ old: [image(path, 0)] }) }],
    }], 'active');
    expect([...found]).toEqual([[path, promptHash(JSON.stringify(['active', 0, 0, 2]))]]);
  });

  it('only accepts ready entries in recognized local gallery locations and valid positions', () => {
    const found = collectImageSources([null, {
      extra: { bbiImage: { 0: {
        entries: [
          null, { status: 'error', path: folder + 'failed.png' }, image(folder + 'bad.png', -1),
          image(folder + 'fraction.png', 0.2), image('https://example.invalid/' + folder + 'other.png'),
          image('user/files/attachment.png'), image('user/images/Elsewhere/unrelated.png'),
          image('user/images/柏宝绘_画师串/preview.png'), image(folder + 'extra/nested.png'),
          image('user%2fimages%2f柏宝绘_甲%2fescaped.png'),
          image(folder + 'sidecar.json'), image(oldFile),
        ],
        broken: 'bad',
      }, noSwipe: { x: [image(folder + 'bad-swipe.png')] } } },
      swipe_info: [null, { extra: 'bad' }],
    }], 'active');
    expect([...found.keys()]).toEqual([oldFile]);
    expect(collectImageSources([{ extra: extra({ hash: [image(oldFile)] }) }], 'invalid page', -1).size).toBe(0);
  });
});
