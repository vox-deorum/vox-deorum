import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { h, type Component } from 'vue'
import PrimeVue from 'primevue/config'
import ConfirmationService from 'primevue/confirmationservice'
import ToastService from 'primevue/toastservice'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from '@/App.vue'
import SetupEditor from '@/components/session/SetupEditor.vue'
import { setUpService, serviceSetupRequest } from '@/stores/model-catalog'
import { defaultLeaderOptions, newSetup } from '@/utils/setup-form'

vi.mock('@/api/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: {
    getCurrentConfig: vi.fn(async () => ({ config: { llms: {} }, apiKeys: {} })),
    getConfigModels: vi.fn(async () => ({ models: [], connected: [], loading: [], failures: [] })),
    getGameOptions: vi.fn(async () => ({ state: 'unavailable', reason: 'No game' })),
  },
}))
vi.mock('@/stores/health', () => ({ healthStatus: { value: null }, startHealthPolling: vi.fn() }))
// The compiled menu logo imports its public file, which Vitest cannot load from a root URL on Windows.
vi.mock('/favicon.ico', () => ({ default: '/favicon.ico' }))

/** Mount the app shell on a page, with a desktop-width menu. */
async function mountApp(path = '/session', component: Component = { template: '<div />' }) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:page(.*)*', component }],
  })
  await router.push(path)
  const wrapper = mount(App, {
    attachTo: document.body,
    global: { plugins: [router, PrimeVue, ConfirmationService, ToastService], directives: { tooltip: {} }, stubs: { transition: false } },
  })
  await flushPromises()
  return { wrapper, router }
}

/** Read the label of the menu entry marked as the current page. */
const currentPage = () => [...document.querySelectorAll('[aria-current="page"]')].map(item => item.textContent?.trim())

/** Find the mode switch by its label. */
const modeButton = (label: string) =>
  [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === label)

let wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper'] | undefined

describe('App', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
  })

  afterEach(() => {
    wrapper?.unmount()
    localStorage.clear()
    document.documentElement.classList.remove('dark-mode')
    vi.unstubAllGlobals()
  })

  it('marks the open page in the menu, including from the pages below it', async () => {
    const app = await mountApp('/session')
    wrapper = app.wrapper
    expect(currentPage()).toEqual(['Play'])

    await app.router.push('/debug/writing-desk')
    await flushPromises()
    expect(currentPage()).toEqual(['Debug'])

    await app.router.push('/papers/past/game/5')
    await flushPromises()
    expect(currentPage()).toEqual(['Newspaper'])
  })

  it('starts in the mode the page was opened in and remembers a switch', async () => {
    document.documentElement.classList.add('dark-mode')
    wrapper = (await mountApp()).wrapper

    modeButton('Light Mode')!.click()
    await flushPromises()
    expect(document.documentElement.classList.contains('dark-mode')).toBe(false)
    expect(localStorage.getItem('darkMode')).toBe('false')
    expect(modeButton('Dark Mode')).toBeDefined()
  })

  it('shows the wizard over the page that asked for a service, and Escape closes only the wizard', async () => {
    const closed = vi.fn()
    const app = await mountApp('/session', { render: () => h(SetupEditor, {
      visible: true, setup: newSetup('mine', 2, { ...defaultLeaderOptions }), editing: false, otherNames: [],
      choices: { strategists: [], problem: '' }, 'onUpdate:visible': closed,
    }) })
    wrapper = app.wrapper
    const result = setUpService('openrouter', 'chat')
    await vi.waitFor(() => expect(document.querySelector('.setup-wizard-dialog')?.textContent).toContain('OpenRouter'))

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }))
    expect(await result).toBeNull()
    expect(serviceSetupRequest.value).toBeNull()
    expect(closed).not.toHaveBeenCalled()

    // With the wizard gone, Escape works on the page again.
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }))
    expect(closed).toHaveBeenCalled()
  })
})
