export interface CdpTarget {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly url: string;
  readonly webSocketDebuggerUrl?: string;
}

export interface FetchCdpTargetsOptions {
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_FETCH_TIMEOUT_MS = 3000;

function isRecord(value: unknown): boolean {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseTarget(raw: unknown): CdpTarget | null {
  if (!isRecord(raw)) {
    return null;
  }

  const record = raw as Record<string, unknown>;
  if (typeof record['id'] !== 'string' || typeof record['type'] !== 'string') {
    return null;
  }

  const target: CdpTarget = {
    id: record['id'],
    type: record['type'],
    title: typeof record['title'] === 'string' ? record['title'] : '',
    url: typeof record['url'] === 'string' ? record['url'] : '',
    ...(typeof record['webSocketDebuggerUrl'] === 'string'
      ? { webSocketDebuggerUrl: record['webSocketDebuggerUrl'] }
      : {}),
  };

  return target;
}

// Filters Chromium's /json/list down to top-level Antigravity 2.0 main windows,
// excluding background workers, DevTools, nested sidecar iframes, and optionally our own panel origin.
export function isAntigravityWindowTarget(target: CdpTarget, excludedOrigin?: string): boolean {
  if (target.type !== 'page' || !target.webSocketDebuggerUrl) {
    return false;
  }

  if (target.url.startsWith('devtools://')) {
    return false;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(target.url || 'about:blank');
  } catch {
    return false;
  }

  if (excludedOrigin && parsedUrl.origin === excludedOrigin) {
    return false;
  }

  // Antigravity 2.0 switched its local window origin from https://127.0.0.1 to http://127.0.0.1:<port>.
  const isLoopbackHttp = parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:';

  return (
    isLoopbackHttp &&
    parsedUrl.hostname === '127.0.0.1' &&
    (parsedUrl.pathname === '/' ||
      /^\/c(?:\/|$)/.test(parsedUrl.pathname) ||
      target.title.includes('Antigravity'))
  );
}

export async function fetchCdpTargets(
  cdpPort: number,
  options: FetchCdpTargetsOptions = {},
): Promise<CdpTarget[]> {

  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `http://127.0.0.1:${cdpPort}/json/list`;

  const response = await fetchImpl(endpoint, {
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`CDP target endpoint returned HTTP ${response.status}.`);
  }

  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error('CDP target endpoint did not return a JSON array.');
  }

  const targets: CdpTarget[] = [];
  for (const item of payload) {
    const parsed = parseTarget(item);
    if (parsed) {
      targets.push(parsed);
    }
  }

  return targets;
}
