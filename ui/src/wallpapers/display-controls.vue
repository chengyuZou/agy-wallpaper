<script setup lang="ts">
import { WALLPAPER_SETTINGS_LIMITS } from '../../../src/settings/types';
import { Slider, Switch } from '../components';
import { t } from '../i18n';
import type { MessageKey } from '../i18n/zh-cn';
import { useWallpaperStore } from '../stores/wallpaper-store';

type DisplaySliderKey = 'darkness' | 'panelOverlay' | 'blurPx';

interface DisplaySliderConfig {
  readonly key: DisplaySliderKey;
  readonly labelKey: MessageKey;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly formatValue: (value: number) => string;
}

const store = useWallpaperStore();

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

const displaySliders: readonly DisplaySliderConfig[] = [
  {
    key: 'darkness',
    labelKey: 'darkness',
    min: WALLPAPER_SETTINGS_LIMITS.darkness.min,
    max: WALLPAPER_SETTINGS_LIMITS.darkness.max,
    step: 0.01,
    formatValue: formatPercent,
  },
  {
    key: 'panelOverlay',
    labelKey: 'panelOverlay',
    min: WALLPAPER_SETTINGS_LIMITS.panelOverlay.min,
    max: WALLPAPER_SETTINGS_LIMITS.panelOverlay.max,
    step: 0.01,
    formatValue: formatPercent,
  },
  {
    key: 'blurPx',
    labelKey: 'blur',
    min: WALLPAPER_SETTINGS_LIMITS.blurPx.min,
    max: WALLPAPER_SETTINGS_LIMITS.blurPx.max,
    step: 1,
    formatValue: (value) => `${value}px`,
  },
];

function previewNumericSetting(key: DisplaySliderKey | 'volume', value: number): void {
  store.previewSettings({ [key]: value });
}

function commitNumericSetting(key: DisplaySliderKey | 'volume', value: number): void {
  store.commitPreviewedSettings({ [key]: value });
}

function toggleMuted(muted: boolean): void {
  store.updateSettings({ muted });
}
</script>

<template>
  <div class="control-group">
    <Slider
      v-for="slider in displaySliders"
      :key="slider.key"
      :label="t(slider.labelKey)"
      :value-text="slider.formatValue(store.settings[slider.key])"
      :model-value="store.settings[slider.key]"
      :min="slider.min"
      :max="slider.max"
      :step="slider.step"
      @update:model-value="(value) => previewNumericSetting(slider.key, value)"
      @commit="(value) => commitNumericSetting(slider.key, value)"
    />

    <div class="row-between">
      <span class="row-label">{{ t('muteAudio') }}</span>
      <Switch
        :checked="store.settings.muted"
        :label="t('muteAudio')"
        @change="toggleMuted"
      />
    </div>

    <Slider
      :label="t('volume')"
      :value-text="formatPercent(store.settings.volume)"
      :model-value="store.settings.volume"
      :min="WALLPAPER_SETTINGS_LIMITS.volume.min"
      :max="WALLPAPER_SETTINGS_LIMITS.volume.max"
      :step="0.01"
      :disabled="store.settings.muted"
      @update:model-value="(value) => previewNumericSetting('volume', value)"
      @commit="(value) => commitNumericSetting('volume', value)"
    />
  </div>
</template>

<style scoped src="../styles/wallpapers/inspector.css" />
