<!--
Component: NewChatDialog
Purpose: Starts an alternative chat in the running game: with which leader, who answers, and as whom.
It names every leader, met or not.
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AutoComplete from 'primevue/autocomplete';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import ProgressSpinner from 'primevue/progressspinner';
import Select from 'primevue/select';
import { api } from '@/api/client';
import { useChatLauncher } from '@/composables/useChatLauncher';
import { errorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { userRoleSuggestions, type ParticipantIdentity, type SelectOption } from '@/utils/types';

const props = defineProps<{
  /** Live context of the leader to start with. */
  contextId?: string;
}>();
const visible = defineModel<boolean>('visible', { required: true });

/** Seat number of an observer, who speaks for no civilization. */
const observerID = -1;
const voices = [
  { value: 'spokesperson', title: 'Spokesperson', body: 'Answers questions.' },
  { value: 'diplomat', title: 'Diplomat', body: 'Negotiates. Accepted deals take effect in the game.' },
] as const;

const loading = ref(false);
const loadError = ref('');
/** Every living major civilization, by player ID. */
const identities = ref<Record<number, ParticipantIdentity>>({});
/** Live context of each civilization that can answer, by player ID. */
const contexts = ref<Record<number, string>>({});
const you = ref<number>();

const leader = ref<number>();
const voice = ref<'spokesperson' | 'diplomat'>('spokesperson');
const caller = ref(observerID);
const role = ref('the leader');
const suggestions = ref<string[]>([]);
let loadCount = 0;

const { isCreatingSession, launchError, launchChat, resetLaunch } = useChatLauncher(() => { visible.value = false; });

/** Name one civilization in a list of choices. */
function option(id: number): SelectOption<number> {
  const { name, leader: person } = identities.value[id]!;
  return { value: id, label: `${person} of ${name}${id === you.value ? ' (you)' : ''}` };
}

const seats = computed(() => Object.keys(identities.value).map(Number));
const leaderOptions = computed(() => seats.value.filter(id => contexts.value[id]).map(option));
/** A diplomat negotiates between two civilizations, so an observer cannot talk to one. */
const callerOptions = computed(() => [
  ...(voice.value === 'spokesperson' ? [{ value: observerID, label: 'An observer' }] : []),
  ...seats.value.filter(id => id !== leader.value).map(option),
]);

/** Read the leaders of the running game and start with the requested one, or else with one already met. */
async function load(): Promise<void> {
  const count = ++loadCount;
  loading.value = true;
  loadError.value = '';
  resetLaunch();
  try {
    const [game, summary] = await Promise.all([api.getGameLeaders(), api.getPlayersSummary(true)]);
    if (count !== loadCount) return;
    if (game.gameID !== summary.gameID) throw new Error('Another game was loaded meanwhile.');
    identities.value = Object.fromEntries(Object.entries(summary.players).flatMap(([id, player]) =>
      typeof player === 'object' ? [[id, { name: player.Civilization, leader: player.Leader }]] : []));
    contexts.value = Object.fromEntries([...game.leaders, ...(game.you ? [game.you] : [])].flatMap(({ playerID, contextId }) =>
      contextId ? [[playerID, contextId]] : []));
    you.value = game.you?.playerID;
    voice.value = 'spokesperson';
    const firstMet = game.leaders.find(({ met, contextId }) => met && contextId)?.playerID;
    leader.value = props.contextId ? seats.value.find(id => contexts.value[id] === props.contextId) : firstMet ?? leaderOptions.value[0]?.value;
    if (props.contextId && leader.value === undefined) loadError.value = 'This leader cannot answer in the running game.';
    caller.value = observerID;
  } catch (error) {
    if (count !== loadCount) return;
    logger.error('Failed to load the leaders for a new chat:', error);
    loadError.value = errorMessage(error, 'Failed to load the leaders');
  } finally {
    if (count === loadCount) loading.value = false;
  }
}

/** Suggest roles that contain the typed text. */
function suggestRoles({ query }: { query: string }): void {
  suggestions.value = userRoleSuggestions.filter(suggestion => suggestion.includes(query.toLowerCase()));
}

/** Open the chat described by the form. */
async function start(): Promise<void> {
  if (leader.value === undefined) return;
  const request = {
    contextId: contexts.value[leader.value],
    callerPlayerID: caller.value,
    ...(caller.value === observerID ? {} : { callerRole: role.value.trim() || undefined, callerIdentity: identities.value[caller.value] }),
  };
  await launchChat(voice.value === 'diplomat'
    ? { ...request, mode: 'diplomacy', targetPlayerID: leader.value, targetIdentity: identities.value[leader.value] }
    : { ...request, agentName: 'spokesperson' }, 'Failed to start the chat');
}

// Start fresh at every opening. Closing drops an answer that is still on its way.
watch(visible, open => {
  if (open) void load();
  else {
    loadCount++;
    resetLaunch();
  }
}, { immediate: true });

// When the chosen caller cannot speak here, take the person's own civilization or the first choice.
watch(callerOptions, options => {
  if (options.some(({ value }) => value === caller.value)) return;
  caller.value = (options.find(({ value }) => value === you.value) ?? options[0])?.value ?? observerID;
});

watch(caller, () => { role.value = 'the leader'; });
</script>

<template>
  <Dialog v-model:visible="visible" modal header="New chat" class="new-chat-dialog">
    <div v-if="loading" class="loading-container new-chat-state" role="status">
      <ProgressSpinner />
      <p>Loading the leaders...</p>
    </div>
    <div v-else-if="loadError" class="error-container new-chat-state" role="alert">
      <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
      <p>{{ loadError }}</p>
      <Button label="Try again" severity="secondary" @click="load" />
    </div>
    <div v-else-if="leaderOptions.length === 0" class="empty-state new-chat-state">
      <p>No leader in this game can answer.</p>
    </div>

    <form v-else id="new-chat-form" class="new-chat-form" @submit.prevent="start">
      <div class="setup-field">
        <label id="new-chat-leader-label" for="new-chat-leader">Leader</label>
        <Select v-model="leader" labelId="new-chat-leader" ariaLabelledby="new-chat-leader-label new-chat-leader"
          :options="leaderOptions" optionLabel="label" optionValue="value" />
      </div>
      <div role="radiogroup" aria-labelledby="new-chat-voice-label">
        <span id="new-chat-voice-label" class="setup-label">Who answers</span>
        <div class="new-chat-voices">
          <label v-for="choice in voices" :key="choice.value" class="setup-wizard-choice">
            <input v-model="voice" type="radio" name="new-chat-voice" :value="choice.value">
            <span><strong>{{ choice.title }}</strong><small>{{ choice.body }}</small></span>
          </label>
        </div>
      </div>
      <div class="setup-field">
        <label id="new-chat-caller-label" for="new-chat-caller">You speak as</label>
        <Select v-model="caller" labelId="new-chat-caller" ariaLabelledby="new-chat-caller-label new-chat-caller"
          :options="callerOptions" optionLabel="label" optionValue="value" />
      </div>
      <div v-if="caller !== observerID" class="setup-field">
        <label for="new-chat-role">Your role</label>
        <AutoComplete v-model="role" inputId="new-chat-role" :suggestions="suggestions" dropdown @complete="suggestRoles" />
      </div>
      <p v-if="launchError" class="setup-problem" role="alert">{{ launchError }}</p>
    </form>

    <template #footer>
      <Button label="Cancel" severity="secondary" text @click="visible = false" />
      <Button label="Start chat" type="submit" form="new-chat-form" :loading="isCreatingSession"
        :disabled="loading || !!loadError || leaderOptions.length === 0 || isCreatingSession" />
    </template>
  </Dialog>
</template>
