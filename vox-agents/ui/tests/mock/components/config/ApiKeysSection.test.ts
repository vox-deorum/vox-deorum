import { expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import ApiKeysSection from '@/components/config/ApiKeysSection.vue';

it('clears the key of a local server when its address changes, and no other key', async () => {
  const modelValue = { OPENAI_COMPATIBLE_URL: 'http://old', OPENAI_COMPATIBLE_API_KEY: 'old-key', OPENAI_API_KEY: 'other' };
  const wrapper = mount(ApiKeysSection, { props: { modelValue }, global: { plugins: [PrimeVue], directives: { tooltip: () => undefined } } });
  await wrapper.get('input#OPENAI_COMPATIBLE_URL').setValue('http://new');
  expect(wrapper.emitted('update:modelValue')).toEqual([[{ ...modelValue, OPENAI_COMPATIBLE_URL: 'http://new', OPENAI_COMPATIBLE_API_KEY: '' }]]);
});
