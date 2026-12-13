<script setup lang="ts">
import { onUnmounted, watch } from 'vue';
import Button from '../form/button.vue';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  loading?: boolean;
}

const props = withDefaults(defineProps<ConfirmDialogProps>(), {
  loading: false,
});

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !props.loading) {
    emit('cancel');
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      window.addEventListener('keydown', handleKeydown);
    } else {
      window.removeEventListener('keydown', handleKeydown);
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <Teleport to="body">
    <Transition name="dialog-fade">
      <div
        v-if="props.open"
        class="dialog-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="props.title"
        @click.self="!props.loading && emit('cancel')"
      >
        <div class="dialog-card">
          <h3 class="dialog-title">{{ props.title }}</h3>
          <p class="dialog-message">{{ props.message }}</p>
          <div class="dialog-actions">
            <Button variant="ghost" :disabled="props.loading" @click="emit('cancel')">
              {{ props.cancelLabel }}
            </Button>
            <Button variant="danger" :loading="props.loading" @click="emit('confirm')">
              {{ props.confirmLabel }}
            </Button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped src="../../styles/components/feedback/confirm-dialog.css" />
