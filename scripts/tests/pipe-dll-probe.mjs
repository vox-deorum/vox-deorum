/**
 * Manual probe for a game DLL serving its default named pipe (no VOX_DEORUM_TCP_PORT).
 * Stop the bridge first: the game serves one client at a time.
 *
 *   node scripts/tests/pipe-dll-probe.mjs control-close <pipeName> <playerID>
 *     Connects, sends pause_player and set_production_mode in the same write and closes at
 *     once, so the game reads them and the close together. Then connects again as a new
 *     bridge and stays connected for 60 s. Expected: the game log says it dropped the
 *     queued messages from the closed connection, and that player's turn is not held.
 *
 * <pipeName> is the `gamepipe.id` value, not the full path: the DLL serves
 * \\.\pipe\tmp-app.<pipeName>, the same name `VOX_DEORUM_PIPE_NAME` selects.
 */
import net from 'node:net';

const delimiter = '!@#$%^!';
const [mode, pipeName, extra] = process.argv.slice(2);
if (mode !== 'control-close' || !pipeName) {
  console.error('Usage: pipe-dll-probe.mjs control-close <pipeName> <playerID>');
  process.exit(2);
}
const pipePath = `\\\\.\\pipe\\tmp-app.${pipeName}`;

/** Frame a list of messages for one write. */
function frames(...messages) {
  return messages.map((message) => JSON.stringify(message) + delimiter).join('');
}

/** Open the pipe and collect every frame it receives until it closes or the caller stops. */
function open(firstWrite) {
  const socket = net.createConnection({ path: pipePath });
  const received = [];
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('connect', () => {
    if (firstWrite) socket.write(firstWrite);
  });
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
  socket.on('error', (error) => console.error(`Pipe error: ${error.message}`));
  return { socket, received, closed };
}

/** Wait the given number of milliseconds. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const playerID = Number(extra);
const first = open(frames(
  { type: 'pause_player', playerID },
  { type: 'set_production_mode', enabled: true }
));
first.socket.on('connect', () => first.socket.end());
await first.closed;
console.log(`First connection closed after ${JSON.stringify(first.received.map((m) => m.type))}`);

await sleep(500);
const second = open('');
await sleep(1000);
console.log(`Second connection: ${second.socket.connecting ? 'not connected' : 'connected'}`);
console.log(`Staying connected for 60 s. Player ${playerID}'s turn should not be held, and the game log should`);
console.log('show "Dropped ... queued message(s) from the closed connection" and no production mode change after the disconnect.');
await sleep(60000);
second.socket.end();
