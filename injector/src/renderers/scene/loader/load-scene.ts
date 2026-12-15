import {
  parseBoolBinding,
  parseColorBinding,
  parseNumberBinding,
  parseUniformValueBinding,
  parseVec2,
  parseVec3,
  parseVec3Binding,
} from '../scene-math';
import type {
  LoadedScene,
  LoadedTextureSource,
  SceneBlendMode,
  SceneEffectFboSpec,
  SceneEffectPass,
  SceneEffectPassBind,
  SceneImageLayer,
  SceneLayerEffect,
  ScenePropertyBinding,
  SceneSoundTrack,
  SceneTransformNode,
  Vec2,
} from '../types';
import {
  buildSceneFileUrl,
  disposeLoadedTextureSources,
  fetchTextureSource,
  normalizeArchivePath,
  resolveTextureArchivePath,
} from './load-texture';

const DEFAULT_ORTHO_WIDTH = 1920;
const DEFAULT_ORTHO_HEIGHT = 1080;

const FULLSCREEN_LAYER_MODEL = 'models/util/fullscreenlayer.json';
const COMPOSE_LAYER_MODEL = 'models/util/composelayer.json';

const BUILTIN_VIRTUAL_TEXTURES = new Set<string>([
  'util/white',
  'util/black',
  'util/noflow',
  'util/noise',
  'util/clouds_256',
  'previous',
]);

interface RawSceneObjectEffectPass {
  readonly combos?: unknown;
  readonly constantshadervalues?: unknown;
  readonly textures?: unknown;
}

interface RawSceneObjectEffect {
  readonly file?: unknown;
  readonly visible?: unknown;
  readonly passes?: unknown;
}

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
  readonly copybackground?: unknown;
  readonly effects?: unknown;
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
  readonly shader?: unknown;
  readonly blending?: unknown;
  readonly combos?: unknown;
  readonly constantshadervalues?: unknown;
  readonly textures?: unknown;
}

interface RawMaterialJson {
  readonly passes?: unknown;
}

interface RawEffectPassBind {
  readonly name?: unknown;
  readonly index?: unknown;
}

interface RawEffectPass {
  readonly command?: unknown;
  readonly source?: unknown;
  readonly material?: unknown;
  readonly target?: unknown;
  readonly bind?: unknown;
}

interface RawEffectFbo {
  readonly name?: unknown;
  readonly scale?: unknown;
}

interface RawEffectJson {
  readonly passes?: unknown;
  readonly fbos?: unknown;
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

function mergeCombos(
  baseCombos: unknown,
  overrideCombos: unknown,
): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const source of [baseCombos, overrideCombos]) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      continue;
    }
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        merged[key] = Math.trunc(value);
      }
    }
  }
  return merged;
}

function mergeConstantValues(
  baseValues: unknown,
  overrideValues: unknown,
): Record<string, ScenePropertyBinding<number | string>> {
  const merged: Record<string, ScenePropertyBinding<number | string>> = {};
  for (const source of [baseValues, overrideValues]) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      continue;
    }
    for (const [key, rawValue] of Object.entries(source as Record<string, unknown>)) {
      const parsed = parseUniformValueBinding(rawValue);
      if (parsed) {
        merged[key] = parsed;
        const lowerKey = key.toLowerCase();
        if (lowerKey !== key) {
          merged[lowerKey] = parsed;
        }
      }
    }
  }
  return merged;
}

function isVirtualOrBuiltinTexture(rawName: string): boolean {
  const normalized = rawName.trim().replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  return BUILTIN_VIRTUAL_TEXTURES.has(normalized) || normalized.startsWith('_rt_');
}

function normalizeShaderKey(rawShader: string): string {
  return normalizeArchivePath(rawShader)
    .replace(/^shaders\//i, '')
    .replace(/\.(vert|frag)$/i, '');
}

async function fetchText(url: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    return null;
  }
  const rawText = await response.text();
  return rawText.replace(/^\uFEFF/, '');
}

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T | null> {
  const rawText = await fetchText(url, signal);
  if (rawText === null) {
    return null;
  }
  return JSON.parse(rawText) as T;
}

// Loads scene.json and resolves all renderable layers (image/fullscreen/compose), effects, textures, and sounds.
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
  const layerCandidates: Array<{ readonly nodeId: number; readonly raw: RawSceneObject }> = [];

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
      layerCandidates.push({ nodeId, raw: rawObj });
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

  // Deduplicate repeated model, material, effect, shader, and .tex fetches within the same scene.
  const modelCache = new Map<string, Promise<RawModelJson | null>>();
  const materialCache = new Map<string, Promise<RawMaterialJson | null>>();
  const effectJsonCache = new Map<string, Promise<RawEffectJson | null>>();
  const shaderTextCache = new Map<string, Promise<string | null>>();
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

  const loadEffectJson = (effectPath: string): Promise<RawEffectJson | null> => {
    const key = normalizeArchivePath(effectPath).toLowerCase();
    let pending = effectJsonCache.get(key);
    if (!pending) {
      pending = fetchJson<RawEffectJson>(
        buildSceneFileUrl(sceneBaseUrl, effectPath),
        signal,
      ).catch(() => null);
      effectJsonCache.set(key, pending);
    }
    return pending;
  };

  const loadShaderText = (shaderFilePath: string): Promise<string | null> => {
    const key = normalizeArchivePath(shaderFilePath).toLowerCase();
    let pending = shaderTextCache.get(key);
    if (!pending) {
      pending = fetchText(buildSceneFileUrl(sceneBaseUrl, shaderFilePath), signal).catch(() => null);
      shaderTextCache.set(key, pending);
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

  const loadLayerEffects = async (
    nodeId: number,
    rawEffects: unknown,
  ): Promise<SceneLayerEffect[]> => {
    if (!Array.isArray(rawEffects) || rawEffects.length === 0) {
      return [];
    }

    const loadedEffects = await Promise.all(
      (rawEffects as RawSceneObjectEffect[]).map(
        async (rawEffect, effectIndex): Promise<SceneLayerEffect | null> => {
          if (!rawEffect || typeof rawEffect !== 'object' || typeof rawEffect.file !== 'string') {
            return null;
          }

          const effectJson = await loadEffectJson(rawEffect.file);
          if (!effectJson || !Array.isArray(effectJson.passes) || signal.aborted) {
            return null;
          }

          const fbos: SceneEffectFboSpec[] = [];
          if (Array.isArray(effectJson.fbos)) {
            for (const rawFbo of effectJson.fbos as RawEffectFbo[]) {
              if (rawFbo && typeof rawFbo.name === 'string' && rawFbo.name.trim().length > 0) {
                const scale =
                  typeof rawFbo.scale === 'number' && Number.isFinite(rawFbo.scale) && rawFbo.scale > 0
                    ? rawFbo.scale
                    : 1;
                fbos.push({ name: rawFbo.name.trim(), scale });
              }
            }
          }

          const objPasses = Array.isArray(rawEffect.passes)
            ? (rawEffect.passes as RawSceneObjectEffectPass[])
            : [];
          const effectPasses = effectJson.passes as RawEffectPass[];

          // Pair objEffect.passes overrides only with material passes; command passes (e.g. "copy")
          // do not occupy a slot in scene.json's effect.passes array.
          let materialPassCursor = 0;
          const passDescriptors = effectPasses.map((effectPass) => {
            const isCommandPass = typeof effectPass?.command === 'string';
            const objPass = isCommandPass ? undefined : objPasses[materialPassCursor++];
            return { effectPass, objPass };
          });

          const resolvedPasses = await Promise.all(
            passDescriptors.map(async ({ effectPass, objPass }): Promise<SceneEffectPass | null> => {
              if (!effectPass) {
                return null;
              }

              if (
                effectPass.command === 'copy' &&
                typeof effectPass.source === 'string' &&
                typeof effectPass.target === 'string'
              ) {
                return {
                  kind: 'copy',
                  sourceFbo: effectPass.source.trim(),
                  targetFbo: effectPass.target.trim(),
                };
              }

              if (typeof effectPass.material !== 'string') {
                return null;
              }

              const material = await loadMaterial(effectPass.material);
              const materialPass = Array.isArray(material?.passes)
                ? (material.passes[0] as RawMaterialPass | undefined)
                : undefined;
              if (!materialPass || typeof materialPass.shader !== 'string' || signal.aborted) {
                return null;
              }

              const shaderKey = normalizeShaderKey(materialPass.shader);
              const [vertexSource, fragmentSource] = await Promise.all([
                loadShaderText(`shaders/${shaderKey}.vert`),
                loadShaderText(`shaders/${shaderKey}.frag`),
              ]);
              if (!vertexSource || !fragmentSource || signal.aborted) {
                return null;
              }

              const combos = mergeCombos(materialPass.combos, objPass?.combos);
              const constantValues = mergeConstantValues(
                materialPass.constantshadervalues,
                objPass?.constantshadervalues,
              );

              const matTextures = Array.isArray(materialPass.textures) ? materialPass.textures : [];
              const objTextures = Array.isArray(objPass?.textures) ? objPass.textures : [];
              const slotCount = Math.max(matTextures.length, objTextures.length);
              const resolvedTextures = await Promise.all(
                Array.from({ length: slotCount }, async (_, slotIndex): Promise<string | null> => {
                  const objTex = objTextures[slotIndex];
                  const matTex = matTextures[slotIndex];
                  const chosen =
                    typeof objTex === 'string' && objTex.trim().length > 0
                      ? objTex.trim()
                      : typeof matTex === 'string' && matTex.trim().length > 0
                        ? matTex.trim()
                        : null;
                  if (!chosen) {
                    return null;
                  }
                  if (isVirtualOrBuiltinTexture(chosen)) {
                    const normalized = chosen.replace(/\\/g, '/').replace(/^\/+/, '');
                    return normalized.startsWith('_rt_') || normalized.startsWith('_RT_')
                      ? normalized
                      : normalized.toLowerCase();
                  }

                  const texPath = resolveTextureArchivePath(chosen);
                  const texKey = normalizeArchivePath(texPath).toLowerCase();
                  const source = await loadTexture(texPath);
                  return source ? texKey : null;
                }),
              );

              const binds: SceneEffectPassBind[] = [];
              if (Array.isArray(effectPass.bind)) {
                for (const rawBind of effectPass.bind as RawEffectPassBind[]) {
                  if (
                    rawBind &&
                    typeof rawBind.name === 'string' &&
                    typeof rawBind.index === 'number' &&
                    Number.isFinite(rawBind.index)
                  ) {
                    binds.push({
                      name: rawBind.name.trim(),
                      index: Math.trunc(rawBind.index),
                    });
                  }
                }
              }

              const targetFbo =
                typeof effectPass.target === 'string' && effectPass.target.trim().length > 0
                  ? effectPass.target.trim()
                  : null;

              return {
                kind: 'shader',
                shaderKey,
                vertexSource,
                fragmentSource,
                combos,
                textures: resolvedTextures,
                targetFbo,
                binds,
                constantValues,
              };
            }),
          );

          const validPasses = resolvedPasses.filter((p): p is SceneEffectPass => p !== null);
          if (validPasses.length === 0) {
            return null;
          }

          const usesTimeOrPointer = validPasses.some(
            (pass) =>
              pass.kind === 'shader' &&
              /\bg_(?:Time|PointerPosition)\b/.test(`${pass.vertexSource}\n${pass.fragmentSource}`),
          );

          return {
            scopeKey: `${nodeId}:${effectIndex}`,
            visible: parseBoolBinding(rawEffect.visible, true),
            fbos,
            passes: validPasses,
            usesTimeOrPointer,
          };
        },
      ),
    );

    return loadedEffects.filter((effect): effect is SceneLayerEffect => effect !== null);
  };

  const resolvedLayers = await Promise.all(
    layerCandidates.map(async ({ nodeId, raw }): Promise<SceneImageLayer | null> => {
      const normalizedModelPath = normalizeArchivePath(raw.image as string).toLowerCase();

      // Built-in fullscreen post-process layer (not stored inside scene.pkg).
      if (normalizedModelPath === FULLSCREEN_LAYER_MODEL) {
        const effects = await loadLayerEffects(nodeId, raw.effects);
        if (effects.length === 0 || signal.aborted) {
          return null;
        }
        return {
          nodeId,
          layerKind: 'fullscreen',
          copyBackground: true,
          width: orthoWidth,
          height: orthoHeight,
          anchorOffset: { x: 0, y: 0 },
          parallaxDepth: { x: 0, y: 0 },
          alpha: parseNumberBinding(raw.alpha, 1),
          color: parseColorBinding(raw.color, { x: 1, y: 1, z: 1 }),
          blendMode: 'opaque',
          textureKey: null,
          effects,
        };
      }

      // Built-in compose layer (solid white or copybackground region with effect chain).
      if (normalizedModelPath === COMPOSE_LAYER_MODEL) {
        const effects = await loadLayerEffects(nodeId, raw.effects);
        if (effects.length === 0 || signal.aborted) {
          return null;
        }
        const size = parseVec2(raw.size, { x: orthoWidth, y: orthoHeight });
        return {
          nodeId,
          layerKind: 'compose',
          copyBackground: raw.copybackground === true,
          width: size.x,
          height: size.y,
          anchorOffset: parseAnchorOffset(raw.alignment),
          parallaxDepth: parseVec2(raw.parallaxDepth, { x: 1, y: 1 }),
          alpha: parseNumberBinding(raw.alpha, 1),
          color: parseColorBinding(raw.color, { x: 1, y: 1, z: 1 }),
          blendMode: resolveBlendMode(undefined, raw.colorBlendMode),
          textureKey: null,
          effects,
        };
      }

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
      const [textureSource, effects] = await Promise.all([
        loadTexture(texturePath),
        loadLayerEffects(nodeId, raw.effects),
      ]);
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
        layerKind: 'image',
        copyBackground: false,
        width: size.x,
        height: size.y,
        anchorOffset: parseAnchorOffset(raw.alignment),
        parallaxDepth: parseVec2(raw.parallaxDepth, { x: 1, y: 1 }),
        alpha: parseNumberBinding(raw.alpha, 1),
        color: parseColorBinding(raw.color, { x: 1, y: 1, z: 1 }),
        blendMode: resolveBlendMode(firstPass?.blending, raw.colorBlendMode),
        textureKey,
        effects,
      };
    }),
  );

  if (signal.aborted) {
    disposeLoadedTextureSources(loadedTextures);
    return null;
  }

  const layers = resolvedLayers.filter((layer): layer is SceneImageLayer => layer !== null);
  const hasCopyBackground = layers.some((layer) => layer.copyBackground);
  const hasAnimatedEffects = layers.some((layer) =>
    layer.effects.some((effect) => effect.usesTimeOrPointer),
  );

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
    hasCopyBackground,
    hasAnimatedEffects,
  };
}
