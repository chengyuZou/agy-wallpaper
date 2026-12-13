<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { GLOBAL_SETTINGS_LIMITS } from '../../../src/settings/types';
import { Button, Slider, Switch, TextField } from '../components';
import { t, toggleLocale } from '../i18n';
import { useSettingsStore } from '../stores/settings';
import { useWallpapersStore } from '../stores/wallpapers';

const settingsStore = useSettingsStore();
const wallpapersStore = useWallpapersStore();

const popoverOpen = ref(false);
const anchorRef = ref<HTMLElement | null>(null);
const cdpPortDraft = ref(String(settingsStore.settings.cdpPort));

watch(
  () => settingsStore.settings.cdpPort,
  (port) => {
    cdpPortDraft.value = String(port);
  },
);

const dotState = computed(() => {
  if (!settingsStore.serverReachable) {
    return 'offline';
  }
  return settingsStore.cdpStatus.state;
});

const statusTitle = computed(() => {
  if (!settingsStore.serverReachable) {
    return t('statusServerOffline');
  }
  if (settingsStore.cdpStatus.state === 'connected') {
    return t('statusConnected', { count: settingsStore.cdpStatus.connectedWindowCount });
  }
  if (settingsStore.cdpStatus.state === 'stopped') {
    return t('statusStopped');
  }
  return t('statusWaiting', { port: settingsStore.cdpStatus.cdpPort });
});

const statusHint = computed(() => {
  if (!settingsStore.serverReachable) {
    return settingsStore.serverOfflineReason ?? t('statusServerOfflineHint');
  }
  if (settingsStore.cdpStatus.state === 'connected') {
    return t('statusConnectedHint', { port: settingsStore.cdpStatus.cdpPort });
  }
  return t('statusWaitingHint', { port: settingsStore.cdpStatus.cdpPort });
});

const statusTooltip = computed(() => `${statusTitle.value} · ${statusHint.value}`);

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function togglePopover(): void {
  popoverOpen.value = !popoverOpen.value;
}

function closePopover(): void {
  popoverOpen.value = false;
}

function handleDocumentPointerDown(event: PointerEvent): void {
  if (!popoverOpen.value) {
    return;
  }
  const target = event.target as Node | null;
  if (anchorRef.value && target && anchorRef.value.contains(target)) {
    return;
  }
  closePopover();
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && popoverOpen.value) {
    closePopover();
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown);
  document.addEventListener('keydown', handleDocumentKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown);
  document.removeEventListener('keydown', handleDocumentKeydown);
});

function applyCdpPort(): void {
  const parsed = Number(cdpPortDraft.value);
  if (
    !Number.isInteger(parsed) ||
    parsed < GLOBAL_SETTINGS_LIMITS.cdpPort.min ||
    parsed > GLOBAL_SETTINGS_LIMITS.cdpPort.max
  ) {
    cdpPortDraft.value = String(settingsStore.settings.cdpPort);
    return;
  }

  if (parsed !== settingsStore.settings.cdpPort) {
    settingsStore.updateSettings({ cdpPort: parsed });
  }
}

function handlePanelOverlayPreview(value: number): void {
  settingsStore.updateSettings({ panelOverlay: value }, { preview: true });
}

function handlePanelOverlayCommit(value: number): void {
  settingsStore.updateSettings({ panelOverlay: value });
}

function handleResetGlobalSettings(): void {
  void settingsStore.resetSettings();
}

function handleToggleEnabled(enabled: boolean): void {
  settingsStore.updateSettings({ enabled });
}

function handleRefresh(): void {
  void Promise.all([
    wallpapersStore.refreshWallpapers({ forceRefresh: true }),
    settingsStore.refreshStatus(),
  ]);
}
</script>

<template>
  <header class="status-banner">
    <div ref="anchorRef" class="status-anchor">
      <button
        type="button"
        class="status-pill"
        :class="{ 'is-open': popoverOpen }"
        :title="statusTooltip"
        :aria-expanded="popoverOpen"
        aria-haspopup="dialog"
        @click="togglePopover"
      >
        <span class="status-dot" :data-state="dotState" />
        <span class="status-port">:{{ settingsStore.cdpStatus.cdpPort }}</span>
      </button>

      <Transition name="popover-pop">
        <div
          v-if="popoverOpen"
          class="global-popover"
          role="dialog"
          :aria-label="t('globalSettings')"
        >
          <div class="popover-status">
            <span class="status-dot" :data-state="dotState" />
            <div class="status-text">
              <span class="status-title">{{ statusTitle }}</span>
              <span class="status-subtitle">{{ statusHint }}</span>
            </div>
          </div>

          <Slider
            :label="t('panelOverlay')"
            :value-text="formatPercent(settingsStore.settings.panelOverlay)"
            :model-value="settingsStore.settings.panelOverlay"
            :min="GLOBAL_SETTINGS_LIMITS.panelOverlay.min"
            :max="GLOBAL_SETTINGS_LIMITS.panelOverlay.max"
            :step="0.01"
            @update:model-value="handlePanelOverlayPreview"
            @commit="handlePanelOverlayCommit"
          />

          <div class="popover-port-row">
            <span class="popover-label">{{ t('cdpPort') }}</span>
            <div class="popover-port-controls">
              <div class="popover-port-input">
                <TextField
                  v-model="cdpPortDraft"
                  type="number"
                  :aria-label="t('cdpPort')"
                  :min="GLOBAL_SETTINGS_LIMITS.cdpPort.min"
                  :max="GLOBAL_SETTINGS_LIMITS.cdpPort.max"
                  @enter="applyCdpPort"
                />
              </div>
              <Button size="sm" @click="applyCdpPort">{{ t('applyPort') }}</Button>
            </div>
          </div>

          <Button block :loading="settingsStore.resetting" @click="handleResetGlobalSettings">
            {{ t('resetDefaults') }}
          </Button>
        </div>
      </Transition>
    </div>

    <div class="status-actions">
      <Button variant="ghost" size="sm" @click="toggleLocale">
        {{ t('languageSwitch') }}
      </Button>

      <Button
        variant="ghost"
        size="sm"
        :loading="wallpapersStore.listState === 'loading'"
        @click="handleRefresh"
      >
        {{ t('refresh') }}
      </Button>

      <label class="toggle-label">
        <span>{{ t('toggleWallpaper') }}</span>
        <Switch
          :checked="settingsStore.settings.enabled"
          :label="t('toggleWallpaper')"
          @change="handleToggleEnabled"
        />
      </label>
    </div>
  </header>
</template>

<style scoped src="../styles/status/status-banner.css" />
