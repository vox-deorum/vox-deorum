import clothSvg from "./families/textures/stamped-bark-cloth/cloth.svg?raw";

const svgNamespace = "http://www.w3.org/2000/svg";
const sheetMarkup = clothSvg.trim().replace(/^<svg[^>]*>\s*|\s*<\/svg>$/g, "");
const layers = [
  { id: "m-ground", title: "Ground", opacity: ".86" },
  { id: "m-fibres", title: "Fibre", opacity: ".55" },
] as const;

/** Draw one continuous texture using small filter regions sharing the sheet's origin. */
function drawCloth(height: number, shoulderScale: number, prefix: string): string {
  let cloth = sheetMarkup
    .replaceAll("__HEM_Y__", String(height - 128))
    .replaceAll('class="vd-cloth-shoulder"', `transform="scale(1 ${shoulderScale})"`);

  // Bounded regions prevent very tall pages from reducing the filters' raster resolution.
  // A few extra pixels of noise on each side of a cut preserve the fibre blur.
  const stripHeight = 768;
  for (const { id, title, opacity } of layers) {
    const pattern = new RegExp(`<filter id="${id}"[\\s\\S]*?</filter>`);
    const filter = cloth.match(pattern)![0];
    let definitions = "";
    let strips = "";
    for (let y = 0; y < height; y += stripHeight) {
      const bottom = Math.min(height, y + stripHeight);
      const filterTop = Math.max(0, y - 4);
      const filterBottom = Math.min(height, bottom + 4);
      const idAtY = `${id}-${y}`;
      definitions += filter.replace(`id="${id}"`, `id="${idAtY}"`)
        .replace('y="0" width="100%" height="100%"', `y="${filterTop}" width="100%" height="${filterBottom - filterTop}"`);
      definitions += `<clipPath id="${idAtY}-cut"><rect y="${y}" width="100%" height="${bottom - y}"/></clipPath>`;
      strips += `<rect width="100%" height="100%" clip-path="url(#${idAtY}-cut)" filter="url(#${idAtY})"/>`;
    }
    cloth = cloth.replace(pattern, definitions).replace(`<!-- ${title} layers -->`, `<g opacity="${opacity}">${strips}</g>`);
  }

  return cloth.replace(/(id="|href="#|url\(#)([a-z][a-z\d-]*)/g, `$1${prefix}-cloth-$2`);
}

/** Place the existing articles into the study's ruled pairs without changing their order. */
function arrangeClothReports(publication: HTMLElement): void {
  for (const list of publication.querySelectorAll<HTMLElement>(".vd-storylist")) {
    const stories = Array.from(list.children);
    const lead = list.dataset.layout === "ordinary"
      ? undefined : stories.find(story => story.classList.contains("vd-story--lead"));
    const reports = stories.filter(story => story !== lead);
    if (lead) {
      const columns = lead.querySelector(".vd-analysis-columns");
      const footer = columns?.querySelector(".vd-story-footer");
      if (columns && footer) columns.append(footer);
    }
    for (let i = 0; i < reports.length; i += 2) {
      const row = document.createElement("div");
      row.className = "vd-cloth-pair";
      row.append(...reports.slice(i, i + 2));
      list.append(row);
    }
  }
}

/** Mount the bark cloth behind the shared reader and fit its hem to the current page. */
export function mountStampedBarkCloth(publication: HTMLElement, prefix: string) {
  const masthead = publication.querySelector<HTMLElement>(".vd-masthead");
  const date = publication.querySelector<HTMLElement>(".vd-issue-date");
  if (masthead && date) masthead.append(date);
  const title = publication.querySelector<HTMLElement>(".vd-title");
  if (title) title.style.filter = `url(#${prefix}-cloth-inkedge)`;
  arrangeClothReports(publication);

  const drawing = document.createElementNS(svgNamespace, "svg");
  drawing.classList.add("vd-cloth-material");
  drawing.setAttribute("aria-hidden", "true");
  drawing.setAttribute("focusable", "false");
  publication.prepend(drawing);

  let lastGeometry = "";
  /** Refit the art after a page change, font load, or resize. */
  function redraw(): void {
    const bounds = drawing.getBoundingClientRect();
    const height = Math.ceil(bounds.height);
    if (!bounds.width || !height) return;
    const narrow = publication.offsetWidth <= 760;
    // The shoulder depends only on the masthead, so the header capture works with every page.
    const shoulderScale = Math.max(1, (masthead?.offsetHeight ?? 0) / (narrow ? 127 : 150));
    const geometry = `${height}/${shoulderScale}`;
    if (lastGeometry === geometry) return;
    lastGeometry = geometry;
    drawing.innerHTML = drawCloth(height, shoulderScale, prefix);
  }

  const observer = new ResizeObserver(redraw);
  observer.observe(publication);
  if (masthead) observer.observe(masthead);
  redraw();
  return { redraw, dispose: () => observer.disconnect() };
}
