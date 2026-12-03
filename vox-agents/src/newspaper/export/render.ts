/** Export publication pixels and action geometry from the same settled browser layout. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CDPSession } from 'playwright-core';
import type { NewspaperBrowser } from './browser.js';
import { resolveBundleAsset } from './bundle-assets.js';
import { convertBc1Dds, encodeBgraDds, type DdsFormat } from './dds.js';
import {
  parseIssueDocument,
  parseRenderProfile,
  validateRenderProfileForDesign,
} from '../renderer/validation.js';
import { validateRenderBundle } from '../renderer/bundle.js';
import {
  newspaperRendererVersion,
  newspaperRenderBundleSchemaVersion,
  type RenderBundle,
  type RenderProfile,
  type RenderStrip,
} from '../contracts/render.js';
import type { CapturePlan, NewspaperExportBridge } from '../renderer/bridge.js';
import type { IssueDocument } from '../contracts/issue.js';
import { computeRenderLayout } from '../renderer/layout.js';

/** Type the fixed browser bridge without introducing DOM globals to the backend compiler. */
type ExportGlobal = typeof globalThis & { voxDeorumNewspaperExport: NewspaperExportBridge };

/** Capture a CSS clip at the requested raster size and write one validated texture. */
async function captureTexture(cdp: CDPSession, x: number, y: number, width: number, height: number,
  scale: number, outputPath: string, format: DdsFormat): Promise<Buffer> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  // For a beyond-viewport clip, CDP uses clip.scale rather than the context's device scale.
  const { data } = await Promise.race([
    cdp.send('Page.captureScreenshot', {
      format: 'png', optimizeForSpeed: true, captureBeyondViewport: true,
      clip: { x, y, width: width / scale, height: height / scale, scale },
    }),
    new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Newspaper screenshot timed out after 30 seconds.')), 30_000);
    }),
  ]).finally(() => clearTimeout(timeout));
  const png = Buffer.from(data, 'base64');
  if (format === 'B8G8R8A8_UNORM') {
    const dds = await encodeBgraDds(png, width, height);
    await writeFile(outputPath, dds);
    return dds;
  }
  return convertBc1Dds(png, outputPath, width, height);
}

/** Capture and convert a region in bounded strips, recording padding separately. */
async function captureRegion(cdp: CDPSession, capture: CapturePlan, prefix: string, directory: string,
  profile: RenderProfile, format: DdsFormat): Promise<RenderStrip[]> {
  const strips: RenderStrip[] = [];
  for (const strip of capture.strips) {
    const fileName = `${prefix}-${strip.index}.dds`;
    const pixelWidth = Math.ceil(strip.clip.width * profile.rasterScale / 4) * 4;
    const pixelHeight = Math.ceil(strip.visibleHeight * profile.rasterScale / 4) * 4;
    if (pixelWidth > profile.maxTextureWidth || pixelHeight > profile.maxTextureHeight) {
      throw new Error('Padded newspaper strip exceeds the texture limit.');
    }
    await captureTexture(cdp, capture.origin.x + strip.clip.x, capture.origin.y + strip.clip.y,
      pixelWidth, pixelHeight, profile.rasterScale, path.join(directory, fileName), format);
    strips.push({ ...strip, fileName, pixelWidth, pixelHeight });
  }
  return strips;
}

/** Render a validated issue using only local reader assets and an installed browser. */
export async function renderIssue(worker: NewspaperBrowser, hostUrl: string, issueInput: IssueDocument,
  profileInput: RenderProfile, directory: string,
  { assetsHash, format = 'B8G8R8A8_UNORM' }: { assetsHash: string; format?: DdsFormat }): Promise<RenderBundle> {
  const issue = parseIssueDocument(issueInput);
  const profile = parseRenderProfile(profileInput);
  const rendererFamily = issue.publication.presentation.rendererFamily;
  validateRenderProfileForDesign(profile, rendererFamily);
  const layout = computeRenderLayout(rendererFamily, profile);
  if (![1, 2].includes(profile.rasterScale) || profile.maxTextureWidth > 4096 || profile.maxTextureHeight > 4096
    || profile.maxTextureHeight % 4 !== 0) throw new Error('Use raster scale 1 or 2 and texture limits up to 4096, with height divisible by four.');
  const iconCache = worker.voteIconCache;
  const newIcons = new Map<string, Buffer>();
  const bundle = await worker.runPage(hostUrl, profile, async ({ page, cdp }, browserVersion) => {
    await mkdir(directory, { recursive: true });
    await page.evaluate(async ({ issue, profile }) => (globalThis as ExportGlobal).voxDeorumNewspaperExport.mount(issue, profile), { issue, profile });
    const header = await page.evaluate(() => (globalThis as ExportGlobal).voxDeorumNewspaperExport.measureHeader());
    const headerStrips = await captureRegion(cdp, header.capture, 'header', directory, profile, format);
    const pages: RenderBundle['pages'] = [];
    for (const [index, section] of issue.pages.entries()) {
      await page.evaluate(pageId => (globalThis as ExportGlobal).voxDeorumNewspaperExport.selectPage(pageId), section.id);
      const measured = await page.evaluate(() => (globalThis as ExportGlobal).voxDeorumNewspaperExport.measurePage());
      if (Math.abs(measured.layout.contentWidth - layout.contentWidth) > 0.1) throw new Error('Publication content width changed during export.');
      pages.push({
        pageId: section.id, layout: section.layout, width: measured.capture.size.width, height: measured.capture.size.height,
        contentHeight: measured.contentHeight, contentWidth: measured.layout.contentWidth,
        scrollbarGutter: measured.layout.scrollbarGutter,
        strips: await captureRegion(cdp, measured.capture, `page-${index}`, directory, profile, format),
        actions: measured.actions, voteSlots: measured.voteSlots,
      });
    }
    const iconIds = new Set(pages.flatMap(section => section.voteSlots.flatMap(slot => [slot.neutralAssetId, slot.selectedAssetId])));
    const { designId, designVersion, presentation } = issue.publication;
    const iconSize = 24 * profile.rasterScale;
    for (const id of iconIds) {
      // The paper color and other presentation overrides can affect the icon background.
      const key = JSON.stringify([hostUrl, assetsHash, designId, designVersion, presentation, profile.rasterScale, format, id]);
      const outputPath = resolveBundleAsset(directory, `${id}.dds`);
      const cached = iconCache.get(key);
      if (cached) {
        await writeFile(outputPath, cached);
      } else {
        await page.evaluate(assetId => (globalThis as ExportGlobal).voxDeorumNewspaperExport.mountVoteIcon(assetId), id);
        newIcons.set(key, await captureTexture(cdp, 0, 0, iconSize, iconSize, profile.rasterScale, outputPath, format));
      }
    }
    return validateRenderBundle({
      schemaVersion: newspaperRenderBundleSchemaVersion, rendererVersion: newspaperRendererVersion,
      browserVersion, issueId: issue.issueId, campaignId: issue.campaignId, timelineId: issue.timelineId,
      designId: rendererFamily, designVersion: issue.publication.designVersion, profile,
      header: { width: header.capture.size.width, height: header.capture.size.height, strips: headerStrips, actions: header.actions, tabs: header.tabs }, pages,
    });
  });
  for (const [key, bytes] of newIcons) iconCache.set(key, bytes);
  return bundle;
}
