import os from 'node:os';
import path from 'node:path';

export interface ResolveDataDirOptions {
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}

const APP_DATA_FOLDER_NAME = 'agy-wallpaper';

// Resolves the OS-standard directory for plugin data (local wallpapers and settings).
export function resolveDataDir(options: ResolveDataDirOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;

  switch (platform) {
    case 'win32': {
      const localAppData = env['LOCALAPPDATA'];
      if (localAppData && localAppData.trim().length > 0) {
        return path.win32.join(localAppData, APP_DATA_FOLDER_NAME);
      }

      return path.win32.join(homeDir, 'AppData', 'Local', APP_DATA_FOLDER_NAME);
    }
    case 'darwin':
      return path.posix.join(homeDir, 'Library', 'Application Support', APP_DATA_FOLDER_NAME);
    default: {
      const xdgDataHome = env['XDG_DATA_HOME'];
      if (xdgDataHome && xdgDataHome.trim().length > 0) {
        return path.posix.join(xdgDataHome, APP_DATA_FOLDER_NAME);
      }

      return path.posix.join(homeDir, '.local', 'share', APP_DATA_FOLDER_NAME);
    }
  }
}

export function resolveLocalWallpapersDir(dataDir: string): string {
  return path.join(dataDir, 'wallpapers');
}

export function resolveSettingsFilePath(dataDir: string): string {
  return path.join(dataDir, 'settings.json');
}
