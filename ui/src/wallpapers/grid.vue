<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { LOCAL_MEDIA_EXTENSION_LIST } from '../../../src/wallpapers/local/media-extensions';
import type { PanelWallpaperItem } from '../api/wallpapers';
import { Badge, Button, ConfirmDialog, EmptyState, TextField } from '../components';
import { t } from '../i18n';
import { useWallpaperStore } from '../stores/wallpaper-store';
import CardMenu from './card-menu.vue';

type SourceFilter = 'all' | 'steam' | 'local';

const ACCEPT_MEDIA_TYPES = LOCAL_MEDIA_EXTENSION_LIST.join(',');

const store = useWallpaperStore();
const fileInputRef = ref<HTMLInputElement | null>(null);
const sourceFilter = ref<SourceFilter>('all');
const searchQuery = ref('');
const pathImportOpen = ref(false);
const pathImportInput = ref('');

// Shared hover "..." and right-click context menu state.
const menuItem = ref<PanelWallpaperItem | null>(null);
const menuX = ref(0);
const menuY = ref(0);

// Card-level rename/delete dialogs so local items can be managed without activating them.
const renameTarget = ref<PanelWallpaperItem | null>(null);
const renameDraft = ref('');
const deleteTarget = ref<PanelWallpaperItem | null>(null);

// Tracks which fallback video cards (local videos without a saved thumbnail) are near the viewport.
const visibleVideoIds = reactive(new Set<string>());
const observedVideoCards = new Map<Element, string>();
let videoObserver: IntersectionObserver | null = null;

function registerVideoCardEl(id: string, target: unknown): void {
  if (!videoObserver) {
    return;
  }

  const el = target instanceof Element ? target : null;

  for (const [existingEl, existingId] of observedVideoCards) {
    if (existingId === id && existingEl !== el) {
      videoObserver.unobserve(existingEl);
      observedVideoCards.delete(existingEl);
    }
  }

  if (el && !observedVideoCards.has(el)) {
    observedVideoCards.set(el, id);
    videoObserver.observe(el);
  }
}

onMounted(() => {
  if (typeof IntersectionObserver !== 'undefined') {
    videoObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = observedVideoCards.get(entry.target);
          if (!id) {
            continue;
          }
          if (entry.isIntersecting) {
            visibleVideoIds.add(id);
          } else {
            visibleVideoIds.delete(id);
          }
        }
      },
      { rootMargin: '120px 0px' },
    );
  }
});

onBeforeUnmount(() => {
  videoObserver?.disconnect();
  videoObserver = null;
  observedVideoCards.clear();
  visibleVideoIds.clear();
});

const filteredWallpapers = computed(() => {
  const query = searchQuery.value.trim().toLowerCase();

  return store.wallpapers.filter((item) => {
    if (sourceFilter.value !== 'all' && item.source !== sourceFilter.value) {
      return false;
    }

    if (query.length > 0) {
      return item.title.toLowerCase().includes(query) || item.id.toLowerCase().includes(query);
    }

    return true;
  });
});

function triggerFilePicker(): void {
  fileInputRef.value?.click();
}

function handleFileChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  const files = input.files ? Array.from(input.files) : [];
  input.value = '';

  if (files.length > 0) {
    void store.importFiles(files);
  }
}

function togglePathImport(): void {
  pathImportOpen.value = !pathImportOpen.value;
  if (!pathImportOpen.value) {
    pathImportInput.value = '';
  }
}

function closePathImport(): void {
  pathImportOpen.value = false;
  pathImportInput.value = '';
}

async function submitPathImport(): Promise<void> {
  if (store.importing) {
    return;
  }

  const imported = await store.importPaths([pathImportInput.value]);
  if (imported) {
    closePathImport();
  }
}

function openMenuAtPointer(item: PanelWallpaperItem, event: MouseEvent): void {
  menuItem.value = item;
  menuX.value = event.clientX;
  menuY.value = event.clientY;
}

function openMenuAtButton(item: PanelWallpaperItem, event: MouseEvent): void {
  const trigger = event.currentTarget as HTMLElement | null;
  if (trigger) {
    const rect = trigger.getBoundingClientRect();
    menuX.value = rect.right - 160;
    menuY.value = rect.bottom + 4;
  } else {
    menuX.value = event.clientX;
    menuY.value = event.clientY;
  }
  menuItem.value = item;
}

function closeMenu(): void {
  menuItem.value = null;
}

function openRenameDialog(item: PanelWallpaperItem): void {
  renameTarget.value = item;
  renameDraft.value = item.title;
}

async function submitCardRename(): Promise<void> {
  if (!renameTarget.value) {
    return;
  }
  const ok = await store.renameLocal(renameTarget.value.id, renameDraft.value);
  if (ok) {
    renameTarget.value = null;
  }
}

async function confirmCardDelete(): Promise<void> {
  if (!deleteTarget.value) {
    return;
  }
  await store.deleteLocal(deleteTarget.value.id);
  deleteTarget.value = null;
}

function mediaLabel(mediaType: string): string {
  switch (mediaType) {
    case 'video':
      return t('mediaVideo');
    case 'web':
      return t('mediaWeb');
    default:
      return t('mediaImage');
  }
}
</script>

<template>
  <section class="grid-section">
    <div class="toolbar">
      <div class="search-wrap">
        <TextField
          v-model="searchQuery"
          type="search"
          :placeholder="t('searchPlaceholder')"
        />
      </div>

      <div class="filter-tabs" role="group">
        <button
          type="button"
          class="filter-tab"
          :aria-pressed="sourceFilter === 'all'"
          @click="sourceFilter = 'all'"
        >
          {{ t('filterAll') }} ({{ store.wallpapers.length }})
        </button>
        <button
          type="button"
          class="filter-tab"
          :aria-pressed="sourceFilter === 'steam'"
          @click="sourceFilter = 'steam'"
        >
          {{ t('filterSteam') }} ({{ store.steamCount }})
        </button>
        <button
          type="button"
          class="filter-tab"
          :aria-pressed="sourceFilter === 'local'"
          @click="sourceFilter = 'local'"
        >
          {{ t('filterLocal') }} ({{ store.localCount }})
        </button>
      </div>

      <div class="import-actions">
        <Button variant="primary" :loading="store.importing" @click="triggerFilePicker">
          {{ store.importing ? t('importing') : t('importButton') }}
        </Button>

        <Button
          variant="ghost"
          :disabled="store.importing"
          :aria-expanded="pathImportOpen"
          @click="togglePathImport"
        >
          {{ t('importPathButton') }}
        </Button>
      </div>

      <input
        ref="fileInputRef"
        type="file"
        :accept="ACCEPT_MEDIA_TYPES"
        multiple
        hidden
        @change="handleFileChange"
      />
    </div>

    <div
      v-if="pathImportOpen"
      class="path-import-bar"
      @keydown.esc="closePathImport"
    >
      <div class="path-import-field">
        <TextField
          v-model="pathImportInput"
          :placeholder="t('importPathPlaceholder')"
          :disabled="store.importing"
          @enter="submitPathImport"
        />
      </div>
      <Button
        variant="primary"
        size="sm"
        :loading="store.importing"
        @click="submitPathImport"
      >
        {{ t('importPathSubmit') }}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        :disabled="store.importing"
        @click="closePathImport"
      >
        {{ t('cancel') }}
      </Button>
    </div>

    <EmptyState
      v-if="store.loading && store.wallpapers.length === 0"
      :title="t('scanning')"
    />

    <EmptyState
      v-else-if="filteredWallpapers.length === 0"
      :title="store.wallpapers.length === 0 ? t('emptyLibraryTitle') : t('emptyFilterTitle')"
      :description="store.wallpapers.length === 0 ? t('emptyLibraryDesc') : t('emptyFilterDesc')"
    />

    <div v-else class="wallpaper-grid">
      <div
        v-for="item in filteredWallpapers"
        :key="item.id"
        :ref="
          (el) => {
            if (!item.previewUrl && item.mediaType === 'video') {
              registerVideoCardEl(item.id, el);
            }
          }
        "
        role="button"
        tabindex="0"
        class="wallpaper-card"
        :class="{ 'menu-open': menuItem?.id === item.id }"
        :aria-pressed="store.settings.activeWallpaperId === item.id && store.settings.enabled"
        @click="store.activateWallpaper(item.id)"
        @keydown.enter.prevent="store.activateWallpaper(item.id)"
        @keydown.space.prevent="store.activateWallpaper(item.id)"
        @contextmenu.prevent="openMenuAtPointer(item, $event)"
      >
        <div class="card-thumb">
          <img
            v-if="item.previewUrl"
            :src="item.previewUrl"
            :alt="item.title"
            class="card-media"
            loading="lazy"
            decoding="async"
            draggable="false"
          />
          <video
            v-else-if="item.mediaType === 'video' && visibleVideoIds.has(item.id)"
            :src="item.entryUrl"
            class="card-media"
            preload="metadata"
            muted
            playsinline
          />
          <div v-else class="card-placeholder">{{ mediaLabel(item.mediaType) }}</div>

          <div class="card-badges">
            <Badge variant="muted">{{ mediaLabel(item.mediaType) }}</Badge>
            <Badge
              v-if="store.settings.activeWallpaperId === item.id && store.settings.enabled"
              variant="accent"
            >
              {{ t('activeBadge') }}
            </Badge>
          </div>

          <button
            type="button"
            class="card-menu-trigger"
            :aria-label="t('cardMenuMore')"
            :title="t('cardMenuMore')"
            @click.stop="openMenuAtButton(item, $event)"
            @keydown.enter.stop
            @keydown.space.stop
          >
            &middot;&middot;&middot;
          </button>
        </div>

        <div class="card-footer">
          <span class="card-title" :title="item.title">{{ item.title }}</span>
          <span class="card-source">
            {{ item.source === 'steam' ? t('filterSteam') : t('filterLocal') }}
          </span>
        </div>
      </div>
    </div>

    <CardMenu
      :item="menuItem"
      :x="menuX"
      :y="menuY"
      :busy="menuItem ? store.isItemBusy(menuItem.id) : false"
      @close="closeMenu"
      @apply="(item) => store.activateWallpaper(item.id)"
      @rename="openRenameDialog"
      @delete="(item) => (deleteTarget = item)"
    />

    <Teleport to="body">
      <div
        v-if="renameTarget"
        class="rename-dialog-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="t('renameDialogTitle')"
        @click.self="renameTarget && !store.isItemBusy(renameTarget.id) && (renameTarget = null)"
        @keydown.esc="renameTarget && !store.isItemBusy(renameTarget.id) && (renameTarget = null)"
      >
        <form class="rename-dialog-card" @submit.prevent="submitCardRename">
          <h3 class="rename-dialog-title">{{ t('renameDialogTitle') }}</h3>
          <TextField
            v-model="renameDraft"
            :placeholder="t('renamePlaceholder')"
            :disabled="store.isItemBusy(renameTarget.id)"
          />
          <div class="rename-dialog-actions">
            <Button
              variant="ghost"
              :disabled="store.isItemBusy(renameTarget.id)"
              @click="renameTarget = null"
            >
              {{ t('cancel') }}
            </Button>
            <Button
              type="submit"
              variant="primary"
              :loading="store.getItemAction(renameTarget.id) === 'renaming'"
            >
              {{ t('save') }}
            </Button>
          </div>
        </form>
      </div>
    </Teleport>

    <ConfirmDialog
      :open="deleteTarget !== null"
      :title="t('deleteDialogTitle')"
      :message="t('deleteDialogMessage', { title: deleteTarget?.title ?? '' })"
      :confirm-label="t('confirmDelete')"
      :cancel-label="t('cancel')"
      :loading="deleteTarget ? store.getItemAction(deleteTarget.id) === 'deleting' : false"
      @confirm="confirmCardDelete"
      @cancel="deleteTarget = null"
    />
  </section>
</template>

<style scoped src="../styles/wallpapers/grid.css" />
