import { resolveUniformValueBinding } from '../scene-math';
import type {
  SceneEffectShaderPass,
  SceneLayerEffect,
  SceneUserProperties,
  Vec2,
} from '../types';
import type { FboTarget, WebGLFboPool } from '../webgl/fbo-pool';
import { transpileWallpaperShaderPair } from './shader-transpiler';
import type { ParsedUniformMeta, ShaderUniformType } from './shader-transpiler';

// Clip-space fullscreen quad with top-left UV (0, 0) mapped to NDC (-1, -1) (FBO row 0).
// Keeping FBO row 0 as the visual top matches UNPACK_FLIP_Y = 0 on all uploaded .tex masks.
const EFFECT_QUAD_VERTICES = new Float32Array([
  -1, -1, 0, 0, 0,
   1, -1, 0, 1, 0,
  -1,  1, 0, 0, 1,
   1,  1, 0, 1, 1,
]);

const IDENTITY_MAT4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

const MAX_EFFECT_FBO_SIDE = 2560;

const BLIT_VERT_SOURCE = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec2 aTexCoord;

uniform float uFlipY;
uniform vec2 uUvScale;
uniform vec2 uUvOffset;

out vec2 vUv;

void main() {
  gl_Position = vec4(aPosition.x, aPosition.y * uFlipY, 0.0, 1.0);
  vUv = uUvOffset + aTexCoord * uUvScale;
}
`;

const BLIT_FRAG_SOURCE = `#version 300 es
precision mediump float;

in vec2 vUv;

uniform sampler2D uTexture;
uniform int uTexSwizzle;
uniform int uSolidWhite;

out vec4 outColor;

void main() {
  if (uSolidWhite == 1) {
    outColor = vec4(1.0);
    return;
  }
  vec4 c = texture(uTexture, vUv);
  if (uTexSwizzle == 1) {
    outColor = vec4(c.rrr, c.g);
  } else if (uTexSwizzle == 2) {
    outColor = vec4(c.rrr, c.r);
  } else {
    outColor = c;
  }
}
`;

export interface GpuTextureRef {
  readonly texture: WebGLTexture;
  readonly width: number;
  readonly height: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly uvScale: Vec2;
  readonly swizzle: number;
}

export interface EffectRunContext {
  readonly timeSec: number;
  // Normalized pointer in [0, 1] with (0, 0) at top-left.
  readonly pointerNormalized: Vec2;
  // Normalized camera parallax position around (0.5, 0.5).
  readonly parallaxPosition: Vec2;
  // Canvas backing pixel size.
  readonly screenSize: Vec2;
  readonly properties: SceneUserProperties;
  readonly getTexture: (key: string) => GpuTextureRef | null;
}

export interface WebGLEffectPipeline {
  runLayerEffects(
    sourceTexture: GpuTextureRef | null,
    targetWidth: number,
    targetHeight: number,
    effects: readonly SceneLayerEffect[],
    context: EffectRunContext,
  ): FboTarget | null;
  blitToFramebuffer(
    sourceTexture: WebGLTexture,
    flipY: boolean,
    targetFramebuffer: WebGLFramebuffer | null,
    viewportWidth: number,
    viewportHeight: number,
  ): void;
  copySceneRegionToFbo(
    sceneFbo: FboTarget,
    dstFbo: FboTarget,
    uvMin: Vec2,
    uvSize: Vec2,
  ): void;
  dispose(): void;
}

interface CompiledUniformEntry {
  readonly meta: ParsedUniformMeta;
  readonly location: WebGLUniformLocation;
  readonly materialKeyLower: string | null;
  readonly samplerIndex: number | null;
}

interface CompiledEffectProgram {
  readonly program: WebGLProgram;
  readonly uniforms: readonly CompiledUniformEntry[];
  readonly resolutionLocations: ReadonlyMap<number, WebGLUniformLocation>;
  readonly builtinLocations: {
    readonly time: WebGLUniformLocation | null;
    readonly pointer: WebGLUniformLocation | null;
    readonly parallax: WebGLUniformLocation | null;
    readonly screen: { readonly location: WebGLUniformLocation; readonly type: ShaderUniformType } | null;
    readonly matrices: readonly WebGLUniformLocation[];
  };
}

const BUILTIN_MATRIX_NAMES = new Set<string>([
  'g_ModelViewProjectionMatrix',
  'g_ModelViewProjectionMatrixInverse',
  'g_EffectModelViewProjectionMatrix',
  'g_EffectModelViewProjectionMatrixInverse',
  'g_EffectTextureProjectionMatrix',
  'g_EffectTextureProjectionMatrixInverse',
  'g_ModelMatrix',
  'g_ModelMatrixInverse',
]);

const BUILTIN_NON_CUSTOM_NAMES = new Set<string>([
  ...BUILTIN_MATRIX_NAMES,
  'g_Time',
  'g_PointerPosition',
  'g_ParallaxPosition',
  'g_Screen',
]);

function compileSingleShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  label: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) {
    return null;
  }

  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn(`[agy-wallpaper] Effect shader compile failed (${label}):`, gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createSolidTexture(
  gl: WebGL2RenderingContext,
  r: number,
  g: number,
  b: number,
  a: number,
): GpuTextureRef | null {
  const texture = gl.createTexture();
  if (!texture) {
    return null;
  }

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([r, g, b, a]),
  );
  gl.bindTexture(gl.TEXTURE_2D, null);

  return {
    texture,
    width: 1,
    height: 1,
    imageWidth: 1,
    imageHeight: 1,
    uvScale: { x: 1, y: 1 },
    swizzle: 0,
  };
}

function createNoiseTexture(gl: WebGL2RenderingContext, smoothClouds: boolean): GpuTextureRef | null {
  const size = 256;
  const bytes = new Uint8Array(size * size * 4);
  let seed = smoothClouds ? 0x51a7c3d1 : 0x12345678;
  const nextRand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  if (!smoothClouds) {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(nextRand() * 256);
    }
  } else {
    // Tileable 2-octave value noise for built-in util/clouds_256 fallback.
    const gridSize = 16;
    const grid = new Float32Array(gridSize * gridSize);
    for (let i = 0; i < grid.length; i++) {
      grid[i] = nextRand();
    }
    const sampleGrid = (gx: number, gy: number): number => {
      const ix = ((Math.floor(gx) % gridSize) + gridSize) % gridSize;
      const iy = ((Math.floor(gy) % gridSize) + gridSize) % gridSize;
      const ix1 = (ix + 1) % gridSize;
      const iy1 = (iy + 1) % gridSize;
      const fx = gx - Math.floor(gx);
      const fy = gy - Math.floor(gy);
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const v00 = grid[iy * gridSize + ix]!;
      const v10 = grid[iy * gridSize + ix1]!;
      const v01 = grid[iy1 * gridSize + ix]!;
      const v11 = grid[iy1 * gridSize + ix1]!;
      const top = v00 + (v10 - v00) * sx;
      const bottom = v01 + (v11 - v01) * sx;
      return top + (bottom - top) * sy;
    };

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (x / size) * gridSize;
        const v = (y / size) * gridSize;
        const val = sampleGrid(u, v) * 0.65 + sampleGrid(u * 2, v * 2) * 0.35;
        const byte = Math.max(0, Math.min(255, Math.round(val * 255)));
        const idx = (y * size + x) * 4;
        bytes[idx] = byte;
        bytes[idx + 1] = byte;
        bytes[idx + 2] = byte;
        bytes[idx + 3] = 255;
      }
    }
  }

  const texture = gl.createTexture();
  if (!texture) {
    return null;
  }

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  gl.bindTexture(gl.TEXTURE_2D, null);

  return {
    texture,
    width: size,
    height: size,
    imageWidth: size,
    imageHeight: size,
    uvScale: { x: 1, y: 1 },
    swizzle: 0,
  };
}

function fboToTextureRef(fbo: FboTarget): GpuTextureRef {
  return {
    texture: fbo.texture,
    width: fbo.width,
    height: fbo.height,
    imageWidth: fbo.width,
    imageHeight: fbo.height,
    uvScale: { x: 1, y: 1 },
    swizzle: 0,
  };
}

function parseNumericComponents(raw: number | string | null): number[] | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return [raw];
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    const parts = trimmed.split(/[\s,]+/).map(Number);
    if (parts.length > 0 && parts.every((n) => Number.isFinite(n))) {
      return parts;
    }
  }
  return null;
}

function inferFboScale(name: string, specs: ReadonlyMap<string, number>): number {
  const explicit = specs.get(name);
  if (explicit !== undefined && explicit > 0) {
    return explicit;
  }
  const lower = name.toLowerCase();
  if (lower.includes('quarter')) {
    return 4;
  }
  if (lower.includes('half')) {
    return 2;
  }
  return 1;
}

function clampFboDimensions(width: number, height: number): { readonly width: number; readonly height: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const maxSide = Math.max(safeW, safeH);
  if (maxSide <= MAX_EFFECT_FBO_SIDE) {
    return { width: safeW, height: safeH };
  }
  const ratio = MAX_EFFECT_FBO_SIDE / maxSide;
  return {
    width: Math.max(1, Math.round(safeW * ratio)),
    height: Math.max(1, Math.round(safeH * ratio)),
  };
}

// Scans sampler declarations for {"combo":"..."} flags and turns them on when a pass binds that slot.
function computeEffectivePassCombos(pass: SceneEffectShaderPass): Record<string, number> {
  const combos: Record<string, number> = { ...pass.combos };
  const boundSlots = new Set<number>();
  for (let i = 0; i < pass.textures.length; i++) {
    const tex = pass.textures[i];
    if (tex) {
      const lower = tex.toLowerCase();
      if (lower !== 'util/white' && lower !== 'util/black' && lower !== 'util/noflow') {
        boundSlots.add(i);
      }
    }
  }
  for (const bind of pass.binds) {
    boundSlots.add(bind.index);
  }

  const combinedSource = `${pass.vertexSource}\n${pass.fragmentSource}`;
  const samplerRegex = /^\s*uniform\s+sampler2D\s+g_Texture(\d+)\s*;\s*\/\/\s*(\{.*\})/gm;
  let match: RegExpExecArray | null;
  while ((match = samplerRegex.exec(combinedSource)) !== null) {
    const slotIndex = Number(match[1]);
    if (!boundSlots.has(slotIndex)) {
      continue;
    }
    try {
      const meta = JSON.parse(match[2]!) as { combo?: unknown };
      if (typeof meta.combo === 'string' && meta.combo.trim().length > 0) {
        const comboKey = meta.combo.trim();
        if (!(comboKey in combos)) {
          combos[comboKey] = 1;
        }
      }
    } catch {
      // Ignore malformed workshop comment JSON.
    }
  }

  return combos;
}

function buildProgramCacheKey(shaderKey: string, combos: Readonly<Record<string, number>>): string {
  const sortedEntries = Object.entries(combos)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join(',');
  return `${shaderKey}|${sortedEntries}`;
}

export function createWebGLEffectPipeline(
  gl: WebGL2RenderingContext,
  fboPool: WebGLFboPool,
): WebGLEffectPipeline | null {
  // Compile internal blit shader used for seeding ping-pong A and flipping sceneFBO to screen.
  const blitVert = compileSingleShader(gl, gl.VERTEX_SHADER, BLIT_VERT_SOURCE, 'internal/blit.vert');
  const blitFrag = compileSingleShader(gl, gl.FRAGMENT_SHADER, BLIT_FRAG_SOURCE, 'internal/blit.frag');
  if (!blitVert || !blitFrag) {
    if (blitVert) gl.deleteShader(blitVert);
    if (blitFrag) gl.deleteShader(blitFrag);
    return null;
  }

  const blitProgram = gl.createProgram();
  if (!blitProgram) {
    gl.deleteShader(blitVert);
    gl.deleteShader(blitFrag);
    return null;
  }

  gl.attachShader(blitProgram, blitVert);
  gl.attachShader(blitProgram, blitFrag);
  gl.linkProgram(blitProgram);
  gl.deleteShader(blitVert);
  gl.deleteShader(blitFrag);
  if (!gl.getProgramParameter(blitProgram, gl.LINK_STATUS)) {
    gl.deleteProgram(blitProgram);
    return null;
  }

  const quadVao = gl.createVertexArray();
  const quadVbo = gl.createBuffer();
  if (!quadVao || !quadVbo) {
    gl.deleteProgram(blitProgram);
    if (quadVao) gl.deleteVertexArray(quadVao);
    if (quadVbo) gl.deleteBuffer(quadVbo);
    return null;
  }

  gl.bindVertexArray(quadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, EFFECT_QUAD_VERTICES, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
  gl.bindVertexArray(null);

  const blitUniforms = {
    flipY: gl.getUniformLocation(blitProgram, 'uFlipY'),
    uvScale: gl.getUniformLocation(blitProgram, 'uUvScale'),
    uvOffset: gl.getUniformLocation(blitProgram, 'uUvOffset'),
    texture: gl.getUniformLocation(blitProgram, 'uTexture'),
    texSwizzle: gl.getUniformLocation(blitProgram, 'uTexSwizzle'),
    solidWhite: gl.getUniformLocation(blitProgram, 'uSolidWhite'),
  };

  const builtinTextures = new Map<string, GpuTextureRef>();
  const whiteTex = createSolidTexture(gl, 255, 255, 255, 255);
  const blackTex = createSolidTexture(gl, 0, 0, 0, 255);
  // Neutral flow mask (0.498 = 127/255) encodes zero displacement for shake/waterflow shaders.
  const noFlowTex = createSolidTexture(gl, 127, 127, 127, 255);
  const noiseTex = createNoiseTexture(gl, false);
  const cloudsTex = createNoiseTexture(gl, true);
  if (whiteTex) builtinTextures.set('util/white', whiteTex);
  if (blackTex) builtinTextures.set('util/black', blackTex);
  if (noFlowTex) builtinTextures.set('util/noflow', noFlowTex);
  if (noiseTex) builtinTextures.set('util/noise', noiseTex);
  if (cloudsTex) builtinTextures.set('util/clouds_256', cloudsTex);

  // Cached compiled WebGLPrograms; null marks a shader that failed compilation so we never retry every frame.
  const programCache = new Map<string, CompiledEffectProgram | null>();
  let disposed = false;

  function getOrCompileProgram(pass: SceneEffectShaderPass): CompiledEffectProgram | null {
    const effectiveCombos = computeEffectivePassCombos(pass);
    const cacheKey = buildProgramCacheKey(pass.shaderKey, effectiveCombos);
    if (programCache.has(cacheKey)) {
      return programCache.get(cacheKey) ?? null;
    }

    const transpiled = transpileWallpaperShaderPair(
      pass.vertexSource,
      pass.fragmentSource,
      effectiveCombos,
    );

    const vertShader = compileSingleShader(
      gl,
      gl.VERTEX_SHADER,
      transpiled.vertex.glsl,
      `${pass.shaderKey}.vert`,
    );
    const fragShader = compileSingleShader(
      gl,
      gl.FRAGMENT_SHADER,
      transpiled.fragment.glsl,
      `${pass.shaderKey}.frag`,
    );
    if (!vertShader || !fragShader) {
      if (vertShader) gl.deleteShader(vertShader);
      if (fragShader) gl.deleteShader(fragShader);
      programCache.set(cacheKey, null);
      return null;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vertShader);
      gl.deleteShader(fragShader);
      programCache.set(cacheKey, null);
      return null;
    }

    gl.attachShader(program, vertShader);
    gl.attachShader(program, fragShader);
    // Lock attribute indices to match EFFECT_QUAD_VERTICES across all transpiled effect shaders.
    gl.bindAttribLocation(program, 0, 'a_Position');
    gl.bindAttribLocation(program, 1, 'a_TexCoord');
    gl.linkProgram(program);
    gl.deleteShader(vertShader);
    gl.deleteShader(fragShader);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn(
        `[agy-wallpaper] Effect program link failed (${pass.shaderKey}):`,
        gl.getProgramInfoLog(program),
      );
      gl.deleteProgram(program);
      programCache.set(cacheKey, null);
      return null;
    }

    const compiledUniforms: CompiledUniformEntry[] = [];
    const resolutionLocations = new Map<number, WebGLUniformLocation>();
    const matrices: WebGLUniformLocation[] = [];
    let screenEntry: { readonly location: WebGLUniformLocation; readonly type: ShaderUniformType } | null =
      null;

    for (const meta of transpiled.uniforms) {
      const location = gl.getUniformLocation(program, meta.name);
      if (!location) {
        continue;
      }

      if (BUILTIN_MATRIX_NAMES.has(meta.name)) {
        matrices.push(location);
        continue;
      }
      if (meta.name === 'g_Screen') {
        screenEntry = { location, type: meta.type };
        continue;
      }
      const resMatch = /^g_Texture(\d+)Resolution$/.exec(meta.name);
      if (resMatch) {
        resolutionLocations.set(Number(resMatch[1]), location);
        continue;
      }
      if (BUILTIN_NON_CUSTOM_NAMES.has(meta.name)) {
        continue;
      }

      const samplerMatch = meta.type === 'sampler2D' ? /^g_Texture(\d+)$/.exec(meta.name) : null;
      compiledUniforms.push({
        meta,
        location,
        materialKeyLower: meta.materialKey ? meta.materialKey.toLowerCase() : null,
        samplerIndex: samplerMatch ? Number(samplerMatch[1]) : null,
      });
    }

    const compiled: CompiledEffectProgram = {
      program,
      uniforms: compiledUniforms,
      resolutionLocations,
      builtinLocations: {
        time: gl.getUniformLocation(program, 'g_Time'),
        pointer: gl.getUniformLocation(program, 'g_PointerPosition'),
        parallax: gl.getUniformLocation(program, 'g_ParallaxPosition'),
        screen: screenEntry,
        matrices,
      },
    };
    programCache.set(cacheKey, compiled);
    return compiled;
  }

  function blitInternal(
    sourceTexture: WebGLTexture | null,
    uvOffsetX: number,
    uvOffsetY: number,
    uvScaleX: number,
    uvScaleY: number,
    swizzle: number,
    solidWhite: boolean,
    flipY: boolean,
    targetFramebuffer: WebGLFramebuffer | null,
    viewportWidth: number,
    viewportHeight: number,
  ): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFramebuffer);
    gl.viewport(0, 0, viewportWidth, viewportHeight);
    gl.disable(gl.BLEND);
    gl.useProgram(blitProgram);
    gl.bindVertexArray(quadVao);

    if (sourceTexture) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    }
    gl.uniform1i(blitUniforms.texture, 0);
    gl.uniform1f(blitUniforms.flipY, flipY ? -1 : 1);
    gl.uniform2f(blitUniforms.uvScale, uvScaleX, uvScaleY);
    gl.uniform2f(blitUniforms.uvOffset, uvOffsetX, uvOffsetY);
    gl.uniform1i(blitUniforms.texSwizzle, swizzle);
    gl.uniform1i(blitUniforms.solidWhite, solidWhite ? 1 : 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function blitToFramebuffer(
    sourceTexture: WebGLTexture,
    flipY: boolean,
    targetFramebuffer: WebGLFramebuffer | null,
    viewportWidth: number,
    viewportHeight: number,
  ): void {
    if (disposed) {
      return;
    }
    blitInternal(
      sourceTexture,
      0,
      0,
      1,
      1,
      0,
      false,
      flipY,
      targetFramebuffer,
      viewportWidth,
      viewportHeight,
    );
  }

  function copySceneRegionToFbo(
    sceneFbo: FboTarget,
    dstFbo: FboTarget,
    uvMin: Vec2,
    uvSize: Vec2,
  ): void {
    if (disposed) {
      return;
    }
    blitInternal(
      sceneFbo.texture,
      uvMin.x,
      uvMin.y,
      uvSize.x,
      uvSize.y,
      0,
      false,
      false,
      dstFbo.framebuffer,
      dstFbo.width,
      dstFbo.height,
    );
  }

  function resolveBuiltinFallback(defaultName: number | string | null): GpuTextureRef | null {
    if (typeof defaultName === 'string') {
      const normalized = defaultName.trim().toLowerCase().replace(/^materials\//, '').replace(/\.tex$/, '');
      const builtin = builtinTextures.get(normalized);
      if (builtin) {
        return builtin;
      }
    }
    return whiteTex;
  }

  function resolvePassSlotTexture(
    slotIndex: number,
    pass: SceneEffectShaderPass,
    effectScopeKey: string,
    baseWidth: number,
    baseHeight: number,
    fboScales: ReadonlyMap<string, number>,
    effectInputRef: GpuTextureRef,
    currentPingPongRef: GpuTextureRef,
    uniformDefault: number | string | null,
    context: EffectRunContext,
  ): GpuTextureRef | null {
    // Explicit effect.json bind rules take highest priority over material/pass texture arrays.
    for (const bind of pass.binds) {
      if (bind.index !== slotIndex) {
        continue;
      }
      if (bind.name === 'previous') {
        return effectInputRef;
      }
      const scale = inferFboScale(bind.name, fboScales);
      const named = fboPool.acquireNamed(
        effectScopeKey,
        bind.name,
        Math.max(1, Math.round(baseWidth / scale)),
        Math.max(1, Math.round(baseHeight / scale)),
      );
      // Unwritten history FBOs (e.g. motionblur frame 1) fall back to current input so frame 1 does not flash black.
      return named && named.hasContent ? fboToTextureRef(named) : effectInputRef;
    }

    const explicitKey = slotIndex < pass.textures.length ? pass.textures[slotIndex] ?? null : null;
    if (explicitKey !== null) {
      const lowerKey = explicitKey.toLowerCase();
      if (lowerKey === 'previous' || lowerKey.startsWith('_rt_imagelayercomposite_')) {
        return effectInputRef;
      }
      if (lowerKey.startsWith('_rt_')) {
        const scale = inferFboScale(explicitKey, fboScales);
        const named = fboPool.acquireNamed(
          effectScopeKey,
          explicitKey,
          Math.max(1, Math.round(baseWidth / scale)),
          Math.max(1, Math.round(baseHeight / scale)),
        );
        return named && named.hasContent ? fboToTextureRef(named) : effectInputRef;
      }
      const builtin = builtinTextures.get(lowerKey);
      if (builtin) {
        return builtin;
      }
      const loaded = context.getTexture(lowerKey);
      if (loaded) {
        return loaded;
      }
    }

    if (slotIndex === 0) {
      return currentPingPongRef;
    }

    return resolveBuiltinFallback(uniformDefault);
  }

  function applyConstantUniform(
    entry: CompiledUniformEntry,
    pass: SceneEffectShaderPass,
    properties: SceneUserProperties,
  ): void {
    let rawValue: number | string | null = null;
    const override =
      (entry.meta.materialKey ? pass.constantValues[entry.meta.materialKey] : undefined) ??
      (entry.materialKeyLower ? pass.constantValues[entry.materialKeyLower] : undefined) ??
      pass.constantValues[entry.meta.name];

    if (override) {
      rawValue = resolveUniformValueBinding(override, properties);
    } else {
      rawValue = entry.meta.defaultValue;
    }

    const components = parseNumericComponents(rawValue);
    if (!components) {
      return;
    }

    switch (entry.meta.type) {
      case 'float':
        gl.uniform1f(entry.location, components[0]!);
        break;
      case 'int':
        gl.uniform1i(entry.location, Math.trunc(components[0]!));
        break;
      case 'vec2':
        gl.uniform2f(
          entry.location,
          components[0]!,
          components[1] ?? components[0]!,
        );
        break;
      case 'vec3':
        gl.uniform3f(
          entry.location,
          components[0]!,
          components[1] ?? components[0]!,
          components[2] ?? components[0]!,
        );
        break;
      case 'vec4':
        gl.uniform4f(
          entry.location,
          components[0]!,
          components[1] ?? components[0]!,
          components[2] ?? components[0]!,
          components[3] ?? 1,
        );
        break;
      default:
        break;
    }
  }

  function runLayerEffects(
    sourceTexture: GpuTextureRef | null,
    targetWidth: number,
    targetHeight: number,
    effects: readonly SceneLayerEffect[],
    context: EffectRunContext,
  ): FboTarget | null {
    if (disposed || effects.length === 0) {
      return null;
    }

    const clamped = clampFboDimensions(targetWidth, targetHeight);
    const pingPong = fboPool.acquirePingPong(clamped.width, clamped.height);
    if (!pingPong) {
      return null;
    }

    // Seed ping-pong A with a clean RGBA8, unpadded, top-at-V=0 copy of the layer's source texture.
    if (sourceTexture) {
      blitInternal(
        sourceTexture.texture,
        0,
        0,
        sourceTexture.uvScale.x,
        sourceTexture.uvScale.y,
        sourceTexture.swizzle,
        false,
        false,
        pingPong.a.framebuffer,
        pingPong.a.width,
        pingPong.a.height,
      );
    } else {
      blitInternal(
        null,
        0,
        0,
        1,
        1,
        0,
        true,
        false,
        pingPong.a.framebuffer,
        pingPong.a.width,
        pingPong.a.height,
      );
    }

    let currentFbo: FboTarget = pingPong.a;

    for (const effect of effects) {
      const fboScales = new Map<string, number>();
      for (const spec of effect.fbos) {
        fboScales.set(spec.name, spec.scale);
      }

      // Freeze "previous" for all passes inside this effect (e.g. blur_combine reads the pre-blur image).
      const effectInputRef = fboToTextureRef(currentFbo);

      for (const pass of effect.passes) {
        if (pass.kind === 'copy') {
          const srcScale = inferFboScale(pass.sourceFbo, fboScales);
          const dstScale = inferFboScale(pass.targetFbo, fboScales);
          const srcFbo =
            pass.sourceFbo === 'previous'
              ? currentFbo
              : fboPool.acquireNamed(
                  effect.scopeKey,
                  pass.sourceFbo,
                  Math.max(1, Math.round(clamped.width / srcScale)),
                  Math.max(1, Math.round(clamped.height / srcScale)),
                );
          const dstFbo = fboPool.acquireNamed(
            effect.scopeKey,
            pass.targetFbo,
            Math.max(1, Math.round(clamped.width / dstScale)),
            Math.max(1, Math.round(clamped.height / dstScale)),
          );
          if (srcFbo && dstFbo) {
            blitToFramebuffer(srcFbo.texture, false, dstFbo.framebuffer, dstFbo.width, dstFbo.height);
            dstFbo.hasContent = true;
          }
          continue;
        }

        const compiled = getOrCompileProgram(pass);
        if (!compiled) {
          continue;
        }

        let outputFbo: FboTarget | null;
        let writesToPingPong = false;
        if (pass.targetFbo) {
          const scale = inferFboScale(pass.targetFbo, fboScales);
          outputFbo = fboPool.acquireNamed(
            effect.scopeKey,
            pass.targetFbo,
            Math.max(1, Math.round(clamped.width / scale)),
            Math.max(1, Math.round(clamped.height / scale)),
          );
        } else {
          outputFbo = currentFbo === pingPong.a ? pingPong.b : pingPong.a;
          writesToPingPong = true;
        }

        if (!outputFbo) {
          continue;
        }

        const currentPingPongRef = fboToTextureRef(currentFbo);
        gl.bindFramebuffer(gl.FRAMEBUFFER, outputFbo.framebuffer);
        gl.viewport(0, 0, outputFbo.width, outputFbo.height);
        gl.disable(gl.BLEND);
        gl.useProgram(compiled.program);
        gl.bindVertexArray(quadVao);

        // Built-in matrices & timing/pointer uniforms.
        for (const matLoc of compiled.builtinLocations.matrices) {
          gl.uniformMatrix4fv(matLoc, false, IDENTITY_MAT4);
        }
        if (compiled.builtinLocations.time) {
          gl.uniform1f(compiled.builtinLocations.time, context.timeSec);
        }
        if (compiled.builtinLocations.pointer) {
          gl.uniform2f(
            compiled.builtinLocations.pointer,
            context.pointerNormalized.x,
            context.pointerNormalized.y,
          );
        }
        if (compiled.builtinLocations.parallax) {
          gl.uniform2f(
            compiled.builtinLocations.parallax,
            context.parallaxPosition.x,
            context.parallaxPosition.y,
          );
        }
        if (compiled.builtinLocations.screen) {
          const { location, type } = compiled.builtinLocations.screen;
          const sw = context.screenSize.x;
          const sh = context.screenSize.y;
          if (type === 'vec2') {
            gl.uniform2f(location, sw, sh);
          } else if (type === 'vec3') {
            gl.uniform3f(location, sw, sh, sw / Math.max(1, sh));
          } else if (type === 'vec4') {
            gl.uniform4f(location, sw, sh, sw / Math.max(1, sh), 1);
          }
        }

        const boundSlotRefs = new Map<number, GpuTextureRef>();

        for (const entry of compiled.uniforms) {
          if (entry.samplerIndex !== null) {
            const texRef = resolvePassSlotTexture(
              entry.samplerIndex,
              pass,
              effect.scopeKey,
              clamped.width,
              clamped.height,
              fboScales,
              effectInputRef,
              currentPingPongRef,
              entry.meta.defaultValue,
              context,
            );
            if (texRef) {
              gl.activeTexture(gl.TEXTURE0 + entry.samplerIndex);
              gl.bindTexture(gl.TEXTURE_2D, texRef.texture);
              gl.uniform1i(entry.location, entry.samplerIndex);
              boundSlotRefs.set(entry.samplerIndex, texRef);
            }
          } else {
            applyConstantUniform(entry, pass, context.properties);
          }
        }

        for (const [slotIndex, resLoc] of compiled.resolutionLocations) {
          const ref =
            boundSlotRefs.get(slotIndex) ??
            (slotIndex === 0 ? currentPingPongRef : whiteTex);
          if (ref) {
            gl.uniform4f(resLoc, ref.width, ref.height, ref.imageWidth, ref.imageHeight);
          }
        }

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        outputFbo.hasContent = true;

        if (writesToPingPong) {
          currentFbo = outputFbo;
        }
      }
    }

    return currentFbo;
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;

    for (const compiled of programCache.values()) {
      if (compiled) {
        gl.deleteProgram(compiled.program);
      }
    }
    programCache.clear();

    for (const builtin of builtinTextures.values()) {
      gl.deleteTexture(builtin.texture);
    }
    builtinTextures.clear();

    gl.bindVertexArray(null);
    gl.deleteBuffer(quadVbo);
    gl.deleteVertexArray(quadVao);
    gl.deleteProgram(blitProgram);
  }

  return {
    runLayerEffects,
    blitToFramebuffer,
    copySceneRegionToFbo,
    dispose,
  };
}
