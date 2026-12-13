import { defineStore } from 'pinia';
import { computed, ref, shallowReactive } from 'vue';
import { DEFAULT_WALLPAPER_SETTINGS } from '../../../src/settings/types';
import { toErrorMessage } from '../api/client';
import { settingsApi } from '../api/settings';
import type { SettingsPatchInput, SettingsPayload } from '../api/settings';
import { statusApi } from '../api/status';
import type { CdpStatusPayload } from '../api/status';
import { wallpapersApi } from '../api/wallpapers';
import type { PanelWallpaperItem } from '../api/wallpapers';
import { t } from '../i18n';
import { generateMediaThumbnail } from '../media/generate-thumbnail';

export type WallpaperItemAction = 'renaming' | 'deleting';

const SLIDER_DEBOUNCE_MS = 80;
const PREVIEW_THROTTLE_MS = 50;
const NOTICE_DURATION_MS = 2800;

export const useWallpaperStore = defineStore('wallpaper', () => {
  const wallpapers = ref<PanelWallpaperItem[]>([]);
  const settings = ref<SettingsPayload>({ ...DEFAULT_WALLPAPER_SETTINGS });
  const cdpStatus = ref<CdpStatusPayload>({
    state: 'waiting',
    cdpPort: DEFAULT_WALLPAPER_SETTINGS.cdpPort,
    connectedWindowCount: 0,
    lastError: null,
  });
  // Tracks whether the local HTTP sidecar itself responded, separate from CDP window connection state.
  const serverReachable = ref(true);
  const serverOfflineReason = ref<string | null>(null);

  const loading = ref(false);
  const importing = ref(false);
  const resetting = ref(false);
  const errorMessage = ref<string | null>(null);
  const noticeMessage = ref<string | null>(null);

  // Per-wallpaper action lock modeled after ema-chat's relation store so individual buttons show accurate spinners.
  const activeItemActions = shallowReactive(new Map<string, WallpaperItemAction>());

  // Active read controllers; comparing the controller reference drops superseded or disposed GET responses.
  let wallpapersController: AbortController | null = null;
  let statusController: AbortController | null = null;

  // Single-flight coalescing state for PATCH /api/settings so rapid clicks or slider drags never race.
  let pendingSettingsPatch: SettingsPatchInput | null = null;
  let settingsDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let settingsSyncInFlight = false;

  // Throttled live-preview state for POST /api/settings/preview (updates Antigravity without disk writes).
  let pendingPreviewPatch: SettingsPatchInput | null = null;
  let uncommittedPreviewPatch: SettingsPatchInput | null = null;
  let previewThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  let previewInFlight = false;

  // Serializes disk mutations (import, rename, delete, reset) to prevent overlapping writes.
  let mutationQueue: Promise<void> = Promise.resolve();
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  const activeWallpaper = computed<PanelWallpaperItem | null>(() => {
    const activeId = settings.value.activeWallpaperId;
    if (!activeId) {
      return null;
    }
    return wallpapers.value.find((item) => item.id === activeId) ?? null;
  });

  const steamCount = computed(
    () => wallpapers.value.filter((item) => item.source === 'steam').length,
  );
  const localCount = computed(
    () => wallpapers.value.filter((item) => item.source === 'local').length,
  );

  function getItemAction(id: string): WallpaperItemAction | null {
    return activeItemActions.get(id) ?? null;
  }

  function isItemBusy(id: string): boolean {
    return activeItemActions.has(id);
  }

  function showNotice(text: string): void {
    noticeMessage.value = text;
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer);
    }
    noticeTimer = setTimeout(() => {
      noticeMessage.value = null;
      noticeTimer = null;
    }, NOTICE_DURATION_MS);
  }

  function clearError(): void {
    errorMessage.value = null;
  }

  async function refreshStatus(): Promise<void> {
    statusController?.abort();
    const controller = new AbortController();
    statusController = controller;

    try {
      const nextStatus = await statusApi.get(controller.signal);
      if (statusController !== controller) {
        return;
      }
      serverReachable.value = true;
      serverOfflineReason.value = null;
      cdpStatus.value = nextStatus;
    } catch (error) {
      if (statusController !== controller) {
        return;
      }
      const message = toErrorMessage(error, t('errorServerUnreachable'), t('errorTimeout'));
      if (message === null) {
        return;
      }
      serverReachable.value = false;
      serverOfflineReason.value = message;
    } finally {
      if (statusController === controller) {
        statusController = null;
      }
    }
  }

  async function refreshWallpapers(
    options: { readonly forceRefresh?: boolean } = {},
  ): Promise<void> {
    wallpapersController?.abort();
    const controller = new AbortController();
    wallpapersController = controller;

    try {
      const data = await wallpapersApi.list({
        signal: controller.signal,
        forceRefresh: options.forceRefresh ?? false,
      });
      if (wallpapersController !== controller) {
        return;
      }
      wallpapers.value = data.wallpapers;
    } catch (error) {
      if (wallpapersController !== controller) {
        return;
      }
      const message = toErrorMessage(error, t('errorLoadList'), t('errorTimeout'));
      if (message !== null) {
        errorMessage.value = message;
      }
    } finally {
      if (wallpapersController === controller) {
        wallpapersController = null;
      }
    }
  }

  async function initialize(): Promise<void> {
    loading.value = true;
    errorMessage.value = null;

    try {
      const [loadedSettings] = await Promise.all([
        settingsApi.get(),
        refreshWallpapers(),
        refreshStatus(),
      ]);
      if (!pendingSettingsPatch && !settingsSyncInFlight) {
        settings.value = loadedSettings;
      }
    } catch (error) {
      const message = toErrorMessage(error, t('errorInit'), t('errorTimeout'));
      if (message !== null) {
        errorMessage.value = message;
      }
    } finally {
      loading.value = false;
    }
  }

  async function flushSettingsPatch(): Promise<void> {
    if (settingsDebounceTimer !== null) {
      clearTimeout(settingsDebounceTimer);
      settingsDebounceTimer = null;
    }

    if (settingsSyncInFlight) {
      return;
    }

    settingsSyncInFlight = true;
    try {
      while (pendingSettingsPatch) {
        const patchToSend = pendingSettingsPatch;
        pendingSettingsPatch = null;

        const saved = await settingsApi.patch(patchToSend);

        // Apply server snapshot only once no newer edits are waiting, preventing slider/selection snap-back.
        if (!pendingSettingsPatch) {
          settings.value = saved;
        }

        if (patchToSend.cdpPort !== undefined) {
          void refreshStatus();
        }
      }
    } catch (error) {
      const message = toErrorMessage(error, t('errorSaveSettings'), t('errorTimeout'));
      if (message !== null) {
        errorMessage.value = message;
      }
      if (!pendingSettingsPatch) {
        void settingsApi
          .get()
          .then((latest) => {
            if (!pendingSettingsPatch && !settingsSyncInFlight) {
              settings.value = latest;
            }
          })
          .catch(() => {});
      }
    } finally {
      settingsSyncInFlight = false;
      if (pendingSettingsPatch) {
        void flushSettingsPatch();
      }
    }
  }

  function updateSettings(
    patch: SettingsPatchInput,
    options: { readonly debounce?: boolean } = {},
  ): void {
    errorMessage.value = null;

    settings.value = {
      ...settings.value,
      ...patch,
    };

    pendingSettingsPatch = {
      ...(pendingSettingsPatch ?? {}),
      ...patch,
    };

    if (settingsDebounceTimer !== null) {
      clearTimeout(settingsDebounceTimer);
      settingsDebounceTimer = null;
    }

    if (options.debounce) {
      settingsDebounceTimer = setTimeout(() => {
        settingsDebounceTimer = null;
        void flushSettingsPatch();
      }, SLIDER_DEBOUNCE_MS);
      return;
    }

    void flushSettingsPatch();
  }

  async function flushPreviewPatch(): Promise<void> {
    if (previewThrottleTimer !== null) {
      clearTimeout(previewThrottleTimer);
      previewThrottleTimer = null;
    }

    if (previewInFlight) {
      return;
    }

    previewInFlight = true;
    try {
      while (pendingPreviewPatch) {
        const patchToPreview = pendingPreviewPatch;
        pendingPreviewPatch = null;
        await settingsApi.preview(patchToPreview);
      }
    } catch {
      // Transient preview failures are non-fatal; releasing the slider persists via PATCH.
    } finally {
      previewInFlight = false;
      if (pendingPreviewPatch) {
        void flushPreviewPatch();
      }
    }
  }

  // Updates local UI immediately and throttles live CDP preview pushes without writing settings.json.
  function previewSettings(patch: SettingsPatchInput): void {
    errorMessage.value = null;

    settings.value = {
      ...settings.value,
      ...patch,
    };

    pendingPreviewPatch = {
      ...(pendingPreviewPatch ?? {}),
      ...patch,
    };
    uncommittedPreviewPatch = {
      ...(uncommittedPreviewPatch ?? {}),
      ...patch,
    };

    if (previewThrottleTimer === null && !previewInFlight) {
      previewThrottleTimer = setTimeout(() => {
        previewThrottleTimer = null;
        void flushPreviewPatch();
      }, PREVIEW_THROTTLE_MS);
    }
  }

  // Persists accumulated slider preview changes once the user releases the control.
  function commitPreviewedSettings(finalPatch: SettingsPatchInput = {}): void {
    if (previewThrottleTimer !== null) {
      clearTimeout(previewThrottleTimer);
      previewThrottleTimer = null;
    }
    pendingPreviewPatch = null;

    const patchToPersist: SettingsPatchInput = {
      ...(uncommittedPreviewPatch ?? {}),
      ...finalPatch,
    };
    uncommittedPreviewPatch = null;

    if (Object.keys(patchToPersist).length > 0) {
      updateSettings(patchToPersist);
    }
  }

  // Wallpaper Engine style: single-clicking a card activates it immediately.
  function activateWallpaper(id: string): void {
    if (settings.value.activeWallpaperId === id && settings.value.enabled) {
      return;
    }

    updateSettings({
      enabled: true,
      activeWallpaperId: id,
    });
  }

  function enqueueMutation(action: () => Promise<void>): Promise<void> {
    errorMessage.value = null;
    const task = mutationQueue.then(action);
    mutationQueue = task.catch(() => undefined);
    return task;
  }

  async function importFiles(files: readonly File[]): Promise<void> {
    if (files.length === 0) {
      return;
    }

    await enqueueMutation(async () => {
      importing.value = true;
      try {
        const imported: PanelWallpaperItem[] = [];
        const failedItems: string[] = [];

        for (const file of files) {
          try {
            const uploaded = await wallpapersApi.uploadFile(file);
            // Generate and save a compact <= 480px JPEG thumbnail on a best-effort basis.
            const thumbnail = await generateMediaThumbnail(file);
            if (thumbnail) {
              try {
                imported.push(await wallpapersApi.uploadPreview(uploaded.id, thumbnail));
              } catch {
                imported.push(uploaded);
              }
            } else {
              imported.push(uploaded);
            }
          } catch (error) {
            const reason = toErrorMessage(error, t('errorImportAllFailed', { names: file.name }), t('errorTimeout'));
            failedItems.push(reason ? `${file.name} (${reason})` : file.name);
          }
        }

        await refreshWallpapers();

        if (imported.length === 0) {
          errorMessage.value = t('errorImportAllFailed', { names: failedItems.join('; ') });
          return;
        }

        if (!settings.value.activeWallpaperId && imported[0]) {
          activateWallpaper(imported[0].id);
        }

        if (failedItems.length > 0) {
          errorMessage.value = t('errorImportPartialFailed', {
            ok: imported.length,
            names: failedItems.join('; '),
          });
        } else {
          showNotice(t('noticeImported', { count: imported.length }));
        }
      } finally {
        importing.value = false;
      }
    });
  }

  async function importPaths(rawPaths: readonly string[]): Promise<boolean> {
    // Strip matching outer quotes pasted from Windows Explorer "Copy as path".
    const cleanedPaths = rawPaths
      .map((entry) => entry.trim().replace(/^"(.+)"$/, '$1').trim())
      .filter((entry) => entry.length > 0);

    if (cleanedPaths.length === 0) {
      errorMessage.value = t('errorImportPathEmpty');
      return false;
    }

    let importedAny = false;

    await enqueueMutation(async () => {
      importing.value = true;
      try {
        const result = await wallpapersApi.importPaths(cleanedPaths);
        await refreshWallpapers();

        if (result.imported.length === 0) {
          const failureSummary = result.failed
            .map((entry) => `${entry.sourcePath} (${entry.reason})`)
            .join('; ');
          errorMessage.value = t('errorImportAllFailed', {
            names: failureSummary || cleanedPaths.join(', '),
          });
          return;
        }

        importedAny = true;

        if (!settings.value.activeWallpaperId && result.imported[0]) {
          activateWallpaper(result.imported[0].id);
        }

        if (result.failed.length > 0) {
          const failureSummary = result.failed
            .map((entry) => `${entry.sourcePath} (${entry.reason})`)
            .join('; ');
          errorMessage.value = t('errorImportPartialFailed', {
            ok: result.imported.length,
            names: failureSummary,
          });
        } else {
          showNotice(t('noticeImported', { count: result.imported.length }));
        }
      } catch (error) {
        const message = toErrorMessage(error, t('errorImportAllFailed', { names: cleanedPaths.join(', ') }), t('errorTimeout'));
        if (message !== null) {
          errorMessage.value = message;
        }
      } finally {
        importing.value = false;
      }
    });

    return importedAny;
  }

  async function renameLocal(id: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (!trimmed || activeItemActions.has(id)) {
      return false;
    }

    let succeeded = false;
    await enqueueMutation(async () => {
      activeItemActions.set(id, 'renaming');
      try {
        const updated = await wallpapersApi.rename(id, trimmed);
        wallpapers.value = wallpapers.value.map((item) => (item.id === id ? updated : item));
        showNotice(t('noticeRenamed'));
        succeeded = true;
      } catch (error) {
        const message = toErrorMessage(error, t('errorRename'), t('errorTimeout'));
        if (message !== null) {
          errorMessage.value = message;
        }
      } finally {
        activeItemActions.delete(id);
      }
    });

    return succeeded;
  }

  async function deleteLocal(id: string): Promise<void> {
    if (activeItemActions.has(id)) {
      return;
    }

    await enqueueMutation(async () => {
      activeItemActions.set(id, 'deleting');
      try {
        await wallpapersApi.remove(id);
        await Promise.all([
          refreshWallpapers(),
          settingsApi.get().then((latest) => {
            if (!pendingSettingsPatch && !settingsSyncInFlight) {
              settings.value = latest;
            }
          }),
        ]);
        showNotice(t('noticeDeleted'));
      } catch (error) {
        const message = toErrorMessage(error, t('errorDelete'), t('errorTimeout'));
        if (message !== null) {
          errorMessage.value = message;
        }
      } finally {
        activeItemActions.delete(id);
      }
    });
  }

  async function resetAll(): Promise<void> {
    if (resetting.value) {
      return;
    }

    await enqueueMutation(async () => {
      resetting.value = true;
      if (settingsDebounceTimer !== null) {
        clearTimeout(settingsDebounceTimer);
        settingsDebounceTimer = null;
      }
      pendingSettingsPatch = null;

      try {
        const defaults = await settingsApi.reset();
        settings.value = defaults;
        await refreshStatus();
        showNotice(t('noticeReset'));
      } catch (error) {
        const message = toErrorMessage(error, t('errorReset'), t('errorTimeout'));
        if (message !== null) {
          errorMessage.value = message;
        }
      } finally {
        resetting.value = false;
      }
    });
  }

  function dispose(): void {
    wallpapersController?.abort();
    wallpapersController = null;
    statusController?.abort();
    statusController = null;
    if (settingsDebounceTimer !== null) {
      clearTimeout(settingsDebounceTimer);
      settingsDebounceTimer = null;
    }
    if (previewThrottleTimer !== null) {
      clearTimeout(previewThrottleTimer);
      previewThrottleTimer = null;
    }
    pendingPreviewPatch = null;
    uncommittedPreviewPatch = null;
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
  }

  return {
    wallpapers,
    activeWallpaper,
    steamCount,
    localCount,
    settings,
    cdpStatus,
    serverReachable,
    serverOfflineReason,
    loading,
    importing,
    resetting,
    errorMessage,
    noticeMessage,
    getItemAction,
    isItemBusy,
    initialize,
    refreshStatus,
    refreshWallpapers,
    updateSettings,
    previewSettings,
    commitPreviewedSettings,
    flushSettingsPatch,
    activateWallpaper,
    importFiles,
    importPaths,
    renameLocal,
    deleteLocal,
    resetAll,
    clearError,
    dispose,
  };
});
