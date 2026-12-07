<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  extractBonusCastFromEntries,
  getBonusDisplayTitles,
  getBonusRandomPool,
  listAllBonusCategories,
  listAllBonusPresets,
  type BonusCastMember,
  type BonusCategory,
  type BonusPreset,
} from '@/autoTag/bonusPresets';
import BbiSelect from '@/components/BbiSelect.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { matchBonusCastToFloor, resolveInitialBonusCast } from '@/floor/bonusCastMemory';
import { ensureBonusSettings, settings } from '@/state/settings';
import type { CharTagEntry } from '@/state/charTags';

const props = defineProps<{
  floor: number;
  chatKey: string;
  entries: CharTagEntry[];
  floorText: string;
  busy?: boolean;
  closing?: boolean;
}>();

const emit = defineEmits<{
  (
    e: 'submit',
    payload: {
      drawMode: 'random' | 'pick';
      count: 1 | 2 | 3;
      category: BonusCategory | 'all';
      pickedPresets: BonusPreset[];
      castMembers: BonusCastMember[];
      selectedNames: string[];
      customCast: BonusCastMember[];
      useStoryMood: boolean;
      channelId: string;
    },
  ): void;
  (e: 'close'): void;
}>();

const open = ref(false);
const bonusCfg = ensureBonusSettings();

const drawMode = ref<'random' | 'pick'>('random');
const count = ref<1 | 2 | 3>(bonusCfg.countPerFloor);
const category = ref<BonusCategory | 'all'>('all');
const pickedIds = ref<string[]>([]);
const pickSearch = ref('');
const expandedCategory = ref<BonusCategory | null>(null);
const PICK_BATCH = 24;
const visibleLimit = ref(PICK_BATCH);
const useStoryMood = ref(true);
const channelId = ref(bonusCfg.channelId);

const libraryCast = computed(() => extractBonusCastFromEntries(props.entries));
const initialCast = resolveInitialBonusCast({ chatKey: props.chatKey, libraryCast: libraryCast.value, floorText: props.floorText });
const selectedNames = ref(initialCast.selectedNames);
const customCast = ref(initialCast.customCast);
const castFromMemory = ref(initialCast.fromMemory);
const customName = ref('');
const customAppearance = ref('');
const showAddCustom = ref(false);

const allPresets = computed(() => listAllBonusPresets(bonusCfg));
const displayTitles = computed(() => getBonusDisplayTitles(allPresets.value));
const categories = computed(() => listAllBonusCategories(bonusCfg));
const allRandomPool = computed(() => getBonusRandomPool(bonusCfg));
const randomPool = computed(() => category.value === 'all' ? allRandomPool.value : getBonusRandomPool(bonusCfg, category.value));
const randomCount = computed(() => Math.min(count.value, randomPool.value.length || count.value) as 1 | 2 | 3);
const categoryOptions = computed(() => {
  const enabled = new Set(allPresets.value.filter(preset => preset.enabled).map(preset => preset.category));
  return [
    { value: 'all', label: '全部分类' },
    ...categories.value.filter(item => enabled.has(item.id)).map(item => ({ value: item.id, label: item.name })),
  ];
});

const channelOptions = computed(() => [
  { value: '', label: '复用生图副 API（默认）' },
  ...settings.channels.map(c => ({ value: c.id, label: c.name || '未命名渠道' })),
]);

const searchIndex = computed(() => allPresets.value.map(preset => ({
  preset,
  text: `${displayTitles.value.get(preset.id) ?? preset.name} ${preset.prompt}`.toLowerCase(),
})));
const pickMatches = computed(() => {
  const query = pickSearch.value.trim().toLowerCase();
  return query ? searchIndex.value.filter(row => row.text.includes(query)).map(row => row.preset) : allPresets.value;
});
const pickGroups = computed(() => {
  const byCategory = new Map<BonusCategory, BonusPreset[]>();
  for (const preset of pickMatches.value) {
    const items = byCategory.get(preset.category);
    if (items) items.push(preset);
    else byCategory.set(preset.category, [preset]);
  }
  return categories.value.flatMap(item => {
    const presets = byCategory.get(item.id);
    return presets?.length ? [{ ...item, presets }] : [];
  });
});
const showSearchMatches = computed(() => !!pickSearch.value.trim() && pickMatches.value.length <= PICK_BATCH);
const presetsById = computed(() => new Map(allPresets.value.map(preset => [preset.id, preset])));
const pickedPresets = computed(() => pickedIds.value.flatMap(id => {
  const preset = presetsById.value.get(id);
  return preset ? [preset] : [];
}));

watch(pickSearch, () => { visibleLimit.value = PICK_BATCH; });

function toggleCategory(id: BonusCategory): void {
  expandedCategory.value = expandedCategory.value === id ? null : id;
  visibleLimit.value = PICK_BATCH;
}

const finalCast = computed<BonusCastMember[]>(() => {
  const chosenLib = libraryCast.value.filter(c => selectedNames.value.includes(c.name));
  return [...chosenLib, ...customCast.value];
});

const canSubmit = computed(() => {
  if (props.busy) return false;
  return drawMode.value === 'pick' ? pickedPresets.value.length > 0 : randomPool.value.length > 0;
});

function toggleChar(name: string): void {
  castFromMemory.value = false;
  const idx = selectedNames.value.indexOf(name);
  if (idx >= 0) selectedNames.value.splice(idx, 1);
  else selectedNames.value.push(name);
}

function selectAllChars(): void {
  castFromMemory.value = false;
  selectedNames.value = libraryCast.value.map(c => c.name);
}

function clearAllChars(): void {
  castFromMemory.value = false;
  selectedNames.value = [];
  customCast.value = [];
}

function matchFloorChars(): void {
  castFromMemory.value = false;
  selectedNames.value = matchBonusCastToFloor(libraryCast.value, props.floorText);
}

function addCustomChar(): void {
  const name = customName.value.trim();
  if (!name) return;
  castFromMemory.value = false;
  const app = customAppearance.value.trim();
  customCast.value.push({
    name,
    appearanceTag: app || name,
    outfitTag: '',
    fandomTag: '',
    nl: '',
  });
  customName.value = '';
  customAppearance.value = '';
  showAddCustom.value = false;
}

function removeCustomChar(idx: number): void {
  castFromMemory.value = false;
  customCast.value.splice(idx, 1);
}

function togglePickPreset(id: string): void {
  const idx = pickedIds.value.indexOf(id);
  if (idx >= 0) {
    pickedIds.value.splice(idx, 1);
    return;
  }
  if (pickedIds.value.length >= 3) {
    pickedIds.value.shift();
  }
  pickedIds.value.push(id);
}

function submit(): void {
  if (!canSubmit.value) return;
  emit('submit', {
    drawMode: drawMode.value,
    count: randomCount.value,
    category: category.value,
    pickedPresets: pickedPresets.value,
    castMembers: finalCast.value,
    selectedNames: selectedNames.value,
    customCast: customCast.value,
    useStoryMood: useStoryMood.value,
    channelId: channelId.value,
  });
}

onMounted(() => {
  requestAnimationFrame(() => {
    open.value = true;
  });
});
</script>

<template>
  <ModalMask :open="open && !closing" @close="emit('close')">
    <div class="bbi-modal bbi-bonus-modal" role="dialog" aria-modal="true" aria-label="画集特典盲盒" @click.stop>
      <div class="bbi-modal-head">
        <div class="bbi-bonus-modal__title">
          <Icon name="gift" :size="16" class="bbi-bonus-modal__icon" />
          <span>画集特典盲盒 · 第 {{ floor }} 楼</span>
        </div>
        <button class="bbi-icon-btn" type="button" title="关闭" @click="emit('close')">
          <Icon name="close" :size="16" />
        </button>
      </div>

      <div class="bbi-modal-body bbi-bonus-modal__body">
        <!-- 1. 参演人物（自动提取柏宝绘角色库当前形象，可手动增删） -->
        <section class="bbi-bm-section">
          <div class="bbi-bm-head">
            <span class="bbi-bm-label">
              参演人物（{{ finalCast.length }} 位<span v-if="castFromMemory"> · 上次</span>）
            </span>
            <div class="bbi-bm-mini-ops">
              <button v-if="castFromMemory && libraryCast.length" class="bbi-bm-link" type="button" @click="matchFloorChars">
                按本楼
              </button>
              <button v-if="libraryCast.length" class="bbi-bm-link" type="button" @click="selectAllChars">全选</button>
              <button v-if="finalCast.length" class="bbi-bm-link" type="button" @click="clearAllChars">清空</button>
              <button class="bbi-bm-link" type="button" @click="showAddCustom = !showAddCustom">
                {{ showAddCustom ? '收起' : '+ 临时加人' }}
              </button>
            </div>
          </div>

          <div v-if="libraryCast.length || customCast.length" class="bbi-bm-chips">
            <button
              v-for="member in libraryCast"
              :key="member.name"
              type="button"
              class="bbi-bm-chip"
              :class="{ 'is-active': selectedNames.includes(member.name) }"
              :aria-pressed="selectedNames.includes(member.name)"
              :title="member.appearanceTag || member.name"
              @click="toggleChar(member.name)"
            >
              <span>{{ member.name }}</span>
            </button>
            <span v-for="(cm, idx) in customCast" :key="`custom-${idx}`" class="bbi-bm-chip is-active is-custom">
              <span>{{ cm.name }}</span>
              <button type="button" class="bbi-bm-chip-x" :aria-label="`移除 ${cm.name}`" @click="removeCustomChar(idx)">×</button>
            </span>
          </div>
          <p v-else class="bbi-bm-hint">
            当前角色库为空；可点上方「+ 临时加人」，或直接留空让副 API 结合本楼剧情自由发挥。
          </p>

          <div v-if="showAddCustom" class="bbi-bm-add-box">
            <input
              v-model="customName"
              class="bbi-input"
              type="text"
              aria-label="角色名"
              placeholder="角色名（如：小雪）"
            />
            <input
              v-model="customAppearance"
              class="bbi-input"
              type="text"
              aria-label="简要外貌"
              placeholder="简要外貌 tag（可选，如：1girl, silver hair, red eyes）"
              @keydown.enter.prevent="addCustomChar"
            />
            <button class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="addCustomChar">加入</button>
          </div>
        </section>

        <!-- 2. 抽签模式（随机盲盒 / 指定样式）与张数 -->
        <section class="bbi-bm-section">
          <div class="bbi-bm-head">
            <span class="bbi-bm-label">特典样式</span>
            <div class="bbi-bm-seg">
              <button
                type="button"
                :class="{ 'is-active': drawMode === 'random' }"
                :aria-pressed="drawMode === 'random'"
                @click="drawMode = 'random'"
              >
                随机盲盒
              </button>
              <button
                type="button"
                :class="{ 'is-active': drawMode === 'pick' }"
                :aria-pressed="drawMode === 'pick'"
                @click="drawMode = 'pick'"
              >
                指定样式
              </button>
            </div>
          </div>

          <template v-if="drawMode === 'random'">
            <div class="bbi-bm-chan-row">
              <span class="bbi-bm-sub">抽签范围</span>
              <BbiSelect v-model="category" :options="categoryOptions" aria-label="抽签范围" />
            </div>
            <div class="bbi-bm-random-row">
              <span class="bbi-bm-sub">抽取张数</span>
              <div class="bbi-bm-seg">
                <button
                  v-for="n in ([1, 2, 3] as const)"
                  :key="n"
                  type="button"
                  :class="{ 'is-active': randomCount === n && randomPool.length > 0 }"
                  :aria-pressed="randomCount === n && randomPool.length > 0"
                  :disabled="n > randomPool.length"
                  @click="count = n"
                >
                  {{ n }} 张
                </button>
              </div>
            </div>
            <p v-if="!randomPool.length" class="bbi-bm-hint">
              这个范围没有可抽取的特典。可以切换范围或指定样式。
            </p>
          </template>

          <template v-else>
            <input
              v-model="pickSearch"
              class="bbi-input bbi-bm-search"
              type="search"
              aria-label="搜索特典"
              placeholder="搜索名称或提示词"
            />
            <p class="bbi-bm-hint" role="status">已选 {{ pickedPresets.length }} / 3 套</p>
            <div v-if="pickedPresets.length" class="bbi-bm-chips">
              <span v-for="preset in pickedPresets" :key="preset.id" class="bbi-bm-chip is-active">
                <span>{{ displayTitles.get(preset.id) ?? preset.name }}</span>
                <button type="button" class="bbi-bm-chip-x" :aria-label="`取消选择 ${displayTitles.get(preset.id) ?? preset.name}`" @click="togglePickPreset(preset.id)">×</button>
              </span>
            </div>
            <p v-if="!pickGroups.length" class="bbi-bm-hint">没有匹配的特典样式。</p>
            <div v-for="group in pickGroups" :key="group.id" class="bbi-bm-pick-group">
              <button
                class="bbi-bm-pick-head"
                type="button"
                :aria-expanded="showSearchMatches || expandedCategory === group.id"
                :disabled="showSearchMatches"
                @click="toggleCategory(group.id)"
              >
                <Icon v-if="!showSearchMatches" name="chevron" :size="13" />
                <span>{{ group.name }}</span>
                <small>{{ group.presets.length }} 套</small>
              </button>
              <template v-if="showSearchMatches || expandedCategory === group.id">
                <div class="bbi-bm-preset-grid">
                  <button
                    v-for="preset in group.presets.slice(0, visibleLimit)"
                    :key="preset.id"
                    type="button"
                    class="bbi-bm-preset"
                    :class="{ 'is-active': pickedIds.includes(preset.id) }"
                    :aria-pressed="pickedIds.includes(preset.id)"
                    @click="togglePickPreset(preset.id)"
                  >
                    <span class="bbi-bm-preset-name">{{ displayTitles.get(preset.id) ?? preset.name }}</span>
                    <span v-if="preset.restyleOutfit" class="bbi-bm-preset-meta">换装</span>
                  </button>
                </div>
                <button
                  v-if="group.presets.length > visibleLimit"
                  class="bbi-btn bbi-btn-sm bbi-bm-more"
                  type="button"
                  @click="visibleLimit += PICK_BATCH"
                >
                  显示更多（{{ visibleLimit }} / {{ group.presets.length }}）
                </button>
              </template>
            </div>
          </template>
        </section>

        <!-- 3. 氛围联动与副 API 渠道 -->
        <section class="bbi-bm-section bbi-bm-opts">
          <label class="bbi-bm-check">
            <input v-model="useStoryMood" type="checkbox" />
            <span>融入本楼剧情情绪与人物关系（部分题材会换装）</span>
          </label>
          <div class="bbi-bm-chan-row">
            <span class="bbi-bm-sub">副 API 渠道</span>
            <BbiSelect v-model="channelId" :options="channelOptions" aria-label="特典副 API 渠道" />
          </div>
        </section>
      </div>

      <div class="bbi-modal-foot">
        <button class="bbi-btn" type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button class="bbi-btn bbi-btn-primary" type="button" :disabled="!canSubmit" @click="submit">
          <Icon :name="busy ? 'refresh' : 'sparkles'" :size="14" :class="{ 'bbi-spin': busy }" />
          <span>{{ busy ? '正在开盒写词…' : '开盒生成特典' }}</span>
        </button>
      </div>
    </div>
  </ModalMask>
</template>

<style scoped>
.bbi-bonus-modal {
  width: min(520px, calc(100vw - 24px));
  max-height: min(84vh, 720px);
  max-height: min(84dvh, 720px);
  display: flex;
  flex-direction: column;
}
.bbi-bonus-modal__title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}
.bbi-bonus-modal__icon {
  color: var(--bbi-accent);
}
.bbi-bonus-modal__body {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.bbi-bm-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}
.bbi-bm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.bbi-bm-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink);
}
.bbi-bm-sub {
  font-size: 12px;
  color: var(--bbi-ink-soft);
}
.bbi-bm-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}
.bbi-bm-mini-ops {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.bbi-bm-link {
  border: 0;
  background: transparent;
  color: var(--bbi-accent);
  font-size: 11.5px;
  cursor: pointer;
  padding: 0;
}
.bbi-bm-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bbi-bm-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--bbi-line-strong);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  font-size: 12px;
  cursor: pointer;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.bbi-bm-chip.is-active {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  color: var(--bbi-ink);
  font-weight: 500;
}
.bbi-bm-chip-x {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
}
.bbi-bm-add-box {
  display: grid;
  grid-template-columns: 110px 1fr auto;
  gap: 6px;
}
.bbi-bm-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
}
.bbi-bm-seg button {
  border: 0;
  background: transparent;
  color: var(--bbi-ink-soft);
  font-size: 11.5px;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.bbi-bm-seg button.is-active {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
}
.bbi-bm-seg button:disabled {
  opacity: .5;
  cursor: default;
}
.bbi-bm-random-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bbi-bm-search {
  width: 100%;
}
.bbi-bm-pick-group {
  padding: 0 8px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
}
.bbi-bm-pick-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 38px;
  padding: 6px 0;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.bbi-bm-pick-head:disabled {
  cursor: default;
}
.bbi-bm-pick-head svg {
  flex-shrink: 0;
  transform: rotate(-90deg);
}
.bbi-bm-pick-head[aria-expanded='true'] svg {
  transform: none;
}
.bbi-bm-pick-head span {
  overflow-wrap: anywhere;
}
.bbi-bm-pick-head small {
  margin-left: auto;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}
.bbi-bm-preset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  padding-bottom: 8px;
}
.bbi-bm-preset {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  color: var(--bbi-ink);
  text-align: left;
  cursor: pointer;
}
.bbi-bm-preset.is-active {
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}
.bbi-bm-preset-name {
  font-size: 12px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.bbi-bm-preset-meta {
  font-size: 10.5px;
  color: var(--bbi-ink-muted);
}
.bbi-bm-more {
  margin-bottom: 8px;
  width: 100%;
}
.bbi-bm-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--bbi-ink);
  cursor: pointer;
}
.bbi-bm-chan-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.bbi-bm-chan-row :deep(.bbi-select-box) {
  width: 180px;
  max-width: 62%;
  min-width: 0;
}
@media (max-width: 520px) {
  .bbi-bm-preset-grid {
    grid-template-columns: 1fr;
  }
  .bbi-bm-add-box {
    grid-template-columns: 1fr;
  }
  .bbi-bm-search, .bbi-bm-pick-head, .bbi-bm-preset, .bbi-bm-more {
    min-height: 44px;
  }
}
</style>
