<!-- Asks what to exit, saves the game first when Civ V closes too, and reports what happened. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import { useToast } from 'primevue/usetoast';
import { api, RequestError } from '@/api/client';
import type { DebugExit, DebugExitRefusal } from '@/utils/types';
import { errorMessage } from '@/utils/errors';

type Step = 'ask' | 'quit' | 'saving' | 'failed' | 'done';

const toast = useToast();
const visible = ref(false);
const step = ref<Step>('ask');
const busy = ref(false);
const exit = ref<DebugExit>();
/** Why the game could not be saved, or what is left to do after the exit. */
const detail = ref('');
const doneTitle = ref('');

const withCiv = computed(() => exit.value?.closes === 'game' || exit.value?.closes === 'civ');
const title = computed(() => ({
  ask: withCiv.value ? 'Exit Vox Deorum and Civ V?' : 'Exit Vox Deorum?',
  quit: 'Civ V has closed',
  saving: 'Saving your game',
  failed: 'Your game could not be saved',
  done: doneTitle.value,
})[step.value]);
const text = computed(() => ({
  ask: exit.value?.closes === 'game' ? 'Your game will be saved first.'
    : exit.value?.closes === 'headless' ? 'Your headless game will close.' : '',
  quit: 'Exit Vox Deorum too?',
  saving: 'Then Civ V and Vox Deorum close.',
  failed: `Nothing was closed. ${detail.value}`,
  done: detail.value,
})[step.value]);
/** Once the exit is on its way there is nothing left to choose. */
const choosing = computed(() => step.value !== 'saving' && step.value !== 'done');

/**
 * Look up what is open, then ask about it. `afterQuit` asks the player who has just quit Civ V.
 * Returns whether it asked, which it does not while the dialog is already open.
 */
async function ask(afterQuit = false): Promise<boolean> {
  if (visible.value) return false;
  try {
    exit.value = await api.getExit();
    step.value = afterQuit ? 'quit' : 'ask';
    visible.value = true;
  } catch (error) {
    // The page asks again by itself after a quit.
    if (!afterQuit) toast.add({ severity: 'error', summary: 'Could not reach Vox Deorum', detail: errorMessage(error), life: 5000 });
  }
  return visible.value;
}

/** Exit Vox Deorum, and Civ V too with `closeDesktop`. A failed save closes nothing and asks again. */
async function leave(closeDesktop: boolean, withoutSaving = false) {
  if (!exit.value || busy.value) return;
  busy.value = true;
  if (closeDesktop && exit.value.closes === 'game' && !withoutSaving) step.value = 'saving';
  try {
    const { launch, game } = exit.value;
    const { saveName } = await api.exitLaunch({ launch, game, closeDesktop, withoutSaving });
    doneTitle.value = saveName ? 'Your game is saved'
      : closeDesktop ? 'Vox Deorum and Civ V are closing' : 'Vox Deorum is closing';
    detail.value = [saveName ? `Load “${saveName}” to continue.` : !closeDesktop && withCiv.value && step.value === 'ask' ? 'Civ V stays open.' : '',
      'You can close this tab.'].filter(Boolean).join(' ');
    step.value = 'done';
  } catch (error) {
    const refusal = error instanceof RequestError ? error.body as DebugExitRefusal | undefined : undefined;
    if (refusal?.reason === 'saveFailed') {
      detail.value = refusal.error;
      step.value = 'failed';
    } else {
      visible.value = false;
      toast.add({ severity: 'error', summary: 'Nothing was closed', detail: errorMessage(error), life: 5000 });
    }
  } finally {
    busy.value = false;
  }
}

defineExpose({ ask });
</script>

<template>
  <Dialog v-model:visible="visible" modal :header="title" :closable="false" :close-on-escape="choosing && !busy"
    :style="{ width: '29rem', maxWidth: '95vw' }">
    <p v-if="text" role="status">
      <i v-if="step === 'saving'" class="pi pi-spin pi-spinner mr-2" aria-hidden="true"></i>{{ text }}
    </p>
    <template v-if="choosing" #footer>
      <Button :label="step === 'quit' ? 'Keep it running' : 'Cancel'" severity="secondary" autofocus :disabled="busy" @click="visible = false" />
      <template v-if="step === 'failed'">
        <Button label="Exit without saving" severity="danger" outlined :disabled="busy" @click="leave(true, true)" />
        <Button label="Try again" :disabled="busy" @click="leave(true)" />
      </template>
      <template v-else-if="step === 'ask' && withCiv">
        <Button label="Exit Vox Deorum" severity="secondary" :disabled="busy" @click="leave(false)" />
        <Button label="Exit both" :loading="busy" @click="leave(true)" />
      </template>
      <Button v-else label="Exit" :loading="busy" @click="leave(false)" />
    </template>
  </Dialog>
</template>
