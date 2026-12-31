<!--
Component: DealMessageCard
Purpose: A deal proposal inside the conversation, laid out like the card of the in-game panel. One card
covers the whole life of a proposal: its message, what each side gives, and how it ended. The answering
`deal-accept`, `deal-reject` and `deal-enacted` rows have no card of their own; the parent leaves them
out and passes them here as the proposal's outcome. Review opens the deal screen, where the proposal
can be accepted, countered, rejected or retracted.
-->
<template>
  <div class="deal-card msg-bubble">
    <div v-if="dealMessage" class="deal-card-message">{{ dealMessage }}</div>
    <div class="deal-card-columns">
      <div v-for="col in columns" :key="col.sideID" class="deal-card-col">
        <div class="deal-card-col-title" :class="{ 'deal-card-cost': col.sideID === youID }">{{ col.label }}</div>
        <ul class="deal-card-list">
          <li v-for="(line, i) in col.lines" :key="i">{{ line }}</li>
          <li v-if="col.lines.length === 0" class="text-muted">Nothing</li>
        </ul>
      </div>
    </div>
    <!-- The answering side's own words. -->
    <div v-for="line in outcomeLines" :key="line.id" class="deal-card-message">{{ line.text }}</div>

    <div class="deal-card-foot">
      <span :class="`deal-${status}`">{{ statusLabels[status] }} deal</span>
      <Button v-if="status === 'open' && !locked" label="Review" severity="secondary" outlined @click="$emit('review')" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import Button from 'primevue/button';
import type { DealTranscriptMessage, ProposalOutcome } from '@/utils/types';
import { formatItemLabel, formatPromiseLabel } from '@/utils/deal/deal-helpers';
import { offerColumnsFor } from '@/utils/deal/deal-catalog';

const props = defineProps<{
  /** A `deal-proposal` or `deal-counter` row. Outcome rows never reach this component. */
  deal: DealTranscriptMessage;
  /** The viewer ("you") endpoint: the audience seat. */
  youID: number;
  /** The other endpoint: the LLM-voiced seat. */
  themID: number;
  /** This proposal's resolved lifecycle, from `deriveProposalOutcomes`. Absent while a freshly
   *  spliced row has not been reduced yet, which reads as an unanswered proposal. */
  outcome?: ProposalOutcome;
  /** Hides Review while the proposal cannot be answered. */
  locked?: boolean;
}>();

defineEmits<{ (e: 'review'): void }>();

/** The same words as the in-game card. */
const statusLabels = { open: 'Proposed', accepted: 'Accepted', rejected: 'Rejected', enacted: 'Enacted', expired: 'Expired' };

/** How the proposal stands. Only one that was never answered expires when a later one replaces it. */
const status = computed<keyof typeof statusLabels>(() => {
  const own = props.outcome?.status ?? 'open';
  return own === 'open' && props.outcome?.superseded ? 'expired' : own;
});

/** Accept and reject rows can carry an authored line. The `deal-enacted` line only repeats the status. */
const outcomeLines = computed(() =>
  (props.outcome?.responses ?? [])
    .filter((r) => r.MessageType !== 'deal-enacted')
    .map((r) => ({ id: r.ID, text: r.Content?.trim() ?? '' }))
    .filter((line) => line.text.length > 0)
);

/** The one-sentence outward line carried on the draft deal. */
const dealMessage = computed(() => props.deal.Payload.Deal?.message ?? '');

/** What each side gives: its items, then its promises. */
const columns = computed(() =>
  offerColumnsFor(props.deal.Payload.Deal?.items ?? [], props.deal.Payload.Deal?.promises ?? [], [
    { sideID: props.themID, label: 'They give' },
    { sideID: props.youID, label: 'You give' },
  ]).map(({ sideID, label, items, promises }) => ({
    sideID,
    label,
    lines: [
      ...items.map(({ item }) => formatItemLabel(item)),
      ...promises.map(({ promise }) => formatPromiseLabel(promise)),
    ],
  }))
);
</script>

<style scoped>
.deal-card { width: 100%; padding: 0; border-color: var(--vd-panel-line); }
.deal-card-message { padding: 0.5625rem 1rem; }
.deal-card-columns { display: grid; grid-template-columns: 1fr 1fr; }
.deal-card > * + * { border-top: 1px solid var(--p-content-border-color); }
.deal-card-col { min-width: 0; padding: 0.5rem 1rem 0.75rem; }
.deal-card-col + .deal-card-col { border-left: 1px solid var(--p-content-border-color); }
.deal-card-col-title { margin-bottom: 0.125rem; color: var(--vd-ok); font-size: var(--vd-font-size-small); }
.deal-card-cost { color: var(--vd-danger); }
.deal-card-list { margin: 0; padding: 0; list-style: none; }
.deal-card-list li { overflow-wrap: anywhere; }
.deal-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; min-height: 2.75rem; padding: 0.25rem 0.5rem 0.25rem 1rem; }
.deal-open { color: var(--vd-warn); }
.deal-accepted, .deal-enacted { color: var(--vd-ok); }
.deal-rejected { color: var(--vd-danger); }
.deal-expired { color: var(--p-text-muted-color); }
</style>
