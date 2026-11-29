/** Physical print strips for the Darkroom Contact Sheet. */
import { createElement } from "./dom.js";

/** Add a decorative film rebate below a print without numbering the story itself. */
function renderRebate(frame: number, hasFilmLabel = false): HTMLElement {
  const edge = createElement("div", "vd-proof-rebate");
  edge.setAttribute("aria-hidden", "true");
  edge.append(createElement("span", "vd-proof-frame", String(frame)));
  if (hasFilmLabel) edge.append(createElement("span", "vd-proof-film", "Safety Film"));
  edge.append(createElement("span", "vd-proof-exposure", `${frame}A`));
  return edge;
}

/** Pair complete prints on film strips, including a separate exposure for lead evidence. */
export function arrangeContactSheet(stories: HTMLElement): void {
  const articles = Array.from(stories.children);
  let frame = 0;
  let strip: HTMLElement | undefined;
  for (const article of articles) {
    const lead = article.classList.contains("vd-story--lead");
    if (!strip || lead || strip.childElementCount === 2) {
      strip = createElement("div", "vd-proof-strip");
      stories.append(strip);
    }
    strip.append(article);
    const content = article.querySelector(":scope > .vd-story-content");
    if (!content) continue;
    const frameNumber = ++frame;
    const analysis = content.querySelector(":scope > .vd-analysis-columns");
    const main = analysis?.querySelector(":scope > .vd-column-main");
    const evidence = analysis?.querySelector(":scope > .vd-evidence");
    if (analysis && main && evidence) {
      main.prepend(...Array.from(content.children).filter(element => element !== analysis));
      const print = createElement("div", "vd-proof-cell");
      main.classList.add("vd-proof-print", "vd-proof-press-copy");
      print.append(main, renderRebate(frameNumber, true));
      const dataPrint = createElement("div", "vd-proof-cell");
      evidence.classList.add("vd-proof-print", "vd-proof-crop");
      dataPrint.append(evidence, renderRebate(++frame));
      analysis.append(print, dataPrint);
    } else {
      content.classList.add("vd-proof-print");
      article.append(renderRebate(frameNumber, lead || strip.childElementCount === 2));
    }
    if (lead) strip = undefined;
  }
}
