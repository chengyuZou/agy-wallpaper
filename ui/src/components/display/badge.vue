<script setup lang="ts">
export interface BadgeProps {
  variant?: 'accent' | 'muted';
}

const props = withDefaults(defineProps<BadgeProps>(), {
  variant: 'muted',
});
</script>

<template>
  <span class="badge" :class="`variant-${props.variant}`">
    <slot />
  </span>
</template>

<style scoped src="../../styles/components/display/badge.css" />
