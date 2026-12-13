export interface GlobalSettings {
  readonly enabled: boolean;
  readonly activeWallpaperId: string | null;
  // Translucent panel backdrop opacity applied across Antigravity UI surfaces (0 to 0.85).
  readonly panelOverlay: number;
  // Local Chromium remote debugging port used to connect to Antigravity windows (1024 to 65535).
  readonly cdpPort: number;
}

export type GlobalSettingsPatch = Partial<GlobalSettings>;

export const GLOBAL_SETTINGS_LIMITS = {
  panelOverlay: { min: 0, max: 0.85 },
  cdpPort: { min: 1024, max: 65535 },
} as const;

export const DEFAULT_GLOBAL_SETTINGS: GlobalSettings = {
  enabled: true,
  activeWallpaperId: null,
  panelOverlay: 0.45,
  cdpPort: 9222,
};
