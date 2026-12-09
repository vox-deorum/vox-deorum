/** Own the dashboard's lazy shared renderer, sample delivery, and draining shutdown. */
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { hashReaderAssets, NewspaperCache } from './export/cache.js';
import { readerDirectory } from './export/http.js';
import { NewspaperExportService, type NewspaperDelivery } from './export/service.js';
import { buildLuaFixturePayload } from './export/lua-fixture.js';
import { computeRenderProfileForView, defaultRenderProfile } from './renderer/layout.js';
import { parseIssueDocument } from './renderer/validation.js';
import { NewspaperGameDelivery, type PreparedNewspaper } from './game-delivery.js';
import type { ShowNewspaperResponse } from '../types/index.js';
import { createLogger } from '../utils/logger.js';
import { errorMessage } from '../utils/errors.js';

const logger = createLogger('NewspaperApplication');

export interface NewspaperRenderer { service: NewspaperExportService; cacheRoot: string }
export interface NewspaperApplicationOptions {
  url: () => string;
  createRenderer?: () => Promise<NewspaperRenderer>;
  readSample?: () => Promise<unknown>;
  game?: Pick<NewspaperGameDelivery, 'prepare' | 'deliver'>;
}

/** Load the single runtime sample produced from the Steam-Press Broadsheet ordinary fixture. */
async function readRuntimeSample(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path.join(readerDirectory, 'sample.json'), 'utf8'));
  } catch (error) {
    throw new Error('The newspaper sample is unavailable. Run npm run build:newspaper from the repository root.', { cause: error });
  }
}

/** Resolve compiled assets and the disposable cache on first warmup or export. */
async function createRuntimeRenderer(url: () => string): Promise<NewspaperRenderer> {
  let assetsHash: string;
  try {
    await access(path.join(readerDirectory, 'export.html'));
    assetsHash = await hashReaderAssets(readerDirectory);
  } catch (error) {
    throw new Error('The newspaper reader is unavailable. Run npm run build:newspaper from the repository root.', { cause: error });
  }
  const cache = new NewspaperCache(fileURLToPath(new URL('../../data/newspaper-cache/', import.meta.url)));
  return {
    service: new NewspaperExportService({ url, profile: defaultRenderProfile, format: 'B8G8R8A8_UNORM', cache, assetsHash }),
    cacheRoot: cache.root,
  };
}

/** Share initialization and queue across generic exports and debug requests in the existing web process. */
export class NewspaperApplication {
  private initialization?: Promise<NewspaperRenderer>;
  private renderer?: NewspaperRenderer;
  private readonly jobs = new Set<Promise<unknown>>();
  private closing?: Promise<void>;
  private warmupFailed = false;
  private readonly game: Pick<NewspaperGameDelivery, 'prepare' | 'deliver'>;

  /** Accept small lifecycle dependencies so orchestration tests do not launch games or browsers. */
  constructor(private readonly options: NewspaperApplicationOptions) {
    this.game = options.game ?? new NewspaperGameDelivery();
  }

  /** Export publication data, with the game's render profile when given a prepared reader. */
  exportIssue(input: unknown, delivery?: PreparedNewspaper | NewspaperDelivery) {
    return this.run(() => this.renderIssue(input, delivery));
  }

  /** Prepare the shared exporter in the background while the player views the issue list. */
  warm(): Promise<void> {
    if (this.closing) return Promise.resolve();
    return this.run(async () => {
      try {
        const { service } = await this.getRenderer();
        // The list does not include the reader's view. Start with a full-width game capture.
        await service.warm(computeRenderProfileForView({
          width: defaultRenderProfile.paperWidth, height: defaultRenderProfile.viewportHeight, zoom: 1,
        }));
        this.warmupFailed = false;
      } catch (error) {
        logger[this.warmupFailed ? 'debug' : 'warn']('Could not warm the newspaper exporter', { error: errorMessage(error) });
        this.warmupFailed = true;
      }
    });
  }

  /** Prepare the active seat, render the packaged sample, then deliver within the shared export queue. */
  showSample(): Promise<ShowNewspaperResponse> {
    return this.run(async () => {
      const prepared = await this.game.prepare();
      const sample = parseIssueDocument(await (this.options.readSample ?? readRuntimeSample)());
      sample.receiver.playerId = prepared.receiver;
      const cached = await this.renderIssue(sample, prepared);
      return { success: true, issueId: sample.issueId, key: cached.key };
    });
  }

  /** Share the in-game render profile and fixture payload between live issues and the debug sample. */
  private async renderIssue(input: unknown, delivery?: PreparedNewspaper | NewspaperDelivery) {
    const { service, cacheRoot } = await this.getRenderer();
    if (typeof delivery === 'function' || !delivery) return service.exportIssue(input, delivery);
    return service.exportIssue(input, async (issue, bundle) => {
      await this.game.deliver(delivery, buildLuaFixturePayload(issue, bundle, cacheRoot));
    }, computeRenderProfileForView(delivery.view));
  }

  /** Reject new work, let accepted requests finish against the live HTTP address, then close the browser. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      await Promise.allSettled([...this.jobs]);
      await this.renderer?.service.close();
    })();
    return this.closing;
  }

  /** Share an in-flight initialization and clear failures so later requests can retry. */
  private getRenderer(): Promise<NewspaperRenderer> {
    this.initialization ??= (this.options.createRenderer?.() ?? createRuntimeRenderer(this.options.url))
      .then(renderer => { this.renderer = renderer; return renderer; })
      .catch(error => { this.initialization = undefined; throw error; });
    return this.initialization;
  }

  /** Track the entire accepted request, including preparation and initialization, for shutdown. */
  private run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Newspaper export service is shutting down.'));
    const job = Promise.resolve().then(operation);
    this.jobs.add(job);
    job.then(() => this.jobs.delete(job), () => this.jobs.delete(job));
    return job;
  }
}
