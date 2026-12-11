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
  buildInjectionScript,
  createCdpWatcher,
} from './watcher.js';
export type {
  CdpConnectionState,
  CdpWatcher,
  CdpWatcherOptions,
  CdpWatcherStatus,
  InjectedWallpaperState,
} from './watcher.js';
