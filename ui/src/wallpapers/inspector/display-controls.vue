<script setup lang="ts">
import { computed } from 'vue';
import { WALLPAPER_ITEM_SETTINGS_LIMITS } from '../../../../src/wallpapers/settings/types';
import { Button, Slider, Switch } from '../../components';
import { t } from '../../i18n';
import type { MessageKey } from '../../i18n/zh-cn';
import { useWallpapersStore } from '../../stores/wallpapers';

type VisualSliderKey = 'darkness' | 'blurPx';

interface VisualSliderConfig {
  readonly key: VisualSliderKey;
  readonly labelKey: MessageKey;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly formatValue: (value: number) => string;
}

const wallpapersStore = useWallpapersStore();
const active = computed(() => wallpapersStore.activeWallpaper);
const isResetting = computed(() =>
  active.value ? wallpapersStore.getItemAction(active.value.id) === 'resetting' : false,
);

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

const visualSliders: readonly VisualSliderConfig[] = [
  {
    key: 'darkness',
    labelKey: 'darkness',
    min: WALLPAPER_ITEM_SETTINGS_LIMITS.darkness.min,
    max: WALLPAPER_ITEM_SETTINGS_LIMITS.darkness.max,
    step: 0.01,
    formatValue: formatPercent,
  },
  {
    key: 'blurPx',
    labelKey: 'blur',
    min: WALLPAPER_ITEM_SETTINGS_LIMITS.blurPx.min,
    max: WALLPAPER_ITEM_SETTINGS_LIMITS.blurPx.max,
    step: 1,
    formatValue: (value) => `${value}px`,
  },
];

function previewNumericSetting(key: VisualSliderKey | 'volume', value: number): void {
  if (!active.value) {
    return;
  }
  wallpapersStore.updateWallpaperSettings(active.value.id, { [key]: value }, { preview: true });
}

function commitNumericSetting(key: VisualSliderKey | 'volume', value: number): void {
  if (!active.value) {
    return;
  }
  wallpapersStore.updateWallpaperSettings(active.value.id, { [key]: value });
}

function toggleMuted(muted: boolean): void {
  if (!active.value) {
    return;
  }
  wallpapersStore.updateWallpaperSettings(active.value.id, { muted });
}

function handleResetWallpaper(): void {
  if (!active.value) {
    return;
  }
  void wallpapersStore.resetWallpaperSettings(active.value.id);
}
</script>

<template>
  <div v-if="active" class="control-group">
    <Slider
      v-for="slider in visualSliders"
      :key="slider.key"
      :label="t(slider.labelKey)"
      :value-text="slider.formatValue(active.settings[slider.key])"
      :model-value="active.settings[slider.key]"
      :min="slider.min"
      :max="slider.max"
      :step="slider.step"
      @update:model-value="(value) => previewNumericSetting(slider.key, value)"
      @commit="(value) => commitNumericSetting(slider.key, value)"
    />

    <template v-if="active.mediaType === 'video'">
      <div class="row-between">
        <span class="row-label">{{ t('muteAudio') }}</span>
        <Switch
          :checked="active.settings.muted"
          :label="t('muteAudio')"
          @change="toggleMuted"
        />
      </div>

      <Slider
        :label="t('volume')"
        :value-text="formatPercent(active.settings.volume)"
        :model-value="active.settings.volume"
        :min="WALLPAPER_ITEM_SETTINGS_LIMITS.volume.min"
        :max="WALLPAPER_ITEM_SETTINGS_LIMITS.volume.max"
        :step="0.01"
        :disabled="active.settings.muted"
        @update:model-value="(value) => previewNumericSetting('volume', value)"
        @commit="(value) => commitNumericSetting('volume', value)"
      />
    </template>

    <Button block size="sm" :loading="isResetting" @click="handleResetWallpaper">
      {{ t('resetWallpaperSettings') }}
    </Button>
  </div>
</template>

<style scoped src="../../styles/wallpapers/inspector/inspector.css" />
