<script setup lang="ts" generic="T extends { key: string; src: string; file: string; characterName?: string }">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';

const props = defineProps<{
  images: readonly T[];
  name: string;
  density: 'compact' | 'standard' | 'large';
  selecting: boolean;
  selected: ReadonlySet<string>;
}>();
const emit = defineEmits<{ activate: [image: T] }>();
const grid = ref<HTMLElement | null>(null);
const width = ref(0);
const narrow = ref(false);
const viewTop = ref(0);
const viewBottom = ref(0);
const focused = ref<number | null>(null);
let scroller: HTMLElement | null = null;
let tools: HTMLElement | null = null;
let observer: ResizeObserver | undefined;
let media: MediaQueryList | undefined;
let frame = 0;
let move = 0;
let keyboardTarget: number | null = null;

const columns = computed(() => ({
  compact: narrow.value ? 4 : 6,
  standard: narrow.value ? 3 : 4,
  large: narrow.value ? 2 : 3,
})[props.density]);
const gap = computed(() => narrow.value ? 5 : 8);
const tile = computed(() => Math.max(1, (width.value - (columns.value - 1) * gap.value) / columns.value));
const stride = computed(() => tile.value + gap.value);
const height = computed(() => Math.max(0, Math.ceil(props.images.length / columns.value) * stride.value - gap.value));
const rowTop = (index: number) => Math.floor(index / columns.value) * stride.value;

// 列表保留完整滚动高度；视口前后各多绘两行。屏外仍有焦点的按钮保留到失焦。
const indices = computed(() => {
  const items: number[] = [];
  if (!width.value) return items;
  const first = Math.max(0, Math.floor(viewTop.value / stride.value) - 2) * columns.value;
  const end = Math.min(props.images.length, (Math.ceil(viewBottom.value / stride.value) + 2) * columns.value);
  const active = focused.value;
  if (active !== null && active < first && active < props.images.length) items.push(active);
  for (let i = first; i < end; i++) items.push(i);
  if (active !== null && active >= end && active < props.images.length && active >= first) items.push(active);
  return items;
});

function measure() {
  if (!grid.value || !scroller) return;
  const box = grid.value.getBoundingClientRect();
  const pane = scroller.getBoundingClientRect();
  const top = pane.top + scroller.clientTop;
  width.value = box.width;
  narrow.value = media?.matches ?? window.innerWidth <= 680;
  viewTop.value = Math.max(top, tools?.getBoundingClientRect().bottom ?? top) - box.top;
  viewBottom.value = top + scroller.clientHeight - box.top;
}

function scheduleMeasure() {
  if (scroller && !frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
}

onMounted(() => {
  scroller = grid.value?.closest?.('.bbi-body') ?? null;
  if (!scroller || !grid.value) return;
  tools = scroller.querySelector('.gal-tools');
  media = window.matchMedia?.('(max-width: 680px)');
  window.addEventListener('resize', scheduleMeasure);
  scroller.addEventListener('scroll', scheduleMeasure, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(scheduleMeasure);
    observer.observe(grid.value);
    observer.observe(scroller);
    if (tools) observer.observe(tools);
    const page = grid.value.closest('.bbi-page');
    if (page) observer.observe(page);
  }
  measure();
});
onUnmounted(() => {
  move++;
  scroller?.removeEventListener('scroll', scheduleMeasure);
  if (scroller) window.removeEventListener('resize', scheduleMeasure);
  scroller = null;
  observer?.disconnect();
  if (frame) cancelAnimationFrame(frame);
});
watch(() => props.images, () => {
  move++;
  keyboardTarget = focused.value = null;
  scheduleMeasure();
}, { flush: 'post' });
watch(() => props.selecting, scheduleMeasure, { flush: 'post' });

type Anchor = { key: string; offset: number };
function getAnchor(): Anchor | null {
  measure();
  if (!width.value || viewTop.value >= height.value || viewBottom.value <= 0) return null;
  const first = Math.max(0, Math.floor((viewTop.value + gap.value) / stride.value)) * columns.value;
  const image = props.images[first];
  return image ? { key: image.key, offset: rowTop(first) - viewTop.value } : null;
}

async function position(index: number, align: 'start' | 'nearest', offset = 0) {
  const request = ++move;
  await nextTick();
  if (move !== request) return false;
  measure();
  await nextTick(); // 宽度或列数改变后，先让完整滚动高度生效。
  if (move !== request) return false;
  // 工具栏可能在这次滚动中刚好吸顶，再用新位置校正一次。
  for (let pass = 0; pass < 2 && scroller; pass++) {
    measure();
    const top = rowTop(index);
    let delta = top - viewTop.value - offset;
    if (align === 'nearest' && delta >= 0) {
      delta = Math.min(delta, Math.max(0, top + tile.value - viewBottom.value));
    }
    if (Math.abs(delta) < 1) break;
    scroller.scrollTop += delta;
  }
  measure();
  await nextTick();
  return move === request;
}

async function at(index: number, align: 'start' | 'nearest', focus: boolean) {
  if (!scroller || index < 0 || index >= props.images.length) return false;
  const key = props.images[index].key;
  if (!await position(index, align)) return false;
  keyboardTarget = null;
  const button = grid.value?.querySelector<HTMLButtonElement>(`[data-image-index="${index}"]`);
  if (!button || button.dataset.imageKey !== key) return false;
  if (focus) button.focus({ preventScroll: true });
  return true;
}

function focusImage(key: string, align: 'nearest' | 'start' = 'nearest', focus = true) {
  keyboardTarget = null;
  return at(props.images.findIndex(image => image.key === key), align, focus);
}
async function restoreAnchor(anchor: Anchor) {
  keyboardTarget = null;
  const index = props.images.findIndex(image => image.key === anchor.key);
  if (index < 0 || !scroller) return false;
  return position(index, 'start', anchor.offset);
}
defineExpose({ focusImage, getAnchor, restoreAnchor });

function onKey(event: KeyboardEvent, index: number) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  index = keyboardTarget ?? index;
  let next: number;
  switch (event.key) {
    case 'ArrowLeft': next = index - 1; break;
    case 'ArrowRight': next = index + 1; break;
    case 'ArrowUp': next = index - columns.value; break;
    case 'ArrowDown': next = index + columns.value; break;
    case 'Home': next = 0; break;
    case 'End': next = props.images.length - 1; break;
    case 'Tab': next = index + (event.shiftKey ? -1 : 1); break;
    default: return;
  }
  if (next < 0 || next >= props.images.length) {
    if (event.key === 'Tab') { keyboardTarget = null; move++; } // 边界上原生 Tab 可离开网格。
    return;
  }
  event.preventDefault();
  keyboardTarget = next;
  void at(next, 'nearest', true);
}
</script>

<template>
  <ul ref="grid" class="gal-grid" :aria-label="name" :style="{ height: height + 'px' }">
    <li v-for="i in indices" :key="images[i].key" class="gal-cell" :aria-posinset="i + 1" :aria-setsize="images.length"
      :style="{ top: rowTop(i) + 'px', left: (i % columns) * stride + 'px', width: tile + 'px', height: tile + 'px' }">
      <button type="button" class="gal-thumb" :class="{ 'is-selected': selecting && selected.has(images[i].key) }"
        :data-image-index="i" :data-image-key="images[i].key" :title="images[i].file"
        :aria-label="`${images[i].characterName || name}，第 ${i + 1} 张，${images[i].file}`"
        :aria-pressed="selecting ? selected.has(images[i].key) : undefined"
        @focus="focused = i" @blur="focused = null" @keydown="onKey($event, i)" @click="emit('activate', images[i])">
        <img class="gal-img" :src="images[i].src" alt="" loading="lazy" decoding="async" />
        <span v-if="selecting" class="gal-check" aria-hidden="true">
          <Icon v-if="selected.has(images[i].key)" name="check" :size="13" />
        </span>
      </button>
    </li>
  </ul>
</template>

<style scoped>
.gal-grid { position: relative; margin: 0; padding: 0; list-style: none; overflow-anchor: none; }
.gal-cell { position: absolute; }
.gal-thumb {
  position: relative; display: block; width: 100%; height: 100%; padding: 0;
  border: 1px solid var(--bbi-line); border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2); overflow: hidden; cursor: zoom-in;
}
.gal-img { display: block; width: 100%; height: 100%; object-fit: cover; }
.gal-thumb:focus-visible { outline: 2px solid var(--bbi-accent); outline-offset: 2px; }
.gal-thumb:hover, .gal-thumb.is-selected { border-color: var(--bbi-accent); }
.gal-thumb[aria-pressed] { cursor: pointer; }
.gal-thumb.is-selected .gal-img { opacity: .7; }
.gal-check {
  position: absolute; right: 5px; top: 5px; display: grid; place-items: center;
  width: 20px; height: 20px; border: 2px solid white; border-radius: 50%;
  color: white; background: var(--bbi-overlay);
}
.is-selected .gal-check { background: var(--bbi-accent); color: var(--bbi-accent-ink); }
</style>
