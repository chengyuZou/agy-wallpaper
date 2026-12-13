import { readRpcJson, rpcClient } from './client';
import type { RpcClient, RpcJson } from './client';

export type SettingsPayload = RpcJson<RpcClient['api']['settings']['$get']>;
export type SettingsPatchInput = Parameters<RpcClient['api']['settings']['$patch']>[0]['json'];

export const settingsApi = {
  get(signal?: AbortSignal): Promise<SettingsPayload> {
    return readRpcJson(
      rpcClient.api.settings.$get(undefined, signal ? { init: { signal } } : undefined),
    );
  },

  patch(
    patch: SettingsPatchInput,
    options: { readonly preview?: boolean } = {},
  ): Promise<SettingsPayload> {
    return readRpcJson(
      rpcClient.api.settings.$patch({
        query: { preview: options.preview ? 'true' : 'false' },
        json: patch,
      }),
    );
  },

  reset(): Promise<SettingsPayload> {
    return readRpcJson(rpcClient.api.settings.reset.$post());
  },
};
