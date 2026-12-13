const DEFAULT_PREVIEW_THROTTLE_MS = 50;

export interface PatchSyncOptions {
  readonly preview?: boolean;
}

export interface PatchSyncerOptions<TPatch extends object, TResult> {
  readonly previewThrottleMs?: number;
  // Sends either a transient preview (preview: true) or a persistent save (preview: false).
  readonly send: (patch: TPatch, preview: boolean) => Promise<TResult>;
  // Called after each persistent save resolves; hasPending is true when newer edits are already queued.
  readonly onSaved: (result: TResult, sentPatch: TPatch, hasPending: boolean) => void;
  readonly onError: (error: unknown, hasPending: boolean) => void;
  // Optional hook fired once all timers and in-flight requests settle (used to prune idle Map entries).
  readonly onIdle?: () => void;
  // Optional custom coalescing logic when two queued patches share nested maps (e.g. wallpaper properties).
  readonly mergePatch?: (current: TPatch, incoming: TPatch) => TPatch;
}

export interface PatchSyncer<TPatch extends object> {
  apply(patch: TPatch, options?: PatchSyncOptions): void;
  clearPending(): void;
  isPatchBusy(): boolean;
}

// Coalesces rapid edits into a single in-flight queue; preview-only edits are throttled,
// while persistent saves flush immediately once any in-flight request completes.
export function createPatchSyncer<TPatch extends object, TResult>(
  options: PatchSyncerOptions<TPatch, TResult>,
): PatchSyncer<TPatch> {
  const throttleMs = options.previewThrottleMs ?? DEFAULT_PREVIEW_THROTTLE_MS;

  // Next coalesced edit waiting to be sent once idle or after the preview throttle elapses.
  let pendingPatch: TPatch | null = null;
  // Once any persistent edit merges into pendingPatch, stays true until that batch is sent
  // so a trailing slider preview cannot downgrade a queued save back to preview-only.
  let pendingShouldSave = false;
  let previewTimer: ReturnType<typeof setTimeout> | null = null;
  // Single in-flight guard shared by preview and save requests so an older preview can never overtake a save.
  let inFlight = false;

  function notifyIdleIfSettled(): void {
    if (!pendingPatch && previewTimer === null && !inFlight) {
      options.onIdle?.();
    }
  }

  function schedulePreviewFlush(): void {
    if (previewTimer !== null || inFlight) {
      return;
    }
    previewTimer = setTimeout(() => {
      previewTimer = null;
      void flush();
    }, throttleMs);
  }

  async function flush(): Promise<void> {
    if (inFlight || !pendingPatch) {
      return;
    }
    if (previewTimer !== null) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }

    const patchToSend = pendingPatch;
    const shouldSave = pendingShouldSave;
    pendingPatch = null;
    pendingShouldSave = false;
    inFlight = true;

    try {
      const saved = await options.send(patchToSend, !shouldSave);
      if (shouldSave) {
        options.onSaved(saved, patchToSend, pendingPatch !== null);
      }
    } catch (error) {
      // Transient preview failures are non-fatal; releasing the slider persists via a normal save.
      if (shouldSave) {
        options.onError(error, pendingPatch !== null);
      }
    } finally {
      inFlight = false;
      if (pendingPatch) {
        if (pendingShouldSave) {
          void flush();
        } else {
          schedulePreviewFlush();
        }
      } else {
        notifyIdleIfSettled();
      }
    }
  }

  function apply(patch: TPatch, syncOptions: PatchSyncOptions = {}): void {
    const isPreview = syncOptions.preview === true;

    if (!isPreview && Object.keys(patch).length === 0) {
      if (previewTimer !== null) {
        clearTimeout(previewTimer);
        previewTimer = null;
      }
      if (!pendingShouldSave) {
        pendingPatch = null;
      }
      notifyIdleIfSettled();
      return;
    }

    pendingPatch =
      pendingPatch && options.mergePatch
        ? options.mergePatch(pendingPatch, patch)
        : {
            ...(pendingPatch ?? ({} as TPatch)),
            ...patch,
          };

    if (!isPreview) {
      pendingShouldSave = true;
    }

    if (pendingShouldSave) {
      if (previewTimer !== null) {
        clearTimeout(previewTimer);
        previewTimer = null;
      }
      void flush();
      return;
    }

    schedulePreviewFlush();
  }

  function clearPending(): void {
    if (previewTimer !== null) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    pendingPatch = null;
    pendingShouldSave = false;
    notifyIdleIfSettled();
  }

  function isPatchBusy(): boolean {
    return inFlight || pendingPatch !== null;
  }

  return {
    apply,
    clearPending,
    isPatchBusy,
  };
}
