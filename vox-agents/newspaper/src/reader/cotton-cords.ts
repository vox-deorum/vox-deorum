/** Draw the Knotted Cord Account's illustration from the positions of the copy. */
const svgNamespace = "http://www.w3.org/2000/svg";

const dyes = new Map([
  ["military", "#74302a"], ["congress", "#8a6a35"], ["science", "#4f6d70"],
  ["religion", "#a5772f"], ["culture", "#9b3140"], ["trade", "#8b4a2c"],
  ["economy", "#5e3e27"], ["cities", "#4f5a39"], ["domestic", "#566a72"],
  ["international", "#36506a"], ["politics", "#6c3a52"],
]);

/** Add an SVG shape to the decoration. */
function shape(parent: SVGElement, tag: string, attrs: Record<string, string | number>): void {
  const element = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  parent.append(element);
}

/** Stroke a cotton strand with a dark edge and twisted highlights. */
function strand(parent: SVGElement, d: string, color: string, width: number, ply: string): void {
  const line = { d, fill: "none", "stroke-linecap": "round" };
  shape(parent, "path", { ...line, stroke: "#45301d", "stroke-width": width + 1, "stroke-opacity": .56 });
  shape(parent, "path", { ...line, stroke: color, "stroke-width": width });
  shape(parent, "path", { ...line, stroke: ply, "stroke-width": width });
}

/** Draw the loose threads at the end of a strand. */
function fray(parent: SVGElement, x: number, y: number, color: string, width: number): void {
  for (let i = -2; i <= 2; i++) {
    const start = x + i * width / 5;
    shape(parent, "path", {
      d: `M${start} ${y - 2} q${i * .4} 4 ${i * 1.3 - .6} ${5 + (i + 3) % 4}`,
      stroke: color, "stroke-width": .65, fill: "none", "stroke-opacity": .73,
    });
  }
}

/** Tie a long wrapped knot at a headline or a short knot at a paragraph. */
function knot(parent: SVGElement, x: number, y: number, color: string, width: number, wraps: number): void {
  const rx = width * .78;
  const ry = wraps + width * .49;
  shape(parent, "ellipse", {
    cx: x, cy: y, rx, ry, fill: color, stroke: "#45301d", "stroke-width": .7,
  });
  for (let i = 0; i < wraps; i++) {
    const at = y + (i - (wraps - 1) / 2) * 1.8;
    shape(parent, "path", {
      d: `M${x - rx + .7} ${at + .7} q${rx} -.2 ${rx * 2 - 1.4} -1.4`,
      stroke: "#f6dfb8", "stroke-opacity": .42, "stroke-width": .85, fill: "none",
    });
  }
}

/** Keep the hanging strands in their own gutter while the page reflows. */
export function mountCottonCords(publication: HTMLElement, instancePrefix: string) {
  const art = document.createElementNS(svgNamespace, "svg");
  art.setAttribute("class", "vd-cotton-cords");
  art.setAttribute("aria-hidden", "true");
  publication.prepend(art);
  const plyId = instancePrefix + "-cotton-ply";
  const ply = `url(#${plyId})`;
  const defs = document.createElementNS(svgNamespace, "defs");
  const pattern = document.createElementNS(svgNamespace, "pattern");
  pattern.id = plyId;
  pattern.setAttribute("width", "4");
  pattern.setAttribute("height", "4");
  pattern.setAttribute("patternUnits", "userSpaceOnUse");
  pattern.setAttribute("patternTransform", "rotate(-37)");
  shape(pattern, "path", { d: "M.5 0V4", stroke: "#ffeac9", "stroke-opacity": .29, "stroke-width": 1.6 });
  shape(pattern, "path", { d: "M2 0V4", stroke: "#432e1a", "stroke-opacity": .24, "stroke-width": .8 });
  defs.append(pattern);
  const drawing = document.createElementNS(svgNamespace, "g");
  art.append(defs, drawing);

  /** Redraw the carrier, pendant cords and knots for the visible story list. */
  function redraw(): void {
    const list = publication.querySelector(".vd-page:not([hidden]) .vd-storylist");
    const header = publication.querySelector(".vd-header");
    if (!list || !header) return;
    const paper = publication.getBoundingClientRect();
    if (paper.width === 0) return;
    const rail = header.getBoundingClientRect().bottom - paper.top + 6;
    const left = 6;
    const right = paper.width - 13;
    const carrierColor = "#ba9c72";
    const carrierWidth = paper.width > 760 ? 8 : 6.5;
    const carrier = (x: number) => rail + 3.2 * Math.sin(Math.PI * (x - left) / (right - left)) + .7 * Math.sin(x / 66);
    const loops = new Map<number, { y: number; color: string }>();
    const columns = new Map<number, HTMLElement[]>();
    for (const story of list.querySelectorAll<HTMLElement>(":scope > .vd-story")) {
      const x = Math.round(story.getBoundingClientRect().left - paper.left);
      const column = columns.get(x) ?? [];
      column.push(story);
      columns.set(x, column);
    }
    const layer = document.createElementNS(svgNamespace, "g");
    const lead = list.querySelector(".vd-story--lead")?.getBoundingClientRect();
    for (const [leftEdge, stories] of columns) {
      const gutter = parseFloat(getComputedStyle(stories[0]).paddingLeft);
      const atText = leftEdge + gutter - 12;
      const spacing = Math.min(7, (gutter - 16) / Math.max(1, stories.length - 1));
      // A short carrier branches off below a full-width lead; right pendants never cross its copy.
      let branch: number | undefined;
      if (lead && lead.right - paper.left > leftEdge + gutter && lead.left - paper.left + 5 < leftEdge) {
        const tie = lead.left - paper.left + gutter - 12;
        branch = lead.bottom - paper.top + 2;
        strand(layer, `M${tie} ${branch - 9} Q${tie + 6} ${branch - 2} ${tie + 16} ${branch - 2} Q${leftEdge - 60} ${branch + 2} ${atText + 5} ${branch}`, carrierColor, 4, ply);
        fray(layer, atText + 5, branch, carrierColor, 3);
      }
      stories.forEach((story, index) => {
        const start = atText - index * spacing;
        const rect = story.getBoundingClientRect();
        const top = rect.top - paper.top;
        const end = rect.bottom - paper.top - 3;
        const startY = branch ?? carrier(start);
        const bend = Math.max(startY, top - 11);
        const y = (element: Element) => element.getBoundingClientRect().top - paper.top;
        const topic = story.querySelector<HTMLElement>(".vd-story-topic")?.dataset.topic;
        const color = dyes.get(topic ?? "") ?? "#ad916c";
        const w = story.classList.contains("vd-story--lead") ? 6 : 4.7;
        const curve = index ? `V${bend} C${start} ${bend + 7} ${atText} ${top - 1} ${atText} ${top + 6}` : "";
        strand(layer, `M${start} ${startY}${curve} Q${atText - 2} ${(top + end) / 2} ${atText} ${end}`, color, w, ply);
        fray(layer, atText, end, color, w);
        loops.set(start, { y: startY, color });
        const headline = story.querySelector(".vd-headline");
        if (headline) knot(layer, atText, y(headline) + 12, color, w, 4);
        for (const p of story.querySelectorAll(".vd-prose > p")) {
          knot(layer, atText - .7, y(p) + 9, color, w, 1);
        }
        const prior = story.querySelector(".vd-story-links .vd-text-link");
        if (prior) {
          const tie = y(prior) + 6;
          strand(layer, `M${atText - .5} ${tie - 16} q6 2 6 12 v12`, color, 2.6, ply);
          knot(layer, atText + 5.5, tie - 2, color, 2.6, 1);
          knot(layer, atText + 5.5, tie + 1.7, color, 2.6, 1);
          fray(layer, atText + 5.5, tie + 8, color, 2.6);
        }
      });
    }
    for (const fraction of [.14, .25, .39, .62, .81, .92]) {
      const x = left + (right - left) * fraction;
      if (Array.from(loops.keys()).some((loop) => Math.abs(loop - x) < 17)) continue;
      const end = carrier(x) + 8 + Math.round(x) % 9;
      strand(layer, `M${x} ${carrier(x)} q-2 4 -1 ${end - carrier(x)}`, "#ae906a", 2.9, ply);
      fray(layer, x - 1, end, "#ae906a", 2.9);
      loops.set(x, { y: carrier(x), color: "#ae906a" });
    }
    let path = `M${left} ${carrier(left)}`;
    for (let x = left + 12; x < right; x += 12) path += ` L${x} ${carrier(x)}`;
    path += ` L${right} ${carrier(right)} q5 0 5 11`;
    strand(layer, path, carrierColor, carrierWidth, ply);
    knot(layer, left, carrier(left), carrierColor, carrierWidth * .62, 2);
    fray(layer, right + 5, carrier(right) + 11, carrierColor, carrierWidth);
    for (const [x, { y, color }] of loops) {
      strand(layer, `M${x - 2} ${y + 3} q-1 -9 2 -9 q3 -1 2 8`, color, 2.1, ply);
    }
    drawing.replaceChildren(layer);
  }

  const observer = new ResizeObserver(redraw);
  observer.observe(publication);
  for (const list of publication.querySelectorAll(".vd-storylist")) observer.observe(list);
  return { redraw, dispose: () => observer.disconnect() };
}
