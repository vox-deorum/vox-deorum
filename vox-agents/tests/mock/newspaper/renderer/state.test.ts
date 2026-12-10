/** Verify saved scroll positions and votes for archived issue IDs. */
import { describe, expect, it } from "vitest";
import { createNewspaperIssue } from "../../../helpers/newspaper-fixtures.js";
import { issueDocumentSchema } from "../../../../src/newspaper/contracts/issue.js";
import { createReaderState, getVote, setPageScroll, toggleVote } from "../../../../src/newspaper/renderer/state.js";

describe("newspaper reader state", () => {
  it("should restore and update scroll and votes for IDs such as __proto__ and constructor", () => {
    const issue = createNewspaperIssue();
    issue.pages[0].id = "__proto__";
    issue.pages[0].itemIds = ["constructor"];
    issue.items[0].id = "constructor";
    const initial = createReaderState(issueDocumentSchema.parse(issue), {
      scrollByPage: JSON.parse('{"__proto__":37}'),
      votes: JSON.parse('{"constructor":"up"}'),
    });
    expect(initial.scrollByPage["__proto__"]).toBe(37);
    expect(getVote(initial, "constructor")).toBe("up");
    const cleared = toggleVote(initial, "constructor", "up");
    expect(getVote(cleared, "constructor")).toBe("none");
    expect(getVote(cleared, "toString")).toBe("none");
    expect(setPageScroll(cleared, "__proto__", 81).scrollByPage["__proto__"]).toBe(81);
  });
});
