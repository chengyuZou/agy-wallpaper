export type {
  CdpConnectionState,
  CdpStatus,
  InjectedActiveWallpaper,
  InjectedWallpaperState,
} from './types.js';

export {
  connectCdpSession,
  ensureLoopbackBypassProxy,
} from './session.js';
export type {
  CdpConnection,
  ConnectCdpSessionOptions,
} from './session.js';

export {
  fetchCdpTargets,
  isAntigravityWindowTarget,
} from './discover-targets.js';
export type {
  CdpTarget,
  FetchCdpTargetsOptions,
} from './discover-targets.js';

export {
  DESTROY_WALLPAPER_EXPRESSION,
  DISABLED_WALLPAPER_STATE,
  buildBootstrapScript,
  buildInjectedWallpaperState,
  buildUpdateWallpaperExpression,
} from './injection-scripts.js';
export type {
  BuildInjectedWallpaperStateOptions,
  PreviewWallpaperSettingsOverride,
} from './injection-scripts.js';

export { createCdpWindowInjector } from './window-injector.js';
export type {
  CdpWindowInjector,
  CdpWindowInjectorOptions,
} from './window-injector.js';
