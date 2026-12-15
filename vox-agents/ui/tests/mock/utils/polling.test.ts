import { describe, expect, it, vi } from 'vitest'
import { shareInFlight } from '@/utils/polling'
import { deferred } from '../../helpers/async.js'

describe('shareInFlight', () => {
  it('shares one pending request and starts a new one after it resolves', async () => {
    const first = deferred<void>()
    const run = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(undefined)
    const fetch = shareInFlight(run)

    const pending = fetch()
    expect(fetch()).toBe(pending)
    expect(fetch.current()).toBe(pending)

    first.resolve()
    await pending
    expect(fetch.current()).toBeNull()

    await expect(fetch()).resolves.toBeUndefined()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('shows every sharing caller the rejection and retries after failure', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(undefined)
    const fetch = shareInFlight(run)

    const first = fetch()
    expect(fetch()).toBe(first)
    await expect(first).rejects.toThrow('down')
    expect(fetch.current()).toBeNull()

    await expect(fetch()).resolves.toBeUndefined()
    expect(run).toHaveBeenCalledTimes(2)
  })
})
