<script setup lang="ts">
import { computed } from 'vue';
import type {
  WallpaperBoolProperty,
  WallpaperColorProperty,
  WallpaperComboProperty,
  WallpaperPropertyValue,
  WallpaperSliderProperty,
  WallpaperTextInputProperty,
} from '../../../../src/wallpapers/types';
import { Slider, Switch, TextField } from '../../components';
import { t } from '../../i18n';
import { useWallpapersStore } from '../../stores/wallpapers';

const wallpapersStore = useWallpapersStore();
const active = computed(() => wallpapersStore.activeWallpaper);
const customProperties = computed(() =>
  active.value?.mediaType === 'web' || active.value?.mediaType === 'scene'
    ? active.value.customProperties
    : [],
);

function getRawValue(key: string): WallpaperPropertyValue | undefined {
  return active.value?.settings.properties[key];
}

function readSliderValue(property: WallpaperSliderProperty): number {
  const raw = getRawValue(property.key);
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : property.defaultValue;
}

function formatSliderValue(value: number): string {
  return Number(value.toFixed(4)).toString();
}

function readBoolValue(property: WallpaperBoolProperty): boolean {
  const raw = getRawValue(property.key);
  return typeof raw === 'boolean' ? raw : property.defaultValue;
}

function readStringValue(
  property: WallpaperComboProperty | WallpaperColorProperty | WallpaperTextInputProperty,
): string {
  const raw = getRawValue(property.key);
  return typeof raw === 'string' ? raw : property.defaultValue;
}

function rgbDecimalsToHex(rgbString: string): string {
  const parts = rgbString.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((channel) => !Number.isFinite(channel))) {
    return '#ffffff';
  }

  return `#${parts
    .map((channel) => {
      const clamped = Math.min(1, Math.max(0, channel));
      return Math.round(clamped * 255)
        .toString(16)
        .padStart(2, '0');
    })
    .join('')}`;
}

function hexToRgbDecimals(hex: string): string {
  const normalized = hex.startsWith('#') ? hex.slice(1) : hex;
  if (normalized.length !== 6) {
    return '1 1 1';
  }

  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return '1 1 1';
  }

  return [r, g, b].map((byte) => Number((byte / 255).toFixed(3))).join(' ');
}

function previewProperty(key: string, value: WallpaperPropertyValue): void {
  if (!active.value) {
    return;
  }
  wallpapersStore.updateWallpaperSettings(
    active.value.id,
    { properties: { [key]: value } },
    { preview: true },
  );
}

function commitProperty(key: string, value: WallpaperPropertyValue): void {
  if (!active.value) {
    return;
  }
  wallpapersStore.updateWallpaperSettings(active.value.id, { properties: { [key]: value } });
}

function handleComboChange(key: string, event: Event): void {
  const target = event.target as HTMLSelectElement;
  commitProperty(key, target.value);
}

function handleColorInput(property: WallpaperColorProperty, event: Event): void {
  const target = event.target as HTMLInputElement;
  previewProperty(property.key, hexToRgbDecimals(target.value));
}

function handleColorCommit(property: WallpaperColorProperty, event: Event): void {
  const target = event.target as HTMLInputElement;
  commitProperty(property.key, hexToRgbDecimals(target.value));
}
</script>

<template>
  <div v-if="active && customProperties.length > 0" class="control-group">
    <div class="section-heading">{{ t('customPropertiesHeading') }}</div>

    <template v-for="property in customProperties" :key="property.key">
      <Slider
        v-if="property.type === 'slider'"
        :label="property.label"
        :value-text="formatSliderValue(readSliderValue(property))"
        :model-value="readSliderValue(property)"
        :min="property.min"
        :max="property.max"
        :step="property.step"
        @update:model-value="(value) => previewProperty(property.key, value)"
        @commit="(value) => commitProperty(property.key, value)"
      />

      <div v-else-if="property.type === 'bool'" class="row-between">
        <span class="row-label" :title="property.label">{{ property.label }}</span>
        <Switch
          :checked="readBoolValue(property)"
          :label="property.label"
          @change="(checked) => commitProperty(property.key, checked)"
        />
      </div>

      <label v-else-if="property.type === 'combo'" class="field-stack">
        <span class="row-label" :title="property.label">{{ property.label }}</span>
        <select
          class="select-field"
          :value="readStringValue(property)"
          @change="(event) => handleComboChange(property.key, event)"
        >
          <option
            v-for="option in property.options"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option>
        </select>
      </label>

      <div v-else-if="property.type === 'color'" class="row-between">
        <span class="row-label" :title="property.label">{{ property.label }}</span>
        <label class="color-picker-wrap">
          <span class="color-hex">{{ rgbDecimalsToHex(readStringValue(property)) }}</span>
          <input
            type="color"
            class="color-input"
            :aria-label="property.label"
            :value="rgbDecimalsToHex(readStringValue(property))"
            @input="(event) => handleColorInput(property, event)"
            @change="(event) => handleColorCommit(property, event)"
          />
        </label>
      </div>

      <label v-else-if="property.type === 'textinput'" class="field-stack">
        <span class="row-label" :title="property.label">{{ property.label }}</span>
        <TextField
          :model-value="readStringValue(property)"
          :aria-label="property.label"
          @update:model-value="(value) => previewProperty(property.key, value)"
          @commit="(value) => commitProperty(property.key, value)"
          @enter="commitProperty(property.key, readStringValue(property))"
        />
      </label>
    </template>
  </div>
</template>

<style scoped src="../../styles/wallpapers/inspector/inspector.css" />
