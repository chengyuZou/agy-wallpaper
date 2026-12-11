import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCdpWatcher } from './cdp/index.js';
import type { CdpWatcher, CdpWatcherStatus, InjectedWallpaperState } from './cdp/index.js';
import {
  resolveDataDir,
  resolveLocalWallpapersDir,
  resolveSettingsFilePath,
} from './platform/resolve-data-dir.js';
import { startWallpaperServer } from './server/index.js';
import type { WallpaperServer } from './server/index.js';
import { createSettingsStore } from './settings/index.js';
import type { WallpaperSettings } from './settings/index.js';
import { createWallpaperCollection } from './wallpapers/index.js';

const DEFAULT_SIDECAR_PORT = 32190;

export interface StartSidecarOptions {
  readonly port?: number;
  readonly dataDir?: string;
  readonly distDir?: string;
  readonly injectorBundleCode?: string;
}

export interface SidecarRuntime {
  readonly server: WallpaperServer;
  readonly cdpWatcher: CdpWatcher;
  stop(): Promise<void>;
}

function parsePortValue(rawValue: string | undefined): number | null {
  if (!rawValue) {
    return null;
  }

  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return null;
  }

  return parsed;
}

function resolveSidecarPort(env: NodeJS.ProcessEnv = process.env): number {
  return (
    parsePortValue(env.ANTIGRAVITY_SIDECAR_WEB_PORT) ??
    parsePortValue(env.ANTIGRAVITY_SIDECAR_PORT) ??
    parsePortValue(env.PORT) ??
    DEFAULT_SIDECAR_PORT
  );
}

async function resolveExistingDir(dirPath: string): Promise<string | null> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory() ? dirPath : null;
  } catch {
    return null;
  }
}

async function loadInjectorBundle(injectorScriptPath: string): Promise<string> {
  try {
    return await readFile(injectorScriptPath, 'utf8');
  } catch (error) {
    throw new Error(
      `Failed to read injector bundle at "${injectorScriptPath}". Run "pnpm build" first.`,
      { cause: error },
    );
  }
}

export async function startSidecar(options: StartSidecarOptions = {}): Promise<SidecarRuntime> {
  const port = options.port ?? resolveSidecarPort();
  const dataDir = options.dataDir ?? resolveDataDir();
  const localWallpapersDir = resolveLocalWallpapersDir(dataDir);
  const settingsFilePath = resolveSettingsFilePath(dataDir);

  const currentModuleDir = path.dirname(fileURLToPath(import.meta.url));
  const distDir = options.distDir ?? currentModuleDir;
  const injectorScriptPath = path.join(distDir, 'injector.js');

  const wallpapers = createWallpaperCollection({ localWallpapersDir });
  const settingsStore = createSettingsStore(settingsFilePath);

  const [initialSettings, injectorBundleCode, uiDistDir] = await Promise.all([
    settingsStore.load(),
    options.injectorBundleCode !== undefined
      ? Promise.resolve(options.injectorBundleCode)
      : loadInjectorBundle(injectorScriptPath),
    resolveExistingDir(path.join(distDir, 'ui')),
  ]);

  let cdpWatcher: CdpWatcher | null = null;
  let serverBaseUrl = '';

  async function buildInjectedState(settings: WallpaperSettings): Promise<InjectedWallpaperState> {
    let activeWallpaper: InjectedWallpaperState['wallpaper'] = null;

    if (settings.enabled && settings.activeWallpaperId) {
      const found = await wallpapers.findWallpaperById(settings.activeWallpaperId);
      if (found) {
        activeWallpaper = {
          id: found.id,
          mediaType: found.mediaType,
          entryUrl: `${serverBaseUrl}/media/${encodeURIComponent(found.id)}/entry`,
        };
      }
    }

    return {
      enabled: settings.enabled,
      darkness: settings.darkness,
      panelOverlay: settings.panelOverlay,
      blurPx: settings.blurPx,
      muted: settings.muted,
      volume: settings.volume,
      wallpaper: activeWallpaper,
    };
  }

  function getCdpStatus(): CdpWatcherStatus {
    if (!cdpWatcher) {
      return {
        state: 'waiting',
        cdpPort: initialSettings.cdpPort,
        connectedWindowCount: 0,
        lastError: null,
      };
    }

    return cdpWatcher.getStatus();
  }

  // Start HTTP before CDP so injected windows can immediately fetch media from serverBaseUrl.
  const server = await startWallpaperServer({
    port,
    wallpapers,
    settingsStore,
    getCdpStatus,
    syncToWindows: async (settings) => {
      if (!cdpWatcher) {
        return;
      }

      const nextState = await buildInjectedState(settings);
      await cdpWatcher.pushState(nextState);
    },
    updateCdpPort: async (nextPort) => {
      if (!cdpWatcher) {
        return;
      }

      await cdpWatcher.updatePort(nextPort);
    },
    uiDistDir,
  });

  serverBaseUrl = server.baseUrl;

  const initialState = await buildInjectedState(initialSettings);
  cdpWatcher = createCdpWatcher({
    cdpPort: initialSettings.cdpPort,
    injectorBundleCode,
    initialState,
  });
  cdpWatcher.start();

  let stopPromise: Promise<void> | null = null;

  function stop(): Promise<void> {
    if (!stopPromise) {
      stopPromise = (async () => {
        if (cdpWatcher) {
          await cdpWatcher.stop();
        }
        await server.close();
      })();
    }

    return stopPromise;
  }

  return {
    server,
    cdpWatcher,
    stop,
  };
}

function isDirectExecution(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) {
    return false;
  }

  return path.resolve(entryPath) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectExecution()) {
  startSidecar()
    .then((runtime) => {
      console.log(
        `[agy-wallpaper] Sidecar listening on ${runtime.server.baseUrl} (CDP port ${runtime.cdpWatcher.getStatus().cdpPort})`,
      );

      let exiting = false;
      const handleSignal = (signal: NodeJS.Signals) => {
        if (exiting) {
          return;
        }
        exiting = true;

        void runtime
          .stop()
          .catch((error) => {
            console.warn(`[agy-wallpaper] Error during ${signal} shutdown:`, error);
          })
          .finally(() => {
            process.exit(0);
          });
      };

      process.once('SIGINT', handleSignal);
      process.once('SIGTERM', handleSignal);
    })
    .catch((error) => {
      console.error('[agy-wallpaper] Failed to start sidecar:', error);
      process.exit(1);
    });
}
