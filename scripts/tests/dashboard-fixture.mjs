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
  await assert.rejects(services.desktopCloser(1234, run));
  assert.deepEqual(commands, []);
  try {
    if (!await services.publisherAwake()) {
      console.log('idle dashboard');
      while (!await services.publisherAwake()) await delay(100);
    }
    const [first, second] = await Promise.all([services.ensureServices(), services.ensureServices()]);
    assert.equal(first, second);
    const bridge = readFileSync(join(dir, 'bridge-service.port'), 'utf8');
    const mcp = readFileSync(join(dir, 'mcp-server.port'), 'utf8');
    assert.notEqual(bridge, '5000');
    assert.notEqual(mcp, '4000');
    assert.equal(first, 'http://127.0.0.1:' + mcp + '/mcp');
    assert.equal(JSON.parse(readFileSync(join(dir, 'mcp-server.env.json'))).BRIDGE_SERVICE_URL, 'http://127.0.0.1:' + bridge);
    const ambiguous = async () => ({ stdout: '"CivilizationV.exe","5678"\n"CivilizationV_DX11.exe","1234"' });
    await assert.rejects(services.desktopCloser(null, ambiguous));
    const stuck = await services.desktopCloser(1234, ambiguous);
    await assert.rejects(stuck());
    const close = await services.desktopCloser(null, run);
    await close();
    assert.equal(running, false);
    assert.equal(commands[2], 'taskkill /PID 1234 /FI "IMAGENAME eq CivilizationV_DX11.exe"');
    const restored = new Promise(resolve => services.serviceEvents.once('ready', resolve));
    await fetch('http://127.0.0.1:' + bridge + '/exit').catch(() => {});
    await restored;
    assert.equal(await services.ensureServices(), first);
    console.log('ready dashboard');
    while (!existsSync(join(dir, 'vox-finish'))) await delay(50);

  } finally {
    await services.stopServices();
  }
}
