import { createWebGLEffectPipeline } from '../effects/effect-pipeline';
import type { EffectRunContext, GpuTextureRef } from '../effects/effect-pipeline';
import type {
  LoadedTextureSource,
  SceneBlendMode,
  SceneLayerEffect,
  SceneLayerKind,
  SceneTexPixelFormat,
  SceneUserProperties,
  Vec2,
  Vec3,
} from '../types';
import { createWebGLFboPool } from './fbo-pool';
import type { FboTarget } from './fbo-pool';

// Swizzle modes passed to the fragment shader so R8/RG88 grayscale masks do not render as solid red.
const TEX_SWIZZLE_RGBA = 0;
const TEX_SWIZZLE_RG88 = 1;
const TEX_SWIZZLE_R8 = 2;

const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPosition;
layout(location = 1) in vec2 aUv;

uniform mat3 uWorldMatrix;
uniform vec2 uLayerSize;
uniform vec2 uAnchorOffset;
uniform vec2 uViewCenter;
uniform vec2 uViewHalfSize;
uniform vec2 uUvScale;
uniform float uFlipY;

out vec2 vUv;

void main() {
  vec2 localPos = (aPosition + uAnchorOffset) * uLayerSize;
  vec3 worldPos = uWorldMatrix * vec3(localPos, 1.0);
  vec2 ndc = (worldPos.xy - uViewCenter) / uViewHalfSize;
  gl_Position = vec4(ndc.x, ndc.y * uFlipY, 0.0, 1.0);
  vUv = aUv * uUvScale;
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision mediump float;

in vec2 vUv;

uniform sampler2D uTexture;
uniform vec3 uColor;
uniform float uAlpha;
uniform int uTexSwizzle;

out vec4 outColor;

void main() {
  vec4 sampleColor = texture(uTexture, vUv);
  vec4 resolved;
  if (uTexSwizzle == 1) {
    resolved = vec4(sampleColor.rrr, sampleColor.g);
  } else if (uTexSwizzle == 2) {
    resolved = vec4(sampleColor.rrr, sampleColor.r);
  } else {
    resolved = sampleColor;
  }

  float finalAlpha = resolved.a * uAlpha;
  if (finalAlpha <= 0.001) {
    discard;
  }
  outColor = vec4(resolved.rgb * uColor, finalAlpha);
}
`;

// Unit quad with top-left UV (0, 0) mapped to +Y so UNPACK_FLIP_Y stays false for all formats including DXT.
const QUAD_VERTICES = new Float32Array([
  -0.5, -0.5, 0.0, 1.0,
   0.5, -0.5, 1.0, 1.0,
  -0.5,  0.5, 0.0, 0.0,
   0.5,  0.5, 1.0, 0.0,
]);

interface GpuTextureEntry {
  readonly texture: WebGLTexture;
  width: number;
  height: number;
  imageWidth: number;
  imageHeight: number;
  readonly uvScale: Vec2;
  readonly swizzle: number;
  readonly video: HTMLVideoElement | null;
  lastUploadedVideoTime: number;
  hasVideoFrame: boolean;
}

export interface FrameEffectState {
  readonly timeSec: number;
  readonly pointerNormalized: Vec2;
  readonly parallaxPosition: Vec2;
  readonly properties: SceneUserProperties;
}

export interface DrawLayerParams {
  layerKind: SceneLayerKind;
  copyBackground: boolean;
  textureKey: string | null;
  worldMatrix: Float32Array;
  width: number;
  height: number;
  anchorOffset: Vec2;
  viewCenter: Vec2;
  viewHalfSize: Vec2;
  color: Vec3;
  alpha: number;
  blendMode: SceneBlendMode;
  activeEffects: readonly SceneLayerEffect[];
}

export interface WebGLSceneStage {
  readonly canvas: HTMLCanvasElement;
  resize(cssWidth: number, cssHeight: number): void;
  uploadTextures(sources: ReadonlyMap<string, LoadedTextureSource>): void;
  beginFrame(clearColor: Vec3, useSceneFbo: boolean, effectState: FrameEffectState): void;
  drawLayer(params: DrawLayerParams): void;
  endFrame(): void;
  hasReadyVideoTextures(): boolean;
  dispose(): void;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) {
    return null;
  }

  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[agy-wallpaper] Scene shader compile error:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }

  return shader;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
  if (!vertexShader || !fragmentShader) {
    if (vertexShader) {
      gl.deleteShader(vertexShader);
    }
    if (fragmentShader) {
      gl.deleteShader(fragmentShader);
    }
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  }

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[agy-wallpaper] Scene shader link error:', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }

  return program;
}

function getDxtInternalFormat(
  s3tc: WEBGL_compressed_texture_s3tc | null,
  format: SceneTexPixelFormat,
): number | null {
  if (!s3tc) {
    return null;
  }
  switch (format) {
    case 'dxt1':
      return s3tc.COMPRESSED_RGBA_S3TC_DXT1_EXT;
    case 'dxt3':
      return s3tc.COMPRESSED_RGBA_S3TC_DXT3_EXT;
    case 'dxt5':
      return s3tc.COMPRESSED_RGBA_S3TC_DXT5_EXT;
    default:
      return null;
  }
}

function clampRatio(numerator: number, denominator: number): number {
  if (denominator <= 0 || numerator <= 0) {
    return 1;
  }
  return Math.min(1, numerator / denominator);
}

function computeLayerSceneUvBounds(params: DrawLayerParams): {
  readonly uvMin: Vec2;
  readonly uvSize: Vec2;
} {
  const m = params.worldMatrix;
  const ax = params.anchorOffset.x;
  const ay = params.anchorOffset.y;
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;

  const corners: readonly [number, number][] = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [-0.5, 0.5],
    [0.5, 0.5],
  ];

  for (const [cx, cy] of corners) {
    const lx = (cx + ax) * params.width;
    const ly = (cy + ay) * params.height;
    const wx = m[0]! * lx + m[3]! * ly + m[6]!;
    const wy = m[1]! * lx + m[4]! * ly + m[7]!;
    const u = ((wx - params.viewCenter.x) / params.viewHalfSize.x + 1) * 0.5;
    // Scene FBO stores visual top at V = 0 (uFlipY = -1).
    const v = (-(wy - params.viewCenter.y) / params.viewHalfSize.y + 1) * 0.5;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  // Do not clamp UV bounds to [0, 1]: compose layers extending past the viewport must still
  // map every visible pixel 1:1 to its screen position, letting CLAMP_TO_EDGE fill out-of-bounds pixels.
  return {
    uvMin: { x: minU, y: minV },
    uvSize: {
      x: Math.max(0.0001, maxU - minU),
      y: Math.max(0.0001, maxV - minV),
    },
  };
}

export function createWebGLSceneStage(): WebGLSceneStage | null {
  const canvas = document.createElement('canvas');
  canvas.className = 'agy-wallpaper-media';

  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'default',
    preserveDrawingBuffer: false,
  });
  if (!gl) {
    console.warn('[agy-wallpaper] WebGL2 is unavailable; cannot render scene wallpaper.');
    return null;
  }

  const program = createProgram(gl);
  if (!program) {
    return null;
  }

  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();
  if (!vao || !vbo) {
    gl.deleteProgram(program);
    return null;
  }

  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTICES, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
  gl.bindVertexArray(null);

  const fboPool = createWebGLFboPool(gl);
  const effectPipeline = createWebGLEffectPipeline(gl, fboPool);

  const s3tc = gl.getExtension('WEBGL_compressed_texture_s3tc');
  const gpuTextures = new Map<string, GpuTextureEntry>();

  const uWorldMatrix = gl.getUniformLocation(program, 'uWorldMatrix');
  const uLayerSize = gl.getUniformLocation(program, 'uLayerSize');
  const uAnchorOffset = gl.getUniformLocation(program, 'uAnchorOffset');
  const uViewCenter = gl.getUniformLocation(program, 'uViewCenter');
  const uViewHalfSize = gl.getUniformLocation(program, 'uViewHalfSize');
  const uUvScale = gl.getUniformLocation(program, 'uUvScale');
  const uFlipY = gl.getUniformLocation(program, 'uFlipY');
  const uTexture = gl.getUniformLocation(program, 'uTexture');
  const uColor = gl.getUniformLocation(program, 'uColor');
  const uAlpha = gl.getUniformLocation(program, 'uAlpha');
  const uTexSwizzle = gl.getUniformLocation(program, 'uTexSwizzle');

  let activeBlendMode: SceneBlendMode | null = null;
  let frameTargetFbo: FboTarget | null = null;
  let frameFlipY = 1;
  let currentEffectState: FrameEffectState = {
    timeSec: 0,
    pointerNormalized: { x: 0.5, y: 0.5 },
    parallaxPosition: { x: 0.5, y: 0.5 },
    properties: {},
  };
  let disposed = false;

  const lookupTextureRef = (key: string): GpuTextureRef | null => {
    const entry = gpuTextures.get(key);
    return entry ?? null;
  };

  function bindStageCompositeTarget(): void {
    const context = gl!;
    if (frameTargetFbo) {
      context.bindFramebuffer(context.FRAMEBUFFER, frameTargetFbo.framebuffer);
      context.viewport(0, 0, frameTargetFbo.width, frameTargetFbo.height);
    } else {
      context.bindFramebuffer(context.FRAMEBUFFER, null);
      context.viewport(0, 0, canvas.width, canvas.height);
    }
    context.useProgram(program);
    context.bindVertexArray(vao);
    context.activeTexture(context.TEXTURE0);
    context.uniform1i(uTexture, 0);
    context.uniform1f(uFlipY, frameFlipY);
    activeBlendMode = null;
  }

  function applyBlendMode(mode: SceneBlendMode): void {
    if (activeBlendMode === mode) {
      return;
    }
    activeBlendMode = mode;

    if (mode === 'opaque') {
      gl!.disable(gl!.BLEND);
      return;
    }

    gl!.enable(gl!.BLEND);
    switch (mode) {
      case 'additive':
        gl!.blendFuncSeparate(gl!.SRC_ALPHA, gl!.ONE, gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA);
        break;
      case 'screen':
        gl!.blendFuncSeparate(
          gl!.SRC_ALPHA,
          gl!.ONE_MINUS_SRC_COLOR,
          gl!.ONE,
          gl!.ONE_MINUS_SRC_ALPHA,
        );
        break;
      case 'multiply':
        gl!.blendFuncSeparate(
          gl!.DST_COLOR,
          gl!.ONE_MINUS_SRC_ALPHA,
          gl!.ONE,
          gl!.ONE_MINUS_SRC_ALPHA,
        );
        break;
      case 'translucent':
      default:
        gl!.blendFuncSeparate(
          gl!.SRC_ALPHA,
          gl!.ONE_MINUS_SRC_ALPHA,
          gl!.ONE,
          gl!.ONE_MINUS_SRC_ALPHA,
        );
        break;
    }
  }

  function resize(cssWidth: number, cssHeight: number): void {
    if (disposed) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    gl!.viewport(0, 0, canvas.width, canvas.height);
  }

  function uploadTextures(sources: ReadonlyMap<string, LoadedTextureSource>): void {
    if (disposed) {
      return;
    }

    const context = gl!;
    context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, 0);

    for (const [key, source] of sources) {
      const texture = context.createTexture();
      if (!texture) {
        continue;
      }

      context.bindTexture(context.TEXTURE_2D, texture);
      const wrapMode = source.clampUv ? context.CLAMP_TO_EDGE : context.REPEAT;
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, wrapMode);
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, wrapMode);
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR);
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.LINEAR);

      if (source.kind === 'video') {
        // Seed with a 1x1 transparent pixel until the video element decodes its first frame.
        context.texImage2D(
          context.TEXTURE_2D,
          0,
          context.RGBA,
          1,
          1,
          0,
          context.RGBA,
          context.UNSIGNED_BYTE,
          new Uint8Array([0, 0, 0, 0]),
        );
        gpuTextures.set(key, {
          texture,
          width: Math.max(1, source.width),
          height: Math.max(1, source.height),
          imageWidth: Math.max(1, source.imageWidth),
          imageHeight: Math.max(1, source.imageHeight),
          uvScale: { x: 1, y: 1 },
          swizzle: TEX_SWIZZLE_RGBA,
          video: source.video,
          lastUploadedVideoTime: -1,
          hasVideoFrame: false,
        });
        continue;
      }

      const uvScale: Vec2 = {
        x: clampRatio(source.imageWidth, source.width),
        y: clampRatio(source.imageHeight, source.height),
      };

      if (source.kind === 'bitmap') {
        context.texImage2D(
          context.TEXTURE_2D,
          0,
          context.RGBA,
          context.RGBA,
          context.UNSIGNED_BYTE,
          source.bitmap,
        );
        // Bitmap pixels are now in GPU memory; release the CPU/decoded ImageBitmap immediately.
        source.bitmap.close();
        gpuTextures.set(key, {
          texture,
          width: source.width,
          height: source.height,
          imageWidth: source.imageWidth,
          imageHeight: source.imageHeight,
          uvScale,
          swizzle: TEX_SWIZZLE_RGBA,
          video: null,
          lastUploadedVideoTime: -1,
          hasVideoFrame: false,
        });
        continue;
      }

      if (
        source.format === 'dxt1' ||
        source.format === 'dxt3' ||
        source.format === 'dxt5'
      ) {
        const dxtFormat = getDxtInternalFormat(s3tc, source.format);
        if (dxtFormat === null) {
          console.warn(
            `[agy-wallpaper] Skipping DXT texture "${key}": WEBGL_compressed_texture_s3tc is unavailable.`,
          );
          context.deleteTexture(texture);
          continue;
        }
        context.compressedTexImage2D(
          context.TEXTURE_2D,
          0,
          dxtFormat,
          source.width,
          source.height,
          0,
          source.bytes,
        );
        gpuTextures.set(key, {
          texture,
          width: source.width,
          height: source.height,
          imageWidth: source.imageWidth,
          imageHeight: source.imageHeight,
          uvScale,
          swizzle: TEX_SWIZZLE_RGBA,
          video: null,
          lastUploadedVideoTime: -1,
          hasVideoFrame: false,
        });
        continue;
      }

      if (source.format === 'rg88') {
        context.pixelStorei(context.UNPACK_ALIGNMENT, 1);
        context.texImage2D(
          context.TEXTURE_2D,
          0,
          context.RG8,
          source.width,
          source.height,
          0,
          context.RG,
          context.UNSIGNED_BYTE,
          source.bytes,
        );
        gpuTextures.set(key, {
          texture,
          width: source.width,
          height: source.height,
          imageWidth: source.imageWidth,
          imageHeight: source.imageHeight,
          uvScale,
          swizzle: TEX_SWIZZLE_RG88,
          video: null,
          lastUploadedVideoTime: -1,
          hasVideoFrame: false,
        });
        continue;
      }

      if (source.format === 'r8') {
        context.pixelStorei(context.UNPACK_ALIGNMENT, 1);
        context.texImage2D(
          context.TEXTURE_2D,
          0,
          context.R8,
          source.width,
          source.height,
          0,
          context.RED,
          context.UNSIGNED_BYTE,
          source.bytes,
        );
        gpuTextures.set(key, {
          texture,
          width: source.width,
          height: source.height,
          imageWidth: source.imageWidth,
          imageHeight: source.imageHeight,
          uvScale,
          swizzle: TEX_SWIZZLE_R8,
          video: null,
          lastUploadedVideoTime: -1,
          hasVideoFrame: false,
        });
        continue;
      }

      context.pixelStorei(context.UNPACK_ALIGNMENT, 4);
      context.texImage2D(
        context.TEXTURE_2D,
        0,
        context.RGBA,
        source.width,
        source.height,
        0,
        context.RGBA,
        context.UNSIGNED_BYTE,
        source.bytes,
      );
      gpuTextures.set(key, {
        texture,
        width: source.width,
        height: source.height,
        imageWidth: source.imageWidth,
        imageHeight: source.imageHeight,
        uvScale,
        swizzle: TEX_SWIZZLE_RGBA,
        video: null,
        lastUploadedVideoTime: -1,
        hasVideoFrame: false,
      });
    }

    context.bindTexture(context.TEXTURE_2D, null);
  }

  function buildEffectContext(): EffectRunContext {
    return {
      timeSec: currentEffectState.timeSec,
      pointerNormalized: currentEffectState.pointerNormalized,
      parallaxPosition: currentEffectState.parallaxPosition,
      screenSize: { x: canvas.width, y: canvas.height },
      properties: currentEffectState.properties,
      getTexture: lookupTextureRef,
    };
  }

  function beginFrame(clearColor: Vec3, useSceneFbo: boolean, effectState: FrameEffectState): void {
    if (disposed) {
      return;
    }

    currentEffectState = effectState;
    frameTargetFbo =
      useSceneFbo && effectPipeline ? fboPool.acquireSceneFbo(canvas.width, canvas.height) : null;
    // When rendering into sceneFbo, flip Y so scene top lands at FBO V = 0, matching .tex masks.
    frameFlipY = frameTargetFbo ? -1 : 1;

    bindStageCompositeTarget();
    const context = gl!;
    context.clearColor(clearColor.x, clearColor.y, clearColor.z, 1);
    context.clear(context.COLOR_BUFFER_BIT);
  }

  function drawQuadWithTexture(
    texture: WebGLTexture,
    uvScaleX: number,
    uvScaleY: number,
    swizzle: number,
    params: DrawLayerParams,
  ): void {
    const context = gl!;
    context.activeTexture(context.TEXTURE0);
    context.bindTexture(context.TEXTURE_2D, texture);

    applyBlendMode(params.blendMode);
    context.uniformMatrix3fv(uWorldMatrix, false, params.worldMatrix);
    context.uniform2f(uLayerSize, params.width, params.height);
    context.uniform2f(uAnchorOffset, params.anchorOffset.x, params.anchorOffset.y);
    context.uniform2f(uViewCenter, params.viewCenter.x, params.viewCenter.y);
    context.uniform2f(uViewHalfSize, params.viewHalfSize.x, params.viewHalfSize.y);
    context.uniform2f(uUvScale, uvScaleX, uvScaleY);
    context.uniform3f(uColor, params.color.x, params.color.y, params.color.z);
    context.uniform1f(uAlpha, params.alpha);
    context.uniform1i(uTexSwizzle, swizzle);

    context.drawArrays(context.TRIANGLE_STRIP, 0, 4);
  }

  function drawLayer(params: DrawLayerParams): void {
    if (disposed) {
      return;
    }

    if (params.layerKind === 'fullscreen') {
      if (!effectPipeline || !frameTargetFbo || params.activeEffects.length === 0) {
        return;
      }
      const snapshot = fboPool.acquireSceneSnapshot(frameTargetFbo.width, frameTargetFbo.height);
      if (!snapshot) {
        return;
      }
      effectPipeline.blitToFramebuffer(
        frameTargetFbo.texture,
        false,
        snapshot.framebuffer,
        snapshot.width,
        snapshot.height,
      );
      const snapshotRef: GpuTextureRef = {
        texture: snapshot.texture,
        width: snapshot.width,
        height: snapshot.height,
        imageWidth: snapshot.width,
        imageHeight: snapshot.height,
        uvScale: { x: 1, y: 1 },
        swizzle: TEX_SWIZZLE_RGBA,
      };
      const result = effectPipeline.runLayerEffects(
        snapshotRef,
        frameTargetFbo.width,
        frameTargetFbo.height,
        params.activeEffects,
        buildEffectContext(),
      );
      if (result) {
        effectPipeline.blitToFramebuffer(
          result.texture,
          false,
          frameTargetFbo.framebuffer,
          frameTargetFbo.width,
          frameTargetFbo.height,
        );
      }
      bindStageCompositeTarget();
      return;
    }

    if (params.layerKind === 'compose') {
      if (!effectPipeline || params.activeEffects.length === 0) {
        return;
      }

      let sourceRef: GpuTextureRef | null = null;
      let targetW = Math.max(1, Math.round(params.width));
      let targetH = Math.max(1, Math.round(params.height));

      if (params.copyBackground && frameTargetFbo) {
        const { uvMin, uvSize } = computeLayerSceneUvBounds(params);
        const rawW = Math.max(1, Math.round(frameTargetFbo.width * uvSize.x));
        const rawH = Math.max(1, Math.round(frameTargetFbo.height * uvSize.y));
        const maxSide = Math.max(rawW, rawH);
        const capScale = maxSide > 2048 ? 2048 / maxSide : 1;
        targetW = Math.max(1, Math.round(rawW * capScale));
        targetH = Math.max(1, Math.round(rawH * capScale));
        const snapshot = fboPool.acquireSceneSnapshot(targetW, targetH);
        if (snapshot) {
          effectPipeline.copySceneRegionToFbo(frameTargetFbo, snapshot, uvMin, uvSize);
          sourceRef = {
            texture: snapshot.texture,
            width: snapshot.width,
            height: snapshot.height,
            imageWidth: snapshot.width,
            imageHeight: snapshot.height,
            uvScale: { x: 1, y: 1 },
            swizzle: TEX_SWIZZLE_RGBA,
          };
        }
      }

      const result = effectPipeline.runLayerEffects(
        sourceRef,
        targetW,
        targetH,
        params.activeEffects,
        buildEffectContext(),
      );
      bindStageCompositeTarget();
      if (result) {
        drawQuadWithTexture(result.texture, 1, 1, TEX_SWIZZLE_RGBA, params);
      }
      return;
    }

    if (!params.textureKey) {
      return;
    }

    const gpuTex = gpuTextures.get(params.textureKey);
    if (!gpuTex) {
      return;
    }

    const context = gl!;
    if (gpuTex.video) {
      if (gpuTex.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        return;
      }
      // Only upload a new GPU texture copy when the video clock advances to a fresh frame.
      if (!gpuTex.hasVideoFrame || gpuTex.video.currentTime !== gpuTex.lastUploadedVideoTime) {
        context.activeTexture(context.TEXTURE0);
        context.bindTexture(context.TEXTURE_2D, gpuTex.texture);
        context.texImage2D(
          context.TEXTURE_2D,
          0,
          context.RGBA,
          context.RGBA,
          context.UNSIGNED_BYTE,
          gpuTex.video,
        );
        if (gpuTex.video.videoWidth > 0 && gpuTex.video.videoHeight > 0) {
          gpuTex.width = gpuTex.video.videoWidth;
          gpuTex.height = gpuTex.video.videoHeight;
          gpuTex.imageWidth = gpuTex.video.videoWidth;
          gpuTex.imageHeight = gpuTex.video.videoHeight;
        }
        gpuTex.lastUploadedVideoTime = gpuTex.video.currentTime;
        gpuTex.hasVideoFrame = true;
      }
    }

    if (params.activeEffects.length > 0 && effectPipeline) {
      const result = effectPipeline.runLayerEffects(
        gpuTex,
        gpuTex.imageWidth,
        gpuTex.imageHeight,
        params.activeEffects,
        buildEffectContext(),
      );
      bindStageCompositeTarget();
      if (result) {
        drawQuadWithTexture(result.texture, 1, 1, TEX_SWIZZLE_RGBA, params);
        return;
      }
    }

    drawQuadWithTexture(
      gpuTex.texture,
      gpuTex.uvScale.x,
      gpuTex.uvScale.y,
      gpuTex.swizzle,
      params,
    );
  }

  function endFrame(): void {
    if (disposed || !frameTargetFbo || !effectPipeline) {
      return;
    }
    // Flip Y back so scene top (FBO V = 0) appears at NDC +1 (top of screen).
    effectPipeline.blitToFramebuffer(
      frameTargetFbo.texture,
      true,
      null,
      canvas.width,
      canvas.height,
    );
  }

  function hasReadyVideoTextures(): boolean {
    for (const entry of gpuTextures.values()) {
      if (entry.video && entry.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        return false;
      }
    }
    return true;
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;

    effectPipeline?.dispose();
    fboPool.dispose();

    const context = gl!;
    for (const entry of gpuTextures.values()) {
      context.deleteTexture(entry.texture);
    }
    gpuTextures.clear();

    context.bindVertexArray(null);
    context.deleteBuffer(vbo);
    context.deleteVertexArray(vao);
    context.deleteProgram(program);
    context.getExtension('WEBGL_lose_context')?.loseContext();
  }

  return {
    canvas,
    resize,
    uploadTextures,
    beginFrame,
    drawLayer,
    endFrame,
    hasReadyVideoTextures,
    dispose,
  };
}
