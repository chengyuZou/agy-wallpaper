import {
  parseBoolBinding,
  parseColorBinding,
  parseNumberBinding,
  parseVec2,
  parseVec3,
  parseVec3Binding,
} from './scene-math';
import type {
  LoadedScene,
  LoadedTextureSource,
  SceneBlendMode,
  SceneImageLayer,
  SceneSoundTrack,
  SceneTexPixelFormat,
  SceneTransformNode,
  Vec2,
} from './types';

const TEX_FLAG_CLAMP_UV = 0x02;
const DEFAULT_ORTHO_WIDTH = 1920;
const DEFAULT_ORTHO_HEIGHT = 1080;

interface RawSceneObject {
  readonly id?: unknown;
  readonly parent?: unknown;
  readonly image?: unknown;
  readonly sound?: unknown;
  readonly origin?: unknown;
  readonly scale?: unknown;
  readonly angles?: unknown;
  readonly size?: unknown;
  readonly alignment?: unknown;
  readonly parallaxDepth?: unknown;
  readonly visible?: unknown;
  readonly alpha?: unknown;
  readonly color?: unknown;
  readonly colorBlendMode?: unknown;
  readonly volume?: unknown;
  readonly playbackmode?: unknown;
}

interface RawSceneJson {
  readonly general?: {
    readonly orthogonalprojection?: {
      readonly width?: unknown;
      readonly height?: unknown;
    };
    readonly zoom?: unknown;
    readonly clearcolor?: unknown;
    readonly cameraparallax?: unknown;
    readonly cameraparallaxamount?: unknown;
    readonly cameraparallaxdelay?: unknown;
  };
  readonly objects?: unknown;
}

interface RawModelJson {
  readonly material?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
}

interface RawMaterialPass {
  readonly blending?: unknown;
  readonly textures?: unknown;
}

interface RawMaterialJson {
  readonly passes?: unknown;
}

function parseAnchorOffset(rawAlignment: unknown): Vec2 {
  const alignment = typeof rawAlignment === 'string' ? rawAlignment.trim().toLowerCase() : 'center';
  let x = 0;
  let y = 0;
  if (alignment.includes('left')) {
    x = 0.5;
  } else if (alignment.includes('right')) {
    x = -0.5;
  }
  if (alignment.includes('top')) {
    y = -0.5;
  } else if (alignment.includes('bottom')) {
    y = 0.5;
  }
  return { x, y };
}

function resolveBlendMode(rawBlending: unknown, rawColorBlendMode: unknown): SceneBlendMode {
  const blending = typeof rawBlending === 'string' ? rawBlending.trim().toLowerCase() : '';
  if (blending === 'additive') {
    return 'additive';
  }
  if (blending === 'normal') {
    return 'opaque';
  }

  if (typeof rawColorBlendMode === 'number') {
    if (rawColorBlendMode === 9) {
      return 'additive';
    }
    if (rawColorBlendMode === 6) {
      return 'screen';
    }
    if (rawColorBlendMode === 2) {
      return 'multiply';
    }
  }

  return 'translucent';
}

function normalizeArchivePath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

function buildSceneFileUrl(sceneBaseUrl: string, relativePath: string): string {
  const encoded = normalizeArchivePath(relativePath)
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${sceneBaseUrl}/files/${encoded}`;
}

function resolveTextureArchivePath(rawTextureName: string): string {
  const normalized = normalizeArchivePath(rawTextureName);
  const withExt = normalized.toLowerCase().endsWith('.tex') ? normalized : `${normalized}.tex`;
  return withExt.toLowerCase().startsWith('materials/') ? withExt : `materials/${withExt}`;
}

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T | null> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    return null;
  }

  const rawText = await response.text();
  return JSON.parse(rawText.replace(/^\uFEFF/, '')) as T;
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

async function fetchTextureSource(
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

// Loads scene.json and resolves all image layers (model -> material -> .tex) and sound tracks.
export async function loadScene(
  sceneUrl: string,
  signal: AbortSignal,
): Promise<LoadedScene | null> {
  const sceneBaseUrl = sceneUrl.replace(/\/+$/, '');
  const rawScene = await fetchJson<RawSceneJson>(sceneBaseUrl, signal);
  if (!rawScene || signal.aborted) {
    return null;
  }

  const general = rawScene.general ?? {};
  const orthoWidth =
    typeof general.orthogonalprojection?.width === 'number' &&
    general.orthogonalprojection.width > 0
      ? general.orthogonalprojection.width
      : DEFAULT_ORTHO_WIDTH;
  const orthoHeight =
    typeof general.orthogonalprojection?.height === 'number' &&
    general.orthogonalprojection.height > 0
      ? general.orthogonalprojection.height
      : DEFAULT_ORTHO_HEIGHT;

  const zoom =
    typeof general.zoom === 'number' && Number.isFinite(general.zoom) && general.zoom > 0
      ? general.zoom
      : 1;
  const clearColor = parseVec3(general.clearcolor, { x: 0, y: 0, z: 0 });
  const parallaxEnabled = parseBoolBinding(general.cameraparallax, false);
  const parallaxAmount = parseNumberBinding(general.cameraparallaxamount, 0.5);
  const parallaxDelay = parseNumberBinding(general.cameraparallaxdelay, 0.1);

  const rawObjects = Array.isArray(rawScene.objects) ? (rawScene.objects as RawSceneObject[]) : [];
  const nodesById = new Map<number, SceneTransformNode>();
  const sounds: SceneSoundTrack[] = [];
  const imageCandidates: Array<{ readonly nodeId: number; readonly raw: RawSceneObject }> = [];

  for (let index = 0; index < rawObjects.length; index++) {
    const rawObj = rawObjects[index];
    if (!rawObj || typeof rawObj !== 'object') {
      continue;
    }

    const nodeId = typeof rawObj.id === 'number' && Number.isFinite(rawObj.id) ? rawObj.id : -(index + 1);
    const parentId =
      typeof rawObj.parent === 'number' && Number.isFinite(rawObj.parent) ? rawObj.parent : null;

    nodesById.set(nodeId, {
      id: nodeId,
      parentId,
      origin: parseVec3Binding(rawObj.origin, { x: 0, y: 0, z: 0 }),
      scale: parseVec3Binding(rawObj.scale, { x: 1, y: 1, z: 1 }),
      angles: parseVec3Binding(rawObj.angles, { x: 0, y: 0, z: 0 }),
      visible: parseBoolBinding(rawObj.visible, true),
    });

    if (typeof rawObj.image === 'string' && rawObj.image.trim().length > 0) {
      imageCandidates.push({ nodeId, raw: rawObj });
    }

    if (Array.isArray(rawObj.sound) && rawObj.sound.length > 0) {
      const urls = rawObj.sound
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((soundPath) => buildSceneFileUrl(sceneBaseUrl, soundPath));
      if (urls.length > 0) {
        const volume =
          typeof rawObj.volume === 'number' && Number.isFinite(rawObj.volume)
            ? Math.min(1, Math.max(0, rawObj.volume))
            : 1;
        const loop = rawObj.playbackmode !== 'single';
        sounds.push({ nodeId, urls, volume, loop });
      }
    }
  }

  // Deduplicate repeated model, material, and .tex fetches within the same scene.
  const modelCache = new Map<string, Promise<RawModelJson | null>>();
  const materialCache = new Map<string, Promise<RawMaterialJson | null>>();
  const texturePromiseCache = new Map<string, Promise<LoadedTextureSource | null>>();
  const loadedTextures = new Map<string, LoadedTextureSource>();

  const loadModel = (modelPath: string): Promise<RawModelJson | null> => {
    const key = normalizeArchivePath(modelPath).toLowerCase();
    let pending = modelCache.get(key);
    if (!pending) {
      pending = fetchJson<RawModelJson>(buildSceneFileUrl(sceneBaseUrl, modelPath), signal).catch(
        () => null,
      );
      modelCache.set(key, pending);
    }
    return pending;
  };

  const loadMaterial = (materialPath: string): Promise<RawMaterialJson | null> => {
    const key = normalizeArchivePath(materialPath).toLowerCase();
    let pending = materialCache.get(key);
    if (!pending) {
      pending = fetchJson<RawMaterialJson>(
        buildSceneFileUrl(sceneBaseUrl, materialPath),
        signal,
      ).catch(() => null);
      materialCache.set(key, pending);
    }
    return pending;
  };

  const loadTexture = (texturePath: string): Promise<LoadedTextureSource | null> => {
    const key = normalizeArchivePath(texturePath).toLowerCase();
    let pending = texturePromiseCache.get(key);
    if (!pending) {
      pending = fetchTextureSource(sceneBaseUrl, texturePath, signal).then((source) => {
        if (source) {
          loadedTextures.set(key, source);
        }
        return source;
      });
      texturePromiseCache.set(key, pending);
    }
    return pending;
  };

  const resolvedLayers = await Promise.all(
    imageCandidates.map(async ({ nodeId, raw }): Promise<SceneImageLayer | null> => {
      const model = await loadModel(raw.image as string);
      if (!model || typeof model.material !== 'string' || signal.aborted) {
        return null;
      }

      const material = await loadMaterial(model.material);
      if (!material || !Array.isArray(material.passes) || signal.aborted) {
        return null;
      }

      const firstPass = material.passes[0] as RawMaterialPass | undefined;
      const firstTextureName =
        firstPass && Array.isArray(firstPass.textures) && typeof firstPass.textures[0] === 'string'
          ? firstPass.textures[0]
          : null;
      if (!firstTextureName) {
        return null;
      }

      const texturePath = resolveTextureArchivePath(firstTextureName);
      const textureKey = normalizeArchivePath(texturePath).toLowerCase();
      const textureSource = await loadTexture(texturePath);
      if (!textureSource || signal.aborted) {
        return null;
      }

      const fallbackSize: Vec2 = {
        x:
          typeof model.width === 'number' && model.width > 0
            ? model.width
            : textureSource.imageWidth,
        y:
          typeof model.height === 'number' && model.height > 0
            ? model.height
            : textureSource.imageHeight,
      };
      const size = parseVec2(raw.size, fallbackSize);

      return {
        nodeId,
        width: size.x,
        height: size.y,
        anchorOffset: parseAnchorOffset(raw.alignment),
        parallaxDepth: parseVec2(raw.parallaxDepth, { x: 1, y: 1 }),
        alpha: parseNumberBinding(raw.alpha, 1),
        color: parseColorBinding(raw.color, { x: 1, y: 1, z: 1 }),
        blendMode: resolveBlendMode(firstPass?.blending, raw.colorBlendMode),
        textureKey,
      };
    }),
  );

  if (signal.aborted) {
    disposeLoadedTextureSources(loadedTextures);
    return null;
  }

  const layers = resolvedLayers.filter((layer): layer is SceneImageLayer => layer !== null);

  return {
    orthoWidth,
    orthoHeight,
    zoom,
    clearColor,
    parallaxEnabled,
    parallaxAmount,
    parallaxDelay,
    nodesById,
    layers,
    textures: loadedTextures,
    sounds,
  };
}
