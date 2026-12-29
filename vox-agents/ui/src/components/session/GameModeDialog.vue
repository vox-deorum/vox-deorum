<script setup lang="ts">
/**
 * Game mode selection dialog for choosing how to start a session
 */

import Dialog from 'primevue/dialog';
import Button from 'primevue/button';

export type GameMode = 'start' | 'load' | 'wait';

interface Props {
  visible: boolean;
  loading?: boolean;
}

interface Emits {
  (e: 'update:visible', value: boolean): void;
  (e: 'select', mode: GameMode): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

function selectMode(mode: GameMode) {
  emit('select', mode);
  emit('update:visible', false);
}

function closeDialog() {
  if (!props.loading) {
    emit('update:visible', false);
  }
}
</script>

<template>
  <Dialog
    :visible="visible"
    header="Select Game Mode"
    :modal="true"
    :style="{ width: 'min(40rem, 95vw)' }"
    :closable="!loading"
    :dismissableMask="!loading"
    @update:visible="closeDialog"
  >
    <div class="mode-selection">
      <p class="mb-4">Choose how to start your session:</p>

      <div class="mode-options">
        <Button
          label="Start New Game"
          class="mode-button"
          @click="selectMode('start')"
          :disabled="loading"
        >
          <i class="pi pi-plus mr-2"></i>
          <div class="text-left">
            <div class="font-bold">Start New Game</div>
            <div class="mode-detail">Start Civilization V with Vox Deorum and start a fresh game</div>
          </div>
        </Button>

        <Button
          label="Load Game"
          severity="secondary"
          class="mode-button"
          @click="selectMode('load')"
          :disabled="loading"
        >
          <i class="pi pi-folder-open mr-2"></i>
          <div class="text-left">
            <div class="font-bold">Load Last Save</div>
            <div class="mode-detail">Start Civilization V with Vox Deorum and load the latest save</div>
          </div>
        </Button>

        <Button
          label="Wait for Game"
          severity="secondary"
          class="mode-button"
          @click="selectMode('wait')"
          :disabled="loading"
        >
          <i class="pi pi-clock mr-2"></i>
          <div class="text-left">
            <div class="font-bold">Manual Start</div>
            <div class="mode-detail">Start the game with Vox Deorum (mods loaded <strong>automatically</strong>) and load your game manually</div>
          </div>
        </Button>
      </div>
    </div>

    <template #footer>
      <Button
        label="Cancel"
        severity="secondary"
        text
        @click="closeDialog"
        :disabled="loading"
      />
    </template>
  </Dialog>
</template>

<style scoped>
.mode-options {
  display: flex;
  flex-direction: column;
  gap: var(--vd-gap);
}

.mode-button {
  width: 100%;
  padding: var(--vd-pad);
  justify-content: flex-start;
  text-align: left;
}

.mode-detail {
  font-size: var(--vd-font-size-small);
  font-weight: 400;
}
</style>
