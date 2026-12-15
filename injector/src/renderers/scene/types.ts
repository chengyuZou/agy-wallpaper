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

export interface SceneImageLayer {
  readonly nodeId: number;
  readonly width: number;
  readonly height: number;
  // Horizontal/vertical anchor shift relative to node origin: -0.5..+0.5 in normalized quad units.
  readonly anchorOffset: Vec2;
  readonly parallaxDepth: Vec2;
  readonly alpha: ScenePropertyBinding<number>;
  readonly color: ScenePropertyBinding<Vec3>;
  readonly blendMode: SceneBlendMode;
  readonly textureKey: string;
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
  // Image layers in scene.json draw order (back to front).
  readonly layers: readonly SceneImageLayer[];
  // Deduplicated texture sources keyed by normalized package path.
  readonly textures: ReadonlyMap<string, LoadedTextureSource>;
  readonly sounds: readonly SceneSoundTrack[];
}
