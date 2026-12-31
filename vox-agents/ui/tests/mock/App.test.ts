import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import PrimeVue from 'primevue/config'
import ConfirmationService from 'primevue/confirmationservice'
import ToastService from 'primevue/toastservice'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from '@/App.vue'

vi.mock('@/stores/health', () => ({ healthStatus: { value: null }, startHealthPolling: vi.fn() }))

/** Mount the app shell on a page, with a desktop-width menu. */
async function mountApp(path = '/session') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:page(.*)*', component: { template: '<div />' } }],
  })
  await router.push(path)
  const wrapper = mount(App, {
    attachTo: document.body,
    global: { plugins: [router, PrimeVue, ConfirmationService, ToastService], directives: { tooltip: {} } },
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
})
