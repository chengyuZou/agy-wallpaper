// Built-in Wallpaper Engine GLSL helper headers expanded for #include "..." directives.
// Written in WebGL2 GLSL ES 3.00 so all effect shaders compile directly under #version 300 es.

const COMMON_HEADER = `
#define M_PI 3.14159265358979323846
// Wallpaper Engine defines M_PI_2 as 2 * PI (full turn), unlike C math.h's PI / 2.
#define M_PI_2 6.28318530717958647692
#define M_PI_4 0.78539816339744830962

#define FORMAT_RGBA8888 0
#define FORMAT_DXT5 4
#define FORMAT_DXT3 6
#define FORMAT_DXT1 7
#define FORMAT_RG88 8
#define FORMAT_R8 9

#define CAST2(x) vec2(x)
#define CAST3(x) vec3(x)
#define CAST4(x) vec4(x)
#define CAST3X3(x) mat3(x)

#define texSample2D agyTexSample2D
#define texSample2DLod(s, uv, lod) textureLod(s, uv, lod)
#define texSample2DProj(s, uv) textureProj(s, uv)

vec4 agyTexSample2D(sampler2D s, vec2 uv) { return texture(s, uv); }
vec4 agyTexSample2D(sampler2D s, vec4 uv) { return texture(s, uv.xy); }

#define frac(x) fract(x)
#define saturate(x) clamp(x, 0.0, 1.0)
#define lerp(a, b, t) mix(a, b, t)
#define ddx(x) dFdx(x)
#define ddy(x) dFdy(x)

float atan2(float y, float x) {
  return atan(y, x);
}

vec2 mul(vec2 v, mat2 m) { return m * v; }
vec3 mul(vec3 v, mat3 m) { return m * v; }
vec4 mul(vec4 v, mat4 m) { return m * v; }
vec2 mul(mat2 m, vec2 v) { return m * v; }
vec3 mul(mat3 m, vec3 v) { return m * v; }
vec4 mul(mat4 m, vec4 v) { return m * v; }
mat2 mul(mat2 a, mat2 b) { return a * b; }
mat3 mul(mat3 a, mat3 b) { return a * b; }
mat4 mul(mat4 a, mat4 b) { return a * b; }

vec2 rotateVec2(vec2 v, float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return vec2(v.x * c - v.y * s, v.x * s + v.y * c);
}

float greyscale(vec3 color) {
  return dot(color, vec3(0.299, 0.587, 0.114));
}

float max3(vec3 v) {
  return max(v.x, max(v.y, v.z));
}

float min3(vec3 v) {
  return min(v.x, min(v.y, v.z));
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

// HLSL compatibility overloads (named agy* to avoid redeclaring GLSL ES 3.00 built-ins).
float agyMix(float a, float b, float t) { return mix(a, b, t); }
vec2 agyMix(vec2 a, vec2 b, float t) { return mix(a, b, t); }
vec3 agyMix(vec3 a, vec3 b, float t) { return mix(a, b, t); }
vec4 agyMix(vec4 a, vec4 b, float t) { return mix(a, b, t); }
vec2 agyMix(vec2 a, vec2 b, vec2 t) { return mix(a, b, t); }
vec3 agyMix(vec3 a, vec3 b, vec3 t) { return mix(a, b, t); }
vec4 agyMix(vec4 a, vec4 b, vec4 t) { return mix(a, b, t); }
vec3 agyMix(vec4 a, vec3 b, float t) { return mix(a.rgb, b, t); }
vec3 agyMix(vec3 a, vec4 b, float t) { return mix(a, b.rgb, t); }
float agyMix(int a, float b, float t) { return mix(float(a), b, t); }
float agyMix(float a, int b, float t) { return mix(a, float(b), t); }
float agyMix(float a, float b, int t) { return mix(a, b, float(t)); }
vec2 agyMix(vec2 a, vec2 b, int t) { return mix(a, b, float(t)); }
vec3 agyMix(vec3 a, vec3 b, int t) { return mix(a, b, float(t)); }
vec4 agyMix(vec4 a, vec4 b, int t) { return mix(a, b, float(t)); }
float agyMax(float a, float b) { return max(a, b); }
float agyMax(float a, int b) { return max(a, float(b)); }
float agyMax(int a, float b) { return max(float(a), b); }
int agyMax(int a, int b) { return max(a, b); }
vec2 agyMax(vec2 a, vec2 b) { return max(a, b); }
vec3 agyMax(vec3 a, vec3 b) { return max(a, b); }
vec4 agyMax(vec4 a, vec4 b) { return max(a, b); }
vec2 agyMax(vec2 a, float b) { return max(a, b); }
vec3 agyMax(vec3 a, float b) { return max(a, b); }
vec4 agyMax(vec4 a, float b) { return max(a, b); }
`;

const COMMON_BLENDING_HEADER = `
#include "common.h"

vec3 agyBlendColorBurn(vec3 base, vec3 blend) {
  return mix(
    max(vec3(0.0), vec3(1.0) - (vec3(1.0) - base) / max(blend, vec3(0.0001))),
    vec3(0.0),
    step(blend, vec3(0.0))
  );
}

vec3 agyBlendColorDodge(vec3 base, vec3 blend) {
  return mix(
    min(vec3(1.0), base / max(vec3(1.0) - blend, vec3(0.0001))),
    vec3(1.0),
    step(vec3(1.0), blend)
  );
}

vec3 agyBlendOverlay(vec3 base, vec3 blend) {
  return mix(2.0 * base * blend, vec3(1.0) - 2.0 * (vec3(1.0) - base) * (vec3(1.0) - blend), step(vec3(0.5), base));
}

vec3 agyBlendSoftLight(vec3 base, vec3 blend) {
  return mix(
    2.0 * base * blend + base * base * (vec3(1.0) - 2.0 * blend),
    sqrt(max(base, vec3(0.0))) * (2.0 * blend - vec3(1.0)) + 2.0 * base * (vec3(1.0) - blend),
    step(vec3(0.5), blend)
  );
}

vec3 agyBlendVividLight(vec3 base, vec3 blend) {
  return mix(
    agyBlendColorBurn(base, 2.0 * blend),
    agyBlendColorDodge(base, 2.0 * (blend - vec3(0.5))),
    step(vec3(0.5), blend)
  );
}

vec3 agyBlendPinLight(vec3 base, vec3 blend) {
  return mix(min(base, 2.0 * blend), max(base, 2.0 * (blend - vec3(0.5))), step(vec3(0.5), blend));
}

vec3 ApplyBlending(int blendMode, vec3 base, vec3 blend, float opacity) {
  vec3 result = blend;
  if (blendMode == 1) {
    result = min(base, blend);
  } else if (blendMode == 2) {
    result = base * blend;
  } else if (blendMode == 3) {
    result = agyBlendColorBurn(base, blend);
  } else if (blendMode == 4) {
    result = max(base + blend - vec3(1.0), vec3(0.0));
  } else if (blendMode == 5) {
    result = greyscale(blend) < greyscale(base) ? blend : base;
  } else if (blendMode == 6) {
    result = max(base, blend);
  } else if (blendMode == 7) {
    result = vec3(1.0) - (vec3(1.0) - base) * (vec3(1.0) - blend);
  } else if (blendMode == 8) {
    result = agyBlendColorDodge(base, blend);
  } else if (blendMode == 9 || blendMode == 31) {
    result = base + blend;
  } else if (blendMode == 10) {
    result = greyscale(blend) > greyscale(base) ? blend : base;
  } else if (blendMode == 11) {
    result = agyBlendOverlay(base, blend);
  } else if (blendMode == 12) {
    result = agyBlendSoftLight(base, blend);
  } else if (blendMode == 13) {
    result = agyBlendOverlay(blend, base);
  } else if (blendMode == 14) {
    result = agyBlendVividLight(base, blend);
  } else if (blendMode == 15) {
    result = clamp(base + 2.0 * blend - vec3(1.0), 0.0, 1.0);
  } else if (blendMode == 16) {
    result = agyBlendPinLight(base, blend);
  } else if (blendMode == 17) {
    result = step(vec3(1.0), base + blend);
  } else if (blendMode == 18) {
    result = abs(base - blend);
  } else if (blendMode == 19) {
    result = base + blend - 2.0 * base * blend;
  } else if (blendMode == 20) {
    result = max(base - blend, vec3(0.0));
  } else if (blendMode == 21) {
    result = base / max(blend, vec3(0.0001));
  } else if (blendMode == 22) {
    vec3 bHsv = rgb2hsv(base);
    vec3 fHsv = rgb2hsv(blend);
    result = hsv2rgb(vec3(fHsv.x, bHsv.y, bHsv.z));
  } else if (blendMode == 23) {
    vec3 bHsv = rgb2hsv(base);
    vec3 fHsv = rgb2hsv(blend);
    result = hsv2rgb(vec3(bHsv.x, fHsv.y, bHsv.z));
  } else if (blendMode == 24) {
    vec3 bHsv = rgb2hsv(base);
    vec3 fHsv = rgb2hsv(blend);
    result = hsv2rgb(vec3(fHsv.x, fHsv.y, bHsv.z));
  } else if (blendMode == 25) {
    vec3 bHsv = rgb2hsv(base);
    vec3 fHsv = rgb2hsv(blend);
    result = hsv2rgb(vec3(bHsv.x, bHsv.y, fHsv.z));
  } else if (blendMode == 26) {
    result = base + blend;
  }
  return mix(base, result, saturate(opacity));
}
`;

// Projective homography mapping the unit square [0,1]^2 onto quad corners (p0, p1, p2, p3).
const COMMON_PERSPECTIVE_HEADER = `
#include "common.h"

mat3 squareToQuad(vec2 p0, vec2 p1, vec2 p2, vec2 p3) {
  vec2 d1 = p1 - p2;
  vec2 d2 = p3 - p2;
  vec2 s = p0 - p1 + p2 - p3;
  float denom = d1.x * d2.y - d2.x * d1.y;
  float g = abs(denom) > 1e-6 ? (s.x * d2.y - d2.x * s.y) / denom : 0.0;
  float h = abs(denom) > 1e-6 ? (d1.x * s.y - s.x * d1.y) / denom : 0.0;
  float a = p1.x - p0.x + g * p1.x;
  float b = p3.x - p0.x + h * p3.x;
  float c = p0.x;
  float d = p1.y - p0.y + g * p1.y;
  float e = p3.y - p0.y + h * p3.y;
  float f = p0.y;
  return mat3(
    a, d, g,
    b, e, h,
    c, f, 1.0
  );
}
`;

const COMMON_BLUR_HEADER = `
#include "common.h"

vec4 agyBlur13a(sampler2D tex, vec2 uv, vec2 stepOffset) {
  return
    texSample2D(tex, uv - stepOffset * 6.0) * 0.006299 +
    texSample2D(tex, uv - stepOffset * 5.0) * 0.017298 +
    texSample2D(tex, uv - stepOffset * 4.0) * 0.039533 +
    texSample2D(tex, uv - stepOffset * 3.0) * 0.075189 +
    texSample2D(tex, uv - stepOffset * 2.0) * 0.119007 +
    texSample2D(tex, uv - stepOffset) * 0.156756 +
    texSample2D(tex, uv) * 0.171834 +
    texSample2D(tex, uv + stepOffset) * 0.156756 +
    texSample2D(tex, uv + stepOffset * 2.0) * 0.119007 +
    texSample2D(tex, uv + stepOffset * 3.0) * 0.075189 +
    texSample2D(tex, uv + stepOffset * 4.0) * 0.039533 +
    texSample2D(tex, uv + stepOffset * 5.0) * 0.017298 +
    texSample2D(tex, uv + stepOffset * 6.0) * 0.006299;
}

vec4 agyBlur7a(sampler2D tex, vec2 uv, vec2 stepOffset) {
  return
    texSample2D(tex, uv - stepOffset * 3.0) * 0.071303 +
    texSample2D(tex, uv - stepOffset * 2.0) * 0.131514 +
    texSample2D(tex, uv - stepOffset) * 0.189879 +
    texSample2D(tex, uv) * 0.214607 +
    texSample2D(tex, uv + stepOffset) * 0.189879 +
    texSample2D(tex, uv + stepOffset * 2.0) * 0.131514 +
    texSample2D(tex, uv + stepOffset * 3.0) * 0.071303;
}

vec4 agyBlur3a(sampler2D tex, vec2 uv, vec2 stepOffset) {
  return
    texSample2D(tex, uv - stepOffset) * 0.27901 +
    texSample2D(tex, uv) * 0.44198 +
    texSample2D(tex, uv + stepOffset) * 0.27901;
}

#define blur13a(uv, stepOffset) agyBlur13a(g_Texture0, uv, stepOffset)
#define blur7a(uv, stepOffset) agyBlur7a(g_Texture0, uv, stepOffset)
#define blur3a(uv, stepOffset) agyBlur3a(g_Texture0, uv, stepOffset)
`;

const COMMON_FRAGMENT_HEADER = `
#include "common.h"
`;

const COMMON_COMPOSITE_HEADER = `
#include "common_blending.h"

vec2 ApplyCompositeOffset(vec2 uv, vec2 resolution) {
  return uv;
}

vec4 ApplyComposite(vec4 baseColor, vec4 effectColor) {
#if defined(COMPOSITEMONO) && COMPOSITEMONO == 1
  effectColor.rgb = vec3(greyscale(effectColor.rgb));
#endif
#if defined(COMPOSITE) && COMPOSITE == 1
  return vec4(ApplyBlending(BLENDMODE, baseColor.rgb, effectColor.rgb, effectColor.a), max(baseColor.a, effectColor.a));
#elif defined(COMPOSITE) && COMPOSITE == 2
  return mix(effectColor, baseColor, baseColor.a);
#elif defined(COMPOSITE) && COMPOSITE == 3
  return vec4(baseColor.rgb, baseColor.a * (1.0 - effectColor.a));
#else
  return effectColor;
#endif
}
`;

export const BUILTIN_SHADER_HEADERS: Readonly<Record<string, string>> = {
  'common.h': COMMON_HEADER,
  'common_blending.h': COMMON_BLENDING_HEADER,
  'common_perspective.h': COMMON_PERSPECTIVE_HEADER,
  'common_blur.h': COMMON_BLUR_HEADER,
  'common_fragment.h': COMMON_FRAGMENT_HEADER,
  'common_composite.h': COMMON_COMPOSITE_HEADER,
};
