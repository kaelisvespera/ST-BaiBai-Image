import { h, render } from 'vue';

import Lightbox from '@/floor/Lightbox.vue';

/**
 * 命令式打开图片灯箱(供楼层卡片调用)。
 *
 * 挂载位置与 components/confirm.ts 同款:插件 host 的 shadow root——那里有 dist/index.css
 * 与 --bbi-* 主题变量,挂 document.body 会裸奔无样式。
 *
 * 特意**不**挂进卡片自己的 shadow root:灯箱是 fixed 全屏层,而卡片活在 .mes_text 内部,
 * 那里的层叠上下文与 overflow 会把它裁掉。
 */

// 与 index.ts 的 HOST_ID 一致
const HOST_ID = 'bbi-app-host';

export interface LightboxImage {
  key: string;
  src: string;
  filename?: string;
  prompt?: string;
  loadPrompt?: (signal: AbortSignal) => Promise<string | null | undefined>;
}

export interface LightboxSequence {
  length: number;
  initialIndex: number;
  getImage(index: number): LightboxImage;
  /** 成功后灯箱从当前序列移除该项；getImage 始终以打开时的原索引取图。 */
  onDelete?(key: string): Promise<boolean>;
  /** 删空时没有可恢复焦点的图片，此时 key 为空字符串。 */
  onClose?(key: string): void;
}

export interface LightboxOptions {
  sequence?: LightboxSequence;
  src: string;
  /** Single-image callers use the same canonical path index as the gallery sequence. */
  favoritePath?: string;
  prompt?: string;
  filename?: string;
  /** 提供了才显示删除按钮;点删除先关灯箱再回调。 */
  onDelete?: () => void;
}

/** 同一时刻只允许一个灯箱,重复调用先关旧的。 */
let closeCurrent: (() => void) | null = null;

export function openLightbox(options: LightboxOptions): void {
  const root = document.getElementById(HOST_ID)?.shadowRoot;
  if (!root) return;
  closeCurrent?.();

  const container = document.createElement('div');
  root.appendChild(container);

  const sequence = options.sequence && options.sequence.length > 0 ? options.sequence : undefined;
  let index = sequence ? Math.max(0, Math.min(sequence.length - 1, sequence.initialIndex)) : 0;
  let image: LightboxImage;
  let prompt: string | undefined;
  let controller: AbortController | undefined;
  let deleting = false;
  let remaining: number[] | undefined;

  const close = () => {
    if (closeCurrent !== close) return;
    closeCurrent = null;
    controller?.abort();
    render(null, container);
    container.remove();
    if (sequence) sequence.onClose?.(remaining?.length === 0 ? '' : image.key);
  };

  function move(step: number) {
    if (!sequence || deleting || (step !== 1 && step !== -1)) return;
    const next = index + step;
    if (next < 0 || next >= (remaining?.length ?? sequence.length)) return;
    index = next;
    showCurrent();
  }

  async function removeCurrent() {
    if (deleting || closeCurrent !== close) return;
    if (!sequence) {
      close();
      options.onDelete?.();
      return;
    }
    if (!sequence.onDelete) return;
    deleting = true;
    draw();
    let removed = false;
    try {
      removed = await sequence.onDelete(image.key);
    } catch {
      // 图库负责呈现删除结果，原件和页码在失败时保持可重试。
    }
    deleting = false;
    if (closeCurrent !== close) return;
    if (!removed) { draw(); return; }
    remaining ??= Array.from({ length: sequence.length }, (_, i) => i);
    remaining.splice(index, 1);
    if (!remaining.length) { close(); return; }
    index = Math.min(index, remaining.length - 1);
    showCurrent();
  }

  function draw() {
    render(h(Lightbox, {
      src: image.src, filename: image.filename, prompt,
      favoritePath: sequence ? image.key : options.favoritePath,
      position: sequence ? index + 1 : undefined, total: remaining?.length ?? sequence?.length,
      deletable: sequence ? !!sequence.onDelete : !!options.onDelete, deleting,
      onMove: move, onClose: () => { if (!deleting) close(); },
      onDelete: removeCurrent,
    }), container);
  }

  function showCurrent() {
    controller?.abort();
    image = sequence ? sequence.getImage(remaining?.[index] ?? index) : { ...options, key: options.src };
    prompt = image.prompt;
    draw();
    if (prompt !== undefined || !image.loadPrompt) return;
    const request = new AbortController();
    controller = request;
    void image.loadPrompt(request.signal).then(value => {
      if (!request.signal.aborted && closeCurrent === close) {
        prompt = value ?? '';
        draw();
      }
    }).catch(() => { /* 侧写不可用时仍可浏览和下载原图。 */ });
  }

  closeCurrent = close;
  showCurrent();
}
