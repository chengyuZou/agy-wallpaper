import { waitForElementReady } from './types';
import type { WallpaperRenderer } from './types';

const WEB_READY_TIMEOUT_MS = 3000;

export function createWebRenderer(mediaUrl: string): WallpaperRenderer {
  const frame = document.createElement('iframe');
  frame.className = 'agy-wallpaper-media';
  frame.setAttribute('frameborder', '0');
  frame.setAttribute('allow', 'autoplay');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.tabIndex = -1;

  let destroyed = false;
  const readyHandle = waitForElementReady(frame, ['load'], WEB_READY_TIMEOUT_MS);

  frame.src = mediaUrl;

  return {
    element: frame,
    ready: readyHandle.promise,
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      readyHandle.cancel();
      frame.src = 'about:blank';
      frame.remove();
    },
  };
}
