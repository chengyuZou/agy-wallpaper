import type { WallpaperSettings } from '../settings/index.js';
import type { WallpaperItem } from '../wallpapers/index.js';
import { fetchCdpTargets, isAntigravityWindowTarget } from './discover-targets.js';
import type { CdpTarget } from './discover-targets.js';
import { connectCdpSession } from './session.js';
import type { CdpConnection } from './session.js';

export type CdpConnectionState = 'waiting' | 'connected' | 'stopped';

// Payload pushed over CDP into window.__agyWallpaper.apply(...).
export type InjectedWallpaperState = Omit<
  WallpaperSettings,
  'activeWallpaperId' | 'cdpPort'
> & {
  readonly wallpaper:
    | (Pick<WallpaperItem, 'id' | 'mediaType'> & { readonly entryUrl: string })
    | null;
};

export interface CdpWatcherStatus {
  readonly state: CdpConnectionState;
  readonly cdpPort: number;
  readonly connectedWindowCount: number;
  readonly lastError: string | null;
}

export interface CdpWatcherOptions {
  readonly cdpPort: number;
  readonly injectorBundleCode: string;
  readonly initialState: InjectedWallpaperState;
  readonly customTargetMatch?: string;
  readonly idlePollIntervalMs?: number;
  readonly connectedPollIntervalMs?: number;
  readonly fetchTargets?: (cdpPort: number) => Promise<CdpTarget[]>;
  readonly connectSession?: (webSocketUrl: string) => Promise<CdpConnection>;
  readonly onStatusChange?: (status: CdpWatcherStatus) => void;
}

export interface CdpWatcher {
  start(): void;
  pollOnce(): Promise<void>;
  pushState(nextState: InjectedWallpaperState): Promise<void>;
  updatePort(nextPort: number): Promise<void>;
  getStatus(): CdpWatcherStatus;
  stop(): Promise<void>;
}

interface InjectedWindow {
  readonly pageId: string;
  readonly cdpConnection: CdpConnection;
  // Returned by Page.addScriptToEvaluateOnNewDocument; used later to replace or remove the script.
  readonly autoReinjectScriptId: string | null;
}

const DEFAULT_IDLE_POLL_INTERVAL_MS = 2500;
const DEFAULT_CONNECTED_POLL_INTERVAL_MS = 5000;

// Wraps the compiled injector bundle so it runs only in the top-level window
// and applies the latest state immediately once the DOM is ready.
export function buildInjectionScript(
  injectorBundleCode: string,
  state: InjectedWallpaperState,
): string {
  const serializedState = JSON.stringify(state);

  // Wrap in an IIFE so helper variables never leak onto Antigravity's global window object.
  return `(() => {
  // Page.addScriptToEvaluateOnNewDocument also runs inside nested iframes; only inject into the top-level window.
  if (window.top !== window) return;

  const applyInitial = () => {
    // Load the compiled injector bundle (registers window.__agyWallpaper), then apply the current settings.
    ${injectorBundleCode}
    window.__agyWallpaper?.apply(${serializedState});
  };

  // On page reload the script runs before document.body exists, so wait for DOMContentLoaded;
  // when injecting into an already-open window, apply immediately.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyInitial, { once: true });
    return;
  }

  applyInitial();
})();`;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return String(error);
}

export function createCdpWatcher(options: CdpWatcherOptions): CdpWatcher {
  const idlePollIntervalMs = options.idlePollIntervalMs ?? DEFAULT_IDLE_POLL_INTERVAL_MS;
  const connectedPollIntervalMs =
    options.connectedPollIntervalMs ?? DEFAULT_CONNECTED_POLL_INTERVAL_MS;
  const fetchTargets = options.fetchTargets ?? ((port: number) => fetchCdpTargets(port));
  const connectSession = options.connectSession ?? ((url: string) => connectCdpSession(url));

  let cdpPort = options.cdpPort;
  let currentState = options.initialState;
  let started = false;
  let stopped = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollInFlight = false;
  let lastError: string | null = null;

  const injectedWindows = new Map<string, InjectedWindow>();

  function getStatus(): CdpWatcherStatus {
    const state: CdpConnectionState = stopped
      ? 'stopped'
      : injectedWindows.size > 0
        ? 'connected'
        : 'waiting';

    return {
      state,
      cdpPort,
      connectedWindowCount: injectedWindows.size,
      lastError,
    };
  }

  function notifyStatus(): void {
    options.onStatusChange?.(getStatus());
  }

  function scheduleNextPoll(): void {
    if (!started || stopped) {
      return;
    }

    if (pollTimer) {
      clearTimeout(pollTimer);
    }

    const delayMs = injectedWindows.size > 0 ? connectedPollIntervalMs : idlePollIntervalMs;
    pollTimer = setTimeout(() => {
      void pollOnce();
    }, delayMs);
  }

  async function injectIntoWindow(target: CdpTarget): Promise<void> {
    if (!target.webSocketDebuggerUrl || injectedWindows.has(target.id)) {
      return;
    }

    const cdpConnection = await connectSession(target.webSocketDebuggerUrl);
    if (stopped) {
      cdpConnection.close();
      return;
    }

    const injectionSource = buildInjectionScript(options.injectorBundleCode, currentState);

    try {
      await cdpConnection.send('Page.enable');
      await cdpConnection.send('Page.setBypassCSP', { enabled: true });

      const registered = await cdpConnection.send<{ readonly identifier?: string }>(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: injectionSource },
      );

      const evaluated = await cdpConnection.send<{
        readonly exceptionDetails?: {
          readonly text?: string;
          readonly exception?: { readonly description?: string };
        };
      }>('Runtime.evaluate', {
        expression: injectionSource,
        awaitPromise: true,
        returnByValue: true,
      });

      if (evaluated.exceptionDetails) {
        const message =
          evaluated.exceptionDetails.exception?.description ??
          evaluated.exceptionDetails.text ??
          'Injector evaluation threw an exception.';
        throw new Error(message);
      }

      injectedWindows.set(target.id, {
        pageId: target.id,
        cdpConnection,
        autoReinjectScriptId: registered.identifier ?? null,
      });

      cdpConnection.onDisconnect(() => {
        if (injectedWindows.delete(target.id)) {
          notifyStatus();
        }
      });
    } catch (error) {
      cdpConnection.close();
      throw error;
    }
  }

  async function cleanupAllWindows(): Promise<void> {
    const entries = [...injectedWindows.values()];
    injectedWindows.clear();

    await Promise.allSettled(
      entries.map(async (injectedWindow) => {
        try {
          if (injectedWindow.autoReinjectScriptId) {
            await injectedWindow.cdpConnection.send('Page.removeScriptToEvaluateOnNewDocument', {
              identifier: injectedWindow.autoReinjectScriptId,
            });
          }

          await injectedWindow.cdpConnection.send('Runtime.evaluate', {
            expression:
              'window.__agyWallpaper?.destroy(); delete window.__agyWallpaper;',
          });

          await injectedWindow.cdpConnection.send('Page.setBypassCSP', { enabled: false });
        } catch (error) {
          console.warn(
            `[agy-wallpaper] Failed to clean up injected window "${injectedWindow.pageId}":`,
            error,
          );
        } finally {
          injectedWindow.cdpConnection.close();
        }
      }),
    );
  }

  async function pollOnce(): Promise<void> {
    if (stopped || pollInFlight) {
      return;
    }

    pollInFlight = true;

    try {
      const targets = await fetchTargets(cdpPort);
      lastError = null;

      const antigravityWindows = targets.filter((target) =>
        isAntigravityWindowTarget(target, options.customTargetMatch),
      );

      for (const target of antigravityWindows) {
        if (stopped || injectedWindows.has(target.id)) {
          continue;
        }

        try {
          await injectIntoWindow(target);
        } catch (error) {
          lastError = getErrorMessage(error);
          console.warn(`[agy-wallpaper] Failed to inject into window "${target.id}":`, error);
        }
      }

      notifyStatus();
    } catch (error) {
      lastError = getErrorMessage(error);
      notifyStatus();
    } finally {
      pollInFlight = false;
      scheduleNextPoll();
    }
  }

  async function pushState(nextState: InjectedWallpaperState): Promise<void> {
    currentState = nextState;

    const serialized = JSON.stringify(nextState);
    const expression = `window.__agyWallpaper?.apply(${serialized});`;

    // Also refresh the new-document script so reloading a window restores the latest state.
    const nextInjectionSource = buildInjectionScript(options.injectorBundleCode, nextState);

    const entries = [...injectedWindows.entries()];
    await Promise.allSettled(
      entries.map(async ([pageId, injectedWindow]) => {
        try {
          if (injectedWindow.autoReinjectScriptId) {
            await injectedWindow.cdpConnection.send('Page.removeScriptToEvaluateOnNewDocument', {
              identifier: injectedWindow.autoReinjectScriptId,
            });
          }

          const registered = await injectedWindow.cdpConnection.send<{
            readonly identifier?: string;
          }>('Page.addScriptToEvaluateOnNewDocument', { source: nextInjectionSource });

          injectedWindows.set(pageId, {
            ...injectedWindow,
            autoReinjectScriptId: registered.identifier ?? null,
          });

          await injectedWindow.cdpConnection.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
          });
        } catch (error) {
          console.warn(
            `[agy-wallpaper] Failed to push wallpaper update to window "${pageId}":`,
            error,
          );
        }
      }),
    );
  }

  async function updatePort(nextPort: number): Promise<void> {
    if (nextPort === cdpPort) {
      return;
    }

    cdpPort = nextPort;
    lastError = null;
    await cleanupAllWindows();
    notifyStatus();

    if (started && !stopped) {
      await pollOnce();
    }
  }

  function start(): void {
    if (started || stopped) {
      return;
    }

    started = true;
    void pollOnce();
  }

  async function stop(): Promise<void> {
    if (stopped) {
      return;
    }

    stopped = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }

    await cleanupAllWindows();
    notifyStatus();
  }

  return {
    start,
    pollOnce,
    pushState,
    updatePort,
    getStatus,
    stop,
  };
}
