import { describe, expect, it } from 'vitest';
import { eventPipePath } from '../../../src/bridge/protocol.js';

describe('eventPipePath', () => {
  it('matches where the bridge node-ipc server listens on each platform', () => {
    expect(eventPipePath('vox-deorum-events', 'win32')).toBe('\\\\.\\pipe\\tmp-app.vox-deorum-events');
    expect(eventPipePath('vox-deorum-events', 'linux')).toBe('/tmp/app.vox-deorum-events');
  });
});
