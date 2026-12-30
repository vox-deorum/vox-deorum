/** Magazine cover and inside pages for the Newsstand Photo Monthly. */
import { bindReaderAction } from "./actions.js";
import { createElement } from "./dom.js";

// The cover figures, in the order issues take them.
const coverFigures = ["announcer", "cyclist", "drummer", "trumpeter"] as const;

/** Reprint one headline as a cover line that leads to its story, or return null when the story has none. */
function coverLine(story: HTMLElement, exportIssueId?: string): HTMLAnchorElement | null {
  const heading = story.querySelector<HTMLElement>(".vd-headline");
  const itemId = story.dataset.itemId;
  if (!heading || !itemId) return null;
  // Copy the headline's text only: a headline may hold links, and links cannot nest.
  const line = createElement("a", undefined, heading.textContent ?? "");
  line.href = `#${heading.id}`;
  if (exportIssueId) {
    bindReaderAction(line, {
      type: "follow-link",
      itemId,
      target: { type: "article", issueId: exportIssueId, itemId },
    });
  } else {
    line.addEventListener("click", (event) => {
      event.preventDefault();
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "start", inline: "nearest" });
    });
  }
  return line;
}

/**
 * Put the first story on a cover with the other headlines down its edge, then set the rest on inside pages.
 *
 * `edition` picks the cover figure and `pageIndex` moves it on by one per section. An export passes its issue id
 * so the cover lines become article links the game can follow.
 */
export function arrangePhotoMonthly(
  storyList: HTMLElement, edition: number, pageIndex: number, exportIssueId?: string,
): void {
  const [first, ...rest] = Array.from(storyList.querySelectorAll<HTMLElement>(":scope > .vd-story"));
  if (!first) return;
  const cover = createElement("div", "vd-cover");
  cover.dataset.figure = coverFigures[Math.abs(edition + pageIndex) % coverFigures.length];

  const lines = rest.slice(0, 5).map((story) => coverLine(story, exportIssueId)).filter((line) => line !== null);
  if (lines.length > 0) {
    const nav = createElement("nav", "vd-cover-lines");
    nav.setAttribute("aria-label", "Inside this issue");
    nav.append(createElement("p", undefined, "Inside"), ...lines);
    cover.append(nav);
  }
  // A brief keeps its picture beside its evidence; on the cover both belong to the right-hand column.
  const content = first.querySelector(":scope > .vd-story-content");
  const picture = content?.querySelector(":scope > .vd-story-art");
  const evidence = content?.querySelector(":scope > .vd-evidence");
  if (picture && evidence) evidence.append(picture);
  cover.append(first);
  storyList.append(cover);

  // Inside pages hold up to eight stories. An even number makes a spread of pairs around the fold; an odd number
  // makes one page whose last row is three columns; a single story takes the page. Nine left over split six and three.
  while (rest.length > 0) {
    const count = rest.length === 9 ? 6 : Math.min(8, rest.length);
    const kind = count === 1 ? "one" : count % 2 ? "thirds" : "pairs";
    const spread = createElement("div", `vd-inside vd-inside--${kind}`);
    spread.append(...rest.splice(0, count));
    storyList.append(spread);
  }
}
