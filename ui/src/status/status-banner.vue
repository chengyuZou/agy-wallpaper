<script setup lang="ts">
import { computed } from 'vue';
import { Button, Switch } from '../components';
import { t, toggleLocale } from '../i18n';
import { useWallpaperStore } from '../stores/wallpaper-store';

const store = useWallpaperStore();

const dotState = computed(() => {
  if (!store.serverReachable) {
    return 'offline';
  }
  return store.cdpStatus.state;
});

const statusTitle = computed(() => {
  if (!store.serverReachable) {
    return t('statusServerOffline');
  }
  if (store.cdpStatus.state === 'connected') {
    return t('statusConnected', { count: store.cdpStatus.connectedWindowCount });
  }
  if (store.cdpStatus.state === 'stopped') {
    return t('statusStopped');
  }
  return t('statusWaiting', { port: store.cdpStatus.cdpPort });
});

const statusHint = computed(() => {
  if (!store.serverReachable) {
    return store.serverOfflineReason ?? t('statusServerOfflineHint');
  }
  if (store.cdpStatus.state === 'connected') {
    return t('statusConnectedHint', { port: store.cdpStatus.cdpPort });
  }
  return t('statusWaitingHint', { port: store.cdpStatus.cdpPort });
});

function handleToggleEnabled(enabled: boolean): void {
  store.updateSettings({ enabled });
}

function handleRefresh(): void {
  void Promise.all([store.refreshWallpapers({ forceRefresh: true }), store.refreshStatus()]);
}
</script>

<template>
  <header class="status-banner">
    <div class="status-left">
      <span class="status-dot" :data-state="dotState" />
      <div class="status-text">
        <span class="status-title">{{ statusTitle }}</span>
        <span class="status-subtitle" :title="statusHint">{{ statusHint }}</span>
      </div>
    </div>

    <div class="status-actions">
      <Button variant="ghost" size="sm" @click="toggleLocale">
        {{ t('languageSwitch') }}
      </Button>

      <Button variant="ghost" size="sm" :loading="store.loading" @click="handleRefresh">
        {{ t('refresh') }}
      </Button>

      <label class="toggle-label">
        <span>{{ t('toggleWallpaper') }}</span>
        <Switch
          :checked="store.settings.enabled"
          :label="t('toggleWallpaper')"
          @change="handleToggleEnabled"
        />
      </label>
    </div>
  </header>
</template>

<style scoped src="../styles/status/status-banner.css" />
