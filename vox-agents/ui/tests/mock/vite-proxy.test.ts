import { describe, expect, it } from 'vitest'
import { apiProxy } from '../../vite-proxy.js'

describe('vite dev server proxy', () => {
  it('disables forwarding in a Sloth trial even when WEBUI_PORT is set', () => {
    expect(apiProxy({ SLOTH_TEST_SERVER: '1', WEBUI_PORT: '5555' })).toBeUndefined()
  })

  it.each([[{}, 5555], [{ WEBUI_PORT: '5557' }, 5557]])('forwards the API and the newspaper to the portal with %o', (env, port) => {
    const portal = { target: `http://127.0.0.1:${port}`, changeOrigin: true }
    expect(apiProxy(env)).toEqual({ '/api': portal, '/newspaper': portal })
  })
})
