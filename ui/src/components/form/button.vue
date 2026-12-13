<script setup lang="ts">
export interface ButtonProps {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  size?: 'sm' | 'md';
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
  loading?: boolean;
  block?: boolean;
}

const props = withDefaults(defineProps<ButtonProps>(), {
  variant: 'secondary',
  size: 'md',
  type: 'button',
  disabled: false,
  loading: false,
  block: false,
});
</script>

<template>
  <button
    class="button"
    :class="[`variant-${props.variant}`, `size-${props.size}`, { block: props.block }]"
    :type="props.type"
    :disabled="props.disabled || props.loading"
  >
    <span v-if="props.loading" class="spinner" aria-hidden="true" />
    <slot />
  </button>
</template>

<style scoped src="../../styles/components/form/button.css" />
