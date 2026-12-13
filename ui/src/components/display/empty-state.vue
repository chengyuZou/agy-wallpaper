<script setup lang="ts">
export interface EmptyStateProps {
  title: string;
  description?: string;
}

const props = withDefaults(defineProps<EmptyStateProps>(), {
  description: '',
});
</script>

<template>
  <div class="empty-state">
    <p class="title">{{ props.title }}</p>
    <p v-if="props.description" class="description">{{ props.description }}</p>
  </div>
</template>

<style scoped src="../../styles/components/display/empty-state.css" />
