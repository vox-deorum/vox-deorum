/** Verify bounded render bundle validation and safe asset references. */
import { describe, expect, it } from "vitest";
import { createNewspaperBundle, newspaperTestRegionWidth as regionWidth } from "../../../helpers/newspaper-fixtures.js";
import { validateRenderBundle } from "../../../../src/newspaper/renderer/bundle.js";
import type { RenderBundle } from "../../../../src/newspaper/contracts/render.js";

/** Build a complete bundle for the controlled feed profile. */
function createBundle(): RenderBundle {
  const bundle = createNewspaperBundle();
  const page = bundle.pages[0];
  const pageRegion = { kind: "page", pageId: "front" } as const;
  const selectFront = { type: "select-page", pageId: "front", previousPageId: null } as const;
  const voteRect = { x: 60, y: 8, width: 16, height: 16 };
  bundle.header.actions = [{
    actionId: "header-front",
    region: { kind: "header" },
    action: selectFront,
    rects: [{ x: 8, y: 8, width: 48, height: 16 }],
  }];
  bundle.header.tabs = [{
    pageId: "front",
    label: "Front",
    rect: { x: 8, y: 24, width: 48, height: 12 },
  }];
  page.actions = [{
    actionId: "page-front",
    region: pageRegion,
    action: selectFront,
    rects: [{ x: 8, y: 8, width: 40, height: 16 }],
  }, {
    actionId: "vote-up",
    region: pageRegion,
    action: { type: "vote", itemId: "shared-item", value: "up", previousValue: "none" },
    rects: [voteRect],
  }];
  page.voteSlots = [{
    itemId: "shared-item",
    value: "up",
    region: pageRegion,
    rect: voteRect,
    neutralAssetId: "vote-feed-up-neutral",
    selectedAssetId: "vote-feed-up-selected",
  }];
  return bundle;
}

describe("newspaper render bundle validation", () => {
  it("should preserve a usable bundle's identity and reject incompatible bundles", () => {
    const bundle = createBundle();
    expect(validateRenderBundle(bundle)).toMatchObject({
      issueId: "issue-1",
      campaignId: "campaign-1",
      timelineId: "timeline-1",
      designId: "feed",
    });

    expect(() => validateRenderBundle({ ...bundle, schemaVersion: 1 }), "old schema").toThrow();
    expect(() => validateRenderBundle({ ...bundle, rendererVersion: "9.9.9" }), "incompatible renderer").toThrow();
    expect(() => validateRenderBundle({ ...bundle, designId: "tabloid" }), "unknown family").toThrow();
    expect(() => validateRenderBundle({ ...bundle, issueId: undefined }), "missing issue ID").toThrow();
  });

  it("should reject profiles beyond the design width or scale limits", () => {
    const bundle = createBundle();
    expect(() =>
      validateRenderBundle({
        ...bundle,
        profile: { ...bundle.profile, rasterScale: 5 },
      }),
    ).toThrow();
    expect(() =>
      validateRenderBundle({
        ...bundle,
        profile: { ...bundle.profile, maxTextureWidth: 100 },
      }),
    ).toThrow();
  });

  it("should reject strips with gaps, incomplete coverage, or wrong dimensions", () => {
    const gap = createBundle();
    const half = { ...gap.pages[0].strips[0], clip: { x: 0, y: 0, width: regionWidth, height: 20 }, visibleHeight: 20, pixelHeight: 20 };
    gap.pages[0].strips = [
      half,
      { ...half, index: 1, fileName: "page-1.dds", clip: { ...half.clip, y: 25 } },
    ];
    expect(() => validateRenderBundle(gap), "gap between strips").toThrow();

    const short = createBundle();
    const headerStrip = short.header.strips[0];
    headerStrip.clip.height = headerStrip.visibleHeight = headerStrip.pixelHeight = 20;
    expect(() => validateRenderBundle(short), "incomplete header coverage").toThrow();

    const wrongWidth = createBundle();
    wrongWidth.pages[0].strips[0].pixelWidth = 120;
    expect(() => validateRenderBundle(wrongWidth), "strip narrower than the page").toThrow();

    const padded = createBundle();
    padded.pages[0].strips[0].pixelHeight = 48;
    expect(() => validateRenderBundle(padded), "excess pixel padding").toThrow();

    const oversized = createBundle();
    oversized.profile.maxTextureHeight = 39;
    expect(() => validateRenderBundle(oversized), "strip exceeds the texture height limit").toThrow();
  });

  it("should reject unsafe DDS asset basenames", () => {
    const stripName = createBundle();
    stripName.header.strips[0].fileName = "../../header.dds";
    expect(() => validateRenderBundle(stripName)).toThrow();

    const iconName = createBundle();
    iconName.pages[0].voteSlots[0].neutralAssetId = "nested/icon";
    expect(() => validateRenderBundle(iconName)).toThrow();
  });

  it("should reject an unregistered vote icon", () => {
    const bundle = createBundle();
    bundle.pages[0].voteSlots[0].neutralAssetId = "unknown-icon";
    expect(() => validateRenderBundle(bundle)).toThrow();
  });

  it("should reject registered vote icons for a different family or direction", () => {
    for (const assetId of ["vote-broadsheet-up-neutral", "vote-feed-down-neutral"]) {
      const bundle = createBundle();
      bundle.pages[0].voteSlots[0].neutralAssetId = assetId;
      expect(() => validateRenderBundle(bundle), assetId).toThrow();
    }
  });

  it("should resolve action destinations and reject duplicate or missing references", () => {
    const bundle = validateRenderBundle(createBundle());
    expect(bundle.header.tabs[0].pageId).toBe("front");
    expect(bundle.header.actions[0].action).toMatchObject({ type: "select-page", pageId: "front" });
    expect(bundle.pages[0].actions[1].action).toMatchObject({ type: "vote", itemId: "shared-item" });
    expect(bundle.pages[0].voteSlots[0]).toMatchObject({
      value: "up",
      neutralAssetId: "vote-feed-up-neutral",
      selectedAssetId: "vote-feed-up-selected",
    });

    const duplicate = createBundle();
    duplicate.pages.push({ ...duplicate.pages[0] });
    expect(() => validateRenderBundle(duplicate), "duplicate page ID").toThrow();

    const target = createBundle();
    target.header.actions[0].action = {
      type: "select-page",
      pageId: "missing",
      previousPageId: null,
    };
    expect(() => validateRenderBundle(target), "unknown page action target").toThrow();

    const item = createBundle();
    item.pages[0].actions[1].action = {
      type: "vote",
      itemId: "missing",
      value: "up",
      previousValue: "none",
    };
    expect(() => validateRenderBundle(item), "unknown vote item").toThrow();

    const tab = createBundle();
    tab.header.tabs[0].pageId = "missing";
    expect(() => validateRenderBundle(tab), "unknown tab destination").toThrow();
  });

  it("should reject geometry outside its region or with non-finite numbers", () => {
    const foreignRegion = createBundle();
    foreignRegion.pages[0].actions[0].region = { kind: "header" };
    expect(() => validateRenderBundle(foreignRegion)).toThrow();

    const outside = createBundle();
    outside.pages[0].actions[0].rects[0].x = regionWidth;
    expect(() => validateRenderBundle(outside)).toThrow();

    const nonFinite = createBundle();
    nonFinite.pages[0].actions[0].rects[0].x = Number.POSITIVE_INFINITY;
    expect(() => validateRenderBundle(nonFinite)).toThrow();
  });
});
