import type { WallpaperItemSettings } from '../../../../src/wallpapers/settings/types';
import type { WallpaperRenderer } from '../types';
import { loadScene } from './loader/load-scene';
import { disposeLoadedTextureSources } from './loader/load-texture';
import {
  computeCoverViewHalfSize,
  computeWorldTransform,
  resolveBoolBinding,
  resolveColorBinding,
  resolveNumberBinding,
} from './scene-math';
import type { ResolvedNodeTransform } from './scene-math';
import type {
  LoadedScene,
  SceneImageLayer,
  SceneLayerEffect,
  SceneSoundTrack,
  Vec3,
} from './types';
import { createWebGLSceneStage } from './webgl/stage';
import type { DrawLayerParams, FrameEffectState } from './webgl/stage';

const SCENE_READY_TIMEOUT_MS = 8000;
const VIDEO_LAYER_WAIT_MS = 3000;
const PARALLAX_SHIFT_FACTOR = 0.04;

interface MountedAudioTrack {
  readonly track: SceneSoundTrack;
  readonly audio: HTMLAudioElement;
  urlIndex: number;
}

// Pre-resolved per-layer draw snapshot rebuilt only when user properties change (transformsDirty).
interface CachedDrawLayer {
  readonly layer: SceneImageLayer;
  readonly worldMatrix: Float32Array;
  readonly alpha: number;
  readonly color: Vec3;
  readonly activeEffects: readonly SceneLayerEffect[];
}

function tryPlayMedia(media: HTMLMediaElement, allowMutedFallback: boolean): void {
  if (document.hidden) {
    return;
  }

  const playPromise = media.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    void playPromise.catch(() => {
      if (allowMutedFallback && !media.muted) {
        media.muted = true;
        void media.play().catch(() => {});
      }
    });
  }
}

function waitForFirstVideoFrames(scene: LoadedScene, signal: AbortSignal): Promise<void> {
  const videos: HTMLVideoElement[] = [];
  for (const source of scene.textures.values()) {
    if (source.kind === 'video') {
      videos.push(source.video);
    }
  }
  if (videos.length === 0) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let remaining = videos.length;
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };

    const onReady = () => {
      remaining -= 1;
      if (remaining <= 0) {
        finish();
      }
    };

    const timer = setTimeout(finish, VIDEO_LAYER_WAIT_MS);
    signal.addEventListener('abort', finish, { once: true });

    for (const video of videos) {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        onReady();
      } else {
        video.addEventListener('loadeddata', onReady, { once: true });
        video.addEventListener('error', onReady, { once: true });
      }
    }
  });
}

export function createSceneRenderer(
  sceneUrl: string,
  initialState: WallpaperItemSettings,
): WallpaperRenderer {
  const stage = createWebGLSceneStage();
  const element = stage ? stage.canvas : document.createElement('div');
  if (!stage) {
    element.className = 'agy-wallpaper-media';
  }

  const loadController = new AbortController();
  let currentSettings: WallpaperItemSettings = initialState;
  let scene: LoadedScene | null = null;
  let audioTracks: MountedAudioTrack[] = [];
  let destroyed = false;
  let rafId: number | null = null;
  let lastFrameTimeMs = 0;
  let effectTimeSec = 0;

  // Cached canvas CSS size maintained by ResizeObserver so renderFrame() never forces layout reflow.
  let viewportCssWidth = window.innerWidth;
  let viewportCssHeight = window.innerHeight;

  // Normalized mouse position in [-1, 1] for camera parallax and [0, 1] (top-left) for effect shaders.
  let targetMouseX = 0;
  let targetMouseY = 0;
  let currentMouseX = 0;
  let currentMouseY = 0;
  let pointerNormalizedX = 0.5;
  let pointerNormalizedY = 0.5;

  // Dirty-cached transform and layer visibility state; rebuilt only on scene load and update().
  let transformsDirty = true;
  let cachedDrawLayers: CachedDrawLayer[] = [];
  let cachedParallaxEnabled = false;
  let cachedParallaxAmount = 0.5;
  let cachedParallaxDelay = 0.1;
  let hasActiveCopyBackground = false;
  let hasActiveAnimatedEffects = false;
  let hasVideoTextures = false;

  // Reusable per-frame scratch objects to avoid steady-state GC churn at 60 FPS.
  const reusableViewCenter = { x: 0, y: 0 };
  const reusablePointer = { x: 0.5, y: 0.5 };
  const reusableParallax = { x: 0.5, y: 0.5 };
  const reusableEffectState = {
    timeSec: 0,
    pointerNormalized: reusablePointer,
    parallaxPosition: reusableParallax,
    properties: currentSettings.properties,
  };
  const reusableDrawParams: DrawLayerParams = {
    layerKind: 'image',
    copyBackground: false,
    textureKey: null,
    worldMatrix: new Float32Array(9),
    width: 1,
    height: 1,
    anchorOffset: { x: 0, y: 0 },
    viewCenter: reusableViewCenter,
    viewHalfSize: { x: 1, y: 1 },
    color: { x: 1, y: 1, z: 1 },
    alpha: 1,
    blendMode: 'translucent',
    activeEffects: [],
  };

  let settleReady!: (ready: boolean) => void;
  let readySettled = false;
  const ready = new Promise<boolean>((resolve) => {
    settleReady = (value: boolean) => {
      if (readySettled) {
        return;
      }
      readySettled = true;
      clearTimeout(readyTimeout);
      resolve(value);
    };
  });
  const readyTimeout = setTimeout(() => settleReady(false), SCENE_READY_TIMEOUT_MS);

  function rebuildCachedDrawLayers(): void {
    if (!scene) {
      cachedDrawLayers = [];
      hasActiveCopyBackground = false;
      hasActiveAnimatedEffects = false;
      transformsDirty = false;
      return;
    }

    const props = currentSettings.properties;
    cachedParallaxEnabled = resolveBoolBinding(scene.parallaxEnabled, props);
    cachedParallaxAmount = resolveNumberBinding(scene.parallaxAmount, props);
    cachedParallaxDelay = resolveNumberBinding(scene.parallaxDelay, props);

    const transformCache = new Map<number, ResolvedNodeTransform>();
    const nextLayers: CachedDrawLayer[] = [];
    let nextCopyBackground = false;
    let nextAnimatedEffects = false;

    for (const layer of scene.layers) {
      const world = computeWorldTransform(layer.nodeId, scene.nodesById, props, transformCache);
      if (!world || !world.visible) {
        continue;
      }

      const alpha = resolveNumberBinding(layer.alpha, props);
      if (alpha <= 0.001) {
        continue;
      }

      const activeEffects =
        layer.effects.length > 0
          ? layer.effects.filter((effect) => resolveBoolBinding(effect.visible, props))
          : [];

      if ((layer.layerKind === 'fullscreen' || layer.layerKind === 'compose') && activeEffects.length === 0) {
        continue;
      }

      if (layer.copyBackground) {
        nextCopyBackground = true;
      }
      if (!nextAnimatedEffects && activeEffects.some((effect) => effect.usesTimeOrPointer)) {
        nextAnimatedEffects = true;
      }

      nextLayers.push({
        layer,
        worldMatrix: world.matrix,
        alpha,
        color: resolveColorBinding(layer.color, props),
        activeEffects,
      });
    }

    cachedDrawLayers = nextLayers;
    hasActiveCopyBackground = nextCopyBackground;
    hasActiveAnimatedEffects = nextAnimatedEffects;
    transformsDirty = false;
  }

  function syncAudioTracks(): void {
    if (!scene) {
      return;
    }

    const transformCache = new Map<number, ResolvedNodeTransform>();
    for (const mounted of audioTracks) {
      const nodeTransform = computeWorldTransform(
        mounted.track.nodeId,
        scene.nodesById,
        currentSettings.properties,
        transformCache,
      );
      const isVisible = nodeTransform ? nodeTransform.visible : true;
      const effectiveVolume = Math.min(1, Math.max(0, currentSettings.volume * mounted.track.volume));
      mounted.audio.volume = effectiveVolume;
      mounted.audio.muted = currentSettings.muted || !isVisible;

      if (document.hidden || mounted.audio.muted || effectiveVolume <= 0) {
        mounted.audio.pause();
      } else if (mounted.audio.paused) {
        tryPlayMedia(mounted.audio, false);
      }
    }
  }

  function syncVideoTexturesPlayback(): void {
    if (!scene) {
      return;
    }
    for (const source of scene.textures.values()) {
      if (source.kind !== 'video') {
        continue;
      }
      if (document.hidden) {
        source.video.pause();
      } else if (source.video.paused) {
        tryPlayMedia(source.video, true);
      }
    }
  }

  function isAnimationLoopNeeded(): boolean {
    if (!scene) {
      return false;
    }
    if (transformsDirty) {
      rebuildCachedDrawLayers();
    }
    return hasVideoTextures || cachedParallaxEnabled || hasActiveAnimatedEffects;
  }

  function renderFrame(nowMs: number): void {
    if (destroyed || !stage || !scene) {
      return;
    }

    if (transformsDirty) {
      rebuildCachedDrawLayers();
    }

    const dtSec = lastFrameTimeMs > 0 ? Math.min(0.1, (nowMs - lastFrameTimeMs) / 1000) : 1 / 60;
    lastFrameTimeMs = nowMs;
    effectTimeSec += dtSec;

    if (cachedParallaxEnabled) {
      const smoothRate = Math.min(1, dtSec / Math.max(0.02, cachedParallaxDelay));
      currentMouseX += (targetMouseX - currentMouseX) * smoothRate;
      currentMouseY += (targetMouseY - currentMouseY) * smoothRate;
    } else {
      currentMouseX = 0;
      currentMouseY = 0;
    }

    const cssWidth = viewportCssWidth > 0 ? viewportCssWidth : window.innerWidth;
    const cssHeight = viewportCssHeight > 0 ? viewportCssHeight : window.innerHeight;
    stage.resize(cssWidth, cssHeight);

    const parallaxShiftX = cachedParallaxEnabled
      ? currentMouseX * scene.orthoWidth * PARALLAX_SHIFT_FACTOR * cachedParallaxAmount
      : 0;
    const parallaxShiftY = cachedParallaxEnabled
      ? currentMouseY * scene.orthoHeight * PARALLAX_SHIFT_FACTOR * cachedParallaxAmount
      : 0;
    const parallaxZoom = cachedParallaxEnabled
      ? 1 + 2 * PARALLAX_SHIFT_FACTOR * Math.abs(cachedParallaxAmount)
      : 1;

    const viewHalfSize = computeCoverViewHalfSize(
      scene.orthoWidth,
      scene.orthoHeight,
      cssWidth,
      cssHeight,
      scene.zoom * parallaxZoom,
    );
    const baseViewCenterX = scene.orthoWidth * 0.5;
    const baseViewCenterY = scene.orthoHeight * 0.5;

    reusablePointer.x = pointerNormalizedX;
    reusablePointer.y = pointerNormalizedY;
    reusableParallax.x = 0.5 + currentMouseX * 0.5 * PARALLAX_SHIFT_FACTOR * cachedParallaxAmount;
    reusableParallax.y = 0.5 - currentMouseY * 0.5 * PARALLAX_SHIFT_FACTOR * cachedParallaxAmount;
    reusableEffectState.timeSec = effectTimeSec;
    reusableEffectState.properties = currentSettings.properties;

    stage.beginFrame(scene.clearColor, hasActiveCopyBackground, reusableEffectState);

    reusableDrawParams.viewHalfSize = viewHalfSize;
    for (const cached of cachedDrawLayers) {
      const { layer } = cached;
      reusableViewCenter.x = baseViewCenterX + parallaxShiftX * layer.parallaxDepth.x;
      reusableViewCenter.y = baseViewCenterY + parallaxShiftY * layer.parallaxDepth.y;

      reusableDrawParams.layerKind = layer.layerKind;
      reusableDrawParams.copyBackground = layer.copyBackground;
      reusableDrawParams.textureKey = layer.textureKey;
      reusableDrawParams.worldMatrix = cached.worldMatrix;
      reusableDrawParams.width = layer.width;
      reusableDrawParams.height = layer.height;
      reusableDrawParams.anchorOffset = layer.anchorOffset;
      reusableDrawParams.color = cached.color;
      reusableDrawParams.alpha = cached.alpha;
      reusableDrawParams.blendMode = layer.blendMode;
      reusableDrawParams.activeEffects = cached.activeEffects;

      stage.drawLayer(reusableDrawParams);
    }

    stage.endFrame();
  }

  function scheduleNextFrame(): void {
    if (destroyed || document.hidden || rafId !== null || !isAnimationLoopNeeded()) {
      return;
    }
    rafId = window.requestAnimationFrame((nowMs) => {
      rafId = null;
      renderFrame(nowMs);
      scheduleNextFrame();
    });
  }

  const handleMouseMove = (event: MouseEvent) => {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    pointerNormalizedX = Math.min(1, Math.max(0, event.clientX / width));
    pointerNormalizedY = Math.min(1, Math.max(0, event.clientY / height));
    targetMouseX = pointerNormalizedX * 2 - 1;
    // Flip Y so moving the pointer upward shifts +Y in scene orthographic coordinates.
    targetMouseY = 1 - pointerNormalizedY * 2;
  };

  const handleVisibilityChange = () => {
    if (destroyed) {
      return;
    }

    if (document.hidden) {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastFrameTimeMs = 0;
    } else {
      scheduleNextFrame();
    }

    syncVideoTexturesPlayback();
    syncAudioTracks();
  };

  const resizeObserver =
    stage && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          const entry = entries[0];
          if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
            viewportCssWidth = entry.contentRect.width;
            viewportCssHeight = entry.contentRect.height;
          }
          if (!destroyed && scene && !document.hidden) {
            renderFrame(performance.now());
          }
        })
      : null;

  if (stage) {
    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    resizeObserver?.observe(stage.canvas);

    void (async () => {
      const loaded = await loadScene(sceneUrl, loadController.signal);
      if (destroyed || !loaded) {
        if (loaded) {
          disposeLoadedTextureSources(loaded.textures);
        }
        settleReady(false);
        return;
      }

      scene = loaded;
      transformsDirty = true;
      hasVideoTextures = Array.from(loaded.textures.values()).some(
        (source) => source.kind === 'video',
      );
      stage.uploadTextures(loaded.textures);
      syncVideoTexturesPlayback();

      // Mount scene audio tracks (supporting multi-clip playlist rotation).
      audioTracks = loaded.sounds.map((track) => {
        const audio = document.createElement('audio');
        audio.preload = 'auto';
        audio.loop = track.loop && track.urls.length === 1;
        audio.src = track.urls[0]!;
        const mounted: MountedAudioTrack = { track, audio, urlIndex: 0 };
        if (track.urls.length > 1) {
          audio.addEventListener('ended', () => {
            if (destroyed) {
              return;
            }
            mounted.urlIndex = (mounted.urlIndex + 1) % track.urls.length;
            if (mounted.urlIndex === 0 && !track.loop) {
              return;
            }
            audio.src = track.urls[mounted.urlIndex]!;
            syncAudioTracks();
          });
        }
        return mounted;
      });
      syncAudioTracks();

      await waitForFirstVideoFrames(loaded, loadController.signal);
      if (destroyed) {
        return;
      }

      if (stage.canvas.clientWidth > 0 && stage.canvas.clientHeight > 0) {
        viewportCssWidth = stage.canvas.clientWidth;
        viewportCssHeight = stage.canvas.clientHeight;
      }

      renderFrame(performance.now());
      settleReady(true);
      scheduleNextFrame();
    })();
  } else {
    settleReady(false);
  }

  return {
    element,
    ready,
    update(nextState: WallpaperItemSettings) {
      if (destroyed) {
        return;
      }
      currentSettings = nextState;
      transformsDirty = true;
      syncAudioTracks();
      if (scene && !document.hidden) {
        renderFrame(performance.now());
        if (isAnimationLoopNeeded()) {
          scheduleNextFrame();
        } else if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
      }
    },
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      loadController.abort();
      settleReady(false);

      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }

      window.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      resizeObserver?.disconnect();

      for (const mounted of audioTracks) {
        mounted.audio.pause();
        mounted.audio.removeAttribute('src');
        mounted.audio.load();
      }
      audioTracks = [];

      if (scene) {
        disposeLoadedTextureSources(scene.textures);
        scene = null;
      }

      stage?.dispose();
      element.remove();
    },
  };
}
