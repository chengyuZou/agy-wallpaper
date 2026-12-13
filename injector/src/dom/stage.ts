import type { WallpaperItemSettings } from '../../../src/wallpapers/settings/types';
import overlayCss from '../styles/overlay.css';

const STYLE_ELEMENT_ID = 'agy-wallpaper-style';
const LAYER_ELEMENT_ID = 'agy-wallpaper-layer';
const ACTIVE_DATA_ATTR = 'agyWallpaperActive';

export interface WallpaperStage {
  readonly framesContainer: HTMLDivElement;
  mount(): void;
  applyVisualVars(
    panelOverlay: number,
    wallpaperSettings: Pick<WallpaperItemSettings, 'darkness' | 'blurPx'>,
  ): void;
  unmount(): void;
}

// Manages the injected <style> element, root #agy-wallpaper-layer container, and CSS variables.
export function createWallpaperStage(): WallpaperStage {
  let styleElement: HTMLStyleElement | null = null;
  let layerElement: HTMLDivElement | null = null;
  // Created inside ensureLayer() and cleared on unmount(); only valid while stage is mounted.
  let framesContainer: HTMLDivElement | null = null;

  function ensureStyle(): void {
    const existing = document.getElementById(STYLE_ELEMENT_ID);
    if (existing instanceof HTMLStyleElement) {
      styleElement = existing;
      if (styleElement.textContent !== overlayCss) {
        styleElement.textContent = overlayCss;
      }
      return;
    }

    styleElement = document.createElement('style');
    styleElement.id = STYLE_ELEMENT_ID;
    styleElement.textContent = overlayCss;
    (document.head ?? document.documentElement).appendChild(styleElement);
  }

  function ensureLayer(): void {
    if (layerElement && layerElement.isConnected && framesContainer) {
      return;
    }

    // Remove any stale layer left over from an earlier injection before creating a fresh one.
    document.getElementById(LAYER_ELEMENT_ID)?.remove();

    layerElement = document.createElement('div');
    layerElement.id = LAYER_ELEMENT_ID;
    layerElement.setAttribute('aria-hidden', 'true');

    framesContainer = document.createElement('div');
    framesContainer.className = 'agy-wallpaper-frames';

    const veil = document.createElement('div');
    veil.className = 'agy-wallpaper-veil';

    layerElement.appendChild(framesContainer);
    layerElement.appendChild(veil);

    const host = document.body ?? document.documentElement;
    host.prepend(layerElement);
  }

  function mount(): void {
    ensureStyle();
    ensureLayer();
    document.documentElement.dataset[ACTIVE_DATA_ATTR] = 'true';
  }

  function applyVisualVars(
    panelOverlay: number,
    wallpaperSettings: Pick<WallpaperItemSettings, 'darkness' | 'blurPx'>,
  ): void {
    const rootStyle = document.documentElement.style;
    const blurScale = 1 + wallpaperSettings.blurPx / 100;

    rootStyle.setProperty('--agy-darkness', String(wallpaperSettings.darkness));
    rootStyle.setProperty('--agy-panel-overlay', String(panelOverlay));
    rootStyle.setProperty('--agy-blur-px', `${wallpaperSettings.blurPx}px`);
    rootStyle.setProperty('--agy-blur-scale', String(blurScale));

    // Toggle off blur filter/transform and darkening veil when set to 0 so Chromium avoids idle compositor layers.
    if (layerElement) {
      layerElement.dataset.blur = wallpaperSettings.blurPx > 0 ? 'on' : 'off';
      layerElement.dataset.veil = wallpaperSettings.darkness > 0 ? 'on' : 'off';
    }
  }

  function unmount(): void {
    delete document.documentElement.dataset[ACTIVE_DATA_ATTR];

    const rootStyle = document.documentElement.style;
    rootStyle.removeProperty('--agy-darkness');
    rootStyle.removeProperty('--agy-panel-overlay');
    rootStyle.removeProperty('--agy-blur-px');
    rootStyle.removeProperty('--agy-blur-scale');

    layerElement?.remove();
    layerElement = null;
    framesContainer = null;
    document.getElementById(LAYER_ELEMENT_ID)?.remove();

    styleElement?.remove();
    styleElement = null;
    document.getElementById(STYLE_ELEMENT_ID)?.remove();
  }

  return {
    get framesContainer() {
      if (!framesContainer) {
        throw new Error('WallpaperStage.framesContainer accessed before mount().');
      }
      return framesContainer;
    },
    mount,
    applyVisualVars,
    unmount,
  };
}
