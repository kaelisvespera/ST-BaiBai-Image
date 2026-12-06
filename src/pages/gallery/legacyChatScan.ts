import type { STContext } from '@/st/context';

type ScanContext = Pick<STContext, 'characters' | 'groups' | 'getRequestHeaders'>;
type OnMessages = (messages: unknown[], owner: string, page: { scope: string; startIndex: number }) => void;
type ChatRef = { kind: 'character'; characterId: string; fileName: string } | { kind: 'group'; chatId: string };
type Chat = { ref: ChatRef; owner: string; avatar?: string };

interface Page {
  messages: unknown[];
  startIndex: number;
  hasMoreBefore: boolean;
  cursor?: unknown;
}

interface History {
  tail(options: { limit: number }): Promise<Page>;
  before(page: Page, options: { limit: number }): Promise<Page>;
}

interface HostWindow extends Window {
  __TAURITAVERN__?: { api?: { chat?: { open(ref: ChatRef): { history?: History } } } };
}

async function post(ctx: ScanContext, path: string, body: object, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const response = await fetch(path, {
    method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify(body), signal,
  });
  if (!response.ok) throw new Error('Chat request failed: ' + response.status);
  const data: unknown = await response.json();
  signal.throwIfAborted();
  if (!data || typeof data !== 'object' || ('error' in data && data.error)) throw new Error('Invalid chat response');
  return data;
}

function listedFileName(entry: unknown): string {
  if (typeof entry === 'string') return entry.replace(/\.jsonl$/, '');
  if (!entry || typeof entry !== 'object') return '';
  if ('file_id' in entry && typeof entry.file_id === 'string' && entry.file_id) return entry.file_id;
  return 'file_name' in entry && typeof entry.file_name === 'string' ? entry.file_name.replace(/\.jsonl$/, '') : '';
}

async function scanChat(ctx: ScanContext, { ref, owner, avatar }: Chat, onMessages: OnMessages, signal: AbortSignal) {
  signal.throwIfAborted();
  const scope = JSON.stringify(ref);
  const native = typeof window === 'undefined' ? undefined : (window as HostWindow).__TAURITAVERN__?.api?.chat;
  const history = native?.open?.(ref)?.history;
  if (history?.tail && history.before) {
    const options = { limit: 128 };
    let page = await history.tail(options);
    for (;;) {
      signal.throwIfAborted();
      if (!Array.isArray(page.messages) || !Number.isSafeInteger(page.startIndex) || page.startIndex < 0) {
        throw new Error('Invalid chat page');
      }
      if (page.messages.length) onMessages(page.messages, owner, { scope, startIndex: page.startIndex });
      if (!page.hasMoreBefore) return;
      signal.throwIfAborted();
      const previous = await history.before(page, options);
      signal.throwIfAborted();
      if (previous.startIndex >= page.startIndex && (previous.messages.length || previous.hasMoreBefore)) {
        throw new Error('Chat history did not advance');
      }
      page = previous;
    }
  }
  const messages = ref.kind === 'group'
    ? await post(ctx, '/api/chats/group/get', { id: ref.chatId }, signal)
    : await post(ctx, '/api/chats/get', { ch_name: owner, avatar_url: avatar, file_name: ref.fileName }, signal);
  if (!Array.isArray(messages)) throw new Error('Invalid chat messages');
  if (messages.length) onMessages(messages, owner, { scope, startIndex: 0 });
}

/** Read stored chats without switching the active conversation or retaining their message bodies. */
export async function scanLegacyChats(
  ctx: ScanContext,
  onMessages: OnMessages,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<{ failed: number }> {
  signal.throwIfAborted();
  const chats: Chat[] = [];
  let failed = 0;
  const avatars = new Set<string>();
  for (const character of ctx.characters ?? []) {
    const avatar = character?.avatar;
    if (!avatar || avatars.has(avatar)) continue;
    avatars.add(avatar);
    const characterId = avatar.replace(/\.png$/i, '');
    const owner = character.name || characterId;
    try {
      const listing = await post(ctx, '/api/characters/chats', { avatar_url: avatar, ch_name: owner, simple: true }, signal);
      // Ordinary ST may return an object keyed by index. TT returns an array.
      const names = new Set(Object.values(listing as object).map(listedFileName).filter(Boolean));
      for (const fileName of names) chats.push({ ref: { kind: 'character', characterId, fileName }, owner, avatar });
    } catch {
      signal.throwIfAborted();
      failed++;
    }
  }
  const seenGroups = new Set<string>();
  for (const group of ctx.groups ?? []) {
    const ids = Array.isArray(group.chats) ? group.chats : [];
    // Old ST groups used their group id as the only chat id.
    const current = group.chat_id ?? (group.chats == null ? group.id : undefined);
    for (const id of [...ids, current]) {
      if (typeof id !== 'string' && typeof id !== 'number') continue;
      const chatId = String(id).replace(/\.jsonl$/, '');
      if (!chatId || seenGroups.has(chatId)) continue;
      seenGroups.add(chatId);
      chats.push({ ref: { kind: 'group', chatId }, owner: group.name || String(group.id) });
    }
  }

  onProgress(0, chats.length);
  let done = 0;
  for (const chat of chats) {
    try {
      await scanChat(ctx, chat, onMessages, signal);
    } catch {
      signal.throwIfAborted();
      failed++;
    }
    onProgress(++done, chats.length);
  }
  signal.throwIfAborted();
  return { failed };
}
