import { ensureLoopbackBypassProxy } from './session.js';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseTarget(raw: unknown): CdpTarget | null {
  if (!isRecord(raw)) {
    return null;
  }

  if (typeof raw['id'] !== 'string' || typeof raw['type'] !== 'string') {
    return null;
  }

  const target: CdpTarget = {
    id: raw['id'],
    type: raw['type'],
    title: typeof raw['title'] === 'string' ? raw['title'] : '',
    url: typeof raw['url'] === 'string' ? raw['url'] : '',
    ...(typeof raw['webSocketDebuggerUrl'] === 'string'
      ? { webSocketDebuggerUrl: raw['webSocketDebuggerUrl'] }
      : {}),
  };

  return target;
}

// Filters Chromium's /json/list down to top-level Antigravity main windows,
// excluding background workers, DevTools, and nested sidecar iframes.
export function isAntigravityWindowTarget(target: CdpTarget, customMatch?: string): boolean {
  if (target.type !== 'page' || !target.webSocketDebuggerUrl) {
    return false;
  }

  if (target.url.startsWith('devtools://')) {
    return false;
  }

  if (customMatch && customMatch.trim().length > 0) {
    const needle = customMatch.trim().toLowerCase();
    return `${target.title} ${target.url}`.toLowerCase().includes(needle);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(target.url || 'about:blank');
  } catch {
    return false;
  }

  const isLocalAntigravityHub =
    parsedUrl.protocol === 'https:' &&
    parsedUrl.hostname === '127.0.0.1' &&
    (parsedUrl.pathname === '/' ||
      /^\/c(?:\/|$)/.test(parsedUrl.pathname) ||
      target.title.includes('Antigravity'));

  const isWorkbenchUrl = /workbench(?:\.html|[-./])/i.test(target.url);

  return isLocalAntigravityHub || isWorkbenchUrl;
}

export async function fetchCdpTargets(
  cdpPort: number,
  options: FetchCdpTargetsOptions = {},
): Promise<CdpTarget[]> {
  ensureLoopbackBypassProxy();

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
