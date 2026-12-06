import { getContext, type STContext, type STMessage } from '@/st/context';

function findMessage(floor: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#chat .mes[mesid="${floor}"]`);
}

function activeEditor(floor: number): HTMLTextAreaElement | null {
  return findMessage(floor)?.querySelector<HTMLTextAreaElement>('#curEditTextarea') ?? null;
}

export function currentSwipeId(message: STMessage): number | null {
  if (!Array.isArray(message.swipes)) return null;
  return typeof message.swipe_id === 'number' ? message.swipe_id : 0;
}

async function emitMessageEvent(context: STContext, event: string | undefined, floor: number): Promise<void> {
  if (event && context.eventSource.emit) await context.eventSource.emit(event, floor);
}

async function refreshRenderedMessage(context: STContext, message: STMessage, floor: number, isCurrent: () => boolean): Promise<void> {
  if (!findMessage(floor)) return;
  if (typeof context.updateMessageBlock === 'function') {
    try {
      await context.updateMessageBlock(floor, message);
      return;
    } catch {
      // 局部刷新失败时再退回整段聊天重载。
    }
  }
  if (isCurrent() && !activeEditor(floor)) await context.reloadCurrentChat?.();
}

export type ApplyMessageResult =
  | 'saved'
  | 'chat-changed'
  | 'floor-changed'
  | 'swipe-changed'
  | 'build-failed'
  | 'unavailable';

export interface MessageExtraUpdate {
  key: string;
  /** undefined = 删除该键。 */
  value: unknown;
}

/**
 * 要随正文一起写的 extra 键。可以是固定的一条,也可以是函数:后者在 buildNext **之后**、
 * 基于此刻的消息现算,适合「写什么取决于 buildNext 算出了什么」的场景(选段插入要按
 * 新旧 seq 对应关系平移图片存储,对应关系只有 buildNext 知道)。
 */
export type MessageExtraUpdates = MessageExtraUpdateInput;

/** extra 的值随聊天存成 JSON。TT 切 swipe 时会深拷贝 extra，按键和值核对仍可撤销。 */
function writeExtra(message: STMessage, updates: MessageExtraUpdate[]) {
  const before = message.extra;
  const hadExtra = Object.hasOwn(message, 'extra');
  const next = { ...before };
  const expected = new Map<string, string | undefined>();
  for (const { key, value } of updates) {
    if (value === undefined) delete next[key];
    else next[key] = value;
    expected.set(key, JSON.stringify(value));
  }
  message.extra = next;

  return (target: Pick<STMessage, 'extra'>) => {
    const extra = target.extra;
    if (!extra) return;
    for (const [key, written] of expected) {
      if (Object.hasOwn(extra, key) !== (written !== undefined) || JSON.stringify(extra[key]) !== written) continue;
      if (before && Object.hasOwn(before, key)) extra[key] = before[key];
      else delete extra[key];
    }
    if (!before && !Object.keys(extra).length) {
      if (hadExtra) target.extra = before;
      else delete target.extra;
    }
  };
}

/**
 * 判断槽位里的消息还是不是请求开始时那一条。
 *
 * 不用对象引用比对:别的插件改正文时常整体替换消息对象(chat[i] = {...chat[i], mes})，
 * 引用比对会把这种「同一条消息、只是换了个壳」误判成楼层变化,连带整次分析作废。
 * send_date 在消息创建时定死、编辑不变,配 name 足以认人;删楼导致索引平移时
 * send_date 必然不同,该拦的照样拦住。旧消息没有 send_date 时退回引用比对。
 */
export function isSameMessage(message: STMessage, expected: STMessage): boolean {
  if (message === expected) return true;
  if (!expected.send_date) return false;
  return message.send_date === expected.send_date && message.name === expected.name;
}

/**
 * 以 compare-and-swap 方式修改消息正文和 extra 键。
 *
 * 身份检查(聊天 / 消息 / swipe)一致才落盘;正文内容本身**不**参与比对——正文由
 * buildNext 基于「落盘那一刻的真实正文」现算,别的插件在分析期间做的修改因此得以保留，
 * 而不是被请求开始时的旧快照覆盖。buildNext 返回 null 表示它认为这次不该写。
 * 保存失败时同时回滚正文与 extra，避免留下半写状态。
 */
export type MessageExtraUpdateInput =
  | MessageExtraUpdate
  | MessageExtraUpdate[]
  | ((message: STMessage, nextText: string) => MessageExtraUpdate | MessageExtraUpdate[] | undefined);

export async function applyMessageText(
  floor: number,
  buildNext: (currentText: string) => string | null,
  expectedChatId: string,
  expectedSwipeId: number | null,
  expectedMessage?: STMessage,
  extraUpdate?: MessageExtraUpdateInput,
): Promise<ApplyMessageResult> {
  const context = getContext();
  if (!context?.saveChat) return 'unavailable';
  if (context.getCurrentChatId?.() !== expectedChatId) return 'chat-changed';

  const message = context.chat?.[floor];
  if (!message) return 'unavailable';
  if (expectedMessage && !isSameMessage(message, expectedMessage)) return 'floor-changed';
  if (currentSwipeId(message) !== expectedSwipeId) return 'swipe-changed';

  // 编辑框开着时它才是正文的活口径(用户改了还没确认),落盘基底以它为准
  const editor = activeEditor(floor);
  const draft = editor?.value;
  const nextText = buildNext(draft ?? message.mes);
  if (nextText === null) return 'build-failed';
  // 先算完再动消息:函数式更新若抛错,正文还没被改,不留半写状态
  const change = typeof extraUpdate === 'function' ? extraUpdate(message, nextText) : extraUpdate;
  const updates = Array.isArray(change) ? change : change ? [change] : [];

  const previousText = message.mes;
  const swipeId = expectedSwipeId;
  const swipes = message.swipes;
  const writesSwipe = swipes && swipeId !== null && swipeId >= 0 && swipeId < swipes.length;
  const oldSlot = writesSwipe ? Object.getOwnPropertyDescriptor(swipes, swipeId) : undefined;
  const swipeInfo = writesSwipe ? message.swipe_info?.[swipeId] : undefined;
  const oldSwipeExtra = swipeInfo?.extra;
  const undoExtra = updates.length ? writeExtra(message, updates) : undefined;
  message.mes = nextText;
  if (writesSwipe) swipes[swipeId] = nextText;

  try {
    await context.saveChat();
  } catch (error) {
    // 宿主可在等待保存时改写消息、移除/切换 swipe，甚至复用同一个楼层 DOM。
    const slot = swipeInfo ? message.swipe_info?.indexOf(swipeInfo) : swipeId;
    if (slot === currentSwipeId(message)) {
      if (message.mes === nextText) message.mes = previousText;
      undoExtra?.(message);
    }
    if (writesSwipe && message.swipes === swipes && slot != null && slot >= 0 && swipes[slot] === nextText) {
      if (oldSlot) Object.defineProperty(swipes, slot, oldSlot);
      else delete swipes[slot];
    }
    if (writesSwipe && slot != null && slot >= 0) {
      const info = message.swipe_info?.[slot];
      if (info && info.extra !== oldSwipeExtra) undoExtra?.(info);
    }
    throw error;
  }

  // TT 的保存和扩展事件均可异步完成。楼号只在原聊天和原 swipe 内有效。
  const isCurrent = () => {
    const active = getContext();
    return active?.getCurrentChatId() === expectedChatId
      && active.chat[floor] === message
      && currentSwipeId(message) === expectedSwipeId;
  };
  if (!isCurrent()) return 'saved';
  await emitMessageEvent(context, context.eventTypes.MESSAGE_EDITED, floor).catch(error => {
    console.warn('[柏宝绘] tag 已保存，但 MESSAGE_EDITED 事件发送失败', error);
  });
  if (!isCurrent()) return 'saved';
  const currentEditor = activeEditor(floor);
  if (currentEditor) {
    if (currentEditor === editor && currentEditor.value === draft) {
      currentEditor.value = message.mes;
      findMessage(floor)?.querySelector<HTMLElement>('.mes_edit_cancel')?.click();
    }
  } else {
    await refreshRenderedMessage(context, message, floor, isCurrent).catch(error => {
      console.warn('[柏宝绘] tag 已保存，但楼层刷新失败', error);
    });
    if (!isCurrent()) return 'saved';
    await emitMessageEvent(context, context.eventTypes.MESSAGE_UPDATED, floor).catch(error => {
      console.warn('[柏宝绘] tag 已保存，但 MESSAGE_UPDATED 事件发送失败', error);
    });
  }
  return 'saved';
}
