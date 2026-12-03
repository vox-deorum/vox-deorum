import { Worker } from 'node:worker_threads';
import type { EditorialConfig } from '../editorial/config/schema.js';
import type { LiveCheckJob, LiveCheckOutcome } from './check-job.js';
import type { LiveCheckReply, LiveCheckRequest } from './check-worker.js';

export interface LiveCheckRunner {
  run(job: LiveCheckJob, config: EditorialConfig): Promise<LiveCheckOutcome>;
  close(): Promise<void>;
}

interface PendingCheck {
  id: number;
  resolve: (outcome: LiveCheckOutcome) => void;
  reject: (error: unknown) => void;
}

/** Start the worker without inheriting the main thread's debugger or instrumentation hooks. */
function spawnWorker(config: EditorialConfig): Worker {
  const options = { workerData: config, execArgv: [] };
  if (import.meta.url.endsWith('.js')) return new Worker(new URL('./check-worker.js', import.meta.url), options);

  const api = import.meta.resolve('tsx/esm/api');
  const entry = new URL('./check-worker.ts', import.meta.url);
  const bootstrap = `import(${JSON.stringify(api)}).then(({ tsImport }) =>
    tsImport(${JSON.stringify(entry.href)}, ${JSON.stringify(import.meta.url)}));`;
  return new Worker(bootstrap, { ...options, eval: true });
}

/** Run one live check at a time and reuse the worker's compiled catalogue between checks. */
export function createWorkerCheckRunner(): LiveCheckRunner {
  let active: { worker: Worker; config: EditorialConfig } | undefined;
  let retiring: Promise<void> | undefined;
  let pending: PendingCheck | undefined;
  let nextId = 0;

  /** Clear the job before settling it so the next round can submit another. */
  function takePending(): PendingCheck | undefined {
    const job = pending;
    pending = undefined;
    return job;
  }

  /** Stop accepting events from this worker and wait for it to exit before replacing it. */
  function retire(): Promise<void> | undefined {
    if (active) {
      const { worker } = active;
      active = undefined;
      retiring = worker.terminate().then(() => undefined).finally(() => { retiring = undefined; });
    }
    return retiring;
  }

  /** Route replies and failures only from the current worker. */
  function start(config: EditorialConfig): Worker {
    const worker = spawnWorker(config);
    worker.on('message', (reply: LiveCheckReply) => {
      if (active?.worker !== worker || pending?.id !== reply.id) return;
      const job = takePending();
      if ('error' in reply) job?.reject(new Error(reply.error));
      else job?.resolve(reply.outcome);
    });
    worker.on('error', error => {
      if (active?.worker !== worker) return;
      takePending()?.reject(error);
      void retire()?.catch(() => undefined);
    });
    worker.on('exit', code => {
      if (active?.worker !== worker) return;
      active = undefined;
      takePending()?.reject(new Error(`The live newspaper worker exited with code ${code}.`));
    });
    worker.unref();
    return worker;
  }

  /** Send the job once any old worker has exited, unless close already cancelled it. */
  async function send(request: LiveCheckRequest, config: EditorialConfig): Promise<void> {
    if (active && active.config !== config) await retire();
    else if (retiring) await retiring;
    if (pending?.id !== request.id) return;
    const { worker } = active ??= { worker: start(config), config };
    worker.postMessage(request);
  }

  return {
    /** Submit a check using the supplied catalogue snapshot. */
    run(job, config) {
      if (pending) return Promise.reject(new Error('A live newspaper check is already running.'));
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending = { id, resolve, reject };
        void send({ id, job }, config).catch(error => {
          if (pending?.id === id) takePending()?.reject(error);
        });
      });
    },
    /** Cancel any check and wait for the thread to exit; the next check can start a fresh worker. */
    async close() {
      takePending()?.reject(new Error('The live newspaper check was cancelled.'));
      await retire();
    },
  };
}
