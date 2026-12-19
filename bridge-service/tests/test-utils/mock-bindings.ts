import { randomUUID } from 'node:crypto';

/** Keep mock listeners and IPC names separate from any inherited live configuration. */
export function configureMockBindings(): void {
  const id = randomUUID();
  process.env.HOST = '127.0.0.1';
  process.env.PORT = '0';
  process.env.gamepipe_ID = `vox-deorum-bridge-test-${id}`;
  process.env.EVENTPIPE_NAME = `vox-deorum-events-test-${id}`;
  process.env.EVENTPIPE_ENABLED = 'false';
  process.env.TEST_PAUSE_MUTEX_NAME = `vox-deorum-pause-test-${id}`;
  delete process.env.VOX_DEORUM_PAUSE_MUTEX_NAME;
  delete process.env.BRIDGE_SHUTDOWN_URL_FILE;
}
