import { afterEach, expect, it, vi } from 'vitest';
import { hasActiveGenInSwipe } from '@/floor/genState';
import { readStore } from '@/floor/storage';
import { parseImageTagContent, parseImageTags, serializeImageTag } from '@/st/imageTagRegex';
import { commitSelectionTagsToFloor } from './runner';

vi.mock('@/floor/hydrate', () => ({ hydrateMessage: vi.fn() }));
vi.mock('@/floor/genState', () => ({ hasActiveGenInSwipe: vi.fn(() => false) }));

function install() {
  const bonus = serializeImageTag({
    tag: 'cover', characters: [], nl: '', negative: '', size: 'portrait',
    bonus: { presetId: 'example', category: 'editorial', title: 'Example' },
  });
  const mes = ['A short passage.', 'Another passage.', bonus].join('\n');
  const message = {
    mes, name: 'Char', is_user: false, is_system: false, swipes: [mes], swipe_id: 0,
    extra: { bbiImage: { 0: { hash: [{
      generationId: 'g1', path: '/user/files/old.png', prompt: bonus,
      seed: 1, slotSeq: 0, status: 'ready', createdAt: 11,
    }] } } },
  };
  const saveChat = vi.fn(async () => {});
  vi.stubGlobal('window', { SillyTavern: { getContext: () => ({
    chat: [message], getCurrentChatId: () => 'chat', saveChat, eventSource: {}, eventTypes: {},
  }) } });
  vi.stubGlobal('document', { querySelector: () => null });
  vi.stubGlobal('toastr', { success: vi.fn(), warning: vi.fn(), error: vi.fn() });
  return { message, saveChat, mes, bonus };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('inserts a selected story card before a bonus and moves its history in the same save', async () => {
  const { message, saveChat, bonus } = install();
  const content = parseImageTagContent('<bbi_image>story<size>portrait</size></bbi_image>');
  const result = await commitSelectionTagsToFloor({
    chatId: 'chat', floor: 0, swipeId: 0, selectedText: 'A short passage.',
    contents: [content], triggerGenerate: false,
  });
  expect(result).toBe(true);
  expect(saveChat).toHaveBeenCalledOnce();
  expect(parseImageTags(message.mes)).toEqual([serializeImageTag(content), bonus]);
  expect(readStore(message)?.[0].hash[0].slotSeq).toBe(1);
  expect(message.swipes[0]).toBe(message.mes);
});

it('preserves an in-flight generation and its history when inserting before it would change its slot', async () => {
  const { message, saveChat, mes } = install();
  vi.mocked(hasActiveGenInSwipe).mockReturnValueOnce(true);
  const result = await commitSelectionTagsToFloor({
    chatId: 'chat', floor: 0, swipeId: 0, selectedText: 'A short passage.',
    contents: [parseImageTagContent('<bbi_image>story</bbi_image>')], triggerGenerate: true,
  });
  expect(result).toBe(false);
  expect(message.mes).toBe(mes);
  expect(readStore(message)?.[0].hash[0].slotSeq).toBe(0);
  expect(saveChat).not.toHaveBeenCalled();
});
