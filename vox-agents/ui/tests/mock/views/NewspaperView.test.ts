import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import portalRouter from '@/router'
import NewspaperView from '@/views/NewspaperView.vue'
import { api, RequestError, type PaperRef } from '@/api/client'
import { fetchNewspapers } from '@/stores/newspapers'
import type { GameNewspapersResponse, NewspaperIssueEntry, PastGame, PastGameNewspapersResponse } from '@/utils/types'
import { deferred } from '../../helpers/async.js'
import { ButtonStub } from '../../helpers/stubs.js'

vi.mock('@/api/client', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client')>(),
  api: {
    getSessionStatus: vi.fn(), getGameNewspapers: vi.fn(), getPastGames: vi.fn(), getPastGameNewspapers: vi.fn(),
    getNewspaperIssues: vi.fn(), buildNewspaper: vi.fn(),
  },
}))

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })

const names: Record<number, string> = { 0: 'Greece', 1: 'Japan', 2: 'Russia', 5: 'China', 8: 'Brazil' }

/** A paper's issues, newest first. Their IDs contain slashes, like the real ones. */
const issuesOf = (playerID: number, turns = [120, 112]): NewspaperIssueEntry[] => turns.map(turn => ({
  issueId: `live/${playerID}/${turn}`, turn, title: 'The Telling', headline: `${names[playerID]} news ${turn}`,
}))

const running = (gameID = 'game', turn = 125) => ({ active: true, session: { state: 'running', gameID, turn } }) as never
const playing: GameNewspapersResponse = {
  gameID: 'game', turn: 125, you: 0,
  papers: [
    { playerID: 0, met: true, name: 'Greece', readable: true, latest: issuesOf(0)[0] },
    { playerID: 1, met: false, readable: false },
    { playerID: 2, met: false, readable: false },
    { playerID: 5, met: true, name: 'China', readable: false },
    { playerID: 8, met: true, name: 'Brazil', readable: true, latest: issuesOf(8)[0] },
  ],
}
const finished: PastGame = { gameID: 'old', turn: 88, playedAt: Date.now(), finished: true, you: { playerID: 5, name: 'China' } }
const pastGame: PastGameNewspapersResponse = {
  game: finished,
  papers: [
    { playerID: 5, met: true, name: 'China', readable: true, latest: issuesOf(5)[0] },
    { playerID: 1, met: true, name: 'Japan', readable: true, build: {} },
  ],
}
/** Papers the server lets the person read without choosing to spoil them. */
let allowed: (paper: PaperRef) => boolean

/** Open an address of the newspaper pages, as after a reload. */
async function open(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: portalRouter.options.routes })
  await router.push(path)
  const wrapper = mount({ template: '<main class="main-content"><RouterView /></main>' }, {
    attachTo: document.body,
    global: {
      plugins: [router],
      stubs: { Button: ButtonStub, Message: { template: '<div class="message"><slot /></div>' }, ProgressSpinner: true },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

const rows = (wrapper: VueWrapper, section: string) => wrapper.findAll(`[aria-labelledby="${section}"] li.paper-row`)
const others = (wrapper: VueWrapper) => rows(wrapper, 'papers-others')
/** The row of a player in any list. */
const row = (wrapper: VueWrapper, playerID: number) => wrapper.get(`[data-key="paper-${playerID}"]`)

/** Click and wait for what follows. */
async function click(target: { trigger: (event: string) => Promise<void> }) {
  await target.trigger('click')
  await flushPromises()
}

/** Press Escape on the page. */
async function escape(target: EventTarget = document.body) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  allowed = ({ past, playerID }) => past || playerID === 0 || playerID === 8
  vi.mocked(api.getSessionStatus).mockResolvedValue(running())
  vi.mocked(api.getGameNewspapers).mockResolvedValue(playing)
  vi.mocked(api.getPastGames).mockResolvedValue({ games: [finished] })
  vi.mocked(api.getPastGameNewspapers).mockResolvedValue(pastGame)
  vi.mocked(api.getNewspaperIssues).mockImplementation(async paper => {
    if (!paper.reveal && !allowed(paper)) throw new RequestError('You may not read this newspaper', undefined, 403)
    return { gameID: paper.gameID!, playerID: paper.playerID, name: names[paper.playerID]!, issues: issuesOf(paper.playerID) }
  })
})

describe('the running game', () => {
  it('shows the own paper with numbered issues and its latest front page', async () => {
    const { wrapper } = await open('/papers')
    const own = wrapper.get('[aria-labelledby="papers-own"]')
    expect(own.findAll('.paper-issue').map(issue => issue.text())).toEqual([
      expect.stringMatching(/^2\. Greece news 120\s*Turn 120$/), expect.stringMatching(/^1\. Greece news 112\s*Turn 112$/),
    ])
    expect(own.get('iframe').attributes('src')).toContain(encodeURIComponent('live/0/120'))
  })

  it('gives nothing away about papers the person may not read', async () => {
    const { wrapper } = await open('/papers')
    expect(others(wrapper).map(item => item.text())).toEqual([
      expect.stringContaining('Brazil news 120'), expect.stringContaining('China'), expect.anything(), expect.anything(),
    ])
    expect(wrapper.html()).not.toMatch(/Japan|Russia|China news/)
    // Unmet civilizations look the same, so nothing tells them apart.
    expect(others(wrapper)[2]!.text()).toBe(others(wrapper)[3]!.text())
    expect(vi.mocked(api.getNewspaperIssues).mock.calls.every(([paper]) => !paper.reveal)).toBe(true)
  })

  it('shows a hidden paper only while the person asks for it', async () => {
    const { wrapper, router } = await open('/papers')
    await click(row(wrapper, 1))
    expect(row(wrapper, 1).text()).toContain('Japan news 120')
    expect(router.currentRoute.value.path).toBe('/papers')
    expect(wrapper.html()).not.toContain('Russia')

    await click(wrapper.get('[aria-label="Hide the newspaper of Japan"]'))
    expect(wrapper.html()).not.toContain('Japan')
  })

  it('takes a click back when the person clicks again before the paper arrives', async () => {
    const { wrapper } = await open('/papers')
    const late = deferred<never>()
    vi.mocked(api.getNewspaperIssues).mockReturnValueOnce(late.promise)
    await click(row(wrapper, 1))
    await click(row(wrapper, 1))
    late.resolve({ gameID: 'game', playerID: 1, name: 'Japan', issues: issuesOf(1) } as never)
    await flushPromises()
    expect(wrapper.html()).not.toContain('Japan')
  })

  it('opens a shown paper, and hides it again after a reload', async () => {
    const { wrapper, router } = await open('/papers')
    await click(row(wrapper, 1))
    await click(row(wrapper, 1))
    expect(wrapper.get('h1').text()).toBe('Japan')
    const address = router.currentRoute.value.fullPath
    expect(address).not.toContain('reveal')
    wrapper.unmount()

    const again = await open(address)
    expect(again.router.currentRoute.value.path).toBe('/papers')
    expect(again.wrapper.html()).not.toContain('Japan')
  })

  it('forgets what was shown and leaves the open paper when another game is loaded', async () => {
    const { wrapper, router } = await open('/papers')
    await click(row(wrapper, 1))
    await click(row(wrapper, 1))
    vi.mocked(api.getPastGames).mockClear()
    vi.mocked(api.getSessionStatus).mockResolvedValue(running('next', 3))
    vi.mocked(api.getGameNewspapers).mockResolvedValue({ ...playing, gameID: 'next', turn: 3 })
    await fetchNewspapers()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/papers')
    expect(wrapper.html()).not.toContain('Japan')
    expect(api.getPastGames).toHaveBeenCalled()
  })

  it('never shows a paper of another game', async () => {
    const { wrapper } = await open('/papers')
    vi.mocked(api.getNewspaperIssues).mockResolvedValueOnce({ gameID: 'next', playerID: 1, name: 'Russia', issues: [] })
    await click(row(wrapper, 1))
    expect(wrapper.html()).not.toContain('Russia')
  })

  it('reads the lists again on a new turn, and the own paper only for a new issue', async () => {
    const { wrapper } = await open('/papers')
    const cover = wrapper.get('iframe').element
    await fetchNewspapers()
    expect(api.getGameNewspapers).toHaveBeenCalledTimes(1)

    vi.mocked(api.getSessionStatus).mockResolvedValue(running('game', 126))
    vi.mocked(api.getGameNewspapers).mockResolvedValue({ ...playing, turn: 126 })
    await fetchNewspapers()
    await flushPromises()
    expect(wrapper.text()).toContain('Turn 126')
    expect(api.getNewspaperIssues).toHaveBeenCalledTimes(1)
    expect(wrapper.get('iframe').element).toBe(cover)
  })

  it('hides nothing from someone who only watches', async () => {
    vi.mocked(api.getGameNewspapers).mockResolvedValue({
      gameID: 'game', turn: 125, papers: [1, 5].map(id => ({ playerID: id, met: true, name: names[id], readable: true, latest: issuesOf(id)[0] })),
    })
    const { wrapper } = await open('/papers')
    expect(wrapper.find('[aria-labelledby="papers-own"]').exists()).toBe(false)
    expect(others(wrapper).map(item => item.text())).toEqual([expect.stringContaining('Japan news'), expect.stringContaining('China news')])
  })

  it('says when nothing has been published yet, without offering other papers', async () => {
    vi.mocked(api.getGameNewspapers).mockResolvedValue({ ...playing, papers: playing.papers.map(({ latest: _latest, ...paper }) => paper) })
    const { wrapper } = await open('/papers')
    expect(wrapper.get('[aria-labelledby="papers-own"]').text()).toContain('No issues')
    expect(others(wrapper)).toHaveLength(0)
  })

  it('still lists past games when no game is running', async () => {
    vi.mocked(api.getSessionStatus).mockResolvedValue({ active: false })
    const { wrapper } = await open('/papers')
    expect(api.getGameNewspapers).not.toHaveBeenCalled()
    expect(rows(wrapper, 'papers-past')).toHaveLength(1)
  })
})

describe('past games', () => {
  it('leaves the section out without any', async () => {
    vi.mocked(api.getPastGames).mockResolvedValue({ games: [] })
    const { wrapper } = await open('/papers')
    expect(wrapper.find('[aria-labelledby="papers-past"]').exists()).toBe(false)
  })

  it('builds a missing paper, follows its progress, and offers it once it is done', async () => {
    const { wrapper } = await open('/papers/past/old')
    vi.mocked(api.buildNewspaper).mockResolvedValue({ playerID: 1, met: true, readable: true, build: { progress: 0 } })
    const papers = (japan: object) => ({ ...pastGame, papers: [pastGame.papers[0]!, { playerID: 1, met: true, name: 'Japan', readable: true, ...japan }] })
    vi.mocked(api.getPastGameNewspapers).mockResolvedValueOnce(papers({ build: { progress: 0.5 } })).mockResolvedValue(papers({ latest: issuesOf(1)[0] }))

    await click(row(wrapper, 1))
    expect(api.buildNewspaper).toHaveBeenCalledWith({ past: true, gameID: 'old', playerID: 1 })
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('50')
    await click(row(wrapper, 1))
    expect(api.buildNewspaper).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1000)
    expect(row(wrapper, 1).text()).toContain('Japan news 120')
    const reads = vi.mocked(api.getPastGameNewspapers).mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.getPastGameNewspapers).toHaveBeenCalledTimes(reads)
  })

  it('waits for a slow answer about a build instead of dropping it', async () => {
    const { wrapper } = await open('/papers/past/old')
    vi.mocked(api.buildNewspaper).mockResolvedValue({ playerID: 1, met: true, readable: true, build: { progress: 0 } })
    const slow = deferred<PastGameNewspapersResponse>()
    vi.mocked(api.getPastGameNewspapers).mockReturnValue(slow.promise)
    await click(row(wrapper, 1))
    const reads = vi.mocked(api.getPastGameNewspapers).mock.calls.length
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.getPastGameNewspapers).toHaveBeenCalledTimes(reads)
    slow.resolve({ ...pastGame, papers: [pastGame.papers[0]!, { playerID: 1, met: true, name: 'Japan', readable: true, latest: issuesOf(1)[0] }] })
    await flushPromises()
    expect(row(wrapper, 1).text()).toContain('Japan news 120')
  })

  it('does not poll while a build is being asked for, and leaves when the game was loaded meanwhile', async () => {
    const { wrapper, router } = await open('/papers/past/old')
    const asked = deferred<never>()
    vi.mocked(api.buildNewspaper).mockReturnValue(asked.promise)
    vi.mocked(api.getPastGameNewspapers).mockClear()
    await click(row(wrapper, 1))
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.getPastGameNewspapers).not.toHaveBeenCalled()
    asked.reject(new RequestError('This game is being played now.', undefined, 409))
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/papers')
  })

  it('leaves a past game that is loaded in Civ V again', async () => {
    vi.mocked(api.getSessionStatus).mockResolvedValue({ active: false })
    const { router } = await open('/papers/past/old')
    vi.mocked(api.getSessionStatus).mockResolvedValue(running('old'))
    vi.mocked(api.getGameNewspapers).mockResolvedValue({ ...playing, gameID: 'old' })
    await fetchNewspapers()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/papers')
    expect(api.getPastGames).toHaveBeenCalledTimes(2)
  })

  it('lets the person try a failed build again', async () => {
    const { wrapper } = await open('/papers/past/old')
    vi.mocked(api.buildNewspaper).mockRejectedValue(new Error('The recording is broken'))
    await click(row(wrapper, 1))
    expect(row(wrapper, 1).text()).toContain('The recording is broken')
    await click(row(wrapper, 1))
    expect(api.buildNewspaper).toHaveBeenCalledTimes(2)
  })

  it('keeps the secrets of an unfinished game until the person asks', async () => {
    allowed = ({ playerID }) => playerID === 5
    const unfinished = { game: { ...finished, finished: false }, papers: [pastGame.papers[0]!, { playerID: 1, met: false, readable: false, build: {} }] }
    vi.mocked(api.getPastGameNewspapers).mockResolvedValue(unfinished)
    vi.mocked(api.buildNewspaper).mockResolvedValue({ playerID: 1, met: false, readable: false, build: { progress: 0 } })
    const { wrapper } = await open('/papers/past/old')
    expect(wrapper.html()).not.toContain('Japan')
    expect(row(wrapper, 1).text()).toContain('Show')

    vi.mocked(api.getNewspaperIssues).mockResolvedValueOnce({ gameID: 'old', playerID: 1, name: 'Japan', issues: [] })
    await click(row(wrapper, 1))
    expect(row(wrapper, 1).text()).toContain('Japan')
    vi.mocked(api.getPastGameNewspapers).mockResolvedValue({ ...unfinished, papers: [pastGame.papers[0]!, { playerID: 1, met: false, readable: false }] })
    await click(row(wrapper, 1))
    expect(api.buildNewspaper).toHaveBeenCalledWith(expect.objectContaining({ playerID: 1, reveal: true }))
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()
    expect(row(wrapper, 1).text()).toContain('Japan news 120')
  })

  it('goes back to the list for a hidden paper or a game that is gone', async () => {
    allowed = () => false
    const { router } = await open('/papers/past/old/1')
    expect(router.currentRoute.value.path).toBe('/papers/past/old')

    vi.mocked(api.getPastGameNewspapers).mockRejectedValue(new RequestError('Not found', undefined, 404))
    expect((await open('/papers/past/gone')).router.currentRoute.value.path).toBe('/papers')
  })
})

describe('moving between the pages', () => {
  it('opens an issue from its own address, and closes it from the reader', async () => {
    const { wrapper, router } = await open(`/papers/0/${encodeURIComponent('live/0/112')}`)
    const frame = wrapper.get('iframe')
    const address = new URL(frame.attributes('src')!, 'http://portal')
    expect(address.pathname).toBe('/newspaper/issue.html')
    expect(address.searchParams.get('issue')).toBe('live/0/112')
    expect(address.searchParams.get('paper')).toBe('/api/newspaper/game/papers/0?gameID=game')

    const say = (source: Window | null, origin: string) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'newspaper-close' }, source, origin }))
    say(window, window.location.origin)
    say((frame.element as HTMLIFrameElement).contentWindow, 'http://elsewhere')
    await flushPromises()
    expect(router.currentRoute.value.params.issueId).toBe('live/0/112')
    say((frame.element as HTMLIFrameElement).contentWindow, window.location.origin)
    await flushPromises()
    // The own paper is part of the first page.
    expect(router.currentRoute.value.path).toBe('/papers')
  })

  it('closes an issue that an earlier save took back', async () => {
    const { wrapper, router } = await open(`/papers/8/${encodeURIComponent('live/8/120')}`)
    expect(wrapper.find('iframe').exists()).toBe(true)
    vi.mocked(api.getSessionStatus).mockResolvedValue(running('game', 115))
    vi.mocked(api.getGameNewspapers).mockResolvedValue({
      ...playing, turn: 115, papers: playing.papers.map(paper => paper.playerID === 8 ? { ...paper, latest: issuesOf(8, [112])[0] } : paper),
    })
    vi.mocked(api.getNewspaperIssues).mockImplementation(async paper => ({ gameID: 'game', playerID: paper.playerID, name: 'Brazil', issues: issuesOf(8, [112]) }))
    await fetchNewspapers()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/papers')
    expect(wrapper.html()).not.toContain('Brazil news 120')
  })

  it('shows why the reader could not open an issue', async () => {
    const { wrapper } = await open(`/papers/0/${encodeURIComponent('live/0/112')}`)
    const source = (wrapper.get('iframe').element as HTMLIFrameElement).contentWindow
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'newspaper-error', message: 'No such issue' }, source, origin: window.location.origin }))
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('No such issue')
  })

  it('goes one level back with Escape, to the control the person used', async () => {
    const { wrapper, router } = await open('/papers')
    const step = async (key: string) => {
      const target = wrapper.get(`[data-key="${key}"]`);
      (target.element as HTMLElement).focus()
      await click(target)
    }
    await step('game-old')
    expect(document.activeElement).toBe(wrapper.get('h1').element)
    await step('paper-5')
    await step('live/5/112')
    expect(router.currentRoute.value.params).toEqual({ gameID: 'old', playerID: '5', issueId: 'live/5/112' })

    await escape()
    expect((document.activeElement as HTMLElement).dataset.key).toBe('live/5/112')
    await escape()
    expect((document.activeElement as HTMLElement).dataset.key).toBe('paper-5')
    await escape()
    expect((document.activeElement as HTMLElement).dataset.key).toBe('game-old')
    await escape()
    expect(router.currentRoute.value.path).toBe('/papers')
  })

  it('leaves Escape to an open dialog', async () => {
    const { router } = await open('/papers/past/old')
    const dialog = document.createElement('div')
    dialog.setAttribute('aria-modal', 'true')
    document.body.append(dialog)
    await escape()
    expect(router.currentRoute.value.path).toBe('/papers/past/old')
    dialog.remove()
    await escape()
    expect(router.currentRoute.value.path).toBe('/papers')
  })
})
