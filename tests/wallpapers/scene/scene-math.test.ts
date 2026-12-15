import { describe, expect, it } from 'vitest';
import {
  computeCoverViewHalfSize,
  computeWorldTransform,
  parseBoolBinding,
  parseNumberBinding,
  parseUniformValueBinding,
  parseVec3Binding,
  resolveBoolBinding,
  resolveNumberBinding,
  resolveUniformValueBinding,
  resolveVec3Binding,
} from '../../../injector/src/renderers/scene/scene-math.js';
import type { SceneTransformNode } from '../../../injector/src/renderers/scene/scene-math.js';

describe('scene property bindings', () => {
  it('evaluates literal, user toggle, and combo condition bindings', () => {
    const literalFalse = parseBoolBinding(false, true);
    expect(resolveBoolBinding(literalFalse, {})).toBe(false);

    const boolProp = parseBoolBinding({ user: 'shootingstars', value: true }, false);
    expect(resolveBoolBinding(boolProp, {})).toBe(true);
    expect(resolveBoolBinding(boolProp, { shootingstars: false })).toBe(false);

    const comboMatch = parseBoolBinding(
      { user: { name: 'weather', condition: '2' }, value: false },
      false,
    );
    expect(resolveBoolBinding(comboMatch, {})).toBe(false);
    expect(resolveBoolBinding(comboMatch, { weather: '1' })).toBe(false);
    expect(resolveBoolBinding(comboMatch, { weather: '2' })).toBe(true);

    const negated = parseBoolBinding(
      { user: { name: 'weather', condition: '!0' }, value: true },
      true,
    );
    expect(resolveBoolBinding(negated, { weather: '0' })).toBe(false);
    expect(resolveBoolBinding(negated, { weather: '1' })).toBe(true);

    const alphaBinding = parseNumberBinding({ user: 'opacity', value: 0.6 }, 1);
    expect(resolveNumberBinding(alphaBinding, {})).toBe(0.6);
    expect(resolveNumberBinding(alphaBinding, { opacity: 0.25 })).toBe(0.25);

    const scriptOrigin = parseVec3Binding(
      { script: 'export function update(v) { return v; }', value: '2521.5 589.25 0' },
      { x: 0, y: 0, z: 0 },
    );
    expect(resolveVec3Binding(scriptOrigin, {})).toEqual({ x: 2521.5, y: 589.25, z: 0 });

    const scaleSlider = parseVec3Binding(
      { user: 'charSize', value: '1 1 1' },
      { x: 1, y: 1, z: 1 },
    );
    expect(resolveVec3Binding(scaleSlider, {})).toEqual({ x: 1, y: 1, z: 1 });
    expect(resolveVec3Binding(scaleSlider, { charSize: 1.5 })).toEqual({ x: 1.5, y: 1.5, z: 1.5 });

    const shaderSpeed = parseUniformValueBinding({ user: 'waveSpeed', value: 1.2 });
    expect(shaderSpeed).not.toBeNull();
    expect(resolveUniformValueBinding(shaderSpeed!, {})).toBe(1.2);
    expect(resolveUniformValueBinding(shaderSpeed!, { waveSpeed: 2.5 })).toBe(2.5);

    const shaderColor = parseUniformValueBinding({ user: 'tint', value: '1 0.5 0' });
    expect(resolveUniformValueBinding(shaderColor!, {})).toBe('1 0.5 0');
    expect(resolveUniformValueBinding(shaderColor!, { tint: '0 1 0.5' })).toBe('0 1 0.5');
  });
});

describe('scene world transform and cover projection', () => {
  it('propagates parent origin, scale, rotation, and visibility while guarding against cycles', () => {
    const nodes = new Map<number, SceneTransformNode>([
      [
        1,
        {
          id: 1,
          parentId: null,
          origin: parseVec3Binding('100 200 0', { x: 0, y: 0, z: 0 }),
          scale: parseVec3Binding('2 2 1', { x: 1, y: 1, z: 1 }),
          angles: parseVec3Binding(`0 0 ${Math.PI / 2}`, { x: 0, y: 0, z: 0 }),
          visible: parseBoolBinding({ user: 'groupOn', value: true }, true),
        },
      ],
      [
        2,
        {
          id: 2,
          parentId: 1,
          origin: parseVec3Binding('10 0 0', { x: 0, y: 0, z: 0 }),
          scale: parseVec3Binding('1 1 1', { x: 1, y: 1, z: 1 }),
          angles: parseVec3Binding('0 0 0', { x: 0, y: 0, z: 0 }),
          visible: parseBoolBinding(true, true),
        },
      ],
      // Self-referential cycle must not recurse infinitely.
      [
        3,
        {
          id: 3,
          parentId: 4,
          origin: parseVec3Binding('5 6 0', { x: 0, y: 0, z: 0 }),
          scale: parseVec3Binding('1 1 1', { x: 1, y: 1, z: 1 }),
          angles: parseVec3Binding('0 0 0', { x: 0, y: 0, z: 0 }),
          visible: parseBoolBinding(true, true),
        },
      ],
      [
        4,
        {
          id: 4,
          parentId: 3,
          origin: parseVec3Binding('0 0 0', { x: 0, y: 0, z: 0 }),
          scale: parseVec3Binding('1 1 1', { x: 1, y: 1, z: 1 }),
          angles: parseVec3Binding('0 0 0', { x: 0, y: 0, z: 0 }),
          visible: parseBoolBinding(true, true),
        },
      ],
    ]);

    const visibleCache = new Map();
    const child = computeWorldTransform(2, nodes, { groupOn: true }, visibleCache);
    expect(child?.visible).toBe(true);
    // Child local (10, 0) scaled x2 -> (20, 0), rotated +90deg -> (0, 20), translated by (100, 200) -> (100, 220).
    expect(child?.matrix[6]).toBeCloseTo(100, 4);
    expect(child?.matrix[7]).toBeCloseTo(220, 4);

    const hiddenCache = new Map();
    const hiddenChild = computeWorldTransform(2, nodes, { groupOn: false }, hiddenCache);
    expect(hiddenChild?.visible).toBe(false);

    const cycleResult = computeWorldTransform(3, nodes, {}, new Map());
    expect(cycleResult).not.toBeNull();
  });

  it('computes object-fit cover half-extents for narrower and wider viewports', () => {
    // 16:9 scene inside 16:10 viewport -> match full height, crop width.
    const taller = computeCoverViewHalfSize(3840, 2160, 1440, 900, 1);
    expect(taller.y).toBeCloseTo(1080, 4);
    expect(taller.x).toBeCloseTo(1728, 4);

    // 16:9 scene inside 21:9 viewport -> match full width, crop height.
    const wider = computeCoverViewHalfSize(3840, 2160, 2560, 1080, 1);
    expect(wider.x).toBeCloseTo(1920, 4);
    expect(wider.y).toBeCloseTo(810, 4);

    // Parallax zoom shrinks visible half-extents slightly so camera panning never exposes edges.
    const zoomed = computeCoverViewHalfSize(3840, 2160, 1920, 1080, 1.08);
    expect(zoomed.x).toBeCloseTo(1920 / 1.08, 4);
    expect(zoomed.y).toBeCloseTo(1080 / 1.08, 4);
  });
});
