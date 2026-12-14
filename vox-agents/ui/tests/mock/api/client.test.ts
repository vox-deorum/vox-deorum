import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Capture every SSE instance constructed by the client so tests can drive its events
// and assert the constructor args (url + options). Defined via vi.hoisted so the
// (hoisted) vi.mock factory below can reference them.
const { FakeSSE, sseInstances } = vi.hoisted(() => {
  const instances: any[] = []
  class FakeSSE {
    url: string
    options: any
    listeners: Record<string, ((e: any) => void)[]> = {}
    streamed = false
    closed = false
    onerror: ((e: any) => void) | null = null
    constructor(url: string, options: any) {
      this.url = url
      this.options = options
      instances.push(this)
    }
    addEventListener(event: string, cb: (e: any) => void) {
      ;(this.listeners[event] ||= []).push(cb)
    }
    stream() {
      this.streamed = true
    }
    close() {
      this.closed = true
    }
    emit(event: string, data?: any) {
      for (const cb of this.listeners[event] || []) cb({ data })
    }
  }
  return { FakeSSE, sseInstances: instances }
})

vi.mock('sse.js', () => ({ SSE: FakeSSE }))

// Likewise capture EventSource instances for the SSE GET streams.
const esInstances: FakeEventSource[] = []

class FakeEventSource {
  url: string
  listeners: Record<string, ((e: any) => void)[]> = {}
  onmessage: ((e: any) => void) | null = null
  onerror: ((e: any) => void) | null = null
  closed = false
  constructor(url: string) {
    this.url = url
    esInstances.push(this)
  }
  addEventListener(event: string, cb: (e: any) => void) {
    ;(this.listeners[event] ||= []).push(cb)
  }
  close() {
    this.closed = true
  }
  emit(event: string, data?: any) {
    for (const cb of this.listeners[event] || []) cb({ data })
  }
}

import { api, ModelDiscoveryError } from '@/api/client'

function mockFetch(impl: (url: string, options?: RequestInit) => Promise<Response> | Response) {
  const fn = vi.fn(impl as any)
  vi.stubGlobal('fetch', fn)
  return fn
}

/** A minimal ok/error Response stand-in. */
function jsonResponse(body: unknown, ok = true, statusText = 'OK'): Response {
  return {
    ok,
    statusText,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response
}

beforeEach(() => {
  sseInstances.length = 0
  esInstances.length = 0
  vi.stubGlobal('EventSource', FakeEventSource as any)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ApiClient REST methods', () => {
  it('GETs health from the same origin', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ service: 'vox-agents-webui' }))
    const res = await api.getHealth()
    expect(res).toEqual({ service: 'vox-agents-webui' })
    expect(fetchFn).toHaveBeenCalledWith('/api/health', undefined)
  })

  it('POSTs startSession with a JSON body and content-type', async () => {
    const fetchFn = mockFetch(() => jsonResponse({}))
    await api.startSession({ type: 'strategist' } as never, 'start')
    const [url, options] = fetchFn.mock.calls[0]! as [string, any]
    expect(url).toBe('/api/session/start')
    expect(options.method).toBe('POST')
    expect(options.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(options.body)).toEqual({ config: { type: 'strategist' }, gameMode: 'start' })
  })

  it('DELETEs a session config with an encoded filename', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ success: true }))
    await api.deleteSessionConfig('my config.json')
    const [url, options] = fetchFn.mock.calls[0]! as [string, any]
    expect(url).toBe('/api/session/config/my%20config.json')
    expect(options.method).toBe('DELETE')
  })

  it('builds the traces URL with limit/offset query params', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ traces: [] }))
    await api.getDatabaseTraces('telemetry/game.db', 50, 10)
    const [url] = fetchFn.mock.calls[0]! as [string]
    expect(url).toContain('/api/telemetry/db/telemetry%2Fgame.db/traces?')
    expect(url).toContain('limit=50')
    expect(url).toContain('offset=10')
  })

  it('POSTs the newspaper display request and returns the game acknowledgement', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ success: true, issueId: 'issue-17', key: 'cached-key' }))
    await expect(api.showNewspaper()).resolves.toEqual({
      success: true,
      issueId: 'issue-17',
      key: 'cached-key',
    })
    const [url, options] = fetchFn.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('/api/debug/newspaper/show')
    expect(options.method).toBe('POST')
  })

  it('maps a JSON error body to its error message', async () => {
    mockFetch(() => jsonResponse({ error: 'boom from server' }, false, 'Bad Request'))
    await expect(api.getHealth()).rejects.toThrow('boom from server')
  })

  it('falls back to raw text when the error body is not JSON', async () => {
    mockFetch(
      () =>
        ({
          ok: false,
          statusText: 'Server Error',
          json: async () => ({}),
          text: async () => 'plain text failure',
        }) as Response,
    )
    await expect(api.getHealth()).rejects.toThrow('plain text failure')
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

  it('preserves the discovery error category from the server', async () => {
    mockFetch(() => jsonResponse({ error: 'check the key', kind: 'auth' }, false, 'Unauthorized'))

    const error = await api.discoverModels('openrouter', {}).catch(caught => caught)
    expect(error).toBeInstanceOf(ModelDiscoveryError)
    expect(error).toMatchObject({ message: 'check the key', kind: 'auth' })
  })

  it('categorizes a failed discovery fetch as a network error', async () => {
    mockFetch(() => Promise.reject(new Error('offline')))

    const error = await api.discoverModels('openrouter', {}).catch(caught => caught)
    expect(error).toBeInstanceOf(ModelDiscoveryError)
    expect(error).toMatchObject({ message: 'offline', kind: 'network' })
  })
})

describe('ApiClient uploadDatabase', () => {
  it('throws the mapped error on a failed upload', async () => {
    mockFetch(
      () =>
        ({
          ok: false,
          statusText: 'Too Large',
          json: async () => ({}),
          text: async () => JSON.stringify({ error: 'file too big' }),
        }) as Response,
    )
    const file = { name: 'x.db' } as File
    await expect(api.uploadDatabase(file)).rejects.toThrow('file too big')
  })
})

describe('ApiClient SSE streams', () => {
  it('streamLogs opens an EventSource and parses log events', () => {
    const onMessage = vi.fn()
    const onHeartbeat = vi.fn()
    const cleanup = api.streamLogs(onMessage, undefined, onHeartbeat)

    expect(esInstances).toHaveLength(1)
    expect(esInstances[0]!.url).toBe('/api/logs/stream')

    esInstances[0]!.emit('log', JSON.stringify({ message: 'hello', level: 'info' }))
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(onMessage.mock.calls[0]![0]).toMatchObject({ message: 'hello' })

    esInstances[0]!.emit('heartbeat')
    expect(onHeartbeat).toHaveBeenCalled()

    cleanup()
    expect(esInstances[0]!.closed).toBe(true)
  })

  it('streamSessionSpans delivers span batches, reports bad data to the console and closes', () => {
    const onMessage = vi.fn()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const cleanup = api.streamSessionSpans('game 1', onMessage)

    expect(esInstances).toHaveLength(1)
    expect(esInstances[0]!.url).toBe('/api/telemetry/sessions/game%201/stream')

    const spans = [{ spanId: 's1', name: 'turn' }]
    esInstances[0]!.emit('span', JSON.stringify(spans))
    expect(onMessage).toHaveBeenCalledWith(spans)

    esInstances[0]!.emit('span', 'not-json')
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(consoleError).toHaveBeenCalledWith('Failed to parse span data:', expect.any(SyntaxError))

    cleanup()
    expect(esInstances[0]!.closed).toBe(true)
  })

  it('replaces an existing logs connection when called again', () => {
    api.streamLogs(vi.fn())
    api.streamLogs(vi.fn())
    expect(esInstances).toHaveLength(2)
    // The first connection is closed when the second replaces it.
    expect(esInstances[0]!.closed).toBe(true)
    expect(esInstances[1]!.closed).toBe(false)
  })

  it('streamAgentMessage POSTs via SSE and dispatches message/done/error', () => {
    const onMessage = vi.fn()
    const onError = vi.fn()
    const onDone = vi.fn()
    const cleanup = api.streamAgentMessage(
      { chatId: 'c1', message: 'hi' } as never,
      onMessage,
      onError,
      onDone,
    )

    expect(sseInstances).toHaveLength(1)
    const sse = sseInstances[0]
    expect(sse.url).toBe('/api/agents/message')
    expect(sse.options.method).toBe('POST')
    expect(JSON.parse(sse.options.payload)).toEqual({ chatId: 'c1', message: 'hi' })
    expect(sse.streamed).toBe(true)

    sse.emit('message', JSON.stringify({ type: 'text-delta', text: 'hi' }))
    expect(onMessage).toHaveBeenCalledWith({ type: 'text-delta', text: 'hi' })

    sse.emit('done', JSON.stringify({ sessionId: 'c1', messageCount: 2, deals: [] }))
    expect(onDone).toHaveBeenCalled()

    // A bare 'error' event (no responseCode) lands after the stream opened → the message may be committed.
    sse.emit('error', JSON.stringify('server failed'))
    expect(onError).toHaveBeenCalledWith(JSON.stringify('server failed'), 'committed')

    cleanup()
    expect(sse.closed).toBe(true)
  })

  it('dispatches the post-commit `connected` event (carrying the committed deal row) to onConnected', () => {
    const onConnected = vi.fn()
    api.streamAgentMessage(
      { kind: 'deal', chatId: 'c1', deal: {} } as never,
      vi.fn(),
      vi.fn(),
      vi.fn(),
      onConnected,
    )
    const sse = sseInstances[0]

    const row = { ID: 7, MessageType: 'deal-proposal', Payload: { Deal: {} } }
    sse.emit('connected', JSON.stringify({ sessionId: 'c1', deal: row }))

    expect(onConnected).toHaveBeenCalledTimes(1)
    expect(onConnected.mock.calls[0]![0]).toEqual({ sessionId: 'c1', deal: row })
  })

  it.each(['not-json', '{}', 'null', '[]'])(
    'reports malformed terminal event %s as a committed stream failure',
    (payload) => {
      const onError = vi.fn()
      const onDone = vi.fn()
      api.streamAgentMessage({ chatId: 'c1', message: 'hi' } as never, vi.fn(), onError, onDone)
      const sse = sseInstances[0]

      sse.emit('done', payload)

      expect(onDone).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledTimes(1)
      expect(onError).toHaveBeenCalledWith('The terminal response from the server was invalid.', 'committed')
    },
  )

  it('surfaces a non-2xx pre-stream rejection once, uncommitted, with the route’s JSON error message', () => {
    const onError = vi.fn()
    api.streamAgentMessage({ chatId: 'c1', message: 'hi' } as never, vi.fn(), onError, vi.fn())
    const sse = sseInstances[0]

    // sse.js dispatches ONE failure (the same CustomEvent) to BOTH `onerror` and the 'error' listener;
    // for a non-2xx POST it carries `responseCode = xhr.status` and the body is the route's JSON
    // `{ error }` rejection (e.g. the 503 live-turn guard). The client must surface it exactly once,
    // with the real message, flagged 'uncommitted' (nothing was written → the input can be restored).
    const event = { data: JSON.stringify({ error: 'The live game turn is not available yet.' }), responseCode: 503 }
    sse.onerror?.(event)
    for (const cb of sse.listeners['error'] || []) cb(event)

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('The live game turn is not available yet.', 'uncommitted')
  })

  it('flags a post-stream failure (no response code) as committed', () => {
    const onError = vi.fn()
    api.streamAgentMessage({ chatId: 'c1', message: 'hi' } as never, vi.fn(), onError, vi.fn())
    const sse = sseInstances[0]

    // A server-sent 'error' event or a dropped connection arrives only AFTER the stream opened and
    // carries no responseCode. The caller's message may already be committed, so this is flagged
    // 'committed' — the host keeps the message rather than restoring the input.
    sse.emit('error', JSON.stringify({ message: 'Failed to execute agent: boom' }))

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('Failed to execute agent: boom', 'committed')
  })
})
