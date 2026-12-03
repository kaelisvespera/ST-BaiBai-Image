import { afterEach, expect, it, vi } from 'vitest';

import { render } from 'vue';
import { healSlots, hydrateAll, slotRegistry } from '@/floor/hydrate';
import type { STContext } from '@/st/context';

vi.mock('@/floor/Card.vue', () => ({ default: {} }));
vi.mock('vue', async importOriginal => ({ ...await importOriginal<typeof import('vue')>(), render: vi.fn() }));
afterEach(() => {
  slotRegistry.clear();
  vi.unstubAllGlobals();
});

it('only reads messages mounted by the host when reloading a long chat', () => {
  const reads: number[] = [];
  const chat = Array.from({ length: 2000 }, (_, id) => ({
    get mes() { reads.push(id); return 'plain text'; },
  }));
  const rows = [0, 1998, 1999].map(id => ({
    getAttribute: () => String(id),
  }));
  vi.stubGlobal('document', { querySelectorAll: () => rows });

  hydrateAll({ chat, getCurrentChatId: () => 'long chat' } as STContext);

  expect(reads).toEqual([0, 1998, 1999]);
});

it('mounts newly projected slots without a render event and releases discarded anchors', () => {
  const row = { isConnected: true, closest() { return this; }, getAttribute: () => '0' } as unknown as Element;
  const anchor = { isConnected: true, setAttribute: vi.fn(), shadowRoot: {} };
  Object.assign(anchor.shadowRoot, { host: anchor });
  const slots = [anchor];
  vi.stubGlobal('document', {
    getElementById: () => ({}),
    querySelector: () => slots.length ? { querySelectorAll: () => slots } : null,
  });
  const ctx = { chat: [{ mes: '<bbi_image>green field</bbi_image>' }], getCurrentChatId: () => 'a' };
  vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });

  healSlots(new Set([row]));
  expect(slotRegistry.size).toBe(1);
  expect(render).toHaveBeenCalledWith(expect.anything(), anchor.shadowRoot);

  slots.pop();
  anchor.isConnected = false;
  healSlots();
  expect(slotRegistry.size).toBe(0);
  expect(render).toHaveBeenCalledWith(null, anchor.shadowRoot);
});
