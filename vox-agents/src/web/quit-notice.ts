/**
 * @module web/quit-notice
 *
 * Remembers that the player quit Civ V, so that the portal can ask whether to exit Vox Deorum too.
 */

import { createLogger } from '../utils/logger.js';

const logger = createLogger('QuitNotice', 'webui');
/** Browsers let a hidden tab ask only about once a minute. */
const pageGoneMs = 75_000;
let pageSeenAt = 0;
let quitAt: number | undefined;

/** Note that a page is open and return when the player quit, if they did since the last start. */
export function readPlayerQuit(): number | undefined {
  pageSeenAt = Date.now();
  return quitAt;
}

/** Forget the last quit, since the player plays again. */
export function clearPlayerQuit(): void {
  quitAt = undefined;
}

/** Note that the player quit Civ V, and open the portal when no page is there to ask them. */
export async function notePlayerQuit(portal: string): Promise<void> {
  quitAt = Date.now();
  if (quitAt - pageSeenAt < pageGoneMs) return;
  const open = (await import('open')).default;
  await open(`${portal}/session`).catch(error => logger.warn('Could not open the portal', { error }));
}
