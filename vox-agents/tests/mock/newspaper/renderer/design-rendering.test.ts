/** Verify rendering choices declared by built-in designs are validated and available to the reader. */
import { describe, expect, it } from "vitest";
import {
  getDesignRendering,
  normalizeDesignRendering,
  type DesignRendering,
} from "../../../../src/newspaper/renderer/design-rendering.js";

/** Build one design document with the supplied rendering block. */
function designDocument(id: string, rendering: unknown): unknown {
  return [{ id, rendering }];
}

/** Blocks authored on the built-in designs, keyed by design ID. */
const builtInRenderings: Array<[string, DesignRendering]> = [
  ["winged-sun-papyrus", { headlineTopicMark: true }],
  ["cracked-oracle-shell", { headlineTopicMark: true }],
  ["cuneiform-tablet", { headlineTopicMark: true }],
  ["forum-bronze", { headlineTopicMark: true }],
  ["bound-palm-leaves", { headlineTopicMark: true, storyGrouping: "leaves" }],
  ["knotted-cord-account", { headlineTopicMark: true, overlay: "cotton-cords" }],
  ["stargazers-almanack", { mastheadDate: "title", storyTurn: "date-box", storyOrder: "observed-turn" }],
  ["courier-slips", { storyTurn: "docket", mastheadDate: "register" }],
  ["quayside-ledger", { mastheadDate: "register", titleOrnamentBefore: "Shipping List", storyTurn: "dateline" }],
  ["telegram-form", { dispatchFields: true }],
  ["teletext-screen", { storyTurn: "after-headline", briefHeadingCell: true }],
  ["pictogram-bulletin", { evidenceFirst: true, evidenceMarks: "crates" }],
  ["glossy-photo-weekly", { leadCover: "image-first" }],
  ["brocade-picture-news", {
    leadCover: "side-panel",
    mastheadImprint: "edition",
    mastheadLegend: { label: "錦繪新聞", language: "ja", gloss: "illustrated brocade news" },
  }],
  ["coffeehouse-half-sheet", { mastheadImprint: "edition", mastheadDate: "register", sectionCatchword: true }],
  ["asymmetric-grid", { frontStacks: true }],
];

describe("newspaper design rendering", () => {
  describe("built-in designs", () => {
    it.each(builtInRenderings)("should expose the authored block for %s", (designId, rendering) => {
      expect(getDesignRendering(designId)).toEqual(rendering);
    });

    it("should return an empty block for an unknown design", () => {
      expect(getDesignRendering("no-such-design")).toEqual({});
    });
  });

  describe("validation", () => {
    it("should build a map from the declared blocks", () => {
      const renderings = normalizeDesignRendering([
        designDocument("declared", { evidenceFirst: true }),
        [{ id: "undeclared" }],
      ]);
      expect(renderings.get("declared")).toEqual({ evidenceFirst: true });
      expect(renderings.has("undeclared")).toBe(false);
    });

    it.each([
      { headlineTopicMark: true, unknownKey: true },
      { registerEntries: { briefsOnly: true, unknownKey: true } },
    ])("should reject an unknown rendering key: %j", (rendering) => {
      expect(() => normalizeDesignRendering([designDocument("probe", rendering)])).toThrow(/probe/);
    });

    it.each([
      { storyTurn: "sometime" },
      { leadCover: "full-bleed" },
      { registerEntries: { pageLayouts: ["sidebar"] } },
    ])("should reject an invalid rendering value: %j", (rendering) => {
      expect(() => normalizeDesignRendering([designDocument("probe", rendering)])).toThrow(/probe/);
    });
  });
});
