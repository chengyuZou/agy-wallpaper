import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  buildWebWallpaperBaseHref,
  getMediaMimeType,
  inspectMediaFile,
  resolveWallpaperAsset,
} from '../../media/index.js';
import type { WallpaperAssetRequest } from '../../media/index.js';
import { createSceneReader } from '../../wallpapers/index.js';
import type {
  SceneReader,
  SceneTexInfo,
  SceneWallpaper,
  WebWallpaper,
} from '../../wallpapers/index.js';
import {
  TEX_FLAGS_HEADER,
  TEX_FORMAT_HEADER,
  TEX_HEIGHT_HEADER,
  TEX_IMAGE_HEIGHT_HEADER,
  TEX_IMAGE_WIDTH_HEADER,
  TEX_KIND_HEADER,
  TEX_WIDTH_HEADER,
} from '../http/headers.js';
import { createDiskFileResponse, createFileSliceResponse } from '../http/send-file.js';
import type { RouteContext } from './index.js';

// Keep this bridge independent of mutable property values so large web wallpapers (often 10 MB+)
// are not reloaded when sliders move; live updates arrive via iframe postMessage instead.
const WEB_PROPERTY_BRIDGE_SCRIPT = [
  '<script>',
  '(() => {',
  "  const MESSAGE_TYPE = 'agy-wallpaper-properties';",
  '  let latestProperties = null;',
  '',
  '  function forwardProperties(properties) {',
  "    if (!properties || typeof properties !== 'object') return;",
  '    const listener = window.wallpaperPropertyListener;',
  "    if (listener && typeof listener.applyUserProperties === 'function') {",
  '      listener.applyUserProperties(properties);',
  '    }',
  '  }',
  '',
  "  window.addEventListener('message', (event) => {",
  '    if (window.parent !== window && event.source !== window.parent) return;',
  '    const payload = event.data;',
  "    if (!payload || payload.type !== MESSAGE_TYPE || !payload.properties || typeof payload.properties !== 'object') {",
  '      return;',
  '    }',
  '    latestProperties = { ...(latestProperties || {}), ...payload.properties };',
  '    forwardProperties(payload.properties);',
  '  });',
  '',
  "  window.addEventListener('DOMContentLoaded', () => {",
  '    if (latestProperties) forwardProperties(latestProperties);',
  '  });',
  "  window.addEventListener('load', () => {",
  '    if (latestProperties) forwardProperties(latestProperties);',
  '  });',
  '})();',
  '</script>',
].join('\n');

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function injectWebHtmlHead(rawHtml: string, baseHref: string): string {
  const withoutBom = rawHtml.replace(/^\uFEFF/, '');
  const snippet = `<base href="${escapeHtmlAttr(baseHref)}">\n${WEB_PROPERTY_BRIDGE_SCRIPT}`;

  const headMatch = /<head\b[^>]*>/i.exec(withoutBom);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${withoutBom.slice(0, insertAt)}\n${snippet}${withoutBom.slice(insertAt)}`;
  }

  const htmlMatch = /<html\b[^>]*>/i.exec(withoutBom);
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${withoutBom.slice(0, insertAt)}\n<head>\n${snippet}\n</head>${withoutBom.slice(insertAt)}`;
  }

  // Keep <!doctype html> on the first line when present so Chromium stays in standards mode.
  const doctypeMatch = /<!doctype\b[^>]*>/i.exec(withoutBom);
  if (doctypeMatch) {
    const insertAt = doctypeMatch.index + doctypeMatch[0].length;
    return `${withoutBom.slice(0, insertAt)}\n${snippet}${withoutBom.slice(insertAt)}`;
  }

  return `${snippet}\n${withoutBom}`;
}

async function createWebHtmlResponse(
  request: Request,
  wallpaper: WebWallpaper,
  resolvedFilePath: string,
): Promise<Response | null> {
  const metadata = await inspectMediaFile(resolvedFilePath);
  if (!metadata) {
    return null;
  }

  const rawHtml = await readFile(resolvedFilePath, 'utf8');
  const injectedHtml = injectWebHtmlHead(rawHtml, buildWebWallpaperBaseHref(wallpaper));
  const bodyBuffer = Buffer.from(injectedHtml, 'utf8');
  const cacheControl = 'no-cache';
  const etag = `W/"${bodyBuffer.byteLength}-${Math.trunc(metadata.mtimeMs)}-web1"`;

  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        'Cache-Control': cacheControl,
        ETag: etag,
      },
    });
  }

  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': String(bodyBuffer.byteLength),
    'Cache-Control': cacheControl,
    ETag: etag,
  });

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  return new Response(bodyBuffer, { status: 200, headers });
}

function buildSceneTexHeaders(tex: SceneTexInfo): Record<string, string> {
  const headers: Record<string, string> = {
    [TEX_KIND_HEADER]: tex.kind,
    [TEX_WIDTH_HEADER]: String(tex.width),
    [TEX_HEIGHT_HEADER]: String(tex.height),
    [TEX_IMAGE_WIDTH_HEADER]: String(tex.imageWidth),
    [TEX_IMAGE_HEIGHT_HEADER]: String(tex.imageHeight),
    [TEX_FLAGS_HEADER]: String(tex.flags),
  };

  if (tex.kind === 'texture') {
    headers[TEX_FORMAT_HEADER] = tex.format;
  }

  return headers;
}

async function serveSceneFile(
  request: Request,
  sceneReader: SceneReader,
  wallpaper: SceneWallpaper,
  targetPath: string,
): Promise<Response> {
  const content = await sceneReader.readFile(wallpaper.pkgFilePath, targetPath);
  if (!content) {
    throw new HTTPException(404, { message: 'Requested scene file not found in package.' });
  }

  const texHeaders = content.tex ? buildSceneTexHeaders(content.tex) : undefined;

  if (content.kind === 'pkg-slice') {
    const etag = `W/"${content.byteOffset}-${content.byteLength}-${Math.trunc(content.mtimeMs)}"`;
    return createFileSliceResponse(request, {
      filePath: content.pkgFilePath,
      byteOffset: content.byteOffset,
      byteLength: content.byteLength,
      mimeType: content.mimeType ?? getMediaMimeType(content.archivePath),
      etag,
      ...(texHeaders ? { extraHeaders: texHeaders } : {}),
    });
  }

  const cacheControl = 'no-cache';
  const etag = `W/"${content.bytes.byteLength}-${Math.trunc(content.mtimeMs)}-tex1"`;
  const headers = new Headers({
    'Content-Type': content.mimeType,
    'Content-Length': String(content.bytes.byteLength),
    'Cache-Control': cacheControl,
    ETag: etag,
    ...texHeaders,
  });

  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers });
  }

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  // tex-decoder always allocates plain ArrayBuffer-backed views (never SharedArrayBuffer).
  return new Response(content.bytes as Uint8Array<ArrayBuffer>, { status: 200, headers });
}

function decodePathSegments(rawPath: string): string {
  try {
    return rawPath
      .split('/')
      .map((segment) => decodeURIComponent(segment))
      .join('/');
  } catch {
    throw new HTTPException(400, { message: 'Malformed URL encoding in media asset path.' });
  }
}

async function serveWallpaperAsset(
  request: Request,
  context: RouteContext,
  sceneReader: SceneReader,
  wallpaperId: string,
  assetRequest: WallpaperAssetRequest,
): Promise<Response> {
  const wallpaper = await context.wallpapers.findWallpaperById(wallpaperId);
  if (!wallpaper) {
    throw new HTTPException(404, { message: `Wallpaper not found: ${wallpaperId}` });
  }

  if (wallpaper.mediaType === 'scene' && assetRequest.kind !== 'preview') {
    const targetPath =
      assetRequest.kind === 'main' ? wallpaper.sceneFile : assetRequest.relativePath;
    return serveSceneFile(request, sceneReader, wallpaper, targetPath);
  }

  const resolvedFilePath = resolveWallpaperAsset(wallpaper, assetRequest);
  if (!resolvedFilePath) {
    throw new HTTPException(404, { message: 'Requested wallpaper asset is unavailable.' });
  }

  const fileResponse =
    assetRequest.kind === 'main' && wallpaper.mediaType === 'web'
      ? await createWebHtmlResponse(request, wallpaper, resolvedFilePath)
      : await createDiskFileResponse(request, resolvedFilePath);
  if (!fileResponse) {
    throw new HTTPException(404, { message: 'Wallpaper asset file not found on disk.' });
  }

  return fileResponse;
}

// Handles GET / HEAD for /media/:id, /media/:id/preview, and /media/:id/files/*.
export function createMediaRoutes(context: RouteContext) {
  const sceneReader = createSceneReader();

  return new Hono()
    .get('/:id', (c) => {
      return serveWallpaperAsset(c.req.raw, context, sceneReader, c.req.param('id'), {
        kind: 'main',
      });
    })
    .get('/:id/preview', (c) => {
      return serveWallpaperAsset(c.req.raw, context, sceneReader, c.req.param('id'), {
        kind: 'preview',
      });
    })
    .get('/:id/files/*', (c) => {
      const marker = '/files/';
      const markerIndex = c.req.path.indexOf(marker);
      const rawRelativePath =
        markerIndex >= 0 ? c.req.path.slice(markerIndex + marker.length) : '';
      const relativePath = decodePathSegments(rawRelativePath);

      return serveWallpaperAsset(c.req.raw, context, sceneReader, c.req.param('id'), {
        kind: 'web-file',
        relativePath,
      });
    });
}
