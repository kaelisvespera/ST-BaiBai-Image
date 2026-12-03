import type { ObjectDirective } from 'vue';

type RegisterBack = (consume: () => boolean) => () => void;
const stackPath = '/tauri/main/services/back-navigation/back-handler-stack.js';
let stack: Promise<RegisterBack | undefined> | undefined;
const disposers = new WeakMap<HTMLElement, () => void>();

/** TT 2.5.1 的原生返回桥看不到 shadow 内的窗口。仅把已挂载的层加入宿主返回栈。 */
export const vTtBack: ObjectDirective<HTMLElement, () => void> = {
  mounted(el, { value: close }) {
    if (typeof window === 'undefined' || !('__TAURITAVERN_HANDLE_BACK__' in window)
        || typeof window.__TAURITAVERN_HANDLE_BACK__ !== 'function') return;
    // 该模块由 TT 提供；普通 ST 以及没有此导出的宿主继续使用界面自带的关闭按钮。
    stack ??= import(/* @vite-ignore */ stackPath)
      .then(module => typeof module.pushBackNavigationHandler === 'function' ? module.pushBackNavigationHandler : undefined)
      .catch(() => undefined);
    let remove: (() => void) | undefined;
    const dispose = () => remove?.();
    disposers.set(el, dispose);
    void stack.then(register => {
      if (!register || disposers.get(el) !== dispose) return;
      remove = register(() => {
        if (document.querySelector('dialog[open]:not([closing])')) return false;
        const root = el.getRootNode();
        if (!(root instanceof ShadowRoot)) return false;
        const { left, top, width, height } = el.getBoundingClientRect();
        const x = left + width / 2;
        const y = top + height / 2;
        // 让位给实际盖在本层上的宿主 UI、其他插件或柏宝绘子弹窗。
        if (document.elementFromPoint(x, y) !== root.host || !el.contains(root.elementFromPoint(x, y))) return false;
        close();
        return true;
      });
    });
  },
  unmounted(el) {
    disposers.get(el)?.();
    disposers.delete(el);
  },
};
