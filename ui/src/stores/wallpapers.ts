import { defineStore } from 'pinia';
import { computed, ref, shallowReactive } from 'vue';
import { toErrorMessage } from '../api/client';
import { wallpapersApi } from '../api/wallpapers';
import type {
  PanelWallpaperItem,
  WallpaperItemSettingsPatchInput,
} from '../api/wallpapers';
import { t } from '../i18n';
import { generateMediaThumbnail } from '../media/generate-thumbnail';
import { createPatchSyncer } from './patch-syncer';
import type { PatchSyncOptions, PatchSyncer } from './patch-syncer';
import { useSettingsStore } from './settings';

export type WallpaperListState = 'idle' | 'loading' | 'importing';
export type WallpaperItemAction = 'renaming' | 'deleting' | 'resetting';

export const useWallpapersStore = defineStore('wallpapers', () => {
  const settingsStore = useSettingsStore();

  const wallpapers = ref<PanelWallpaperItem[]>([]);
  const listState = ref<WallpaperListState>('idle');

  // Per-wallpaper action lock so individual cards/buttons show accurate spinners.
  const activeItemActions = shallowReactive(new Map<string, WallpaperItemAction>());

  // Active list request controller; comparing references drops superseded or disposed GET responses.
  let wallpapersController: AbortController | null = null;

  // Per-wallpaper mutation queues (rename, delete, reset) so operations on different wallpapers run concurrently.
  const itemMutationQueues = new Map<string, Promise<void>>();

  // Per-wallpaper live preview + single-flight PATCH syncers, keyed by wallpaper ID and pruned when idle.
  const itemSyncById = new Map<string, PatchSyncer<WallpaperItemSettingsPatchInput>>();

  const activeWallpaper = computed<PanelWallpaperItem | null>(() => {
    const activeId = settingsStore.settings.activeWallpaperId;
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

  function replaceWallpaperInList(updated: PanelWallpaperItem): void {
    wallpapers.value = wallpapers.value.map((item) => (item.id === updated.id ? updated : item));
  }

  function mergeItemSettingsPatch(
    current: WallpaperItemSettingsPatchInput,
    incoming: WallpaperItemSettingsPatchInput,
  ): WallpaperItemSettingsPatchInput {
    const merged: WallpaperItemSettingsPatchInput = {
      ...current,
      ...incoming,
    };

    if (current.properties || incoming.properties) {
      return {
        ...merged,
        properties: {
          ...current.properties,
          ...incoming.properties,
        },
      };
    }

    return merged;
  }

  function patchLocalWallpaperSettings(id: string, patch: WallpaperItemSettingsPatchInput): void {
    wallpapers.value = wallpapers.value.map((item) =>
      item.id === id
        ? {
            ...item,
            settings: {
              ...item.settings,
              ...patch,
              properties: patch.properties
                ? { ...item.settings.properties, ...patch.properties }
                : item.settings.properties,
            },
          }
        : item,
    );
  }

  function enqueueItemMutation(id: string, action: () => Promise<void>): Promise<void> {
    settingsStore.clearError();
    const previous = itemMutationQueues.get(id) ?? Promise.resolve();
    const task = previous.then(action);
    const tail = task.catch(() => undefined);
    itemMutationQueues.set(id, tail);
    void tail.finally(() => {
      if (itemMutationQueues.get(id) === tail) {
        itemMutationQueues.delete(id);
      }
    });
    return task;
  }

  function getOrCreateItemSyncer(id: string): PatchSyncer<WallpaperItemSettingsPatchInput> {
    const existing = itemSyncById.get(id);
    if (existing) {
      return existing;
    }

    const syncer = createPatchSyncer<WallpaperItemSettingsPatchInput, PanelWallpaperItem>({
      send: (patch, preview) => wallpapersApi.updateSettings(id, patch, { preview }),
      mergePatch: mergeItemSettingsPatch,
      onSaved: (updated, _sentPatch, hasPending) => {
        if (!hasPending) {
          replaceWallpaperInList(updated);
        }
      },
      onError: (error, hasPending) => {
        const message = toErrorMessage(error, t('errorSaveSettings'), t('errorTimeout'));
        if (message !== null) {
          settingsStore.setError(message);
        }
        if (!hasPending) {
          void refreshWallpapers();
        }
      },
      onIdle: () => {
        if (itemSyncById.get(id) === syncer) {
          itemSyncById.delete(id);
        }
      },
    });

    itemSyncById.set(id, syncer);
    return syncer;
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
        settingsStore.setError(message);
      }
    } finally {
      if (wallpapersController === controller) {
        wallpapersController = null;
      }
    }
  }

  async function initialize(): Promise<void> {
    listState.value = 'loading';
    settingsStore.clearError();

    try {
      await Promise.all([
        settingsStore.loadSettings(),
        refreshWallpapers(),
        settingsStore.refreshStatus(),
      ]);
    } catch (error) {
      const message = toErrorMessage(error, t('errorInit'), t('errorTimeout'));
      if (message !== null) {
        settingsStore.setError(message);
      }
    } finally {
      if (listState.value === 'loading') {
        listState.value = 'idle';
      }
    }
  }

  // Updates one wallpaper's settings in UI; pass { preview: true } while dragging sliders.
  function updateWallpaperSettings(
    id: string,
    patch: WallpaperItemSettingsPatchInput,
    options: PatchSyncOptions = {},
  ): void {
    settingsStore.clearError();
    patchLocalWallpaperSettings(id, patch);
    getOrCreateItemSyncer(id).apply(patch, options);
  }

  async function resetWallpaperSettings(id: string): Promise<void> {
    if (activeItemActions.has(id)) {
      return;
    }

    await enqueueItemMutation(id, async () => {
      activeItemActions.set(id, 'resetting');
      itemSyncById.get(id)?.clearPending();
      try {
        const updated = await wallpapersApi.resetSettings(id);
        replaceWallpaperInList(updated);
        settingsStore.showNotice(t('noticeWallpaperSettingsReset'));
      } catch (error) {
        const message = toErrorMessage(error, t('errorReset'), t('errorTimeout'));
        if (message !== null) {
          settingsStore.setError(message);
        }
      } finally {
        activeItemActions.delete(id);
      }
    });
  }

  async function importFiles(files: readonly File[]): Promise<void> {
    if (files.length === 0 || listState.value === 'importing') {
      return;
    }

    settingsStore.clearError();
    listState.value = 'importing';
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
          const reason = toErrorMessage(
            error,
            t('errorImportAllFailed', { names: file.name }),
            t('errorTimeout'),
          );
          failedItems.push(reason ? `${file.name} (${reason})` : file.name);
        }
      }

      await refreshWallpapers();

      if (imported.length === 0) {
        settingsStore.setError(t('errorImportAllFailed', { names: failedItems.join('; ') }));
        return;
      }

      if (!settingsStore.settings.activeWallpaperId && imported[0]) {
        settingsStore.activateWallpaper(imported[0].id);
      }

      if (failedItems.length > 0) {
        settingsStore.setError(
          t('errorImportPartialFailed', {
            ok: imported.length,
            names: failedItems.join('; '),
          }),
        );
      } else {
        settingsStore.showNotice(t('noticeImported', { count: imported.length }));
      }
    } finally {
      listState.value = 'idle';
    }
  }

  async function importPaths(rawPaths: readonly string[]): Promise<boolean> {
    // Strip matching outer quotes pasted from Windows Explorer "Copy as path".
    const cleanedPaths = rawPaths
      .map((entry) => entry.trim().replace(/^"(.+)"$/, '$1').trim())
      .filter((entry) => entry.length > 0);

    if (cleanedPaths.length === 0) {
      settingsStore.setError(t('errorImportPathEmpty'));
      return false;
    }

    if (listState.value === 'importing') {
      return false;
    }

    settingsStore.clearError();
    listState.value = 'importing';
    try {
      const result = await wallpapersApi.importPaths(cleanedPaths);
      await refreshWallpapers();

      if (result.imported.length === 0) {
        const failureSummary = result.failed
          .map((entry) => `${entry.sourcePath} (${entry.reason})`)
          .join('; ');
        settingsStore.setError(
          t('errorImportAllFailed', {
            names: failureSummary || cleanedPaths.join(', '),
          }),
        );
        return false;
      }

      if (!settingsStore.settings.activeWallpaperId && result.imported[0]) {
        settingsStore.activateWallpaper(result.imported[0].id);
      }

      if (result.failed.length > 0) {
        const failureSummary = result.failed
          .map((entry) => `${entry.sourcePath} (${entry.reason})`)
          .join('; ');
        settingsStore.setError(
          t('errorImportPartialFailed', {
            ok: result.imported.length,
            names: failureSummary,
          }),
        );
      } else {
        settingsStore.showNotice(t('noticeImported', { count: result.imported.length }));
      }

      return true;
    } catch (error) {
      const message = toErrorMessage(
        error,
        t('errorImportAllFailed', { names: cleanedPaths.join(', ') }),
        t('errorTimeout'),
      );
      if (message !== null) {
        settingsStore.setError(message);
      }
      return false;
    } finally {
      listState.value = 'idle';
    }
  }

  async function renameLocal(id: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (!trimmed || activeItemActions.has(id)) {
      return false;
    }

    let succeeded = false;
    await enqueueItemMutation(id, async () => {
      activeItemActions.set(id, 'renaming');
      try {
        const updated = await wallpapersApi.rename(id, trimmed);
        replaceWallpaperInList(updated);
        settingsStore.showNotice(t('noticeRenamed'));
        succeeded = true;
      } catch (error) {
        const message = toErrorMessage(error, t('errorRename'), t('errorTimeout'));
        if (message !== null) {
          settingsStore.setError(message);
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

    await enqueueItemMutation(id, async () => {
      activeItemActions.set(id, 'deleting');
      itemSyncById.get(id)?.clearPending();
      try {
        await wallpapersApi.remove(id);
        wallpapers.value = wallpapers.value.filter((item) => item.id !== id);
        if (settingsStore.settings.activeWallpaperId === id) {
          await settingsStore.loadSettings();
        }
        settingsStore.showNotice(t('noticeDeleted'));
      } catch (error) {
        const message = toErrorMessage(error, t('errorDelete'), t('errorTimeout'));
        if (message !== null) {
          settingsStore.setError(message);
        }
      } finally {
        activeItemActions.delete(id);
      }
    });
  }

  function dispose(): void {
    wallpapersController?.abort();
    wallpapersController = null;
    for (const syncer of [...itemSyncById.values()]) {
      syncer.clearPending();
    }
  }

  return {
    wallpapers,
    activeWallpaper,
    steamCount,
    localCount,
    listState,
    getItemAction,
    isItemBusy,
    initialize,
    refreshWallpapers,
    updateWallpaperSettings,
    resetWallpaperSettings,
    importFiles,
    importPaths,
    renameLocal,
    deleteLocal,
    dispose,
  };
});
