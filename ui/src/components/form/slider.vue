<script setup lang="ts">
export interface SliderProps {
  label: string;
  valueText: string;
  modelValue: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
}

const props = withDefaults(defineProps<SliderProps>(), {
  step: 0.01,
  disabled: false,
});

const emit = defineEmits<{
  'update:modelValue': [value: number];
  commit: [value: number];
}>();

function handleInput(event: Event): void {
  const next = Number((event.target as HTMLInputElement).value);
  emit('update:modelValue', next);
}

function handleChange(event: Event): void {
  const next = Number((event.target as HTMLInputElement).value);
  emit('commit', next);
}
</script>

<template>
  <label class="slider">
    <span class="header">
      <span>{{ props.label }}</span>
      <span class="value">{{ props.valueText }}</span>
    </span>
    <input
      type="range"
      class="range-input"
      :min="props.min"
      :max="props.max"
      :step="props.step"
      :value="props.modelValue"
      :disabled="props.disabled"
      @input="handleInput"
      @change="handleChange"
    />
  </label>
</template>

<style scoped src="../../styles/components/form/slider.css" />
