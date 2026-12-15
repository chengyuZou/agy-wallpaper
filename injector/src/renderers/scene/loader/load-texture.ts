import type { LoadedTextureSource, SceneTexPixelFormat } from '../types';

const TEX_FLAG_CLAMP_UV = 0x02;

export function normalizeArchivePath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function buildSceneFileUrl(sceneBaseUrl: string, relativePath: string): string {
  const encoded = normalizeArchivePath(relativePath)
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${sceneBaseUrl}/files/${encoded}`;
}

export function resolveTextureArchivePath(rawTextureName: string): string {
  const normalized = normalizeArchivePath(rawTextureName);
  const withExt = normalized.toLowerCase().endsWith('.tex') ? normalized : `${normalized}.tex`;
  return withExt.toLowerCase().startsWith('materials/') ? withExt : `materials/${withExt}`;
}

function parseHeaderInt(headers: Headers, name: string, fallback: number): number {
  const value = Number.parseInt(headers.get(name) ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function createHiddenLoopVideo(videoUrl: string): HTMLVideoElement {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.autoplay = true;
  video.loop = true;
  // Embedded .tex video layers are visual textures; scene audio comes from separate sound tracks.
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;
  return video;
}

export async function fetchTextureSource(
  sceneBaseUrl: string,
  texturePath: string,
  outerSignal: AbortSignal,
): Promise<LoadedTextureSource | null> {
  const url = buildSceneFileUrl(sceneBaseUrl, texturePath);
  // Use a per-request controller so embedded MP4s can abort the fetch body immediately after headers arrive.
  const requestController = new AbortController();
  const forwardAbort = () => requestController.abort();
  outerSignal.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetch(url, { signal: requestController.signal });
    if (!response.ok) {
      return null;
    }

    const texKind = response.headers.get('X-Tex-Kind');
    const width = parseHeaderInt(response.headers, 'X-Tex-Width', 1);
    const height = parseHeaderInt(response.headers, 'X-Tex-Height', 1);
    const imageWidth = parseHeaderInt(response.headers, 'X-Tex-Image-Width', width);
    const imageHeight = parseHeaderInt(response.headers, 'X-Tex-Image-Height', height);
    const flags = Number.parseInt(response.headers.get('X-Tex-Flags') ?? '0', 10) || 0;
    const clampUv = (flags & TEX_FLAG_CLAMP_UV) !== 0;

    if (texKind === 'video') {
      // Never buffer multi-hundred-MB MP4s in JS RAM; cancel the fetch stream and let <video> stream via 206 Range.
      requestController.abort();
      void response.body?.cancel().catch(() => {});
      return {
        kind: 'video',
        width,
        height,
        imageWidth,
        imageHeight,
        clampUv,
        video: createHiddenLoopVideo(url),
      };
    }

    if (texKind === 'encoded-image') {
      const blob = await response.blob();
      if (outerSignal.aborted) {
        return null;
      }
      const bitmap = await createImageBitmap(blob);
      if (outerSignal.aborted) {
        bitmap.close();
        return null;
      }
      return {
        kind: 'bitmap',
        width: bitmap.width,
        height: bitmap.height,
        imageWidth: Math.min(imageWidth, bitmap.width),
        imageHeight: Math.min(imageHeight, bitmap.height),
        clampUv,
        bitmap,
      };
    }

    const format = (response.headers.get('X-Tex-Format') ?? '') as SceneTexPixelFormat;
    if (
      format !== 'rgba8888' &&
      format !== 'dxt5' &&
      format !== 'dxt3' &&
      format !== 'dxt1' &&
      format !== 'rg88' &&
      format !== 'r8'
    ) {
      return null;
    }

    const buffer = await response.arrayBuffer();
    if (outerSignal.aborted) {
      return null;
    }

    return {
      kind: 'texture',
      format,
      width,
      height,
      imageWidth,
      imageHeight,
      clampUv,
      bytes: new Uint8Array(buffer),
    };
  } catch {
    return null;
  } finally {
    outerSignal.removeEventListener('abort', forwardAbort);
  }
}

export function disposeLoadedTextureSources(
  textures: ReadonlyMap<string, LoadedTextureSource>,
): void {
  for (const source of textures.values()) {
    if (source.kind === 'bitmap') {
      source.bitmap.close();
    } else if (source.kind === 'video') {
      source.video.pause();
      source.video.removeAttribute('src');
      source.video.load();
    }
  }
}
