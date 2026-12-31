<!--
View: ChatDetailView
Purpose: One conversation, laid out like the Converse panel in Civ V
-->
<template>
  <div class="chat-detail-container">
    <section class="chat-panel" aria-labelledby="chat-title">
      <header class="chat-head">
        <LeaderPortrait :name="agentCiv" :icon="agentCiv ? undefined : 'pi-comments'" />
        <h1 id="chat-title">{{ title }}</h1>
        <span v-if="rolesLine" class="text-muted">{{ rolesLine }}</span>
      </header>

      <div class="messages-wrapper">
        <ChatMessages
          v-if="thread"
          :messages="visibleMessages"
          :scroll-trigger="newChunkEvent"
          :user-label="userLabel"
          :agent-label="agentLabel"
          :user-civ="userCiv"
          :agent-civ="agentCiv"
          :spoken-only="ownChat"
          :you-i-d="audiencePlayerID"
          :them-i-d="thread.agent"
          :deal-outcomes="dealOutcomes"
          :deal-locked="closedThisTurn || isStreaming"
          @deal-review="showDeal = true"
        />
        <div v-else-if="loadError" class="error-container" role="alert">
          <i class="pi pi-exclamation-triangle"></i>
          <p>{{ loadError }}</p>
          <Button label="Try Again" icon="pi pi-refresh" severity="secondary" outlined @click="loadSession" />
        </div>
        <div v-else class="loading-container">
          <ProgressSpinner />
          <p>Loading chat...</p>
        </div>
      </div>

      <form v-if="thread" class="chat-foot" @submit.prevent="sendMessage">
        <span v-if="isStreaming" role="status">Envoy is thinking...</span>
        <span v-else-if="closedThisTurn">Conversation closed this turn.</span>
        <template v-else>
          <Textarea
            ref="messageBox"
            v-model="inputMessage"
            aria-label="Message"
            :rows="1"
            auto-resize
            class="chat-input"
            @keydown.enter="handleEnterKey"
          />
          <Button type="submit" label="Send" :disabled="!inputMessage.trim()" />
        </template>
      </form>
    </section>

    <div class="chat-side">
      <LeaderFigure />
      <Button
        v-if="thread?.diplomacy"
        label="Propose Deal"
        severity="secondary"
        outlined
        :disabled="isStreaming || closedThisTurn"
        @click="showDeal = true"
      />
      <Button label="Goodbye" severity="secondary" outlined @click="goBack" />
    </div>

    <!-- Deal screen: the wide three-panel in-game trade-board replica, shown as a modal over the
         conversation. Non-stacking; the board enforces its own min-width and scrolls horizontally
         on narrow viewports. Mounted only while open (v-if="showDeal") so each open, including from
         a card's Review, reloads the current active proposal into the board. -->
    <Dialog
      v-if="thread?.diplomacy"
      v-model:visible="showDeal"
      modal
      :header="`Deal with ${title}`"
      :style="{ width: 'min(1400px, 95vw)' }"
      :draggable="false"
      :closable="!dealActionBusy"
      :close-on-escape="!dealActionBusy"
    >
      <DealScreen
        v-if="showDeal"
        :chatId="sessionId"
        :leftID="audiencePlayerID"
        :rightID="thread.agent"
        :leftLabel="userLabel"
        :rightLabel="agentLabel"
        :locked="closedThisTurn"
        :agent-busy="isStreaming"
        v-model:busy="dealActionBusy"
        @changed="onDealScreenChanged"
        @send="onDealSend"
      />
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Button from 'primevue/button';
import Textarea from 'primevue/textarea';
import Dialog from 'primevue/dialog';
import ProgressSpinner from 'primevue/progressspinner';
import { useToast } from 'primevue/usetoast';
import { api } from '../api/client';
import type { EnvoyThread, DealPayload, GetChatResponse } from '../utils/types';
import { errorMessage } from '../utils/errors';
import { logger } from '../utils/logger';
import ChatMessages from '../components/chat/ChatMessages.vue';
import LeaderFigure from '../components/chat/LeaderFigure.vue';
import LeaderPortrait from '../components/chat/LeaderPortrait.vue';
import DealScreen from '../components/deal/DealScreen.vue';
import { deriveProposalOutcomes } from '@vox/diplomacy/deal/deal-reduce';
// Pure transcript helpers shared with the backend (via @vox) so labels and the close-lock
// comparison can never drift from the server's `isClosedThisTurn` / role derivation.
import { roleOf, identityOf, agentName as agentNameOf, audienceID, isClosedThisTurn } from '@vox/diplomacy/transcript/transcript-utils';
import { useThreadMessages } from '../composables/useThreadMessages';

const route = useRoute();
const router = useRouter();
const toast = useToast();

// State
const thread = ref<EnvoyThread | null>(null);
const loadError = ref('');
/** Whether this is the player's own conversation, which leaves out the AI's reasoning as the game does. */
const ownChat = ref(false);
const currentTurn = ref<number | undefined>(undefined);
const voicedCiv = ref<string | undefined>(undefined);
const audienceCiv = ref<string | undefined>(undefined);
const inputMessage = ref('');
const isStreaming = ref(false);
const showDeal = ref(false);
const dealActionBusy = ref(false);
const messageBox = ref<{ $el: HTMLTextAreaElement } | null>(null);
let sseCleanup: (() => void) | null = null;

// Bumped on each streamed chunk to trigger auto-scroll.
const newChunkEvent = ref(0);

// Computed
const sessionId = computed(() => route.params.sessionId as string);
/** Start a label with a capital letter. */
const capitalize = (s?: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
/** The agent-voiced seat's role IS the executable agent name. */
const agentName = computed(() => (thread.value ? agentNameOf(thread.value) : undefined));
/** The audience endpoint's playerID = the non-voiced seat. Read only once the thread is loaded. */
const audiencePlayerID = computed<number>(() => audienceID(thread.value!));
/** The audience = the other endpoint. */
const audienceRole = computed(() => {
  const t = thread.value;
  if (!t) return undefined;
  return roleOf(t, audiencePlayerID.value);
});
/** Label for the caller / audience. */
const userLabel = computed(() => {
  if (!audienceCiv.value || audienceCiv.value === 'Observer') return 'You';
  return `${capitalize(audienceRole.value)}, ${audienceCiv.value}`;
});
/** Label for the voiced (agent) seat: "{agent} of {civ}". */
const agentLabel = computed(() => {
  const name = capitalize(agentName.value) || 'Agent';
  return voicedCiv.value ? `${name} of ${voicedCiv.value}` : name;
});

/** Civilization names for the two portraits. An observer has none, and neither do some database agents. */
const agentCiv = computed(() => thread.value ? identityOf(thread.value, thread.value.agent)?.name : undefined);
const userCiv = computed(() =>
  thread.value && audiencePlayerID.value >= 0 ? identityOf(thread.value, audiencePlayerID.value)?.name : undefined);

/** The leader on the other side, or the agent's name when it speaks for nobody. */
const title = computed(() => voicedCiv.value ?? thread.value?.title ?? 'Chat');

/** Who answers in an alternative chat, and as whom the user speaks. */
const rolesLine = computed(() => {
  if (!thread.value || ownChat.value) return '';
  const speaker = capitalize(agentName.value?.replaceAll('-', ' '));
  return userCiv.value ? `${speaker}, as ${userCiv.value}` : speaker;
});

/** Closed this turn → locked; the conversation can only resume on a later turn (specs §8). */
const closedThisTurn = computed(() =>
  currentTurn.value !== undefined && isClosedThisTurn(thread.value?.closeTurn, currentTurn.value));

/** Filtered messages: hide the special {{{token}}} rows; deal rows pass through for ChatMessages to render or drop. */
const visibleMessages = computed(() => {
  if (!thread.value) return [];
  return thread.value.messages.filter(msg => {
    // ChatMessages keeps proposal/counter rows and drops accept, reject and enacted ones.
    if (msg.deal) return true;
    if (msg.message.role === 'user' && typeof msg.message.content === 'string') {
      return !/^\{\{\{.+\}\}\}$/.test(msg.message.content);
    }
    return true;
  });
});

/** Per-proposal outcomes for rendering: every card reads its own resolved status here rather than
 *  borrowing the active proposal's, so an accepted deal keeps saying so after being superseded. */
const dealOutcomes = computed(() =>
  deriveProposalOutcomes((thread.value?.messages ?? []).flatMap((m) => (m.deal ? [m.deal] : []))));

// Use the thread messages composable
const { sendMessage: sendThreadMessage, requestGreeting, proposeDeal } = useThreadMessages({
  thread,
  sessionId,
  isStreaming,
  currentTurn,
  onNewChunk: () => {
    // Increment the event counter to trigger a reactive update
    newChunkEvent.value++;
  },
  onSendFailed: (text, error, commit) => {
    if (commit === 'uncommitted') {
      // The send never took effect and its optimistic rows were removed — return the text to the
      // input so the human can retry cleanly, and explain why it bounced.
      inputMessage.value = text;
      toast.add({ severity: 'warn', summary: 'Message not sent', detail: error, life: 4000 });
    } else {
      // The message may have landed before the reply failed; it stays on screen. Surface the error
      // but DON'T restore the input — resending could duplicate the committed message.
      toast.add({ severity: 'warn', summary: 'The reply may have failed', detail: error, life: 4000 });
    }
  },
  onGreetingFailed: (error) => {
    // A greeting has no input to restore; just surface why it didn't arrive (a reload re-greets).
    toast.add({ severity: 'warn', summary: 'Could not start the conversation', detail: error, life: 4000 });
  },
  onDealFailed: (error, commit) => {
    if (commit === 'uncommitted') {
      // The proposal never committed and no card was added — surface why; the human can reopen the dialog.
      toast.add({ severity: 'warn', summary: 'Proposal not sent', detail: error, life: 4000 });
    } else {
      // The proposal committed but the diplomat's reply failed; the card stays. Surface the error.
      toast.add({ severity: 'warn', summary: 'The reply may have failed', detail: error, life: 4000 });
    }
  },
});

/** Leave the conversation for the list of leaders. */
const goBack = () => {
  router.push('/chat');
};

/** Adopt a server chat response (thread + label/turn enrichment) as the live view. */
const applyThread = (updated: GetChatResponse) => {
  thread.value = updated;
  currentTurn.value = updated.currentTurn;
  voicedCiv.value = updated.voicedCiv;
  audienceCiv.value = updated.audienceCiv;
  // The server only knows whose chat this is while the game runs, so a known answer stays.
  ownChat.value ||= !!updated.ownChat;
};

/**
 * The deal screen reported a blocking write (accept/reject). It always hands back the updated thread
 * (its new deal row already mirrored in) — adopt it directly so the conversation's live reasoning/
 * tool-call traces survive — then close the dialog.
 */
const onDealScreenChanged = (updated: GetChatResponse) => {
  applyThread(updated);
  // Closing the screen drops its own reset of this flag.
  dealActionBusy.value = false;
  showDeal.value = false;
};

/**
 * The human submitted a deal (propose or counter — one action) from the deal screen. Keep the dialog
 * OPEN (its controls disable via `agent-busy`/`isStreaming`) until the server *accepts* the deal:
 * `proposeDeal` streams it through the chat-message path and closes the dialog on the post-commit
 * `connected` event — which also inserts the authoritative committed card, with the reply streaming
 * below. A pre-stream rejection never fires `connected`, so the dialog stays open with the draft intact
 * and `onDealFailed` explains why.
 *
 * `expectedProposalID` is the open offer the submission answers (omitted to open a fresh one): the server
 * 409s it if the live offer state changed under the human — that 409 is a pre-stream `uncommitted`
 * failure, so the draft stays.
 */
const onDealSend = async (
  { deal, expectedProposalID }: { deal: DealPayload; expectedProposalID?: number },
) => {
  const cleanup = await proposeDeal(deal, () => { showDeal.value = false; }, expectedProposalID);
  if (cleanup) sseCleanup = cleanup;
};

/** Load the conversation from the store, then greet an empty database chat. */
const loadSession = async () => {
  loadError.value = '';
  try {
    // The API client revives server-hydrated datetimes to Date objects (deal rows included),
    // so the thread renders in store append order with no client-side date massaging here.
    applyThread(await api.getAgentChat(sessionId.value));
  } catch (error) {
    logger.error('Failed to load chat:', error);
    loadError.value = errorMessage(error, 'This chat could not be loaded.');
    return;
  }
  if (!thread.value) return;
  // Database (telepathist) chats ask the agent to open. In live chats the person speaks first.
  if (thread.value.contextType === 'database' && shouldRequestGreeting(thread.value, currentTurn.value)) {
    const cleanup = await requestGreeting();
    if (cleanup) {
      sseCleanup = cleanup;
    }
  }
};

/** Put the keyboard focus in the message box, unless the user moved it elsewhere or the deal screen is open. */
const focusMessageBox = async () => {
  await nextTick();
  if (!showDeal.value && (document.activeElement ?? document.body) === document.body) {
    messageBox.value?.$el.focus({ preventScroll: true });
  }
};

/** Greet on empty thread or when last message is from a previous turn */
const shouldRequestGreeting = (t: EnvoyThread, currentTurn?: number): boolean => {
  if (t.messages.length === 0) return true;
  if (currentTurn == null) return false;
  const lastMessage = t.messages[t.messages.length - 1];
  return lastMessage ? lastMessage.metadata.turn < currentTurn : false;
};

/** Enter sends the message; Shift+Enter falls through to the textarea's default newline. */
const handleEnterKey = (event: KeyboardEvent) => {
  if (!event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
};

/** Send the typed message and stream the reply. */
const sendMessage = async () => {
  if (!inputMessage.value.trim()) return;

  const message = inputMessage.value.trim();
  inputMessage.value = '';

  const cleanup = await sendThreadMessage(message);
  if (cleanup) {
    sseCleanup = cleanup;
  }
};

// The message box is away while the agent replies, so the focus returns with it.
watch([isStreaming, thread], () => {
  if (thread.value && !isStreaming.value) void focusMessageBox();
});

// A diplomat can close the conversation in its reply, which the stream does not carry.
watch(isStreaming, async streaming => {
  if (streaming || !thread.value?.diplomacy) return;
  const updated = await api.getAgentChat(sessionId.value).catch(() => undefined);
  if (!updated || isStreaming.value) return;
  if (updated.closeTurn !== thread.value.closeTurn) return applyThread(updated);
  currentTurn.value = updated.currentTurn;
  ownChat.value ||= !!updated.ownChat;
});

// Lifecycle
onMounted(() => {
  loadSession();
});

onUnmounted(() => {
  if (sseCleanup) {
    sseCleanup();
  }
});
</script>
