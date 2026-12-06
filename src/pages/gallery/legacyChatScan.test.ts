import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanLegacyChats } from './legacyChatScan';

const headers = { 'X-CSRF-Token': 'fixture' };
const ctx = {
  characters: [{ name: 'Aria', avatar: 'Aria.alt.png' }],
  groups: [{ id: 'group', name: 'Team', chats: ['team-1', 'team-1'], chat_id: 'team-1' }],
  getRequestHeaders: () => headers,
};
const signal = () => new AbortController().signal;
const read = vi.fn();
const progress = vi.fn();

function server(reply: (path: string, payload: Record<string, unknown>) => unknown) {
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    expect(init.method).toBe('POST');
    expect(init.headers).toBe(headers);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return Response.json(reply(path, JSON.parse(String(init.body))));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function native(open: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('window', { __TAURITAVERN__: { api: { chat: { open } } } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('scanLegacyChats', () => {
  it('uses exact TT refs, keeps the native page cursor and visits every page and group once', async () => {
    const fetch = server(() => [
      { file_id: 'adventure', file_name: 'adventure.jsonl' },
      { file_name: 'adventure.jsonl' },
    ]);
    const newest = { messages: [{ mes: 'latest' }], startIndex: 1, cursor: { offset: 4 }, hasMoreBefore: true };
    const before = vi.fn().mockResolvedValue({ messages: [{ mes: 'old' }], startIndex: 0, hasMoreBefore: false });
    const tail = vi.fn().mockResolvedValueOnce(newest)
      .mockResolvedValueOnce({ messages: [{ mes: 'group' }], startIndex: 0, hasMoreBefore: false });
    const open = vi.fn(() => ({ history: { tail, before } }));
    native(open);

    await expect(scanLegacyChats(ctx, read, progress, signal())).resolves.toEqual({ failed: 0 });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(open.mock.calls).toEqual([
      [{ kind: 'character', characterId: 'Aria.alt', fileName: 'adventure' }],
      [{ kind: 'group', chatId: 'team-1' }],
    ]);
    expect(before).toHaveBeenCalledWith(newest, tail.mock.calls[0][0]);
    expect(read.mock.calls.map(call => call.slice(0, 2))).toEqual([
      [[{ mes: 'latest' }], 'Aria'], [[{ mes: 'old' }], 'Aria'], [[{ mes: 'group' }], 'Team'],
    ]);
    const positions = read.mock.calls.map(call => call[2]);
    expect(positions.map(position => position.startIndex)).toEqual([1, 0, 0]);
    expect(positions[0].scope).toBe(positions[1].scope);
    expect(positions[0].scope).not.toBe(positions[2].scope);
    expect(progress).toHaveBeenLastCalledWith(2, 2);
  });

  it('reads character and group files on ordinary ST and keeps both owners for identically named chats', async () => {
    const twoRoles = { ...ctx, characters: [...ctx.characters, { name: 'Bee', avatar: 'Bee.png' }] };
    const fetch = server((path, body) => {
      if (path === '/api/characters/chats') {
        expect(body.simple).toBe(true);
        return { 0: { file_name: 'same.jsonl' } };
      }
      if (path === '/api/chats/group/get') {
        expect(body.id).toBe('team-1');
        return [{ mes: 'group' }];
      }
      expect(path).toBe('/api/chats/get');
      expect(body.file_name).toBe('same');
      return [{ mes: body.avatar_url }];
    });
    await expect(scanLegacyChats(twoRoles, read, progress, signal())).resolves.toEqual({ failed: 0 });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(read.mock.calls.map(call => call.slice(0, 2))).toEqual([
      [[{ mes: 'Aria.alt.png' }], 'Aria'], [[{ mes: 'Bee.png' }], 'Bee'], [[{ mes: 'group' }], 'Team'],
    ]);
    expect(read.mock.calls.map(call => call[2].startIndex)).toEqual([0, 0, 0]);
    expect(new Set(read.mock.calls.map(call => call[2].scope)).size).toBe(3);
    expect(progress).toHaveBeenLastCalledWith(3, 3);
  });

  it('retains earlier results and continues when a character list or an individual chat fails', async () => {
    const twoRoles = { ...ctx, characters: [...ctx.characters, { name: 'Bee', avatar: 'Bee.png' }] };
    server((path, body) => {
      if (path === '/api/characters/chats') {
        if (body.avatar_url === 'Bee.png') throw Error('unavailable character list');
        return ['first.jsonl', 'unavailable.jsonl'];
      }
      if (body.file_name === 'unavailable') return { error: true };
      return [{ mes: path }];
    });
    await expect(scanLegacyChats(twoRoles, read, progress, signal())).resolves.toEqual({ failed: 2 });
    expect(read.mock.calls.map(call => call[1])).toEqual(['Aria', 'Team']);
    expect(progress).toHaveBeenLastCalledWith(3, 3);
  });

  it('stops a stalled native cursor and scans the next chat', async () => {
    server(() => [{ file_name: 'loop.jsonl' }]);
    const initial = { messages: ['tail'], cursor: { offset: 3 }, startIndex: 1, hasMoreBefore: true };
    const before = vi.fn().mockResolvedValue(initial);
    const tail = vi.fn().mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({ messages: ['group'], startIndex: 0, hasMoreBefore: false });
    native(vi.fn(() => ({ history: { tail, before } })));
    await expect(scanLegacyChats(ctx, read, progress, signal())).resolves.toEqual({ failed: 1 });
    expect(before).toHaveBeenCalledTimes(1);
    expect(read.mock.calls.map(call => call.slice(0, 2))).toEqual([[['tail'], 'Aria'], [['group'], 'Team']]);
  });

  it('discards a native page that completes after cancellation and never opens the next chat', async () => {
    const controller = new AbortController();
    server(() => [{ file_name: 'first.jsonl' }]);
    const tail = vi.fn(() => {
      controller.abort();
      return Promise.resolve({ messages: ['cancelled'], startIndex: 0, hasMoreBefore: false });
    });
    const open = vi.fn(() => ({ history: { tail, before: vi.fn() } }));
    native(open);
    await expect(scanLegacyChats(ctx, read, progress, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(open).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it('excludes a native page with a malformed position while scanning the remaining chats', async () => {
    server(() => ['first.jsonl']);
    const tail = vi.fn().mockResolvedValueOnce({ messages: ['bad'], startIndex: -1, hasMoreBefore: false })
      .mockResolvedValueOnce({ messages: ['ok'], startIndex: 0, hasMoreBefore: false });
    native(vi.fn(() => ({ history: { tail, before: vi.fn() } })));
    await expect(scanLegacyChats(ctx, read, progress, signal())).resolves.toEqual({ failed: 1 });
    expect(read.mock.calls.map(call => call[0])).toEqual([['ok']]);
  });
});
