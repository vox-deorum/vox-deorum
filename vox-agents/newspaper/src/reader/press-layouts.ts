/** Extra page furniture for the picture weekly and the Swiss index. */
import { createElement } from "./dom.js";

/** Place real art first in its brief and let it anchor a spread of four reports. */
export function arrangeWeeklySpread(stories: HTMLElement): void {
  const first = stories.firstElementChild;
  const content = first?.querySelector(":scope.vd-story--brief > .vd-story-content");
  const photo = content?.querySelector(":scope > .vd-story-art");
  if (!photo || !content) return;
  photo.classList.add("vd-cover-art");
  const copy = createElement("div", "vd-weekly-copy");
  photo.remove();
  copy.append(...Array.from(content.childNodes));
  content.append(photo, copy);
  const opening = Array.from(stories.children).slice(0, 4);
  if (opening.length < 4 || opening.some(story => !story.matches(".vd-story--brief"))) return;
  const spread = createElement("div", "vd-weekly-spread");
  spread.append(...opening);
  stories.prepend(spread);
}

/** Build a contents column whose numbers and links match the printed stories. */
export function renderIndexContents(stories: HTMLElement, editionNumber: number): HTMLElement {
  const contents = createElement("aside", "vd-index-contents");
  contents.setAttribute("aria-label", "Contents");
  const numeral = createElement("p", "vd-index-edition", String(editionNumber));
  numeral.setAttribute("aria-label", `Issue ${editionNumber}`);
  const label = createElement("h2", "vd-index-label", "Inhalt");
  label.lang = "de";
  const entries = createElement("ol");
  for (const heading of stories.querySelectorAll<HTMLElement>(".vd-headline")) {
    const entry = createElement("li");
    const link = createElement("a", undefined, heading.textContent ?? "");
    link.href = `#${heading.id}`;
    entry.append(link);
    entries.append(entry);
  }
  contents.append(numeral, label, entries);
  return contents;
}
