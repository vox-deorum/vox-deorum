/** Tests for the loopback policy shared by the portal server and sensitive routes. */

import { describe, expect, it } from 'vitest';
import {
  isAllowedPortalRequest,
  isAllowedLoopbackOrigin,
  isLoopbackHostname,
} from '../../../src/web/loopback.js';

describe('loopback origin policy', () => {
  it.each([
    ['localhost', true],
    ['127.0.0.1', true],
    ['::1', true],
    ['[::1]', true],
    ['portal.test', false],
  ])('should recognize %s as a loopback hostname only when appropriate', (hostname, expected) => {
    expect(isLoopbackHostname(hostname)).toBe(expected);
  });

  it.each([
    [undefined, true],
    ['http://localhost:5173', true],
    ['https://127.0.0.1:3000', true],
    ['http://[::1]:4173', true],
    ['https://attacker.test', false],
    ['not an origin', false],
    ['http://localhost:5173/path', false],
  ])('should allow only canonical loopback browser origins', (origin, expected) => {
    expect(isAllowedLoopbackOrigin(origin)).toBe(expected);
  });

  it('should require a loopback request hostname even when Origin is absent', () => {
    expect(isAllowedPortalRequest('127.0.0.1', undefined)).toBe(true);
    expect(isAllowedPortalRequest('portal.test', undefined)).toBe(false);
  });

  it('should allow a loopback portal origin on another port', () => {
    expect(isAllowedPortalRequest('127.0.0.1', 'http://localhost:5173')).toBe(true);
  });
});
