import { requestFloorTags, requestFocusedFloorTags } from '@/autoTag/runner';
import { ensureChatObserver, onChatMutation } from '@/floor/chatObserver';
import { openBonusDrawModal } from '@/floor/bonusDraw';
import { openSegmentPicker } from '@/floor/segmentPicker';
import { isCurrentChatExcluded, settings } from '@/state/settings';
import { getContext, isAiStoryMessage, type STMessage } from '@/st/context';
import { watch } from 'vue';

/**
 * 楼层「生成生图 tag」按钮注入。
 *
 * 每个剧情楼的 .extraMesButtons(ST 扩展按钮区,"⋯" 展开)追加一个调色板按钮
 * (与扩展菜单入口同款图标),点开选段弹窗(floor/segmentPicker.ts):
 * - 选了段落:只为选中段落写 tag(相邻段落一张),本楼旧 tag 与图片保留;
 * - 不选段落:整楼 AI 自选。无 tag 的楼直接分析写入;已有 tag 的楼剔除旧 tag 重新写入
 *   (旧图片保留在卡片历史里,新 tag 的卡片按 stale 机制展示旧图),原先的确认文案并进了弹窗。
 *
 * 给谁不给谁**只由 st/context.ts 的 isAiStoryMessage 说话**,与自动流程、与 runner
 * 的兜底闸门是同一个谓词:AI 楼给、用户楼与 ST 真系统楼不给,而被 /hide 隐藏的普通楼
 * 照给——它仍是剧情楼,runner 也放行。旧版这里直接读 DOM 的 is_system 属性,隐藏楼
 * 一律没有按钮(用户报的正是这个),而属性变更又不在 observer 的监听范围里,
 * 于是「隐藏前渲染过的楼留着按钮、隐藏后重渲染的楼没有按钮」同一条聊天两种样子。
 *
 * 按钮是纯 DOM(fa 图标与 ST 原生扩展按钮同款观感),不进 Vue 树。
 * ST 重渲染会重建楼层 DOM,共用的 #chat 观察器(floor/chatObserver.ts)负责幂等对账
 * (该有的补、该撤的撤)。
 */

const BUTTON_CLASS = 'bbi-tag-action';
// 与扩展菜单入口同款调色板图标
const ICON_CLASS = 'fa-palette';
const BUTTON_TITLE = '生成生图 tag（可选段落；不选则整楼由 AI 自选）';
const actionArea = '.ch_name,.mes_buttons,.mes-buttons,.mes_footer,.rbt-mes-actions,.extraMesButtons,[role="toolbar"]';
const skipArea = '.mes_text,.mes_reasoning,.mes_reasoning_content,.mes_edit_buttons,form,[contenteditable="true"]';
// DOM 克隆会保留标记，但不会保留原节点的监听器。只清理本次加载产生的副本。
const owner = Math.random().toString(36).slice(2);
const buttons = new WeakMap<Element, HTMLDivElement>();
const bonusButtons = new WeakMap<Element, HTMLDivElement>();
const runningBonus = new WeakSet<STMessage>();
const recent = new WeakMap<STMessage, WeakRef<HTMLDivElement>>();
const pending = new WeakMap<STMessage, HTMLDivElement>();
const eligibility = new WeakMap<Element, boolean>();
let originalShape: HTMLDivElement | undefined;
let lastChat: STMessage[] | undefined;
let lastChatId: string | undefined;
let lastExcluded = false;

let bound = false;

function setRunning(button: HTMLElement, running: boolean, icon = ICON_CLASS): void {
  button.dataset.running = running ? '1' : '';
  button.classList.toggle(icon, !running);
  button.classList.toggle('fa-spinner', running);
  button.classList.toggle('fa-spin', running);
}

async function onActivate(button: HTMLDivElement): Promise<void> {
  const row = button.closest('.mes');
  if (!row || row.parentElement !== document.getElementById('chat') || buttons.get(row) !== button
    || button.dataset.running === '1' || button.closest('.mes_text,.mes_reasoning_content')) return;
  const floor = floorId(row);
  const context = getContext();
  const message = context?.chat?.[floor];
  // 点了必须有下文:静默 return 在用户那里就是「按钮点了没反应」,连日志都没有
  if (!context || !message) {
    console.warn('[柏宝绘] 楼层按钮找不到对应消息', { mesid: button.closest('.mes')?.getAttribute('mesid') });
    toastr.warning('找不到这一楼的消息，请刷新页面后重试', '柏宝绘');
    return;
  }
  if (!settings.enabled) {
    toastr.warning('柏宝绘已停用，请先在插件设置里开启', '柏宝绘');
    return;
  }

  if (pending.has(message) || !isAiStoryMessage(message) || isCurrentChatExcluded()) return;
  pending.set(message, button);
  try {
    const choice = await openSegmentPicker(floor);
    if (!choice || getContext()?.chat?.[floor] !== message || !isAiStoryMessage(message) || isCurrentChatExcluded()) return;
    setRunning(button, true);
    if (choice.kind === 'focus') await requestFocusedFloorTags(floor, choice.selection);
    else await requestFloorTags(floor, { replace: choice.replace, note: choice.note });
  } finally {
    pending.delete(message);
    if (button.dataset.running === '1') setRunning(button, false);
    if (!isAiStoryMessage(message) || isCurrentChatExcluded()) syncButtons();
  }
}

function enableButton(button: HTMLDivElement, activate: () => void): void {
  button.setAttribute('role', 'button');
  button.setAttribute('tabindex', '0');
  button.addEventListener('click', activate);
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  });
}

function createButton(): HTMLDivElement {
  const button = document.createElement('div');
  // mes_button 与 .extraMesButtons 里的 ST 原生扩展按钮同类(menu_button 是通用菜单按钮,样式不同)
  button.className = `mes_button fa-solid ${ICON_CLASS} ${BUTTON_CLASS}`;
  button.title = BUTTON_TITLE;
  button.dataset.bbiFloorAction = owner;
  enableButton(button, () => void onActivate(button));
  originalShape ??= button.cloneNode(false) as HTMLDivElement;
  return button;
}

function createBonusButton(): HTMLDivElement {
  const button = document.createElement('div');
  button.className = 'mes_button fa-solid fa-gift bbi-bonus-action';
  button.dataset.bbiBonusAction = owner;
  button.title = '画集特典盲盒';
  enableButton(button, () => {
    const row = button.closest('.mes');
    if (!row || row.parentElement !== document.getElementById('chat') || bonusButtons.get(row) !== button) return;
    const floor = floorId(row);
    const message = getContext()?.chat?.[floor];
    if (!message || !isAiStoryMessage(message) || isCurrentChatExcluded()) return;
    if (runningBonus.has(message)) {
      toastr.info('本楼特典正在生成中', '画集特典');
      return;
    }
    void openBonusDrawModal(floor, {
      onRunningChange: running => {
        if (running) runningBonus.add(message);
        else runningBonus.delete(message);
        if (getContext()?.chat[floor] !== message) return;
        for (const host of document.querySelectorAll(`#chat > .mes[mesid="${floor}"]`)) {
          const current = bonusButtons.get(host);
          if (current) setRunning(current, running, 'fa-gift');
        }
      },
    });
  });
  return button;
}

function floorId(row: Element): number {
  const id = row.getAttribute('mesid') ?? '';
  return /^\d+$/.test(id) ? Number(id) : NaN;
}

function isOurAction(node: HTMLDivElement, original: HTMLDivElement | undefined): boolean {
  if (node === original) return true;
  original ??= originalShape;
  if (!original || node.onclick || node.title !== original.title) return false;
  if (node.isEqualNode(original)) return true;
  if (node.childNodes.length || original.childNodes.length) return false;
  // 收纳、运行和 TT 键盘适配可能只改变其中一个节点；其它差别保留给第三方。
  function stableShape(source: HTMLDivElement) {
    const copy = source.cloneNode(false) as HTMLDivElement;
    for (const attr of ['tabindex','data-running','data-original-tabindex','data-st-tools-floor-hidden']) copy.removeAttribute(attr);
    copy.classList.remove(ICON_CLASS, 'fa-spin', 'fa-spinner', 'interactable');
    return copy;
  }
  return stableShape(node).isEqualNode(stableShape(original));
}

// 主题可在楼头和操作栏外再包容器；只核对本楼菜单和带本实例标记的节点。
function floorControls(row: Element, original: HTMLDivElement | undefined) {
  const actions: HTMLDivElement[] = [];
  const bonuses: HTMLDivElement[] = [];
  let menu: Element | undefined;
  for (const node of row.querySelectorAll(`.extraMesButtons,[data-bbi-floor-action="${owner}"],[data-bbi-bonus-action="${owner}"]`)) {
    if (node.closest('.mes') !== row || node.closest(skipArea)) continue;
    if (node.classList.contains('extraMesButtons')) menu ??= node;
    else if (node instanceof HTMLDivElement && row.contains(node.parentElement?.closest(actionArea) ?? null)) {
      if (node.dataset.bbiBonusAction === owner && node.classList.contains('bbi-bonus-action')) bonuses.push(node);
      else if (isOurAction(node, original)) actions.push(node);
    }
  }
  return { actions, bonuses, menu };
}

/**
 * 按钮与「谁该有按钮」对账(幂等、双向):该有的补,该撤的撤。
 *
 * 双向是必需的——只补不撤时,判据变了(排除名单里加了这个角色、/role 把楼改成系统楼)
 * 也只有等整段重渲染才生效,期间留着的按钮点了只会撞上 runner 的兜底闸门。
 * 正在跑的那颗不撤:它的 spinner 与 running 标记要留到本次请求收尾。
 */
function syncButtons(targets?: ReadonlySet<Element>): void {
  const ctx = getContext();
  const chat = ctx?.chat;
  // 上下文还没就绪:什么都别做——此时「谁该有」无从判断,照着空 chat 对账会把按钮全撤掉
  if (!chat) return;
  // 排除角色:该聊天整条自动 tag 链路停用(与柏宝书同名单),手动按钮一并撤掉
  const excluded = isCurrentChatExcluded();
  const chatElement = document.getElementById('chat');
  if (!chatElement) return;
  const chatId = ctx.getCurrentChatId?.();
  const all = !targets || targets.has(chatElement) || chat !== lastChat || chatId !== lastChatId || excluded !== lastExcluded;
  lastChat = chat;
  lastChatId = chatId;
  lastExcluded = excluded;
  for (const target of all ? chatElement.children : targets) {
    const row = all ? target : target.closest('.mes');
    if (!row?.matches('.mes[mesid]') || row.parentElement !== chatElement) continue;
    const message = chat[floorId(row)];
    const wanted = !excluded && isAiStoryMessage(message);
    if (target !== row && eligibility.get(row) === wanted) continue;
    eligibility.set(row, wanted);
    const active = message && pending.get(message);
    let button = buttons.get(row);
    const previous = message && recent.get(message)?.deref();
    const original = button ?? active ?? previous;
    const { actions, bonuses, menu } = floorControls(row, original);
    if (!button && original && !original.isConnected) button = original;
    // 虚拟列表交接时同一条消息可能暂时有两个楼层节点，不从仍在用的另一楼抢按钮。
    if (active && (!active.isConnected || actions.includes(active))) button = active;
    if (!wanted && !active) button = undefined;
    if (button?.isConnected && !actions.includes(button)) button = undefined;
    if (!button && wanted && menu) button = createButton();
    if (button) {
      buttons.set(row, button);
      if (message && previous !== button && typeof WeakRef === 'function') recent.set(message, new WeakRef(button));
      if (!actions.includes(button)) {
        if (actions.length) actions[0].replaceWith(button);
        else menu?.appendChild(button);
      }
    } else buttons.delete(row);
    for (const action of actions) if (action !== button) action.remove();
    let bonus = wanted ? bonusButtons.get(row) : undefined;
    if (wanted && !bonus && menu) bonus = createBonusButton();
    if (bonus) {
      bonusButtons.set(row, bonus);
      if (!bonuses.includes(bonus)) {
        if (bonuses.length) bonuses[0].replaceWith(bonus);
        else menu?.appendChild(bonus);
      }
      const running = runningBonus.has(message);
      if ((bonus.dataset.running === '1') !== running) setRunning(bonus, running, 'fa-gift');
    } else bonusButtons.delete(row);
    for (const clone of bonuses) if (clone !== bonus) clone.remove();
  }
}

/** 绑定楼层按钮注入(幂等)。#chat 在 ST 静态模板里,绑定时不存在则说明环境异常,直接放弃。 */
export function bindTagActionButtons(): boolean {
  if (bound) return true;
  // 观察器与卡片自愈共用一个(floor/chatObserver.ts):同一棵树别观察两遍,
  // 开销在浏览器收集 MutationRecord 那一侧,不在回调侧。
  if (!ensureChatObserver()) return false;
  bound = true;
  onChatMutation(syncButtons);
  watch(isCurrentChatExcluded, () => syncButtons());
  const ctx = getContext();
  if (ctx?.eventSource) {
    const { eventSource, eventTypes } = ctx;
    eventSource.on(eventTypes.CHAT_CHANGED, () => syncButtons());
    eventSource.on(eventTypes.MESSAGE_UPDATED, (id: number) => {
      if (Number.isSafeInteger(Number(id))) {
        const rows = document.querySelectorAll(`#chat > .mes[mesid="${Number(id)}"]`);
        syncButtons(new Set(rows));
      }
    });
  }
  syncButtons();
  return true;
}
