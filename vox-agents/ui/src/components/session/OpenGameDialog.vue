<script setup lang="ts">
/** Asks what to do with a Civ V that is already open, and waits there until the start goes on or fails. */

import { nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import Message from 'primevue/message';
import type { OpenGameAnswer, OpenGameReason } from '@/utils/types';

const props = defineProps<{
  visible: boolean;
  reason: OpenGameReason;
  /** The answer being carried out, or null while the player chooses. */
  waiting: OpenGameAnswer | null;
  /** Why the last answer did not work, or empty. */
  problem: string;
}>();
const emit = defineEmits<{
  /** The player's answer, or null to cancel the start. */
  (event: 'answer', answer: OpenGameAnswer | null): void;
  /** The dialog has left the screen, so the focus can go back. */
  (event: 'hidden'): void;
}>();

const heading = ref<HTMLElement | null>(null);
const keepButton = ref<{ $el: HTMLElement } | null>(null);
const closeButton = ref<{ $el: HTMLElement } | null>(null);

/** Cancel the start, unless the answer is already being carried out. */
function cancel(): void {
  if (!props.waiting) emit('answer', null);
}

/** The pressed button is disabled during the wait, so keep the focus in the dialog, and return it to that button afterwards. */
watch(() => props.waiting, async (waiting, before) => {
  if (!props.visible) return;
  await nextTick();
  (waiting ? heading.value : (before === 'join' && keepButton.value ? keepButton.value : closeButton.value)?.$el)?.focus();
});
</script>

<template>
  <Dialog
    :visible="visible" modal class="open-game-dialog" aria-labelledby="open-game-title"
    :closable="!waiting" :closeOnEscape="!waiting" @update:visible="cancel" @after-hide="emit('hidden')"
  >
    <template #header>
      <h2 id="open-game-title" ref="heading" tabindex="-1" autofocus>
        {{ reason === 'open' ? 'Civilization V is open' : 'Civ V may be open without the mods' }}
      </h2>
    </template>

    <Message v-if="problem && !waiting" severity="error" :closable="false">{{ problem }}</Message>
    <p v-if="reason === 'open'">Save your game first. Civ V then closes, and opens again with your new game.</p>
    <template v-else>
      <p>Save your game before you reopen it. Civ V then closes, and opens again with the mods on.</p>
      <p>If you keep it open, you may need to turn the mods on there yourself.</p>
    </template>
    <p class="open-game-wait" role="status">
      <template v-if="waiting">
        <i class="pi pi-spinner pi-spin" aria-hidden="true" />
        <span>{{ waiting === 'close' ? 'Waiting for Civ V to close. If it asks you something, answer it there. This can take a minute.' : 'Connecting to your open Civ V.' }}</span>
      </template>
    </p>

    <template #footer>
      <Button v-if="reason === 'open'" label="Cancel" severity="secondary" :disabled="!!waiting" @click="cancel" />
      <Button v-else ref="keepButton" label="Keep it open" severity="secondary" :disabled="!!waiting" @click="emit('answer', 'join')" />
      <Button
        ref="closeButton" :label="reason === 'open' ? 'Close Civ V and start' : 'Reopen with the mods'"
        :disabled="!!waiting" @click="emit('answer', 'close')"
      />
    </template>
  </Dialog>
</template>
