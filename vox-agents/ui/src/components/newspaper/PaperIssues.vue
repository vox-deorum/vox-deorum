<!--
Component: PaperIssues
Purpose: One newspaper: its latest front page beside all its issues, grouped into volumes like the list in Civ V.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { issuePageUrl, type PaperRef } from '@/api/client';
import { groupVolumes, issueName } from '@/presentation/newspaper';
import type { NewspaperIssueEntry } from '@/utils/types';

const props = defineProps<{
  paper: PaperRef;
  /** The issues, newest first. There is at least one. */
  issues: NewspaperIssueEntry[];
}>();

defineEmits<{ open: [issueId: string] }>();

/** The width at which a front page is drawn before it is scaled to the cover. */
const pageWidth = 1184;

const volumes = computed(() => groupVolumes(props.issues));
const latest = computed(() => props.issues[0]!);
const coverUrl = computed(() => issuePageUrl(props.paper, latest.value.issueId, true));

const cover = ref<HTMLElement | null>(null);
const coverStyle = ref({});
let observer: ResizeObserver | undefined;

/** Scale the front page to the width the cover has now. */
function fitCover(): void {
  if (!cover.value?.clientWidth) return;
  const scale = cover.value.clientWidth / pageWidth;
  coverStyle.value = { width: `${pageWidth}px`, height: `${cover.value.clientHeight / scale}px`, transform: `scale(${scale})` };
}

onMounted(() => {
  observer = new ResizeObserver(fitCover);
  observer.observe(cover.value!);
});

onUnmounted(() => observer?.disconnect());
</script>

<template>
  <div class="paper-issues">
    <button ref="cover" type="button" class="paper-cover" data-key="cover" aria-label="Read the latest issue" @click="$emit('open', latest.issueId)">
      <iframe :src="coverUrl" :style="coverStyle" title="Latest front page" tabindex="-1" aria-hidden="true"></iframe>
    </button>
    <div class="paper-list" data-scroll>
      <section v-for="volume in volumes" :key="volume.number">
        <div class="paper-volume"><span>Vol. {{ volume.number }}</span><h3>{{ volume.title }}</h3></div>
        <ul>
          <li v-for="issue in volume.issues" :key="issue.issueId">
            <button type="button" class="paper-issue" :data-key="issue.issueId" @click="$emit('open', issue.issueId)">
              <span>{{ issue.number }}. {{ issueName(issue) }}</span>
              <span class="text-muted text-small">Turn {{ issue.turn }}</span>
            </button>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
