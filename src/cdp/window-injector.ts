import { fetchCdpTargets, isAntigravityWindowTarget } from './discover-targets.js';
import type { CdpTarget } from './discover-targets.js';
import {
  DESTROY_WALLPAPER_EXPRESSION,
  DISABLED_WALLPAPER_STATE,
  buildBootstrapScript,
  buildUpdateWallpaperExpression,
} from './injection-scripts.js';
import { connectCdpSession, ensureLoopbackBypassProxy } from './session.js';
import type { CdpConnection } from './session.js';
import type {
  CdpConnectionState,
  CdpStatus,
  InjectedWallpaperState,
} from './types.js';

export interface CdpWindowInjectorOptions {
  readonly cdpPort: number;
  readonly injectorBundleCode: string;
  // Optional initial state; defaults to DISABLED_WALLPAPER_STATE until updateWallpaperOnWindows is called.
  readonly initialState?: InjectedWallpaperState;
  // Optional overrides for unit tests.
  readonly idleScanIntervalMs?: number;
  readonly connectedScanIntervalMs?: number;
  readonly fetchTargets?: (cdpPort: number) => Promise<CdpTarget[]>;
  readonly connectSession?: (webSocketUrl: string) => Promise<CdpConnection>;
}

export interface CdpWindowInjector {
  startWindowScanLoop(): void;
  discoverAndInjectWindows(): Promise<void>;
  updateWallpaperOnWindows(nextState: InjectedWallpaperState): Promise<void>;
  switchCdpPort(nextPort: number): Promise<void>;
  getCdpStatus(): CdpStatus;
  stopAndRemoveWallpapers(): Promise<void>;
}

type InjectorLifecycle = 'idle' | 'scanning' | 'stopped';

interface InjectedWindow {
  readonly cdpConnection: CdpConnection;
  // Returned by Page.addScriptToEvaluateOnNewDocument; removed on port switch or shutdown.
  readonly autoReinjectScriptId: string | null;
}

const DEFAULT_IDLE_SCAN_INTERVAL_MS = 2500;
const DEFAULT_CONNECTED_SCAN_INTERVAL_MS = 5000;

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return String(error);
}

export function createCdpWindowInjector(options: CdpWindowInjectorOptions): CdpWindowInjector {
  const idleScanIntervalMs = options.idleScanIntervalMs ?? DEFAULT_IDLE_SCAN_INTERVAL_MS;
  const connectedScanIntervalMs =
    options.connectedScanIntervalMs ?? DEFAULT_CONNECTED_SCAN_INTERVAL_MS;
  const fetchTargets = options.fetchTargets ?? ((port: number) => fetchCdpTargets(port));
  const connectSession = options.connectSession ?? ((url: string) => connectCdpSession(url));
  const bootstrapScript = buildBootstrapScript(options.injectorBundleCode);

  let cdpPort = options.cdpPort;
  let currentState: InjectedWallpaperState = options.initialState ?? DISABLED_WALLPAPER_STATE;
  // 'idle' before startWindowScanLoop(), 'scanning' while periodic scans are active, 'stopped' after shutdown.
  let lifecycle: InjectorLifecycle = 'idle';
  let proxyBypassConfigured = false;
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  // Prevents queuing overlapping periodic scans while one scan is already queued or running.
  let scanScheduledOrRunning = false;
  let lastError: string | null = null;

  // Serializes scans, injections, state updates, reload re-applies, port switches, and shutdown
  // so commands targeting injectedWindows never interleave or race with each other.
  let commandQueue: Promise<void> = Promise.resolve();
  // Active injected Antigravity main windows keyed by Chromium CDP target ID.
  const injectedWindows = new Map<string, InjectedWindow>();

  function enqueueCommand(operation: () => Promise<void>): Promise<void> {
    const task = commandQueue.then(operation);
    commandQueue = task.catch(() => undefined);
    return task;
  }

  function ensureProxyBypassOnce(): void {
    if (proxyBypassConfigured) {
      return;
    }

    proxyBypassConfigured = true;
    ensureLoopbackBypassProxy();
  }

  function isStopped(): boolean {
    return lifecycle === 'stopped';
  }

  function clearScanTimer(): void {
    if (scanTimer !== null) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
  }

  function scheduleNextScan(): void {
    if (lifecycle !== 'scanning') {
      return;
    }

    clearScanTimer();

    const delayMs = injectedWindows.size > 0 ? connectedScanIntervalMs : idleScanIntervalMs;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      void discoverAndInjectWindows();
    }, delayMs);
  }

  function getCdpStatus(): CdpStatus {
    const state: CdpConnectionState =
      lifecycle === 'stopped'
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

  async function evaluateWallpaperStateOnWindow(
    pageId: string,
    cdpConnection: CdpConnection,
    state: InjectedWallpaperState,
  ): Promise<void> {
    try {
      await cdpConnection.send('Runtime.evaluate', {
        expression: buildUpdateWallpaperExpression(state),
        awaitPromise: true,
      });
    } catch (error) {
      console.warn(
        `[agy-wallpaper] Failed to push wallpaper update to window "${pageId}":`,
        error,
      );
    }
  }

  async function injectIntoWindow(target: CdpTarget): Promise<void> {
    if (!target.webSocketDebuggerUrl || injectedWindows.has(target.id)) {
      return;
    }

    const cdpConnection = await connectSession(target.webSocketDebuggerUrl);
    if (isStopped()) {
      cdpConnection.close();
      return;
    }

    try {
      // Page.enable emits Page.domContentEventFired so reloads restore currentState without re-registering the bundle.
      await cdpConnection.send('Page.enable');
      // Allow Antigravity's HTTPS window to load local HTTP wallpaper media from the sidecar.
      await cdpConnection.send('Page.setBypassCSP', { enabled: true });

      const registered = await cdpConnection.send<{ readonly identifier?: string }>(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: bootstrapScript },
      );

      const evaluated = await cdpConnection.send<{
        readonly exceptionDetails?: {
          readonly text?: string;
          readonly exception?: { readonly description?: string };
        };
      }>('Runtime.evaluate', {
        expression: `${bootstrapScript}\n${buildUpdateWallpaperExpression(currentState)}`,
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
        cdpConnection,
        autoReinjectScriptId: registered.identifier ?? null,
      });

      cdpConnection.onEvent('Page.domContentEventFired', () => {
        void enqueueCommand(async () => {
          if (isStopped()) {
            return;
          }

          const currentEntry = injectedWindows.get(target.id);
          if (!currentEntry || currentEntry.cdpConnection !== cdpConnection) {
            return;
          }

          await evaluateWallpaperStateOnWindow(target.id, cdpConnection, currentState);
        });
      });

      cdpConnection.onDisconnect(() => {
        const currentEntry = injectedWindows.get(target.id);
        if (currentEntry && currentEntry.cdpConnection === cdpConnection) {
          injectedWindows.delete(target.id);
        }
      });
    } catch (error) {
      cdpConnection.close();
      throw error;
    }
  }

  async function cleanupAllWindows(): Promise<void> {
    const entries = [...injectedWindows.entries()];
    injectedWindows.clear();

    await Promise.allSettled(
      entries.map(async ([pageId, injectedWindow]) => {
        try {
          if (injectedWindow.autoReinjectScriptId) {
            await injectedWindow.cdpConnection.send('Page.removeScriptToEvaluateOnNewDocument', {
              identifier: injectedWindow.autoReinjectScriptId,
            });
          }

          await injectedWindow.cdpConnection.send('Runtime.evaluate', {
            expression: DESTROY_WALLPAPER_EXPRESSION,
          });

          await injectedWindow.cdpConnection.send('Page.setBypassCSP', { enabled: false });
        } catch (error) {
          console.warn(
            `[agy-wallpaper] Failed to clean up injected window "${pageId}":`,
            error,
          );
        } finally {
          injectedWindow.cdpConnection.close();
        }
      }),
    );
  }

  async function runWindowScan(): Promise<void> {
    if (isStopped()) {
      return;
    }

    ensureProxyBypassOnce();

    try {
      const targets = await fetchTargets(cdpPort);
      lastError = null;

      if (isStopped()) {
        return;
      }

      // Exclude our own sidecar control panel origin in case it is ever opened as a top-level page.
      let panelOrigin: string | undefined;
      if (currentState.panelUrl) {
        try {
          panelOrigin = new URL(currentState.panelUrl).origin;
        } catch {
          panelOrigin = undefined;
        }
      }

      // Filter to uninjected windows and deduplicate by target ID before connecting concurrently.
      const pendingTargets: CdpTarget[] = [];
      const seenTargetIds = new Set<string>();
      for (const target of targets) {
        if (
          !isAntigravityWindowTarget(target, panelOrigin) ||
          injectedWindows.has(target.id) ||
          seenTargetIds.has(target.id)
        ) {
          continue;
        }
        seenTargetIds.add(target.id);
        pendingTargets.push(target);
      }

      await Promise.allSettled(
        pendingTargets.map(async (target) => {
          try {
            await injectIntoWindow(target);
          } catch (error) {
            lastError = getErrorMessage(error);
            console.warn(`[agy-wallpaper] Failed to inject into window "${target.id}":`, error);
          }
        }),
      );
    } catch (error) {
      lastError = getErrorMessage(error);
    } finally {
      scheduleNextScan();
    }
  }

  function discoverAndInjectWindows(): Promise<void> {
    if (lifecycle === 'stopped' || scanScheduledOrRunning) {
      return Promise.resolve();
    }

    scanScheduledOrRunning = true;
    return enqueueCommand(async () => {
      try {
        await runWindowScan();
      } finally {
        scanScheduledOrRunning = false;
      }
    });
  }

  function updateWallpaperOnWindows(nextState: InjectedWallpaperState): Promise<void> {
    return enqueueCommand(async () => {
      currentState = nextState;

      if (lifecycle === 'stopped') {
        return;
      }

      const entries = [...injectedWindows.entries()];
      await Promise.allSettled(
        entries.map(([pageId, injectedWindow]) =>
          evaluateWallpaperStateOnWindow(pageId, injectedWindow.cdpConnection, nextState),
        ),
      );
    });
  }

  function switchCdpPort(nextPort: number): Promise<void> {
    return enqueueCommand(async () => {
      if (lifecycle === 'stopped' || nextPort === cdpPort) {
        return;
      }

      clearScanTimer();
      cdpPort = nextPort;
      lastError = null;
      await cleanupAllWindows();

      if (lifecycle === 'scanning') {
        await runWindowScan();
      }
    });
  }

  function startWindowScanLoop(): void {
    if (lifecycle !== 'idle') {
      return;
    }

    lifecycle = 'scanning';
    ensureProxyBypassOnce();
    void discoverAndInjectWindows();
  }

  function stopAndRemoveWallpapers(): Promise<void> {
    if (lifecycle === 'stopped') {
      return Promise.resolve();
    }

    lifecycle = 'stopped';
    clearScanTimer();

    return enqueueCommand(() => cleanupAllWindows());
  }

  return {
    startWindowScanLoop,
    discoverAndInjectWindows,
    updateWallpaperOnWindows,
    switchCdpPort,
    getCdpStatus,
    stopAndRemoveWallpapers,
  };
}
