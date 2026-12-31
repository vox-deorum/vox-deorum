<!--
Component: PaperRow
Purpose: One civilization's newspaper in a list: to read, to build from a past game, or hidden until the person asks.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Button from 'primevue/button';
import LeaderPortrait from '@/components/chat/LeaderPortrait.vue';
import { issueName } from '@/presentation/newspaper';
import type { NewspaperPaper } from '@/utils/types';

const props = defineProps<{
  paper: NewspaperPaper;
  /** Whether the person chose to see a paper they may not read, so they can hide it again. */
  revealed?: boolean;
  /** Whether what they asked for is on its way. */
  busy?: boolean;
}>();

const emit = defineEmits<{ read: []; show: []; hide: []; build: [] }>();

const button = ref<HTMLButtonElement | null>(null);

/** What a click does, or undefined while there is nothing to do. */
const action = computed(() => {
  const { readable, latest, build } = props.paper;
  if (!readable) return 'show';
  if (build) return build.progress === undefined ? 'build' : undefined;
  return latest ? 'read' : undefined;
});

const progress = computed(() => props.paper.readable ? props.paper.build?.progress : undefined);
const buildError = computed(() => props.paper.readable ? props.paper.build?.error : undefined);

/** A hidden paper is announced by what the person knows of it. */
const label = computed(() => action.value === 'show'
  ? `${props.paper.name ?? `Player ${props.paper.playerID}, not met yet`}. Show the newspaper.`
  : undefined);

/** Carry out the row's action. */
function act(): void {
  if (action.value === 'read') emit('read');
  else if (action.value === 'show') emit('show');
  else if (action.value === 'build' && !props.busy) emit('build');
}

/** Hide the paper, and keep the focus in the row when the button goes away. */
function hide(): void {
  button.value?.focus();
  emit('hide');
}
</script>

<template>
  <li class="paper-row">
    <button
      ref="button" type="button" class="game-row" :data-key="`paper-${paper.playerID}`" :aria-label="label" :aria-busy="busy"
      :aria-disabled="!action || undefined" @click="act"
    >
      <LeaderPortrait :name="paper.name" :icon="paper.name ? undefined : 'pi-eye-slash'" />
      <span class="game-row-name">
        <strong v-if="paper.name">{{ paper.name }}</strong>
        <!-- The placeholders are the same for everyone, so the page source does not give anything away. -->
        <strong v-else class="game-row-hidden" aria-hidden="true">Somewhere</strong>
        <span v-if="!paper.readable" class="text-muted game-row-hidden" aria-hidden="true">The latest headline of this paper</span>
        <span v-else-if="buildError" class="paper-error">{{ buildError }}</span>
        <span v-else-if="paper.latest" class="text-muted">{{ issueName(paper.latest) }}</span>
        <span v-else-if="!paper.build" class="text-muted">No issues</span>
      </span>
      <span v-if="action" class="game-row-action">
        <i v-if="busy" class="pi pi-spin pi-spinner" aria-hidden="true"></i>
        <i v-else-if="action === 'show'" class="pi pi-eye" aria-hidden="true"></i>
        {{ action === 'show' ? 'Show' : action === 'read' ? 'Read' : buildError ? 'Try again' : 'Build' }}
      </span>
    </button>
    <span
      v-if="progress !== undefined" class="paper-progress" role="progressbar" :aria-label="`Building the newspaper of ${paper.name}`"
      aria-valuemin="0" aria-valuemax="100" :aria-valuenow="Math.round(progress * 100)"
    ><span :style="{ width: `${progress * 100}%` }"></span></span>
    <Button v-if="revealed" icon="pi pi-eye-slash" text rounded severity="secondary" :aria-label="`Hide the newspaper of ${paper.name}`" @click="hide" />
  </li>
</template>
