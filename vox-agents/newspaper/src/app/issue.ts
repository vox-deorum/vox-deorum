/**
 * One issue inside a page of the portal: the shared reader without the preview's controls.
 *
 * The portal names a paper and an issue in the address and hears back through window messages.
 * As in the game, votes and the reading position stay with the reader, here for as long as the tab is open.
 */
import type { IssueDocument } from "../../../src/newspaper/contracts/issue.js";
import type { ReaderAction, ReaderState } from "../../../src/newspaper/contracts/reader.js";
import { createReaderState } from "../../../src/newspaper/renderer/state.js";
import { parseIssueDocument } from "../../../src/newspaper/renderer/validation.js";
import { errorMessage } from "../../../src/utils/errors.js";
import { getReaderAction } from "../reader/actions.js";
import { mountReader, type ReaderHandle } from "../reader/mount.js";
import { element } from "./dom.js";
import { issueAddress, readIssueRequest, type IssueRequest } from "./paper-source.js";
import "./issue.css";

/** What the portal hears from this page. */
type ReaderMessage =
  | { type: "newspaper-ready" }
  | { type: "newspaper-close" }
  | { type: "newspaper-error"; message: string };

const root = element("#issue");
const note = element("#issue-note");

let shown: { issue: IssueDocument; reader: ReaderHandle } | undefined;
/** Counts the issues asked for, so that a slow answer cannot replace a newer one. */
let opening = 0;

/** Tell the portal page around this one. */
function tell(message: ReaderMessage): void {
  if (window.parent !== window) window.parent.postMessage(message, window.location.origin);
}

/** Show a message above the paper, or remove it. */
function say(message = ""): void {
  note.textContent = message;
  note.hidden = !message;
}

/** Where the tab keeps an issue's reading state. Issue IDs name their game and paper. */
const stateKey = (issueId: string) => `newspaper-issue:${issueId}`;

/** Read the state an issue was left in, or start on its front page. */
function savedState(issue: IssueDocument): ReaderState {
  try {
    return createReaderState(issue, JSON.parse(sessionStorage.getItem(stateKey(issue.issueId)) ?? "{}"));
  } catch {
    return createReaderState(issue, {});
  }
}

/** Keep the shown issue's page, scroll position, and votes. A full or blocked storage only loses them. */
function saveState(): void {
  if (!shown) return;
  try {
    sessionStorage.setItem(stateKey(shown.issue.issueId), JSON.stringify(shown.reader.getState()));
  } catch { /* The issue still reads without it. */ }
}

/** Turn the links that only Civ V can follow into plain text. The reader draws every link when it mounts. */
function dropGameLinks(): void {
  for (const link of root.querySelectorAll<HTMLElement>("a[data-vd-action-id]")) {
    const action = getReaderAction(link);
    if (action?.type !== "follow-link" || action.target.type === "article") continue;
    const text = document.createElement("span");
    if (link.classList.contains("vd-name")) text.className = "vd-name";
    text.append(...link.childNodes);
    link.replaceWith(text);
  }
}

/** Fetch one issue of the paper. */
async function fetchIssue(paper: URL, issueId: string): Promise<IssueDocument> {
  const response = await fetch(issueAddress(paper, issueId));
  const body = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(body?.error ?? `The issue could not be loaded (${response.status}).`);
  return parseIssueDocument(body);
}

/** Fetch an issue and put it in place of the one shown. That one stays when the new one cannot be loaded. */
async function open({ paper, issueId, itemId, still }: IssueRequest): Promise<void> {
  const turn = ++opening;
  const issue = await fetchIssue(paper, issueId);
  if (turn !== opening) return;
  if (!still) saveState();
  shown?.reader.dispose();
  shown = undefined;
  say();

  /** Keep votes and pages, and follow a link to another article, in this issue or an earlier one. */
  const act = (action: ReaderAction) => {
    if (action.type !== "follow-link") return saveState();
    if (action.target.type !== "article") return;
    const target = action.target;
    if (target.issueId === issue.issueId) {
      if (!reader.focusArticle(target.itemId)) say("This report is no longer available.");
      return;
    }
    open({ paper, issueId: target.issueId, itemId: target.itemId, still })
      .catch(error => say(errorMessage(error, "The earlier issue could not be opened.")));
  };
  const reader = mountReader(root, issue, still ? createReaderState(issue, {}) : savedState(issue), act);
  shown = { issue, reader };
  document.title = `${issue.publication.title} | Vox Deorum`;
  dropGameLinks();
  await reader.ready;
  if (turn === opening && itemId) reader.focusArticle(itemId);
}

/** Show the issue named in the address, or say why it cannot be shown. */
async function start(): Promise<void> {
  try {
    const request = readIssueRequest(window.location.search, window.location.origin);
    if (request.still) {
      // Nothing on a cover can be used or focused.
      document.documentElement.dataset.still = "";
      root.inert = true;
    } else {
      window.addEventListener("pagehide", saveState);
      window.addEventListener("keydown", event => {
        if (event.key === "Escape" && !event.defaultPrevented) tell({ type: "newspaper-close" });
      });
    }
    await open(request);
    tell({ type: "newspaper-ready" });
  } catch (error) {
    const message = errorMessage(error, "The issue could not be shown.");
    say(message);
    tell({ type: "newspaper-error", message });
  }
}

void start();
