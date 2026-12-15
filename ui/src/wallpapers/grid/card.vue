<script setup lang="ts">
import { computed, ref } from 'vue';
import type { PanelWallpaperItem } from '../../api/wallpapers';
import { Badge } from '../../components';
import { t } from '../../i18n';
import type { WallpaperItemAction } from '../../stores/wallpapers';

const props = defineProps<{
  item: PanelWallpaperItem;
  active: boolean;
  menuOpen: boolean;
  showVideoFallback: boolean;
  busyAction: WallpaperItemAction | null;
}>();

const emit = defineEmits<{
  activate: [id: string];
  openContextMenu: [item: PanelWallpaperItem, event: MouseEvent];
  openButtonMenu: [item: PanelWallpaperItem, event: MouseEvent];
}>();

const cardRef = ref<HTMLElement | null>(null);

defineExpose({
  el: cardRef,
});

const isBusy = computed(() => props.busyAction !== null);

const busyLabel = computed(() => {
  switch (props.busyAction) {
    case 'deleting':
      return t('cardDeleting');
    case 'renaming':
      return t('cardRenaming');
    case 'resetting':
      return t('cardResetting');
    default:
      return '';
  }
});

const mediaLabel = computed(() => {
  switch (props.item.mediaType) {
    case 'video':
      return t('mediaVideo');
    case 'web':
      return t('mediaWeb');
    case 'scene':
      return t('mediaScene');
    default:
      return t('mediaImage');
  }
});

function handleActivate(): void {
  if (isBusy.value) {
    return;
  }
  emit('activate', props.item.id);
}

function handleContextMenu(event: MouseEvent): void {
  if (isBusy.value) {
    return;
  }
  emit('openContextMenu', props.item, event);
}

function handleButtonMenu(event: MouseEvent): void {
  if (isBusy.value) {
    return;
  }
  emit('openButtonMenu', props.item, event);
}
</script>

<template>
  <div
    ref="cardRef"
    role="button"
    :tabindex="isBusy ? -1 : 0"
    class="wallpaper-card"
    :class="{ 'menu-open': props.menuOpen, 'is-busy': isBusy }"
    :aria-pressed="props.active"
    :aria-disabled="isBusy || undefined"
    @click="handleActivate"
    @keydown.enter.prevent="handleActivate"
    @keydown.space.prevent="handleActivate"
    @contextmenu.prevent="handleContextMenu"
  >
    <div class="card-thumb">
      <img
        v-if="props.item.previewUrl"
        :src="props.item.previewUrl"
        :alt="props.item.title"
        class="card-media"
        loading="lazy"
        decoding="async"
        draggable="false"
      />
      <video
        v-else-if="props.item.mediaType === 'video' && props.showVideoFallback"
        :src="props.item.mediaUrl"
        class="card-media"
        preload="metadata"
        muted
        playsinline
      />
      <div v-else class="card-placeholder">{{ mediaLabel }}</div>

      <div class="card-badges">
        <Badge variant="muted">{{ mediaLabel }}</Badge>
        <Badge v-if="props.active" variant="accent">
          {{ t('activeBadge') }}
        </Badge>
      </div>

      <button
        v-if="!isBusy"
        type="button"
        class="card-menu-trigger"
        :aria-label="t('cardMenuMore')"
        :title="t('cardMenuMore')"
        @click.stop="handleButtonMenu"
        @keydown.enter.stop
        @keydown.space.stop
      >
        &middot;&middot;&middot;
      </button>

      <Transition name="busy-fade">
        <div v-if="isBusy" class="card-busy-overlay" role="status" aria-live="polite">
          <span class="card-busy-spinner" aria-hidden="true" />
          <span class="card-busy-text">{{ busyLabel }}</span>
        </div>
      </Transition>
    </div>

    <div class="card-footer">
      <span class="card-title" :title="props.item.title">{{ props.item.title }}</span>
      <span class="card-source">
        {{ props.item.source === 'steam' ? t('filterSteam') : t('filterLocal') }}
      </span>
    </div>
  </div>
</template>

<style scoped src="../../styles/wallpapers/grid/card.css" />
