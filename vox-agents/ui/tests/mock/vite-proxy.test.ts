import { describe, expect, it } from 'vitest'
import { apiProxy } from '../../vite-proxy.js'

describe('vite dev server proxy', () => {
  it('disables API forwarding in a Sloth trial even when WEBUI_PORT is set', () => {
    expect(apiProxy({ SLOTH_TEST_SERVER: '1', WEBUI_PORT: '5555' })).toBeUndefined()
  })

  it('forwards /api to the default dashboard port for developers', () => {
    expect(apiProxy({})).toEqual({
      '/api': {
        target: 'http://127.0.0.1:5555',
        changeOrigin: true,
      },
    })
  })

  it('forwards /api to WEBUI_PORT when a developer sets it', () => {
    expect(apiProxy({ WEBUI_PORT: '5557' })).toEqual({
      '/api': {
        target: 'http://127.0.0.1:5557',
        changeOrigin: true,
      },
    })
  })
})
