import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import ToastService from 'primevue/toastservice';
import WritingDeskView from '@/views/WritingDeskView.vue';
import { finishServiceSetup, serviceSetupRequest } from '@/stores/model-catalog';
import type { DeskCatalogueResponse, DeskJob, DeskVariantDetail } from '@/utils/types';

const api = vi.hoisted(() => ({
  getDeskCatalogue: vi.fn(),
  getDeskVariant: vi.fn(),
  getDeskJob: vi.fn(),
  startDeskJob: vi.fn(),
  stopDeskJob: vi.fn(),
  clearDeskCandidates: vi.fn(),
  updateDeskVariantStyle: vi.fn(),
  settleDeskVariant: vi.fn(),
  settleDeskVariants: vi.fn(),
  unsettleDeskVariant: vi.fn(),
  getConfigModels: vi.fn(),
  getCurrentConfig: vi.fn(),
}));
vi.mock('@/api/client', () => ({ api }));

const style = { voice: 'gazette', stance: 'neutral', genre: 'report' };
const original = { headline: 'The current account', body: ['Current body'] };
const choices = [
  { id: 'first', model: 'default', headline: 'First account', body: ['First paragraph', 'Second paragraph'], warnings: [], createdAt: '2026-01-01' },
  { id: 'second', model: 'default', headline: 'Second account', body: ['Another paragraph'], warnings: [], createdAt: '2026-01-01' },
];
const polled = { id: 'third', model: 'default', headline: 'Polled account', body: ['Fresh paragraph'], warnings: [], createdAt: '2026-01-02' };
const initial: DeskVariantDetail = {
  templateId: 'era', variantId: 'gazette', style, revision: 'r1', settled: false, text: original,
  triggers: [], siblings: [], candidates: choices,
  variables: [{ name: 'civilization', aliases: [], group: 'trigger', prints: 'as is', source: 'player.name', keep: false, mayBeEmpty: false }],
};
const settled: DeskVariantDetail = {
  ...initial, variantId: 'report', revision: 'r2', settled: true, candidates: [],
  style: { voice: 'press', stance: 'friendly', genre: 'analysis' },
};
const catalogue: DeskCatalogueResponse = {
  available: true, models: ['default', 'another'],
  styles: {
    voice: [{ id: 'gazette' }, { id: 'press' }], stance: [{ id: 'neutral' }, { id: 'friendly' }], genre: [{ id: 'report' }, { id: 'analysis' }],
  },
  templates: [{
    id: 'era', file: 'science.json', tags: [], triggerSummary: 'A friend enters a new era',
    variants: [initial, settled].map(value => ({
      id: value.variantId, style: value.style, headline: value.text.headline, settled: value.settled, candidateCount: value.candidates.length,
    })),
  }],
};
const running: DeskJob = {
  id: 'batch', status: 'running', total: 2, done: 0, failed: 0, tokens: { input: 0, output: 0 }, errors: [],
};

vi.mock('virtua/vue', () => ({
  VList: {
    props: ['data'],
    template: '<div><slot v-for="item in data.slice(0, 10)" :key="item.template.id" :item="item" /></div>',
  },
}));

/** Mount the desk with real inputs and stable list rendering for jsdom. */
function mountView() {
  return mount(WritingDeskView, {
    attachTo: document.body,
    global: {
      plugins: [PrimeVue, ToastService],
      // Keep the real dialog transition so closing it emits after-hide for the focus check.
      stubs: { RouterLink: true, transition: false },
      directives: { tooltip: () => undefined },
    },
  });
}

let wrapper: ReturnType<typeof mountView>;

/** Open a variant from the list. */
async function selectVariant(id: string) {
  const item = wrapper.findAll('.desk-variant-link').find(button => button.get('.desk-variant-id').text() === id);
  await item!.trigger('click');
  await flushPromises();
}

/** Locate the controls for a single writing row. */
function row(id: string) {
  return wrapper.get('[data-row="' + id + '"]');
}

/** Find a control by its label. */
function action(label: string) {
  return wrapper.findAll('button').find(button => button.text() === label || button.attributes('aria-label') === label)!;
}

/** Find a confirmation action in the dialog teleported to the document. */
function dialogAction(label: string) {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
    .find(button => button.textContent?.trim() === label)!;
}

/** Wait for a closing dialog to leave the document. */
async function finishDialog() {
  await flushPromises();
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
}

/** Pick each style field value in the open style dialog. */
async function chooseStyle(nextStyle: Record<string, string>) {
  for (const [field, value] of Object.entries(nextStyle)) {
    document.querySelector<HTMLElement>(`[role="combobox"][aria-labelledby="desk-style-${field}"]`)!.click();
    await flushPromises();
    document.querySelector<HTMLElement>(`[role="option"][aria-label="${value}"]`)!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flushPromises();
  }
}

describe('WritingDeskView', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); });
    vi.stubGlobal('matchMedia', vi.fn(() => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    api.getDeskCatalogue.mockResolvedValue(structuredClone(catalogue));
    api.getDeskVariant.mockImplementation(({ variantId }: { variantId: string }) => Promise.resolve(structuredClone(variantId === 'report' ? settled : initial)));
    api.getDeskJob.mockResolvedValue(null);
    api.getConfigModels.mockResolvedValue({ connected: ['openai'], loading: [], failures: [], models: [{ id: 'openai/a', provider: 'openai', name: 'A' }] });
    api.getCurrentConfig.mockResolvedValue({ config: { llms: {} }, apiKeys: {} });
    wrapper = mountView();
    await flushPromises();
  });

  afterEach(() => {
    wrapper.unmount();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('should filter the list and generate only for checked unsettled variants', async () => {
    expect(wrapper.findAll('.desk-variant-link')).toHaveLength(2);
    await action('Unsettled').trigger('click');
    expect(wrapper.findAll('.desk-variant-link').map(link => link.get('.desk-variant-id').text())).toEqual(['gazette']);
    await action('All').trigger('click');

    const allVariants = wrapper.get<HTMLInputElement>('input[aria-label="Check all variants of era"]');
    const settledVariant = wrapper.get<HTMLInputElement>('input[aria-label="Check era / report"]');
    expect(wrapper.get('.desk-overall').text()).toBe('1/2 settled');
    expect(allVariants.element.checked).toBe(true);
    expect(settledVariant.element.checked).toBe(false);
    expect(settledVariant.element.disabled).toBe(true);

    await action('Clear selection').trigger('click');
    expect(allVariants.element.checked).toBe(false);
    expect(action('Generate').element.disabled).toBe(true);
    await action('Select all unsettled').trigger('click');
    expect(allVariants.element.checked).toBe(true);
    await allVariants.setValue(false);
    expect(wrapper.get<HTMLInputElement>('input[aria-label="Check all variants of era"]').element.checked).toBe(false);
    expect(action('Generate').element.disabled).toBe(true);
    await action('Select all unsettled').trigger('click');
    expect(wrapper.get<HTMLInputElement>('input[aria-label="Check all variants of era"]').element.checked).toBe(true);
    expect(action('Generate').element.disabled).toBe(false);

    const models = wrapper.getComponent({ name: 'MultiSelect' });
    models.vm.$emit('update:modelValue', []);
    await flushPromises();
    expect(action('Generate').element.disabled).toBe(true);
    models.vm.$emit('update:modelValue', ['default']);
    await flushPromises();
    api.startDeskJob.mockResolvedValue(running);
    await action('Generate').trigger('click');
    await flushPromises();
    expect(api.startDeskJob).toHaveBeenCalledWith({ refs: [{ templateId: 'era', variantId: 'gazette' }], choices: 3, models: ['default'] });
    expect(action('Generate').element.disabled).toBe(true);
  });

  it('should not offer an embedding model from the settings as a writer', async () => {
    api.getDeskCatalogue.mockResolvedValue({ ...catalogue, models: ['default', 'openai/embed'] });
    api.getConfigModels.mockResolvedValue({ connected: ['openai'], loading: [], failures: [], models: [{ id: 'openai/embed', provider: 'openai', name: 'text-embed', saved: true }] });
    wrapper.unmount();
    wrapper = mountView();
    await flushPromises();
    const groups = wrapper.getComponent({ name: 'MultiSelect' }).props('options') as Array<{ items: Array<{ value: string }> }>;
    expect(groups.flatMap(({ items }) => items.map(({ value }) => value)).filter(value => !value.startsWith('set-up:'))).toEqual(['default']);
  });

  it('should offer the models of connected services and set up others without choosing the entry itself', async () => {
    const models = wrapper.getComponent({ name: 'MultiSelect' });
    const chosen = () => models.props('modelValue') as string[];
    /** Open the list and find an entry by its label. */
    const entry = async (label: string) => {
      if (!document.querySelector('[role="listbox"]')) await wrapper.get('.p-multiselect').trigger('click');
      await flushPromises();
      return document.querySelector<HTMLElement>(`[role="option"][aria-label="${label}"]`)!;
    };
    (await entry('A')).click();
    await flushPromises();
    expect(chosen()).toEqual(['default', 'openai/a']);

    // Ctrl+A picks every entry of the list, which must not open a wizard.
    await wrapper.get('#desk-models').trigger('keydown', { code: 'KeyA', ctrlKey: true });
    await flushPromises();
    expect(chosen().sort()).toEqual(['another', 'default', 'openai/a']);
    expect(serviceSetupRequest.value).toBeNull();

    (await entry('Set up ChatGPT')).click();
    await flushPromises();
    expect(serviceSetupRequest.value).toMatchObject({ service: 'codex', modelRole: 'chat' });
    expect(chosen()).toHaveLength(3);
    finishServiceSetup({ model: { id: 'codex/terra', provider: 'codex', name: 'terra' }, apiKeys: {} });
    await flushPromises();
    expect(chosen()).toContain('codex/terra');
  });

  it('should show the selected variant style and clear it while another variant loads', async () => {
    /** Read the visible labels and values from the copy header. */
    const visibleStyle = () => Object.fromEntries(wrapper.findAll('.desk-variant-style > div')
      .map(field => [field.get('dt').text(), field.get('dd').text()]));

    await selectVariant('gazette');
    expect(visibleStyle()).toEqual({ Voice: style.voice, Stance: style.stance, Genre: style.genre });
    expect(wrapper.get('.desk-sheet .desk-sheet-header').text()).toContain('2 candidates');

    let resolve!: (detail: DeskVariantDetail) => void;
    api.getDeskVariant.mockReturnValueOnce(new Promise<DeskVariantDetail>(done => { resolve = done; }));
    await selectVariant('report');
    expect(wrapper.find('.desk-variant-style').exists()).toBe(false);
    expect(wrapper.find('.desk-sheet [role="status"]').exists()).toBe(true);
    resolve(settled);
    await flushPromises();
    expect(visibleStyle()).toEqual({ Voice: 'press', Stance: 'friendly', Genre: 'analysis' });
    expect(wrapper.get('.desk-review-state').text()).toBe('Settled');
  });

  it('should save style changes, clear old candidates and keep an open edit to the current copy', async () => {
    await selectVariant('gazette');
    await row('current').get('.desk-copy').trigger('click');
    await row('current').get('textarea').setValue('My current headline');
    await action('Edit style').trigger('click');
    expect(dialogAction('Save style').disabled).toBe(true);
    const nextStyle = { voice: 'press', stance: 'friendly', genre: 'analysis' };
    await chooseStyle(nextStyle);
    const saved = { ...initial, revision: 'r3', style: nextStyle, candidates: [] };
    api.updateDeskVariantStyle.mockResolvedValueOnce(saved);
    dialogAction('Save style').click();
    await flushPromises();
    expect(api.updateDeskVariantStyle).toHaveBeenCalledWith({ templateId: 'era', variantId: 'gazette' }, { revision: 'r1', style: nextStyle });
    expect(wrapper.get('.desk-variant-style').text()).toContain('friendly');
    expect(wrapper.find('[data-row="first"]').exists()).toBe(false);
    expect(row('current').get('textarea').element.value).toBe('My current headline');
    await finishDialog();
    api.settleDeskVariant.mockResolvedValueOnce({ ...saved, settled: true });
    await action('Settle current copy').trigger('click');
    expect(api.settleDeskVariant).toHaveBeenCalledWith(expect.objectContaining({ variantId: 'gazette' }),
      expect.objectContaining({ revision: 'r3', headline: 'My current headline' }));
    expect(wrapper.get('.desk-review-state').text()).toBe('Settled');

    await action('Edit style').trigger('click');
    const settledStyle = { voice: 'gazette', stance: 'neutral', genre: 'analysis' };
    await chooseStyle(settledStyle);
    api.updateDeskVariantStyle.mockResolvedValueOnce({ ...saved, settled: true, revision: 'r4', style: settledStyle });
    dialogAction('Save style').click();
    await flushPromises();
    expect(api.updateDeskVariantStyle).toHaveBeenLastCalledWith({ templateId: 'era', variantId: 'gazette' },
      { revision: 'r3', style: settledStyle });
    expect(wrapper.get('.desk-review-state').text()).toBe('Settled');
    expect(wrapper.get('.desk-variant-style').text()).toContain('neutral');
    expect(wrapper.find('[data-row="first"]').exists()).toBe(false);
  });

  it('should save unedited and edited drafts against the revision they started from', async () => {
    vi.useFakeTimers();
    await selectVariant('gazette');
    api.settleDeskVariant.mockResolvedValueOnce({ ...initial, settled: true, candidates: [],
      text: { headline: 'First account', body: ['First paragraph', 'Second paragraph'] } });
    await action('Settle candidate: First account').trigger('click');
    await flushPromises();
    expect(api.settleDeskVariant).toHaveBeenNthCalledWith(1, expect.objectContaining({ templateId: 'era', variantId: 'gazette' }),
      { headline: 'First account', body: ['First paragraph', 'Second paragraph'], revision: 'r1' });
    expect(wrapper.get('.desk-variant-selected .desk-status').attributes('aria-label')).toBe('Settled');
    expect(wrapper.get('.desk-overall').text()).toBe('2/2 settled');
    expect(wrapper.find('.desk-batch').exists()).toBe(false);
    expect(wrapper.find('[data-row="first"]').exists()).toBe(false);
    expect(wrapper.find('[data-row="second"]').exists()).toBe(false);
    api.unsettleDeskVariant.mockResolvedValueOnce({ ...initial, settled: false });
    await action('Unsettle').trigger('click');
    await flushPromises();
    await row('first').get('.desk-copy').trigger('click');
    await row('first').get('textarea').setValue('My first headline');
    await row('second').get('.desk-copy').trigger('click');
    await row('second').get('textarea').setValue('My second headline');
    expect(row('first').find('textarea').exists()).toBe(false);
    await selectVariant('report');
    await selectVariant('gazette');
    await row('first').get('.desk-copy').trigger('click');
    expect(row('first').get('textarea').element.value).toBe('My first headline');
    expect(row('second').get('.desk-copy').text()).toContain('My second headline');
    await action('Close editor').trigger('click');
    expect(row('first').get('.desk-copy').text()).toContain('My first headline');
    api.startDeskJob.mockResolvedValue(running);
    await action('Generate').trigger('click');
    await flushPromises();
    api.getDeskJob.mockResolvedValue({ ...running, status: 'done', done: 2 });
    api.getDeskVariant.mockResolvedValue({ ...initial, revision: 'new', candidates: [choices[1]!, polled] });
    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();

    expect(row('third').get('.desk-copy').text()).toContain('Polled account');
    expect(row('first').get('.desk-copy').text()).toContain('My first headline');
    expect(row('second').get('.desk-copy').text()).toContain('My second headline');
    api.settleDeskVariant.mockResolvedValue({ ...initial, settled: true, candidates: [] });
    await action('Settle candidate: My first headline').trigger('click');
    expect(api.settleDeskVariant).toHaveBeenLastCalledWith(expect.objectContaining({ templateId: 'era', variantId: 'gazette' }),
      { headline: 'My first headline', body: ['First paragraph', 'Second paragraph'], revision: 'r1' });
  });

  it('should keep multiple approval choices after rejection and refresh siblings after saving', async () => {
    await selectVariant('gazette');
    await row('current').get('.desk-copy').trigger('click');
    await row('current').get('textarea').setValue('Edited current account');
    await row('second').get('.desk-copy').trigger('click');
    await row('second').get('textarea').setValue('Edited second account');
    await action('Settle multiple…').trigger('click');
    document.querySelector<HTMLInputElement>('#desk-approve-0')!.click();
    await flushPromises();
    document.querySelector<HTMLInputElement>('#desk-approve-2')!.click();
    await flushPromises();
    expect(dialogAction('Settle 2 copies').disabled).toBe(true);
    document.querySelector<HTMLInputElement>('#desk-primary-0')!.click();
    await flushPromises();
    expect(dialogAction('Settle 2 copies').disabled).toBe(false);
    document.querySelector<HTMLInputElement>('#desk-approve-2')!.click();
    await flushPromises();
    expect(dialogAction('Settle 1 copies').disabled).toBe(true);
    document.querySelector<HTMLInputElement>('#desk-approve-2')!.click();
    await flushPromises();
    document.querySelector<HTMLInputElement>('#desk-primary-2')!.click();
    await flushPromises();
    expect(dialogAction('Settle 2 copies').disabled).toBe(false);
    api.settleDeskVariants.mockRejectedValueOnce(new Error('This variant changed since it was opened. Reload it and try again.'));
    dialogAction('Settle 2 copies').click();
    await flushPromises();
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('Reload it and try again');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Edited current account');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Edited second account');
    expect(document.querySelector<HTMLInputElement>('#desk-primary-2')?.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#desk-approve-0')?.checked).toBe(true);
    expect(row('current').get('.desk-copy').text()).toContain('Edited current account');
    expect(row('second').get('textarea').element.value).toBe('Edited second account');
    const primary = { headline: 'Edited second account', body: ['Another paragraph'] };
    api.settleDeskVariants.mockResolvedValueOnce({ ...initial, settled: true, candidates: [], text: primary });
    const next = structuredClone(catalogue);
    const summaries = next.templates[0]!.variants;
    summaries[0] = { ...summaries[0]!, headline: primary.headline, settled: true, candidateCount: 0 };
    summaries.push({ ...summaries[0]!, id: 'gazette-1', headline: original.headline });
    api.getDeskCatalogue.mockResolvedValueOnce(next);
    dialogAction('Settle 2 copies').click();
    await flushPromises();

    expect(api.settleDeskVariants).toHaveBeenLastCalledWith({ templateId: 'era', variantId: 'gazette' },
      { revision: 'r1', primary, siblings: [{ ...original, headline: 'Edited current account' }] });
    expect(wrapper.get('.desk-overall').text()).toBe('3/3 settled');
    expect(wrapper.findAll('.desk-variant-id').map(variant => variant.text())).toContain('gazette-1');
    expect(row('current').text()).toContain(primary.headline);
  });

  it('should reopen the settled current copy', async () => {
    await selectVariant('report');
    api.unsettleDeskVariant.mockResolvedValue({ ...settled, settled: false });
    await action('Unsettle').trigger('click');
    await flushPromises();
    expect(api.unsettleDeskVariant).toHaveBeenCalledWith(expect.objectContaining({ variantId: 'report' }), 'r2');
    expect(wrapper.get('.desk-variant-selected .desk-status').attributes('aria-label')).toBe('No candidates');
    expect(wrapper.get('input[aria-label="Check era / report"]').element).toHaveProperty('checked', true);
  });

  it('should clear hidden drafts only after confirmation and restore focus', async () => {
    await selectVariant('gazette');
    await row('current').get('.desk-copy').trigger('click');
    await row('current').get('textarea').setValue('Current copy edit');
    await row('first').get('.desk-copy').trigger('click');
    await row('first').get('textarea').setValue('Candidate edit');
    await action('Settled').trigger('click');
    expect(wrapper.findAll('.desk-variant-id').map(variant => variant.text())).toEqual(['report']);

    await action('Clear drafts').trigger('click');
    dialogAction('Cancel').click();
    await finishDialog();
    expect(row('first').get('textarea').element.value).toBe('Candidate edit');
    expect(api.clearDeskCandidates).not.toHaveBeenCalled();

    let resolveClear!: (value: { cleared: number }) => void;
    api.clearDeskCandidates.mockReturnValue(new Promise(resolve => { resolveClear = resolve; }));
    const next = structuredClone(catalogue);
    next.templates[0]!.variants[0]!.candidateCount = 0;
    api.getDeskCatalogue.mockResolvedValue(next);
    api.getDeskVariant.mockResolvedValueOnce({ ...initial, candidates: [] });
    await action('Clear drafts').trigger('click');
    dialogAction('Clear all drafts').click();
    await flushPromises();
    expect(action('Clear drafts').element.disabled).toBe(true);
    expect(action('Generate').element.disabled).toBe(true);
    expect(row('first').get('textarea').element.disabled).toBe(true);
    const settleCurrent = row('current').get<HTMLButtonElement>('button[aria-label="Settle current copy"]');
    expect(settleCurrent.element.disabled).toBe(true);
    await settleCurrent.trigger('click');
    expect(api.settleDeskVariant).not.toHaveBeenCalled();

    resolveClear({ cleared: 2 });
    await vi.waitFor(() => expect(wrapper.find('.desk-batch').exists()).toBe(false));
    await vi.waitFor(() => expect(document.activeElement).toBe(wrapper.get('#desk-variant-search').element));
    expect(wrapper.find('[data-row="first"]').exists()).toBe(false);
    expect(wrapper.find('[data-row="second"]').exists()).toBe(false);
    expect(row('current').get('.desk-copy').text()).toContain('Current copy edit');
    expect(wrapper.get('.desk-overall').text()).toBe('1/2 settled');
  });

  it('should show a batch that started elsewhere when it prevents clearing drafts', async () => {
    await selectVariant('gazette');
    await action('Clear drafts').trigger('click');
    api.clearDeskCandidates.mockRejectedValue(new Error('Stop the running batch first'));
    api.getDeskJob.mockResolvedValue(running);
    dialogAction('Clear all drafts').click();
    await flushPromises();

    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(action('Stop').isVisible()).toBe(true);
    expect(action('Clear drafts').element.disabled).toBe(true);
    expect(row('first').isVisible()).toBe(true);
  });

  it('should refuse a draft count outside the allowed range and recover on a valid retry', async () => {
    const draftCount = wrapper.get('input[aria-label="Choices per model"]');
    api.startDeskJob.mockResolvedValue({ ...running, status: 'done', done: 2 });
    for (const count of ['', '-1', '0', '2.5', '31']) {
      await draftCount.setValue(count);
      await draftCount.trigger('blur');
      expect(draftCount.attributes('aria-invalid')).toBe('true');
      const error = wrapper.get('#' + draftCount.attributes('aria-describedby'));
      expect(error.text()).toMatch(/\b1\b.*\b30\b/);
      expect(action('Generate').element.disabled).toBe(true);
      await action('Generate').trigger('click');
      await flushPromises();
    }
    expect(api.startDeskJob).not.toHaveBeenCalled();

    await draftCount.setValue('1');
    expect(draftCount.attributes('aria-describedby')).toBeUndefined();
    expect(wrapper.find('#desk-choices-error').exists()).toBe(false);
    expect(action('Generate').element.disabled).toBe(false);
    await action('Generate').trigger('click');
    await flushPromises();
    expect(api.startDeskJob).toHaveBeenNthCalledWith(1, expect.objectContaining({ choices: 1 }));

    await draftCount.setValue('31');
    await draftCount.setValue('30');
    expect(draftCount.attributes('aria-invalid')).not.toBe('true');
    expect(wrapper.find('#desk-choices-error').exists()).toBe(false);
    expect(action('Generate').element.disabled).toBe(false);
    await action('Generate').trigger('click');
    await flushPromises();
    expect(api.startDeskJob).toHaveBeenNthCalledWith(2, expect.objectContaining({ choices: 30 }));
  });

  it('should count and generate only checked variants matching the filters', async () => {
    const science = catalogue.templates[0]!;
    const extra = { id: 'dispatch', headline: 'A border dispatch', settled: false, candidateCount: 0,
      style: { ...style, voice: 'press' } };
    const market = { id: 'market', headline: 'Markets trade', settled: false, candidateCount: 0,
      style: { ...style, voice: 'tabloid' } };
    const memoir = { ...science.variants[1]!, id: 'memoir', headline: 'A settled memoir' };
    wrapper.unmount();
    api.getDeskCatalogue.mockResolvedValue({
      ...catalogue,
      templates: [
        { ...science, tags: ['science'], variants: [...science.variants, extra] },
        { ...science, id: 'trade', tags: ['trade'], variants: [market] },
        { ...science, id: 'archive', tags: ['history'], variants: [memoir] },
      ],
    });
    wrapper = mountView();
    await flushPromises();
    expect(wrapper.get('.desk-checked').text()).toContain('3 checked');
    expect(wrapper.get('.desk-batch [role="status"]').text()).toContain('3 requests');

    const templateFilter = wrapper.get<HTMLInputElement>('#desk-unsettled-templates');
    await templateFilter.setValue(true);
    expect(wrapper.findAll('.desk-template-title h3').map(title => title.text())).toEqual(['era', 'trade']);
    expect(wrapper.findAll('.desk-variant-id').map(variant => variant.text())).toEqual(['gazette', 'report', 'dispatch', 'market']);
    expect(wrapper.get('.desk-checked').text()).toContain('3 checked');
    expect(action('Generate').element.disabled).toBe(false);
    await templateFilter.setValue(false);
    expect(wrapper.findAll('.desk-template-title h3').map(title => title.text())).toEqual(['era', 'trade', 'archive']);
    expect(wrapper.findAll('.desk-variant-id').map(variant => variant.text())).toContain('memoir');

    await action('Settled').trigger('click');
    expect(wrapper.findAll('.desk-variant-id').map(variant => variant.text())).toEqual(['report', 'memoir']);
    expect(action('Generate').element.disabled).toBe(true);
    await action('All').trigger('click');
    wrapper.getComponent({ name: 'MultiSelect' }).vm.$emit('update:modelValue', ['science']);
    await flushPromises();
    expect(wrapper.get('.desk-checked').text()).toContain('2 checked');
    expect(wrapper.get('.desk-batch [role="status"]').text()).toContain('2 requests');

    const search = wrapper.get('input[aria-label="Search templates or variants"]');
    await search.setValue('border');
    expect(wrapper.findAll('.desk-variant-id').map(variant => variant.text())).toEqual(['dispatch']);
    expect(wrapper.get('.desk-checked').text()).toContain('1 checked');
    expect(wrapper.get('.desk-batch [role="status"]').text()).toContain('1 request');
    await wrapper.get('input[aria-label="Check all variants of era"]').setValue(false);
    await search.setValue('');
    expect(wrapper.get('input[aria-label="Check era / gazette"]').element).toHaveProperty('checked', true);
    expect(wrapper.get('input[aria-label="Check era / dispatch"]').element).toHaveProperty('checked', false);
    await search.setValue('border');
    await action('Select matching unsettled').trigger('click');

    api.startDeskJob.mockResolvedValue(running);
    await action('Generate').trigger('click');
    expect(api.startDeskJob).toHaveBeenCalledWith({
      refs: [{ templateId: 'era', variantId: 'dispatch' }], choices: 3, models: ['default'],
    });
  });

  it('should submit every checked variant when a batch spans multiple requests', async () => {
    const multiRequest = {
      ...catalogue,
      templates: [{
        ...catalogue.templates[0]!,
        variants: ['draft-0', 'draft-1', 'draft-2', 'draft-3', 'draft-4', 'draft-5', 'draft-6', 'draft-7', 'draft-8']
          .map(id => ({ id, headline: original.headline, settled: false, candidateCount: 0, style })),
      }],
    };
    wrapper.unmount();
    api.getDeskCatalogue.mockResolvedValue(multiRequest);
    wrapper = mountView();
    await flushPromises();
    expect(wrapper.get('.desk-checked').text()).toContain('9 checked');
    expect(wrapper.get('.desk-batch [role="status"]').text()).toContain('2 requests');
    api.startDeskJob.mockResolvedValue(running);
    await action('Generate').trigger('click');
    expect(api.startDeskJob).toHaveBeenCalledWith({
      refs: ['draft-0', 'draft-1', 'draft-2', 'draft-3', 'draft-4', 'draft-5', 'draft-6', 'draft-7', 'draft-8']
        .map(variantId => ({ templateId: 'era', variantId })),
      choices: 3, models: ['default'],
    });
  });

  it('should insert a variable at the cursor in the focused paragraph', async () => {
    await selectVariant('gazette');
    await row('first').get('.desk-copy').trigger('click');
    const field = row('first').findAll('textarea')[2]!;
    field.element.focus();
    field.element.setSelectionRange(6, 6);
    await row('first').get('button.desk-variable-chip').trigger('click');
    expect(field.element.value).toBe('Second{{civilization}} paragraph');
    expect(field.element.selectionStart).toBe(22);
    expect(row('first').findAll('textarea')[1]!.element.value).toBe('First paragraph');
  });

  it('should stop an active batch and re-enable the batch controls once it is stopped', async () => {
    await selectVariant('gazette');
    api.startDeskJob.mockResolvedValue(running);
    await action('Generate').trigger('click');
    await flushPromises();
    expect(action('Stop').exists()).toBe(true);
    expect(action('Generate').element.disabled).toBe(true);
    expect(wrapper.get('.desk-batch-progress').text()).toContain('0/2 requests');

    let resolveStop!: (job: DeskJob) => void;
    api.stopDeskJob.mockReturnValue(new Promise(resolve => { resolveStop = resolve; }));
    const next = structuredClone(catalogue);
    next.templates[0]!.variants[0]!.candidateCount = 1;
    api.getDeskCatalogue.mockResolvedValue(next);
    api.getDeskVariant.mockResolvedValue({ ...initial, candidates: [choices[0]!] });
    await action('Stop').trigger('click');
    await flushPromises();

    expect(api.stopDeskJob).toHaveBeenCalled();
    expect(action('Generate').element.disabled).toBe(true);
    expect(action('Clear drafts').element.disabled).toBe(true);
    expect(wrapper.find('[data-row="second"]').exists()).toBe(true);
    expect(wrapper.get('.desk-batch-progress').text()).toContain('0/2 requests');

    resolveStop({ ...running, status: 'stopped', done: 1 });
    await flushPromises();

    expect(action('Stop')).toBeUndefined();
    expect(action('Generate').element.disabled).toBe(false);
    expect(action('Clear drafts').element.disabled).toBe(false);
    expect(wrapper.get('.desk-batch-progress').text()).toContain('1/2 requests · stopped');
    expect(wrapper.find('[data-row="second"]').exists()).toBe(false);
    expect(row('first').text()).toContain('First account');
  });
});
