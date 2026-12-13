<script setup lang="ts">
import { ref, watch } from 'vue';
import { WALLPAPER_SETTINGS_LIMITS } from '../../../src/settings/types';
import { Button, TextField } from '../components';
import { t } from '../i18n';
import { useWallpaperStore } from '../stores/wallpaper-store';

const store = useWallpaperStore();
const cdpPortDraft = ref(String(store.settings.cdpPort));

watch(
  () => store.settings.cdpPort,
  (port) => {
    cdpPortDraft.value = String(port);
  },
);

function applyCdpPort(): void {
  const parsed = Number(cdpPortDraft.value);
  if (
    !Number.isInteger(parsed) ||
    parsed < WALLPAPER_SETTINGS_LIMITS.cdpPort.min ||
    parsed > WALLPAPER_SETTINGS_LIMITS.cdpPort.max
  ) {
    cdpPortDraft.value = String(store.settings.cdpPort);
    return;
  }

  if (parsed !== store.settings.cdpPort) {
    store.updateSettings({ cdpPort: parsed });
  }
}
</script>

<template>
  <div class="control-group">
    <div class="row-between">
      <span class="row-label">{{ t('cdpPort') }}</span>
      <div class="port-row">
        <div class="port-input">
          <TextField
            v-model="cdpPortDraft"
            type="number"
            :aria-label="t('cdpPort')"
            :min="WALLPAPER_SETTINGS_LIMITS.cdpPort.min"
            :max="WALLPAPER_SETTINGS_LIMITS.cdpPort.max"
            @enter="applyCdpPort"
          />
        </div>
        <Button size="sm" @click="applyCdpPort">{{ t('applyPort') }}</Button>
      </div>
    </div>

    <Button block :loading="store.resetting" @click="store.resetAll">
      {{ t('resetDefaults') }}
    </Button>
  </div>
</template>

<style scoped src="../styles/wallpapers/inspector.css" />
