import type { WallpaperPropertyValue } from '../../../../src/wallpapers/types.js';

export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type SceneUserProperties = Readonly<Record<string, WallpaperPropertyValue>>;

// Wallpaper Engine scene.json property binding: either a literal value or a user property reference
// such as { user: "propKey", value: true } or { user: { name: "propKey", condition: "0" }, value: true }.
export interface ScenePropertyBinding<T> {
  readonly propertyKey: string | null;
  readonly condition: string | null;
  readonly defaultValue: T;
}

// Base transform node kept for every object in scene.json (including non-image group folders)
// so child layers inherit parent origin, scale, rotation, and visibility.
export interface SceneTransformNode {
  readonly id: number;
  readonly parentId: number | null;
  readonly origin: ScenePropertyBinding<Vec3>;
  readonly scale: ScenePropertyBinding<Vec3>;
  // Euler angles in radians; z is 2D counter-clockwise rotation in orthographic scenes.
  readonly angles: ScenePropertyBinding<Vec3>;
  readonly visible: ScenePropertyBinding<boolean>;
}

export interface ResolvedNodeTransform {
  // Column-major 3x3 2D affine matrix ready for gl.uniformMatrix3fv.
  readonly matrix: Float32Array;
  readonly visible: boolean;
}

function unwrapValue(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
    return (raw as { value?: unknown }).value;
  }
  return raw;
}

export function parseVec2(raw: unknown, fallback: Vec2): Vec2 {
  const value = unwrapValue(raw);
  if (typeof value !== 'string') {
    return fallback;
  }

  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return fallback;
  }

  return { x: parts[0]!, y: parts[1]! };
}

export function parseVec3(raw: unknown, fallback: Vec3): Vec3 {
  const value = unwrapValue(raw);
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { x: value, y: value, z: value };
  }
  if (typeof value !== 'string') {
    return fallback;
  }

  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return fallback;
  }

  return {
    x: parts[0]!,
    y: parts[1]!,
    z: Number.isFinite(parts[2]) ? parts[2]! : fallback.z,
  };
}

function parseUserReference(rawUser: unknown): {
  readonly propertyKey: string | null;
  readonly condition: string | null;
} {
  if (typeof rawUser === 'string' && rawUser.trim().length > 0) {
    return { propertyKey: rawUser.trim(), condition: null };
  }

  if (rawUser && typeof rawUser === 'object' && !Array.isArray(rawUser)) {
    const record = rawUser as { name?: unknown; condition?: unknown };
    const name =
      typeof record.name === 'string' && record.name.trim().length > 0 ? record.name.trim() : null;
    const condition =
      typeof record.condition === 'string' && record.condition.length > 0
        ? record.condition
        : null;
    return { propertyKey: name, condition };
  }

  return { propertyKey: null, condition: null };
}

export function parseBoolBinding(raw: unknown, fallback: boolean): ScenePropertyBinding<boolean> {
  if (typeof raw === 'boolean') {
    return { propertyKey: null, condition: null, defaultValue: raw };
  }

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as { user?: unknown; value?: unknown };
    const { propertyKey, condition } = parseUserReference(record.user);
    const defaultValue = typeof record.value === 'boolean' ? record.value : fallback;
    return { propertyKey, condition, defaultValue };
  }

  return { propertyKey: null, condition: null, defaultValue: fallback };
}

export function parseNumberBinding(raw: unknown, fallback: number): ScenePropertyBinding<number> {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { propertyKey: null, condition: null, defaultValue: raw };
  }

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as { user?: unknown; value?: unknown };
    const { propertyKey, condition } = parseUserReference(record.user);
    const defaultValue =
      typeof record.value === 'number' && Number.isFinite(record.value) ? record.value : fallback;
    return { propertyKey, condition, defaultValue };
  }

  return { propertyKey: null, condition: null, defaultValue: fallback };
}

export function parseVec3Binding(raw: unknown, fallback: Vec3): ScenePropertyBinding<Vec3> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as { user?: unknown; value?: unknown };
    const { propertyKey, condition } = parseUserReference(record.user);
    return { propertyKey, condition, defaultValue: parseVec3(record.value, fallback) };
  }

  return { propertyKey: null, condition: null, defaultValue: parseVec3(raw, fallback) };
}

export function parseColorBinding(raw: unknown, fallback: Vec3): ScenePropertyBinding<Vec3> {
  return parseVec3Binding(raw, fallback);
}

// Parses a shader constant value from effect/material JSON, preserving optional { user, value } binding.
export function parseUniformValueBinding(raw: unknown): ScenePropertyBinding<number | string> | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { propertyKey: null, condition: null, defaultValue: raw };
  }
  if (typeof raw === 'string') {
    return { propertyKey: null, condition: null, defaultValue: raw };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as { user?: unknown; value?: unknown };
    const { propertyKey, condition } = parseUserReference(record.user);
    if (typeof record.value === 'number' && Number.isFinite(record.value)) {
      return { propertyKey, condition, defaultValue: record.value };
    }
    if (typeof record.value === 'string') {
      return { propertyKey, condition, defaultValue: record.value };
    }
    if (typeof record.value === 'boolean') {
      return { propertyKey, condition, defaultValue: record.value ? 1 : 0 };
    }
  }
  return null;
}

export function resolveUniformValueBinding(
  binding: ScenePropertyBinding<number | string>,
  properties: SceneUserProperties,
): number | string {
  if (!binding.propertyKey) {
    return binding.defaultValue;
  }

  const value = properties[binding.propertyKey];
  if (value === undefined) {
    return binding.defaultValue;
  }

  if (binding.condition !== null) {
    const matched = binding.condition.startsWith('!')
      ? String(value) !== binding.condition.slice(1)
      : String(value) === binding.condition;
    return matched ? 1 : 0;
  }

  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    return value;
  }
  return binding.defaultValue;
}

export function resolveBoolBinding(
  binding: ScenePropertyBinding<boolean>,
  properties: SceneUserProperties,
): boolean {
  if (!binding.propertyKey) {
    return binding.defaultValue;
  }

  const value = properties[binding.propertyKey];
  if (value === undefined) {
    return binding.defaultValue;
  }

  if (binding.condition !== null) {
    if (binding.condition.startsWith('!')) {
      return String(value) !== binding.condition.slice(1);
    }
    return String(value) === binding.condition;
  }

  return Boolean(value);
}

export function resolveNumberBinding(
  binding: ScenePropertyBinding<number>,
  properties: SceneUserProperties,
): number {
  if (!binding.propertyKey) {
    return binding.defaultValue;
  }

  const value = properties[binding.propertyKey];
  return typeof value === 'number' && Number.isFinite(value) ? value : binding.defaultValue;
}

export function resolveVec3Binding(
  binding: ScenePropertyBinding<Vec3>,
  properties: SceneUserProperties,
): Vec3 {
  if (!binding.propertyKey) {
    return binding.defaultValue;
  }

  const value = properties[binding.propertyKey];
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Scalar sliders bound to Vec3 fields (e.g. "Character size" bound to scale) scale uniformly.
    return { x: value, y: value, z: value };
  }
  return typeof value === 'string' ? parseVec3(value, binding.defaultValue) : binding.defaultValue;
}

export function resolveColorBinding(
  binding: ScenePropertyBinding<Vec3>,
  properties: SceneUserProperties,
): Vec3 {
  return resolveVec3Binding(binding, properties);
}

function createLocalMatrix(
  origin: Vec3,
  scale: Vec3,
  angles: Vec3,
): Float32Array {
  const cos = Math.cos(angles.z);
  const sin = Math.sin(angles.z);
  const sx = scale.x;
  const sy = scale.y;

  // Column-major T(origin) * R(angles.z) * S(scale).
  return new Float32Array([
    cos * sx,
    sin * sx,
    0,
    -sin * sy,
    cos * sy,
    0,
    origin.x,
    origin.y,
    1,
  ]);
}

function multiplyMat3(parent: Float32Array, child: Float32Array): Float32Array {
  const out = new Float32Array(9);
  for (let col = 0; col < 3; col++) {
    const c0 = child[col * 3]!;
    const c1 = child[col * 3 + 1]!;
    const c2 = child[col * 3 + 2]!;
    out[col * 3] = parent[0]! * c0 + parent[3]! * c1 + parent[6]! * c2;
    out[col * 3 + 1] = parent[1]! * c0 + parent[4]! * c1 + parent[7]! * c2;
    out[col * 3 + 2] = parent[2]! * c0 + parent[5]! * c1 + parent[8]! * c2;
  }
  return out;
}

// Evaluates world transform and inherited visibility for one node, guarding against parent cycles.
export function computeWorldTransform(
  nodeId: number,
  nodesById: ReadonlyMap<number, SceneTransformNode>,
  properties: SceneUserProperties,
  cache: Map<number, ResolvedNodeTransform>,
  visiting: Set<number> = new Set(),
): ResolvedNodeTransform | null {
  const cached = cache.get(nodeId);
  if (cached) {
    return cached;
  }

  const node = nodesById.get(nodeId);
  if (!node || visiting.has(nodeId)) {
    return null;
  }

  visiting.add(nodeId);
  const localVisible = resolveBoolBinding(node.visible, properties);
  const localMatrix = createLocalMatrix(
    resolveVec3Binding(node.origin, properties),
    resolveVec3Binding(node.scale, properties),
    resolveVec3Binding(node.angles, properties),
  );

  let resolved: ResolvedNodeTransform;
  if (node.parentId !== null && nodesById.has(node.parentId)) {
    const parentTransform = computeWorldTransform(
      node.parentId,
      nodesById,
      properties,
      cache,
      visiting,
    );
    resolved = parentTransform
      ? {
          matrix: multiplyMat3(parentTransform.matrix, localMatrix),
          visible: parentTransform.visible && localVisible,
        }
      : { matrix: localMatrix, visible: localVisible };
  } else {
    resolved = { matrix: localMatrix, visible: localVisible };
  }

  visiting.delete(nodeId);
  cache.set(nodeId, resolved);
  return resolved;
}

// Computes orthographic half-extents that mimic CSS object-fit: cover for any window aspect ratio.
export function computeCoverViewHalfSize(
  orthoWidth: number,
  orthoHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  parallaxZoomFactor: number,
): Vec2 {
  const safeViewportW = Math.max(1, viewportWidth);
  const safeViewportH = Math.max(1, viewportHeight);
  const sceneAspect = orthoWidth / orthoHeight;
  const viewAspect = safeViewportW / safeViewportH;

  let viewWidth: number;
  let viewHeight: number;
  if (viewAspect < sceneAspect) {
    viewHeight = orthoHeight;
    viewWidth = orthoHeight * viewAspect;
  } else {
    viewWidth = orthoWidth;
    viewHeight = orthoWidth / viewAspect;
  }

  const zoom = Math.max(1, parallaxZoomFactor);
  return {
    x: viewWidth / (2 * zoom),
    y: viewHeight / (2 * zoom),
  };
}
