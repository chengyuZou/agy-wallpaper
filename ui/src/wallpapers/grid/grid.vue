<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { LOCAL_MEDIA_EXTENSION_LIST } from '../../../../src/wallpapers/local/media-extensions';
import type { PanelWallpaperItem } from '../../api/wallpapers';
import { Button, ConfirmDialog, EmptyState, TextField } from '../../components';
import { currentLocale, t } from '../../i18n';
import { useSettingsStore } from '../../stores/settings';
import { useWallpapersStore } from '../../stores/wallpapers';
import CardMenu from './card-menu.vue';
import WallpaperCard from './card.vue';

type SourceFilter = 'all' | 'steam' | 'local';

const ACCEPT_MEDIA_TYPES = LOCAL_MEDIA_EXTENSION_LIST.join(',');

const settingsStore = useSettingsStore();
const wallpapersStore = useWallpapersStore();
const isImporting = computed(() => wallpapersStore.listState === 'importing');
const isLoading = computed(() => wallpapersStore.listState === 'loading');
const fileInputRef = ref<HTMLInputElement | null>(null);
const importMenuAnchorRef = ref<HTMLElement | null>(null);
const importMenuOpen = ref(false);
const sourceFilter = ref<SourceFilter>('all');
const filterTabsRef = ref<HTMLElement | null>(null);
const filterButtonRefs = new Map<SourceFilter, HTMLButtonElement>();
const filterIndicatorLeft = ref(0);
const filterIndicatorWidth = ref(0);
const filterIndicatorReady = ref(false);
let filterResizeObserver: ResizeObserver | null = null;
const searchQuery = ref('');
const folderDialogOpen = ref(false);
const folderPathInput = ref('');

// Shared hover "..." and right-click context menu state.
const menuItem = ref<PanelWallpaperItem | null>(null);
const menuX = ref(0);
const menuY = ref(0);

// Card-level rename/delete dialogs so local items can be managed without activating them.
const renameTarget = ref<PanelWallpaperItem | null>(null);
const renameDraft = ref('');
const deleteTarget = ref<PanelWallpaperItem | null>(null);

// Shared observer tracking which fallback video cards (local videos without a saved thumbnail) are near the viewport.
const visibleVideoIds = reactive(new Set<string>());
const observedVideoCards = new Map<Element, string>();
let videoObserver: IntersectionObserver | null = null;

function resolveCardElement(target: unknown): Element | null {
  if (target instanceof Element) {
    return target;
  }
  if (target && typeof target === 'object' && 'el' in target) {
    const exposed = (target as { el?: unknown }).el;
    return exposed instanceof Element ? exposed : null;
  }
  return null;
}

function registerVideoCardEl(id: string, target: unknown): void {
  if (!videoObserver) {
    return;
  }

  const el = resolveCardElement(target);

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

function handleImportMenuOutsidePointer(event: PointerEvent): void {
  const target = event.target as Node | null;
  if (importMenuAnchorRef.value && target && importMenuAnchorRef.value.contains(target)) {
    return;
  }
  importMenuOpen.value = false;
}

function handleImportMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    importMenuOpen.value = false;
  }
}

watch(importMenuOpen, (isOpen) => {
  if (isOpen) {
    window.addEventListener('pointerdown', handleImportMenuOutsidePointer);
    window.addEventListener('keydown', handleImportMenuKeydown);
  } else {
    window.removeEventListener('pointerdown', handleImportMenuOutsidePointer);
    window.removeEventListener('keydown', handleImportMenuKeydown);
  }
});

function handleModalKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') {
    return;
  }
  if (folderDialogOpen.value) {
    closeFolderImportDialog();
  } else if (renameTarget.value) {
    renameTarget.value = null;
  }
}

watch(
  () => folderDialogOpen.value || renameTarget.value !== null,
  (hasOpenModal) => {
    if (hasOpenModal) {
      window.addEventListener('keydown', handleModalKeydown);
    } else {
      window.removeEventListener('keydown', handleModalKeydown);
    }
  },
);

function setFilterButtonRef(filter: SourceFilter, target: unknown): void {
  if (target instanceof HTMLButtonElement) {
    filterButtonRefs.set(filter, target);
  } else {
    filterButtonRefs.delete(filter);
  }
}

function syncFilterIndicator(): void {
  const activeButton = filterButtonRefs.get(sourceFilter.value);
  if (!activeButton) {
    return;
  }
  filterIndicatorLeft.value = activeButton.offsetLeft;
  filterIndicatorWidth.value = activeButton.offsetWidth;
}

const filterIndicatorStyle = computed(() => ({
  transform: `translateX(${filterIndicatorLeft.value}px)`,
  width: `${filterIndicatorWidth.value}px`,
  opacity: filterIndicatorWidth.value > 0 ? 1 : 0,
}));

watch(
  [
    sourceFilter,
    currentLocale,
    () => wallpapersStore.wallpapers.length,
    () => wallpapersStore.steamCount,
    () => wallpapersStore.localCount,
  ],
  () => {
    void nextTick(() => {
      syncFilterIndicator();
    });
  },
  { flush: 'post' },
);

onMounted(() => {
  syncFilterIndicator();
  requestAnimationFrame(() => {
    filterIndicatorReady.value = true;
  });

  if (typeof ResizeObserver !== 'undefined' && filterTabsRef.value) {
    filterResizeObserver = new ResizeObserver(() => {
      syncFilterIndicator();
    });
    filterResizeObserver.observe(filterTabsRef.value);
  }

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
  window.removeEventListener('pointerdown', handleImportMenuOutsidePointer);
  window.removeEventListener('keydown', handleImportMenuKeydown);
  window.removeEventListener('keydown', handleModalKeydown);
  filterResizeObserver?.disconnect();
  filterResizeObserver = null;
  filterButtonRefs.clear();
  videoObserver?.disconnect();
  videoObserver = null;
  observedVideoCards.clear();
  visibleVideoIds.clear();
});

const filteredWallpapers = computed(() => {
  const query = searchQuery.value.trim().toLowerCase();

  return wallpapersStore.wallpapers.filter((item) => {
    if (sourceFilter.value !== 'all' && item.source !== sourceFilter.value) {
      return false;
    }

    if (query.length > 0) {
      return item.title.toLowerCase().includes(query) || item.id.toLowerCase().includes(query);
    }

    return true;
  });
});

function toggleImportMenu(): void {
  if (isImporting.value) {
    return;
  }
  importMenuOpen.value = !importMenuOpen.value;
}

function triggerFileImport(): void {
  importMenuOpen.value = false;
  fileInputRef.value?.click();
}

function handleFileChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  const files = input.files ? Array.from(input.files) : [];
  input.value = '';

  if (files.length > 0) {
    void wallpapersStore.importFiles(files);
  }
}

function openFolderImportDialog(): void {
  importMenuOpen.value = false;
  folderPathInput.value = '';
  folderDialogOpen.value = true;
}

function closeFolderImportDialog(): void {
  if (isImporting.value) {
    return;
  }
  folderDialogOpen.value = false;
  folderPathInput.value = '';
}

async function submitFolderImport(): Promise<void> {
  if (isImporting.value) {
    return;
  }

  const imported = await wallpapersStore.importPaths([folderPathInput.value]);
  if (imported) {
    folderDialogOpen.value = false;
    folderPathInput.value = '';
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

// Closes immediately on valid submit so the card displays its own "Renaming..." overlay
// and the user can continue acting on other cards concurrently.
function submitCardRename(): void {
  const target = renameTarget.value;
  if (!target) {
    return;
  }

  const trimmed = renameDraft.value.trim();
  if (!trimmed) {
    return;
  }

  renameTarget.value = null;
  if (trimmed === target.title) {
    return;
  }

  void wallpapersStore.renameLocal(target.id, trimmed);
}

// Closes immediately on confirm so multiple cards can be deleted concurrently with per-card overlays.
function confirmCardDelete(): void {
  const target = deleteTarget.value;
  if (!target) {
    return;
  }

  deleteTarget.value = null;
  void wallpapersStore.deleteLocal(target.id);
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

      <div
        ref="filterTabsRef"
        class="filter-tabs"
        :class="{ 'indicator-animated': filterIndicatorReady }"
        role="group"
      >
        <span class="filter-indicator" :style="filterIndicatorStyle" aria-hidden="true" />
        <button
          :ref="(el) => setFilterButtonRef('all', el)"
          type="button"
          class="filter-tab"
          :aria-pressed="sourceFilter === 'all'"
          @click="sourceFilter = 'all'"
        >
          {{ t('filterAll') }} ({{ wallpapersStore.wallpapers.length }})
        </button>
        <button
          :ref="(el) => setFilterButtonRef('steam', el)"
          type="button"
          class="filter-tab"
          :aria-pressed="sourceFilter === 'steam'"
          @click="sourceFilter = 'steam'"
        >
          {{ t('filterSteam') }} ({{ wallpapersStore.steamCount }})
        </button>
        <button
          :ref="(el) => setFilterButtonRef('local', el)"
          type="button"
          class="filter-tab"
          :aria-pressed="sourceFilter === 'local'"
          @click="sourceFilter = 'local'"
        >
          {{ t('filterLocal') }} ({{ wallpapersStore.localCount }})
        </button>
      </div>

      <div ref="importMenuAnchorRef" class="import-dropdown">
        <Button
          variant="primary"
          :loading="isImporting"
          :aria-expanded="importMenuOpen"
          aria-haspopup="menu"
          @click="toggleImportMenu"
        >
          <span>{{ isImporting ? t('importing') : t('importMenuButton') }}</span>
          <span v-if="!isImporting" class="import-caret" aria-hidden="true">&#9662;</span>
        </Button>

        <Transition name="dropdown-pop">
          <div v-if="importMenuOpen" class="import-dropdown-menu" role="menu">
            <button
              type="button"
              class="import-dropdown-item"
              role="menuitem"
              @click="triggerFileImport"
            >
              <span class="import-dropdown-title">{{ t('importFilesOption') }}</span>
              <span class="import-dropdown-hint">{{ t('importFilesHint') }}</span>
            </button>

            <button
              type="button"
              class="import-dropdown-item"
              role="menuitem"
              @click="openFolderImportDialog"
            >
              <span class="import-dropdown-title">{{ t('importFolderOption') }}</span>
              <span class="import-dropdown-hint">{{ t('importFolderHint') }}</span>
            </button>
          </div>
        </Transition>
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

    <div class="grid-scroll">
      <EmptyState
        v-if="isLoading && wallpapersStore.wallpapers.length === 0"
        class="grid-empty"
        :title="t('scanning')"
      />

      <EmptyState
        v-else-if="filteredWallpapers.length === 0"
        class="grid-empty"
        :title="wallpapersStore.wallpapers.length === 0 ? t('emptyLibraryTitle') : t('emptyFilterTitle')"
        :description="wallpapersStore.wallpapers.length === 0 ? t('emptyLibraryDesc') : t('emptyFilterDesc')"
      />

      <div v-else class="wallpaper-grid">
        <WallpaperCard
          v-for="item in filteredWallpapers"
          :key="item.id"
          :ref="
            (instance) => {
              const needsVideoObserver = !item.previewUrl && item.mediaType === 'video';
              registerVideoCardEl(item.id, needsVideoObserver ? instance : null);
            }
          "
          :item="item"
          :active="settingsStore.settings.activeWallpaperId === item.id && settingsStore.settings.enabled"
          :menu-open="menuItem?.id === item.id"
          :show-video-fallback="visibleVideoIds.has(item.id)"
          :busy-action="wallpapersStore.getItemAction(item.id)"
          @activate="settingsStore.activateWallpaper"
          @open-context-menu="openMenuAtPointer"
          @open-button-menu="openMenuAtButton"
        />
      </div>
    </div>

    <CardMenu
      :item="menuItem"
      :x="menuX"
      :y="menuY"
      :busy="menuItem ? wallpapersStore.isItemBusy(menuItem.id) : false"
      @close="closeMenu"
      @apply="(item) => settingsStore.activateWallpaper(item.id)"
      @rename="openRenameDialog"
      @delete="(item) => (deleteTarget = item)"
    />

    <Teleport to="body">
      <Transition name="modal-fade">
        <div
          v-if="folderDialogOpen"
          class="modal-backdrop"
          role="dialog"
          aria-modal="true"
          :aria-label="t('importFolderDialogTitle')"
          @click.self="closeFolderImportDialog"
          @keydown.esc="closeFolderImportDialog"
        >
          <form class="modal-card" @submit.prevent="submitFolderImport">
            <h3 class="modal-title">{{ t('importFolderDialogTitle') }}</h3>
            <p class="modal-desc">{{ t('importFolderDialogDesc') }}</p>
            <TextField
              v-model="folderPathInput"
              :placeholder="t('importFolderPlaceholder')"
              :disabled="isImporting"
            />
            <div class="modal-actions">
              <Button
                variant="ghost"
                :disabled="isImporting"
                @click="closeFolderImportDialog"
              >
                {{ t('cancel') }}
              </Button>
              <Button
                type="submit"
                variant="primary"
                :loading="isImporting"
              >
                {{ t('importPathSubmit') }}
              </Button>
            </div>
          </form>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="modal-fade">
        <div
          v-if="renameTarget"
          class="modal-backdrop"
          role="dialog"
          aria-modal="true"
          :aria-label="t('renameDialogTitle')"
          @click.self="renameTarget = null"
          @keydown.esc="renameTarget = null"
        >
          <form class="modal-card" @submit.prevent="submitCardRename">
            <h3 class="modal-title">{{ t('renameDialogTitle') }}</h3>
            <TextField
              v-model="renameDraft"
              :placeholder="t('renamePlaceholder')"
            />
            <div class="modal-actions">
              <Button variant="ghost" @click="renameTarget = null">
                {{ t('cancel') }}
              </Button>
              <Button
                type="submit"
                variant="primary"
                :disabled="renameDraft.trim().length === 0"
              >
                {{ t('save') }}
              </Button>
            </div>
          </form>
        </div>
      </Transition>
    </Teleport>

    <ConfirmDialog
      :open="deleteTarget !== null"
      :title="t('deleteDialogTitle')"
      :message="t('deleteDialogMessage', { title: deleteTarget?.title ?? '' })"
      :confirm-label="t('confirmDelete')"
      :cancel-label="t('cancel')"
      @confirm="confirmCardDelete"
      @cancel="deleteTarget = null"
    />
  </section>
</template>

<style scoped src="../../styles/wallpapers/grid/grid.css" />
