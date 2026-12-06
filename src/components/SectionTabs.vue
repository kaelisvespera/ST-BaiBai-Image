<script setup lang="ts" generic="T extends string">
import { useId } from 'vue';

const props = defineProps<{
  modelValue: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  label: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: T] }>();
const id = useId();

function move(event: KeyboardEvent, index: number) {
  const count = props.options.length;
  const positions: Record<string, number> = {
    ArrowLeft: (index + count - 1) % count,
    ArrowRight: (index + 1) % count,
    Home: 0,
    End: count - 1,
  };
  const target = positions[event.key];
  if (target === undefined) return;
  event.preventDefault();
  const buttons = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll('button');
  buttons?.[target]?.focus();
  emit('update:modelValue', props.options[target].value);
}
</script>

<template>
  <div class="bbi-section-tabs">
    <div class="bbi-segmented bbi-section-tablist" role="tablist" :aria-label="label">
      <button
        v-for="(option, index) in options"
        :id="`${id}-tab-${option.value}`"
        :key="option.value"
        type="button"
        role="tab"
        class="bbi-seg"
        :class="{ 'is-on': modelValue === option.value }"
        :aria-selected="modelValue === option.value"
        :aria-controls="`${id}-panel`"
        :tabindex="modelValue === option.value ? 0 : -1"
        @click="emit('update:modelValue', option.value)"
        @keydown="move($event, index)"
      >{{ option.label }}</button>
    </div>
    <div :id="`${id}-panel`" role="tabpanel" :aria-labelledby="`${id}-tab-${modelValue}`">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.bbi-section-tablist {
  display: flex;
  gap: 2px;
  margin-bottom: 12px;
}
.bbi-section-tablist .bbi-seg {
  flex: 1;
  justify-content: center;
  min-width: 0;
  min-height: 44px;
  padding: 4px 6px;
  line-height: 1.25;
}
.bbi-section-tablist .bbi-seg.is-on {
  color: var(--bbi-ink);
  font-weight: 600;
  box-shadow: inset 0 -2px var(--bbi-accent);
}
.bbi-section-tablist .bbi-seg:focus-visible {
  outline: 2px solid var(--bbi-ink);
  outline-offset: -2px;
}
</style>
