import { readRpcJson, rpcClient } from './client';
import type { RpcClient, RpcJson } from './client';

export type CdpStatusPayload = RpcJson<RpcClient['api']['status']['$get']>;

export const statusApi = {
  get(signal?: AbortSignal): Promise<CdpStatusPayload> {
    return readRpcJson(
      rpcClient.api.status.$get(undefined, signal ? { init: { signal } } : undefined),
    );
  },
};
