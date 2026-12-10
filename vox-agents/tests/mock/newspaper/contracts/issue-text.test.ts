/** Verify plain text extracted from issue documents for lists and labels. */
import { describe, expect, it } from "vitest";
import { inlineText, leadHeadline } from "../../../../src/newspaper/contracts/issue-text.js";
import { createNewspaperIssue } from "../../../helpers/newspaper-fixtures.js";

describe("newspaper issue text", () => {
  it("should keep the link label and read a break as a space in plain text", () => {
    expect(inlineText([
      { type: "text", text: "The " },
      { type: "link", text: "harbor", target: { type: "city", cityId: "city-1" } },
      { type: "strong", text: " closed" },
      { type: "break" },
      { type: "text", text: "for repairs" },
    ])).toBe("The harbor closed for repairs");
  });

  it("should use front-page order rather than stored story order for the archive headline", () => {
    const issue = createNewspaperIssue();
    issue.items.reverse();
    expect(leadHeadline(issue)).toBe("Front page report");
  });
});
