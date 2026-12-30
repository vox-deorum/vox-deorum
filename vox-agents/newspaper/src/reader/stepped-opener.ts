/** Step an opening story down in size: poster headline, a deck from its first sentence, then body text. */
import { createElement } from "./dom.js";

/** Shortest sentence, and shortest remainder, that may stand apart as a deck or column. */
const shortestPart = 34;

/** Wrap the first sentence of a paragraph as a deck and leave the rest as body text. */
function splitDeck(paragraph: Element): void {
  const text = paragraph.textContent ?? "";
  let cut = 0;
  // A very short sentence joins the next one, so the deck is never a word or two.
  for (const { index, segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)) {
    cut = index + segment.length;
    if (cut >= shortestPart) break;
  }
  const column = createElement("span", "vd-opener-column");
  if (text.length - cut < shortestPart) {
    column.append(...Array.from(paragraph.childNodes));
    paragraph.replaceChildren(column);
    return;
  }
  const deck = createElement("span", "vd-opener-deck");
  let read = 0;
  for (const node of Array.from(paragraph.childNodes)) {
    const length = node.textContent?.length ?? 0;
    if (node instanceof Text && read < cut && read + length > cut) {
      const rest = node.splitText(cut - read);
      deck.append(node);
      column.append(rest);
    } else {
      // A linked name can run past the cut; it stays whole in the deck.
      (read < cut ? deck : column).append(node);
    }
    read += length;
  }
  paragraph.replaceChildren(deck, column);
}

/** Set every page's first story as the opener and fit it to the rail of stories beside it. */
export function mountSteppedOpener(publication: HTMLElement) {
  for (const story of publication.querySelectorAll(".vd-storylist > .vd-story:first-child")) {
    story.classList.add("vd-story--opener");
    const [first, ...rest] = story.querySelectorAll(".vd-prose > p");
    if (first) splitDeck(first);
    for (const paragraph of rest) paragraph.classList.add("vd-opener-column");
  }

  /** Choose what stands under the visible opener, then the largest headline and deck that fit its space. */
  function redraw(): void {
    const list = publication.querySelector<HTMLElement>(".vd-page:not([hidden]) .vd-storylist");
    const story = list?.querySelector<HTMLElement>(":scope > .vd-story--opener");
    const content = story?.querySelector<HTMLElement>(".vd-story-content");
    if (!list || !story || !content || !list.offsetWidth) return;
    const others = Array.from(list.querySelectorAll<HTMLElement>(":scope > .vd-story")).slice(1);
    for (const other of others) other.classList.remove("vd-story--foot");
    story.style.removeProperty("--extra-size");
    story.style.removeProperty("--extra-deck");
    if (publication.offsetWidth <= 760) return;

    story.style.setProperty("--extra-size", "10px");
    // Four short items, or three long ones, are too tall for the rail: the second story goes
    // under the opener, so each column reads down.
    const rail = others.reduce((sum, other) => sum + other.offsetHeight, 0);
    if (others.length > 3 || (others.length === 3 && rail > 820)) others[0].classList.add("vd-story--foot");
    const room = Math.max(story.getBoundingClientRect().height, 400);
    /** Raise one size while the opener still fits its room and no word is wider than the column. */
    const grow = (property: string, unit: string, from: number, to: number, step: number) => {
      let best = from;
      for (let next = from; next <= to; next += step) {
        story.style.setProperty(property, next + unit);
        content.style.minHeight = "0";
        const fits = content.scrollWidth <= content.clientWidth + 1 && content.offsetHeight + 30 <= room;
        content.style.minHeight = "";
        if (!fits) break;
        best = next;
      }
      story.style.setProperty(property, best + unit);
    };
    // A breaking headline sits over the nameplate, so its deck takes the room instead.
    const headline = content.querySelector(".vd-headline");
    if (headline) grow("--extra-size", "px", Math.round(74 * Math.max(list.offsetWidth / 1104, .8)), 138, 2);
    grow("--extra-deck", "", 1, headline ? 1.3 : 2, .04);
  }

  let width = 0;
  // Fitting changes the height, so only a new width starts another fit.
  const observer = new ResizeObserver(() => {
    if (publication.offsetWidth === width) return;
    width = publication.offsetWidth;
    redraw();
  });
  observer.observe(publication);
  return { redraw, dispose: () => observer.disconnect() };
}
