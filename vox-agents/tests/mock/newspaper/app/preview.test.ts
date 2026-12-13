import { expect, it, vi } from 'vitest';
import { createNewspaperPreview } from '../../../../src/newspaper/cli/preview.js';

vi.mock('vite', async importOriginal => {
  const vite = await importOriginal<typeof import('vite')>();
  return {
    ...vite,
    /** Serve the fixture without starting a compiler for client modules this test never requests. */
    createServer: (options: Parameters<typeof vite.createServer>[0]) => vite.createServer({
      ...options,
      configLoader: 'native',
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { ...options?.server, preTransformRequests: false },
    }),
  };
});

it('should serve the source reader at the root, stylesheet and replay API', async () => {
  const host = await createNewspaperPreview({ port: 0 });
  try {
    const [reader, root, oldPreview, styles, replay, missing] = await Promise.all([
      fetch(`${host.url}/index.html`),
      fetch(`${host.url}/?fixture=endless-scroll-ordinary`),
      fetch(`${host.url}/preview.html?fixture=endless-scroll-ordinary`),
      fetch(`${host.url}/assets/fonts.css`),
      fetch(`${host.url}/api/newspaper/replay`),
      fetch(`${host.url}/api/newspaper/replay/unsupported`),
    ]);
    expect(reader.status).toBe(200);
    expect(root.status).toBe(200);
    expect(await root.text()).toBe(await reader.text());
    expect(oldPreview.status).toBe(404);
    expect(styles.status).toBe(200);
    expect(styles.headers.get('content-type')).toContain('text/css');
    expect(replay.status).toBe(409);
    expect(missing.status).toBe(404);
    for (const reply of [replay, missing]) expect(await reply.json()).toMatchObject({ error: expect.any(String) });
  } finally { await host.close(); }
});
