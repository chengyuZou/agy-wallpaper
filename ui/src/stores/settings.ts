import { defineStore } from 'pinia';
import { ref } from 'vue';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/settings/types';
import { toErrorMessage } from '../api/client';
import { settingsApi } from '../api/settings';
import type { SettingsPatchInput, SettingsPayload } from '../api/settings';
import { statusApi } from '../api/status';
import type { CdpStatusPayload } from '../api/status';
import { t } from '../i18n';
import { createPatchSyncer } from './patch-syncer';
import type { PatchSyncOptions } from './patch-syncer';

const NOTICE_DURATION_MS = 2800;

export const useSettingsStore = defineStore('settings', () => {
  const settings = ref<SettingsPayload>({ ...DEFAULT_GLOBAL_SETTINGS });
  const cdpStatus = ref<CdpStatusPayload>({
    state: 'waiting',
    cdpPort: DEFAULT_GLOBAL_SETTINGS.cdpPort,
    connectedWindowCount: 0,
    lastError: null,
  });
  // Tracks whether the local HTTP sidecar itself responded, separate from CDP window connection state.
  const serverReachable = ref(true);
  const serverOfflineReason = ref<string | null>(null);

  const resetting = ref(false);
  const errorMessage = ref<string | null>(null);
  const noticeMessage = ref<string | null>(null);

  // Active status request controller; comparing references drops superseded or disposed GET responses.
  let statusController: AbortController | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  const settingsSync = createPatchSyncer<SettingsPatchInput, SettingsPayload>({
    send: (patch, preview) => settingsApi.patch(patch, { preview }),
    onSaved: (saved, sentPatch, hasPending) => {
      // Apply server snapshot only once no newer edits are waiting, preventing snap-back.
      if (!hasPending) {
        settings.value = saved;
      }
      if (sentPatch.cdpPort !== undefined) {
        void refreshStatus();
      }
    },
    onError: (error, hasPending) => {
      const message = toErrorMessage(error, t('errorSaveSettings'), t('errorTimeout'));
      if (message !== null) {
        errorMessage.value = message;
      }
      if (!hasPending) {
        void settingsApi
          .get()
          .then((latest) => {
            if (!settingsSync.isPatchBusy()) {
              settings.value = latest;
            }
          })
          .catch(() => {});
      }
    },
  });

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

  function setError(text: string | null): void {
    errorMessage.value = text;
  }

  function clearError(): void {
    errorMessage.value = null;
  }

  async function loadSettings(): Promise<void> {
    const loaded = await settingsApi.get();
    if (!settingsSync.isPatchBusy()) {
      settings.value = loaded;
    }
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

  // Applies global setting edits immediately in UI; pass { preview: true } while dragging sliders.
  function updateSettings(patch: SettingsPatchInput, options: PatchSyncOptions = {}): void {
    errorMessage.value = null;
    settings.value = {
      ...settings.value,
      ...patch,
    };
    settingsSync.apply(patch, options);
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

  async function resetSettings(): Promise<void> {
    if (resetting.value) {
      return;
    }

    resetting.value = true;
    errorMessage.value = null;
    settingsSync.clearPending();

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
  }

  function dispose(): void {
    statusController?.abort();
    statusController = null;
    settingsSync.clearPending();
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
  }

  return {
    settings,
    cdpStatus,
    serverReachable,
    serverOfflineReason,
    resetting,
    errorMessage,
    noticeMessage,
    loadSettings,
    refreshStatus,
    updateSettings,
    activateWallpaper,
    resetSettings,
    showNotice,
    setError,
    clearError,
    dispose,
  };
});
