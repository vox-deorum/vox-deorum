<template>
  <div :class="`msg msg-${role}`">
    <span v-if="role === 'assistant' && agentInitial" class="msg-initial" aria-hidden="true">{{ agentInitial }}</span>
    <div class="msg-meta">
      <span class="msg-speaker font-semibold">{{ displayRole }}</span>
      <span v-if="turn" class="text-muted">Turn {{ turn }}</span>
    </div>
    <MarkdownText class="msg-bubble" :content="cleanedContent" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import MarkdownText from '../shared/MarkdownText.vue';

interface Props {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  turn?: number;
  userLabel?: string;
  agentLabel?: string;
  /** Letter shown in a round badge beside the other side's messages. */
  agentInitial?: string;
}

const props = withDefaults(defineProps<Props>(), {
  userLabel: 'You',
  agentLabel: 'Agent'
});

const displayRole = computed(() => ({
  user: props.userLabel,
  assistant: props.agentLabel,
  system: 'System',
  tool: 'Tool'
}[props.role]));

// Strip LLM-echoed [Turn N] prefix and trailing horizontal rule
const cleanedContent = computed(() => props.content
  .replace(/^\[Turn \d+\]\s*/, '')
  .replace(/\n\s*(?:---|<hr\s*\/?>)\s*$/, ''));
</script>
