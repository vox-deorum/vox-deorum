import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

/** Start a loopback listener outside the guarded process and count every accepted socket. */
function serve() {
  let connections = 0;
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ success: true, result: { dll_connected: true } }));
  });
  server.on('connection', () => { connections++; });
  server.listen(0, '127.0.0.1', () => process.send(server.address().port));
  process.on('message', () => process.send(connections));
  process.on('disconnect', () => {
    server.close();
    server.closeAllConnections();
  });
}

if (process.argv[2] === '--serve-unowned-test-http') serve();

/** Launch the fixture and use its IPC channel to inspect and close it. */
export async function startUnownedHttpFixture(launch = callback => callback()) {
  const child = launch(() => fork(fileURLToPath(import.meta.url), ['--serve-unowned-test-http'], {
    execArgv: [], windowsHide: true,
  }));
  const exited = once(child, 'exit');
  /** Disconnect the parent channel, which tells the listener to close. */
  const close = async () => {
    if (child.connected) child.disconnect();
    await exited;
  };
  try {
    const [port] = await once(child, 'message', { signal: AbortSignal.timeout(5000) });
    return {
      port,
      url: `http://127.0.0.1:${port}`,
      /** Query the child after the attempted connections. */
      async connections() {
        child.send('count');
        const [count] = await once(child, 'message', { signal: AbortSignal.timeout(5000) });
        return count;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
