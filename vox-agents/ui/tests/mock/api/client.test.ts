import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// One transport fake backs both the sse.js POST and the EventSource GET streams, so
// each test can inspect the URL/options, drive events and check cleanup.
const { FakeTransport, transportInstances } = vi.hoisted(() => {
  const instances: any[] = []
  class FakeTransport {
    options: any
    listeners: Record<string, ((event: any) => void)[]> = {}
    streamed = false
    closed = false
    constructor(public url: string, options?: any) {
      this.options = options
      instances.push(this)
    }
    addEventListener(event: string, listener: (event: any) => void) {
      ;(this.listeners[event] ||= []).push(listener)
    }
    stream() {
      this.streamed = true
    }
    close() {
      this.closed = true
    }
    emit(event: string, data?: any) {
      for (const listener of this.listeners[event] || []) listener({ data })
    }
  }
  return { FakeTransport, transportInstances: instances }
})

vi.mock('sse.js', () => ({ SSE: FakeTransport }))

import { api, ModelDiscoveryError } from '@/api/client'

/** Install a fetch stub and return it for request assertions. */
function mockFetch(impl: (url: string, options?: RequestInit) => Promise<Response> | Response) {
  const fetchFn = vi.fn(impl as any)
  vi.stubGlobal('fetch', fetchFn)
  return fetchFn
}

/** Build a real Response so the client reads the same body shape it sees in a browser. */
function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
}

/** Read the most recent stream the client opened. */
function lastStream(): any {
  return transportInstances[transportInstances.length - 1]
}

beforeEach(() => {
  transportInstances.length = 0
  vi.stubGlobal('EventSource', FakeTransport as any)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ApiClient REST methods', () => {
  it('GETs health from the same origin', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ service: 'vox-agents-webui' }))
    await expect(api.getHealth()).resolves.toEqual({ service: 'vox-agents-webui' })
    expect(fetchFn).toHaveBeenCalledWith('/api/health', undefined)
  })

  it('POSTs startSession with the selected config and game mode', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ success: true }))
    const config = { type: 'strategist', model: 'openrouter/sonnet' }
    await api.startSession(config as never, 'start')
    const [url, options] = fetchFn.mock.calls[0]! as [string, any]
    expect(url).toBe('/api/session/start')
    expect(options.method).toBe('POST')
    expect(options.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(options.body)).toEqual({ config, gameMode: 'start' })
    await api.startSession(config as never, 'wait', 'join')
    expect(JSON.parse((fetchFn.mock.calls[1] as unknown as [string, any])[1].body)).toEqual({ config, gameMode: 'wait', openGame: 'join' })
  })

  it('keeps the whole answer of a refused request beside its message', async () => {
    const answer = { error: 'It is open.', reason: 'open' }
    mockFetch(() => new Response(JSON.stringify(answer), { status: 409 }))
    await expect(api.startSession({} as never, 'start')).rejects.toMatchObject({ message: answer.error, body: answer })
  })

  it('DELETEs a session config at the encoded filename', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ success: true }))
    await api.deleteSessionConfig('draft game #2.json')
    const [url, options] = fetchFn.mock.calls[0]! as [string, any]
    expect(url).toBe('/api/session/config/draft%20game%20%232.json')
    expect(options.method).toBe('DELETE')
  })

  it('requests database traces with the encoded filename and paging parameters', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ traces: [] }))
    await api.getDatabaseTraces('sessions/game #7.db', 50, 10)
    const [url] = fetchFn.mock.calls[0]! as [string]
    const parsed = new URL(url, 'http://dashboard.test')
    expect(parsed.pathname).toBe('/api/telemetry/db/sessions%2Fgame%20%237.db/traces')
    expect(parsed.searchParams.get('limit')).toBe('50')
    expect(parsed.searchParams.get('offset')).toBe('10')
  })

  it('POSTs the newspaper display request and returns the game acknowledgement', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ success: true, issueId: 'issue-17', key: 'cached-key' }))
    await expect(api.showNewspaper()).resolves.toEqual({ success: true, issueId: 'issue-17', key: 'cached-key' })
    const [url, options] = fetchFn.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('/api/debug/newspaper/show')
    expect(options.method).toBe('POST')
  })

  it('surfaces a JSON error detail and falls back to raw text', async () => {
    mockFetch(() => jsonResponse({ error: 'telemetry database is missing' }, { status: 404, statusText: 'Not Found' }))
    await expect(api.getHealth()).rejects.toThrow('telemetry database is missing')

    mockFetch(() => new Response('upstream unavailable', { status: 502, statusText: 'Bad Gateway' }))
    await expect(api.getHealth()).rejects.toThrow('upstream unavailable')
  })

  it('posts provider credentials for model discovery', async () => {
    const fetchFn = mockFetch(() => jsonResponse({
      provider: 'openrouter',
      models: [{ id: 'openrouter/model', name: 'model' }],
    }))
    await api.discoverModels('openrouter', { OPENROUTER_API_KEY: 'secret' })

    const [url, options] = fetchFn.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('/api/config/models')
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body as string)).toEqual({
      provider: 'openrouter',
      credentials: { OPENROUTER_API_KEY: 'secret' },
    })
  })

  it('turns discovery failures into typed errors for auth and offline causes', async () => {
    mockFetch(() => jsonResponse({ error: 'API key rejected', kind: 'auth' }, { status: 401, statusText: 'Unauthorized' }))
    const authError = await api.discoverModels('openrouter', { OPENROUTER_API_KEY: 'wrong' }).catch((caught) => caught)
    expect(authError).toBeInstanceOf(ModelDiscoveryError)
    expect(authError).toMatchObject({ message: 'API key rejected', kind: 'auth' })

    mockFetch(() => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5555')))
    const offlineError = await api.discoverModels('openrouter', {}).catch((caught) => caught)
    expect(offlineError).toBeInstanceOf(ModelDiscoveryError)
    expect(offlineError).toMatchObject({ message: 'connect ECONNREFUSED 127.0.0.1:5555', kind: 'network' })
  })
})

describe('ApiClient uploadDatabase', () => {
  it('posts the database file as multipart and reports the server rejection', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ error: 'file too big' }, { status: 413, statusText: 'Payload Too Large' }))
    const file = new File(['sqlite bytes'], 'game-3.db', { type: 'application/vnd.sqlite3' })

    await expect(api.uploadDatabase(file)).rejects.toThrow('file too big')

    const [url, options] = fetchFn.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('/api/telemetry/upload')
    expect(options.method).toBe('POST')
    expect(options.body).toBeInstanceOf(FormData)
    const uploaded = (options.body as FormData).get('database') as File
    expect(uploaded.name).toBe('game-3.db')
  })
})

describe('ApiClient SSE streams', () => {
  it('streamLogs delivers decoded entries and heartbeats, then replaces the previous stream', () => {
    const onMessage = vi.fn()
    const onHeartbeat = vi.fn()
    api.streamLogs(onMessage, undefined, onHeartbeat)

    const first = lastStream()
    expect(first.url).toBe('/api/logs/stream')

    first.emit('log', JSON.stringify({ message: 'worker started', level: 'info', source: 'agents', turn: 42 }))
    expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'worker started', level: 'info', params: { turn: 42 } }))

    first.emit('heartbeat')
    expect(onHeartbeat).toHaveBeenCalledTimes(1)

    const cleanup = api.streamLogs(onMessage, undefined, onHeartbeat)
    const second = lastStream()
    expect(first.closed).toBe(true)
    expect(second.closed).toBe(false)

    second.emit('log', JSON.stringify({ message: 'replacement entry', level: 'debug' }))
    expect(onMessage).toHaveBeenCalledTimes(2)

    cleanup()
    expect(second.closed).toBe(true)
  })

  it('streamSessionSpans skips a malformed batch and keeps delivering later ones', () => {
    const onMessage = vi.fn()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const cleanup = api.streamSessionSpans('game 1', onMessage)

    const source = lastStream()
    expect(source.url).toBe('/api/telemetry/sessions/game%201/stream')

    source.emit('span', 'not-json')
    expect(onMessage).not.toHaveBeenCalled()

    const spans = [{ spanId: 's1', name: 'turn' }]
    source.emit('span', JSON.stringify(spans))
    expect(onMessage).toHaveBeenCalledWith(spans)

    cleanup()
    expect(source.closed).toBe(true)
  })

  it('streamAgentMessage POSTs the request and relays chunks and the terminal payload', () => {
    const onMessage = vi.fn()
    const onDone = vi.fn()
    const cleanup = api.streamAgentMessage(
      { chatId: 'chat 7', message: 'Propose peace' } as never,
      onMessage,
      vi.fn(),
      onDone,
    )

    const sse = lastStream()
    expect(sse.url).toBe('/api/agents/message')
    expect(sse.options.method).toBe('POST')
    expect(JSON.parse(sse.options.payload)).toEqual({ chatId: 'chat 7', message: 'Propose peace' })
    expect(sse.streamed).toBe(true)

    const chunk = { type: 'text-delta', id: 'part-1', text: 'Peace ' }
    sse.emit('message', JSON.stringify(chunk))
    expect(onMessage).toHaveBeenCalledWith(chunk)

    const done = { sessionId: 'chat 7', messageCount: 4, deals: [] }
    sse.emit('done', JSON.stringify(done))
    expect(onDone).toHaveBeenCalledWith(done)

    cleanup()
    expect(sse.closed).toBe(true)
  })

  it('passes the committed proposal row to onConnected', () => {
    const onConnected = vi.fn()
    api.streamAgentMessage(
      { kind: 'deal', chatId: 'chat-4', deal: {} } as never,
      vi.fn(),
      vi.fn(),
      vi.fn(),
      onConnected,
    )

    const row = { ID: 7, MessageType: 'deal-proposal', Payload: { Deal: {} } }
    lastStream().emit('connected', JSON.stringify({ sessionId: 'chat-4', deal: row }))

    expect(onConnected).toHaveBeenCalledTimes(1)
    expect(onConnected.mock.calls[0]![0]).toEqual({ sessionId: 'chat-4', deal: row })
  })

  it('reports an unreadable terminal event as a committed failure', () => {
    // Each invalid payload gets a fresh stream so the one-failure guard cannot hide which shape was rejected.
    const run = (payload: string) => {
      const onError = vi.fn()
      const onDone = vi.fn()
      const cleanup = api.streamAgentMessage(
        { chatId: 'chat-1', message: 'hi' } as never,
        vi.fn(),
        onError,
        onDone,
      )
      lastStream().emit('done', payload)
      cleanup()
      return { onError, onDone }
    }

    const invalidJson = run('not-json')
    const invalidShape = run(JSON.stringify({ sessionId: 'chat-1', deals: [] }))

    for (const { onError, onDone } of [invalidJson, invalidShape]) {
      expect(onDone).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledTimes(1)
      expect(onError).toHaveBeenCalledWith(expect.any(String), 'committed')
    }
  })

  it('surfaces a non-2xx pre-stream rejection once as uncommitted', () => {
    const onError = vi.fn()
    api.streamAgentMessage({ chatId: 'chat-1', message: 'hi' } as never, vi.fn(), onError, vi.fn())
    const errorListeners = lastStream().listeners['error'] || []

    // A non-2xx POST carries `responseCode` and the route's JSON rejection, and may be
    // delivered twice. Nothing was written, so the caller can restore the input and retry.
    const event = { data: JSON.stringify({ error: 'The live game turn is not available yet.' }), responseCode: 503 }
    for (const listener of errorListeners) listener(event)
    for (const listener of errorListeners) listener(event)

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('The live game turn is not available yet.', 'uncommitted')
  })

  it('flags a post-stream failure as committed', () => {
    const onError = vi.fn()
    api.streamAgentMessage({ chatId: 'chat-1', message: 'hi' } as never, vi.fn(), onError, vi.fn())

    // No response code means the stream had already opened, so the caller's message may
    // be on the record and resending blindly could duplicate it.
    lastStream().emit('error', JSON.stringify({ message: 'Failed to execute agent: provider timeout' }))

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('Failed to execute agent: provider timeout', 'committed')
  })
})
