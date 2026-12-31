<!--
View: NewspaperView
Purpose: The newspapers of the running game and of past games, down to one issue.
Papers the person may not read in the game stay hidden until they ask for one by a click.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import Button from 'primevue/button';
import Message from 'primevue/message';
import ProgressSpinner from 'primevue/progressspinner';
import LeaderPortrait from '@/components/chat/LeaderPortrait.vue';
import IssueFrame from '@/components/newspaper/IssueFrame.vue';
import PaperIssues from '@/components/newspaper/PaperIssues.vue';
import PaperRow from '@/components/newspaper/PaperRow.vue';
import GameStatePanel from '@/components/shared/GameStatePanel.vue';
import { api, type PaperRef } from '@/api/client';
import { usePaperIssues } from '@/composables/usePaperIssues';
import { usePastGame } from '@/composables/usePastGame';
import { useReturnPoints } from '@/composables/useReturnPoints';
import { useRevealedPapers } from '@/composables/useRevealedPapers';
import { orderPapers, pastGameName, pastGameTime } from '@/presentation/newspaper';
import { fetchNewspapers, gameNewspapers, newspapersError, newspapersState, startNewspapersPolling } from '@/stores/newspapers';
import { errorMessage } from '@/utils/errors';
import type { NewspaperPaper, PastGame } from '@/utils/types';

/** The icons in the game's top-right corner around the newspaper, in the game's order. */
const cornerIcons = { before: ['chart-bar', 'comments', 'eye', 'shield'], after: ['envelope', 'trophy', 'globe'] };

const route = useRoute();
const router = useRouter();
const root = ref<HTMLElement | null>(null);

/** Read a parameter of the address. */
function param(name: string): string | undefined {
  const value = route.params[name];
  return typeof value === 'string' && value ? value : undefined;
}

/** What the address asks for: a past game or the running one, a paper in it, and an issue of that paper. */
const pastID = computed(() => param('gameID'));
const playerID = computed(() => param('playerID') === undefined ? undefined : Number(param('playerID')));
const issueID = computed(() => param('issueId'));

const { error: revealError, isRevealed, isPending, show, update, hide, forgetRunning, fill } = useRevealedPapers();

/** The addresses of a paper and of an issue in it. */
function paperRoute(player: number, issueId?: string): RouteLocationRaw {
  const params = { playerID: String(player), ...(pastID.value ? { gameID: pastID.value } : {}), ...(issueId ? { issueId } : {}) };
  if (pastID.value) return { name: issueId ? 'past-issue' : 'past-paper', params };
  return { name: issueId ? 'paper-issue' : 'paper', params };
}

/** Go to the list this address belongs to, when what it asks for cannot be shown. */
function leavePaper(): void {
  void router.replace(pastID.value ? { name: 'past-game', params: { gameID: pastID.value } } : { name: 'papers' });
}

// The running game. Following it starts by dropping what an earlier visit read.

onUnmounted(startNewspapersPolling());

const gameID = computed(() => gameNewspapers.value?.gameID);
const you = computed(() => gameNewspapers.value?.you);
const own = computed(() => gameNewspapers.value?.papers.find(paper => paper.playerID === you.value));
const others = computed(() => {
  const papers = gameNewspapers.value?.papers ?? [];
  // Before the first issue there is nothing to choose from.
  if (!papers.some(({ latest }) => latest)) return [];
  return orderPapers(papers.filter(paper => paper !== own.value));
});

/** Name a paper of the running game. */
const gamePaper = (player: number): PaperRef => ({ past: false, gameID: gameID.value, playerID: player });

const { issues: ownIssues, error: ownError, load: loadOwn } = usePaperIssues(() => own.value?.latest && {
  paper: gamePaper(own.value.playerID), version: own.value.latest.issueId,
});

// Another game has other civilizations behind the same player IDs.
watch(gameID, (_, before) => {
  if (before === undefined) return;
  forgetRunning();
  if (playerID.value !== undefined && !pastID.value) leavePaper();
});

// An address of a paper in the running game leads nowhere without one.
watch([newspapersState, () => route.path], () => {
  if (playerID.value !== undefined && !pastID.value && !['loading', 'ready'].includes(newspapersState.value)) leavePaper();
});

// A turn can bring a new issue of the papers the person chose to see.
watch(() => gameNewspapers.value?.turn, () => {
  for (const { playerID: player } of others.value) void update(gamePaper(player));
});

// Past games

const pastGames = shallowRef<PastGame[]>([]);
const actionError = ref('');

let catalogReads = 0;

/** Read the catalog of past games. A slower answer to an earlier request is dropped. */
async function loadPastGames(): Promise<void> {
  const request = ++catalogReads;
  try {
    const { games } = await api.getPastGames();
    if (request === catalogReads) pastGames.value = games;
  } catch (cause) {
    if (request === catalogReads) actionError.value = errorMessage(cause, 'Failed to load the past games');
  }
}

/** Name a paper of the past game that is open. */
const pastPaper = (player: number): PaperRef => ({ past: true, gameID: pastID.value, playerID: player });

const { pastGame, error: pastError, load: loadPastGame, build } = usePastGame(
  () => pastID.value,
  () => void router.replace({ name: 'papers' }),
  player => void update(pastPaper(player)),
);

/** Build a paper, also one the person chose to see although they may not know it yet. */
function buildPaper(player: number): void {
  const paper = pastPaper(player);
  void build(isRevealed(paper) ? { ...paper, reveal: true } : paper);
}

// A game that ends or gives way to another one becomes a past game, and one that is loaded again no longer is.
watch(gameID, now => {
  void loadPastGames();
  if (now !== undefined && now === pastID.value) void router.replace({ name: 'papers' });
});

// The open paper

const openPaper = computed<PaperRef | undefined>(() => {
  if (playerID.value === undefined || (!pastID.value && !gameID.value)) return undefined;
  const paper = pastID.value ? pastPaper(playerID.value) : gamePaper(playerID.value);
  return isRevealed(paper) ? { ...paper, reveal: true } : paper;
});

/** How new the open paper is, so that it is read again after a new issue. */
const paperVersion = computed(() => {
  const list = pastID.value ? pastGame.value?.papers : gameNewspapers.value?.papers;
  const entry = list?.find(paper => paper.playerID === playerID.value);
  if (pastID.value) return entry?.build ? 'unbuilt' : 'built';
  return entry?.latest?.issueId ?? gameNewspapers.value?.turn ?? 0;
});

const { issues: paper, error: paperError, load: loadPaper } = usePaperIssues(
  () => openPaper.value && { paper: openPaper.value, version: paperVersion.value },
  leavePaper,
);
const hasIssue = computed(() => !!paper.value?.issues.some(({ issueId }) => issueId === issueID.value));

// Loading an earlier save takes back the issues published after it.
watch([paper, issueID], () => {
  if (issueID.value && paper.value && !hasIssue.value) leavePaper();
});

/** What the page shows. */
const level = computed(() => issueID.value ? 'issue' : playerID.value !== undefined ? 'paper' : pastID.value ? 'game' : 'papers');
const loadError = computed(() => playerID.value !== undefined ? paperError.value : pastID.value ? pastError.value : '');
const loaded = computed(() => {
  if (playerID.value !== undefined) return !!paper.value && (!issueID.value || hasIssue.value);
  return pastID.value ? !!pastGame.value : newspapersState.value !== 'loading';
});
const title = computed(() => paper.value?.name ?? (pastGame.value ? pastGameName(pastGame.value.game) : ''));
const subtitle = computed(() => pastGame.value ? pastGameTime(pastGame.value.game) : '');
const listError = computed(() => revealError.value || actionError.value);

/** Try again to load what the address asks for. */
function retry(): void {
  void (playerID.value !== undefined ? loadPaper() : loadPastGame());
}

/** Go one level back, to where the person came from if that is above this page. */
function close(): void {
  const above: RouteLocationRaw[] = [{ name: 'papers' }];
  if (pastID.value && playerID.value !== undefined) above.unshift({ name: 'past-game', params: { gameID: pastID.value } });
  // The person's own paper is part of the first page.
  if (issueID.value && playerID.value !== undefined && (pastID.value || playerID.value !== you.value)) above.unshift(paperRoute(playerID.value));
  const from = window.history.state?.back;
  if (above.some(target => router.resolve(target).fullPath === from)) router.back();
  else void router.replace(above[0]!);
}

/** Close the page with Escape, unless a dialog or the menu over it takes the key. */
function onKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || level.value === 'papers') return;
  if (document.querySelector('[aria-modal="true"]') || (event.target instanceof Element && event.target.closest('.p-drawer'))) return;
  // The side menu closes on the same key.
  event.stopPropagation();
  close();
}

watch(() => route.path, () => {
  revealError.value = '';
  actionError.value = '';
});

useReturnPoints(root, () => loaded.value || !!loadError.value);

onMounted(() => {
  void loadPastGames();
  // An open dialog closes on the same key, so look before it does.
  document.addEventListener('keydown', onKey, true);
});

onUnmounted(() => document.removeEventListener('keydown', onKey, true));

/** The rows of a list, with what the person chose to see filled in. */
function rows(papers: NewspaperPaper[], name: (player: number) => PaperRef) {
  return papers.map(entry => {
    const ref = name(entry.playerID);
    return { ref, paper: fill(ref, entry), revealed: !entry.readable && isRevealed(ref), busy: isPending(ref) };
  });
}

const otherRows = computed(() => rows(others.value, gamePaper));
const pastRows = computed(() => rows(pastGame.value?.papers ?? [], pastPaper));
</script>

<template>
  <div ref="root" :class="level === 'issue' ? 'paper-reader' : 'game-page'">
    <header v-if="level === 'issue'" class="paper-reader-head">
      <Button label="Close" severity="secondary" outlined data-start @click="close" />
    </header>
    <section v-else-if="level !== 'papers'" class="game-how paper-top">
      <div class="game-how-text">
        <h1 tabindex="-1" data-start>{{ loaded ? title : 'Newspaper' }}</h1>
        <p v-if="loaded && subtitle">{{ subtitle }}</p>
      </div>
      <Button label="Close" severity="secondary" outlined @click="close" />
    </section>
    <section v-else class="game-how" aria-labelledby="papers-title">
      <div class="game-how-text">
        <h1 id="papers-title" tabindex="-1" data-start>Newspaper</h1>
        <p>In Civ V, click <img class="paper-coin" src="@/assets/newspaper-icon.png" alt="the newspaper icon"> in the top-right corner.</p>
      </div>
      <div class="game-scene paper-scene" aria-hidden="true">
        <div>
          <i v-for="name in cornerIcons.before" :key="name" :class="`pi pi-${name}`"></i>
          <span class="paper-scene-hit"><img src="@/assets/newspaper-icon.png" alt=""><strong>Newspaper</strong></span>
          <i v-for="name in cornerIcons.after" :key="name" :class="`pi pi-${name}`"></i>
        </div>
      </div>
    </section>

    <template v-if="level !== 'papers' && !loaded">
      <div v-if="loadError" class="error-container game-state" role="alert">
        <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
        <p>{{ loadError }}</p>
        <Button label="Try again" severity="secondary" @click="retry" />
      </div>
      <div v-else class="loading-container game-state" role="status">
        <ProgressSpinner />
        <p>Loading the newspapers...</p>
      </div>
    </template>

    <IssueFrame v-else-if="level === 'issue'" :key="issueID" :paper="openPaper!" :issue-id="issueID!" @close="close" />

    <section v-else-if="level === 'paper'" class="panel-container game-panel">
      <PaperIssues v-if="paper!.issues.length" :paper="openPaper!" :issues="paper!.issues" @open="router.push(paperRoute(playerID!, $event))" />
      <p v-else class="paper-empty">No issues have been published.</p>
    </section>

    <section v-else-if="level === 'game'" class="panel-container game-panel" aria-labelledby="papers-past-game">
      <div class="game-panel-head"><h2 id="papers-past-game">Newspapers</h2></div>
      <Message v-if="listError" severity="error" :closable="false">{{ listError }}</Message>
      <ul class="game-rows">
        <PaperRow
          v-for="row in pastRows" :key="row.paper.playerID" :paper="row.paper" :revealed="row.revealed" :busy="row.busy"
          @read="router.push(paperRoute(row.paper.playerID))" @show="show(row.ref)" @hide="hide(row.ref)" @build="buildPaper(row.paper.playerID)"
        />
      </ul>
    </section>

    <template v-else>
      <Message v-if="listError" severity="error" :closable="false">{{ listError }}</Message>
      <GameStatePanel v-if="newspapersState !== 'ready'" :state="newspapersState" what="the newspapers" :error="newspapersError" @retry="fetchNewspapers" />

      <section v-else-if="own || !otherRows.length" class="panel-container game-panel" aria-labelledby="papers-own">
        <div class="game-panel-head">
          <h2 id="papers-own">{{ own?.name ?? 'Newspapers in this game' }}</h2>
          <span class="game-turn">Turn {{ gameNewspapers?.turn }}</span>
        </div>
        <PaperIssues
          v-if="ownIssues?.issues.length" :paper="gamePaper(own!.playerID)" :issues="ownIssues.issues"
          @open="router.push(paperRoute(own!.playerID, $event))"
        />
        <div v-else-if="ownError" class="error-container game-state" role="alert">
          <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
          <p>{{ ownError }}</p>
          <Button label="Try again" severity="secondary" @click="loadOwn" />
        </div>
        <div v-else-if="own?.latest" class="paper-issues" role="status" aria-label="Loading the newspaper"><ProgressSpinner class="paper-loading" /></div>
        <p v-else class="paper-empty">No issues have been published yet.</p>
      </section>

      <section v-if="newspapersState === 'ready' && otherRows.length" class="panel-container game-panel" aria-labelledby="papers-others">
        <div class="game-panel-head">
          <h2 id="papers-others">{{ own ? 'Other newspapers' : 'Newspapers in this game' }}</h2>
          <span v-if="!own" class="game-turn">Turn {{ gameNewspapers?.turn }}</span>
        </div>
        <ul class="game-rows">
          <PaperRow
            v-for="row in otherRows" :key="row.paper.playerID" :paper="row.paper" :revealed="row.revealed" :busy="row.busy"
            @read="router.push(paperRoute(row.paper.playerID))" @show="show(row.ref)" @hide="hide(row.ref)"
          />
        </ul>
      </section>

      <section v-if="pastGames.length" class="panel-container game-panel" aria-labelledby="papers-past">
        <div class="game-panel-head"><h2 id="papers-past">Past games</h2></div>
        <ul class="game-rows">
          <li v-for="game in pastGames" :key="game.gameID" class="paper-row paper-past">
            <button type="button" class="game-row" :data-key="`game-${game.gameID}`" @click="router.push({ name: 'past-game', params: { gameID: game.gameID } })">
              <LeaderPortrait :name="game.you?.name" :icon="game.you ? undefined : 'pi-eye'" />
              <span class="game-row-name"><strong>{{ pastGameName(game) }}</strong><span class="text-muted">{{ pastGameTime(game) }}</span></span>
              <span class="game-row-action">Open</span>
            </button>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
