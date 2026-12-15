import type {
  LoadedTextureSource,
  SceneBlendMode,
  SceneTexPixelFormat,
  Vec2,
  Vec3,
} from './types';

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

out vec2 vUv;

void main() {
  vec2 localPos = (aPosition + uAnchorOffset) * uLayerSize;
  vec3 worldPos = uWorldMatrix * vec3(localPos, 1.0);
  vec2 ndc = (worldPos.xy - uViewCenter) / uViewHalfSize;
  gl_Position = vec4(ndc, 0.0, 1.0);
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
  readonly uvScale: Vec2;
  readonly swizzle: number;
  readonly video: HTMLVideoElement | null;
  lastUploadedVideoTime: number;
  hasVideoFrame: boolean;
}

export interface DrawLayerParams {
  readonly textureKey: string;
  readonly worldMatrix: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly anchorOffset: Vec2;
  readonly viewCenter: Vec2;
  readonly viewHalfSize: Vec2;
  readonly color: Vec3;
  readonly alpha: number;
  readonly blendMode: SceneBlendMode;
}

export interface WebGLSceneStage {
  readonly canvas: HTMLCanvasElement;
  resize(cssWidth: number, cssHeight: number): void;
  uploadTextures(sources: ReadonlyMap<string, LoadedTextureSource>): void;
  beginFrame(clearColor: Vec3): void;
  drawLayer(params: DrawLayerParams): void;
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

  const s3tc = gl.getExtension('WEBGL_compressed_texture_s3tc');
  const gpuTextures = new Map<string, GpuTextureEntry>();

  const uWorldMatrix = gl.getUniformLocation(program, 'uWorldMatrix');
  const uLayerSize = gl.getUniformLocation(program, 'uLayerSize');
  const uAnchorOffset = gl.getUniformLocation(program, 'uAnchorOffset');
  const uViewCenter = gl.getUniformLocation(program, 'uViewCenter');
  const uViewHalfSize = gl.getUniformLocation(program, 'uViewHalfSize');
  const uUvScale = gl.getUniformLocation(program, 'uUvScale');
  const uTexture = gl.getUniformLocation(program, 'uTexture');
  const uColor = gl.getUniformLocation(program, 'uColor');
  const uAlpha = gl.getUniformLocation(program, 'uAlpha');
  const uTexSwizzle = gl.getUniformLocation(program, 'uTexSwizzle');

  let activeBlendMode: SceneBlendMode | null = null;
  let disposed = false;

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
        uvScale,
        swizzle: TEX_SWIZZLE_RGBA,
        video: null,
        lastUploadedVideoTime: -1,
        hasVideoFrame: false,
      });
    }

    context.bindTexture(context.TEXTURE_2D, null);
  }

  function beginFrame(clearColor: Vec3): void {
    if (disposed) {
      return;
    }

    const context = gl!;
    context.clearColor(clearColor.x, clearColor.y, clearColor.z, 1);
    context.clear(context.COLOR_BUFFER_BIT);
    context.useProgram(program);
    context.bindVertexArray(vao);
    context.activeTexture(context.TEXTURE0);
    context.uniform1i(uTexture, 0);
  }

  function drawLayer(params: DrawLayerParams): void {
    if (disposed) {
      return;
    }

    const gpuTex = gpuTextures.get(params.textureKey);
    if (!gpuTex) {
      return;
    }

    const context = gl!;
    context.bindTexture(context.TEXTURE_2D, gpuTex.texture);

    if (gpuTex.video) {
      if (gpuTex.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        return;
      }
      // Only upload a new GPU texture copy when the video clock advances to a fresh frame.
      if (!gpuTex.hasVideoFrame || gpuTex.video.currentTime !== gpuTex.lastUploadedVideoTime) {
        context.texImage2D(
          context.TEXTURE_2D,
          0,
          context.RGBA,
          context.RGBA,
          context.UNSIGNED_BYTE,
          gpuTex.video,
        );
        gpuTex.lastUploadedVideoTime = gpuTex.video.currentTime;
        gpuTex.hasVideoFrame = true;
      }
    }

    applyBlendMode(params.blendMode);
    context.uniformMatrix3fv(uWorldMatrix, false, params.worldMatrix);
    context.uniform2f(uLayerSize, params.width, params.height);
    context.uniform2f(uAnchorOffset, params.anchorOffset.x, params.anchorOffset.y);
    context.uniform2f(uViewCenter, params.viewCenter.x, params.viewCenter.y);
    context.uniform2f(uViewHalfSize, params.viewHalfSize.x, params.viewHalfSize.y);
    context.uniform2f(uUvScale, gpuTex.uvScale.x, gpuTex.uvScale.y);
    context.uniform3f(uColor, params.color.x, params.color.y, params.color.z);
    context.uniform1f(uAlpha, params.alpha);
    context.uniform1i(uTexSwizzle, gpuTex.swizzle);

    context.drawArrays(context.TRIANGLE_STRIP, 0, 4);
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
    hasReadyVideoTextures,
    dispose,
  };
}
