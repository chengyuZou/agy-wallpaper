<script setup lang="ts">
export interface TextFieldProps {
  modelValue: string;
  type?: 'text' | 'search' | 'number';
  placeholder?: string;
  ariaLabel?: string;
  min?: number;
  max?: number;
  disabled?: boolean;
}

const props = withDefaults(defineProps<TextFieldProps>(), {
  type: 'text',
  placeholder: '',
  ariaLabel: '',
  disabled: false,
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  commit: [value: string];
  enter: [];
}>();

function handleInput(event: Event): void {
  emit('update:modelValue', (event.target as HTMLInputElement).value);
}

function handleChange(event: Event): void {
  emit('commit', (event.target as HTMLInputElement).value);
}
</script>

<template>
  <input
    class="text-field"
    :type="props.type"
    :value="props.modelValue"
    :placeholder="props.placeholder"
    :aria-label="props.ariaLabel || props.placeholder"
    :min="props.min"
    :max="props.max"
    :disabled="props.disabled"
    @input="handleInput"
    @change="handleChange"
    @keydown.enter="emit('enter')"
  />
</template>

<style scoped src="../../styles/components/form/text-field.css" />
