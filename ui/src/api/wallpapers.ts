import { UPLOAD_FILENAME_HEADER } from '../../../src/server/http/headers';
import { readRpcJson, rpcClient, withTimeoutSignal } from './client';
import type { RpcClient, RpcJson } from './client';
import { parseAPIError } from './error';

const UPLOAD_TIMEOUT_MS = 120_000;

export type WallpaperListResponse = RpcJson<RpcClient['api']['wallpapers']['$get']>;
export type PanelWallpaperItem = WallpaperListResponse['wallpapers'][number];
export type WallpaperItemSettingsPatchInput = Parameters<
  RpcClient['api']['wallpapers'][':id']['settings']['$patch']
>[0]['json'];

export interface BatchPathImportFailure {
  readonly sourcePath: string;
  readonly reason: string;
}

export interface BatchPathImportResponse {
  readonly imported: PanelWallpaperItem[];
  readonly failed: BatchPathImportFailure[];
}

export const wallpapersApi = {
  list(
    options: { readonly signal?: AbortSignal; readonly forceRefresh?: boolean } = {},
  ): Promise<WallpaperListResponse> {
    const { signal, forceRefresh = false } = options;
    return readRpcJson(
      rpcClient.api.wallpapers.$get(
        { query: { forceRefresh: forceRefresh ? 'true' : 'false' } },
        signal ? { init: { signal } } : undefined,
      ),
    );
  },

  // Raw binary upload uses native fetch so large local videos stream directly with X-Filename.
  async uploadFile(file: File): Promise<PanelWallpaperItem> {
    const response = await fetch(rpcClient.api.wallpapers.import.$url().toString(), {
      method: 'POST',
      headers: {
        [UPLOAD_FILENAME_HEADER]: encodeURIComponent(file.name),
      },
      body: file,
      signal: withTimeoutSignal(undefined, UPLOAD_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw await parseAPIError(response);
    }

    const data = (await response.json()) as { wallpaper: PanelWallpaperItem };
    return data.wallpaper;
  },

  // Imports local files or folders (including Wallpaper Engine project.json folders) by host path.
  async importPaths(paths: readonly string[]): Promise<BatchPathImportResponse> {
    const response = await fetch(rpcClient.api.wallpapers.import.$url().toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ paths }),
      signal: withTimeoutSignal(undefined, UPLOAD_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw await parseAPIError(response);
    }

    return (await response.json()) as BatchPathImportResponse;
  },

  async rename(id: string, title: string): Promise<PanelWallpaperItem> {
    const data = await readRpcJson(
      rpcClient.api.wallpapers[':id'].$patch({
        param: { id },
        json: { title },
      }),
    );
    return data.wallpaper;
  },

  async updateSettings(
    id: string,
    patch: WallpaperItemSettingsPatchInput,
    options: { readonly preview?: boolean } = {},
  ): Promise<PanelWallpaperItem> {
    const data = await readRpcJson(
      rpcClient.api.wallpapers[':id'].settings.$patch({
        param: { id },
        query: { preview: options.preview ? 'true' : 'false' },
        json: patch,
      }),
    );
    return data.wallpaper;
  },

  async resetSettings(id: string): Promise<PanelWallpaperItem> {
    const data = await readRpcJson(
      rpcClient.api.wallpapers[':id'].settings.reset.$post({
        param: { id },
      }),
    );
    return data.wallpaper;
  },

  async uploadPreview(id: string, blob: Blob): Promise<PanelWallpaperItem> {
    const response = await fetch(
      rpcClient.api.wallpapers[':id'].preview.$url({ param: { id } }).toString(),
      {
        method: 'PUT',
        headers: {
          'Content-Type': blob.type || 'image/jpeg',
        },
        body: blob,
        signal: withTimeoutSignal(undefined, UPLOAD_TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      throw await parseAPIError(response);
    }

    const data = (await response.json()) as { wallpaper: PanelWallpaperItem };
    return data.wallpaper;
  },

  remove(id: string): Promise<{ deletedId: string }> {
    return readRpcJson(rpcClient.api.wallpapers[':id'].$delete({ param: { id } }));
  },
};
