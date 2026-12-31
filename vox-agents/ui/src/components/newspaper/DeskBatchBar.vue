<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import MultiSelect from 'primevue/multiselect';
import ProgressBar from 'primevue/progressbar';
import { catalogNote, fitsRole, modelGroups, serviceToSetUp } from '@/presentation/model-options';
import { modelCatalog, setUpService, watchModelCatalog } from '@/stores/model-catalog';
import type { DeskJob } from '@/utils/types';
import { deskChoicesLimit, parseDeskChoices } from '@vox/newspaper/desk/batch.js';

const props = defineProps<{
  checked: number;
  requestCount: number;
  availableModels: string[];
  job: DeskJob | null;
  busy: boolean;
  starting: boolean;
  stopping: boolean;
  clearing: boolean;
  candidateCount: number;
  saving: boolean;
}>();
const choices = defineModel<string>('choices', { required: true });
const invalidChoices = computed(() => parseDeskChoices(choices.value) === null);
const models = defineModel<string[]>('models', { required: true });
const emit = defineEmits<{ generate: []; stop: []; clear: []; addModel: [id: string] }>();
const modelField = ref<InstanceType<typeof MultiSelect> & { hide: (focus?: boolean) => void }>();
onUnmounted(watchModelCatalog());

/** Whether a model from the settings can write. An embedding model cannot, and an alias counts as one that can. */
function canWrite(id: string): boolean {
  const model = modelCatalog.models.find(entry => entry.id === id);
  return !model || fitsRole(model, 'chat');
}

/** The models named in the settings and those added on this visit, then everything else the services offer. */
const groups = computed(() => modelGroups(modelCatalog, 'chat', {
  first: { label: 'In your settings', items: props.availableModels.filter(canWrite).map(model => ({ label: model, value: model })) },
}));
const optionCount = computed(() => groups.value.reduce((total, { items }) => total + items.length + 1, 0));
const note = computed(() => catalogNote(modelCatalog));

/** Take the chosen models. An entry that sets up a service opens its wizard, and Ctrl+A, which picks all of them, opens none. */
async function chooseModels(values: string[]): Promise<void> {
  const service = values.length === models.value.length + 1 ? values.map(serviceToSetUp).find(Boolean) : undefined;
  models.value = values.filter(value => !serviceToSetUp(value));
  if (!service) return;
  modelField.value?.hide(true);
  const result = await setUpService(service, 'chat');
  if (result) emit('addModel', result.model.id);
}

const completed = computed(() => props.job?.done ?? 0);
const progress = computed(() => props.job?.total ? Math.min(100, 100 * completed.value / props.job.total) : 0);
const progressLabel = computed(() => {
  const job = props.job;
  if (!job) return '';
  return [
    completed.value + ' of ' + job.total + ' requests · ' + job.failed + ' failed',
    job.tokens.input.toLocaleString() + ' input / ' + job.tokens.output.toLocaleString() + ' output tokens',
    ...job.errors.map(error => error.model + ': ' + error.message),
  ].join('\n');
});
</script>

<template>
  <div class="panel-toolbar desk-toolbar desk-batch" role="group" aria-label="Draft batch">
    <span class="desk-checked text-muted">{{ checked }} checked</span>
    <div class="desk-batch-models">
      <InputText id="desk-choices" v-model="choices" inputmode="numeric" size="small"
        :disabled="busy" :invalid="invalidChoices" :aria-invalid="invalidChoices"
        :aria-describedby="invalidChoices ? 'desk-choices-error' : undefined"
        aria-label="Choices per model" title="Choices per model" />
      <span class="text-muted" aria-hidden="true">×</span>
      <MultiSelect ref="modelField" :model-value="models" input-id="desk-models" :options="groups" display="chip" size="small"
        option-label="label" option-value="value" option-group-label="label" option-group-children="items"
        placeholder="Choose models" aria-label="Models" :disabled="busy" :show-toggle-all="false" filter auto-filter-focus reset-filter-on-hide filter-placeholder="Search models"
        :virtual-scroller-options="optionCount > 100 ? { itemSize: 32 } : undefined" @update:model-value="chooseModels">
        <template v-if="note" #footer><p class="model-list-note" role="status">{{ note }}</p></template>
      </MultiSelect>
    </div>
    <small v-if="invalidChoices" id="desk-choices-error" role="alert">
      Enter a whole number from 1 to {{ deskChoicesLimit }}.
    </small>
    <span v-if="!busy && requestCount" class="text-small text-muted" role="status">
      {{ requestCount }} {{ requestCount === 1 ? 'request' : 'requests' }}
    </span>
    <span class="toolbar-spacer" aria-hidden="true" />
    <div v-if="job" class="desk-batch-progress" :title="progressLabel">
      <span class="text-muted">{{ completed }}/{{ job.total }} requests<span v-if="job.status === 'stopped'"> · stopped</span></span>
      <ProgressBar :value="progress" :show-value="false" :aria-label="progressLabel" />
    </div>
    <Button v-if="candidateCount || clearing" label="Clear drafts" icon="pi pi-trash" size="small" severity="secondary"
      outlined :disabled="busy || saving" :loading="clearing" :title="job?.status === 'running' ? 'Stop the batch before clearing drafts' : undefined"
      @click="emit('clear')" />
    <Button label="Generate" icon="pi pi-sparkles" size="small" :loading="starting"
       :disabled="busy || saving || !requestCount || invalidChoices" @click="emit('generate')" />
    <Button v-if="job?.status === 'running'" label="Stop" icon="pi pi-stop" size="small" severity="secondary"
      outlined :loading="stopping" @click="emit('stop')" />
  </div>
</template>
