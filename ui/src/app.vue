<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { Button } from './components';
import { t } from './i18n';
import StatusBanner from './status/status-banner.vue';
import { useWallpaperStore } from './stores/wallpaper-store';
import WallpaperGrid from './wallpapers/grid.vue';
import WallpaperInspector from './wallpapers/inspector.vue';

const STATUS_POLL_INTERVAL_MS = 5000;

const store = useWallpaperStore();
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
    void store.importFiles(files);
  }
}

onMounted(() => {
  void store.initialize();
  statusTimer = setInterval(() => {
    void store.refreshStatus();
  }, STATUS_POLL_INTERVAL_MS);
});

onUnmounted(() => {
  if (statusTimer !== null) {
    clearInterval(statusTimer);
    statusTimer = null;
  }
  store.dispose();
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

    <div v-if="store.errorMessage" class="alert-bar alert-error" role="alert">
      <span>{{ store.errorMessage }}</span>
      <Button variant="ghost" size="sm" @click="store.clearError">
        {{ t('dismiss') }}
      </Button>
    </div>

    <div v-else-if="store.noticeMessage" class="alert-bar alert-notice" role="status">
      <span>{{ store.noticeMessage }}</span>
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
