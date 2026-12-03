/** Verify plain text extracted from issue documents for lists and labels. */
import { describe, expect, it } from "vitest";
import { inlineText, leadHeadline } from "../../../../src/newspaper/contracts/issue-text.js";
import { createNewspaperIssue } from "../../../helpers/newspaper-fixtures.js";

describe("newspaper issue text", () => {
  it("should join inline nodes and read a break as a space", () => {
    expect(inlineText([
      { type: "text", text: "Harbor " },
      { type: "strong", text: "closed" },
      { type: "break" },
      { type: "text", text: "for repairs" },
    ])).toBe("Harbor closed for repairs");
  });

  it("should read the first story on the front page as the lead headline", () => {
    const issue = createNewspaperIssue();
    issue.items[0].headline = [
      { type: "text", text: "Trade" },
      { type: "break" },
      { type: "text", text: "surges" },
    ];
    issue.items.reverse();
    expect(leadHeadline(issue)).toBe("Trade surges");
  });
});
