<script setup lang="ts">
import { DEFAULT_WALLPAPER_ITEM_SETTINGS } from '../../../../src/wallpapers/settings/types';
import { useWallpapersStore } from '../../stores/wallpapers';
import ActiveWallpaperDetails from './details.vue';
import DisplayControls from './display-controls.vue';
import WallpaperPreview from './preview.vue';

const wallpapersStore = useWallpapersStore();
</script>

<template>
  <aside class="inspector-card">
    <WallpaperPreview
      :wallpaper="wallpapersStore.activeWallpaper"
      :darkness="wallpapersStore.activeWallpaper?.settings.darkness ?? DEFAULT_WALLPAPER_ITEM_SETTINGS.darkness"
      :blur-px="wallpapersStore.activeWallpaper?.settings.blurPx ?? DEFAULT_WALLPAPER_ITEM_SETTINGS.blurPx"
    />

    <ActiveWallpaperDetails />
    <DisplayControls />
  </aside>
</template>

<style scoped src="../../styles/wallpapers/inspector/inspector.css" />
