<template>
  <div class="chat-messages-container">
    <VList
      ref="virtualScroller"
      :data="rows"
      :overscan="3"
      class="virtual-list"
      @scroll="handleScroll"
    >
      <template #default="{ item: { item, turn }, index }">
        <div :key="item.deal ? `deal-${item.deal.ID}` : `${item.message.role}-${index}`" class="chat-entry">
          <div v-if="turn !== undefined" class="turn-line">Turn {{ turn }}</div>
          <div
            v-if="item.deal"
            class="msg"
            :class="{ 'msg-mine': item.deal.SpeakerID === youID }"
            role="group"
            :aria-label="item.deal.SpeakerID === youID ? userLabel : agentLabel"
          >
            <LeaderPortrait :name="item.deal.SpeakerID === youID ? userCiv : agentCiv" />
            <DealMessageCard
              :deal="item.deal"
              :you-i-d="youID"
              :them-i-d="themID"
              :outcome="dealOutcomes?.get(item.deal.ID)"
              :locked="dealLocked"
              @review="$emit('deal-review')"
            />
          </div>
          <ChatMessage
            v-else
            :message="item.message"
            :user-label="userLabel"
            :agent-label="agentLabel"
            :user-civ="userCiv"
            :agent-civ="agentCiv"
            :spoken-only="spokenOnly"
          />
        </div>
      </template>
    </VList>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { VList } from 'virtua/vue';
import ChatMessage from './ChatMessage.vue';
import LeaderPortrait from './LeaderPortrait.vue';
import DealMessageCard from '../deal/DealMessageCard.vue';
import type { MessageWithMetadata, ProposalOutcome } from '@/utils/types';

interface Props {
  /** Rendered stream items: ordinary chat messages plus inline deal cards (a row's `deal`). */
  messages: MessageWithMetadata[];
  scrollTrigger?: number;
  userLabel: string;
  agentLabel: string;
  /** Civilizations of the two sides, for their portraits. */
  userCiv?: string;
  agentCiv?: string;
  /** Leave out the AI's reasoning and tool calls, as the in-game panel does. */
  spokenOnly?: boolean;
  /** Deal-card context: the viewer ("you") and the voiced ("them") endpoint IDs. */
  youID: number;
  themID: number;
  /** Per-proposal outcomes keyed by proposal ID, from `deriveProposalOutcomes`. Each card reads its
   *  own status here, so a resolved proposal keeps showing its outcome after being superseded. */
  dealOutcomes?: Map<number, ProposalOutcome>;
  /** Hides Review while a proposal cannot be answered. */
  dealLocked?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  scrollTrigger: 0
});

defineEmits<{ (e: 'deal-review'): void }>();

/** Whether a row has something to show. Accept, reject and enacted rows read inside their proposal's card. */
function isShown({ deal, message }: MessageWithMetadata): boolean {
  if (deal) return deal.MessageType === 'deal-proposal' || deal.MessageType === 'deal-counter';
  if (!Array.isArray(message.content)) return !!message.content;
  return message.content.some((part) => (part.type === 'text' ? part.text.trim() !== '' : !props.spokenOnly));
}

/** The shown rows. The first row of each turn carries the turn for the line above it. */
const rows = computed(() => {
  let last: number | undefined;
  return props.messages.filter(isShown).map((item) => {
    const turn = item.metadata.turn;
    const starts = turn !== last;
    last = turn;
    return { item, turn: starts ? turn : undefined };
  });
});

// Template refs
const virtualScroller = ref<InstanceType<typeof VList>>();

// State for user-scroll-aware auto-scroll
const userScrolledAway = ref(false);
let isProgrammaticScroll = false;

// Scroll to the absolute bottom of the scroll container.
// Uses scrollTo(scrollSize) instead of scrollToIndex to handle items that
// grow taller than the viewport during streaming.
const scrollToBottom = () => {
  if (!virtualScroller.value) return;
  isProgrammaticScroll = true;
  requestAnimationFrame(() => {
    if (!virtualScroller.value) return;
    virtualScroller.value.scrollTo(virtualScroller.value.scrollSize);
    // Clear the flag after the scroll event fires
    requestAnimationFrame(() => {
      isProgrammaticScroll = false;
    });
  });
};

// Detect user scrolling away from bottom to pause auto-scroll.
// Auto-scroll resumes when the user scrolls back within 100px of the bottom.
const handleScroll = () => {
  if (!virtualScroller.value || isProgrammaticScroll) return;

  const scroller = virtualScroller.value;
  const distanceFromBottom = scroller.scrollSize - scroller.scrollOffset - scroller.viewportSize;
  userScrolledAway.value = distanceFromBottom > 100;
};

// Auto-scroll on streaming chunks (scrollTrigger) AND whenever the rendered list grows. The latter
// covers rows that arrive without a streamed text/tool delta: the optimistic user row, the committed
// deal card inserted on `connected`, and the reconciled deal rows spliced in on `done`, none of which
// bump scrollTrigger, so a proposal turn would otherwise never scroll. scrollToBottom() is idempotent
// and respects the user-scrolled-away pause.
watch([() => props.scrollTrigger, () => props.messages.length], () => {
  if (!userScrolledAway.value && virtualScroller.value) {
    nextTick(() => {
      scrollToBottom();
    });
  }
});

// Open at the latest message. scrollToIndex keeps correcting itself while the rows above are measured.
onMounted(() => {
  nextTick(() => {
    if (rows.value.length > 0) virtualScroller.value?.scrollToIndex(rows.value.length - 1, { align: 'end' });
  });
});
</script>
