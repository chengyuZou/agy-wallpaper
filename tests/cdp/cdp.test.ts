import { describe, expect, it } from 'vitest';
import {
  createCdpWatcher,
  ensureLoopbackBypassProxy,
  isAntigravityWindowTarget,
} from '../../src/cdp/index.js';
import type { CdpConnection, CdpTarget, InjectedWallpaperState } from '../../src/cdp/index.js';

interface RecordedCommand {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function createFakeCdpConnection() {
  const commands: RecordedCommand[] = [];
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
  it('matches Antigravity page targets and rejects workers, iframes, and DevTools', () => {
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
  });
});

describe('createCdpWatcher', () => {
  it('injects each workbench window once, pushes live state updates, and cleans up on stop', async () => {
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

    const baseState: InjectedWallpaperState = {
      enabled: true,
      darkness: 0.35,
      panelOverlay: 0.45,
      blurPx: 0,
      muted: true,
      volume: 0.5,
      wallpaper: null,
    };

    const watcher = createCdpWatcher({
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

    await watcher.pollOnce();
    expect(watcher.getStatus()).toEqual({
      state: 'connected',
      cdpPort: 9222,
      connectedWindowCount: 1,
      lastError: null,
    });

    const sessionA = sessionsByUrl.get(targetA.webSocketDebuggerUrl!);
    expect(sessionA?.commands.map((cmd) => cmd.method)).toEqual([
      'Page.enable',
      'Page.setBypassCSP',
      'Page.addScriptToEvaluateOnNewDocument',
      'Runtime.evaluate',
    ]);

    // A second poll with the same target must not re-inject window A.
    await watcher.pollOnce();
    expect(sessionA?.commands).toHaveLength(4);

    // Pushing new state updates existing windows and becomes the initial state for new windows.
    await watcher.pushState({ ...baseState, darkness: 0.6 });
    expect(sessionA?.commands.map((cmd) => cmd.method)).toEqual([
      'Page.enable',
      'Page.setBypassCSP',
      'Page.addScriptToEvaluateOnNewDocument',
      'Runtime.evaluate',
      'Page.removeScriptToEvaluateOnNewDocument',
      'Page.addScriptToEvaluateOnNewDocument',
      'Runtime.evaluate',
    ]);

    // Opening a second window injects only the new window with the updated state.
    currentTargets = [targetA, targetB];
    await watcher.pollOnce();
    expect(watcher.getStatus().connectedWindowCount).toBe(2);
    const sessionB = sessionsByUrl.get(targetB.webSocketDebuggerUrl!);
    const evalB = sessionB?.commands.find((cmd) => cmd.method === 'Runtime.evaluate');
    expect(String(evalB?.params['expression'])).toContain('"darkness":0.6');

    // Stopping cleans up both windows and closes their sockets.
    await watcher.stop();
    expect(watcher.getStatus().state).toBe('stopped');
    expect(sessionA?.isClosed()).toBe(true);
    expect(sessionB?.isClosed()).toBe(true);
    expect(sessionA?.commands.some((cmd) => cmd.method === 'Page.removeScriptToEvaluateOnNewDocument')).toBe(
      true,
    );
    expect(
      sessionA?.commands.some(
        (cmd) =>
          cmd.method === 'Runtime.evaluate' &&
          String(cmd.params['expression']).includes('destroy()'),
      ),
    ).toBe(true);
  });
});
