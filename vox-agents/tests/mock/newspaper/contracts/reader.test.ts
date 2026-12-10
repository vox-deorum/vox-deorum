/** Verify reader actions and persisted state against publication identities. */
import { describe, expect, it } from "vitest";
import { createNewspaperIssue } from "../../../helpers/newspaper-fixtures.js";
import { validateReaderAction, validateReaderState } from "../../../../src/newspaper/contracts/reader.js";

describe("newspaper reader contracts", () => {
  it("should accept known selections, votes, and links and reject unknown content", () => {
    const issue = createNewspaperIssue();
    const actions = [
      { action: { type: "select-page", pageId: "analysis", previousPageId: "front" }, valid: true },
      { action: { type: "vote", itemId: "shared-item", value: "up", previousValue: "none" }, valid: true },
      { action: { type: "follow-link", itemId: "shared-item", target: { type: "city", cityId: "city-1" } }, valid: true },
      { action: { type: "select-page", pageId: "missing", previousPageId: "front" }, valid: false },
      { action: { type: "vote", itemId: "missing", value: "down", previousValue: "none" }, valid: false },
      { action: { type: "follow-link", itemId: "missing", target: { type: "screen", screen: "map" } }, valid: false },
      { action: { type: "follow-link", itemId: "shared-item", target: { type: "screen", screen: "nowhere" } }, valid: false },
    ];
    for (const { action, valid } of actions) {
      if (valid) expect(validateReaderAction(issue, action)).toEqual(action);
      else expect(() => validateReaderAction(issue, action)).toThrow();
    }
  });

  it("should accept persisted state and reject unknown page or item references", () => {
    const issue = createNewspaperIssue();
    const state = { activePageId: "front", scrollByPage: { front: 37 }, votes: { "shared-item": "down" } };
    expect(validateReaderState(issue, state)).toEqual(state);
    expect(() => validateReaderState(issue, { ...state, activePageId: "missing" })).toThrow();
    expect(() => validateReaderState(issue, { ...state, scrollByPage: { missing: 37 } })).toThrow();
    expect(() => validateReaderState(issue, { ...state, votes: { missing: "down" } })).toThrow();
  });

  it("should reject invalid vote values and scroll positions", () => {
    const issue = createNewspaperIssue();
    expect(() => validateReaderAction(issue, {
      type: "vote", itemId: "shared-item", value: "favorite", previousValue: "none",
    })).toThrow();
    for (const scroll of [-1, Number.POSITIVE_INFINITY]) {
      expect(() => validateReaderState(issue, {
        activePageId: "front", scrollByPage: { front: scroll }, votes: {},
      })).toThrow();
    }
  });
});
