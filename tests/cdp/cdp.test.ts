import { describe, expect, it } from 'vitest';
import {
  buildInjectedWallpaperState,
  createCdpWindowInjector,
  ensureLoopbackBypassProxy,
  isAntigravityWindowTarget,
} from '../../src/cdp/index.js';
import type { CdpConnection, CdpTarget, InjectedWallpaperState } from '../../src/cdp/index.js';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/settings/types.js';
import { DEFAULT_WALLPAPER_ITEM_SETTINGS } from '../../src/wallpapers/index.js';
import type { WallpaperItem } from '../../src/wallpapers/index.js';

interface RecordedCommand {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function createFakeCdpConnection() {
  const commands: RecordedCommand[] = [];
  const eventListeners = new Map<string, Set<() => void>>();
  const disconnectListeners: Array<() => void> = [];
  let closed = false;
  let scriptCounter = 0;

  const connection: CdpConnection = {
    async send<TResult = Record<string, unknown>>(
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<TResult> {
      commands.push({ method, params });
      if (method === 'Page.addScriptToEvaluateOnNewDocument') {
        scriptCounter += 1;
        return { identifier: `script-${scriptCounter}` } as TResult;
      }
      return {} as TResult;
    },
    onEvent(method: string, listener: () => void): void {
      let listeners = eventListeners.get(method);
      if (!listeners) {
        listeners = new Set<() => void>();
        eventListeners.set(method, listeners);
      }
      listeners.add(listener);
    },
    onDisconnect(listener: () => void): void {
      disconnectListeners.push(listener);
    },
    close(): void {
      closed = true;
    },
  };

  return {
    connection,
    commands,
    isClosed: () => closed,
    triggerEvent: (method: string) => {
      const listeners = eventListeners.get(method);
      if (!listeners) {
        return;
      }
      for (const listener of listeners) {
        listener();
      }
    },
    triggerDisconnect: () => {
      for (const listener of disconnectListeners) {
        listener();
      }
    },
  };
}

describe('ensureLoopbackBypassProxy', () => {
  it('adds loopback hosts to NO_PROXY without duplicating existing entries', () => {
    const env: NodeJS.ProcessEnv = { NO_PROXY: 'localhost,example.com' };
    ensureLoopbackBypassProxy(env);

    expect(env['NO_PROXY']).toBe('localhost,example.com,127.0.0.1,::1,[::1]');
    expect(env['no_proxy']).toBe('127.0.0.1,localhost,::1,[::1]');
  });
});

describe('isAntigravityWindowTarget', () => {
  it('matches Antigravity 2.0 page targets and rejects workers, iframes, DevTools, and legacy workbench URLs', () => {
    expect(
      isAntigravityWindowTarget({
        id: '1',
        type: 'page',
        title: 'Antigravity',
        url: 'https://127.0.0.1/c/abc',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1',
      }),
    ).toBe(true);

    expect(
      isAntigravityWindowTarget({
        id: '1b',
        type: 'page',
        title: 'Learning - Antigravity',
        url: 'http://127.0.0.1:52350/c/abc?project=xyz',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1b',
      }),
    ).toBe(true);

    expect(
      isAntigravityWindowTarget(
        {
          id: '1c',
          type: 'page',
          title: 'AGY Wallpaper',
          url: 'http://127.0.0.1:32190/',
          webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1c',
        },
        'http://127.0.0.1:32190',
      ),
    ).toBe(false);

    expect(
      isAntigravityWindowTarget({
        id: '2',
        type: 'service_worker',
        title: 'Antigravity',
        url: 'https://127.0.0.1/',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/worker/2',
      }),
    ).toBe(false);

    expect(
      isAntigravityWindowTarget({
        id: '3',
        type: 'page',
        title: 'DevTools',
        url: 'devtools://devtools/bundled/inspector.html',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/3',
      }),
    ).toBe(false);

    expect(
      isAntigravityWindowTarget({
        id: '4',
        type: 'iframe',
        title: 'AGY Wallpaper',
        url: 'http://127.0.0.1:32190/',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/4',
      }),
    ).toBe(false);

    expect(
      isAntigravityWindowTarget({
        id: '5',
        type: 'page',
        title: 'VS Code',
        url: 'vscode-file://vscode-app/workbench.html',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/5',
      }),
    ).toBe(false);
  });
});

describe('createCdpWindowInjector', () => {
  const baseState: InjectedWallpaperState = {
    enabled: true,
    panelOverlay: 0.45,
    panelUrl: 'http://127.0.0.1:32190',
    wallpaper: {
      id: 'steam:1001',
      mediaType: 'video',
      mediaUrl: 'http://127.0.0.1:32190/media/steam%3A1001',
      settings: {
        darkness: 0.35,
        blurPx: 0,
        muted: true,
        volume: 0.5,
        properties: {},
      },
    },
  };

  function withDarkness(darkness: number): InjectedWallpaperState {
    return {
      ...baseState,
      wallpaper: {
        ...baseState.wallpaper!,
        settings: {
          ...baseState.wallpaper!.settings,
          darkness,
        },
      },
    };
  }

  it('registers the bootstrap script once per window, pushes lightweight updates, restores on reload, and cleans up on stop', async () => {
    const targetA: CdpTarget = {
      id: 'win-a',
      type: 'page',
      title: 'Antigravity - EmaAgent',
      url: 'https://127.0.0.1/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/win-a',
    };
    const targetB: CdpTarget = {
      id: 'win-b',
      type: 'page',
      title: 'Antigravity - agy-wallpaper',
      url: 'https://127.0.0.1/c/2',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/win-b',
    };

    let currentTargets: CdpTarget[] = [targetA];
    const sessionsByUrl = new Map<string, ReturnType<typeof createFakeCdpConnection>>();

    const injector = createCdpWindowInjector({
      cdpPort: 9222,
      injectorBundleCode: 'window.__agyWallpaper = { apply() {}, destroy() {} };',
      initialState: baseState,
      fetchTargets: async () => currentTargets,
      connectSession: async (url) => {
        const fake = createFakeCdpConnection();
        sessionsByUrl.set(url, fake);
        return fake.connection;
      },
    });

    await injector.discoverAndInjectWindows();
    expect(injector.getCdpStatus()).toEqual({
      state: 'connected',
      cdpPort: 9222,
      connectedWindowCount: 1,
      lastError: null,
    });

    const sessionA = sessionsByUrl.get(targetA.webSocketDebuggerUrl!)!;
    expect(sessionA.commands.map((cmd) => cmd.method)).toEqual([
      'Page.enable',
      'Page.setBypassCSP',
      'Page.addScriptToEvaluateOnNewDocument',
      'Runtime.evaluate',
    ]);

    // A second scan with the same target must not re-inject window A.
    await injector.discoverAndInjectWindows();
    expect(sessionA.commands).toHaveLength(4);

    // State updates must only send Runtime.evaluate without re-registering the 19 KB bootstrap script.
    await injector.updateWallpaperOnWindows(withDarkness(0.6));
    expect(sessionA.commands.map((cmd) => cmd.method)).toEqual([
      'Page.enable',
      'Page.setBypassCSP',
      'Page.addScriptToEvaluateOnNewDocument',
      'Runtime.evaluate',
      'Runtime.evaluate',
    ]);
    expect(String(sessionA.commands[4]?.params['expression'])).toContain('"darkness":0.6');

    // Simulating a page reload must re-apply the latest state via Page.domContentEventFired.
    sessionA.triggerEvent('Page.domContentEventFired');
    // Wait for the queued reload evaluation to flush through commandQueue.
    await injector.updateWallpaperOnWindows(withDarkness(0.75));
    const evalCommands = sessionA.commands.filter((cmd) => cmd.method === 'Runtime.evaluate');
    expect(evalCommands).toHaveLength(4);
    expect(String(evalCommands[2]?.params['expression'])).toContain('"darkness":0.6');
    expect(String(evalCommands[3]?.params['expression'])).toContain('"darkness":0.75');

    // Opening a second window injects only the new window with the latest state.
    currentTargets = [targetA, targetB];
    await injector.discoverAndInjectWindows();
    expect(injector.getCdpStatus().connectedWindowCount).toBe(2);
    const sessionB = sessionsByUrl.get(targetB.webSocketDebuggerUrl!)!;
    const evalB = sessionB.commands.find((cmd) => cmd.method === 'Runtime.evaluate');
    expect(String(evalB?.params['expression'])).toContain('"darkness":0.75');

    // Stopping cleans up both windows and closes their sockets.
    await injector.stopAndRemoveWallpapers();
    expect(injector.getCdpStatus().state).toBe('stopped');
    expect(sessionA.isClosed()).toBe(true);
    expect(sessionB.isClosed()).toBe(true);
    expect(
      sessionA.commands.some((cmd) => cmd.method === 'Page.removeScriptToEvaluateOnNewDocument'),
    ).toBe(true);
    expect(
      sessionA.commands.some(
        (cmd) =>
          cmd.method === 'Runtime.evaluate' &&
          String(cmd.params['expression']).includes('destroy()'),
      ),
    ).toBe(true);
  });

  it('serializes concurrent state updates arriving while a window injection is in flight', async () => {
    const targetA: CdpTarget = {
      id: 'win-a',
      type: 'page',
      title: 'Antigravity',
      url: 'https://127.0.0.1/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/win-a',
    };

    const fakeA = createFakeCdpConnection();
    let releaseConnect!: () => void;
    const connectPaused = new Promise<void>((resolve) => {
      releaseConnect = resolve;
    });

    const injector = createCdpWindowInjector({
      cdpPort: 9222,
      injectorBundleCode: 'window.__agyWallpaper = { apply() {}, destroy() {} };',
      initialState: baseState,
      fetchTargets: async () => [targetA],
      connectSession: async () => {
        await connectPaused;
        return fakeA.connection;
      },
    });

    const scanPromise = injector.discoverAndInjectWindows();
    const updatePromise = injector.updateWallpaperOnWindows(withDarkness(0.9));

    releaseConnect();
    await Promise.all([scanPromise, updatePromise]);

    const evalCommands = fakeA.commands.filter((cmd) => cmd.method === 'Runtime.evaluate');
    expect(evalCommands).toHaveLength(2);
    expect(String(evalCommands[0]?.params['expression'])).toContain('"darkness":0.35');
    expect(String(evalCommands[1]?.params['expression'])).toContain('"darkness":0.9');
  });

  it('injects multiple new windows concurrently and deduplicates duplicate target IDs', async () => {
    const targetA: CdpTarget = {
      id: 'win-a',
      type: 'page',
      title: 'Antigravity A',
      url: 'https://127.0.0.1/a',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/win-a',
    };
    const targetB: CdpTarget = {
      id: 'win-b',
      type: 'page',
      title: 'Antigravity B',
      url: 'https://127.0.0.1/b',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/win-b',
    };

    const connectOrder: string[] = [];
    let releaseWindowA!: () => void;
    const windowAConnectPaused = new Promise<void>((resolve) => {
      releaseWindowA = resolve;
    });
    let markWindowBStarted!: () => void;
    const windowBStarted = new Promise<void>((resolve) => {
      markWindowBStarted = resolve;
    });

    const injector = createCdpWindowInjector({
      cdpPort: 9222,
      injectorBundleCode: 'window.__agyWallpaper = { apply() {}, destroy() {} };',
      initialState: baseState,
      // Include targetA twice to verify duplicate IDs do not open two connections in parallel.
      fetchTargets: async () => [targetA, targetA, targetB],
      connectSession: async (url) => {
        connectOrder.push(url);
        if (url === targetA.webSocketDebuggerUrl) {
          await windowAConnectPaused;
        } else {
          markWindowBStarted();
        }
        return createFakeCdpConnection().connection;
      },
    });

    const scanPromise = injector.discoverAndInjectWindows();
    // Window B must start connecting while window A is still waiting.
    await windowBStarted;
    expect(connectOrder).toEqual([
      targetA.webSocketDebuggerUrl,
      targetB.webSocketDebuggerUrl,
    ]);

    releaseWindowA();
    await scanPromise;

    expect(injector.getCdpStatus().connectedWindowCount).toBe(2);
    await injector.stopAndRemoveWallpapers();
  });
});

describe('buildInjectedWallpaperState', () => {
  it('merges web customProperties defaults with persisted or preview overrides', async () => {
    const webWallpaper: WallpaperItem = {
      id: 'steam:999',
      source: 'steam',
      mediaType: 'web',
      title: 'Clock',
      rootDir: 'C:/wallpapers/clock',
      htmlFile: 'index.html',
      previewImagePath: null,
      customProperties: [
        { key: 'speed', label: 'Speed', order: 1, type: 'slider', min: 0, max: 5, step: 0.1, defaultValue: 1 },
        { key: 'showHud', label: 'HUD', order: 2, type: 'bool', defaultValue: true },
        { key: 'accent', label: 'Accent', order: 3, type: 'color', defaultValue: '1 1 1' },
      ],
      settings: {
        ...DEFAULT_WALLPAPER_ITEM_SETTINGS,
        properties: { speed: 2.5 },
      },
    };

    const settings = {
      ...DEFAULT_GLOBAL_SETTINGS,
      enabled: true,
      activeWallpaperId: webWallpaper.id,
    };

    const persistedState = await buildInjectedWallpaperState({
      settings,
      findWallpaperById: async () => webWallpaper,
      serverBaseUrl: 'http://127.0.0.1:32190',
    });
    expect(persistedState.wallpaper?.settings.properties).toEqual({
      speed: 2.5,
      showHud: true,
      accent: '1 1 1',
    });

    const previewState = await buildInjectedWallpaperState({
      settings,
      findWallpaperById: async () => webWallpaper,
      serverBaseUrl: 'http://127.0.0.1:32190',
      previewWallpaperSettings: {
        wallpaperId: webWallpaper.id,
        settings: {
          ...webWallpaper.settings,
          properties: { showHud: false },
        },
      },
    });
    expect(previewState.wallpaper?.settings.properties).toEqual({
      speed: 1,
      showHud: false,
      accent: '1 1 1',
    });
  });
});
