import type { WallpaperItemSettings } from '../../../src/wallpapers/settings/types';
import type { WallpaperPropertyValue } from '../../../src/wallpapers/types';
import { waitForElementReady } from './types';
import type { WallpaperRenderer } from './types';

const WEB_READY_TIMEOUT_MS = 3000;
// Must match MESSAGE_TYPE inside WEB_PROPERTY_BRIDGE_SCRIPT (src/server/routes/media.ts).
const WEB_PROPERTIES_MESSAGE_TYPE = 'agy-wallpaper-properties';

function toWallpaperEngineProperties(
  properties: Readonly<Record<string, WallpaperPropertyValue>>,
): Record<string, { readonly value: WallpaperPropertyValue }> {
  const wrapped: Record<string, { readonly value: WallpaperPropertyValue }> = {};
  for (const [key, value] of Object.entries(properties)) {
    wrapped[key] = { value };
  }
  return wrapped;
}

export function createWebRenderer(
  mediaUrl: string,
  initialSettings: WallpaperItemSettings,
): WallpaperRenderer {
  const frame = document.createElement('iframe');
  frame.className = 'agy-wallpaper-media';
  frame.setAttribute('frameborder', '0');
  frame.setAttribute('allow', 'autoplay');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.tabIndex = -1;

  let destroyed = false;
  let frameLoaded = false;
  let latestProperties: Readonly<Record<string, WallpaperPropertyValue>> = {
    ...initialSettings.properties,
  };

  function postProperties(properties: Readonly<Record<string, WallpaperPropertyValue>>): void {
    if (destroyed || !frame.contentWindow || Object.keys(properties).length === 0) {
      return;
    }

    // Target origin must be '*' because sandbox="allow-scripts" (without allow-same-origin)
    // assigns the iframe an opaque "null" origin; the bridge script validates event.source === window.parent.
    frame.contentWindow.postMessage(
      {
        type: WEB_PROPERTIES_MESSAGE_TYPE,
        properties: toWallpaperEngineProperties(properties),
      },
      '*',
    );
  }

  const handleLoad = () => {
    frameLoaded = true;
    postProperties(latestProperties);
  };
  frame.addEventListener('load', handleLoad);

  const readyHandle = waitForElementReady(frame, ['load'], WEB_READY_TIMEOUT_MS);
  frame.src = mediaUrl;

  return {
    element: frame,
    ready: readyHandle.promise,
    update(nextState: WallpaperItemSettings) {
      if (destroyed) {
        return;
      }

      const nextProperties = nextState.properties;
      if (!frameLoaded) {
        latestProperties = { ...nextProperties };
        return;
      }

      const changed: Record<string, WallpaperPropertyValue> = {};
      let hasChange = false;
      for (const [key, value] of Object.entries(nextProperties)) {
        if (latestProperties[key] !== value) {
          changed[key] = value;
          hasChange = true;
        }
      }

      latestProperties = { ...nextProperties };
      if (hasChange) {
        postProperties(changed);
      }
    },
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      frame.removeEventListener('load', handleLoad);
      readyHandle.cancel();
      frame.src = 'about:blank';
      frame.remove();
    },
  };
}
