import { waitForElementReady } from './types';
import type { WallpaperAudioState, WallpaperRenderer } from './types';

const VIDEO_READY_TIMEOUT_MS = 5000;

export function createVideoRenderer(
  mediaUrl: string,
  initialState: WallpaperAudioState,
): WallpaperRenderer {
  const video = document.createElement('video');
  video.className = 'agy-wallpaper-media';
  video.autoplay = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.muted = initialState.muted;
  video.volume = initialState.volume;

  let destroyed = false;

  function tryPlay(): void {
    if (destroyed || document.hidden) {
      return;
    }

    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      void playPromise.catch(() => {
        // Fallback to muted playback if Chromium blocks unmuted autoplay before user interaction.
        if (!destroyed && !video.muted) {
          video.muted = true;
          void video.play().catch(() => {});
        }
      });
    }
  }

  const handleVisibilityChange = () => {
    if (destroyed) {
      return;
    }

    if (document.hidden) {
      video.pause();
    } else {
      tryPlay();
    }
  };

  const handleReadyToPlay = () => {
    if (!destroyed && !document.hidden && video.paused) {
      tryPlay();
    }
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  // Retry play once media data is buffered in the mounted DOM so 4K videos never stall on frame 0.
  video.addEventListener('loadeddata', handleReadyToPlay);
  video.addEventListener('canplay', handleReadyToPlay);

  const readyHandle = waitForElementReady(video, ['loadeddata', 'canplay'], VIDEO_READY_TIMEOUT_MS);

  video.src = mediaUrl;
  tryPlay();

  return {
    element: video,
    ready: readyHandle.promise,
    update(nextState: WallpaperAudioState) {
      if (destroyed) {
        return;
      }

      video.muted = nextState.muted;
      video.volume = nextState.volume;
      if (!document.hidden && video.paused) {
        tryPlay();
      }
    },
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      readyHandle.cancel();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      video.removeEventListener('loadeddata', handleReadyToPlay);
      video.removeEventListener('canplay', handleReadyToPlay);
      video.pause();
      video.removeAttribute('src');
      // Calling load() after clearing src immediately aborts in-flight HTTP Range streams.
      video.load();
      video.remove();
    },
  };
}
