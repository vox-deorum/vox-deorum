import { expect, it } from 'vitest';
import { createNewspaperPreview } from '../../../../src/newspaper/cli/preview.js';

it('should serve the source reader alias, stylesheet and replay API', async () => {
  const host = await createNewspaperPreview({ port: 0 });
  try {
    const [reader, alias, styles, replay, missing] = await Promise.all([
      fetch(`${host.url}/index.html`),
      fetch(`${host.url}/preview.html?fixture=endless-scroll-ordinary`),
      fetch(`${host.url}/assets/fonts.css`),
      fetch(`${host.url}/api/newspaper/replay`),
      fetch(`${host.url}/api/newspaper/replay/unsupported`),
    ]);
    expect(reader.status).toBe(200);
    expect(alias.status).toBe(200);
    expect(await alias.text()).toBe(await reader.text());
    expect(styles.status).toBe(200);
    expect(styles.headers.get('content-type')).toContain('text/css');
    expect(replay.status).toBe(409);
    expect(missing.status).toBe(404);
    for (const reply of [replay, missing]) expect(await reply.json()).toMatchObject({ error: expect.any(String) });
  } finally { await host.close(); }
});
