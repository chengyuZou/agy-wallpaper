<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { Button } from './components';
import { t } from './i18n';
import StatusBanner from './status/status-banner.vue';
import { useSettingsStore } from './stores/settings';
import { useWallpapersStore } from './stores/wallpapers';
import WallpaperGrid from './wallpapers/grid/grid.vue';
import WallpaperInspector from './wallpapers/inspector/inspector.vue';

const STATUS_POLL_INTERVAL_MS = 5000;

const settingsStore = useSettingsStore();
const wallpapersStore = useWallpapersStore();
const dragDepth = ref(0);
let statusTimer: ReturnType<typeof setInterval> | null = null;

function isFileDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

function handleDragEnter(event: DragEvent): void {
  if (!isFileDrag(event)) {
    return;
  }
  event.preventDefault();
  dragDepth.value += 1;
}

function handleDragOver(event: DragEvent): void {
  if (!isFileDrag(event)) {
    return;
  }
  event.preventDefault();
}

function handleDragLeave(event: DragEvent): void {
  if (!isFileDrag(event)) {
    return;
  }
  dragDepth.value = Math.max(0, dragDepth.value - 1);
}

function handleDrop(event: DragEvent): void {
  if (!isFileDrag(event)) {
    return;
  }
  event.preventDefault();
  dragDepth.value = 0;

  const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
  if (files.length > 0) {
    void wallpapersStore.importFiles(files);
  }
}

onMounted(() => {
  void wallpapersStore.initialize();
  statusTimer = setInterval(() => {
    void settingsStore.refreshStatus();
  }, STATUS_POLL_INTERVAL_MS);
});

onUnmounted(() => {
  if (statusTimer !== null) {
    clearInterval(statusTimer);
    statusTimer = null;
  }
  wallpapersStore.dispose();
  settingsStore.dispose();
});
</script>

<template>
  <main
    class="panel-root"
    @dragenter="handleDragEnter"
    @dragover="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDrop"
  >
    <StatusBanner />

    <div v-if="settingsStore.errorMessage" class="alert-bar alert-error" role="alert">
      <span>{{ settingsStore.errorMessage }}</span>
      <Button variant="ghost" size="sm" @click="settingsStore.clearError">
        {{ t('dismiss') }}
      </Button>
    </div>

    <div v-else-if="settingsStore.noticeMessage" class="alert-bar alert-notice" role="status">
      <span>{{ settingsStore.noticeMessage }}</span>
    </div>

    <div class="workspace-layout">
      <WallpaperGrid />
      <WallpaperInspector />
    </div>

    <div v-if="dragDepth > 0" class="drop-overlay" aria-hidden="true">
      <div class="drop-overlay-card">
        <strong>{{ t('dropTitle') }}</strong>
        <span class="drop-subtitle">{{ t('dropSubtitle') }}</span>
      </div>
    </div>
  </main>
</template>

<style scoped src="./styles/app.css" />
