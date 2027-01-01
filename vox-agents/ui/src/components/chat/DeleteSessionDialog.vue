<!--
Component: DeleteSessionDialog
Purpose: Reusable delete confirmation dialog for chat sessions
-->
<template>
  <Dialog
    v-model:visible="visible"
    header="Confirm Delete"
    :style="{ width: 'min(28rem, 95vw)' }"
    modal
  >
    <p>{{ message }}</p>
    <template #footer>
      <Button
        label="Cancel"
        severity="secondary"
        text
        @click="visible = false"
      />
      <Button
        label="Delete"
        severity="danger"
        :loading="isDeleting"
        @click="handleDelete"
      />
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { useToast } from 'primevue/usetoast';
import { api } from '@/api/client';
import type { EnvoyThread } from '@/utils/types';
import { errorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';

const props = defineProps<{
  session: EnvoyThread | null;
}>();

const emit = defineEmits<{
  'deleted': [sessionId: string];
}>();

const visible = defineModel<boolean>({ required: true });

const toast = useToast();

const isDeleting = ref(false);

const message = computed(() => {
  const sessionName = props.session?.title || props.session?.id || 'this chat thread';
  return `Are you sure you want to delete the chat thread "${sessionName}"?`;
});

const handleDelete = async () => {
  if (!props.session) {
    return;
  }

  isDeleting.value = true;

  try {
    await api.deleteAgentChat(props.session.id);

    toast.add({
      severity: 'success',
      summary: 'Success',
      detail: 'Chat thread deleted',
      life: 3000
    });

    emit('deleted', props.session.id);
    visible.value = false;
  } catch (error) {
    logger.error('Failed to delete session:', error);

    toast.add({
      severity: 'error',
      summary: 'Error',
      detail: errorMessage(error, 'Failed to delete session'),
      life: 3000
    });
  } finally {
    isDeleting.value = false;
  }
};
</script>
