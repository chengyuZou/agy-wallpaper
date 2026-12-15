<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, ConfirmDialog, TextField } from '../../components';
import { t } from '../../i18n';
import { useWallpapersStore } from '../../stores/wallpapers';

const wallpapersStore = useWallpapersStore();

const renaming = ref(false);
const renameDraft = ref('');
const deleteDialogOpen = ref(false);

const active = computed(() => wallpapersStore.activeWallpaper);
const isLocalActive = computed(() => active.value?.source === 'local');
const activeAction = computed(() =>
  active.value ? wallpapersStore.getItemAction(active.value.id) : null,
);

watch(
  () => active.value?.id,
  () => {
    renaming.value = false;
    deleteDialogOpen.value = false;
  },
);

const mediaLabel = computed(() => {
  switch (active.value?.mediaType) {
    case 'video':
      return t('mediaVideo');
    case 'web':
      return t('mediaWeb');
    case 'scene':
      return t('mediaScene');
    default:
      return t('mediaImage');
  }
});

function startRename(): void {
  if (!active.value) {
    return;
  }
  renameDraft.value = active.value.title;
  renaming.value = true;
}

async function submitRename(): Promise<void> {
  if (!active.value) {
    return;
  }
  const ok = await wallpapersStore.renameLocal(active.value.id, renameDraft.value);
  if (ok) {
    renaming.value = false;
  }
}

function confirmDelete(): void {
  if (!active.value) {
    return;
  }
  const targetId = active.value.id;
  deleteDialogOpen.value = false;
  void wallpapersStore.deleteLocal(targetId);
}
</script>

<template>
  <div v-if="active" class="detail-meta">
    <h2 class="detail-title">{{ active.title }}</h2>
    <p class="detail-sub">
      {{ active.source === 'steam' ? t('sourceSteam') : t('sourceLocal') }} · {{ mediaLabel }}
    </p>

    <div v-if="isLocalActive && !renaming" class="inline-actions">
      <Button
        size="sm"
        :disabled="wallpapersStore.isItemBusy(active.id)"
        @click="startRename"
      >
        {{ t('rename') }}
      </Button>
      <Button
        variant="danger"
        size="sm"
        :loading="activeAction === 'deleting'"
        :disabled="activeAction === 'renaming'"
        @click="deleteDialogOpen = true"
      >
        {{ t('delete') }}
      </Button>
    </div>

    <form v-if="isLocalActive && renaming" class="rename-row" @submit.prevent="submitRename">
      <TextField
        v-model="renameDraft"
        :placeholder="t('renamePlaceholder')"
        :disabled="activeAction === 'renaming'"
      />
      <Button
        type="submit"
        variant="primary"
        size="sm"
        :loading="activeAction === 'renaming'"
      >
        {{ t('save') }}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        :disabled="activeAction === 'renaming'"
        @click="renaming = false"
      >
        {{ t('cancel') }}
      </Button>
    </form>

    <ConfirmDialog
      :open="deleteDialogOpen"
      :title="t('deleteDialogTitle')"
      :message="t('deleteDialogMessage', { title: active.title })"
      :confirm-label="t('confirmDelete')"
      :cancel-label="t('cancel')"
      @confirm="confirmDelete"
      @cancel="deleteDialogOpen = false"
    />
  </div>
</template>

<style scoped src="../../styles/wallpapers/inspector/inspector.css" />
