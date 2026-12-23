/**
 * Returns the Vite dev server proxy map. Sloth trials set SLOTH_TEST_SERVER=1 and serve only the UI,
 * so they disable API forwarding instead of pointing /api at a live dashboard on WEBUI_PORT or 5555.
 */
export function apiProxy(env: NodeJS.ProcessEnv = process.env) {
  if (env.SLOTH_TEST_SERVER === '1') return undefined
  return {
    '/api': {
      target: `http://127.0.0.1:${parseInt(env.WEBUI_PORT || '5555')}`,
      changeOrigin: true,
    },
  }
}
