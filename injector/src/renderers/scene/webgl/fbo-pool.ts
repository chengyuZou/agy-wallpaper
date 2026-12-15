export interface FboTarget {
  readonly framebuffer: WebGLFramebuffer;
  readonly texture: WebGLTexture;
  readonly width: number;
  readonly height: number;
  // False on newly allocated named FBOs until a pass writes into them (avoids frame-1 black read in motionblur).
  hasContent: boolean;
}

export interface PingPongPair {
  readonly a: FboTarget;
  readonly b: FboTarget;
}

export interface WebGLFboPool {
  // Returns a reusable ping-pong FBO pair for the requested pixel dimensions.
  acquirePingPong(width: number, height: number): PingPongPair | null;
  // Returns a named effect FBO (e.g. _rt_QuarterCompoBuffer1) scoped to one effect instance.
  // Persists across frames for temporal effects such as motionblur.
  acquireNamed(scopeKey: string, name: string, width: number, height: number): FboTarget | null;
  // Returns the main offscreen scene framebuffer used when copybackground layers are present.
  acquireSceneFbo(width: number, height: number): FboTarget | null;
  // Returns a snapshot FBO matching the scene framebuffer size for copybackground reads.
  acquireSceneSnapshot(width: number, height: number): FboTarget | null;
  dispose(): void;
}

const MAX_PING_PONG_BUCKETS = 4;

function createFboTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  clearOnCreate: boolean,
): FboTarget | null {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));

  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  if (!texture || !framebuffer) {
    if (texture) {
      gl.deleteTexture(texture);
    }
    if (framebuffer) {
      gl.deleteFramebuffer(framebuffer);
    }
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
    gl.RGBA8,
    safeWidth,
    safeHeight,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );

  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    return null;
  }

  if (clearOnCreate) {
    gl.viewport(0, 0, safeWidth, safeHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);

  return {
    framebuffer,
    texture,
    width: safeWidth,
    height: safeHeight,
    hasContent: false,
  };
}

function destroyFboTarget(gl: WebGL2RenderingContext, target: FboTarget): void {
  gl.deleteFramebuffer(target.framebuffer);
  gl.deleteTexture(target.texture);
}

export function createWebGLFboPool(gl: WebGL2RenderingContext): WebGLFboPool {
  // Small LRU cache of ping-pong pairs keyed by "WxH" so multi-resolution layers avoid reallocation.
  const pingPongCache = new Map<string, PingPongPair>();
  // Named intermediate buffers keyed by "<scopeKey>:<fboName>" so temporal effects keep state.
  const namedFbos = new Map<string, FboTarget>();
  let sceneFbo: FboTarget | null = null;
  let sceneSnapshotFbo: FboTarget | null = null;
  let disposed = false;

  function acquirePingPong(width: number, height: number): PingPongPair | null {
    if (disposed) {
      return null;
    }

    const safeWidth = Math.max(1, Math.round(width));
    const safeHeight = Math.max(1, Math.round(height));
    const key = `${safeWidth}x${safeHeight}`;
    const existing = pingPongCache.get(key);
    if (existing) {
      // Refresh LRU insertion order.
      pingPongCache.delete(key);
      pingPongCache.set(key, existing);
      return existing;
    }

    const a = createFboTarget(gl, safeWidth, safeHeight, false);
    const b = createFboTarget(gl, safeWidth, safeHeight, false);
    if (!a || !b) {
      if (a) {
        destroyFboTarget(gl, a);
      }
      if (b) {
        destroyFboTarget(gl, b);
      }
      return null;
    }

    const pair: PingPongPair = { a, b };
    pingPongCache.set(key, pair);

    if (pingPongCache.size > MAX_PING_PONG_BUCKETS) {
      const oldestKey = pingPongCache.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = pingPongCache.get(oldestKey);
        pingPongCache.delete(oldestKey);
        if (evicted) {
          destroyFboTarget(gl, evicted.a);
          destroyFboTarget(gl, evicted.b);
        }
      }
    }

    return pair;
  }

  function acquireNamed(
    scopeKey: string,
    name: string,
    width: number,
    height: number,
  ): FboTarget | null {
    if (disposed) {
      return null;
    }

    const safeWidth = Math.max(1, Math.round(width));
    const safeHeight = Math.max(1, Math.round(height));
    const key = `${scopeKey}:${name}`;
    const existing = namedFbos.get(key);
    if (existing && existing.width === safeWidth && existing.height === safeHeight) {
      return existing;
    }

    if (existing) {
      destroyFboTarget(gl, existing);
      namedFbos.delete(key);
    }

    // Clear newly allocated named FBOs so first-frame history reads (e.g. motionblur) start transparent.
    const created = createFboTarget(gl, safeWidth, safeHeight, true);
    if (created) {
      namedFbos.set(key, created);
    }
    return created;
  }

  function acquireSizedSingle(
    current: FboTarget | null,
    width: number,
    height: number,
  ): FboTarget | null {
    if (disposed) {
      return null;
    }

    const safeWidth = Math.max(1, Math.round(width));
    const safeHeight = Math.max(1, Math.round(height));
    if (current && current.width === safeWidth && current.height === safeHeight) {
      return current;
    }

    if (current) {
      destroyFboTarget(gl, current);
    }
    return createFboTarget(gl, safeWidth, safeHeight, false);
  }

  function acquireSceneFbo(width: number, height: number): FboTarget | null {
    sceneFbo = acquireSizedSingle(sceneFbo, width, height);
    return sceneFbo;
  }

  function acquireSceneSnapshot(width: number, height: number): FboTarget | null {
    sceneSnapshotFbo = acquireSizedSingle(sceneSnapshotFbo, width, height);
    return sceneSnapshotFbo;
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;

    for (const pair of pingPongCache.values()) {
      destroyFboTarget(gl, pair.a);
      destroyFboTarget(gl, pair.b);
    }
    pingPongCache.clear();

    for (const target of namedFbos.values()) {
      destroyFboTarget(gl, target);
    }
    namedFbos.clear();

    if (sceneFbo) {
      destroyFboTarget(gl, sceneFbo);
      sceneFbo = null;
    }
    if (sceneSnapshotFbo) {
      destroyFboTarget(gl, sceneSnapshotFbo);
      sceneSnapshotFbo = null;
    }
  }

  return {
    acquirePingPong,
    acquireNamed,
    acquireSceneFbo,
    acquireSceneSnapshot,
    dispose,
  };
}
