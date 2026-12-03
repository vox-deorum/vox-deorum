/** Installed-browser lifecycle for serial publication render batches. */
import { chromium, type Browser, type BrowserContext, type CDPSession, type LaunchOptions, type Page } from 'playwright-core';
import { errorMessage } from '../../utils/errors.js';
import type { RenderProfile } from '../contracts/render.js';

type CaptureProfile = Pick<RenderProfile, 'viewportWidth' | 'viewportHeight' | 'rasterScale'>;
interface ExportPage {
  key: string;
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  failedAssets: string[];
  crashed: boolean;
}

/** Reject an export when any reader asset fails to load. */
function checkAssets({ failedAssets }: ExportPage): void {
  if (failedAssets.length) throw new Error(`Reader assets could not load: ${failedAssets.join(', ')}`);
}

/** Identify missing browser support separately from invalid publication input. */
export class NewspaperBrowserUnavailableError extends Error {}

/** Launch Edge, then Chrome, without invoking Playwright's browser installer. */
export async function launchInstalledBrowser(executablePath?: string): Promise<Browser> {
  const choices: LaunchOptions[] = executablePath
    ? [{ executablePath }]
    : [{ channel: 'msedge' }, { channel: 'chrome' }];
  const failures: string[] = [];
  for (const choice of choices) {
    try {
      return await chromium.launch({ ...choice, headless: true, timeout: 20_000 });
    } catch (error) {
      failures.push(errorMessage(error));
    }
  }
  throw new NewspaperBrowserUnavailableError(`Newspaper texture export needs installed Edge or Chrome. ${failures.join('\n')}`);
}

/** Reuse one browser and export page, then close them after inactivity or shutdown. */
export class NewspaperBrowser {
  readonly voteIconCache = new Map<string, Buffer>();
  private browser?: Browser;
  private exportPage?: ExportPage;
  private pending: Promise<unknown> = Promise.resolve();
  private idle?: ReturnType<typeof setTimeout>;
  private stopped = false;

  /** Accept an injectable launcher so failure and shutdown behavior can be tested. */
  constructor(
    private readonly launch: () => Promise<Browser> = () => launchInstalledBrowser(),
    private readonly idleMs = 120_000,
  ) {}

  /** Serialize requests so context closure and the idle timer cannot interrupt a render. */
  private run<T>(operation: (browser: Browser) => Promise<T>): Promise<T> {
    if (this.stopped) return Promise.reject(new Error('Newspaper renderer is closed.'));
    clearTimeout(this.idle);
    const result = this.pending.then(async () => {
      clearTimeout(this.idle);
      if (!this.browser?.isConnected()) {
        this.exportPage = undefined;
        this.voteIconCache.clear();
        this.browser = await this.launch();
      }
      return operation(this.browser);
    });
    this.pending = result.catch(() => undefined).then(() => {
      if (!this.stopped) {
        this.idle = setTimeout(() => {
          // Join the same queue so a newly submitted render cannot race browser closure.
          this.pending = this.pending.then(() => this.closeBrowser()).catch(() => undefined);
        }, this.idleMs);
        this.idle.unref();
      }
    });
    return result;
  }

  /** Open an export page only if there is no usable page, and renew the idle timer. */
  warm(hostUrl: string, profile: CaptureProfile): Promise<void> {
    return this.run(async browser => {
      await this.getPage(browser, hostUrl, profile, true);
    });
  }

  /** Run against the matching export page and discard its context on any failure. */
  runPage<T>(hostUrl: string, profile: CaptureProfile, operation: (page: ExportPage, browserVersion: string) => Promise<T>): Promise<T> {
    return this.run(async browser => {
      try {
        const page = await this.getPage(browser, hostUrl, profile);
        const result = await operation(page, browser.version());
        checkAssets(page);
        return result;
      } catch (error) {
        // Retain the render error if the browser has already disconnected.
        await this.closePage().catch(() => undefined);
        throw error;
      }
    });
  }

  /** Reuse a healthy page when possible, or replace it for the requested capture settings. */
  private async getPage(browser: Browser, hostUrl: string, profile: CaptureProfile, reuseAny = false): Promise<ExportPage> {
    const page = this.exportPage;
    const usable = page && !page.crashed && !page.page.isClosed();
    if (usable && reuseAny) return page;
    const url = new URL(`${hostUrl.replace(/\/$/, '')}/newspaper/export.html`);
    const { viewportWidth, viewportHeight, rasterScale } = profile;
    const key = JSON.stringify([url.href, viewportWidth, viewportHeight, rasterScale]);
    if (usable && page.key === key) {
      page.failedAssets.length = 0;
      return page;
    }
    await this.closePage();
    return this.exportPage = await this.openPage(browser, url, key, profile);
  }

  /** Open a page restricted to the reader's host and track failures for the current operation. */
  private async openPage(browser: Browser, url: URL, key: string, profile: CaptureProfile): Promise<ExportPage> {
    const context = await browser.newContext({
      viewport: { width: profile.viewportWidth, height: profile.viewportHeight },
      deviceScaleFactor: profile.rasterScale, locale: 'en-US', timezoneId: 'UTC', colorScheme: 'light',
      reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
      const page = await context.newPage();
      const failedAssets: string[] = [];
      const cdp = await context.newCDPSession(page);
      const exportPage = { key, context, page, cdp, failedAssets, crashed: false };
      page.on('crash', () => { exportPage.crashed = true; });
      page.on('requestfailed', request => { failedAssets.push(request.url()); });
      page.on('response', response => { if (response.status() >= 400) failedAssets.push(response.url()); });
      await page.goto(url.href);
      checkAssets(exportPage);
      return exportPage;
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }
  }

  /** Finish accepted warmups and renders before releasing the process. */
  async close(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.idle);
    await this.pending;
    await this.closeBrowser();
  }

  /** Close the context and its page and CDP session before replacing them. */
  private async closePage(): Promise<void> {
    const page = this.exportPage;
    this.exportPage = undefined;
    await page?.context.close();
  }

  /** Detach the process reference before closing it. */
  private async closeBrowser(): Promise<void> {
    const browser = this.browser;
    this.browser = undefined;
    this.exportPage = undefined;
    this.voteIconCache.clear();
    await browser?.close();
  }
}
