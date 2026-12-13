<script setup lang="ts">
import { computed } from 'vue';
import { DEFAULT_WALLPAPER_ITEM_SETTINGS } from '../../../../src/wallpapers/settings/types';
import { Button } from '../../components';
import { t } from '../../i18n';
import { useWallpapersStore } from '../../stores/wallpapers';
import CustomProperties from './custom-properties.vue';
import ActiveWallpaperDetails from './details.vue';
import DisplayControls from './display-controls.vue';
import WallpaperPreview from './preview.vue';

const wallpapersStore = useWallpapersStore();
const active = computed(() => wallpapersStore.activeWallpaper);
const isResetting = computed(() =>
  active.value ? wallpapersStore.getItemAction(active.value.id) === 'resetting' : false,
);

function handleResetWallpaper(): void {
  if (!active.value) {
    return;
  }
  void wallpapersStore.resetWallpaperSettings(active.value.id);
}
</script>

<template>
  <aside class="inspector-card">
    <WallpaperPreview
      :wallpaper="active"
      :darkness="active?.settings.darkness ?? DEFAULT_WALLPAPER_ITEM_SETTINGS.darkness"
      :blur-px="active?.settings.blurPx ?? DEFAULT_WALLPAPER_ITEM_SETTINGS.blurPx"
    />

    <div class="inspector-body">
      <ActiveWallpaperDetails />
      <DisplayControls />
      <CustomProperties />

      <div v-if="active" class="control-group">
        <Button block size="sm" :loading="isResetting" @click="handleResetWallpaper">
          {{ t('resetWallpaperSettings') }}
        </Button>
      </div>
    </div>
  </aside>
</template>

<style scoped src="../../styles/wallpapers/inspector/inspector.css" />
