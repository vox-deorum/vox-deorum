import { parentPort, workerData } from 'node:worker_threads';
import { errorMessage } from '../../utils/errors.js';
import type { EditorialConfig } from '../editorial/config/schema.js';
import { runLiveCheck, type LiveCheckJob, type LiveCheckOutcome } from './check-job.js';

export interface LiveCheckRequest { id: number; job: LiveCheckJob }
export type LiveCheckReply = { id: number; outcome: LiveCheckOutcome } | { id: number; error: string };

const config: EditorialConfig = workerData;
const port = parentPort;
if (!port) throw new Error('The live newspaper check must run in a worker thread.');

/** Check a paper using the same catalogue object for every job in this worker. */
port.on('message', async ({ id, job }: LiveCheckRequest) => {
  try {
    port.postMessage({ id, outcome: await runLiveCheck(job, config) } satisfies LiveCheckReply);
  } catch (error) {
    port.postMessage({ id, error: errorMessage(error) } satisfies LiveCheckReply);
  }
});
