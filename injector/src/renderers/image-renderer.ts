import { waitForElementReady } from './types';
import type { ElementReadyHandle, WallpaperRenderer } from './types';

const IMAGE_READY_TIMEOUT_MS = 5000;

export function createImageRenderer(entryUrl: string): WallpaperRenderer {
  const image = document.createElement('img');
  image.className = 'agy-wallpaper-media';
  image.alt = '';
  image.draggable = false;
  image.decoding = 'async';

  let destroyed = false;
  let fallbackWaiter: ElementReadyHandle | null = null;

  image.src = entryUrl;

  let ready: Promise<boolean>;
  if (typeof image.decode === 'function') {
    // Wait until the bitmap is fully decoded so the 320ms crossfade never stutters on 4K/8K images.
    ready = image.decode().then(
      () => !destroyed,
      () => false,
    );
  } else {
    fallbackWaiter = waitForElementReady(image, ['load'], IMAGE_READY_TIMEOUT_MS);
    ready = fallbackWaiter.promise;
  }

  return {
    element: image,
    ready,
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      fallbackWaiter?.cancel();
      image.src = '';
      image.remove();
    },
  };
}
