/** Paint the hoofprint trail that leads through the Winter Count Hide's reports, and animals in the open skin. */
import herd from "./families/textures/winter-count-hide/herd.svg?raw";
import fox from "./families/textures/winter-count-hide/fox.svg?raw";
import grazer from "./families/textures/winter-count-hide/trail-grazer.svg?raw";
import hare from "./families/textures/winter-count-hide/hare.svg?raw";
import reeds from "./families/textures/winter-count-hide/reeds.svg?raw";

const svgNamespace = "http://www.w3.org/2000/svg";
const figures = { herd, fox, grazer, hare, reeds };

type Point = [number, number];

/** One report's edges inside the story list. */
interface Cell {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Repeatable random numbers, so a page keeps its marks on every redraw. */
function seeded(state: number): () => number {
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

/** Round a polyline's corners into a walked curve and return points every few pixels. */
function walk(corners: Point[], radius: number): Point[] {
  const points: Point[] = [corners[0]];
  /** Add a point unless the walk already stands there. */
  const add = (x: number, y: number) => {
    const [lastX, lastY] = points[points.length - 1];
    if (Math.hypot(lastX - x, lastY - y) > .5) points.push([x, y]);
  };
  for (let i = 1; i < corners.length; i++) {
    const from = corners[i - 1], corner = corners[i], to = corners[i + 1];
    const before = Math.hypot(corner[0] - from[0], corner[1] - from[1]) || 1;
    const after = to ? Math.hypot(to[0] - corner[0], to[1] - corner[1]) || 1 : 0;
    const bend = to ? Math.min(radius, before / 2, after / 2) : 0;
    const start = points[points.length - 1];
    const enter: Point = [corner[0] + (from[0] - corner[0]) * bend / before, corner[1] + (from[1] - corner[1]) * bend / before];
    const steps = Math.max(1, Math.round(Math.hypot(enter[0] - start[0], enter[1] - start[1]) / 3));
    for (let k = 1; k <= steps; k++) add(start[0] + (enter[0] - start[0]) * k / steps, start[1] + (enter[1] - start[1]) * k / steps);
    if (!to) break;
    const leave: Point = [corner[0] + (to[0] - corner[0]) * bend / after, corner[1] + (to[1] - corner[1]) * bend / after];
    for (let k = 1; k <= 16; k++) {
      const t = k / 16, u = 1 - t;
      add(u * u * enter[0] + 2 * u * t * corner[0] + t * t * leave[0], u * u * enter[1] + 2 * u * t * corner[1] + t * t * leave[1]);
    }
  }
  return points;
}

/** Print cloven hooves in pairs along the walked curve. */
function printHooves(points: Point[], size: number, random: () => number): string {
  const step = 21;
  const total = points.reduce((sum, [x, y], i) => i ? sum + Math.hypot(x - points[i - 1][0], y - points[i - 1][1]) : 0, 0);
  const phase = random() * 6;
  let walked = 0, next = step * .3, side = 1, prints = "";
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    walked += Math.hypot(x - points[i - 1][0], y - points[i - 1][1]);
    if (walked < next) continue;
    next += step * (.88 + random() * .24);
    side = -side;
    const ahead = points[Math.min(points.length - 1, i + 3)], behind = points[Math.max(0, i - 3)];
    const angle = Math.atan2(ahead[1] - behind[1], ahead[0] - behind[0]);
    // The walk drifts a little from side to side and settles before it arrives.
    const drift = 8 * Math.sin(walked / 61 + phase) * Math.min(1, (total - walked) / 70, walked / 50);
    const offset = side * size * .52 + (random() - .5) * 1.8 + drift, scale = size / 14 * (.92 + random() * .16);
    const turn = angle * 180 / Math.PI + 90 + (random() - .5) * 13;
    // Two halves of one hoof, points forward; the pressed heel is wider than the toe.
    prints += `<g transform="translate(${(x - Math.sin(angle) * offset).toFixed(1)} ${(y + Math.cos(angle) * offset).toFixed(1)}) rotate(${turn.toFixed(1)}) scale(${scale.toFixed(2)})" fill-opacity="${(.68 + random() * .3).toFixed(2)}">`
      + '<path d="M-.7 -7.4 Q-5.4 -4.6 -5.7 1.2 Q-5.9 6.2 -3.1 6.4 Q-1 6.3 -1 2.4 Q-1.3 -2.6 -.7 -7.4Z"/><path d="M.9 -7 Q5.6 -4 5.6 1.5 Q5.7 6.6 3.2 6.6 Q1.2 6.4 1.2 2.6 Q1.6 -2.4 .9 -7Z"/></g>';
  }
  return prints;
}

/** Return the right edge of the lead's printed text, so an animal can stand beside it. */
function textEdge(lead: HTMLElement, left: number): number {
  const parts = lead.querySelectorAll(".vd-headline, .vd-deck, .vd-prose, .vd-story-art, .vd-evidence, .vd-story-links");
  return Math.max(0, ...Array.from(parts).flatMap(part => {
    const range = document.createRange();
    range.selectNodeContents(part);
    return Array.from(range.getClientRects(), rect => rect.right - left);
  }));
}

/** Keep one painted trail in the visible story list. */
export function createHideTrail(publication: HTMLElement, prefix: string) {
  const art = document.createElementNS(svgNamespace, "svg");
  art.setAttribute("class", "vd-hide-trail");
  art.setAttribute("aria-hidden", "true");
  const paint = `${prefix}-trail-paint`;

  /** Paint the trail for the reports on the visible page. */
  return function redraw(): void {
    const page = publication.querySelector<HTMLElement>(".vd-page:not([hidden])");
    const list = page?.querySelector<HTMLElement>(".vd-storylist");
    const box = list?.getBoundingClientRect();
    if (!page || !list || !box?.width) return;
    if (art.parentElement !== list) list.append(art);
    const stories = Array.from(list.querySelectorAll<HTMLElement>(":scope > .vd-story"));
    const cells = stories.map((story): Cell => {
      const rect = story.getBoundingClientRect();
      return { left: rect.left - box.left, right: rect.right - box.left, top: rect.top - box.top, bottom: rect.bottom - box.top };
    });
    const wide = publication.getBoundingClientRect().width > 760;
    const random = seeded(907 + Array.from(page.parentElement!.children).indexOf(page));
    const width = box.width, height = box.height, gap = parseFloat(getComputedStyle(list).rowGap) / 2;
    const animals: string[] = [];
    const trails: Point[][] = [];

    /** Stand an animal in an open patch, as large as fits. */
    const stand = (name: keyof typeof figures, left: number, top: number, right: number, bottom: number, largest: number, flip = false) => {
      const size = Math.min(largest, right - left, (bottom - top) * 1.5);
      if (size < 80) return;
      const drawing = figures[name].replace(/^<svg[^>]*>|<\/svg>\s*$/g, "");
      animals.push(`<g transform="translate(${((left + right) / 2).toFixed(1)} ${((top + bottom) / 2).toFixed(1)}) scale(${(flip ? -size : size) / 90} ${size / 90}) translate(-45 -30)">${drawing}</g>`);
    };

    if (!wide) {
      // Stacked: the walk crosses from one side to the other between reports.
      cells.slice(1).forEach((cell, i) => {
        const y = cell.top - gap;
        trails.push(i % 2 ? [[width, y], [0, y]] : [[0, y], [width, y]]);
      });
    } else {
      // One walk: over the right-hand report, down its far side, back between the rows,
      // round the next left-hand report, and out along the foot.
      const led = cells[0] !== undefined && cells[0].right - cells[0].left > width * .7;
      const [first, second, third, fourth] = led ? cells.slice(1) : cells;
      const end = Math.max(...cells.map(cell => cell.bottom)), foot = height - 50;
      if (first && second) {
        const edge = second.right + (width - second.right) / 2 + 5;
        const path: Point[] = led ? [[4, first.top - gap], [edge, first.top - gap]] : [[second.left - 34, 14], [edge, 14]];
        /** Fill the skin left open under a short report. */
        const under = (cell: Cell, floor: number, name: keyof typeof figures, flip = false) => {
          if (floor - cell.bottom > 84) stand(name, cell.left + (cell.right - cell.left) * .15, cell.bottom + 12, cell.right - 20, floor, 150, flip);
        };
        const floor = third ? third.top - gap - 22 : end;
        if (third && fourth) {
          const near = third.left / 2 - 4, back = third.top - gap + 4;
          path.push([edge, back], [near, back], [near, end + 40], [width * .5, end + 40], [width * .59, foot + 8]);
          // The herd waits where the walk ends.
          stand("herd", width * .62, Math.max(fourth.bottom + 12, height - 156), width - 6, height + 8, 230);
          if (floor - first.bottom > 200) {
            // A very short first report leaves room for a grazing animal by the water.
            const y = first.bottom + (floor - first.bottom) * .52;
            stand("grazer", first.left + 30, y - 85, first.left + 280, y + 85, 235, true);
            stand("reeds", first.left + 300, y - 40, first.left + 450, y + 80, 150);
          } else {
            under(first, floor, "reeds");
          }
          under(third, end + 10, "fox");
          if (height - 156 - fourth.bottom > 100) under(fourth, height - 160, "reeds");
        } else {
          path.push([edge, end + 40], [width * .56, end + 40], [width * .47, foot + 8]);
          stand("herd", 20, Math.max(first.bottom + 12, height - 190), width * .42, height + 8, 270, true);
        }
        trails.push(path);
        under(second, floor, "hare", true);
      }
      if (led) {
        const right = textEdge(stories[0], box.left);
        if (width - right > 130) stand("fox", Math.max(right, 700) + 24, cells[0].top, width, cells[0].bottom, 190, true);
      }
    }

    // Displaced edges, a soft halo, and patchy density make the marks read as brushed pigment.
    art.innerHTML = `<defs><filter id="${paint}" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB">`
      + '<feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="2" seed="11" result="grit"/>'
      + '<feDisplacementMap in="SourceGraphic" in2="grit" scale="2.4" xChannelSelector="R" yChannelSelector="G" result="rough"/>'
      + '<feGaussianBlur in="rough" stdDeviation="1.4" result="soft"/>'
      + '<feComponentTransfer in="soft" result="halo"><feFuncA type="linear" slope=".35"/></feComponentTransfer>'
      + '<feTurbulence type="fractalNoise" baseFrequency=".05" numOctaves="2" seed="5" result="patch"/>'
      + '<feColorMatrix in="patch" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -.8 0 0 0 1.3" result="density"/>'
      + '<feComposite in="rough" in2="density" operator="in" result="uneven"/>'
      + '<feMerge><feMergeNode in="halo"/><feMergeNode in="uneven"/></feMerge></filter></defs>'
      + `<g filter="url(#${paint})"><g fill="#7c2f1c">${trails.map(trail => printHooves(walk(trail, 50), wide ? 14 : 12, random)).join("")}</g>${animals.join("")}</g>`;
  };
}
