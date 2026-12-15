import { describe, expect, it } from 'vitest';
import { transpileWallpaperShaderPair } from '../../../injector/src/renderers/scene/effects/shader-transpiler.js';

describe('transpileWallpaperShaderPair', () => {
  it('shares combos across stages, defaults undefined #if flags without redefining macros, and parses uniform metadata', () => {
    const vert = `
// [COMBO] {"combo":"KERNEL","default":2}
attribute vec3 a_Position;
attribute vec2 a_TexCoord;
varying vec4 v_TexCoord;
uniform mat4 g_ModelViewProjectionMatrix;
void main() {
  gl_Position = mul(vec4(a_Position, 1.0), g_ModelViewProjectionMatrix);
  v_TexCoord.xy = a_TexCoord;
#if VERTICAL
  v_TexCoord.z = 0;
#else
  v_TexCoord.w = 0.0f;
#endif
}
`;

    const frag = `
#include "common_blending.h"
#define CUSTOM_MODE 1
varying vec2 v_TexCoord;
uniform sampler2D g_Texture0; // {"hidden":true}
uniform sampler2D g_Texture1; // {"combo":"MASK","mode":"opacitymask"}
uniform float g_Speed; // {"material":"speed","default":5}
void main() {
  vec4 sample = texSample2D(g_Texture0, v_TexCoord);
  float value = 1e-6 + sample.r * 2 - 1;
#if KERNEL == 2 && CUSTOM_MODE == 1
  sample.rgb = ApplyBlending(BLENDMODE, sample.rgb, vec3(value), 1.0);
#endif
  gl_FragColor = sample;
}
`;

    const pair = transpileWallpaperShaderPair(vert, frag, { BLENDMODE: 9 });

    expect(pair.combos['KERNEL']).toBe(2);
    expect(pair.combos['BLENDMODE']).toBe(9);
    expect(pair.uniforms).toEqual([
      {
        name: 'g_ModelViewProjectionMatrix',
        type: 'mat4',
        materialKey: null,
        defaultValue: null,
        comboName: null,
      },
      {
        name: 'g_Texture0',
        type: 'sampler2D',
        materialKey: null,
        defaultValue: null,
        comboName: null,
      },
      {
        name: 'g_Texture1',
        type: 'sampler2D',
        materialKey: null,
        defaultValue: null,
        comboName: 'MASK',
      },
      {
        name: 'g_Speed',
        type: 'float',
        materialKey: 'speed',
        defaultValue: 5,
        comboName: null,
      },
    ]);

    // Vertex/fragment varying width mismatch (vec4 -> vec2) is bridged via agy_v_v_TexCoord.
    expect(pair.vertex.glsl).toContain('out vec4 agy_v_v_TexCoord;');
    expect(pair.fragment.glsl).toContain('in vec4 agy_v_v_TexCoord;');
    expect(pair.fragment.glsl).toContain('vec2 v_TexCoord = agy_v_v_TexCoord.xy;');

    // Undefined #if flags default to 0, while shader-defined CUSTOM_MODE is never redefined.
    expect(pair.vertex.glsl).toContain('#define VERTICAL 0');
    expect(pair.fragment.glsl).not.toContain('#define CUSTOM_MODE 0');
    expect(pair.fragment.glsl).toContain('#define KERNEL 2');

    // Reserved keyword "sample" is renamed and float literals/scientific notation are preserved cleanly.
    expect(pair.fragment.glsl).toContain('vec4 agy_sample =');
    expect(pair.fragment.glsl).toContain('1e-6 + agy_sample.r * 2.0 - 1.0');
    expect(pair.fragment.glsl).toContain('agy_FragColor = agy_sample;');
    expect(pair.vertex.glsl).toContain('agy_v_v_TexCoord.z = 0.0;');
    expect(pair.vertex.glsl).toContain('agy_v_v_TexCoord.w = 0.0;');
  });

  it('copies mutated fragment varyings into a local variable and drops stray #endif directives', () => {
    const vert = `
attribute vec3 a_Position;
attribute vec2 a_TexCoord;
varying vec2 v_TexCoord;
void main() {
  gl_Position = vec4(a_Position, 1.0);
  v_TexCoord = a_TexCoord;
#endif
}
`;

    const frag = `
varying vec2 v_TexCoord;
uniform sampler2D g_Texture0;
void main() {
  v_TexCoord = v_TexCoord * 2 - 1;
  gl_FragColor = texSample2D(g_Texture0, v_TexCoord);
}
`;

    const pair = transpileWallpaperShaderPair(vert, frag);

    expect(pair.vertex.glsl).not.toContain('#endif');
    expect(pair.vertex.glsl).toContain('out vec2 agy_v_v_TexCoord;');
    expect(pair.fragment.glsl).toContain('in vec2 agy_v_v_TexCoord;');
    expect(pair.fragment.glsl).toContain('vec2 v_TexCoord = agy_v_v_TexCoord;');
  });
});
