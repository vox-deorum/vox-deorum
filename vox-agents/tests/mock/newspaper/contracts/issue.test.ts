/** Verify publication input structure without depending on presentation assets. */
import { describe, expect, it } from "vitest";
import { createNewspaperIssue } from "../../../helpers/newspaper-fixtures.js";
import { issueDocumentSchema } from "../../../../src/newspaper/contracts/issue.js";

describe("newspaper issue contracts", () => {
  it("should require the current issue format and a saved presentation", () => {
    const issue = createNewspaperIssue();
    issue.publication.designId = "early-account";
    const parsed = issueDocumentSchema.parse(issue);
    expect(parsed.publication.designId).toBe("early-account");
    expect(parsed.publication.presentation.rendererFamily).toBe("feed");
    const { presentation: _presentation, ...publication } = issue.publication;
    expect(issueDocumentSchema.safeParse({ ...issue, publication }).success).toBe(false);
    expect(issueDocumentSchema.safeParse({ ...issue, schemaVersion: 3 }).success).toBe(false);
  });

  it("should require a lead decision on each page and a lead on breaking pages", () => {
    const issue = createNewspaperIssue();
    const [front, ...otherPages] = issue.pages;
    const { hasLead: _hasLead, ...missingLead } = front;
    expect(issueDocumentSchema.safeParse({ ...issue, pages: [missingLead, ...otherPages] }).success).toBe(false);
    front.hasLead = false;
    expect(issueDocumentSchema.parse(issue).pages[0].hasLead).toBe(false);
    front.layout = "breaking";
    expect(issueDocumentSchema.safeParse(issue).success).toBe(false);
  });

  it("should allow an absent motto and reject a blank one", () => {
    const issue = createNewspaperIssue();
    const { motto: _motto, ...publication } = issue.publication;
    expect(issueDocumentSchema.parse({ ...issue, publication }).publication.motto).toBeUndefined();
    expect(issueDocumentSchema.safeParse({
      ...issue, publication: { ...issue.publication, motto: "" },
    }).success).toBe(false);
  });

  it("should place each story on one page and keep identifiers unique", () => {
    expect(issueDocumentSchema.safeParse(createNewspaperIssue()).success).toBe(true);
    const repeated = createNewspaperIssue();
    repeated.pages[1].itemIds.push(repeated.pages[0].itemIds[0]);
    expect(issueDocumentSchema.safeParse(repeated).success).toBe(false);
    const unplaced = createNewspaperIssue();
    unplaced.pages.pop();
    expect(issueDocumentSchema.safeParse(unplaced).success).toBe(false);
    const dangling = createNewspaperIssue();
    dangling.pages[0].itemIds.push("missing-item");
    expect(issueDocumentSchema.safeParse(dangling).success).toBe(false);
    const duplicatePage = createNewspaperIssue();
    duplicatePage.pages[1].id = duplicatePage.pages[0].id;
    expect(issueDocumentSchema.safeParse(duplicatePage).success).toBe(false);
    const duplicateItem = createNewspaperIssue();
    duplicateItem.items[1].id = "shared-item";
    duplicateItem.pages.pop();
    expect(issueDocumentSchema.safeParse(duplicateItem).success).toBe(false);
  });

  it("should preserve asset identifiers without requiring renderer registration", () => {
    const issue = createNewspaperIssue();
    issue.items[0].image = {
      assetId: "editor-image-awaiting-registration",
      altText: "Ships at a port",
    };
    issue.publication.presentation.assets = { ornamentAssetId: "editor-ornament-awaiting-registration" };
    const parsed = issueDocumentSchema.parse(issue);
    expect(parsed.items[0].image).toEqual(issue.items[0].image);
    expect(parsed.publication.presentation.assets).toEqual(issue.publication.presentation.assets);
  });

  it("should require a non-empty Civilopedia entry in an inline link", () => {
    const issue = createNewspaperIssue();
    const target = { type: "pedia" as const, entry: "Mining" };
    issue.items[0].body = [[{ type: "link", text: "Mining", target }]];
    expect(issueDocumentSchema.parse(issue).items[0].body).toEqual(issue.items[0].body);
    target.entry = "";
    expect(issueDocumentSchema.safeParse(issue).success).toBe(false);
  });

  it("should require an earlier report to link to a published article", () => {
    const issue = createNewspaperIssue();
    /** Build the issue with an earlier-report link to the supplied target. */
    const withReport = (target: unknown) => ({
      ...issue,
      items: [{
        ...issue.items[0],
        earlierReport: {
          label: "Earlier coverage",
          target,
          summary: [[{ type: "text", text: "Earlier observations" }]],
        },
      }, issue.items[1]],
    });
    const destination = { type: "article", issueId: "issue-0", itemId: "earlier-item" };
    expect(issueDocumentSchema.parse(withReport(destination)).items[0].earlierReport?.target).toEqual(destination);
    expect(issueDocumentSchema.safeParse(withReport({ type: "screen", screen: "map" })).success).toBe(false);
    expect(issueDocumentSchema.safeParse(withReport({ type: "article", issueId: "issue-0" })).success).toBe(false);
  });

  it.each([
    { assetId: "endless-scroll.port" },
    { altText: "Ships at a port" },
    { assetId: "", altText: "Ships at a port" },
    { assetId: "endless-scroll.port", altText: "" },
  ])("should reject an image without a usable asset identifier and alternative text: %j", (image) => {
    const issue = createNewspaperIssue();
    const input = { ...issue, items: [{ ...issue.items[0], image }, issue.items[1]] };
    expect(issueDocumentSchema.safeParse(input).success).toBe(false);
  });

  it("should require one evidence value per data column", () => {
    const issue = createNewspaperIssue();
    const evidenceTable = {
      title: "Trade observations", description: "Shares by turn",
      columns: ["Turn", "Share", "Change"],
      rows: [{ label: "Turn 12", values: ["54%", "16%"], hasMissingValues: false }],
      footnote: "Compared with the previous observation.",
    };
    issue.items[0].evidenceTable = evidenceTable;
    expect(issueDocumentSchema.parse(issue).items[0].evidenceTable).toEqual(evidenceTable);
    evidenceTable.rows[0].values.pop();
    expect(issueDocumentSchema.safeParse(issue).success).toBe(false);
    evidenceTable.rows[0].values.push("16%", "3%");
    expect(issueDocumentSchema.safeParse(issue).success).toBe(false);
  });
});
