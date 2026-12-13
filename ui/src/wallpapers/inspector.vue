<script setup lang="ts">
import { useWallpaperStore } from '../stores/wallpaper-store';
import ActiveWallpaperDetails from './active-wallpaper-details.vue';
import ConnectionSettings from './connection-settings.vue';
import DisplayControls from './display-controls.vue';
import WallpaperPreview from './preview.vue';

const store = useWallpaperStore();
</script>

<template>
  <aside class="inspector-card">
    <WallpaperPreview
      :wallpaper="store.activeWallpaper"
      :darkness="store.settings.darkness"
      :blur-px="store.settings.blurPx"
    />

    <ActiveWallpaperDetails />
    <DisplayControls />
    <ConnectionSettings />
  </aside>
</template>

<style scoped src="../styles/wallpapers/inspector.css" />
