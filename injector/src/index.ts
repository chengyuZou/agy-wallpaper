import type { InjectedWallpaperState } from '../../src/cdp/types';
import { createWallpaperPanelLauncher } from './dom/panel-launcher';
import { createWallpaperStage } from './dom/stage';
import { createImageRenderer } from './renderers/image-renderer';
import { createSceneRenderer } from './renderers/scene';
import type { WallpaperRenderer } from './renderers/types';
import { createVideoRenderer } from './renderers/video-renderer';
import { createWebRenderer } from './renderers/web-renderer';

const CROSSFADE_DURATION_MS = 320;
// Grace period before auto-removing the injected wallpaper after the sidecar heartbeat drops.
const HEARTBEAT_DISCONNECT_GRACE_MS = 1500;

interface MountedFrame {
  // Composite identity ("id|mediaType|mediaUrl") so in-place audio/CSS updates do not reload the same wallpaper.
  readonly key: string;
  readonly wrapper: HTMLDivElement;
  readonly renderer: WallpaperRenderer;
  retireTimer: ReturnType<typeof setTimeout> | null;
}

export interface AgyWallpaperController {
  apply(state: InjectedWallpaperState): void;
  destroy(): void;
}

declare global {
  interface Window {
    __agyWallpaper?: AgyWallpaperController;
  }
}

function createRendererForState(state: InjectedWallpaperState): WallpaperRenderer | null {
  const wallpaper = state.wallpaper;
  if (!wallpaper) {
    return null;
  }

  switch (wallpaper.mediaType) {
    case 'image':
      return createImageRenderer(wallpaper.mediaUrl);
    case 'video':
      return createVideoRenderer(wallpaper.mediaUrl, wallpaper.settings);
    case 'web':
      return createWebRenderer(wallpaper.mediaUrl, wallpaper.settings);
    case 'scene':
      return createSceneRenderer(wallpaper.mediaUrl, wallpaper.settings);
  }
}

export function createWallpaperController(): AgyWallpaperController {
  const stage = createWallpaperStage();
  const panelLauncher = createWallpaperPanelLauncher();
  // Currently visible frame on screen.
  let displayedFrame: MountedFrame | null = null;
  // Next frame still loading before cross-fading in; aborted immediately if superseded.
  let pendingFrame: MountedFrame | null = null;
  // Frames already fading out; kept here so destroy() or a disable toggle can cancel their timers and remove them immediately.
  const retiringFrames = new Set<MountedFrame>();
  let transitionSequence = 0;
  // SSE connection to the sidecar's /heartbeat endpoint so hard-killing the plugin on Windows still cleans up DOM.
  let heartbeatSource: EventSource | null = null;
  let heartbeatUrl: string | null = null;
  let disconnectCleanupTimer: ReturnType<typeof setTimeout> | null = null;

  function stopHeartbeat(): void {
    if (disconnectCleanupTimer !== null) {
      clearTimeout(disconnectCleanupTimer);
      disconnectCleanupTimer = null;
    }
    if (heartbeatSource) {
      heartbeatSource.close();
      heartbeatSource = null;
    }
    heartbeatUrl = null;
  }

  function syncHeartbeat(panelUrl: string): void {
    if (typeof EventSource === 'undefined') {
      return;
    }

    let nextUrl: string;
    try {
      nextUrl = new URL('/heartbeat', panelUrl).toString();
    } catch {
      return;
    }

    if (heartbeatSource && heartbeatUrl === nextUrl) {
      return;
    }

    stopHeartbeat();
    heartbeatUrl = nextUrl;

    const source = new EventSource(nextUrl);
    heartbeatSource = source;

    source.onopen = () => {
      if (heartbeatSource !== source) {
        return;
      }
      if (disconnectCleanupTimer !== null) {
        clearTimeout(disconnectCleanupTimer);
        disconnectCleanupTimer = null;
      }
    };

    source.onerror = () => {
      if (heartbeatSource !== source || disconnectCleanupTimer !== null) {
        return;
      }
      disconnectCleanupTimer = setTimeout(() => {
        disconnectCleanupTimer = null;
        if (heartbeatSource === source && source.readyState !== EventSource.OPEN) {
          destroy();
        }
      }, HEARTBEAT_DISCONNECT_GRACE_MS);
    };
  }

  function disposeFrame(frame: MountedFrame): void {
    if (frame.retireTimer !== null) {
      clearTimeout(frame.retireTimer);
      frame.retireTimer = null;
    }

    retiringFrames.delete(frame);
    frame.renderer.destroy();
    frame.wrapper.remove();
  }

  function disposeAllFrames(): void {
    if (pendingFrame) {
      disposeFrame(pendingFrame);
      pendingFrame = null;
    }

    if (displayedFrame) {
      disposeFrame(displayedFrame);
      displayedFrame = null;
    }

    for (const frame of [...retiringFrames]) {
      disposeFrame(frame);
    }
  }

  function retireFrame(frame: MountedFrame): void {
    frame.wrapper.dataset.state = 'outgoing';
    retiringFrames.add(frame);

    frame.retireTimer = setTimeout(() => {
      disposeFrame(frame);
    }, CROSSFADE_DURATION_MS);
  }

  function apply(state: InjectedWallpaperState): void {
    syncHeartbeat(state.panelUrl);
    // Keep the sidebar Wallpapers button available even when wallpaper rendering is disabled.
    panelLauncher.syncPanelUrl(state.panelUrl);

    if (!state.enabled || !state.wallpaper) {
      transitionSequence += 1;
      disposeAllFrames();
      stage.unmount();
      return;
    }

    stage.mount();
    stage.applyVisualVars(state.panelOverlay, state.wallpaper.settings);

    const nextKey = `${state.wallpaper.id}|${state.wallpaper.mediaType}|${state.wallpaper.mediaUrl}`;

    // Already loading this exact wallpaper: update audio/params in place.
    if (pendingFrame && pendingFrame.key === nextKey) {
      pendingFrame.renderer.update?.(state.wallpaper.settings);
      return;
    }

    // Already displaying this exact wallpaper and nothing else is pending: update in place.
    if (!pendingFrame && displayedFrame && displayedFrame.key === nextKey) {
      displayedFrame.renderer.update?.(state.wallpaper.settings);
      return;
    }

    // Switching back to the currently displayed wallpaper cancels any superseded pending load.
    if (pendingFrame && displayedFrame && displayedFrame.key === nextKey) {
      transitionSequence += 1;
      disposeFrame(pendingFrame);
      pendingFrame = null;
      displayedFrame.renderer.update?.(state.wallpaper.settings);
      return;
    }

    // Abort any older pending wallpaper before starting the new load.
    if (pendingFrame) {
      disposeFrame(pendingFrame);
      pendingFrame = null;
    }

    const renderer = createRendererForState(state);
    if (!renderer) {
      return;
    }

    const currentSequence = ++transitionSequence;
    const wrapper = document.createElement('div');
    wrapper.className = 'agy-wallpaper-frame';
    wrapper.dataset.state = 'entering';
    wrapper.appendChild(renderer.element);

    stage.framesContainer.appendChild(wrapper);

    const nextFrame: MountedFrame = {
      key: nextKey,
      wrapper,
      renderer,
      retireTimer: null,
    };
    pendingFrame = nextFrame;
    const requestedWallpaperId = state.wallpaper.id;
    const requestedMediaUrl = state.wallpaper.mediaUrl;

    void renderer.ready.then((loaded) => {
      if (transitionSequence !== currentSequence || pendingFrame !== nextFrame) {
        return;
      }

      if (!loaded) {
        console.warn(
          `[agy-wallpaper] Failed to load wallpaper "${requestedWallpaperId}" (${requestedMediaUrl}); keeping previous display.`,
        );
        disposeFrame(nextFrame);
        pendingFrame = null;
        if (!displayedFrame) {
          stage.unmount();
        }
        return;
      }

      // Force style computation of opacity: 0 ("entering") before switching to "active" so cached images still crossfade.
      void nextFrame.wrapper.offsetWidth;

      requestAnimationFrame(() => {
        if (transitionSequence !== currentSequence || pendingFrame !== nextFrame) {
          return;
        }

        const previousDisplayed = displayedFrame;
        pendingFrame = null;
        displayedFrame = nextFrame;
        nextFrame.wrapper.dataset.state = 'active';

        if (previousDisplayed && previousDisplayed !== nextFrame) {
          retireFrame(previousDisplayed);
        }
      });
    });
  }

  function destroy(): void {
    stopHeartbeat();
    transitionSequence += 1;
    disposeAllFrames();
    stage.unmount();
    panelLauncher.destroy();
  }

  return {
    apply,
    destroy,
  };
}

// Clean up any previous controller instance before registering on window so re-injection never leaks listeners.
window.__agyWallpaper?.destroy();
window.__agyWallpaper = createWallpaperController();
