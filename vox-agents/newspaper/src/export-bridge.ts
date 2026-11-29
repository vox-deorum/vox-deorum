/**
 * Fixed browser bridge used by the Node export worker.
 *
 * The worker can rely on this small surface across renderer changes. Every
 * method returns plain JSON values, with rectangles in CSS pixels. The export
 * page stays scrolled to the document origin so viewport and document
 * coordinates agree.
 */
import { computeRenderLayout } from "../../src/newspaper/renderer/layout.js";
import { getNewspaperAsset, listNewspaperVoteIconPairs } from "../../src/newspaper/renderer/assets.js";
import {
  newspaperRendererVersion,
  type RenderLayoutMetrics,
  type RenderProfile,
} from "../../src/newspaper/contracts/render.js";
import type {
  ExportMountResult,
  HeaderMeasurement,
  NewspaperExportBridge,
  PageMeasurement,
} from "../../src/newspaper/renderer/bridge.js";
import type { IssueDocument } from "../../src/newspaper/contracts/issue.js";
import {
  parseIssueDocument,
  parseRenderProfile,
  validateRenderProfileForDesign,
} from "../../src/newspaper/renderer/validation.js";
import { createReaderState } from "../../src/newspaper/renderer/state.js";
import { mountReader, type ReaderHandle } from "./reader/mount.js";
import {
  collectActionGeometry,
  collectTabGeometry,
  collectVoteSlots,
  measureRegion,
  nextLayoutFrame,
  waitForMedia,
} from "./reader/measure.js";

let handle: ReaderHandle | null = null;
let issue: IssueDocument | null = null;
let profile: RenderProfile | null = null;
let layout: RenderLayoutMetrics | null = null;
let voteIcon: HTMLImageElement | null = null;

/** Return the mounted export root or fail with a clear message. */
function exportRoot(): HTMLElement {
  const root = document.getElementById("newspaper-export-root");
  if (!root) throw new Error("The export root is missing.");
  return root;
}

/** Return the current export state or fail with a clear message. */
function mountedState(): {
  issueDocument: IssueDocument;
  renderProfile: RenderProfile;
  renderLayout: RenderLayoutMetrics;
  reader: ReaderHandle;
} {
  if (!issue || !profile || !layout || !handle) {
    throw new Error("The newspaper export bridge is not mounted.");
  }
  return {
    issueDocument: issue,
    renderProfile: profile,
    renderLayout: layout,
    reader: handle,
  };
}

/** Mount an issue for export and wait for fonts, images, and layout. */
async function mount(issueInput: unknown, profileInput: unknown): Promise<ExportMountResult> {
  const nextIssue = parseIssueDocument(issueInput);
  const nextProfile = parseRenderProfile(profileInput);
  validateRenderProfileForDesign(nextProfile, nextIssue.publication.presentation.rendererFamily);

  dispose();

  const root = exportRoot();
  window.scrollTo(0, 0);
  const state = createReaderState(nextIssue);
  const nextHandle = mountReader(root, nextIssue, state, () => undefined, {
    mode: "export",
    profile: nextProfile,
    assetBaseUrl: document.baseURI,
  });
  await nextHandle.ready;
  await nextLayoutFrame();
  const header = root.querySelector<HTMLElement>('[data-vd-region="header"]');
  if (header) alignRegionHeight(header, nextProfile);
  window.scrollTo(0, 0);

  issue = nextIssue;
  profile = nextProfile;
  layout = computeRenderLayout(nextIssue.publication.presentation.rendererFamily, nextProfile);
  handle = nextHandle;
  document.documentElement.dataset.newspaperExport = "ready";

  return {
    rendererVersion: newspaperRendererVersion,
    issueId: nextIssue.issueId,
    campaignId: nextIssue.campaignId,
    timelineId: nextIssue.timelineId,
    designId: nextIssue.publication.presentation.rendererFamily,
    designVersion: nextIssue.publication.designVersion,
    pageIds: nextIssue.pages.map((page) => page.id),
    layout,
  };
}

/** Keep adjacent region edges on the same raster boundary before planning strips. */
function alignRegionHeight(region: HTMLElement, renderProfile: RenderProfile): void {
  region.style.height = "auto";
  const height = region.getBoundingClientRect().height;
  region.style.height = `${Math.ceil(height * renderProfile.rasterScale) / renderProfile.rasterScale}px`;
}

/** Measure the masthead and tab region in its neutral export state. */
async function measureHeader(): Promise<HeaderMeasurement> {
  const current = mountedState();
  const root = exportRoot();
  const header = root.querySelector<HTMLElement>('[data-vd-region="header"]');
  if (!header) throw new Error("The export header is missing.");
  await nextLayoutFrame();
  return {
    region: { kind: "header" },
    layout: current.renderLayout,
    capture: measureRegion(header, current.renderProfile),
    actions: collectActionGeometry(header, { kind: "header" }),
    tabs: collectTabGeometry(header),
  };
}

/** Select one page for a subsequent page measurement. */
async function selectPage(pageId: string): Promise<void> {
  const current = mountedState();
  if (!current.issueDocument.pages.some((page) => page.id === pageId)) {
    throw new Error(`Unknown page "${pageId}".`);
  }
  current.reader.selectPage(pageId);
  await waitForMedia(exportRoot());
  window.scrollTo(0, 0);
}

/** Measure the current page as one expanded strip sequence. */
async function measurePage(): Promise<PageMeasurement> {
  const current = mountedState();
  const root = exportRoot();
  const activePageId = current.reader.getActivePageId();
  const pageElement = Array.from(
    root.querySelectorAll<HTMLElement>('[data-vd-region="page"]'),
  ).find((element) => element.dataset.vdPageId === activePageId);
  if (!pageElement) throw new Error(`The active page "${activePageId}" is missing.`);

  await waitForMedia(pageElement);
  alignRegionHeight(pageElement, current.renderProfile);
  const content = pageElement.querySelector<HTMLElement>(".vd-page-content");
  if (!content) throw new Error("The active page content is missing.");
  const contentRect = content.getBoundingClientRect();
  const contentHeight = contentRect.height;
  if (Math.abs(contentRect.width - current.renderLayout.contentWidth) > 0.5) {
    throw new Error(
      `Measured content width ${contentRect.width} differs from requested width ${current.renderLayout.contentWidth}.`,
    );
  }
  const region = { kind: "page" as const, pageId: activePageId };

  await nextLayoutFrame();
  return {
    region,
    layout: { ...current.renderLayout, contentWidth: contentRect.width },
    capture: measureRegion(pageElement, current.renderProfile),
    contentHeight,
    actions: collectActionGeometry(pageElement, region),
    voteSlots: collectVoteSlots(pageElement, region, current.issueDocument.publication.presentation.rendererFamily),
  };
}

/** Capture a registered vote icon on the same background as its button. */
async function mountVoteIcon(assetId: string): Promise<void> {
  const current = mountedState();
  const design = current.issueDocument.publication.presentation.rendererFamily;
  const zine = current.issueDocument.publication.designId === "cut-and-paste-zine";
  const icons = (["up", "down"] as const).flatMap(direction => listNewspaperVoteIconPairs(design, direction, zine));
  const asset = getNewspaperAsset(assetId);
  if (
    !asset ||
    asset.kind !== "vote-icon" ||
    !icons.some((pair) => pair.neutral === assetId || pair.selected === assetId)
  ) {
    throw new Error(`Unknown vote icon "${assetId}" for design "${design}".`);
  }
  const root = exportRoot();
  const image = document.createElement("img");
  const url = new URL(asset.path, document.baseURI);
  if (url.origin !== location.origin) throw new Error("Vote icons must use local assets.");
  image.src = url.href;
  image.width = 24;
  image.height = 24;
  // Keep the standalone capture above the masthead's artwork.
  image.style.cssText = "position:fixed;left:0;top:0;width:24px;height:24px;display:block;z-index:10;";
  image.style.backgroundColor = "var(--vd-vote-background, var(--vd-paper))";
  voteIcon?.remove();
  voteIcon = image;
  root.append(image);
  await image.decode();
  await nextLayoutFrame();
  window.scrollTo(0, 0);
}

/** Remove the mounted reader and clear the export readiness marker. */
function dispose(): void {
  voteIcon?.remove();
  voteIcon = null;
  if (handle) handle.dispose();
  handle = null;
  issue = null;
  profile = null;
  layout = null;
  delete document.documentElement.dataset.newspaperExport;
}

/** The fixed object consumed by the Node export worker. */
export const newspaperExportBridge: NewspaperExportBridge = {
  mount,
  measureHeader,
  selectPage,
  measurePage,
  mountVoteIcon,
  dispose,
};

declare global {
  interface Window {
    voxDeorumNewspaperExport?: NewspaperExportBridge;
  }
}

window.voxDeorumNewspaperExport = newspaperExportBridge;
