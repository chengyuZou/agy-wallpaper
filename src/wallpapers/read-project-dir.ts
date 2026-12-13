import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { getErrorCode, resolveSafeChildPath } from '../platform/fs-helpers.js';
import { parseClampedRgbColor } from './settings/sanitize.js';
import type {
  ScannedWallpaperItem,
  WallpaperComboOption,
  WallpaperMediaType,
  WallpaperProperty,
  WallpaperSource,
} from './types.js';

export const PROJECT_JSON_FILE_NAME = 'project.json';
const SCHEME_COLOR_KEY = 'schemecolor';
const SCHEME_COLOR_LABEL = 'ui_browse_properties_scheme_color';
const DEFAULT_RGB_COLOR = '1 1 1';

export interface ReadProjectDirOptions {
  readonly source: WallpaperSource;
  readonly itemId: string;
  readonly itemDir: string;
  readonly allowedTypes: ReadonlySet<WallpaperMediaType>;
}

interface RawProjectJson {
  readonly title?: unknown;
  readonly type?: unknown;
  readonly file?: unknown;
  readonly preview?: unknown;
  readonly general?: unknown;
}

interface ValidatedProjectDir {
  readonly mediaType: WallpaperMediaType;
  readonly title: string | null;
  readonly entryPath: string;
  readonly rawPreview: unknown;
  readonly rawGeneral: unknown;
}

// Reads and parses <itemDir>/project.json; returns null only when the file/dir does not exist,
// and throws if the file exists with malformed JSON or a non-object root.
export async function readRawProjectJson(
  itemDir: string,
): Promise<Record<string, unknown> | null> {
  const projectJsonPath = path.join(itemDir, PROJECT_JSON_FILE_NAME);

  let rawText: string;
  try {
    rawText = await readFile(projectJsonPath, 'utf8');
  } catch (error) {
    const code = getErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null;
    }
    throw error;
  }

  // Wallpaper Engine project.json files occasionally include a UTF-8 BOM.
  const parsed: unknown = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid JSON object in "${projectJsonPath}".`);
  }

  return parsed as Record<string, unknown>;
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch (error) {
    const code = getErrorCode(error);
    if (code && code !== 'ENOENT' && code !== 'ENOTDIR') {
      console.warn(`[agy-wallpaper] Failed to inspect wallpaper file "${filePath}":`, error);
    }

    return false;
  }
}

async function resolveOptionalPreviewPath(
  itemDir: string,
  rawPreview: unknown,
): Promise<string | null> {
  if (typeof rawPreview !== 'string' || rawPreview.trim().length === 0) {
    return null;
  }

  const previewPath = resolveSafeChildPath(itemDir, rawPreview);
  if (!previewPath) {
    console.warn(
      `[agy-wallpaper] Ignored unsafe preview path "${rawPreview}" in "${itemDir}".`,
    );
    return null;
  }

  if (!(await isExistingFile(previewPath))) {
    return null;
  }

  return previewPath;
}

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

  const parsed: Array<{ readonly property: WallpaperProperty; readonly sourceIndex: number }> =
    [];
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

async function parseAndValidateProjectDir(
  itemDir: string,
  allowedTypes: ReadonlySet<WallpaperMediaType>,
): Promise<ValidatedProjectDir | null> {
  const projectJsonPath = path.join(itemDir, PROJECT_JSON_FILE_NAME);

  let rawProject: RawProjectJson;
  try {
    const loaded = await readRawProjectJson(itemDir);
    if (!loaded) {
      return null;
    }
    rawProject = loaded as RawProjectJson;
  } catch (error) {
    console.warn(`[agy-wallpaper] Failed to parse "${projectJsonPath}":`, error);
    return null;
  }

  if (typeof rawProject.type !== 'string' || typeof rawProject.file !== 'string') {
    console.warn(
      `[agy-wallpaper] Missing required "type" or "file" field in "${projectJsonPath}".`,
    );
    return null;
  }

  const normalizedType = rawProject.type.trim().toLowerCase();
  if (
    normalizedType !== 'image' &&
    normalizedType !== 'video' &&
    normalizedType !== 'web'
  ) {
    // Unsupported wallpaper types (such as "scene" or "application" in Phase 1) are skipped quietly.
    return null;
  }

  if (!allowedTypes.has(normalizedType)) {
    return null;
  }

  const entryPath = resolveSafeChildPath(itemDir, rawProject.file);
  if (!entryPath) {
    console.warn(
      `[agy-wallpaper] Rejected unsafe entry path "${rawProject.file}" in "${projectJsonPath}".`,
    );
    return null;
  }

  if (!(await isExistingFile(entryPath))) {
    console.warn(
      `[agy-wallpaper] Entry file "${rawProject.file}" does not exist in "${itemDir}".`,
    );
    return null;
  }

  const title =
    typeof rawProject.title === 'string' && rawProject.title.trim().length > 0
      ? rawProject.title.trim()
      : null;

  return {
    mediaType: normalizedType,
    title,
    entryPath,
    rawPreview: rawProject.preview,
    rawGeneral: rawProject.general,
  };
}

// Validates that a folder contains a supported project.json and an existing entry file inside itemDir.
export async function validateProjectDir(
  itemDir: string,
  allowedTypes: ReadonlySet<WallpaperMediaType>,
): Promise<boolean> {
  return (await parseAndValidateProjectDir(itemDir, allowedTypes)) !== null;
}

// Reads a Wallpaper Engine style project.json folder shared by both Steam Workshop and local wallpapers.
export async function readProjectDir(
  options: ReadProjectDirOptions,
): Promise<ScannedWallpaperItem | null> {
  const { source, itemId, itemDir, allowedTypes } = options;
  const validated = await parseAndValidateProjectDir(itemDir, allowedTypes);
  if (!validated) {
    return null;
  }

  const title = validated.title ?? itemId;
  const id = `${source}:${itemId}`;
  const previewImagePath = await resolveOptionalPreviewPath(itemDir, validated.rawPreview);

  if (validated.mediaType === 'image') {
    return {
      id,
      source,
      mediaType: 'image',
      title,
      filePath: validated.entryPath,
      previewImagePath,
    };
  }

  if (validated.mediaType === 'video') {
    return {
      id,
      source,
      mediaType: 'video',
      title,
      filePath: validated.entryPath,
      previewImagePath,
    };
  }

  const entryHtmlFile = path.relative(itemDir, validated.entryPath).replace(/\\/g, '/');

  return {
    id,
    source,
    mediaType: 'web',
    title,
    rootDir: path.resolve(itemDir),
    entryHtmlFile,
    previewImagePath,
    customProperties: parseProjectProperties(validated.rawGeneral),
  };
}
