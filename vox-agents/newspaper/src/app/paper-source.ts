/** The addresses of the issues the portal's embedded reader may open. */

/** What one embedded reader page shows: a paper on this server, one of its issues, and how. */
export interface IssueRequest {
  paper: URL;
  issueId: string;
  /** Article to reveal once the issue is open. */
  itemId?: string;
  /** Show a front page that cannot be used, as the cover of a paper. */
  still: boolean;
}

/** One paper of the running game or of a past game. */
const paperPath = /^\/api\/newspaper\/(?:game|past\/[^/]+)\/papers\/\d+$/;

/** Read the page's own query, refusing any address that is not a paper on this server. */
export function readIssueRequest(search: string, origin: string): IssueRequest {
  const query = new URLSearchParams(search);
  const issueId = query.get("issue");
  if (!issueId) throw new Error("No issue was chosen.");
  const paper = URL.canParse(query.get("paper") ?? "", origin) ? new URL(query.get("paper") ?? "", origin) : undefined;
  if (!paper || paper.origin !== origin || !paperPath.test(paper.pathname)) throw new Error("This is not a newspaper of Vox Deorum.");
  return { paper, issueId, itemId: query.get("item") ?? undefined, still: query.has("still") };
}

/** The address of one issue, with the paper's own query kept. */
export function issueAddress(paper: URL, issueId: string): string {
  return `${paper.origin}${paper.pathname}/issues/${encodeURIComponent(issueId)}${paper.search}`;
}
