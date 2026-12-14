import { describe, expect, it, vi } from 'vitest'
import { shareInFlight } from '@/utils/polling'

/** A promise the test settles by hand. */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}

describe('shareInFlight', () => {
  it('shares one request between concurrent callers and starts a new one after it settles', async () => {
    let request = deferred()
    const run = vi.fn(() => request.promise)
    const fetch = shareInFlight(run)

    const first = fetch()
    expect(fetch()).toBe(first)
    expect(fetch.current()).toBe(first)
    expect(run).toHaveBeenCalledTimes(1)

    request.resolve()
    await first
    expect(fetch.current()).toBeNull()

    request = deferred()
    const second = fetch()
    expect(second).not.toBe(first)
    expect(run).toHaveBeenCalledTimes(2)
    request.resolve()
    await second
  })

  it('clears the slot when the request rejects', async () => {
    const fetch = shareInFlight(() => Promise.reject(new Error('down')))
    await expect(fetch()).rejects.toThrow('down')
    expect(fetch.current()).toBeNull()
  })
})
