export interface CdpConnection {
  send<TResult = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<TResult>;
  onEvent(method: string, listener: () => void): void;
  onDisconnect(listener: () => void): void;
  close(): void;
}

export interface ConnectCdpSessionOptions {
  readonly connectTimeoutMs?: number;
  readonly commandTimeoutMs?: number;
}

interface PendingCdpCommand {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface CdpResponseMessage {
  readonly id?: number;
  readonly method?: string;
  readonly result?: unknown;
  readonly error?: { readonly message?: string };
}

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_COMMAND_TIMEOUT_MS = 10000;

// Ensures local CDP HTTP/WebSocket traffic is not hijacked by system proxies (such as Clash).
export function ensureLoopbackBypassProxy(env: NodeJS.ProcessEnv = process.env): void {
  const requiredHosts = ['127.0.0.1', 'localhost', '::1', '[::1]'];

  for (const key of ['NO_PROXY', 'no_proxy']) {
    const current = env[key] ?? '';
    const entries = current
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    for (const host of requiredHosts) {
      if (!entries.includes(host)) {
        entries.push(host);
      }
    }

    env[key] = entries.join(',');
  }
}

export async function connectCdpSession(
  webSocketUrl: string,
  options: ConnectCdpSessionOptions = {},
): Promise<CdpConnection> {

  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;

  const socket = new WebSocket(webSocketUrl);

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error(`Timed out connecting to CDP target: ${webSocketUrl}`));
    }, connectTimeoutMs);

    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timeout);
        resolve();
      },
      { once: true },
    );

    socket.addEventListener(
      'error',
      () => {
        clearTimeout(timeout);
        reject(new Error(`Failed to connect to CDP target: ${webSocketUrl}`));
      },
      { once: true },
    );
  });

  let nextCommandId = 0;
  const pendingCommands = new Map<number, PendingCdpCommand>();
  const eventListeners = new Map<string, Set<() => void>>();
  const disconnectListeners = new Set<() => void>();

  socket.addEventListener('message', (event) => {

    const rawData = typeof event.data === 'string' ? event.data : String(event.data);
    let parsed: CdpResponseMessage;
    try {
      parsed = JSON.parse(rawData) as CdpResponseMessage;
    } catch {
      return;
    }

    if (typeof parsed.id !== 'number') {
      if (typeof parsed.method === 'string') {
        const listeners = eventListeners.get(parsed.method);
        if (listeners) {
          for (const listener of listeners) {
            listener();
          }
        }
      }
      return;
    }

    const pending = pendingCommands.get(parsed.id);
    if (!pending) {
      return;
    }

    pendingCommands.delete(parsed.id);
    clearTimeout(pending.timer);

    if (parsed.error) {
      pending.reject(new Error(parsed.error.message ?? 'Unknown CDP protocol error'));
      return;
    }

    pending.resolve(parsed.result ?? {});
  });

  socket.addEventListener('close', () => {
    for (const pending of pendingCommands.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CDP connection closed before command completed.'));
    }
    pendingCommands.clear();
    eventListeners.clear();

    for (const listener of disconnectListeners) {
      listener();
    }
    disconnectListeners.clear();
  });

  // Prevent unhandled error events; socket teardown is handled in the close listener.
  socket.addEventListener('error', () => {});

  function send<TResult = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<TResult> {
    if (socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Cannot send CDP command "${method}": socket is not open.`));
    }

    const id = ++nextCommandId;

    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingCommands.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, commandTimeoutMs);

      pendingCommands.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  function onEvent(method: string, listener: () => void): void {
    if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
      return;
    }

    let listeners = eventListeners.get(method);
    if (!listeners) {
      listeners = new Set<() => void>();
      eventListeners.set(method, listeners);
    }
    listeners.add(listener);
  }

  function onDisconnect(listener: () => void): void {
    if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
      listener();
      return;
    }

    disconnectListeners.add(listener);
  }

  function close(): void {
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close();
    }
  }

  return {
    send,
    onEvent,
    onDisconnect,
    close,
  };
}
