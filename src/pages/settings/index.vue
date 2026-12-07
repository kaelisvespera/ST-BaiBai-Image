<script setup lang="ts">
import {
  applyBonusBackupImport,
  BONUS_API_MODES,
  BONUS_BOX_THEMES,
  BONUS_BUILTIN_CATEGORIES,
  BONUS_CATEGORY_LABELS,
  BONUS_TRIGGER_MODES,
  canAddCustomBonusCategory,
  getBonusCategoryLabel,
  getBonusDisplayTitles,
  hasIncomingCustomCategories,
  isBuiltinBonusEdited,
  listAllBonusCategories,
  listAllBonusPresets,
  loadBonusPresetPack,
  listBonusBackupEntries,
  MAX_BONUS_CATEGORIES,
  parseBonusBackupLibrary,
  serializeBonusBackup,
  suggestImportCategoryName,
  writeBuiltinBonusOverride,
  type BonusApiMode,
  type BonusBackupLibrary,
  type BonusBoxTheme,
  type BonusBuiltinCategory,
  type BonusCategory,
  type BonusCategoryMeta,
  type BonusImportCategoryStrategy,
  type BonusPreset,
  type BonusTriggerMode,
} from '@/autoTag/bonusPresets';
import {
  applyDirectorPresetsImport,
  directorModeLabel,
  isValidDirectorModeId,
  listDirectorBackupEntries,
  listDirectorModeOptions,
  listDirectorThinkingOptions,
  parseDirectorPresetsBackup,
  resolveBoundThinkingIdForMode,
  serializeDirectorPresetsBackup,
  setThinkingBoundCustomModes,
  type DirectorPresetsConfig,
} from '@/autoTag/directorModes';
import BackupSelectModal, {
  type BackupFilterTab,
  type BackupModalDupStrategy,
  type BackupModalImportMode,
  type BackupSelectableItem,
} from '@/components/BackupSelectModal.vue';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import { confirmDialog } from '@/components/confirm';
import BonusPresetEditorModal from '@/components/BonusPresetEditorModal.vue';
import Collapsible from '@/components/Collapsible.vue';
import SectionTabs from '@/components/SectionTabs.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import DirectorModeEditorModal from '@/components/DirectorModeEditorModal.vue';
import DirectorThinkingEditorModal from '@/components/DirectorThinkingEditorModal.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { fetchModels, listStPresetNames, testChannel } from '@/api/client';
import {
  BACKENDS,
  DEFAULT_JAILBREAK_PROMPT,
  DEFAULT_NAI_V5_THINKING,
  ensureBonusSettings,
  ensureDirectorPresets,
  IMAGE_DISPLAY_SIZES,
  newChannel,
  sanitizeTagName,
  setActiveDirectorMode,
  settings,
  type ApiChannel,
  type AutoTagPrompts,
  type BackendId,
  type ImageDisplaySize,
  type TagGenMode,
} from '@/state/settings';
import { getContext } from '@/st/context';
import { resolveTagGenSelection } from '@/autoTag/presetMode';
import {
  ORB_SHAPES,
  THEMES,
  ui,
  type NavPosition,
  type OrbShape,
  type ThemeName,
} from '@/state/ui';
import { checkForUpdate, performUpdate, updateState } from '@/update';
import { computed, nextTick, onMounted, ref, shallowRef } from 'vue';

const SETTINGS_SECTIONS = [
  { value: 'general', label: '常规' },
  { value: 'generation', label: '生图' },
  { value: 'prompts', label: '提示词' },
] as const;
const activeSection = ref<(typeof SETTINGS_SECTIONS)[number]['value']>('general');

const NAV_OPTIONS: { value: NavPosition; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'top', label: '顶部' },
  { value: 'bottom', label: '底部' },
];

// 出图后端可选项:与渠道页页签同口径,藏掉未开放的 webui
const BACKEND_OPTIONS = BACKENDS.filter(b => b.value !== 'webui');

/**
 * 思考强度候选:各家取值的并集,**不是**某一家的官方列表。
 * auto 是显式选项(值为空串 = 独立模式不发送该参数,预设模式沿用预设自身的值),不是「留空」——
 * 用 BbiSelect 而非可输入的 BbiCombo:移动端点输入框会弹出输入法,很打扰。
 * 取值不做校验,原样发给端点(见 ApiChannel.reasoningEffort)。
 */
const REASONING_EFFORT_OPTIONS = [
  { value: '', label: 'auto' },
  { value: 'none', label: 'none' },
  { value: 'minimal', label: 'minimal' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
];

/* —— 自绘下拉(BbiSelect)的 v-model 适配:组件按 string 收发,这里收窄回具体联合类型 —— */
const themeSel = computed<string>({
  get: () => ui.theme,
  set: v => (ui.theme = v as ThemeName),
});
const navSel = computed<string>({
  get: () => ui.navPosition,
  set: v => (ui.navPosition = v as NavPosition),
});
// 楼层卡片主题不再提供设置项:卡片无边框化后恒跟随 ST 主题。
// settings.ui.cardTheme 字段与 hydrate 读取保留(旧用户已改的值继续生效,无害)。
const orbShapeSel = computed<string>({
  get: () => ui.orbShape,
  set: v => (ui.orbShape = v as OrbShape),
});
const backendSel = computed<string>({
  get: () => settings.defaultBackend,
  set: v => (settings.defaultBackend = v as BackendId),
});
const imageDisplaySel = computed<string>({
  get: () => settings.ui.imageDisplaySize,
  set: v => (settings.ui.imageDisplaySize = v as ImageDisplaySize),
});
const IMAGE_DISPLAY_OPTIONS = IMAGE_DISPLAY_SIZES.map(o => ({ value: o.value, label: o.label }));

// 副 API「生成 tag 使用」:空串 = 跟随主 API,其余为渠道 id。
// 渠道增删改名要实时反映到选项里,故用 computed 而非静态常量。
const tagGenSel = computed<string>({
  get: () => settings.assignments.tagGen,
  set: v => (settings.assignments.tagGen = v),
});
const TAG_GEN_OPTIONS = computed(() => [
  { value: '', label: '跟随主 API' },
  ...settings.channels.map(c => ({ value: c.id, label: c.name || '未命名渠道' })),
]);
const tagGenModeSel = computed<string>({
  get: () => settings.apiPresets.mainApi.mode,
  set: v => {
    const next = v as TagGenMode;
    settings.apiPresets.mainApi.mode = next;
    if (next !== 'named-preset') settings.apiPresets.mainApi.presetName = '';
    if (next === 'named-preset') refreshStPresetNames();
  },
});
const TAG_GEN_MODE_OPTIONS = [
  { value: 'independent', label: '独立组装提示词' },
  { value: 'current-preset', label: '使用 ST 当前预设' },
  { value: 'named-preset', label: '使用指定预设' },
];
const stPresetNames = ref<string[]>([]);
function refreshStPresetNames(): void {
  stPresetNames.value = listStPresetNames();
  const selection = resolveTagGenSelection();
  if (selection.removedPreset) {
    toastr.warning(`指定预设「${selection.removedPreset}」已不存在，已切换为独立组装模式`, '柏宝绘');
  }
}
const tagGenPresetSel = computed<string>({
  get: () => settings.apiPresets.mainApi.presetName,
  set: v => (settings.apiPresets.mainApi.presetName = v),
});
function stPresetOptions(saved: string) {
  const options = [
    { value: '', label: stPresetNames.value.length ? '请选择 ST 预设' : '未读取到 ST 预设' },
    ...stPresetNames.value.map(name => ({ value: name, label: name })),
  ];
  // 列表暂时读不到时仍显示已保存值;确认被删除时 resolveTagGenSelection 已回退并清空它。
  if (saved && !stPresetNames.value.includes(saved)) options.push({ value: saved, label: saved });
  return options;
}
const TAG_GEN_PRESET_OPTIONS = computed(() => stPresetOptions(settings.apiPresets.mainApi.presetName));

/* —— 渠道:列表只读展示,编辑/新建都在弹窗里进行,避免一长列表平铺误触。
   渠道列表与柏宝书共享(见 state/settings.ts 的共享存储),任一端改动自动同步。 —— */
// editingId:正在编辑的「已有渠道」id;新建时为 null。仅用于「完成」时定位写回目标。
const editingId = ref<string | null>(null);
// 编辑用「草稿副本」:v-model 全改在草稿上,只有点「完成」才写回 settings(避免每敲一字就触发存盘)。
// 弹窗开关也以它为准:草稿存在 = 弹窗打开。
const editingChannel = ref<ApiChannel | null>(null);
// 预设模式配置随独立共享存储(baibai_api_preset_settings)跨柏宝插件同步;这里只在「完成」时写回。
const editingTagGenMode = ref<TagGenMode>('independent');
const editingTagGenPreset = ref('');
const editingTagGenModeSel = computed<string>({
  get: () => editingTagGenMode.value,
  set: v => {
    const next = v as TagGenMode;
    editingTagGenMode.value = next;
    // 选中使用当前/指定预设时,把思考强度切到 auto(沿用所选预设的思考强度),
    // 避免副渠道原先填的 high 等档位意外覆盖预设本身配置;用户之后仍可按需手动改。
    if (next !== 'independent' && editingChannel.value) {
      editingChannel.value.reasoningEffort = '';
    }
    if (next === 'named-preset') refreshStPresetNames();
  },
});
const CHANNEL_TAG_GEN_PRESET_OPTIONS = computed(() => stPresetOptions(editingTagGenPreset.value));
// 深拷贝渠道(纯数据,JSON 即可),切断与 settings 真身的引用
function cloneChannel(ch: ApiChannel): ApiChannel {
  return JSON.parse(JSON.stringify(ch)) as ApiChannel;
}
// 密钥默认隐藏;每次打开/关闭弹窗都复位,避免密钥意外保持明文
const showKey = ref(false);

function normalizeAutoTagNumbers(changed?: 'minImages' | 'maxImages' | Event) {
  settings.autoTag.contextMessages = Math.max(1, Math.floor(Number(settings.autoTag.contextMessages) || 1));
  let minImages = Math.max(0, Math.floor(Number(settings.autoTag.minImages) || 0));
  let maxImages = Math.max(1, Math.floor(Number(settings.autoTag.maxImages) || 1));
  // 用户抬高下限时顺带抬高上限;用户压低上限时顺带压低下限。
  // 这样正在编辑的那一格始终保留用户意图,不会出现 min > max 的瞬时脏配置。
  if (changed === 'minImages') maxImages = Math.max(maxImages, minImages);
  else minImages = Math.min(minImages, maxImages);
  settings.autoTag.minImages = minImages;
  settings.autoTag.maxImages = maxImages;
  settings.autoTag.retryCount = Math.min(5, Math.max(0, Math.floor(Number(settings.autoTag.retryCount) || 0)));
}

/* —— 自定义提示词(UI 照搬柏宝书):列表只读展示,编辑在弹窗里进行。
   空串 = 回落内置默认;是否已自定义按 trim 非空判定。 —— */
interface TagPromptMeta {
  key: keyof AutoTagPrompts;
  label: string;
  hint: string;
  builtin: string;
  macros: { token: string; desc: string }[];
}

// 规范与思维链按后端成对排列:两者必须配对使用(思维链槽位要填的字段,
// 得在同后端规范里有判据和词表),列在一起是为了改一个时能看见另一个。
// 不按当前后端过滤——过滤会让「现在用的是哪份」变成隐式状态,反而更难排查。
//
// ⚠ NAI 只列一对,存的是 naiV5Spec / naiV5Thinking(键名带 V5 是历史包袱,见 settings.ts)。
// 4.5 以下那套单串 tag 的 naiSpec / naiThinking 已随模型列表收窄一起下线,不再列出:
// 可选模型只剩 4.5/V5,那两份永远走不到,列出来只会让人以为还有第二种口径要维护。
//
// 自然语言条件段(autoTag/prompt.ts 的 expandNlSections)对规范与思维链都展开,
// 故 NAI 这两份都挂上这组宏;内置的 NAI 两份正是靠它一份文本兼顾「生成自然语言」开关两侧。
const JAILBREAK_PROMPT_META: TagPromptMeta = {
  key: 'jailbreak',
  label: '破限词',
  hint: '作为置顶 system 附加在自动 tag 请求里，降低副 API 拒答率。留空则用内置默认（与柏宝书同款文本）。全后端通用。',
  builtin: DEFAULT_JAILBREAK_PROMPT,
  macros: [],
};

/* —— 导演模式(NAI 4.5/V5 多模式模组化规范 + 自定义模式 + 导入导出备份) —— */
const directorPresets = computed(() => ensureDirectorPresets());
const directorOptions = computed(() => listDirectorModeOptions(directorPresets.value));
const activeDirectorModeSel = computed<string>({
  get: () => directorPresets.value.activeModeId || 'default',
  set: v => setActiveDirectorMode(v),
});
const directorSelectOptions = computed(() =>
  directorOptions.value.map(o => ({
    value: o.id,
    label: o.builtin ? `[${o.label}]` : o.label,
  })),
);

const directorEditorOpen = ref(false);
const directorEditingModeId = ref<string>('default');
const directorImportInput = ref<HTMLInputElement | null>(null);

function openDirectorEditor(modeId: string) {
  directorEditingModeId.value = modeId;
  directorEditorOpen.value = true;
}

/* —— 独立 NAI 思维链管理 + 模式绑定弹窗 —— */
const thinkingOptions = computed(() => listDirectorThinkingOptions(directorPresets.value));
const activeThinkingId = computed(() =>
  resolveBoundThinkingIdForMode(directorPresets.value, directorPresets.value.activeModeId),
);
const thinkingEditorOpen = ref(false);
const editingThinkingId = ref<string>('default');
const bindingThinkingId = ref<string | null>(null);
const bindingSelection = ref<string[]>([]);

function openThinkingEditor(thinkingId: string) {
  editingThinkingId.value = thinkingId;
  thinkingEditorOpen.value = true;
}

const bindingTargetOption = computed(() =>
  bindingThinkingId.value
    ? thinkingOptions.value.find(t => t.id === bindingThinkingId.value) ?? null
    : null,
);

function openThinkingBinding(thinkingId: string) {
  const opt = thinkingOptions.value.find(t => t.id === thinkingId);
  if (!opt) return;
  bindingThinkingId.value = thinkingId;
  bindingSelection.value = [...opt.boundCustomModeIds];
}

function closeThinkingBinding() {
  bindingThinkingId.value = null;
  bindingSelection.value = [];
}

function toggleBindingMode(modeId: string) {
  const idx = bindingSelection.value.indexOf(modeId);
  if (idx >= 0) bindingSelection.value.splice(idx, 1);
  else bindingSelection.value.push(modeId);
}

function saveThinkingBinding() {
  if (!bindingThinkingId.value) return;
  setThinkingBoundCustomModes(directorPresets.value, bindingThinkingId.value, bindingSelection.value);
  closeThinkingBinding();
}

function boundModeNamesText(opt: {
  lockedBuiltinModeId: string | null;
  boundCustomModeIds: string[];
}): string {
  const parts: string[] = [];
  if (opt.lockedBuiltinModeId) {
    parts.push(`[${directorModeLabel(directorPresets.value, opt.lockedBuiltinModeId)}]`);
  }
  for (const id of opt.boundCustomModeIds) {
    parts.push(directorModeLabel(directorPresets.value, id));
  }
  return parts.join('、');
}

const directorBackupOpen = ref(false);
const directorBackupKind = ref<'export' | 'import'>('export');
const directorBackupItems = ref<BackupSelectableItem[]>([]);
const directorBackupFilters = ref<BackupFilterTab[]>([]);
const directorIncomingConfig = ref<DirectorPresetsConfig | null>(null);

function closeDirectorBackup(): void {
  directorBackupOpen.value = false;
  directorIncomingConfig.value = null;
  directorBackupItems.value = [];
}

function directorKindBadge(kind: ReturnType<typeof listDirectorBackupEntries>[number]['kind']): {
  badge: string;
  subBadge?: string;
  group: string;
} {
  if (kind === 'custom_mode') return { badge: '导演模式', subBadge: '自定义', group: 'custom' };
  if (kind === 'custom_thinking') return { badge: '思维链', subBadge: '自定义', group: 'custom' };
  if (kind === 'builtin_mode') return { badge: '导演模式', subBadge: '内置', group: 'builtin' };
  return { badge: '思维链', subBadge: '内置', group: 'builtin' };
}

function exportDirectorPresets() {
  const editedEntries = listDirectorBackupEntries(directorPresets.value);
  const allEntries = listDirectorBackupEntries(directorPresets.value, undefined, {
    includeUnmodifiedBuiltins: true,
  });
  const editedKeys = new Set(editedEntries.map(e => e.key));
  const hasEdited = editedKeys.size > 0;
  directorBackupKind.value = 'export';
  directorIncomingConfig.value = null;
  directorBackupFilters.value = [
    { value: 'all', label: '全部' },
    { value: 'custom', label: '自定义' },
    { value: 'builtin', label: '内置' },
  ];
  directorBackupItems.value = allEntries.map(e => {
    const meta = directorKindBadge(e.kind);
    return {
      key: e.key,
      name: e.name,
      badge: meta.badge,
      subBadge: e.builtin && editedKeys.has(e.key) ? '已编辑' : meta.subBadge,
      group: meta.group,
      defaultChecked: hasEdited ? editedKeys.has(e.key) : true,
    };
  });
  directorBackupOpen.value = true;
}

async function onDirectorImportChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const toastr = (globalThis as Record<string, any>).toastr;
  try {
    const parsed = parseDirectorPresetsBackup(await file.text());
    const entries = listDirectorBackupEntries(parsed, directorPresets.value);
    if (!entries.length) {
      toastr?.info?.('该备份文件里没有可导入的导演模式或思维链条目', '导演模式');
      return;
    }
    directorBackupKind.value = 'import';
    directorIncomingConfig.value = parsed;
    directorBackupFilters.value = [];
    directorBackupItems.value = entries.map(e => {
      const meta = directorKindBadge(e.kind);
      return {
        key: e.key,
        name: e.name,
        badge: meta.badge,
        subBadge: e.builtin ? '内置修改' : '自定义',
        conflict: e.conflict,
        defaultChecked: true,
      };
    });
    directorBackupOpen.value = true;
  } catch (err) {
    toastr?.error?.(err instanceof Error ? err.message : String(err), '导入导演模式失败');
  }
}

function handleDirectorBackupConfirm(payload: {
  selectedKeys: Set<string>;
  mode: BackupModalImportMode;
  duplicateStrategy: BackupModalDupStrategy;
}) {
  const toastr = (globalThis as Record<string, any>).toastr;
  if (directorBackupKind.value === 'export') {
    try {
      const json = serializeDirectorPresetsBackup(
        directorPresets.value,
        payload.selectedKeys,
        settings.autoTag.prompts.naiV5Thinking.trim() || DEFAULT_NAI_V5_THINKING,
      );
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `柏宝绘_导演模式备份_${stamp}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      closeDirectorBackup();
      toastr?.success?.(`已导出 ${payload.selectedKeys.size} 项导演模式 / 思维链`, '导演模式');
    } catch (err) {
      toastr?.error?.(err instanceof Error ? err.message : String(err), '导出失败');
    }
    return;
  }

  const incoming = directorIncomingConfig.value;
  if (!incoming) return;
  const { next, summary } = applyDirectorPresetsImport(directorPresets.value, incoming, {
    mode: payload.mode,
    duplicateStrategy: payload.duplicateStrategy,
    selectedKeys: payload.selectedKeys,
  });
  settings.autoTag.directorPresets = next;
  for (const artist of settings.nai.artistPresets) {
    if (artist.boundDirectorMode && !isValidDirectorModeId(next, artist.boundDirectorMode)) {
      artist.boundDirectorMode = undefined;
    }
  }
  closeDirectorBackup();
  const parts: string[] = [];
  if (summary.added) parts.push(`新增 ${summary.added} 项`);
  if (summary.overwritten) parts.push(`覆盖 ${summary.overwritten} 项`);
  if (summary.skipped) parts.push(`跳过 ${summary.skipped} 项`);
  toastr?.success?.(parts.join('，') || '导入完成', '导演模式');
}

// 正在编辑的提示词;draft 是草稿,点「完成」才写回 settings(取消则丢弃)。
const editingTagPrompt = ref<TagPromptMeta | null>(null);
const tagPromptDraft = ref('');
const tagPromptArea = ref<InstanceType<typeof BbiTextarea> | null>(null);

// 该条是否已自定义(非空即视为已覆盖内置)
function isTagPromptCustom(key: keyof AutoTagPrompts): boolean {
  return settings.autoTag.prompts[key].trim().length > 0;
}

function openTagPrompt(meta: TagPromptMeta) {
  editingTagPrompt.value = meta;
  // 已自定义→载入用户内容;未自定义→预填内置模板,方便直接在其上改
  tagPromptDraft.value = settings.autoTag.prompts[meta.key].trim() || meta.builtin;
}
function closeTagPrompt() {
  editingTagPrompt.value = null;
  tagPromptDraft.value = '';
}
function saveTagPrompt() {
  const meta = editingTagPrompt.value;
  if (!meta) return;
  // 草稿与内置完全一致→存空串(回落内置),避免把模板冗余存进设置、也便于显示「默认」
  const v = tagPromptDraft.value.trim();
  settings.autoTag.prompts[meta.key] = v === meta.builtin.trim() ? '' : tagPromptDraft.value;
  closeTagPrompt();
}
// 「恢复默认」:把草稿重置回内置模板(保存后即回落内置)
function resetTagPromptDraft() {
  if (editingTagPrompt.value) tagPromptDraft.value = editingTagPrompt.value.builtin;
}
// 点宏标签 → 插入到文本框光标处(无焦点则追加到末尾);光标定位由组件内部处理
function insertTagMacro(token: string) {
  tagPromptArea.value?.insertAtCursor(token);
}

// 排除参数:内部存 string[],编辑时用逗号分隔的单行文本承载,读/写两向转换。
const excludeParamsText = computed<string>({
  get: () => editingChannel.value?.excludeParams.join(', ') ?? '',
  set: v => {
    const ch = editingChannel.value;
    if (!ch) return;
    ch.excludeParams = v
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  },
});

function addChannel() {
  showKey.value = false;
  editingId.value = null; // null = 新建,完成时 push
  editingChannel.value = newChannel(); // 草稿,尚未进 settings
  editingTagGenMode.value = 'independent';
  editingTagGenPreset.value = '';
}
function openChannel(id: string) {
  const src = settings.channels.find(c => c.id === id);
  if (!src) return;
  showKey.value = false;
  editingId.value = id;
  editingChannel.value = cloneChannel(src); // 编辑草稿副本,不动真身
  refreshStPresetNames();
  const prefs = settings.apiPresets.channels[id];
  editingTagGenMode.value = prefs?.mode ?? 'independent';
  editingTagGenPreset.value = prefs?.presetName ?? '';
}
/** 取消(× / 点遮罩):丢弃草稿,不写回 settings(无论新建还是编辑,改动都作废)。 */
function closeChannel() {
  showKey.value = false;
  editingId.value = null;
  editingChannel.value = null;
}
/** 完成:把草稿写回 settings —— 新建则 push,编辑则按 id 覆盖。此时才触发存盘。 */
function confirmChannel() {
  const draft = editingChannel.value;
  if (draft) {
    draft.timeoutSec =
      Number.isFinite(draft.timeoutSec) && draft.timeoutSec > 0
        ? Math.floor(draft.timeoutSec)
        : 180;
    const list = settings.channels;
    if (editingId.value) {
      const idx = list.findIndex(c => c.id === editingId.value);
      if (idx >= 0) list[idx] = draft;
      else list.push(draft); // 编辑期间原渠道被删等异常 → 兜底为新增
    } else {
      list.push(draft);
    }
    if (editingTagGenMode.value === 'independent') {
      delete settings.apiPresets.channels[draft.id];
    } else {
      settings.apiPresets.channels[draft.id] = {
        mode: editingTagGenMode.value,
        presetName: editingTagGenMode.value === 'named-preset' ? editingTagGenPreset.value : '',
      };
    }
  }
  showKey.value = false;
  editingId.value = null;
  editingChannel.value = null;
}
// 删除渠道前的二次确认:点删除先开确认弹窗,确认后才真正删。
const confirmDeleteOpen = ref(false);
function askRemoveChannel() {
  confirmDeleteOpen.value = true;
}
function confirmRemoveChannel() {
  confirmDeleteOpen.value = false;
  // 删除针对「已有渠道」(editingId);新建草稿尚未入库,等同直接丢弃草稿
  if (editingId.value) removeChannel(editingId.value);
  editingId.value = null;
  editingChannel.value = null;
}
function removeChannel(id: string) {
  const list = settings.channels;
  const idx = list.findIndex(c => c.id === id);
  if (idx >= 0) list.splice(idx, 1);
  delete settings.apiPresets.channels[id];
  // 清理指派:生成 tag 若指派了该渠道则清空(回落跟随主 API)
  if (settings.assignments.tagGen === id) settings.assignments.tagGen = '';
}

const testing = ref<Record<string, string>>({});
async function doTest(ch: ApiChannel) {
  testing.value[ch.id] = '测试中…';
  const r = await testChannel(ch);
  testing.value[ch.id] = r.message;
}

// 各渠道拉取到的模型列表 + 拉取状态
const models = ref<Record<string, string[]>>({});
const loadingModels = ref<Record<string, boolean>>({});
async function pullModels(ch: ApiChannel) {
  loadingModels.value[ch.id] = true;
  testing.value[ch.id] = '';
  try {
    const list = await fetchModels(ch);
    models.value[ch.id] = list;
    if (list.length && !ch.model) ch.model = list[0];
    if (!list.length) testing.value[ch.id] = '未返回任何模型';
  } catch (e) {
    testing.value[ch.id] = e instanceof Error ? e.message : String(e);
  } finally {
    loadingModels.value[ch.id] = false;
  }
}

/* —— 排除角色:勾选的角色名(含重名卡)的聊天里,自动 tag 全流程停用。
   名单与柏宝书共享(见 state/settings.ts 的共享存储),任一端改动自动同步。
   按「名字」排除,同名卡是一批一起排除。列表很长时易卡,故:① 仅在弹窗打开时取/去重角色名;
   ② 带搜索框过滤;③ 用 v-show + 子串匹配,渲染量随搜索收敛。 —— */
const excludeOpen = ref(false);
const excludeSearch = ref('');

// 弹窗打开时一次性算出去重后的角色名(按名排序),关闭后不再持有,避免常驻大列表。
const charNames = computed<string[]>(() => {
  if (!excludeOpen.value) return [];
  const chars = getContext()?.characters ?? [];
  const seen = new Set<string>();
  for (const c of chars) {
    const n = c?.name?.trim();
    if (n) seen.add(n);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'zh'));
});

// 过滤:空搜索显示全部;否则大小写不敏感子串匹配
const filteredCharNames = computed<string[]>(() => {
  const q = excludeSearch.value.trim().toLowerCase();
  if (!q) return charNames.value;
  return charNames.value.filter(n => n.toLowerCase().includes(q));
});

function openExclude() {
  excludeSearch.value = '';
  excludeOpen.value = true;
}
function closeExclude() {
  excludeOpen.value = false;
}
function isExcluded(name: string): boolean {
  return settings.excludes.excludedChars.includes(name);
}
function toggleExcluded(name: string) {
  const list = settings.excludes.excludedChars;
  const idx = list.indexOf(name);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(name);
}

/* —— 排除世界书:tag 生成副 API 不带这些整本世界书的条目。复刻排除角色的搜索+勾选弹窗;
   世界书名从 ST 的 getWorldInfoNames()(全部已加载的世界书文件)取。 —— */
const excludeWorldOpen = ref(false);
const excludeWorldSearch = ref('');

// 旧版 ST(如 1.13.5)的 getContext() 没有 getWorldInfoNames,退而从主页面世界书
// 下拉框 #world_editor_select 读选项文本(value="" 是占位项,跳过)。
function readWorldNamesFromDom(): string[] {
  const opts = document.querySelectorAll<HTMLOptionElement>('#world_editor_select option');
  const out: string[] = [];
  for (const o of opts) {
    if (o.value !== '' && o.textContent) out.push(o.textContent);
  }
  return out;
}

// 弹窗打开时一次性取世界书名(去重去空、按名排序);关闭后不持有。
const worldNames = computed<string[]>(() => {
  if (!excludeWorldOpen.value) return [];
  const getNames = getContext()?.getWorldInfoNames;
  const names = getNames ? getNames() : readWorldNamesFromDom();
  const seen = new Set<string>();
  for (const n of names) {
    const t = n?.trim();
    if (t) seen.add(t);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'zh'));
});

const filteredWorldNames = computed<string[]>(() => {
  const q = excludeWorldSearch.value.trim().toLowerCase();
  if (!q) return worldNames.value;
  return worldNames.value.filter(n => n.toLowerCase().includes(q));
});

function openExcludeWorld() {
  excludeWorldSearch.value = '';
  excludeWorldOpen.value = true;
}
function closeExcludeWorld() {
  excludeWorldOpen.value = false;
}
function isWorldExcluded(name: string): boolean {
  return settings.excludes.excludedWorldNames.includes(name);
}
function toggleWorldExcluded(name: string) {
  const list = settings.excludes.excludedWorldNames;
  const idx = list.indexOf(name);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(name);
}

/* —— 排除世界书条目:按条目名(comment)过滤,复刻清洗标签的输入框+chips。
   规则当正则,普通名字即包含匹配;编译失败降级子串。 —— */
const wiPatternDraft = ref('');
function addWiPattern() {
  const pat = wiPatternDraft.value.trim();
  if (!pat) {
    wiPatternDraft.value = '';
    return;
  }
  if (!settings.excludes.excludedWorldInfoPatterns.includes(pat)) {
    settings.excludes.excludedWorldInfoPatterns.push(pat);
  }
  wiPatternDraft.value = '';
}
function removeWiPattern(pat: string) {
  const idx = settings.excludes.excludedWorldInfoPatterns.indexOf(pat);
  if (idx >= 0) settings.excludes.excludedWorldInfoPatterns.splice(idx, 1);
}

/* —— 自定义清洗标签:用户填标签名(如 snow),清洗正文时把 <snow>…</snow> 整块删掉。
   与柏宝书同名单共享(柏宝书配的清洗标签,绘里同样生效)。 —— */
const stripTagDraft = ref('');
function addStripTag() {
  const tag = sanitizeTagName(stripTagDraft.value);
  if (!tag) {
    stripTagDraft.value = '';
    return;
  }
  if (!settings.excludes.customStripTags.includes(tag)) settings.excludes.customStripTags.push(tag);
  stripTagDraft.value = '';
}
function removeStripTag(tag: string) {
  const idx = settings.excludes.customStripTags.indexOf(tag);
  if (idx >= 0) settings.excludes.customStripTags.splice(idx, 1);
}

/* —— 模型可搜索下拉(combobox):输入框既是当前值也是过滤词,聚焦弹出过滤列表 —— */
const modelMenuOpen = ref(false);
const modelQuery = ref(''); // 聚焦后用户输入的过滤词;失焦时清空
// 已拉取到的当前渠道模型列表
const modelList = computed<string[]>(() => {
  const id = editingChannel.value?.id;
  return id ? models.value[id] ?? [] : [];
});
// 过滤:有 query 按子串(大小写不敏感)过滤;为空则显示全部。性能上限 200 条,避免超长列表卡顿。
const filteredModels = computed<string[]>(() => {
  const q = modelQuery.value.trim().toLowerCase();
  const list = modelList.value;
  const out = q ? list.filter(m => m.toLowerCase().includes(q)) : list;
  return out.slice(0, 200);
});
function openModelMenu() {
  modelQuery.value = '';
  modelMenuOpen.value = true;
}
function pickModel(m: string) {
  if (editingChannel.value) editingChannel.value.model = m;
  modelMenuOpen.value = false;
  modelQuery.value = '';
}
// 失焦延迟关闭,让 option 的 mousedown/click 先生效
function closeModelMenuSoon() {
  setTimeout(() => {
    modelMenuOpen.value = false;
    modelQuery.value = '';
  }, 150);
}

/* —— 画集特典盲盒设置与词库管理 —— */
const bonusSettings = computed(() => ensureBonusSettings());
const bonusModeSel = computed<string>({
  get: () => bonusSettings.value.mode,
  set: v => (bonusSettings.value.mode = v as BonusTriggerMode),
});
const bonusApiModeSel = computed<string>({
  get: () => bonusSettings.value.apiMode,
  set: v => (bonusSettings.value.apiMode = v as BonusApiMode),
});
const bonusChannelSel = computed<string>({
  get: () => bonusSettings.value.channelId,
  set: v => (bonusSettings.value.channelId = v),
});
const bonusBoxThemeSel = computed<string>({
  get: () => bonusSettings.value.boxTheme,
  set: v => (bonusSettings.value.boxTheme = v as BonusBoxTheme),
});
const BONUS_CHANNEL_OPTIONS = computed(() => [
  { value: '', label: '复用生图副 API（默认）' },
  ...settings.channels.map(c => ({ value: c.id, label: c.name || '未命名渠道' })),
]);

const bonusLibraryOpen = ref(false);
const bonusLibraryBusy = ref(false);
const BonusLibraryModal = shallowRef<typeof import('@/components/BonusLibraryModal.vue')['default']>();
const bonusCategories = computed<BonusCategoryMeta[]>(() => listAllBonusCategories(bonusSettings.value));
const bonusEditorDefaultCategory = ref<BonusCategory>('daily');

async function openBonusLibrary(): Promise<void> {
  if (bonusLibraryBusy.value) return;
  bonusLibraryBusy.value = true;
  try {
    const [component] = await Promise.all([import('@/components/BonusLibraryModal.vue'), loadBonusPresetPack()]);
    BonusLibraryModal.value = component.default;
    bonusLibraryOpen.value = true;
  } catch {
    toastr.error('特典词库读取失败，请重试', '画集特典');
  } finally {
    bonusLibraryBusy.value = false;
  }
}

const bonusEditorOpen = ref(false);
const editingBonusPreset = ref<BonusPreset | null>(null);
const bonusImportInput = ref<HTMLInputElement | null>(null);

function normalizeBonusProb(): void {
  const n = Math.round(Number(bonusSettings.value.probability) || 35);
  bonusSettings.value.probability = Math.min(100, Math.max(5, n));
}

function openBonusEditor(preset: BonusPreset | null, defaultCategory?: BonusCategory): void {
  editingBonusPreset.value = preset;
  bonusEditorDefaultCategory.value = defaultCategory || 'daily';
  bonusEditorOpen.value = true;
}

function saveBonusPreset(data: Omit<BonusPreset, 'id' | 'builtin'>, id?: string): void {
  const cfg = bonusSettings.value;
  if (!id) {
    cfg.customPresets.push({
      id: `bn_custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ...data,
      builtin: false,
    });
    toastr.success(`已添加自定义特典「${data.name}」`, '画集特典');
  } else if (editingBonusPreset.value?.builtin) {
    writeBuiltinBonusOverride(cfg, id, data, true);
    toastr.success(`已更新内置特典「${data.name}」`, '画集特典');
  } else {
    const idx = cfg.customPresets.findIndex(c => c.id === id);
    if (idx >= 0) {
      cfg.customPresets[idx] = { id, ...data, builtin: false };
      toastr.success(`已更新自定义特典「${data.name}」`, '画集特典');
    }
  }
  bonusEditorOpen.value = false;
}

function resetBuiltinBonusPreset(id: string): void {
  delete bonusSettings.value.builtinOverrides[id];
  toastr.success('已恢复该特典的出厂默认设置', '画集特典');
  bonusEditorOpen.value = false;
}

async function deleteCustomBonusPreset(id: string): Promise<void> {
  const target = bonusSettings.value.customPresets.find(c => c.id === id);
  const name = target?.name ? `「${target.name}」` : '该自定义特典';
  const ok = await confirmDialog({
    title: '删除自定义特典',
    text: `确定要删除自定义特典${name}吗？删除后无法恢复。`,
    confirmText: '确认删除',
    tone: 'danger',
  });
  if (!ok) return;
  bonusSettings.value.customPresets = bonusSettings.value.customPresets.filter(c => c.id !== id);
  toastr.success(`已删除自定义特典${name}`, '画集特典');
  bonusEditorOpen.value = false;
}

const bonusBackupOpen = ref(false);
const bonusBackupKind = ref<'export' | 'import'>('export');
const bonusBackupItems = ref<BackupSelectableItem[]>([]);
const bonusBackupFilters = ref<BackupFilterTab[]>([]);
const bonusIncomingLibrary = ref<BonusBackupLibrary | null>(null);

const bonusImportHasCustomCats = ref(false);
const bonusImportCatStrategy = ref<BonusImportCategoryStrategy>('single');
const bonusImportSingleMode = ref<'new' | 'existing'>('new');
const bonusImportTargetCat = ref<BonusCategory>('daily');
const bonusImportNewCatName = ref('');
const bonusImportNewCatBase = ref<BonusBuiltinCategory>('daily');
const bonusImportNewCatNsfw = ref(false);

const bonusCanCreateImportCat = computed(() => canAddCustomBonusCategory(bonusSettings.value));
const bonusImportTargetOptions = computed(() =>
  bonusCategories.value.map(c => ({
    value: c.id,
    label: !c.builtin && c.isNsfw ? `${c.name}（私密）` : c.name,
  })),
);
const BONUS_BASE_CAT_OPTIONS = BONUS_BUILTIN_CATEGORIES.map(id => ({
  value: id,
  label: BONUS_CATEGORY_LABELS[id],
}));

function closeBonusBackup(): void {
  bonusBackupOpen.value = false;
  bonusIncomingLibrary.value = null;
  bonusBackupItems.value = [];
}

async function exportBonusPresets(preselectedIds?: Set<string>): Promise<void> {
  try {
    await loadBonusPresetPack();
  } catch {
    toastr.error('特典词库读取失败，请重试', '画集特典');
    return;
  }
  const all = listAllBonusPresets(bonusSettings.value);
  const displayTitles = getBonusDisplayTitles(all);
  const customOrEditedIds = new Set(
    all
      .filter(p => !p.builtin || isBuiltinBonusEdited(bonusSettings.value, p.id))
      .map(p => p.id),
  );
  const hasCustomOrEdited = customOrEditedIds.size > 0;
  bonusBackupKind.value = 'export';
  bonusIncomingLibrary.value = null;
  bonusBackupFilters.value = [
    { value: 'all', label: '全部' },
    { value: 'custom', label: '自定义与已改' },
    ...bonusCategories.value.map(c => ({ value: c.id, label: c.name })),
  ];
  bonusBackupItems.value = [
    ...all.filter(p => !p.builtin),
    ...all.filter(p => p.builtin && isBuiltinBonusEdited(bonusSettings.value, p.id)),
    ...all.filter(p => p.builtin && !isBuiltinBonusEdited(bonusSettings.value, p.id)),
  ].map(p => {
    const isEdited = !p.builtin || isBuiltinBonusEdited(bonusSettings.value, p.id);
    return {
      key: p.id,
      name: displayTitles.get(p.id) ?? p.name,
      badge: getBonusCategoryLabel(bonusSettings.value, p.category),
      subBadge: !p.builtin ? '自定义' : isEdited ? '已改' : '内置',
      group: isEdited ? ['custom', p.category] : [p.category],
      defaultChecked: preselectedIds
        ? preselectedIds.has(p.id)
        : hasCustomOrEdited
          ? customOrEditedIds.has(p.id)
          : true,
    };
  });
  bonusBackupOpen.value = true;
}

async function onBonusImportChange(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    await loadBonusPresetPack();
    const lib = parseBonusBackupLibrary(await file.text());
    const entries = listBonusBackupEntries(lib, bonusSettings.value);
    const displayTitles = getBonusDisplayTitles(entries);
    if (!entries.length) {
      toastr.info('该备份文件里没有可导入的盲盒词条', '画集特典');
      return;
    }
    const hasCustom = hasIncomingCustomCategories(lib);
    bonusBackupKind.value = 'import';
    bonusIncomingLibrary.value = lib;
    bonusImportHasCustomCats.value = hasCustom;
    // 含自定义分类时默认「归入单一分类」防爆收口；纯基础类包默认按原大类直通（仍可一键切到归入单一分类）
    bonusImportCatStrategy.value = hasCustom ? 'single' : 'base';
    bonusImportSingleMode.value = bonusCanCreateImportCat.value ? 'new' : 'existing';
    bonusImportTargetCat.value = 'daily';
    bonusImportNewCatName.value = suggestImportCategoryName(file.name);
    bonusImportNewCatBase.value = 'daily';
    bonusImportNewCatNsfw.value = Boolean(lib.customCategories?.length && lib.customCategories.every(c => c.isNsfw));
    bonusBackupFilters.value = [];
    bonusBackupItems.value = entries.map(item => ({
      key: item.id,
      name: displayTitles.get(item.id) ?? item.name,
      badge: item.categoryLabel,
      subBadge: item.builtin ? '内置修改' : '自定义',
      conflict: item.conflict,
      defaultChecked: true,
    }));
    bonusBackupOpen.value = true;
  } catch (err) {
    toastr.error(err instanceof Error ? err.message : '导入失败', '画集特典');
  }
}

function handleBonusBackupConfirm(payload: {
  selectedKeys: Set<string>;
  mode: BackupModalImportMode;
  duplicateStrategy: BackupModalDupStrategy;
}): void {
  if (bonusBackupKind.value === 'export') {
    const json = serializeBonusBackup(bonusSettings.value, payload.selectedKeys);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `柏宝绘_画集特典词库_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    closeBonusBackup();
    toastr.success(`已导出 ${payload.selectedKeys.size} 套画集特典词条`, '画集特典');
    return;
  }

  const incoming = bonusIncomingLibrary.value;
  if (!incoming) return;
  const useSingleNew =
    bonusImportCatStrategy.value === 'single' &&
    bonusImportSingleMode.value === 'new' &&
    bonusCanCreateImportCat.value;
  if (useSingleNew && !bonusImportNewCatName.value.trim()) {
    toastr.warning('请填写新建合集分类的名称，或改选归入已有分类', '画集特典');
    return;
  }

  const { next, summary } = applyBonusBackupImport(bonusSettings.value, incoming, {
    mode: payload.mode,
    duplicateStrategy: payload.duplicateStrategy,
    selectedIds: payload.selectedKeys,
    categoryStrategy: bonusImportCatStrategy.value,
    targetCategoryId:
      bonusImportCatStrategy.value === 'single' && !useSingleNew ? bonusImportTargetCat.value : undefined,
    newCategoryName: useSingleNew ? bonusImportNewCatName.value.trim() : undefined,
    newCategoryBase: useSingleNew ? bonusImportNewCatBase.value : undefined,
    newCategoryIsNsfw: useSingleNew ? bonusImportNewCatNsfw.value : undefined,
  });
  settings.autoTag.bonus = next;
  closeBonusBackup();
  const parts: string[] = [];
  if (summary.added) parts.push(`新增 ${summary.added} 套`);
  if (summary.overwritten) parts.push(`覆盖 ${summary.overwritten} 套`);
  if (summary.skipped) parts.push(`跳过 ${summary.skipped} 套`);
  if (summary.createdCategories.length) parts.push(`新建分类「${summary.createdCategories.join('、')}」`);
  if (summary.overflowToBaseCount) {
    parts.push(`${summary.overflowToBaseCount} 个超出 ${MAX_BONUS_CATEGORIES} 上限的分类已归回基础大类`);
  }
  toastr.success(parts.join('，') || '导入完成', '画集特典');
}

const updateConfirmOpen = ref(false);
onMounted(() => {
  refreshStPresetNames();
  void checkForUpdate();
});

function openUpdateConfirm() {
  if (updateState.available) updateConfirmOpen.value = true;
}

async function confirmUpdate() {
  updateConfirmOpen.value = false;
  const toastr = (globalThis as Record<string, any>).toastr;
  try {
    const result = await performUpdate();
    if (result === 'current') toastr?.info?.('当前安装分支已是最新版本', '柏宝绘');
    if (result === 'updated') toastr?.success?.('更新成功,正在刷新页面…', '柏宝绘');
  } catch (error) {
    toastr?.error?.(`更新失败:${error instanceof Error ? error.message : String(error)}`, '柏宝绘');
  }
}
</script>

<template>
  <section class="bbi-page">
    <!-- 标题行右端显示版本号;有更新时旁边出现更新按钮。 -->
    <div class="bbi-page-head">
      <h2 class="bbi-title bbi-title-sub">设置</h2>
      <div class="bbi-ver-row">
        <button
          class="bbi-ver"
          type="button"
          :disabled="updateState.checking"
          :title="updateState.checking ? '正在检查更新' : '点击检查更新'"
          @click="checkForUpdate(true)"
        >
          v{{ updateState.current || '—' }}
        </button>
        <button
          v-if="updateState.available"
          class="bbi-btn bbi-btn-primary bbi-btn-sm"
          type="button"
          :disabled="updateState.updating"
          :title="`更新到 v${updateState.latest}`"
          @click="openUpdateConfirm"
        >
          {{ updateState.updating ? '更新中…' : '更新' }}
        </button>
      </div>
    </div>
    <hr class="bbi-rule" />

    <!-- 总开关:整个插件的主控。全页唯一的大号滑动开关,与下方各项的小复选框拉开层级。 -->
    <div class="bbi-master" :class="{ 'is-off': !settings.enabled }">
      <span class="bbi-master-spine" aria-hidden="true"></span>
      <span id="bbi-master-title" class="bbi-master-title">柏宝绘·文生图</span>
      <button
        type="button"
        role="switch"
        aria-labelledby="bbi-master-title"
        class="bbi-toggle"
        :class="{ 'is-on': settings.enabled }"
        :aria-checked="settings.enabled"
        :title="settings.enabled ? '点击停用' : '点击启用'"
        @click="settings.enabled = !settings.enabled"
      >
        <span class="bbi-toggle-knob"></span>
      </button>
    </div>

    <SectionTabs v-model="activeSection" :options="SETTINGS_SECTIONS" label="设置分类">
      <div v-if="activeSection === 'general'" class="bbi-sections">
        <Collapsible title="界面与入口" :open="false" lazy>
          <div class="bbi-select-row">
            <span class="bbi-field-label">主题</span>
            <BbiSelect v-model="themeSel" :options="THEMES" aria-label="主题" />
          </div>

          <div class="bbi-select-row">
            <span class="bbi-field-label">导航位置</span>
            <BbiSelect v-model="navSel" :options="NAV_OPTIONS" aria-label="导航位置" />
          </div>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">移动端点当前页导航关窗</span>
            <input v-model="ui.navTapClose" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">移动端再点一下当前所在页的导航按钮即可关闭整个窗口,省得去够右上角的 ×。怕误触可关。</p>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">在 ST 顶栏显示按钮</span>
            <input v-model="ui.showTopBar" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">在酒馆顶部导航栏加一个快速打开柏宝绘的按钮。左下角魔杖入口照旧保留。</p>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">显示屏幕悬浮球</span>
            <input v-model="ui.showOrb" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">在屏幕边缘挂一枚可拖动的悬浮球,点击即开柏宝绘。拖到中间可常驻悬浮,拖近左右边缘则吸附贴边。</p>

          <!-- 悬浮球外观:配置项多,开启后才收进小分组 -->
          <Collapsible v-if="ui.showOrb" title="悬浮球外观" :open="false" lazy>
            <div class="bbi-select-row">
              <span class="bbi-field-label">形状</span>
              <BbiSelect v-model="orbShapeSel" :options="ORB_SHAPES" aria-label="悬浮球形状" />
            </div>

            <div class="bbi-field">
              <div class="bbi-field-head">
                <span class="bbi-field-label">大小</span>
                <span class="bbi-field-value">{{ ui.orbSize }}px</span>
              </div>
              <input class="bbi-range" type="range" min="32" max="80" step="1" v-model.number="ui.orbSize" />
            </div>

            <div class="bbi-field">
              <div class="bbi-field-head">
                <span class="bbi-field-label">静止透明度</span>
                <span class="bbi-field-value">{{ ui.orbOpacity }}%</span>
              </div>
              <input class="bbi-range" type="range" min="20" max="100" step="1" v-model.number="ui.orbOpacity" />
              <p class="bbi-field-hint">悬浮球静止时的不透明度;唤起 / 拖动时一律全显。</p>
            </div>

            <div class="bbi-field">
              <div class="bbi-field-head">
                <span class="bbi-field-label">自定义图标</span>
              </div>
              <input class="bbi-input" type="text" v-model="ui.orbImage" placeholder="ST 服务器图片路径" spellcheck="false" />
              <p class="bbi-field-hint">留空用默认画笔图标。</p>
            </div>
          </Collapsible>
        </Collapsible>

        <Collapsible title="图片显示与保存" :open="false" lazy>
          <label class="bbi-switch-row">
            <span class="bbi-field-label">自动转为 JPG 节省空间</span>
            <input v-model="settings.storage.saveAsJpeg" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">
            开启后，生成的 PNG 原图将自动压缩为轻量 JPG 格式存入酒馆，体积约为原图的 10%～20%，大幅减少存储占用。
          </p>

          <div class="bbi-sub-switch-wrap" :class="{ 'is-disabled': !settings.storage.saveAsJpeg }">
            <label class="bbi-switch-row bbi-sub-switch-row">
              <span class="bbi-field-label">压缩后仍保留生图元数据（写入 EXIF）</span>
              <input
                v-model="settings.storage.keepJpegExif"
                type="checkbox"
                class="bbi-checkbox"
                :disabled="!settings.storage.saveAsJpeg"
              />
            </label>
            <p class="bbi-field-hint">
              <template v-if="!settings.storage.keepJpegExif">
                <strong>当前关闭（推荐防泄露）</strong>：压缩为 JPG 时彻底清除图片文件内的画师串与提示词信息，把图片发给他人无泄露风险（读图器也无法再从该 JPG 文件中提取参数）。
              </template>
              <template v-else>
                <strong>当前开启</strong>：压缩时将生图参数与画师串写入 JPG 的 EXIF <code>UserComment</code> 段，方便日后在柏宝绘「原图导入」或支持 EXIF 解析的专用外部工具中读取（NAI 官网仅支持 PNG 通道，无法直接读取 JPG）；<strong>注意：若将此 JPG 原文件发给他人，对方仍可通过 EXIF 工具查看你的提示词。</strong>
              </template>
            </p>
            <p class="bbi-field-hint bbi-micro-note">
              注：无论此项开关如何，柏宝绘都会在你的酒馆本地单独保存一份轻量侧写记录供「图库」与楼层卡片随时查看提示词（该记录留在酒馆内，不会嵌进图片文件随图发出）。
            </p>
          </div>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">楼层图片默认折叠</span>
            <input v-model="settings.ui.autoCollapseImages" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">
            开启后图片默认收成一条细条,点击才展开,适合在外面玩时防窥。在卡片上手动展开/折叠过的以手动状态为准(刷新页面后重置)。
          </p>

          <div class="bbi-select-row">
            <span class="bbi-field-label">楼层图片显示大小</span>
            <BbiSelect v-model="imageDisplaySel" :options="IMAGE_DISPLAY_OPTIONS" aria-label="楼层图片显示大小" />
          </div>
          <p class="bbi-field-hint">
            只管图片在聊天里显示多大,主要针对电脑宽屏;不改出图分辨率与横竖,也不改图片文件本身。
            手机等窄屏本来就由宽度限住,基本不受影响。「铺满楼层宽度」即旧版效果。
          </p>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">楼层图片沉浸显示</span>
            <input v-model="settings.ui.immersiveImages" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">
            开启后图片上不显示菜单和翻页,点一下图片才出现,点别处收起;出现时再点图片看大图。
          </p>
        </Collapsible>

        <Collapsible title="版本更新说明" :open="false" lazy>
          <div class="bbi-field">
            <h3 class="bbi-field-label">v0.3.9-tt.16</h3>
            <p class="bbi-field-hint">合入冬雪版 0.0.8 的特典分类管理和开盒阵容记忆。14 份特典去重后新增 218 套，沿用附件原文。同名词条在词库和开盒界面用序号区分。</p>
          </div>
          <div class="bbi-field">
            <h3 class="bbi-field-label">v0.3.9-tt.15</h3>
            <p class="bbi-field-hint">合入冬雪版 0.0.7.2 的词库备份。画师串、导演模式与思维链、画集特典可勾选条目导入或导出，兼容旧备份。新增 15 套日常自拍与生活照、159 套旅行照片，打开特典时载入。</p>
          </div>
        </Collapsible>
      </div>

      <div v-else-if="activeSection === 'generation'" class="bbi-sections">
        <div class="bbi-select-row">
          <span class="bbi-field-label">出图后端</span>
          <BbiSelect v-model="backendSel" :options="BACKEND_OPTIONS" aria-label="出图后端" />
        </div>

        <Collapsible title="自动生成 tag" :open="false" lazy>
          <label class="bbi-switch-row">
            <span class="bbi-field-label">自动生成 tag</span>
            <input v-model="settings.autoTag.enabled" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">AI 正文生成后自动判断该楼是否需要插图,需要就写入生图 tag。</p>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">自动生成图片</span>
            <input v-model="settings.autoTag.autoGenerate" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">写入 tag 后立即按当前出图渠道自动出图;关闭则只写 tag,在卡片上手动生成。</p>

          <label class="bbi-num-row">
            <span class="bbi-field-label">携带最近 AI 楼数</span>
            <input
              v-model.number="settings.autoTag.contextMessages"
              class="bbi-input bbi-num"
              type="number"
              min="1"
              step="1"
              @change="normalizeAutoTagNumbers"
            />
          </label>
          <p class="bbi-field-hint">按 AI 故事楼计数,中间的 user 楼一并携带；两种生成方式共用此范围。</p>

          <label class="bbi-num-row">
            <span class="bbi-field-label">单楼最少图片数</span>
            <input
              v-model.number="settings.autoTag.minImages"
              class="bbi-input bbi-num"
              type="number"
              min="0"
              :max="settings.autoTag.maxImages"
              step="1"
              @change="normalizeAutoTagNumbers('minImages')"
            />
          </label>

          <label class="bbi-num-row">
            <span class="bbi-field-label">单楼最多图片数</span>
            <input
              v-model.number="settings.autoTag.maxImages"
              class="bbi-input bbi-num"
              type="number"
              :min="Math.max(1, settings.autoTag.minImages)"
              step="1"
              @change="normalizeAutoTagNumbers('maxImages')"
            />
          </label>
          <p class="bbi-field-hint">最少设为 0 时允许不出图;最多数量始终受插件硬限制。</p>

          <label class="bbi-num-row">
            <span class="bbi-field-label">失败自动重试次数</span>
            <input
              v-model.number="settings.autoTag.retryCount"
              class="bbi-input bbi-num"
              type="number"
              min="0"
              max="5"
              step="1"
              @change="normalizeAutoTagNumbers"
            />
          </label>
          <p class="bbi-field-hint">副 API 请求失败或返回无法解析时自动重试；0 = 不重试，最多 5 次。</p>
        </Collapsible>

        <Collapsible title="副 API" :open="false" lazy>
          <div class="bbi-tag-gen-mode">
            <div class="bbi-assign">
              <div class="bbi-assign-row">
                <span class="bbi-field-label">生成 tag 使用</span>
                <BbiSelect v-model="tagGenSel" :options="TAG_GEN_OPTIONS" aria-label="生成 tag 使用的 API 渠道" />
              </div>
            </div>
            <!-- 主 API 的提示词方式跟在指派下面;副 API 则在各自编辑窗口独立设置。 -->
            <template v-if="!settings.assignments.tagGen">
              <div class="bbi-assign">
                <div class="bbi-assign-row">
                  <span class="bbi-field-label">提示词方式</span>
                  <BbiSelect v-model="tagGenModeSel" :options="TAG_GEN_MODE_OPTIONS" aria-label="主 API 的 tag 提示词方式" />
                </div>
              </div>
              <div v-if="settings.apiPresets.mainApi.mode === 'named-preset'" class="bbi-assign">
                <div class="bbi-assign-row">
                  <span class="bbi-field-label">指定预设</span>
                  <BbiSelect v-model="tagGenPresetSel" :options="TAG_GEN_PRESET_OPTIONS" aria-label="主 API 生成 tag 使用的 ST 预设" />
                </div>
              </div>
              <p v-if="settings.apiPresets.mainApi.mode === 'current-preset'" class="bbi-field-hint">使用当前预设进行生成tag</p>
              <p v-else-if="settings.apiPresets.mainApi.mode === 'named-preset'" class="bbi-field-hint">使用指定预设进行生成tag</p>
              <p v-else class="bbi-field-hint">由插件独立组装提示词</p>
            </template>
            <p v-else class="bbi-field-hint">提示词方式在所选渠道的编辑窗口中设置</p>
          </div>

          <hr class="bbi-rule" />

          <!-- 渠道:顶部添加按钮 + 紧凑只读列表(点行进弹窗编辑),不再一长列表平铺 -->
          <div class="bbi-channel-bar">
            <span class="bbi-field-label">渠道</span>
            <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="addChannel()">
              <Icon name="plus" /> 添加渠道
            </button>
          </div>

          <ul v-if="settings.channels.length" class="bbi-channel-list">
            <li v-for="ch in settings.channels" :key="ch.id" class="bbi-channel-item">
              <button class="bbi-channel-open" type="button" @click="openChannel(ch.id)">
                <span class="bbi-channel-item-name">{{ ch.name || '未命名渠道' }}</span>
                <span class="bbi-channel-item-model">{{ ch.model || '未设模型' }}</span>
              </button>
            </li>
          </ul>
          <p v-else class="bbi-field-hint">还没有渠道。点「添加渠道」配置生成 tag 要用的 API。</p>
        </Collapsible>

        <Collapsible title="画集特典盲盒" :open="false" lazy>
          <p class="bbi-field-hint">
            可在楼层点礼盒手动生成特典，也可开启自动触发。每次只把抽中的 1～3 套词库发给副 API，并优先抽取近期没用过的特典。
          </p>

          <div class="bbi-select-row">
            <span class="bbi-field-label">自动触发模式</span>
            <BbiSelect v-model="bonusModeSel" :options="BONUS_TRIGGER_MODES" aria-label="画集特典自动触发模式" />
          </div>

          <div v-if="bonusSettings.mode === 'random'" class="bbi-select-row">
            <span class="bbi-field-label">随机掉落概率（%）</span>
            <input
              v-model.number="bonusSettings.probability"
              class="bbi-input bbi-bonus-prob-input"
              type="number"
              min="5"
              max="100"
              step="5"
              @blur="normalizeBonusProb"
            />
          </div>

          <div class="bbi-select-row">
            <span class="bbi-field-label">每次生成特典张数</span>
            <div class="bbi-bonus-count-seg">
              <button
                v-for="n in ([1, 2, 3] as const)"
                :key="n"
                type="button"
                :class="{ 'is-active': bonusSettings.countPerFloor === n }"
                @click="bonusSettings.countPerFloor = n"
              >
                {{ n }} 张
              </button>
            </div>
          </div>

          <div class="bbi-select-row">
            <span class="bbi-field-label">副 API 调度方式</span>
            <BbiSelect v-model="bonusApiModeSel" :options="BONUS_API_MODES" aria-label="画集特典副 API 调度方式" />
          </div>
          <p class="bbi-field-hint">
            同轮并出：跟随主剧情图片同轮生成，若同轮图片较多或使用快速模型，可根据效果切换选择“单独再出一轮”。
          </p>

          <div class="bbi-select-row">
            <span class="bbi-field-label">单独出 / 手动开盒渠道</span>
            <BbiSelect v-model="bonusChannelSel" :options="BONUS_CHANNEL_OPTIONS" aria-label="画集特典专用渠道" />
          </div>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">特典图片生成后自动加入图库「已收藏」</span>
            <input v-model="bonusSettings.autoFavorite" type="checkbox" class="bbi-checkbox" />
          </label>

          <div class="bbi-select-row">
            <span class="bbi-field-label">盲盒 3D 外观皮肤</span>
            <BbiSelect v-model="bonusBoxThemeSel" :options="BONUS_BOX_THEMES" aria-label="盲盒 3D 外观皮肤" />
          </div>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">拆盒播放轻柔风铃音效</span>
            <input v-model="bonusSettings.boxSfx" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">
            内置白金典藏礼盒、精灵球特典扭蛋、星夜金平糖魔盒三款 3D 动效外观，滚出屏幕自动休眠省电。
          </p>

          <label class="bbi-switch-row">
            <span class="bbi-field-label">允许「私密限定 (NSFW)」参与全池随机抽签</span>
            <input v-model="bonusSettings.allowNsfwInRandom" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">
            默认关闭以防日常楼层误触或被 Curated 模型过滤；关闭时仍可在楼层手动开盒切到「私密限定」单独抽取或指定。
          </p>

          <hr class="bbi-rule" />

          <button type="button" class="bbi-btn bbi-btn-sm" :disabled="bonusLibraryBusy" @click="openBonusLibrary">
            {{ bonusLibraryBusy ? '正在加载词库…' : '管理特典词库' }}
          </button>
          <input ref="bonusImportInput" type="file" accept=".json,application/json" hidden @change="onBonusImportChange" />
        </Collapsible>
      </div>

      <div v-else class="bbi-sections">
        <Collapsible title="导演模式" :open="false" lazy>
          <p class="bbi-field-hint">
            选择 NovelAI 生图时使用的镜头和标签风格。点模式名称可编辑提示词，也可以恢复默认。
          </p>

          <div class="bbi-select-row">
            <span class="bbi-field-label">当前导演模式</span>
            <BbiSelect
              v-model="activeDirectorModeSel"
              :options="directorSelectOptions"
              aria-label="当前导演模式"
            />
          </div>

          <ul class="bbi-prompt-list dm-settings-list">
            <li v-for="opt in directorOptions" :key="opt.id" class="bbi-prompt-item">
              <button
                class="bbi-prompt-open"
                :class="{ 'is-active-mode': opt.id === directorPresets.activeModeId }"
                type="button"
                @click="openDirectorEditor(opt.id)"
              >
                <span class="bbi-prompt-name">
                  {{ opt.builtin ? `[${opt.label}]` : opt.label }}
                  <span v-if="opt.id === directorPresets.activeModeId" class="dm-current-tag">当前生效</span>
                </span>
                <span
                  class="bbi-prompt-state"
                  :class="{ 'is-custom': opt.builtin ? opt.isCustomEdited : true }"
                >
                  {{ opt.builtin ? (opt.isCustomEdited ? '已自定义' : '默认') : '自定义模式' }}
                </span>
                <Icon name="edit" class="bbi-prompt-edit" />
              </button>
            </li>
          </ul>
          <p class="bbi-field-hint prompt-moved-hint">
            ComfyUI 的书写规范与思维链已移到「渠道 → ComfyUI → 提示词库」,可存多套、按出图方案选用。
          </p>

          <div class="dm-settings-bar">
            <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="openDirectorEditor('new')">
              <Icon name="plus" :size="12" /> 添加模式
            </button>
            <span class="dm-bar-spacer"></span>
            <button class="bbi-btn bbi-btn-sm" type="button" @click="exportDirectorPresets">
              <Icon name="upload" :size="12" /> 备份导出
            </button>
            <button class="bbi-btn bbi-btn-sm" type="button" @click="directorImportInput?.click()">
              <Icon name="download" :size="12" /> 导入恢复
            </button>
            <input
              ref="directorImportInput"
              type="file"
              accept=".json,application/json"
              hidden
              @change="onDirectorImportChange"
            />
          </div>
        </Collapsible>

        <Collapsible title="NAI 思维链" :open="false" lazy>
          <p class="bbi-field-hint">
            控制副 API 在 <code>&lt;thinking&gt;</code> 阶段的输出前自查清单。5 套内置思维链分别与同名内置导演模式锁死绑定（点开可直接修改内容或恢复默认，不能切换内置绑定）；自定义导演模式可通过每条右侧的「绑定」按钮自由对照绑定到任意思维链。备份导入/导出与上方「导演模式」一并打包。
          </p>

          <ul class="bbi-prompt-list dm-settings-list">
            <li v-for="opt in thinkingOptions" :key="opt.id" class="bbi-prompt-item dt-item-row">
              <button
                class="bbi-prompt-open"
                :class="{ 'is-active-mode': opt.id === activeThinkingId }"
                type="button"
                @click="openThinkingEditor(opt.id)"
              >
                <span class="bbi-prompt-name dt-name-col">
                  <span class="dt-title-line">
                    {{ opt.builtin ? `[${opt.label}]` : opt.label }}
                    <span v-if="opt.id === activeThinkingId" class="dm-current-tag">当前生效</span>
                  </span>
                  <span v-if="boundModeNamesText(opt)" class="dt-bound-sub">
                    绑定：{{ boundModeNamesText(opt) }}
                  </span>
                  <span v-else class="dt-bound-sub">未绑定自定义模式</span>
                </span>
                <span
                  class="bbi-prompt-state"
                  :class="{ 'is-custom': opt.builtin ? opt.isCustomEdited : true }"
                >
                  {{ opt.builtin ? (opt.isCustomEdited ? '已自定义' : '默认') : '自定义' }}
                </span>
                <Icon name="edit" class="bbi-prompt-edit" />
              </button>
              <button
                class="bbi-btn bbi-btn-sm dt-bind-btn"
                :class="{ 'is-bound': opt.boundCustomModeIds.length > 0 }"
                type="button"
                :title="
                  opt.builtin
                    ? `内置模式 [${opt.label}] 已锁定绑定；点此可为自定义导演模式绑定本思维链`
                    : '选择要绑定此思维链的自定义导演模式'
                "
                @click="openThinkingBinding(opt.id)"
              >
                <Icon :name="opt.builtin ? 'lock' : 'link'" :size="12" />
                <span>绑定</span>
              </button>
            </li>
          </ul>

          <div class="dm-settings-bar">
            <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="openThinkingEditor('new')">
              <Icon name="plus" :size="12" /> 添加思维链
            </button>
          </div>
          <p class="bbi-field-hint prompt-moved-hint">
            ComfyUI 的书写规范与思维链位于「渠道 → ComfyUI → 提示词库」，可存多套、按出图方案选用。
          </p>
        </Collapsible>

        <Collapsible title="排除角色与世界书" :open="false" lazy>
          <div class="bbi-channel-bar">
            <span class="bbi-field-label">排除角色 · 已选 {{ settings.excludes.excludedChars.length }} 个</span>
            <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="openExclude">
              <Icon name="edit" /> 编辑名单
            </button>
          </div>
          <p class="bbi-field-hint">名单内角色的聊天里不自动生成生图 tag。名单与柏宝书共享,任一端改动自动同步。</p>
          <ul v-if="settings.excludes.excludedChars.length" class="bbi-exclude-chips">
            <li v-for="name in settings.excludes.excludedChars" :key="name" class="bbi-exclude-chip">
              <span class="bbi-exclude-chip-name">{{ name }}</span>
              <button class="bbi-exclude-chip-x" type="button" title="移出名单" @click="toggleExcluded(name)">
                <Icon name="close" />
              </button>
            </li>
          </ul>
          <p v-else class="bbi-field-hint">名单为空,所有角色都启用自动 tag。</p>

          <hr class="bbi-rule" />

          <!-- 整本排除世界书 -->
          <div class="bbi-channel-bar">
            <span class="bbi-field-label">整本排除世界书 · 已选 {{ settings.excludes.excludedWorldNames.length }} 本</span>
            <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="openExcludeWorld">
              <Icon name="edit" /> 编辑名单
            </button>
          </div>
          <p class="bbi-field-hint">
            从生成 tag 参考的世界书里剔除对画面无用的条目,省 token 也避免干扰。名单与柏宝书共享;仅影响副 API。
          </p>
          <ul v-if="settings.excludes.excludedWorldNames.length" class="bbi-exclude-chips">
            <li v-for="name in settings.excludes.excludedWorldNames" :key="name" class="bbi-exclude-chip">
              <span class="bbi-exclude-chip-name">{{ name }}</span>
              <button class="bbi-exclude-chip-x" type="button" title="移出名单" @click="toggleWorldExcluded(name)">
                <Icon name="close" />
              </button>
            </li>
          </ul>
          <p v-else class="bbi-field-hint">未排除任何世界书；独立组装模式下，全部激活条目都会进 tag 生成参考。</p>

          <hr class="bbi-rule" />

          <!-- 按条目名过滤 -->
          <div class="bbi-field-head">
            <span class="bbi-field-label">按世界书条目名过滤</span>
          </div>
          <p class="bbi-field-hint">
            按条目备注名<strong>包含</strong>匹配(不分大小写),支持正则(如 <code>^规则</code>)。
            预置的 <code>\[mvu[\s\S]*?\]</code> 用于过滤 MVU 机制条目,不需要可删。
          </p>
          <div class="bbi-striptag-bar">
            <input
              v-model="wiPatternDraft"
              class="bbi-input"
              type="text"
              placeholder="条目名或正则,如 附加 或 ^规则"
              @keydown.enter.prevent="addWiPattern"
            />
            <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="addWiPattern">
              <Icon name="plus" /> 添加
            </button>
          </div>
          <ul v-if="settings.excludes.excludedWorldInfoPatterns.length" class="bbi-exclude-chips">
            <li v-for="pat in settings.excludes.excludedWorldInfoPatterns" :key="pat" class="bbi-exclude-chip">
              <span class="bbi-exclude-chip-name">{{ pat }}</span>
              <button class="bbi-exclude-chip-x" type="button" title="移除" @click="removeWiPattern(pat)">
                <Icon name="close" />
              </button>
            </li>
          </ul>
          <p v-else class="bbi-field-hint">暂无条目名规则。</p>
        </Collapsible>

        <Collapsible title="自定义清洗标签" :open="false" lazy>
          <p class="bbi-field-hint">
            填入标签名(如 <code>snow</code>),正文与世界书扫描时会把 <code>&lt;snow&gt;…&lt;/snow&gt;</code> 整块删掉。名单与柏宝书共享。
          </p>
          <div class="bbi-striptag-bar">
            <input
              v-model="stripTagDraft"
              class="bbi-input"
              type="text"
              placeholder="标签名,如 snow"
              @keydown.enter.prevent="addStripTag"
            />
            <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="addStripTag">
              <Icon name="plus" /> 添加
            </button>
          </div>
          <ul v-if="settings.excludes.customStripTags.length" class="bbi-exclude-chips">
            <li v-for="tag in settings.excludes.customStripTags" :key="tag" class="bbi-exclude-chip">
              <span class="bbi-exclude-chip-name">&lt;{{ tag }}&gt;</span>
              <button class="bbi-exclude-chip-x" type="button" title="移除" @click="removeStripTag(tag)">
                <Icon name="close" />
              </button>
            </li>
          </ul>
          <p v-else class="bbi-field-hint">暂无自定义标签。仅内置清洗(思维链、注释、物品旁注等)生效。</p>
        </Collapsible>

        <div class="bbi-jailbreak-card">
          <button class="bbi-prompt-open" type="button" @click="openTagPrompt(JAILBREAK_PROMPT_META)">
            <span class="bbi-prompt-name">破限词</span>
            <span class="bbi-prompt-state" :class="{ 'is-custom': isTagPromptCustom('jailbreak') }">
              {{ isTagPromptCustom('jailbreak') ? '已自定义' : '默认' }}
            </span>
            <Icon name="edit" class="bbi-prompt-edit" />
          </button>
        </div>
      </div>
    </SectionTabs>

    <!-- ===== 排除角色弹窗:搜索 + 勾选列表 ===== -->
    <ModalMask :open="excludeOpen" @close="closeExclude">
      <div class="bbi-modal" role="dialog" aria-modal="true" aria-label="编辑排除名单">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">排除角色</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeExclude"><Icon name="close" /></button>
        </header>

        <input
          v-model="excludeSearch"
          class="bbi-input"
          type="search"
          placeholder="搜索角色名…"
          spellcheck="false"
        />

        <div class="bbi-exclude-list">
          <label v-for="name in filteredCharNames" :key="name" class="bbi-exclude-row">
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="isExcluded(name)"
              @change="toggleExcluded(name)"
            />
            <span class="bbi-exclude-row-name">{{ name }}</span>
          </label>
          <p v-if="!charNames.length" class="bbi-field-hint">未读取到角色列表。请先在 ST 里加载角色卡。</p>
          <p v-else-if="!filteredCharNames.length" class="bbi-field-hint">没有匹配「{{ excludeSearch }}」的角色。</p>
        </div>

        <footer class="bbi-modal-foot">
          <span class="bbi-exclude-count">共 {{ charNames.length }} 个角色 · 已排除 {{ settings.excludes.excludedChars.length }}</span>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="closeExclude">完成</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 排除世界书弹窗:搜索 + 勾选列表(复刻排除角色) ===== -->
    <ModalMask :open="excludeWorldOpen" @close="closeExcludeWorld">
      <div class="bbi-modal" role="dialog" aria-modal="true" aria-label="编辑排除世界书名单">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">整本排除世界书</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeExcludeWorld"><Icon name="close" /></button>
        </header>

        <input
          v-model="excludeWorldSearch"
          class="bbi-input"
          type="search"
          placeholder="搜索世界书名…"
          spellcheck="false"
        />

        <div class="bbi-exclude-list">
          <label v-for="name in filteredWorldNames" :key="name" class="bbi-exclude-row">
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="isWorldExcluded(name)"
              @change="toggleWorldExcluded(name)"
            />
            <span class="bbi-exclude-row-name">{{ name }}</span>
          </label>
          <p v-if="!worldNames.length" class="bbi-field-hint">未读取到世界书。请先在 ST 里加载 / 挂载世界书。</p>
          <p v-else-if="!filteredWorldNames.length" class="bbi-field-hint">没有匹配「{{ excludeWorldSearch }}」的世界书。</p>
        </div>

        <footer class="bbi-modal-foot">
          <span class="bbi-exclude-count">共 {{ worldNames.length }} 本 · 已排除 {{ settings.excludes.excludedWorldNames.length }}</span>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="closeExcludeWorld">完成</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 渠道编辑弹窗 ===== -->
    <ModalMask :open="!!editingChannel" @close="closeChannel">
      <div v-if="editingChannel" class="bbi-modal" role="dialog" aria-modal="true" aria-label="编辑渠道">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">编辑渠道</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeChannel"><Icon name="close" /></button>
        </header>

        <label class="bbi-modal-field">
          <span class="bbi-modal-label">渠道名</span>
          <input v-model="editingChannel.name" class="bbi-input" placeholder="渠道名" />
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">API 地址</span>
          <input v-model="editingChannel.url" class="bbi-input" placeholder="如 https://api.openai.com/v1" />
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">API 密钥</span>
          <div class="bbi-model-row">
            <input
              v-model="editingChannel.key"
              class="bbi-input"
              :type="showKey ? 'text' : 'password'"
              placeholder="API 密钥"
            />
            <button
              class="bbi-icon-mini"
              type="button"
              :title="showKey ? '隐藏密钥' : '显示密钥'"
              :aria-pressed="showKey"
              @click="showKey = !showKey"
            >
              <Icon :name="showKey ? 'eye-off' : 'eye'" />
            </button>
          </div>
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">模型</span>
          <div class="bbi-model-row">
            <!-- 可搜索 combobox:已拉取到模型列表时,聚焦弹出过滤菜单;没列表时就是普通输入框 -->
            <div class="bbi-combo">
              <input
                v-model="editingChannel.model"
                class="bbi-input"
                :placeholder="modelList.length ? '搜索或输入模型名…' : '模型名,如 gpt-4o-mini'"
                @focus="openModelMenu"
                @input="modelQuery = editingChannel.model; modelMenuOpen = true"
                @blur="closeModelMenuSoon"
              />
              <!-- 自绘下拉三角(纯装饰,pointer-events:none → 点击穿透到输入框照常聚焦展开);仅在有可选模型时显示 -->
              <span v-if="modelList.length" class="bbi-combo-caret" :class="{ 'is-open': modelMenuOpen }" aria-hidden="true" />
              <ul v-if="modelMenuOpen && modelList.length" class="bbi-combo-menu">
                <li v-if="!filteredModels.length" class="bbi-combo-empty">无匹配模型</li>
                <li
                  v-for="m in filteredModels"
                  :key="m"
                  class="bbi-combo-item"
                  :class="{ 'is-active': m === editingChannel.model }"
                  @mousedown.prevent="pickModel(m)"
                >
                  {{ m }}
                </li>
              </ul>
            </div>
            <button
              class="bbi-icon-mini"
              type="button"
              :title="loadingModels[editingChannel.id] ? '拉取中…' : '拉取模型'"
              :disabled="loadingModels[editingChannel.id]"
              @click="pullModels(editingChannel)"
            >
              <Icon name="refresh" />
            </button>
          </div>
        </label>
        <div class="bbi-channel-row">
          <label class="bbi-mini-field">
            <span>温度</span>
            <input v-model.number="editingChannel.temperature" class="bbi-input" type="number" step="0.1" min="0" max="2" />
          </label>
          <label class="bbi-mini-field">
            <span>最大 token</span>
            <input v-model.number="editingChannel.maxTokens" class="bbi-input" type="number" step="256" min="256" />
          </label>
          <label class="bbi-mini-field">
            <span>超时(秒)</span>
            <input v-model.number="editingChannel.timeoutSec" class="bbi-input" type="number" step="10" min="1" />
          </label>
          <!-- 思考强度用 BbiSelect(纯选择,不唤起输入法);它自带 180px 固定宽,
               这里要跟其余三个等分,故在 .bbi-mini-field 内用 :deep 放开宽度 -->
          <div class="bbi-mini-field">
            <span>思考强度</span>
            <BbiSelect
              v-model="editingChannel.reasoningEffort"
              :options="REASONING_EFFORT_OPTIONS"
              aria-label="思考强度"
            />
          </div>
        </div>
        <span class="bbi-field-hint">
          {{
            editingTagGenMode === 'independent'
              ? '思考强度不知道的就选 auto，关思考选 none，DS 系推荐 max'
              : '预设模式下选 auto 将沿用所选预设里的思考强度；也可手动指定 none / low / high 等覆盖'
          }}
        </span>
        <label class="bbi-switch-row">
          <span class="bbi-modal-label">流式传输</span>
          <input v-model="editingChannel.stream" type="checkbox" class="bbi-checkbox" />
        </label>

        <div class="bbi-tag-gen-mode">
          <div class="bbi-assign">
            <div class="bbi-assign-row">
              <span class="bbi-field-label">tag 提示词方式</span>
              <BbiSelect v-model="editingTagGenModeSel" :options="TAG_GEN_MODE_OPTIONS" aria-label="此渠道的 tag 提示词方式" />
            </div>
          </div>
          <div v-if="editingTagGenMode === 'named-preset'" class="bbi-assign">
            <div class="bbi-assign-row">
              <span class="bbi-field-label">指定预设</span>
              <BbiSelect
                v-model="editingTagGenPreset"
                :options="CHANNEL_TAG_GEN_PRESET_OPTIONS"
                aria-label="此渠道生成 tag 使用的 ST 预设"
              />
            </div>
          </div>
          <p v-if="editingTagGenMode === 'current-preset'" class="bbi-field-hint">使用当前预设进行生成tag</p>
          <p v-else-if="editingTagGenMode === 'named-preset'" class="bbi-field-hint">使用指定预设进行生成tag</p>
          <p v-else class="bbi-field-hint">由插件独立组装提示词</p>
        </div>

        <label class="bbi-modal-field">
          <span class="bbi-modal-label">排除参数</span>
          <input
            v-model="excludeParamsText"
            class="bbi-input"
            type="text"
            placeholder="逗号分隔,如 temperature, max_tokens"
          />
          <span class="bbi-field-hint">这些参数会在发请求前从请求体里删除,用于规避不接受该参数的兼容端点报错。逗号分隔,留空则不排除。</span>
        </label>
        <p v-if="testing[editingChannel.id]" class="bbi-channel-test">{{ testing[editingChannel.id] }}</p>

        <footer class="bbi-modal-foot">
          <!-- 删除靠左、与右侧主操作拉开,破坏性动作不与「完成」相邻,降低误触。
               删除:始终显示文字;测试:PC 显「测试渠道」,移动端只显「测试」(短版,省版面) -->
          <button class="bbi-btn bbi-btn-danger" type="button" @click="askRemoveChannel">
            <Icon name="trash" /> 删除
          </button>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" title="测试渠道" @click="doTest(editingChannel)">
            <Icon name="plug" /> <span class="bbi-btn-label-full">测试渠道</span><span class="bbi-btn-label-short">测试</span>
          </button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="confirmChannel">完成</button>
        </footer>

        <!-- 删除渠道二次确认:叠在渠道弹窗之上。置于 v-if="editingChannel" 块内,
             渠道为 null 时整体不渲染——既合语义,也让 editingChannel.name 类型收窄。
             ConfirmDialog 自身 teleport + top-layer,放这儿不影响其渲染层级。 -->
        <ConfirmDialog
          v-model:open="confirmDeleteOpen"
          title="删除渠道"
          confirm-text="删除"
          confirm-icon="trash"
          tone="danger"
          top-layer
          @confirm="confirmRemoveChannel"
        >
          确定删除渠道「{{ editingChannel.name || '未命名渠道' }}」吗?此操作不可撤销,已指派该渠道的任务会被清空。
        </ConfirmDialog>
      </div>
    </ModalMask>

    <!-- ===== 自定义提示词编辑弹窗(UI 照搬柏宝书) ===== -->
    <ModalMask :open="!!editingTagPrompt" @close="closeTagPrompt">
      <div
        v-if="editingTagPrompt"
        class="bbi-modal bbi-modal-wide"
        role="dialog"
        aria-modal="true"
        :aria-label="`编辑${editingTagPrompt.label}`"
      >
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">编辑{{ editingTagPrompt.label }}</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeTagPrompt"><Icon name="close" /></button>
        </header>

        <p class="bbi-modal-label">{{ editingTagPrompt.hint }}</p>

        <!-- 可用宏:点一下插入到光标处(规范与思维链四份都有自然语言条件段,ComfyUI 规范另有 {{nl}};
             无宏的条目不显示这一栏) -->
        <div v-if="editingTagPrompt.macros.length" class="bbi-macro-bar">
          <span class="bbi-macro-tip">点击插入宏:</span>
          <button
            v-for="mac in editingTagPrompt.macros"
            :key="mac.token"
            class="bbi-macro"
            type="button"
            :title="mac.desc"
            @click="insertTagMacro(mac.token)"
          >
            {{ mac.token }}
          </button>
        </div>

        <BbiTextarea
          ref="tagPromptArea"
          v-model="tagPromptDraft"
          class="bbi-prompt-area"
          :rows="12"
          :max-rows="28"
          mono
        />

        <footer class="bbi-modal-foot">
          <button class="bbi-btn bbi-btn-danger" type="button" @click="resetTagPromptDraft">
            <Icon name="refresh" /> 恢复默认
          </button>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" @click="closeTagPrompt">取消</button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="saveTagPrompt">完成</button>
        </footer>
      </div>
    </ModalMask>

    <DirectorModeEditorModal v-model:open="directorEditorOpen" :mode-id="directorEditingModeId" />
    <DirectorThinkingEditorModal v-model:open="thinkingEditorOpen" :thinking-id="editingThinkingId" />

    <!-- ===== 思维链绑定自定义导演模式弹窗 ===== -->
    <ModalMask :open="!!bindingTargetOption" @close="closeThinkingBinding">
      <div
        v-if="bindingTargetOption"
        class="bbi-modal dt-bind-modal"
        role="dialog"
        aria-modal="true"
        aria-label="绑定导演模式"
      >
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">
            绑定导演模式 · {{ bindingTargetOption.builtin ? `[${bindingTargetOption.label}]` : bindingTargetOption.label }}
          </span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeThinkingBinding">
            <Icon name="close" />
          </button>
        </header>

        <p v-if="bindingTargetOption.lockedBuiltinModeId" class="bbi-field-hint dt-bind-lock-tip">
          <Icon name="lock" :size="12" />
          内置模式 <strong>[{{ bindingTargetOption.label }}]</strong> 已固定锁定此思维链（无法解除或换绑）。下方可额外勾选自定义导演模式对照复用本思维链：
        </p>
        <p v-else class="bbi-field-hint dt-bind-lock-tip">
          内置导演模式始终锁定各自对应的内置思维链。勾选下方任意自定义导演模式，使其切换生效时自动配对本思维链：
        </p>

        <div v-if="directorPresets.customModes.length" class="bbi-exclude-list">
          <label
            v-for="cm in directorPresets.customModes"
            :key="cm.id"
            class="bbi-exclude-row"
          >
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="bindingSelection.includes(cm.id)"
              @change="toggleBindingMode(cm.id)"
            />
            <span>{{ cm.name || '未命名模式' }}</span>
          </label>
        </div>
        <p v-else class="bbi-field-hint">
          当前还没有自定义导演模式。可在上方「导演模式」中点击「添加模式」新建后再回来绑定。
        </p>

        <footer class="bbi-modal-foot">
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" @click="closeThinkingBinding">取消</button>
          <button
            v-if="directorPresets.customModes.length"
            class="bbi-btn bbi-btn-primary"
            type="button"
            @click="saveThinkingBinding"
          >
            保存绑定
          </button>
        </footer>
      </div>
    </ModalMask>

    <component
      :is="BonusLibraryModal"
      v-if="bonusLibraryOpen && BonusLibraryModal"
      :open="bonusLibraryOpen"
      :covered="bonusEditorOpen || bonusBackupOpen"
      :bonus-settings="bonusSettings"
      @close="bonusLibraryOpen = false"
      @edit-preset="openBonusEditor"
      @add-preset="openBonusEditor(null, $event)"
      @trigger-import="bonusImportInput?.click()"
      @trigger-export="exportBonusPresets"
    />
    <BonusPresetEditorModal
      :categories="bonusEditorOpen ? bonusCategories : undefined"
      :default-category="bonusEditorDefaultCategory"
      :open="bonusEditorOpen"
      :preset="editingBonusPreset"
      :is-builtin-edited="
        editingBonusPreset?.builtin ? isBuiltinBonusEdited(bonusSettings, editingBonusPreset.id) : false
      "
      @close="bonusEditorOpen = false"
      @save="saveBonusPreset"
      @reset-builtin="resetBuiltinBonusPreset"
      @delete-custom="deleteCustomBonusPreset"
    />

    <BackupSelectModal
      :open="directorBackupOpen"
      :kind="directorBackupKind"
      :title="directorBackupKind === 'export' ? '导出导演模式与思维链' : '导入导演模式与思维链'"
      :hint="directorBackupKind === 'export' ? '仅导出词库与绑定关系，不含当前模式与悬浮球设置。' : '仅导入词库与绑定关系，不影响个人界面设置。'"
      replace-warning="将清空原有自定义模式/思维链并重置内置修改，个人界面设置不受影响。"
      :items="directorBackupItems"
      :filter-tabs="directorBackupFilters"
      @close="closeDirectorBackup"
      @confirm="handleDirectorBackupConfirm"
    />

    <BackupSelectModal
      :open="bonusBackupOpen"
      :kind="bonusBackupKind"
      :title="bonusBackupKind === 'export' ? '导出画集特典词库' : '导入画集特典词库'"
      :hint="bonusBackupKind === 'export' ? '仅导出盲盒词库条目，不含触发、外观、音效与 NSFW 开关。' : '仅导入盲盒词库条目，不影响你的触发、外观与开关设置。'"
      replace-warning="将清空原有自定义特典并重置内置修改，触发/外观/开关设置不受影响。"
      :items="bonusBackupItems"
      :filter-tabs="bonusBackupFilters"
      @close="closeBonusBackup"
      @confirm="handleBonusBackupConfirm"
    >
      <template v-if="bonusBackupKind === 'import'" #extra-options>
        <div class="bbi-import-cat-box">
          <div class="bbi-import-cat-row">
            <span class="bbi-import-cat-label">
              {{ bonusImportHasCustomCats ? '导入分类' : '分类归属' }}
            </span>
            <div class="bbi-import-cat-seg">
              <button
                type="button"
                :class="{ 'is-on': bonusImportCatStrategy === 'single' }"
                @click="bonusImportCatStrategy = 'single'"
              >
                归入单一分类
              </button>
              <button
                type="button"
                :class="{ 'is-on': bonusImportCatStrategy === 'base' }"
                @click="bonusImportCatStrategy = 'base'"
              >
                {{ bonusImportHasCustomCats ? '使用基础分类' : '按原基础大类' }}
              </button>
              <button
                v-if="bonusImportHasCustomCats"
                type="button"
                :class="{ 'is-on': bonusImportCatStrategy === 'keep' }"
                @click="bonusImportCatStrategy = 'keep'"
              >
                保留原分类
              </button>
            </div>
          </div>

          <div v-if="bonusImportCatStrategy === 'single'" class="bbi-import-single-cfg">
            <div class="bbi-import-single-mode">
              <button
                v-if="bonusCanCreateImportCat"
                type="button"
                :class="{ 'is-on': bonusImportSingleMode === 'new' }"
                @click="bonusImportSingleMode = 'new'"
              >
                新建合集 ({{ bonusCategories.length }}/{{ MAX_BONUS_CATEGORIES }})
              </button>
              <button
                type="button"
                :class="{ 'is-on': !bonusCanCreateImportCat || bonusImportSingleMode === 'existing' }"
                @click="bonusImportSingleMode = 'existing'"
              >
                归入已有分类
              </button>
              <span v-if="!bonusCanCreateImportCat" class="bbi-import-cap-hint">
                已达 {{ MAX_BONUS_CATEGORIES }} 分类上限
              </span>
            </div>

            <div v-if="bonusCanCreateImportCat && bonusImportSingleMode === 'new'" class="bbi-import-new-row">
              <input
                v-model="bonusImportNewCatName"
                class="bbi-input bbi-import-name-input"
                type="text"
                maxlength="24"
                placeholder="新建分类名（同名将自动合并）"
              />
              <BbiSelect
                v-model="bonusImportNewCatBase"
                :options="BONUS_BASE_CAT_OPTIONS"
                aria-label="兜底基础大类"
              />
              <label class="bbi-import-nsfw-check">
                <input v-model="bonusImportNewCatNsfw" type="checkbox" class="bbi-checkbox" />
                <span>私密</span>
              </label>
            </div>

            <div v-else class="bbi-import-target-row">
              <BbiSelect
                v-model="bonusImportTargetCat"
                :options="bonusImportTargetOptions"
                aria-label="选择已有目标分类"
              />
            </div>
          </div>

          <p v-else-if="bonusImportCatStrategy === 'keep'" class="bbi-import-cat-hint">
            同名分类将自动合并；超出 {{ MAX_BONUS_CATEGORIES }} 个上限的分类会自动使用基础分类。
          </p>
        </div>
      </template>
    </BackupSelectModal>

    <ConfirmDialog
      v-model:open="updateConfirmOpen"
      title="发现新版本"
      confirm-text="更新并刷新"
      busy-text="更新中…"
      :busy="updateState.updating"
      @confirm="confirmUpdate"
    >
      当前版本 v{{ updateState.current || '—' }},最新版本 v{{ updateState.latest }}。<br />
      现在更新吗?更新完成后会自动刷新页面生效。
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.bbi-ver-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.bbi-bonus-prob-input {
  width: 92px;
  text-align: center;
}
.bbi-bonus-count-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}
.bbi-bonus-count-seg button {
  border: 0;
  background: transparent;
  color: var(--bbi-ink-soft);
  font-size: 12px;
  padding: 4px 12px;
  border-radius: 6px;
  cursor: pointer;
}
.bbi-bonus-count-seg button.is-active {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
}


/* 版本按钮也跟随当前主题。 */
.bbi-ver {
  border: 1px solid var(--bbi-accent);
  padding: 7px 12px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-ink);
  cursor: pointer;
  font-family: var(--bbi-font-mono);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
}
.bbi-ver:disabled {
  cursor: wait;
  opacity: 0.7;
}

/* —— 总开关主控卡 —— */
/* 左缘一道强调色竖脊;停用时整卡褪色、竖脊转灰,状态一眼可辨 */
.bbi-master {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 16px;
  padding: 16px 18px 16px 16px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  box-shadow: var(--bbi-shadow);
  transition: opacity var(--bbi-dur) var(--bbi-ease);
}
.bbi-master-spine {
  flex: 0 0 auto;
  align-self: stretch;
  width: 4px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent);
  transition: background var(--bbi-dur) var(--bbi-ease);
}
.bbi-master.is-off .bbi-master-spine {
  background: var(--bbi-line-strong);
}
.bbi-master.is-off .bbi-master-title {
  opacity: 0.7;
}
.bbi-master-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-sub-switch-wrap {
  margin: 2px 0 8px 10px;
  padding-left: 12px;
  border-left: 2px solid var(--bbi-line-strong);
  transition: opacity var(--bbi-dur) var(--bbi-ease);
}
.bbi-sub-switch-wrap.is-disabled {
  opacity: 0.5;
}
.bbi-sub-switch-row {
  padding-top: 2px;
}
.bbi-micro-note {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  opacity: 0.88;
}

.bbi-auto-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 4px 0 8px;
}

/* —— 滑动开关:全页仅总开关一处使用 —— */
.bbi-toggle {
  flex: 0 0 auto;
  position: relative;
  width: 46px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-line-strong);
  cursor: pointer;
  transition: background var(--bbi-dur) var(--bbi-ease);
}
.bbi-toggle.is-on {
  background: var(--bbi-accent);
}
.bbi-toggle:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: 2px;
}
.bbi-toggle-knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--bbi-surface);
  box-shadow: 0 1px 3px oklch(0 0 0 / 0.25);
  transition: transform var(--bbi-dur) var(--bbi-ease);
}
.bbi-toggle.is-on .bbi-toggle-knob {
  transform: translateX(20px);
}

/* ============ 副 API:渠道(与柏宝书同款) ============ */

/* tag 生成方式 + 可选预设 + 一行说明是同一组,不叠通用 bbi-field 的 18px 间距。 */
.bbi-tag-gen-mode {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 18px;
}
.bbi-tag-gen-mode .bbi-field-hint {
  margin: 0;
}

/* 任务指派 */
.bbi-assign {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bbi-assign-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
/* 指派下拉:比全局 BbiSelect 更窄小一号,与右侧对齐、不撑满半行(柏宝书同款)。
   BbiSelect 自带 180px 固定宽,这里收窄并放开 max-width 以适应移动端。 */
.bbi-assign-row :deep(.bbi-select-box) {
  width: 160px;
  max-width: 60%;
}
.bbi-assign-row :deep(.bbi-select-trigger) {
  font-size: 12px;
}

/* 渠道:顶部操作条(标签 + 添加按钮) */
.bbi-channel-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

/* 渠道:紧凑只读列表,每渠道一行,点行进弹窗编辑 */
.bbi-channel-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bbi-channel-item {
  display: flex;
  align-items: stretch;
  gap: 8px;
}
/* 行主体:整块可点,左名字右模型 */
.bbi-channel-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  cursor: pointer;
  text-align: left;
  transition: border-color var(--bbi-dur) var(--bbi-ease), background var(--bbi-dur) var(--bbi-ease);
}
.bbi-channel-open:hover {
  border-color: var(--bbi-accent);
  background: var(--bbi-surface);
}
/* 渠道名:完整显示,允许换行,占据剩余空间 */
.bbi-channel-item-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  word-break: break-word;
}
/* 模型名:次要信息,过长则截断,不挤占名字 */
.bbi-channel-item-model {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* —— 渠道编辑弹窗 —— */
.bbi-model-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.bbi-model-row .bbi-input {
  flex: 1;
}
.bbi-icon-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  font-size: 14px;
}
.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
.bbi-icon-mini:disabled {
  opacity: 0.5;
  cursor: default;
}

/* —— 模型可搜索 combobox —— */
.bbi-combo {
  position: relative;
  flex: 1;
  min-width: 0;
}
.bbi-combo .bbi-input {
  width: 100%;
  padding-right: 26px; /* 给右侧自绘三角让位,文字不压到箭头 */
}
/* 自绘下拉三角:与原生 <select> 同款 SVG,贴右侧居中;展开时翻转。装饰元素不拦点击 */
.bbi-combo-caret {
  position: absolute;
  top: 50%;
  right: 8px;
  width: 14px;
  height: 14px;
  transform: translateY(-50%);
  pointer-events: none;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M6 9.5 12 15.5 18 9.5'/></svg>");
  background-repeat: no-repeat;
  background-position: center;
  background-size: 14px;
  transition: transform 0.15s ease;
}
.bbi-combo-caret.is-open {
  transform: translateY(-50%) rotate(180deg);
}
/* 过滤菜单:绝对定位贴在输入框下方,限高滚动,长列表不撑爆弹窗 */
.bbi-combo-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 6;
  list-style: none;
  margin: 0;
  padding: 4px;
  max-height: 220px;
  overflow-y: auto;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  box-shadow: var(--bbi-shadow);
}
.bbi-combo-item {
  padding: 7px 9px;
  border-radius: var(--bbi-radius-sm);
  font-size: 12.5px;
  color: var(--bbi-ink);
  cursor: pointer;
  word-break: break-all;
}
.bbi-combo-item:hover {
  background: var(--bbi-surface-2);
}
.bbi-combo-item.is-active {
  color: var(--bbi-accent);
  font-weight: 600;
}
.bbi-combo-empty {
  padding: 7px 9px;
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

/* 温度/最大 token/超时/思考强度:四个短控件并排,窄屏落到 2×2(见媒体查询) */
.bbi-channel-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}
.bbi-mini-field {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--bbi-ink-muted);
}
/* BbiSelect 自带 180px 固定宽(为设置页的行布局设计),这里要跟其余三个等分 */
.bbi-mini-field :deep(.bbi-select-box) {
  width: 100%;
}
/* 与相邻 number 输入等高:触发器默认 padding 比 .bbi-input 略小 */
.bbi-mini-field :deep(.bbi-select-trigger) {
  padding: 7px 10px;
}
.bbi-channel-test {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--bbi-ink-soft);
  word-break: break-all;
}

/* 弹窗底部:spacer 把删除键推到最左,与右侧操作分隔 */
.bbi-modal-foot-spacer {
  flex: 1 1 auto;
}
/* 危险操作按钮:描边低调,hover 才显红,避免误触 */
.bbi-btn-danger {
  color: var(--bbi-danger);
  border-color: var(--bbi-line-strong);
}
.bbi-btn-danger:hover {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}

/* 测试按钮文字:默认(PC)显完整版,短版藏起;窄屏在媒体查询里互换 */
.bbi-btn-label-short {
  display: none;
}

/* —— 自定义提示词列表(UI 照搬柏宝书) —— */
.bbi-prompt-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
/* 整行可点进弹窗编辑;布局沿用渠道列表的观感(描边、hover 显强调色) */
.bbi-prompt-open {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  cursor: pointer;
  text-align: left;
  transition: border-color var(--bbi-dur) var(--bbi-ease), background var(--bbi-dur) var(--bbi-ease);
}
.bbi-prompt-open:hover {
  border-color: var(--bbi-accent);
  background: var(--bbi-surface);
}
.bbi-prompt-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
}
/* 状态药丸(.bbi-prompt-state / .is-custom)已提到 base.css 全局:渠道页也用它 */
.bbi-prompt-edit {
  flex: 0 0 auto;
  font-size: 16px;
  color: var(--bbi-ink-muted);
}
.bbi-prompt-open:hover .bbi-prompt-edit {
  color: var(--bbi-accent);
}
.bbi-prompt-open.is-active-mode {
  border-color: var(--bbi-accent);
  background: var(--bbi-surface);
}
.dm-settings-list {
  margin-top: 8px;
  /* 最多显示 5 个导演模式条目（5 × 42px + 4 × 8px ≈ 242px），超出可上下滑动，避免撑长设置面板 */
  max-height: 244px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
}
.dm-current-tag {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 11px;
  font-weight: 600;
  vertical-align: middle;
}
.dm-settings-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.dm-bar-spacer {
  flex: 1 1 auto;
}

/* —— 提示词弹窗:更宽 + 大文本框 —— */
.prompt-moved-hint {
  margin-top: 10px;
}
.bbi-modal-wide {
  max-width: 680px;
}
/* 宏标签条:可横向裹行,每个宏点击插入 */
.bbi-macro-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.bbi-macro-tip {
  font-size: 12px;
  color: var(--bbi-ink-muted);
  margin-right: 2px;
}
.bbi-macro {
  padding: 3px 9px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-mono);
  font-size: 12px;
  cursor: pointer;
  transition: color var(--bbi-dur) var(--bbi-ease), border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.bbi-macro:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}
.bbi-prompt-area {
  line-height: 1.6;
  font-size: 12.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}

/* ============ 排除名单(chips + 弹窗列表):与柏宝书同款交互,类名换 bbi 前缀 ============ */
.bbi-exclude-chips {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.bbi-exclude-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px 4px 11px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 12px;
  font-weight: 600;
}
.bbi-exclude-chip-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 12px;
  opacity: 0.7;
}
.bbi-exclude-chip-x:hover {
  opacity: 1;
  background: oklch(0 0 0 / 0.08);
}
.bbi-striptag-bar {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 10px;
}
.bbi-striptag-bar .bbi-input {
  flex: 1;
  min-width: 0;
}
.bbi-striptag-bar .bbi-btn {
  flex: none;
}
.bbi-exclude-list {
  max-height: 46vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 2px 0;
  padding-right: 2px;
}
.bbi-exclude-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 8px;
  border-radius: var(--bbi-radius-sm);
  cursor: pointer;
}
.bbi-exclude-count {
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

/* ============ 独立 NAI 思维链行与破限词直露入口 ============ */
.dt-item-row {
  display: flex;
  align-items: stretch;
  gap: 6px;
}
.dt-item-row .bbi-prompt-open {
  flex: 1 1 auto;
  min-width: 0;
}
.dt-name-col {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 0;
}
.dt-title-line {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.dt-bound-sub {
  font-size: 11px;
  font-weight: 400;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.dt-bind-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 10px;
  white-space: nowrap;
}
.dt-bind-btn.is-bound {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
}
.dt-bind-modal {
  width: min(440px, 92vw);
}
.dt-bind-lock-tip {
  margin: 0;
  line-height: 1.55;
}
.bbi-jailbreak-card {
  display: flex;
}
.bbi-jailbreak-card .bbi-prompt-open {
  width: 100%;
  background: var(--bbi-surface);
  box-shadow: var(--bbi-shadow);
}

/* ============ 移动端:折叠区内部正文整体收一号,与窄屏标题节奏统一 ============ */
@media (max-width: 640px) {
  .bbi-auto-grid {
    grid-template-columns: 1fr;
  }
  /* 渠道参数四连:窄屏一行四个每个只剩几十 px,落成 2×2 */
  .bbi-channel-row {
    grid-template-columns: repeat(2, 1fr);
  }
  .bbi-channel-item-name {
    font-size: 13px;
  }
  .bbi-channel-item-model {
    font-size: 11px;
  }
  /* 渠道弹窗底部:测试按钮窄屏只显短版「测试」,PC 显完整「测试渠道」 */
  .bbi-btn-label-full {
    display: none;
  }
  .bbi-btn-label-short {
    display: inline;
  }
}
.bbi-import-cat-box {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface-2);
}
.bbi-import-cat-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.bbi-import-cat-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--bbi-ink);
}
.bbi-import-cat-seg {
  display: inline-flex;
  border: 1px solid var(--bbi-line);
  border-radius: 7px;
  overflow: hidden;
  flex-wrap: wrap;
}
.bbi-import-cat-seg > button {
  border: 0;
  background: transparent;
  color: var(--bbi-ink-muted);
  font-size: 11px;
  padding: 3px 8px;
  cursor: pointer;
}
.bbi-import-cat-seg > button.is-on {
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
  font-weight: 600;
}
.bbi-import-single-cfg {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bbi-import-single-mode {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.bbi-import-single-mode > button {
  border: 1px solid var(--bbi-line);
  background: var(--bbi-surface);
  color: var(--bbi-ink-muted);
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  cursor: pointer;
}
.bbi-import-single-mode > button.is-on {
  border-color: var(--bbi-accent);
  color: var(--bbi-accent);
  font-weight: 600;
}
.bbi-import-cap-hint {
  font-size: 11px;
  color: var(--bbi-ink-muted);
}
.bbi-import-new-row {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 0.9fr) auto;
  align-items: center;
  gap: 6px;
}
.bbi-import-name-input {
  width: 100%;
  font-size: 12px;
  padding: 4px 8px;
}
.bbi-import-new-row :deep(.bbi-select-box),
.bbi-import-new-row :deep(.bbi-select-trigger),
.bbi-import-target-row :deep(.bbi-select-box),
.bbi-import-target-row :deep(.bbi-select-trigger) {
  width: 100%;
  min-width: 0;
}
.bbi-import-nsfw-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
  cursor: pointer;
}
.bbi-import-cat-hint {
  margin: 0;
  font-size: 11px;
  color: var(--bbi-ink-muted);
}
</style>
