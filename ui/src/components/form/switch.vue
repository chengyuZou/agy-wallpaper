<script setup lang="ts">
export interface SwitchProps {
  checked: boolean;
  label: string;
  disabled?: boolean;
}

const props = withDefaults(defineProps<SwitchProps>(), {
  disabled: false,
});

const emit = defineEmits<{
  change: [checked: boolean];
}>();

function toggle(): void {
  if (props.disabled) {
    return;
  }
  emit('change', !props.checked);
}
</script>

<template>
  <button
    type="button"
    role="switch"
    class="switch"
    :aria-checked="props.checked"
    :aria-label="props.label"
    :disabled="props.disabled"
    @click="toggle"
  >
    <span class="thumb" />
  </button>
</template>

<style scoped src="../../styles/components/form/switch.css" />
