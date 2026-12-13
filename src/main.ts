import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInjectedWallpaperState, createCdpWindowInjector } from './cdp/index.js';
import type { CdpWindowInjector } from './cdp/index.js';
import { getErrorCode } from './platform/fs-helpers.js';
import { resolveDataDir } from './platform/resolve-data-dir.js';
import {
  SIDECAR_IDENTITY_HEADER,
  SIDECAR_IDENTITY_VALUE,
  startWallpaperServer,
} from './server/index.js';
import type { StartWallpaperServerOptions, WallpaperServer } from './server/index.js';
import { createSettingsStore, resolveSettingsFilePath } from './settings/index.js';
import {
  createWallpaperCollection,
  resolveLocalWallpapersDir,
  resolveWallpaperSettingsDir,
} from './wallpapers/index.js';

const DEFAULT_SIDECAR_PORT = 32190;
const EXISTING_SIDECAR_PROBE_TIMEOUT_MS = 1000;

export class SidecarAlreadyRunningError extends Error {
  readonly baseUrl: string;

  constructor(baseUrl: string) {
    super(`Another agy-wallpaper sidecar is already running on ${baseUrl}.`);
    this.name = 'SidecarAlreadyRunningError';
    this.baseUrl = baseUrl;
  }
}

export interface StartSidecarOptions {
  readonly port?: number;
  readonly dataDir?: string;
  readonly distDir?: string;
  readonly injectorBundleCode?: string;
}

export interface SidecarRuntime {
  readonly server: WallpaperServer;
  readonly cdpInjector: CdpWindowInjector;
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

function ensureSupportedNodeRuntime(): void {
  if (typeof WebSocket === 'undefined') {
    throw new Error(
      `agy-wallpaper requires Node.js 22 or newer (global WebSocket is unavailable on ${process.version}).`,
    );
  }
}

async function isExistingWallpaperSidecar(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
      signal: AbortSignal.timeout(EXISTING_SIDECAR_PROBE_TIMEOUT_MS),
    });
    return (
      response.ok && response.headers.get(SIDECAR_IDENTITY_HEADER) === SIDECAR_IDENTITY_VALUE
    );
  } catch {
    return false;
  }
}

async function startServerWithPortFallback(
  options: StartWallpaperServerOptions,
): Promise<WallpaperServer> {
  try {
    return await startWallpaperServer(options);
  } catch (error) {
    if (getErrorCode(error) !== 'EADDRINUSE' || options.port === 0) {
      throw error;
    }

    if (await isExistingWallpaperSidecar(options.port)) {
      throw new SidecarAlreadyRunningError(`http://127.0.0.1:${options.port}`);
    }

    console.warn(
      `[agy-wallpaper] Port ${options.port} is occupied by another process; falling back to an available port.`,
    );
    return startWallpaperServer({ ...options, port: 0 });
  }
}

export async function startSidecar(options: StartSidecarOptions = {}): Promise<SidecarRuntime> {
  ensureSupportedNodeRuntime();

  const port = options.port ?? resolveSidecarPort();
  const dataDir = options.dataDir ?? resolveDataDir();
  const localWallpapersDir = resolveLocalWallpapersDir(dataDir);
  const wallpaperSettingsDir = resolveWallpaperSettingsDir(dataDir);
  const settingsFilePath = resolveSettingsFilePath(dataDir);

  const currentModuleDir = path.dirname(fileURLToPath(import.meta.url));
  const distDir = options.distDir ?? currentModuleDir;
  const injectorScriptPath = path.join(distDir, 'injector.js');

  const wallpapers = createWallpaperCollection({
    localWallpapersDir,
    wallpaperSettingsDir,
  });
  const settingsStore = createSettingsStore(settingsFilePath);

  const [initialSettings, injectorBundleCode, uiDistDir] = await Promise.all([
    settingsStore.load(),
    options.injectorBundleCode !== undefined
      ? Promise.resolve(options.injectorBundleCode)
      : loadInjectorBundle(injectorScriptPath),
    resolveExistingDir(path.join(distDir, 'ui')),
  ]);

  const cdpInjector = createCdpWindowInjector({
    cdpPort: initialSettings.cdpPort,
    injectorBundleCode,
  });
  let serverBaseUrl = '';

  // Start HTTP before CDP scanning so injected windows can immediately fetch media from serverBaseUrl.
  const server = await startServerWithPortFallback({
    port,
    wallpapers,
    settingsStore,
    getCdpStatus: () => cdpInjector.getCdpStatus(),
    syncToWindows: async (settings, previewWallpaperSettings) => {
      const nextState = await buildInjectedWallpaperState({
        settings,
        findWallpaperById: wallpapers.findWallpaperById,
        serverBaseUrl,
        previewWallpaperSettings,
      });
      await cdpInjector.updateWallpaperOnWindows(nextState);
    },
    updateCdpPort: async (nextPort) => {
      await cdpInjector.switchCdpPort(nextPort);
    },
    uiDistDir,
  });

  serverBaseUrl = server.baseUrl;

  const initialState = await buildInjectedWallpaperState({
    settings: initialSettings,
    findWallpaperById: wallpapers.findWallpaperById,
    serverBaseUrl,
  });
  await cdpInjector.updateWallpaperOnWindows(initialState);
  cdpInjector.startWindowScanLoop();

  let stopPromise: Promise<void> | null = null;

  function stop(): Promise<void> {
    if (!stopPromise) {
      stopPromise = (async () => {
        await cdpInjector.stopAndRemoveWallpapers();
        await server.close();
      })();
    }

    return stopPromise;
  }

  return {
    server,
    cdpInjector,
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
        `[agy-wallpaper] Sidecar listening on ${runtime.server.baseUrl} (CDP port ${runtime.cdpInjector.getCdpStatus().cdpPort})`,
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
      if (error instanceof SidecarAlreadyRunningError) {
        // Exit 0 so Antigravity's on-failure restart policy does not spin-loop when a sidecar is already running.
        console.log(`[agy-wallpaper] ${error.message} Exiting.`);
        process.exit(0);
      }

      console.error('[agy-wallpaper] Failed to start sidecar:', error);
      process.exit(1);
    });
}
