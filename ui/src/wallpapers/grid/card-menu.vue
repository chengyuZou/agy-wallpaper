<script setup lang="ts">
import { computed, onUnmounted, watch } from 'vue';
import type { PanelWallpaperItem } from '../../api/wallpapers';
import { t } from '../../i18n';

const MENU_ESTIMATED_WIDTH = 180;
const MENU_ESTIMATED_HEIGHT = 152;
const VIEWPORT_MARGIN = 10;

const props = defineProps<{
  item: PanelWallpaperItem | null;
  x: number;
  y: number;
  busy: boolean;
}>();

const emit = defineEmits<{
  close: [];
  apply: [item: PanelWallpaperItem];
  rename: [item: PanelWallpaperItem];
  delete: [item: PanelWallpaperItem];
}>();

const positionStyle = computed(() => {
  const maxX = Math.max(VIEWPORT_MARGIN, window.innerWidth - MENU_ESTIMATED_WIDTH - VIEWPORT_MARGIN);
  const maxY = Math.max(VIEWPORT_MARGIN, window.innerHeight - MENU_ESTIMATED_HEIGHT - VIEWPORT_MARGIN);
  const left = Math.min(Math.max(VIEWPORT_MARGIN, props.x), maxX);
  const top = Math.min(Math.max(VIEWPORT_MARGIN, props.y), maxY);
  return {
    left: `${left}px`,
    top: `${top}px`,
  };
});

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    emit('close');
  }
}

function handleOutsideAction(): void {
  emit('close');
}

watch(
  () => props.item !== null,
  (isOpen) => {
    if (isOpen) {
      window.addEventListener('keydown', handleKeydown);
      window.addEventListener('pointerdown', handleOutsideAction);
      window.addEventListener('scroll', handleOutsideAction, true);
      window.addEventListener('blur', handleOutsideAction);
    } else {
      window.removeEventListener('keydown', handleKeydown);
      window.removeEventListener('pointerdown', handleOutsideAction);
      window.removeEventListener('scroll', handleOutsideAction, true);
      window.removeEventListener('blur', handleOutsideAction);
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('pointerdown', handleOutsideAction);
  window.removeEventListener('scroll', handleOutsideAction, true);
  window.removeEventListener('blur', handleOutsideAction);
});
</script>

<template>
  <Teleport to="body">
    <Transition name="menu-pop">
      <div
        v-if="props.item"
        class="card-menu"
        role="menu"
        :style="positionStyle"
        @pointerdown.stop
        @contextmenu.prevent
      >
        <div class="menu-header" :title="props.item.title">{{ props.item.title }}</div>

        <button
          type="button"
          class="menu-item"
          role="menuitem"
          @click="emit('apply', props.item); emit('close')"
        >
          <span>{{ t('cardMenuApply') }}</span>
        </button>

        <template v-if="props.item.source === 'local'">
          <div class="menu-divider" />

          <button
            type="button"
            class="menu-item"
            role="menuitem"
            :disabled="props.busy"
            @click="emit('rename', props.item); emit('close')"
          >
            <span>{{ t('rename') }}</span>
          </button>

          <button
            type="button"
            class="menu-item menu-item-danger"
            role="menuitem"
            :disabled="props.busy"
            @click="emit('delete', props.item); emit('close')"
          >
            <span>{{ t('delete') }}</span>
          </button>
        </template>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped src="../../styles/wallpapers/grid/card-menu.css" />
