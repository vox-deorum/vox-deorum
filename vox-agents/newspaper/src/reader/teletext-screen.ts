/** Page addresses and headline directory for the teletext service. */
import { bindReaderAction } from "./actions.js";
import { createElement } from "./dom.js";

/** Give each section its own block of three-digit addresses. */
export function teletextPageNumber(pageIndex: number): number {
  return 100 * (pageIndex + 1);
}

/** Add a printed address without changing the live headline or its links. */
export function numberTeletextStory(story: HTMLElement, address: number): void {
  const heading = story.querySelector<HTMLElement>(".vd-headline");
  if (!heading) return;
  const number = createElement("span", "vd-teletext-address", String(address));
  number.setAttribute("aria-hidden", "true");
  heading.before(number);
}

/** Jump to the headline in the reader, or open the same article through the game overlay. */
export function renderTeletextDirectory(
  stories: readonly Element[],
  exportIssueId?: string,
): HTMLElement {
  const directory = createElement("aside", "vd-teletext-directory");
  directory.setAttribute("aria-label", "Headline index");
  const entries = createElement("ol");
  for (const story of stories) {
    const heading = story.querySelector<HTMLElement>(".vd-headline");
    const address = story.querySelector(".vd-teletext-address");
    const itemId = story.getAttribute("data-item-id");
    if (!heading || !address || !itemId) continue;
    const entry = createElement("li");
    const row = createElement("a", "vd-teletext-entry");
    row.href = `#${heading.id}`;
    if (exportIssueId) {
      bindReaderAction(row, {
        type: "follow-link",
        itemId,
        target: { type: "article", issueId: exportIssueId, itemId },
      });
    } else {
      row.addEventListener("click", (event) => {
        event.preventDefault();
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: "start", inline: "nearest" });
      });
    }
    const leader = createElement("span", "vd-teletext-leader");
    leader.setAttribute("aria-hidden", "true");
    row.append(createElement("span", undefined, heading.textContent ?? ""), leader,
      createElement("span", "vd-teletext-page-number", address.textContent ?? ""));
    entry.append(row);
    entries.append(entry);
  }
  directory.append(entries);
  return directory;
}
