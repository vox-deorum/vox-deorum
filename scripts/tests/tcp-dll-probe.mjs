/**
 * Manual probe for a game DLL listening on loopback TCP (VOX_DEORUM_TCP_PORT). Stop the
 * bridge first: the game serves one client at a time.
 *
 *   node scripts/tests/tcp-dll-probe.mjs control-close <port> <instance> <playerID>
 *     Pairs, sends pause_player and set_production_mode in the same write as the hello and
 *     closes at once, so the game reads them and the close together. Then pairs again as a
 *     new bridge and stays connected for 60 s. Expected: the game log says it dropped the
 *     queued messages from the closed connection, and that player's turn is not held.
 *
 *   node scripts/tests/tcp-dll-probe.mjs burst <port> <instance> [slowMs]
 *     Pairs and sends 101 read-only lua_execute requests in one write, then only reads.
 *     With slowMs, waits that long before reading. Expected: connection_ready first, then
 *     all 101 lua_response replies in order. Game events in between are ignored. The game
 *     log should show "Reached max messages per iteration limit, complete frames still
 *     buffered" for this connection.
 */
import net from 'node:net';

const delimiter = '!@#$%^!';
const [mode, portText, instance, extra] = process.argv.slice(2);
const port = Number(portText);
if (!['control-close', 'burst'].includes(mode) || !Number.isInteger(port) || !instance) {
  console.error('Usage: tcp-dll-probe.mjs control-close <port> <instance> <playerID> | burst <port> <instance> [slowMs]');
  process.exit(2);
}

/** Frame a list of messages for one write. */
function frames(...messages) {
  return messages.map((message) => JSON.stringify(message) + delimiter).join('');
}

/** Open a connection and collect every frame it receives until it closes or the caller stops. */
function open(firstWrite, { paused = false } = {}) {
  const socket = net.createConnection(port, '127.0.0.1');
  const received = [];
  let buffer = '';
  socket.setEncoding('utf8');
  if (paused) socket.pause();
  socket.on('connect', () => socket.write(firstWrite));
  socket.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf(delimiter)) !== -1) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + delimiter.length);
      if (raw.trim()) received.push(JSON.parse(raw));
    }
  });
  const closed = new Promise((resolve) => socket.on('close', resolve));
  socket.on('error', (error) => console.error(`Socket error: ${error.message}`));
  return { socket, received, closed };
}

/** Wait the given number of milliseconds. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const hello = { type: 'connection_hello', instance };

if (mode === 'control-close') {
  const playerID = Number(extra);
  const first = open(frames(
    hello,
    { type: 'pause_player', playerID },
    { type: 'set_production_mode', enabled: true }
  ));
  first.socket.on('connect', () => first.socket.end());
  await first.closed;
  console.log(`First connection closed after ${JSON.stringify(first.received.map((m) => m.type))}`);

  await sleep(500);
  const second = open(frames(hello));
  await sleep(1000);
  console.log(`Second connection: ${JSON.stringify(second.received[0] ?? 'no reply')}`);
  console.log(`Staying connected for 60 s. Player ${playerID}'s turn should not be held, and the game log should`);
  console.log('show "Dropped ... queued message(s) from the closed connection" and no production mode change after the disconnect.');
  await sleep(60000);
  second.socket.end();
} else {
  const count = 101;
  const slowMs = Number(extra ?? 0);
  const requests = Array.from({ length: count }, (_, i) => ({ type: 'lua_execute', id: `probe-${i}`, script: `return ${i}` }));
  const conn = open(frames(hello, ...requests), { paused: slowMs > 0 });
  if (slowMs > 0) {
    await sleep(slowMs);
    conn.socket.resume();
  }
  // The game may send events after ready, so only the probe's own replies are counted
  const probeReplies = () => conn.received.filter(
    (m) => m.type === 'lua_response' && typeof m.id === 'string' && m.id.startsWith('probe-'));
  const deadline = Date.now() + 30000;
  while (probeReplies().length < count && Date.now() < deadline) await sleep(100);
  await sleep(500); // catch any duplicate replies
  conn.socket.end();

  const first = conn.received[0];
  const replies = probeReplies();
  const inOrder = replies.every((m, i) => m.id === `probe-${i}`);
  const others = conn.received.length - 1 - replies.length;
  console.log(`First frame: ${first?.type ?? 'none'}`);
  console.log(`Replies: ${replies.length} of ${count}, in order: ${inOrder}, other frames after ready: ${others}`);
  const ok = first?.type === 'connection_ready' && replies.length === count && inOrder;
  console.log(ok ? 'PASS' : 'FAIL');
  process.exitCode = ok ? 0 : 1;
}
