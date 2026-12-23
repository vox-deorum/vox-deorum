/** Exercise Windows launcher ownership without game files or a browser. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

{
  process.env.VD_LAUNCH_MODE = 'webui';
  const dir = process.env.VD_TEST_RUN_DIR;
  const services = await import('../runtime/services.js');
  services.dashboardBound('http://127.0.0.1:5555');
  // Simulate tasklist and taskkill only. No test ever invokes a desktop command.
  let running = true;
  const commands = [];
  const run = async command => {
    commands.push(command);
    if (command.startsWith('taskkill')) running = false;
    return { stdout: '"Image Name","PID"\n' + (running ? '"CivilizationV_DX11.exe","1234"' : '') };
  };
  await assert.rejects(services.desktopCloser(1234, run), Error, 'desktopCloser refuses before a desktop claim');
  assert.deepEqual(commands, []);
  try {
    assert.equal(await services.publisherAwake(), false, 'dashboard starts idle');
    console.log('idle dashboard');
    while (!await services.publisherAwake()) await delay(100);
    const [first, second] = await Promise.all([services.ensureServices(), services.ensureServices()]);
    assert.equal(first, second, 'concurrent ensureServices shares one launch');
    const bridge = readFileSync(join(dir, 'bridge-service.port'), 'utf8');
    const mcp = readFileSync(join(dir, 'mcp-server.port'), 'utf8');
    assert.notEqual(bridge, '5000', 'Bridge avoids the busy default port');
    assert.notEqual(mcp, '4000', 'MCP avoids the busy default port');
    assert.equal(first, 'http://127.0.0.1:' + mcp + '/mcp');
    assert.equal(JSON.parse(readFileSync(join(dir, 'mcp-server.env.json'))).BRIDGE_SERVICE_URL, 'http://127.0.0.1:' + bridge);
    const ambiguous = async () => ({ stdout: '"CivilizationV.exe","5678"\n"CivilizationV_DX11.exe","1234"' });
    await assert.rejects(services.desktopCloser(null, ambiguous), Error, 'ambiguous desktop game is refused');
    const stuck = await services.desktopCloser(1234, ambiguous);
    // Compress the ten retry delays; every attempt and the rejection still run.
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, ms, ...args) => realSetTimeout(callback, Math.min(ms, 1), ...args);
    try {
      await assert.rejects(stuck(), Error, 'desktop game that stays open is reported');
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    const close = await services.desktopCloser(null, run);
    await close();
    assert.deepEqual(commands.filter(command => command.startsWith('taskkill')),
      ['taskkill /PID 1234 /FI "IMAGENAME eq CivilizationV_DX11.exe"']);
    const bridgeUrl = 'http://127.0.0.1:' + bridge;
    const before = await (await fetch(bridgeUrl)).text();
    const restored = new Promise(resolve => services.serviceEvents.once('ready', resolve));
    await fetch(bridgeUrl + '/exit').catch(() => {});
    await restored;
    assert.notEqual(await (await fetch(bridgeUrl)).text(), before, 'Bridge restarted as a new process');
    assert.equal(await services.ensureServices(), first);
    console.log('ready dashboard');
    while (!existsSync(join(dir, 'vox-finish'))) await delay(50);

  } finally {
    await services.stopServices();
  }
}
