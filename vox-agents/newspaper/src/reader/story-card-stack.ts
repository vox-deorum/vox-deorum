/** Story card furniture: progress segments, topic and turn, stickers, and ringed section tabs. */
import type { IssueDocument, IssueItem } from "../../../src/newspaper/contracts/issue.js";
import { createElement, resolveAssetUrl } from "./dom.js";
import { getStoryTopic } from "./story.js";

// Stickers for each topic; successive stories of one topic alternate between them.
const topicStickers: Readonly<Record<string, readonly string[]>> = {
  military: ["jet"], congress: ["congress"], science: ["science"], religion: ["religion"], culture: ["mask"],
  trade: ["trade", "ship"], economy: ["coins"], cities: ["town", "cities"], domestic: ["tap", "key"],
  international: ["globe"], politics: ["ballot"], news: ["news"],
};
// Shorter words for the two geographic desks.
const shortLabels: Readonly<Record<string, string>> = { domestic: "Home", international: "World" };

/** Add the card furniture to every story and the story ring to every section tab. */
export function dressStoryCards(
  issue: IssueDocument,
  pages: ReadonlyMap<string, HTMLElement>,
  tabs: ReadonlyMap<string, HTMLElement>,
  assetBaseUrl: string,
): void {
  const items = new Map(issue.items.map((item) => [item.id, item]));
  for (const [pageIndex, { id: pageId }] of issue.pages.entries()) {
    const stories = Array.from(pages.get(pageId)?.querySelectorAll<HTMLElement>(".vd-story[data-item-id]") ?? []);
    const used = new Map<string, number>();
    const topics: string[] = [];
    for (const [index, story] of stories.entries()) {
      const item = items.get(story.dataset.itemId ?? "");
      if (!item) continue;
      const [topic, label] = getStoryTopic(item.tags) ?? ["news", "News"];
      if (topic !== "news") topics.push(topic);
      const set = topicStickers[topic];
      const count = used.get(topic) ?? 0;
      used.set(topic, count + 1);
      const sticker = set[(count + (story.classList.contains("vd-story--lead") ? 1 : 0)) % set.length];
      dressStory(story, item, shortLabels[topic] ?? label, index, stories.length,
        createSticker(sticker, "vd-card-sticker", assetBaseUrl));
    }
    // The front page is the newspaper itself; other sections show their most common topic.
    const common = pageIndex === 0 ? undefined : mostCommon(topics);
    const ring = createElement("span", "vd-card-ring");
    ring.setAttribute("aria-hidden", "true");
    ring.style.setProperty("--n", String(Math.max(1, Math.min(8, stories.length))));
    ring.append(createSticker(topicStickers[common ?? "news"][0], "vd-card-thumb", assetBaseUrl));
    tabs.get(pageId)?.prepend(ring);
  }
}

/** Put the progress segments, topic, turn, and sticker on one story and wrap its headline. */
function dressStory(
  story: HTMLElement,
  item: IssueItem,
  label: string,
  index: number,
  total: number,
  sticker: HTMLImageElement,
): void {
  const bar = createElement("span", "vd-card-bar");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", `Story ${index + 1} of ${total}`);
  for (let segment = 0; segment < total; segment++) {
    bar.append(createElement("i", segment <= index ? "vd-card-seen" : undefined));
  }
  const head = createElement("div", "vd-card-head");
  head.append(createElement("span", "vd-card-tag", label));
  if (item.observedTurn !== undefined) head.append(createElement("span", "vd-card-turn", `Turn ${item.observedTurn}`));
  story.querySelector(".vd-story-content")?.prepend(bar, head, sticker);

  // An inline wrapper lets highlight strips follow each headline line; moving the nodes keeps live links.
  const headline = story.querySelector(".vd-headline");
  if (headline) {
    const strip = createElement("span");
    strip.append(...Array.from(headline.childNodes));
    headline.append(strip);
  }
  // Poll bars scale percentages only; any other value keeps a plain row.
  for (const row of Array.from(story.querySelectorAll<HTMLElement>(".vd-evidence tbody tr:not(.vd-missing)"))) {
    const value = /^(\d+(?:\.\d+)?)\s*%$/.exec(row.querySelector("td")?.textContent?.trim() ?? "");
    if (value && Number(value[1]) <= 100) row.style.setProperty("--v", `${value[1]}%`);
  }
}

/** Build one decorative drawing; the printed topic label already names it. */
function createSticker(name: string, className: string, assetBaseUrl: string): HTMLImageElement {
  const image = createElement("img", className);
  image.alt = "";
  const url = resolveAssetUrl(assetBaseUrl, `story-card-stack.sticker-${name}`);
  if (url) image.src = url;
  return image;
}

/** Return the most frequent topic, preferring the earlier one in a tie. */
function mostCommon(topics: readonly string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const topic of topics) counts.set(topic, (counts.get(topic) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}
