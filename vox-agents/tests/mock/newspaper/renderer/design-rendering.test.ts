/** Verify rendering choices declared by built-in designs are validated and available to the reader. */
import { describe, expect, it } from "vitest";
import {
  getDesignRendering,
  normalizeDesignRendering,
} from "../../../../src/newspaper/renderer/design-rendering.js";

/** Build one design document with the supplied rendering block. */
function designDocument(id: string, rendering: unknown): unknown {
  return [{ id, rendering }];
}

describe("newspaper design rendering", () => {
  describe("built-in designs", () => {
    it("should offer a page for each E-Paper report", () => {
      expect(getDesignRendering("epaper-edition").reportPages).toBe(true);
    });

    it("should offer a next-section catchword on Coffeehouse Half-Sheet", () => {
      expect(getDesignRendering("coffeehouse-half-sheet").sectionCatchword).toBe(true);
    });

    it("should order Stargazer's stories by observation turn", () => {
      expect(getDesignRendering("stargazers-almanack").storyOrder).toBe("observed-turn");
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

    it("should reject misspelled options and unsupported placements", () => {
      const invalid = {
        "top-level typo": { headlineTopicMarks: true },
        "nested typo": { registerEntries: { briefOnly: true } },
        "unsupported turn placement": { storyTurn: "footnote" },
      };
      for (const [label, rendering] of Object.entries(invalid)) {
        expect(() => normalizeDesignRendering([designDocument("probe", rendering)]), label).toThrow();
      }
    });
  });
});
