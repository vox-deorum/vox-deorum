<!--
View: ChatView
Purpose: How to talk with leaders in Civ V, the leaders of the running game, and the alternative chats.
Unmet leaders stay hidden until the person asks for one by a click.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import Button from 'primevue/button';
import Message from 'primevue/message';
import DeleteSessionDialog from '@/components/chat/DeleteSessionDialog.vue';
import LeaderFigure from '@/components/chat/LeaderFigure.vue';
import LeaderPortrait from '@/components/chat/LeaderPortrait.vue';
import NewChatDialog from '@/components/chat/launch/NewChatDialog.vue';
import GameStatePanel from '@/components/shared/GameStatePanel.vue';
import { api } from '@/api/client';
import { useChatLauncher } from '@/composables/useChatLauncher';
import { fetchLeaders, gameLeaders, leadersError, leadersState, startLeadersPolling } from '@/stores/leaders';
import { chatSessions, refreshChatDataAfterDelete, startChatPolling } from '@/stores/telemetry';
import { errorMessage } from '@/utils/errors';
import type { EnvoyThread, GameLeader, ParticipantIdentity } from '@/utils/types';
import { agentName, audienceID, identityOf } from '@vox/diplomacy/transcript/transcript-utils';

const router = useRouter();
const { isCreatingSession, launchError, launchChat } = useChatLauncher(() => undefined);

/** The buttons of the leader screen, in the game's order. */
const sceneButtons = ['Declare War', 'Trade', 'Demand', 'Converse', 'Discuss', 'Goodbye'];

/** Unmet leaders the person chose to see, by player ID. Kept only while the page is open. */
const revealed = ref<Record<number, ParticipantIdentity>>({});
/** Leaders whose names are on their way, each with the click that asked. */
const revealing = ref(new Map<number, symbol>());
const revealError = ref('');

const showNewChat = ref(false);
/** Live context of the leader to start with in the dialog. */
const newChatContext = ref<string>();
const showDelete = ref(false);
const chatToDelete = ref<EnvoyThread | null>(null);

const you = computed(() => gameLeaders.value?.you);
const canChat = computed(() => gameLeaders.value?.leaders.some(({ contextId }) => contextId) ?? false);

/** Leaders already met, the latest conversation first, and then the unmet ones. */
const leaders = computed(() => [...gameLeaders.value?.leaders ?? []].sort((a, b) =>
  Number(b.met) - Number(a.met)
  || (a.met ? (b.lastTurn ?? -1) - (a.lastTurn ?? -1) : 0)
  || a.playerID - b.playerID));

/** Chats that are not the person's own conversations. A diplomacy chat of another game cannot go on here. */
const otherChats = computed(() => chatSessions.value.filter(chat => !chat.diplomacy
  || (chat.gameID === gameLeaders.value?.gameID && audienceID(chat) !== you.value?.playerID)));

/** Name a leader the way the game does. */
function nameOf(identity: { name?: string; leader?: string }): string {
  return identity.leader ? `${identity.leader} of ${identity.name}` : identity.name ?? '';
}

/** Name the leader who answers in an alternative chat. */
function chatName(chat: EnvoyThread): string {
  const identity = identityOf(chat, chat.agent);
  return identity ? nameOf(identity) : chat.title ?? `Player ${chat.agent}`;
}

/** Say who answers in an alternative chat, and for which civilization the person speaks. */
function chatRoles(chat: EnvoyThread): string {
  const voice = agentName(chat) ?? 'agent';
  const caller = audienceID(chat);
  const roles = voice.charAt(0).toUpperCase() + voice.slice(1);
  if (chat.contextType === 'database') return `${roles}, turn ${chat.metadata?.turn ?? 0} of ${chat.gameID}`;
  return caller < 0 ? roles : `${roles}, as ${identityOf(chat, caller)?.name ?? `Player ${caller}`}`;
}

/** Open a saved chat. */
function openChat(chat: EnvoyThread): void {
  void router.push({ name: 'chat-detail', params: { sessionId: chat.id } });
}

/** Ask for a new alternative chat, starting from a leader when one was chosen. */
function askNewChat(contextId?: string): void {
  newChatContext.value = contextId;
  showNewChat.value = true;
}

/** Open the conversation the person has with a leader, the same one as in Civ V. Someone who only watches chooses how to talk. */
function talk(leader: GameLeader): void {
  if (!you.value) return askNewChat(leader.contextId);
  void launchChat({
    mode: 'diplomacy',
    contextId: leader.contextId,
    targetPlayerID: leader.playerID,
    targetIdentity: identity(leader),
    callerPlayerID: you.value.playerID,
    callerIdentity: identity(you.value),
    callerRole: 'the leader',
  }, 'Failed to open the conversation');
}

/** The identity the server knows a leader by, if the page has it. */
function identity({ name, leader }: GameLeader): ParticipantIdentity | undefined {
  return name ? { name, leader: leader ?? '' } : undefined;
}

/** Show or hide who an unmet leader is. The name is read from the server only now, and a second click takes it back. */
async function toggleLeader(id: number): Promise<void> {
  revealError.value = '';
  if (revealed.value[id]) {
    delete revealed.value[id];
    return;
  }
  if (revealing.value.delete(id)) return;
  const click = Symbol();
  revealing.value.set(id, click);
  /** Whether this click still counts: the person did not take it back, and the game is the same. */
  const wanted = () => revealing.value.get(id) === click;
  try {
    const { gameID, players } = await api.getPlayersSummary(true);
    // In another game this player ID is someone else.
    if (!wanted() || gameLeaders.value?.gameID !== gameID) return;
    const player = players[id];
    if (typeof player !== 'object') throw new Error('This leader is no longer in the game.');
    revealed.value[id] = { name: player.Civilization, leader: player.Leader };
  } catch (error) {
    if (wanted()) revealError.value = errorMessage(error, 'Failed to load the leader');
  } finally {
    if (wanted()) revealing.value.delete(id);
  }
}

/** Ask before deleting an alternative chat. */
function askDelete(chat: EnvoyThread): void {
  chatToDelete.value = chat;
  showDelete.value = true;
}

// Another game has other leaders behind the same player IDs.
watch(() => gameLeaders.value?.gameID, () => {
  revealed.value = {};
  revealing.value.clear();
});

const stopPolling: Array<() => void> = [];

/** Follow the running game and its chats while the page is open. */
onMounted(() => stopPolling.push(startLeadersPolling(), startChatPolling()));

/** Stop following them. */
onUnmounted(() => stopPolling.forEach(stop => stop()));
</script>

<template>
  <div class="game-page">
    <section class="game-how" aria-labelledby="chat-title">
      <div class="game-how-text">
        <h1 id="chat-title">Chat with leaders</h1>
        <p>In Civ V:</p>
        <ol>
          <li>Open the screen of a leader you have met.</li>
          <li><span>Choose <strong>Converse</strong>.</span></li>
        </ol>
      </div>
      <div class="game-scene chat-scene" aria-hidden="true">
        <LeaderFigure />
        <ul>
          <li v-for="name in sceneButtons" :key="name" :class="{ 'chat-scene-hit': name === 'Converse' }">{{ name }}</li>
        </ul>
      </div>
    </section>

    <Message v-if="launchError || revealError" severity="error" :closable="false">{{ launchError || revealError }}</Message>

    <GameStatePanel v-if="leadersState !== 'ready'" :state="leadersState" what="the leaders" :error="leadersError" @retry="fetchLeaders">
      <Button label="Past games" severity="secondary" outlined @click="router.push({ name: 'telemetry' })" />
    </GameStatePanel>
    <section v-else-if="!canChat" class="panel-container game-blank">
      <h2>This game has no diplomats</h2>
      <div><Button label="Change the setup" @click="router.push({ name: 'session' })" /></div>
    </section>

    <section v-else class="panel-container game-panel" aria-labelledby="chat-leaders">
      <div class="game-panel-head">
        <h2 id="chat-leaders">Leaders in this game</h2>
        <span class="game-turn">Turn {{ gameLeaders?.turn }}</span>
      </div>
      <ul class="game-rows">
        <li v-for="leader in leaders" :key="leader.playerID">
          <template v-if="leader.met">
            <button v-if="leader.contextId" type="button" class="game-row" :disabled="isCreatingSession" @click="talk(leader)">
              <LeaderPortrait :name="leader.name" />
              <strong class="game-row-name">{{ nameOf(leader) }}</strong>
              <span class="game-row-action">{{ you && leader.lastTurn !== undefined ? 'Continue' : 'Chat' }}</span>
            </button>
            <div v-else class="game-row">
              <LeaderPortrait :name="leader.name" />
              <strong class="game-row-name">{{ nameOf(leader) }}</strong>
              <span class="text-muted">No diplomat</span>
            </div>
          </template>
          <!-- The placeholder is the same for everyone, so the page source does not give a name away. -->
          <button v-else type="button" class="game-row" :aria-expanded="!!revealed[leader.playerID]"
            :aria-label="revealed[leader.playerID] ? undefined : `Player ${leader.playerID}, not met yet. Show who it is.`"
            :aria-busy="revealing.has(leader.playerID)" @click="toggleLeader(leader.playerID)">
            <template v-if="revealed[leader.playerID]">
              <LeaderPortrait :name="revealed[leader.playerID]!.name" />
              <strong class="game-row-name">{{ nameOf(revealed[leader.playerID]!) }}</strong>
              <span class="game-row-action"><i class="pi pi-eye-slash" aria-hidden="true"></i>Hide</span>
            </template>
            <template v-else>
              <LeaderPortrait icon="pi-eye-slash" />
              <span class="game-row-name"><strong class="game-row-hidden" aria-hidden="true">Leader of Somewhere</strong></span>
              <span class="game-row-action"><i :class="revealing.has(leader.playerID) ? 'pi pi-spin pi-spinner' : 'pi pi-eye'" aria-hidden="true"></i>Show</span>
            </template>
          </button>
        </li>
      </ul>
    </section>

    <section v-if="canChat || otherChats.length > 0" class="panel-container game-panel" aria-labelledby="chat-other">
      <div class="game-panel-head">
        <h2 id="chat-other">Alternative chat</h2>
        <Button v-if="canChat" label="New chat" icon="pi pi-plus" severity="secondary" outlined @click="askNewChat()" />
      </div>
      <ul v-if="otherChats.length > 0" class="game-rows">
        <li v-for="chat in otherChats" :key="chat.id">
          <button type="button" class="game-row" @click="openChat(chat)">
            <LeaderPortrait :name="identityOf(chat, chat.agent)?.name" :icon="identityOf(chat, chat.agent) ? undefined : 'pi-comments'" />
            <span class="game-row-name"><strong>{{ chatName(chat) }}</strong> <span class="text-muted">{{ chatRoles(chat) }}</span></span>
            <span class="game-row-action">Continue</span>
          </button>
          <Button icon="pi pi-trash" text rounded severity="secondary" :aria-label="`Delete the chat with ${chatName(chat)}`" @click="askDelete(chat)" />
        </li>
      </ul>
    </section>

    <NewChatDialog v-model:visible="showNewChat" :context-id="newChatContext" />
    <DeleteSessionDialog v-model="showDelete" :session="chatToDelete" @deleted="refreshChatDataAfterDelete" />
  </div>
</template>
