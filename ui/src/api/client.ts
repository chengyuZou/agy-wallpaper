import { hc } from 'hono/client';
import type { ClientResponse } from 'hono/client';
import type { WallpaperAppType } from '../../../src/server/index';
import { APIError, parseAPIError } from './error';

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

// Matches caller-initiated AbortController.abort() only; AbortSignal.timeout() throws TimeoutError.
export function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'TimeoutError';
}

// Returns null for caller-initiated aborts so superseded read requests fail silently.
export function toErrorMessage(error: unknown, fallback: string, timeoutText: string): string | null {
  if (isAbortError(error)) {
    return null;
  }
  if (error instanceof APIError) {
    return error.message;
  }
  if (isTimeoutError(error)) {
    return timeoutText;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function withTimeoutSignal(
  signal?: AbortSignal | null,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

type SuccessfulJson<T> = T extends { readonly ok: false }
  ? never
  : T extends { json(): Promise<infer Body> }
    ? Body
    : never;

export type RpcJson<T extends (...args: never) => unknown> = SuccessfulJson<Awaited<ReturnType<T>>>;

function createTimedFetch(): typeof fetch {
  return (input, init) => {
    return fetch(input, {
      ...init,
      signal: withTimeoutSignal(init?.signal),
    });
  };
}

// Pass the page origin so Hono's $url() helper can construct valid URL instances (relative '' throws Invalid URL).
const apiBaseUrl = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1';

// Type-only import of WallpaperAppType keeps backend code out of the browser bundle.
export const rpcClient = hc<WallpaperAppType>(apiBaseUrl, {
  fetch: createTimedFetch(),
});

export type RpcClient = typeof rpcClient;

export async function readRpcJson<T extends ClientResponse<unknown, number, 'json'>>(
  request: Promise<T>,
): Promise<SuccessfulJson<T>> {
  const response = await request;
  if (!response.ok) {
    throw await parseAPIError(response);
  }
  return response.json() as Promise<SuccessfulJson<T>>;
}
