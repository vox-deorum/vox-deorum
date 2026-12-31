<!--
Component: TextMessage
Purpose: One spoken line, with the speaker's portrait beside the bubble.
-->
<template>
  <div class="msg" :class="{ 'msg-mine': role === 'user' }" role="group" :aria-label="label">
    <LeaderPortrait :name="civ" :icon="civ ? undefined : speakerIcon[role]" />
    <MarkdownText class="msg-bubble" :content="cleanedContent" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import LeaderPortrait from './LeaderPortrait.vue';
import MarkdownText from '../shared/MarkdownText.vue';

const props = defineProps<{
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  /** Who speaks, read out by screen readers. */
  label?: string;
  /** The speaker's civilization. Missing for an observer or an agent without one. */
  civ?: string;
}>();

/** Portraits for speakers without a civilization. */
const speakerIcon = { user: 'pi-eye', assistant: 'pi-comments', system: 'pi-cog', tool: 'pi-wrench' };

// Strip LLM-echoed [Turn N] prefix and trailing horizontal rule
const cleanedContent = computed(() => props.content
  .replace(/^\[Turn \d+\]\s*/, '')
  .replace(/\n\s*(?:---|<hr\s*\/?>)\s*$/, ''));
</script>
