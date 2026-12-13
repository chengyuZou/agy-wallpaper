import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { createWallpaperApp } from './routes/index.js';
import type { RouteContext } from './routes/index.js';

export interface StartWallpaperServerOptions extends RouteContext {
  // Pass 0 to let the OS assign an available ephemeral port (useful for tests).
  readonly port: number;
}

export interface WallpaperServer {
  readonly server: Server;
  readonly port: number;
  readonly baseUrl: string;
  close(): Promise<void>;
}

export async function startWallpaperServer(
  options: StartWallpaperServerOptions,
): Promise<WallpaperServer> {
  const { port, ...routeContext } = options;
  let boundPort: number | null = null;
  const app = createWallpaperApp({
    ...routeContext,
    getAllowedPort: routeContext.getAllowedPort ?? (() => boundPort),
  });
  const server = createAdaptorServer({ fetch: app.fetch }) as Server;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      boundPort = (server.address() as AddressInfo).port;
      resolve();
    });
  });

  const activePort = boundPort!;
  const baseUrl = `http://127.0.0.1:${activePort}`;

  function close(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
      // Tear down any lingering keep-alive or active video streaming sockets so shutdown never stalls.
      server.closeAllConnections();
    });
  }

  return {
    server,
    port: activePort,
    baseUrl,
    close,
  };
}
