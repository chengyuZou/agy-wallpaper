import type {
  ScenePropertyBinding,
  SceneTransformNode,
  Vec2,
  Vec3,
} from './scene-math';

export type {
  ResolvedNodeTransform,
  ScenePropertyBinding,
  SceneTransformNode,
  SceneUserProperties,
  Vec2,
  Vec3,
} from './scene-math';

export type SceneTexPixelFormat = 'rgba8888' | 'dxt5' | 'dxt3' | 'dxt1' | 'rg88' | 'r8';

export type SceneBlendMode = 'translucent' | 'additive' | 'screen' | 'multiply' | 'opaque';

export type SceneLayerKind = 'image' | 'fullscreen' | 'compose';

export interface LoadedStaticTextureSource {
  readonly kind: 'texture';
  readonly format: SceneTexPixelFormat;
  readonly width: number;
  readonly height: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly clampUv: boolean;
  readonly bytes: Uint8Array;
}

export interface LoadedBitmapTextureSource {
  readonly kind: 'bitmap';
  readonly width: number;
  readonly height: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly clampUv: boolean;
  readonly bitmap: ImageBitmap;
}

export interface LoadedVideoTextureSource {
  readonly kind: 'video';
  readonly width: number;
  readonly height: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly clampUv: boolean;
  readonly video: HTMLVideoElement;
}

export type LoadedTextureSource =
  | LoadedStaticTextureSource
  | LoadedBitmapTextureSource
  | LoadedVideoTextureSource;

export interface SceneEffectFboSpec {
  readonly name: string;
  // Divisor relative to the layer FBO size (1 = full, 2 = half, 4 = quarter).
  readonly scale: number;
}

export interface SceneEffectPassBind {
  // Either "previous" (the texture entering this effect) or a named FBO such as "_rt_QuarterCompoBuffer1".
  readonly name: string;
  // Target sampler unit index (g_Texture<index>).
  readonly index: number;
}

export interface SceneEffectShaderPass {
  readonly kind: 'shader';
  // Normalized shader identifier (e.g. "effects/waterwaves") used for program cache keys and warnings.
  readonly shaderKey: string;
  readonly vertexSource: string;
  readonly fragmentSource: string;
  readonly combos: Readonly<Record<string, number>>;
  // Slot-indexed texture keys (normalized package paths or built-in names like "util/noise"); null means inherit/default.
  readonly textures: readonly (string | null)[];
  readonly targetFbo: string | null;
  readonly binds: readonly SceneEffectPassBind[];
  // Uniform overrides keyed by shader materialKey or GLSL uniform name.
  readonly constantValues: Readonly<Record<string, ScenePropertyBinding<number | string>>>;
}

export interface SceneEffectCopyPass {
  readonly kind: 'copy';
  readonly sourceFbo: string;
  readonly targetFbo: string;
}

export type SceneEffectPass = SceneEffectShaderPass | SceneEffectCopyPass;

export interface SceneLayerEffect {
  // Stable key per object+effect instance so persistent named FBOs (e.g. motionblur) stay isolated.
  readonly scopeKey: string;
  readonly visible: ScenePropertyBinding<boolean>;
  readonly fbos: readonly SceneEffectFboSpec[];
  readonly passes: readonly SceneEffectPass[];
  readonly usesTimeOrPointer: boolean;
}

export interface SceneImageLayer {
  readonly nodeId: number;
  readonly layerKind: SceneLayerKind;
  readonly copyBackground: boolean;
  readonly width: number;
  readonly height: number;
  // Horizontal/vertical anchor shift relative to node origin: -0.5..+0.5 in normalized quad units.
  readonly anchorOffset: Vec2;
  readonly parallaxDepth: Vec2;
  readonly alpha: ScenePropertyBinding<number>;
  readonly color: ScenePropertyBinding<Vec3>;
  readonly blendMode: SceneBlendMode;
  // Null for built-in fullscreen/compose layers that do not carry their own .tex image.
  readonly textureKey: string | null;
  readonly effects: readonly SceneLayerEffect[];
}

export interface SceneSoundTrack {
  readonly nodeId: number;
  readonly urls: readonly string[];
  readonly volume: number;
  readonly loop: boolean;
}

export interface LoadedScene {
  readonly orthoWidth: number;
  readonly orthoHeight: number;
  readonly zoom: number;
  readonly clearColor: Vec3;
  readonly parallaxEnabled: ScenePropertyBinding<boolean>;
  readonly parallaxAmount: ScenePropertyBinding<number>;
  readonly parallaxDelay: ScenePropertyBinding<number>;
  readonly nodesById: ReadonlyMap<number, SceneTransformNode>;
  // Renderable layers (image, fullscreen, compose) in scene.json draw order (back to front).
  readonly layers: readonly SceneImageLayer[];
  // Deduplicated texture sources keyed by normalized package path.
  readonly textures: ReadonlyMap<string, LoadedTextureSource>;
  readonly sounds: readonly SceneSoundTrack[];
  // True when at least one fullscreen/compose layer reads the accumulated scene framebuffer.
  readonly hasCopyBackground: boolean;
  // True when at least one effect shader consumes g_Time or g_PointerPosition.
  readonly hasAnimatedEffects: boolean;
}
