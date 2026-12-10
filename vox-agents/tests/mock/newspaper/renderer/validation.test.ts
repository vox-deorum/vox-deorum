/** Verify presentation readiness before an issue reaches the renderer. */
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createNewspaperIssue } from "../../../helpers/newspaper-fixtures.js";
import { parseIssueDocument } from "../../../../src/newspaper/renderer/validation.js";

describe("newspaper renderer issue validation", () => {
  it("should preserve a custom design, its stored appearance, and its illustrated story", () => {
    const issue = createNewspaperIssue();
    issue.publication.designId = "early-account";
    issue.publication.presentation = {
      schemaVersion: 1, rendererFamily: "feed",
      tokens: { headingFontAssetId: "font-bodoni-moda-700", bodyFontAssetId: "font-inter-400" },
      assets: { ornamentAssetId: "steam-press-broadsheet.scrollwork" },
    };
    issue.items[0].image = {
      assetId: "endless-scroll.port",
      altText: "Ships at a port",
      caption: "Merchants arrive at dawn.",
    };

    const saved = parseIssueDocument(issue);
    expect(saved.publication).toMatchObject({
      designId: "early-account",
      presentation: {
        rendererFamily: "feed",
        tokens: { headingFontAssetId: "font-bodoni-moda-700", bodyFontAssetId: "font-inter-400" },
        assets: { ornamentAssetId: "steam-press-broadsheet.scrollwork" },
      },
    });
    expect(saved.items[0].image).toMatchObject({
      assetId: "endless-scroll.port",
      altText: "Ships at a port",
      caption: "Merchants arrive at dawn.",
    });
  });

  it.each(["bodyFontAssetId", "headingFontAssetId", "mastheadFontAssetId"] as const)("should reject a non-font presentation reference for %s", (role) => {
    const issue = createNewspaperIssue();
    issue.publication.presentation = { schemaVersion: 1, rendererFamily: "feed", tokens: { bodyFontAssetId: "font-inter-400", [role]: "endless-scroll.port" } };
    expect(() => parseIssueDocument(issue)).toThrowError(expect.objectContaining({
      issues: expect.arrayContaining([expect.objectContaining({ path: ["publication", "presentation", "tokens", role] })]),
    }));
  });

  it.each(["unregistered-image", "steam-press-broadsheet.scrollwork"])(
    "should reject an unknown or non-image article asset: %s", (assetId) => {
      const issue = createNewspaperIssue();
      issue.items[0].image = { assetId, altText: "A report illustration" };
      expect(() => parseIssueDocument(issue)).toThrowError(expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["items", 0, "image", "assetId"] }),
        ]),
      }));
    },
  );

  it.each(["unregistered-ornament", "endless-scroll.port"])(
    "should reject an unknown or non-ornament publication asset: %s", (assetId) => {
      const issue = createNewspaperIssue();
      issue.publication.presentation.assets = { ornamentAssetId: assetId };
      expect(() => parseIssueDocument(issue)).toThrowError(expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["publication", "presentation", "assets", "ornamentAssetId"] }),
        ]),
      }));
    },
  );

  it("should accept the shipped ordinary, breaking, analysis, and feed issues", async () => {
    for (const [fixture, family, layout] of [
      ["steam-press-broadsheet-ordinary", "broadsheet", "ordinary"],
      ["steam-press-broadsheet-breaking", "broadsheet", "breaking"],
      ["steam-press-broadsheet-analysis", "broadsheet", "analysis"],
      ["endless-scroll-ordinary", "feed", "ordinary"],
    ]) {
      const input = JSON.parse(await readFile(new URL(`../../../../newspaper/fixtures/${fixture}.json`, import.meta.url), "utf8"));
      const issue = parseIssueDocument(input);
      expect(issue.publication.presentation.rendererFamily, fixture).toBe(family);
      expect(issue.pages[0].layout, fixture).toBe(layout);
    }
  });
});
