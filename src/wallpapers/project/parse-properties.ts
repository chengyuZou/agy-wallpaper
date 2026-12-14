import { parseClampedRgbColor } from '../settings/sanitize.js';
import type { WallpaperComboOption, WallpaperProperty } from '../types.js';

const SCHEME_COLOR_KEY = 'schemecolor';
const SCHEME_COLOR_LABEL = 'ui_browse_properties_scheme_color';
const DEFAULT_RGB_COLOR = '1 1 1';

function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// Strips HTML tags that some Workshop authors embed inside project.json property labels.
function normalizePropertyLabel(rawText: unknown, fallbackKey: string): string {
  if (typeof rawText !== 'string') {
    return fallbackKey;
  }

  const stripped = rawText
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length > 0 ? stripped : fallbackKey;
}

function parseSliderProperty(
  key: string,
  label: string,
  order: number,
  rawProp: Record<string, unknown>,
): WallpaperProperty | null {
  const rawMin = readFiniteNumber(rawProp['min']) ?? 0;
  const rawMax = readFiniteNumber(rawProp['max']) ?? 1;
  const min = Math.min(rawMin, rawMax);
  const max = Math.max(rawMin, rawMax);

  const explicitStep = readFiniteNumber(rawProp['step']);
  const defaultStep = rawProp['fraction'] === true || max - min <= 1 ? 0.01 : 1;
  const step = explicitStep !== null && explicitStep > 0 ? explicitStep : defaultStep;

  const rawDefault = readFiniteNumber(rawProp['value']) ?? min;
  const defaultValue = Math.min(max, Math.max(min, rawDefault));

  return {
    key,
    label,
    order,
    type: 'slider',
    min,
    max,
    step,
    defaultValue,
  };
}

function parseComboProperty(
  key: string,
  label: string,
  order: number,
  rawProp: Record<string, unknown>,
): WallpaperProperty | null {
  if (!Array.isArray(rawProp['options'])) {
    return null;
  }

  const options: WallpaperComboOption[] = [];
  for (const entry of rawProp['options']) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }

    const rawEntry = entry as Record<string, unknown>;
    const rawOptionValue = rawEntry['value'];
    if (
      typeof rawOptionValue !== 'string' &&
      typeof rawOptionValue !== 'number' &&
      typeof rawOptionValue !== 'boolean'
    ) {
      continue;
    }

    const value = String(rawOptionValue);
    const optionLabel = normalizePropertyLabel(rawEntry['label'], value);
    options.push({ label: optionLabel, value });
  }

  if (options.length === 0) {
    return null;
  }

  const rawDefault = rawProp['value'];
  const stringDefault =
    typeof rawDefault === 'string' ||
    typeof rawDefault === 'number' ||
    typeof rawDefault === 'boolean'
      ? String(rawDefault)
      : '';
  const hasMatchingOption = options.some((option) => option.value === stringDefault);

  return {
    key,
    label,
    order,
    type: 'combo',
    options,
    defaultValue: hasMatchingOption ? stringDefault : options[0]!.value,
  };
}

// Extracts supported input controls from project.json general.properties in display order.
export function parseProjectProperties(rawGeneral: unknown): WallpaperProperty[] {
  if (!rawGeneral || typeof rawGeneral !== 'object' || Array.isArray(rawGeneral)) {
    return [];
  }

  const rawProps = (rawGeneral as { properties?: unknown }).properties;
  if (!rawProps || typeof rawProps !== 'object' || Array.isArray(rawProps)) {
    return [];
  }

  const parsed: Array<{ readonly property: WallpaperProperty; readonly sourceIndex: number }> = [];
  let sourceIndex = 0;

  for (const [key, entry] of Object.entries(rawProps)) {
    const currentSourceIndex = sourceIndex++;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }

    const rawProp = entry as Record<string, unknown>;
    const rawType = typeof rawProp['type'] === 'string' ? rawProp['type'].trim().toLowerCase() : '';
    const rawText = typeof rawProp['text'] === 'string' ? rawProp['text'].trim() : '';

    // Skip Wallpaper Engine's automatic accent color field; it does not affect web/scene content directly.
    if (key.toLowerCase() === SCHEME_COLOR_KEY || rawText === SCHEME_COLOR_LABEL) {
      continue;
    }

    const label = normalizePropertyLabel(rawProp['text'], key);
    const order =
      readFiniteNumber(rawProp['order']) ??
      readFiniteNumber(rawProp['index']) ??
      Number.MAX_SAFE_INTEGER;

    let property: WallpaperProperty | null = null;
    if (rawType === 'slider') {
      property = parseSliderProperty(key, label, order, rawProp);
    } else if (rawType === 'bool') {
      property = {
        key,
        label,
        order,
        type: 'bool',
        defaultValue: rawProp['value'] === true,
      };
    } else if (rawType === 'combo') {
      property = parseComboProperty(key, label, order, rawProp);
    } else if (rawType === 'color') {
      property = {
        key,
        label,
        order,
        type: 'color',
        defaultValue: parseClampedRgbColor(rawProp['value']) ?? DEFAULT_RGB_COLOR,
      };
    } else if (rawType === 'textinput') {
      property = {
        key,
        label,
        order,
        type: 'textinput',
        defaultValue: typeof rawProp['value'] === 'string' ? rawProp['value'] : '',
      };
    }

    if (property) {
      parsed.push({ property, sourceIndex: currentSourceIndex });
    }
  }

  parsed.sort((left, right) => {
    if (left.property.order !== right.property.order) {
      return left.property.order - right.property.order;
    }
    return left.sourceIndex - right.sourceIndex;
  });

  return parsed.map((entry) => entry.property);
}
