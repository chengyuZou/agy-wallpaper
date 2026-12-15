<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { PanelWallpaperItem } from '../../api/wallpapers';
import { t } from '../../i18n';

const props = defineProps<{
  wallpaper: PanelWallpaperItem | null;
  darkness: number;
  blurPx: number;
}>();

const displayedWallpaper = ref<PanelWallpaperItem | null>(null);
const incomingWallpaper = ref<PanelWallpaperItem | null>(null);

function promoteIncoming(expectedId: string): void {
  if (!incomingWallpaper.value || incomingWallpaper.value.id !== expectedId) {
    return;
  }

  displayedWallpaper.value = incomingWallpaper.value;
  incomingWallpaper.value = null;
}

watch(
  () => props.wallpaper,
  (nextWallpaper) => {
    if (!nextWallpaper) {
      displayedWallpaper.value = null;
      incomingWallpaper.value = null;
      return;
    }

    if (displayedWallpaper.value?.id === nextWallpaper.id) {
      incomingWallpaper.value = null;
      return;
    }

    const isPlaceholderOnly = !nextWallpaper.previewUrl && nextWallpaper.mediaType !== 'video';
    if (isPlaceholderOnly) {
      displayedWallpaper.value = nextWallpaper;
      incomingWallpaper.value = null;
      return;
    }

    // Preload incoming media in a hidden element before swapping so crossfade never flashes blank.
    incomingWallpaper.value = nextWallpaper;
  },
  { immediate: true },
);

const mediaStyle = computed(() => ({
  filter: `blur(${props.blurPx}px)`,
  transform: `scale(${1 + props.blurPx / 100})`,
}));

const veilStyle = computed(() => ({
  background: `rgba(0, 0, 0, ${props.darkness})`,
}));
</script>

<template>
  <div class="preview-box">
    <Transition name="preview-fade">
      <div
        v-if="displayedWallpaper"
        :key="displayedWallpaper.id"
        class="preview-frame"
      >
        <img
          v-if="displayedWallpaper.previewUrl"
          :src="displayedWallpaper.previewUrl"
          :alt="displayedWallpaper.title"
          class="preview-media"
          :style="mediaStyle"
          draggable="false"
        />
        <video
          v-else-if="displayedWallpaper.mediaType === 'video'"
          :src="displayedWallpaper.mediaUrl"
          class="preview-media"
          :style="mediaStyle"
          preload="metadata"
          muted
          playsinline
        />
        <div v-else class="preview-empty">
          {{
            displayedWallpaper.mediaType === 'scene'
              ? t('previewScenePlaceholder')
              : t('previewWebPlaceholder')
          }}
        </div>
      </div>
      <div v-else key="empty" class="preview-frame">
        <div class="preview-empty">{{ t('previewEmpty') }}</div>
      </div>
    </Transition>

    <div v-if="displayedWallpaper" class="preview-veil" :style="veilStyle" />

    <div v-if="incomingWallpaper" class="preview-preloader" aria-hidden="true">
      <img
        v-if="incomingWallpaper.previewUrl"
        :key="`img:${incomingWallpaper.id}`"
        :src="incomingWallpaper.previewUrl"
        alt=""
        @load="promoteIncoming(incomingWallpaper.id)"
        @error="promoteIncoming(incomingWallpaper.id)"
      />
      <video
        v-else-if="incomingWallpaper.mediaType === 'video'"
        :key="`video:${incomingWallpaper.id}`"
        :src="incomingWallpaper.mediaUrl"
        preload="metadata"
        muted
        playsinline
        @loadeddata="promoteIncoming(incomingWallpaper.id)"
        @error="promoteIncoming(incomingWallpaper.id)"
      />
    </div>
  </div>
</template>

<style scoped src="../../styles/wallpapers/inspector/preview.css" />
