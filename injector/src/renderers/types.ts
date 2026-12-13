import type { WallpaperItemSettings } from '../../../src/wallpapers/settings/types';

export type WallpaperAudioState = Pick<WallpaperItemSettings, 'muted' | 'volume'>;

export interface WallpaperRenderer {
  readonly element: HTMLElement;
  // Resolves true when the first frame or document is ready, or false on load error / timeout.
  readonly ready: Promise<boolean>;
  // Optional: renderers with live mutable settings (video audio, web properties) apply updates without reloading.
  update?(state: WallpaperItemSettings): void;
  destroy(): void;
}

export interface ElementReadyHandle {
  readonly promise: Promise<boolean>;
  // Detaches listeners and cancels the timeout if the renderer is destroyed before settling.
  cancel(): void;
}

// Waits for one of successEvents on element; resolves false on "error", timeout, or cancel().
export function waitForElementReady(
  element: HTMLElement,
  successEvents: readonly string[],
  timeoutMs: number,
): ElementReadyHandle {
  let settled = false;
  let resolvePromise!: (ready: boolean) => void;

  const cleanup = () => {
    clearTimeout(timer);
    for (const eventName of successEvents) {
      element.removeEventListener(eventName, handleSuccess);
    }
    element.removeEventListener('error', handleError);
  };

  const finish = (ready: boolean) => {
    if (settled) {
      return;
    }
    settled = true;
    cleanup();
    resolvePromise(ready);
  };

  const handleSuccess = () => finish(true);
  const handleError = () => finish(false);

  const timer = setTimeout(() => finish(false), timeoutMs);

  const promise = new Promise<boolean>((resolve) => {
    resolvePromise = resolve;
    for (const eventName of successEvents) {
      element.addEventListener(eventName, handleSuccess, { once: true });
    }
    element.addEventListener('error', handleError, { once: true });
  });

  return {
    promise,
    cancel: () => finish(false),
  };
}
