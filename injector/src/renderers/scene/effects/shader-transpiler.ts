import { BUILTIN_SHADER_HEADERS } from './shader-headers.js';

export type ShaderStage = 'vertex' | 'fragment';

export type ShaderUniformType = 'float' | 'int' | 'vec2' | 'vec3' | 'vec4' | 'mat3' | 'mat4' | 'sampler2D';

export interface ParsedUniformMeta {
  // GLSL uniform identifier in shader source (e.g. "g_Speed").
  readonly name: string;
  readonly type: ShaderUniformType;
  // Key used in effect.json / material constantshadervalues (e.g. "speed").
  readonly materialKey: string | null;
  // Raw default value from the trailing JSON annotation (number, string, or null).
  readonly defaultValue: number | string | null;
  // Optional combo flag enabled when this sampler slot is bound (e.g. "MASK").
  readonly comboName: string | null;
}

export interface TranspileShaderOptions {
  readonly stage: ShaderStage;
  readonly source: string;
  // Explicit combo values from material/effect pass overrides (take precedence over // [COMBO] defaults).
  readonly combos?: Readonly<Record<string, number>>;
}

export interface TranspiledShader {
  readonly glsl: string;
  readonly uniforms: readonly ParsedUniformMeta[];
  readonly comboDefaults: Readonly<Record<string, number>>;
}

export interface TranspiledShaderPair {
  readonly vertex: TranspiledShader;
  readonly fragment: TranspiledShader;
  readonly uniforms: readonly ParsedUniformMeta[];
  readonly combos: Readonly<Record<string, number>>;
}

const SUPPORTED_UNIFORM_TYPES = new Set<string>([
  'float',
  'int',
  'vec2',
  'vec3',
  'vec4',
  'mat3',
  'mat4',
  'sampler2D',
]);

function tryParseAnnotationJson(rawJson: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(rawJson.trim());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Some workshop authors emit trailing commas or duplicate keys; ignore malformed comment metadata.
  }
  return null;
}

function extractCombosAndUniforms(source: string): {
  readonly comboDefaults: Record<string, number>;
  readonly uniforms: ParsedUniformMeta[];
} {
  const comboDefaults: Record<string, number> = {};
  const uniforms: ParsedUniformMeta[] = [];
  const seenUniforms = new Set<string>();

  for (const rawLine of source.split('\n')) {
    const comboMatch = /\/\/\s*\[COMBO\]\s*(\{.*\})/.exec(rawLine);
    if (comboMatch) {
      const meta = tryParseAnnotationJson(comboMatch[1]!);
      const comboName = typeof meta?.['combo'] === 'string' ? meta['combo'].trim() : '';
      const defaultVal = meta?.['default'];
      if (comboName && typeof defaultVal === 'number' && Number.isFinite(defaultVal)) {
        comboDefaults[comboName] = Math.trunc(defaultVal);
      }
      continue;
    }

    const uniformMatch = /^\s*uniform\s+(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;(?:\s*\/\/\s*(\{.*\}))?/.exec(
      rawLine,
    );
    if (uniformMatch) {
      const rawType = uniformMatch[1]!;
      const name = uniformMatch[2]!;
      if (!SUPPORTED_UNIFORM_TYPES.has(rawType) || seenUniforms.has(name)) {
        continue;
      }
      seenUniforms.add(name);

      const meta = uniformMatch[3] ? tryParseAnnotationJson(uniformMatch[3]) : null;
      const materialKey =
        typeof meta?.['material'] === 'string' && meta['material'].trim().length > 0
          ? meta['material'].trim()
          : null;
      const rawDefault = meta?.['default'];
      const defaultValue =
        typeof rawDefault === 'number' || typeof rawDefault === 'string' ? rawDefault : null;
      const comboName =
        typeof meta?.['combo'] === 'string' && meta['combo'].trim().length > 0
          ? meta['combo'].trim()
          : null;

      uniforms.push({
        name,
        type: rawType as ShaderUniformType,
        materialKey,
        defaultValue,
        comboName,
      });
    }
  }

  return { comboDefaults, uniforms };
}

function stripComments(source: string): string {
  // Remove block comments first, then line comments (safe because GLSL has no string literals outside #include).
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function expandIncludes(source: string, included: Set<string>): string {
  return source.replace(/^\s*#include\s+"([^"]+)"\s*$/gm, (_match, rawName: string) => {
    const normalized = rawName.trim().toLowerCase();
    if (included.has(normalized)) {
      return '';
    }
    included.add(normalized);

    const headerBody = BUILTIN_SHADER_HEADERS[normalized];
    if (!headerBody) {
      return '';
    }
    return expandIncludes(headerBody, included);
  });
}

function collectDefinedMacros(source: string): Set<string> {
  const defined = new Set<string>();
  for (const match of source.matchAll(/^\s*#define\s+([A-Za-z_]\w*)\b/gm)) {
    defined.add(match[1]!);
  }
  return defined;
}

// Collects macro identifiers referenced in #if / #elif lines so undefined Wallpaper Engine
// combos default to 0 (valid in HLSL/C, syntax error in GLSL ES 3.00).
function collectPreprocessorConditionIdentifiers(source: string): Set<string> {
  const names = new Set<string>();
  const skip = new Set(['defined', 'GL_ES', 'HLSL', 'HLSL_SM30', 'SHADER_MODEL']);

  for (const line of source.split('\n')) {
    const match = /^\s*#(?:if|elif)\b(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const expr = match[1]!;
    // Skip identifiers inside defined(FOO) so #ifdef/#if defined(X) checks stay truthful.
    const withoutDefined = expr.replace(/\bdefined\s*(?:\(\s*[A-Za-z_]\w*\s*\)|[A-Za-z_]\w*)/g, ' ');
    for (const identMatch of withoutDefined.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
      const name = identMatch[1]!;
      if (!skip.has(name)) {
        names.add(name);
      }
    }
  }

  return names;
}

// Drops stray unmatched #endif lines left by loose HLSL workshop shaders (GLSL ES rejects them).
function stripUnmatchedEndifs(code: string): string {
  let depth = 0;
  return code
    .split('\n')
    .filter((line) => {
      if (/^\s*#(?:if|ifdef|ifndef)\b/.test(line)) {
        depth += 1;
        return true;
      }
      if (/^\s*#endif\b/.test(line)) {
        if (depth <= 0) {
          return false;
        }
        depth -= 1;
        return true;
      }
      return true;
    })
    .join('\n');
}

// Promotes bare integer literals in float/vector contexts (HLSL allows "vec * 2 - 1" and "v.z = 0;",
// while WebGL2 GLSL ES 3.00 requires explicit floats). Leaves #directives, for-headers, and int lines untouched.
function fixFloatIntLiterals(code: string): string {
  const intVarNames = new Set<string>();
  for (const match of code.matchAll(/\b(?:const\s+)?int\s+([A-Za-z_]\w*)\b/g)) {
    intVarNames.add(match[1]!);
  }
  for (const match of code.matchAll(/\bfor\s*\(\s*int\s+([A-Za-z_]\w*)\b/g)) {
    intVarNames.add(match[1]!);
  }

  return code
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (
        trimmed.startsWith('#') ||
        trimmed.startsWith('for') ||
        /^\s*(?:const\s+)?(?:int|uint|bool)\b/.test(line) ||
        /\b(?:case|return\s+0\s*;)\b/.test(line)
      ) {
        return line;
      }

      let fixed = line;
      // "float x = 0;" / "const float x = 16;" / "v_TexCoord.z = 0;" / "i_Factor = 1;"
      fixed = fixed.replace(
        /(\b(?:const\s+)?float\s+[A-Za-z_]\w*\s*=\s*)(-?\d+)(?=\s*[;,)])/g,
        '$1$2.0',
      );
      fixed = fixed.replace(/(\.[xyzwrgba]+\s*=\s*)(-?\d+)(?=\s*;)/g, '$1$2.0');
      fixed = fixed.replace(
        /^(\s*([A-Za-z_]\w*)\s*=\s*)(-?\d+)(\s*;)/,
        (full, lhs: string, varName: string, num: string, semi: string) =>
          intVarNames.has(varName) ? full : `${lhs}${num}.0${semi}`,
      );
      fixed = fixed.replace(
        /(\b[A-Za-z_]\w*\s*(?:\*=|\/=|\+=|-=)\s*)(\d+)(?=\s*[;,)])/g,
        (full, lhs: string, num: string) => {
          const varName = lhs.trim().split(/\W+/)[0] ?? '';
          return intVarNames.has(varName) ? full : `${lhs}${num}.0`;
        },
      );

      // Wrap bare int variable names inside float expressions when used with float operators
      // (e.g. "const float sampleDrop = sampleCount - 1;", "sample * (i / sampleDrop)").
      if (/\bconst\s+float\b/.test(fixed)) {
        fixed = fixed.replace(/=\s*([A-Za-z_]\w*)\s*-\s*1\s*;/g, '= float($1) - 1.0;');
      }
      for (const intName of intVarNames) {
        fixed = fixed.replace(
          new RegExp(`\\(\\s*${intName}\\s*\\/\\s*([A-Za-z_]\\w*)\\s*\\)`, 'g'),
          (_m, rhs: string) => (intVarNames.has(rhs) ? `(${intName} / ${rhs})` : `(float(${intName}) / ${rhs})`),
        );
      }

      // Binary float-context literals like "* 2", "/ 2", "+ 1", "- 1", "30 / 4.0", "1 - x"
      // while skipping array subscripts "[0]", scientific notation "1e-6", comparisons, and int vars.
      const mentionsIntVar = Array.from(intVarNames).some((name) =>
        new RegExp(`\\b${name}\\b`).test(fixed),
      );
      if (!mentionsIntVar && !/(?:==|!=|<=|>=|<<|>>|&&|\|\|)/.test(fixed)) {
        for (let pass = 0; pass < 2; pass++) {
          fixed = fixed.replace(
            /([)\w])(\s*[*\/+-]\s*)(?<![\w.])(\d+)(?![\w.\]]|\s*[=<>])/g,
            (full, lhs: string, op: string, num: string, offset: number, sourceLine: string) => {
              // Preserve scientific notation such as "1e-6" or "2.5E+3" (digit + e/E + tight sign).
              const prevChar = offset > 0 ? sourceLine[offset - 1] ?? '' : '';
              if (
                (lhs === 'e' || lhs === 'E') &&
                /\d/.test(prevChar) &&
                (op === '+' || op === '-')
              ) {
                return full;
              }
              return `${lhs}${op}${num}.0`;
            },
          );
          fixed = fixed.replace(
            /(?<![\w.\[])(?<!\d[eE][+-])(\d+)(?![\w.])(\s*[*\/+-]\s*)(\d+\.\d+|[A-Za-z_(])/g,
            '$1.0$2$3',
          );
        }
      }

      return fixed;
    })
    .join('\n');
}

// Rewrites Wallpaper Engine's GLSL-100 / HLSL hybrid tokens into valid WebGL2 GLSL ES 3.00.
function rewriteShaderBody(body: string, stage: ShaderStage): string {
  let code = stripUnmatchedEndifs(body);

  // Strip HLSL float literal suffixes (e.g. "0.0f", "1.5F", ".5f") which GLSL ES rejects.
  code = code.replace(/(?<![\w.])(\d+\.\d*|\.\d+)[fF]\b/g, '$1');
  code = code.replace(/(?<![\w.])(\d+)[fF]\b/g, '$1.0');

  // Rename GLSL ES 3.00 reserved keywords that Wallpaper Engine shaders use as variable names.
  code = code.replace(/(?<!\.)\bsample\b/g, 'agy_sample');

  // Normalize occasional HLSL vector/storage qualifiers used by workshop shaders.
  code = code
    .replace(/\bfloat2\b/g, 'vec2')
    .replace(/\bfloat3\b/g, 'vec3')
    .replace(/\bfloat4\b/g, 'vec4')
    .replace(/\bhalf\b/g, 'float')
    .replace(/\bstatic\s+const\b/g, 'const')
    .replace(/\bstatic\s+/g, '');

  // Route mix()/max() calls through agyMix()/agyMax() so HLSL vec4/vec3 and int-factor calls compile in GLSL ES 3.00.
  code = code.replace(/(?<!\.)\bmix\s*\(/g, 'agyMix(');
  code = code.replace(/(?<!\.)\bmax\s*\(/g, 'agyMax(');

  if (stage === 'vertex') {
    code = code
      .replace(/^\s*attribute\s+/gm, 'in ')
      .replace(/^\s*varying\s+/gm, 'out ');
  } else {
    code = code
      .replace(/^\s*varying\s+/gm, 'in ')
      .replace(/\bgl_FragColor\b/g, 'agy_FragColor');
  }

  return fixFloatIntLiterals(code);
}

// Converts a Wallpaper Engine .vert or .frag shader into WebGL2 GLSL ES 3.00 and extracts uniform metadata.
export function transpileWallpaperShader(options: TranspileShaderOptions): TranspiledShader {
  const normalizedSource = options.source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const { comboDefaults, uniforms } = extractCombosAndUniforms(normalizedSource);

  const withoutComments = stripComments(normalizedSource);
  // Rewrite user shader code BEFORE expanding built-in GLSL 3.00 headers so header scientific
  // literals and built-in calls stay untouched.
  const rewrittenUserCode = rewriteShaderBody(withoutComments, options.stage);
  const includedHeaders = new Set<string>();
  const commonBase = expandIncludes('#include "common.h"\n', includedHeaders);
  const rewrittenBody = expandIncludes(rewrittenUserCode, includedHeaders);

  const alreadyDefined = new Set<string>([
    ...collectDefinedMacros(commonBase),
    ...collectDefinedMacros(rewrittenBody),
  ]);

  const mergedCombos: Record<string, number> = {
    // Provide safe 0 defaults for common Wallpaper Engine texture format and blend macros.
    BLENDMODE: 0,
    TEX0FORMAT: 0,
    TEX1FORMAT: 0,
    TEX2FORMAT: 0,
    TEX3FORMAT: 0,
    ...comboDefaults,
    ...(options.combos ?? {}),
  };

  // Default any remaining #if/#elif combo symbols to 0 so GLSL ES 3.00 never rejects undefined identifiers,
  // while skipping macros that the shader or common.h defines itself.
  for (const condName of collectPreprocessorConditionIdentifiers(rewrittenBody)) {
    if (!(condName in mergedCombos) && !alreadyDefined.has(condName)) {
      mergedCombos[condName] = 0;
    }
  }

  const defineLines: string[] = [];
  for (const [key, value] of Object.entries(mergedCombos)) {
    if (/^[A-Za-z_]\w*$/.test(key) && Number.isFinite(value) && !alreadyDefined.has(key)) {
      defineLines.push(`#define ${key} ${Math.trunc(value)}`);
    }
  }

  const preambleLines = [
    '#version 300 es',
    'precision highp float;',
    'precision highp int;',
    ...defineLines,
    commonBase,
    options.stage === 'fragment' ? 'out vec4 agy_FragColor;' : '',
  ];

  return {
    glsl: `${preambleLines.join('\n')}\n${rewrittenBody}\n`,
    uniforms,
    comboDefaults,
  };
}

interface VaryingDecl {
  readonly type: string;
  readonly name: string;
}

function parseStageVaryings(glsl: string, qualifier: 'out' | 'in'): Map<string, VaryingDecl> {
  const map = new Map<string, VaryingDecl>();
  const regex = new RegExp(`^\\s*${qualifier}\\s+(float|vec2|vec3|vec4)\\s+([A-Za-z_]\\w*)\\s*;`, 'gm');
  for (const match of glsl.matchAll(regex)) {
    const type = match[1]!;
    const name = match[2]!;
    if (name !== 'agy_FragColor') {
      map.set(name, { type, name });
    }
  }
  return map;
}

function getSwizzleForType(targetType: string): string {
  switch (targetType) {
    case 'float':
      return '.x';
    case 'vec2':
      return '.xy';
    case 'vec3':
      return '.xyz';
    default:
      return '';
  }
}

// Fixes two HLSL-to-WebGL2 varying mismatches:
// 1. Fragment shader writing to an `in` varying (legal in HLSL pixel inputs, forbidden in GLSL ES).
// 2. Vertex shader outputting a wider vector (e.g. vec4 v_TexCoord) than fragment reads (vec2 v_TexCoord).
function alignPairVaryings(
  vertGlsl: string,
  fragGlsl: string,
): { readonly vertGlsl: string; readonly fragGlsl: string } {
  const vertOuts = parseStageVaryings(vertGlsl, 'out');
  const fragIns = parseStageVaryings(fragGlsl, 'in');

  let nextVert = vertGlsl;
  let nextFrag = fragGlsl;
  const mainLocals: string[] = [];

  for (const [name, fragDecl] of fragIns) {
    const vertDecl = vertOuts.get(name);
    const usesHighComponents = new RegExp(`\\b${name}\\.[zwab]+\\b`).test(nextFrag);
    const usesBareAsVec2 =
      fragDecl.type === 'vec4' &&
      !usesHighComponents &&
      new RegExp(`\\bvec2\\s+\\w+\\s*=[^;]*\\b${name}\\b(?![.])`).test(nextFrag);

    const localType = usesBareAsVec2 ? 'vec2' : fragDecl.type;
    const typeDiffers = vertDecl !== undefined && vertDecl.type !== localType;
    const isMutatedInFrag = new RegExp(
      `\\b${name}(?:\\.[xyzwrgba]+)?\\s*(?:=(?!=)|\\+=|-=|\\*=|\\/=)`,
    ).test(nextFrag);

    if (!typeDiffers && !isMutatedInFrag && !usesBareAsVec2) {
      continue;
    }

    const wireName = `agy_v_${name}`;
    const wireType = vertDecl ? vertDecl.type : fragDecl.type;

    if (vertDecl) {
      nextVert = nextVert.replace(new RegExp(`\\b${name}\\b`, 'g'), wireName);
    }
    nextFrag = nextFrag.replace(
      new RegExp(`^(\\s*)in\\s+${fragDecl.type}\\s+${name}\\s*;`, 'm'),
      `$1in ${wireType} ${wireName};`,
    );

    const initExpr =
      wireType === localType
        ? wireName
        : `${wireName}${getSwizzleForType(localType)}`;
    mainLocals.push(`  ${localType} ${name} = ${initExpr};`);
  }

  if (mainLocals.length > 0) {
    nextFrag = nextFrag.replace(
      /void\s+main\s*\(\s*\)\s*\{/,
      (match) => `${match}\n${mainLocals.join('\n')}`,
    );
  }

  return { vertGlsl: nextVert, fragGlsl: nextFrag };
}

// Transpiles a paired .vert and .frag shader while sharing // [COMBO] defaults across both stages.
export function transpileWallpaperShaderPair(
  vertexSource: string,
  fragmentSource: string,
  comboOverrides?: Readonly<Record<string, number>>,
): TranspiledShaderPair {
  const normalizedVert = vertexSource.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const normalizedFrag = fragmentSource.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const vertMeta = extractCombosAndUniforms(normalizedVert);
  const fragMeta = extractCombosAndUniforms(normalizedFrag);

  const sharedCombos: Record<string, number> = {
    ...vertMeta.comboDefaults,
    ...fragMeta.comboDefaults,
    ...(comboOverrides ?? {}),
  };

  const rawVertex = transpileWallpaperShader({
    stage: 'vertex',
    source: normalizedVert,
    combos: sharedCombos,
  });
  const rawFragment = transpileWallpaperShader({
    stage: 'fragment',
    source: normalizedFrag,
    combos: sharedCombos,
  });

  const aligned = alignPairVaryings(rawVertex.glsl, rawFragment.glsl);
  const vertex: TranspiledShader = { ...rawVertex, glsl: aligned.vertGlsl };
  const fragment: TranspiledShader = { ...rawFragment, glsl: aligned.fragGlsl };

  const mergedUniforms = new Map<string, ParsedUniformMeta>();
  for (const uniform of [...vertex.uniforms, ...fragment.uniforms]) {
    if (!mergedUniforms.has(uniform.name)) {
      mergedUniforms.set(uniform.name, uniform);
    }
  }

  return {
    vertex,
    fragment,
    uniforms: [...mergedUniforms.values()],
    combos: sharedCombos,
  };
}
