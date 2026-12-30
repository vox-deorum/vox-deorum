/** Draw the Knotted Cord Account's main cord and the two strands that carry its reports, from the measured page. */
const svgNamespace = "http://www.w3.org/2000/svg";

const dyes = new Map([
  ["military", "#74302a"], ["congress", "#8a6a35"], ["science", "#4f6d70"],
  ["religion", "#a5772f"], ["culture", "#9b3140"], ["trade", "#8b4a2c"],
  ["economy", "#5e3e27"], ["cities", "#4f5a39"], ["domestic", "#566a72"],
  ["international", "#36506a"], ["politics", "#6c3a52"],
]);
const undyed = "#8d6f4b";
const carrierColor = "#ba9c72";
const plainCords = ["#b3946a", "#8d6f4b", "#c4aa80", "#9c5b3c", "#6f6a4c"];

type Point = [number, number];
type Curve = [Point, Point, Point, Point];

/** One report's place inside the story list. */
interface Report {
  story: HTMLElement;
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Distance from the report's edge to its text. */
  gutter: number;
  dye: string;
  headline: number;
  paragraphs: number[];
}

/** Round to one decimal place to keep path data short. */
const f = (value: number) => value.toFixed(1);

/** Repeatable random numbers, so a page keeps its cords on every redraw. */
function seeded(state: number): () => number {
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

/** Return the point at one share of a cubic curve. */
function pointAt([a, b, c, d]: Curve, t: number): Point {
  const u = 1 - t;
  /** Blend one coordinate of the four control points. */
  const blend = (k: 0 | 1) => u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t * t * t * d[k];
  return [blend(0), blend(1)];
}

/** Draw the loose threads at a cut end. */
function fray(x: number, y: number, color: string, width: number, lean = 0): string {
  return [-2, -1, 0, 1, 2].map(i =>
    `<path d="M${f(x + i * width / 5)} ${f(y - 2)} q${f(i * .5 + lean * 3)} 4 ${f(i * 1.5 + lean * 7)} ${f(6 + (i + 3) % 4)}" stroke="${color}" stroke-width=".8" stroke-opacity=".85"/>`).join("");
}

/** Tie one wrapped knot, turned with its cord. */
function knot(x: number, y: number, color: string, width: number, wraps: number, turn = 0): string {
  const rx = width * .86 + .5, ry = wraps * 1.05 + width * .52;
  let art = `<g transform="translate(${f(x)} ${f(y)}) rotate(${f(turn)})"><ellipse rx="${f(rx)}" ry="${f(ry)}" fill="${color}" stroke="#3f2c1b" stroke-opacity=".75" stroke-width=".8"/>`;
  for (let i = 0; i < wraps; i++) {
    const at = (i - (wraps - 1) / 2) * 2.05;
    art += `<path d="M${f(-rx + .8)} ${f(at + .8)} q${f(rx)} -.4 ${f(rx * 2 - 1.6)} -1.7" stroke="#f6dfb8" stroke-opacity=".5" stroke-width=".9"/>`;
  }
  return art + "</g>";
}

/** Return the right edge of a report's text. */
function textEdge(story: HTMLElement, left: number): number {
  const parts = story.querySelectorAll(".vd-headline, .vd-deck, .vd-prose, .vd-votes, .vd-story-art, .vd-evidence");
  return Math.max(...Array.from(parts).flatMap(part => {
    const range = document.createRange();
    range.selectNodeContents(part);
    return Array.from(range.getClientRects(), rect => rect.right - left);
  }));
}

/** Keep the cords beside the copy while the page reflows. */
export function mountCottonCords(publication: HTMLElement, instancePrefix: string) {
  const art = document.createElementNS(svgNamespace, "svg");
  art.setAttribute("class", "vd-cotton-cords");
  art.setAttribute("aria-hidden", "true");
  const ply = `${instancePrefix}-cotton-ply`;

  /** Twist one cotton strand: worn edge, dye, ply. */
  const strand = (d: string, color: string, width: number) =>
    `<path d="${d}" stroke="#3f2c1b" stroke-opacity=".5" stroke-width="${width + 1.2}"/><path d="${d}" stroke="${color}" stroke-width="${width}"/><path d="${d}" stroke="url(#${ply})" stroke-width="${width}"/>`;
  /** Loop a cord over the one that carries it. */
  const hitch = (x: number, y: number, color: string, width: number) =>
    strand(`M${f(x - width * .7)} ${f(y + 7)} C${f(x - width * 1.1)} ${f(y - 8)} ${f(x + width * 1.1)} ${f(y - 9)} ${f(x + width * .7)} ${f(y + 6)}`, color, width * .72);

  /** Measure the reports on a page. */
  function readReports(list: HTMLElement, box: DOMRect): Report[] {
    return Array.from(list.querySelectorAll<HTMLElement>(":scope > .vd-story"), story => {
      const rect = story.getBoundingClientRect();
      /** Return an element's top inside the list. */
      const top = (element: Element | null) => (element ?? story).getBoundingClientRect().top - box.top;
      const topic = story.querySelector<HTMLElement>(".vd-story-topic")?.dataset.topic;
      return {
        story,
        left: rect.left - box.left, right: rect.right - box.left, top: rect.top - box.top, bottom: rect.bottom - box.top,
        gutter: parseFloat(getComputedStyle(story).paddingLeft),
        dye: dyes.get(topic ?? "") ?? undyed,
        headline: top(story.querySelector(".vd-headline")),
        paragraphs: Array.from(story.querySelectorAll(".vd-prose > p"), top),
      };
    });
  }

  /** Redraw the cords for the visible page. */
  function redraw(): void {
    const page = publication.querySelector<HTMLElement>(".vd-page:not([hidden])");
    const list = page?.querySelector<HTMLElement>(".vd-storylist");
    const box = list?.getBoundingClientRect();
    if (!page || !list || !box?.width) return;
    if (art.parentElement !== list) list.append(art);
    const reports = readReports(list, box);
    if (!reports.length) return;
    const wide = publication.getBoundingClientRect().width > 760, width = box.width, height = box.height;
    const random = seeded(4021 + Array.from(page.parentElement!.children).indexOf(page));
    // A lead hangs alone across the top. Its cord carries the one that holds the two strands.
    const led = wide && reports[0].right - reports[0].left > width * .7;
    const top = led ? reports[0].bottom + 24 : wide ? 12 : 15;
    // The main cord falls from the first strand to the second, never quite even.
    // Keep its drop in step with --fall in knotted-cord-account.css.
    const upper = (x: number) => 11 + 5 * Math.sin(Math.PI * x / width) + 1.3 * Math.sin(x / 43) + .7 * Math.sin(x / 17);
    const cord = (x: number) => {
      const t = Math.max(0, Math.min(1, x / width));
      const drop = wide ? 62 * (1 - Math.cos(Math.PI * Math.min(1, t * 1.16))) / 2 + 10 * Math.sin(Math.PI * t) : 7 * Math.sin(Math.PI * t);
      return top + drop + 1.3 * Math.sin(x / 47) + .7 * Math.sin(x / 19);
    };
    let under = "", over = "";

    /** Hang one cord straight down a gutter, then let it swing into the space below. */
    const hang = (x: number, from: number, straightTo: number, toX: number, endY: number, color: string, w: number): Curve => {
      const bow = (random() - .5) * 3, drop = endY - straightTo;
      const swing: Curve = [[x, straightTo], [x + (random() - .5) * 2, straightTo + drop * .42], [toX - (toX - x) * .16, straightTo + drop * .5], [toX, endY]];
      under += strand(`M${f(x)} ${f(from)} Q${f(x + bow)} ${f((from + straightTo) / 2)} ${f(x)} ${f(straightTo)} C${swing.slice(1).map(p => p.map(f).join(" ")).join(" ")}`, color, w)
        + fray(toX, endY, color, w, Math.max(-.6, Math.min(.6, (toX - x) / Math.max(60, drop) * .4)));
      if (drop <= 34) return swing;
      // Units near the end, tens above them, as on a counted cord.
      for (const [start, count] of [[.5, 1 + Math.floor(random() * 3)], [.8, 1 + Math.floor(random() * 4)]]) {
        for (let k = 0; k < count; k++) {
          const t = start + k * 7.5 / drop;
          if (t > .95) break;
          const at = pointAt(swing, t), next = pointAt(swing, Math.min(1, t + .03));
          over += knot(at[0], at[1], color, w, 1, -Math.atan2(next[0] - at[0], next[1] - at[1]) * 57.3);
        }
      }
      return swing;
    };
    /** Hang a cord from the main cord by a loop. */
    const hangFromCord = (x: number, straightTo: number, toX: number, endY: number, color: string, w: number): Curve => {
      const swing = hang(x, cord(x), straightTo, toX, endY, color, w);
      over += hitch(x, cord(x), color, w);
      return swing;
    };
    /** Tie a report on with counted knots in its own dye: one for the first report, two for the second. */
    const tie = (report: Report, x: number) => {
      const count = reports.indexOf(report) + 1, y = report.headline + 14, end = y + (count - 1) * 14;
      over += strand(`M${f(x + 3)} ${f(end + 1)} Q${f(x + 8)} ${f(end + 5)} ${f(x + 8)} ${f(end + 13)}`, report.dye, 2.6) + fray(x + 8, end + 13, report.dye, 2.4);
      for (let k = 0; k < count; k++) over += knot(x + (random() - .5), y + k * 14, report.dye, 10.5, 2, (random() - .5) * 10);
    };

    /** Hang the lead from its own cord, whose end is tied round the cord that carries the strands. */
    const hangLead = (report: Report) => {
      const x = report.left + report.gutter - 19, y = cord(x);
      under += strand(`M${f(x)} ${f(upper(x))} Q${f(x + 1.5)} ${f(y / 2)} ${f(x)} ${f(y)}`, report.dye, 8.4);
      over += hitch(x, upper(x), report.dye, 8.4) + knot(x, y, report.dye, 9.5, 5);
      tie(report, x);
      // Plain counted cords hang in the cloth the lead leaves open.
      const right = textEdge(report.story, box.left);
      const lengths = [.92, .7, .82, .6, .95, .76, .66, .88, .72];
      for (let at = width - 34, k = 0; at > right + 50 && k < lengths.length; k++, at -= k % 3 ? 15 + random() * 4 : 52) {
        const from = upper(at), color = plainCords[(k * 2 + 1) % plainCords.length], w = 3.2 + random() * 1.3;
        hang(at, from, from + 8, at + (random() - .5) * 8, from + (report.bottom - from - 4) * lengths[k], color, w);
        over += hitch(at, from, color, w);
      }
    };

    /** Carry whole reports down two thick strands, parted by a curtain of plain cords. */
    const hangStrands = (hung: Report[]) => {
      const split = hung.findIndex(report => report.left > width / 3);
      const strands = split < 0 ? [hung] : [hung.slice(0, split), hung.slice(split)];
      const floor = height - 8;
      strands.forEach((tied, k) => {
        const first = tied[0], last = tied[tied.length - 1], x = first.left + first.gutter - 19, room = floor - last.bottom;
        // One thick cord carries the whole strand, past every report on it.
        const spread = Math.min(230, 26 + room * .5);
        const own = hangFromCord(x, last.bottom + 2, x + spread, floor - 4, first.dye, 8.4);
        // The more cloth a short strand leaves, the more branches fan out at its end.
        const branches = [[.2, -.1, .34], [.36, .42, .14], [.3, .72, .2], [.46, 1.25, .1], [.4, 1.6, .3]].slice(0, room < 90 ? 0 : room < 200 ? 2 : 5);
        branches.forEach(([t, reach, rise], q) => {
          const at = pointAt(own, t);
          hang(at[0], at[1], at[1] + 5, x + spread * reach, floor - room * rise, q === 3 ? first.dye : plainCords[(k + q * 2 + 1) % plainCords.length], 3 + q % 2);
        });
        // A thinner cord keeps it company and stops where it likes.
        const beside = x - 11, from = cord(beside), end = cord(x) + (height - cord(x)) * (k ? .62 : .74), color = plainCords[k + 1];
        under = strand(`M${f(beside)} ${f(from)} Q${f(beside - 2)} ${f((from + end) / 2)} ${f(beside)} ${f(end)}`, color, 3.6) + fray(beside, end, color, 3.6) + under;
        tied.forEach(report => tie(report, x));
      });
      if (strands.length < 2) return;
      // The curtain: plain counted cords that part the two strands.
      const left = strands[0][0].right + 14, right = strands[1][0].left + strands[1][0].gutter - 48, count = right - left > 40 ? 4 : 3;
      for (let k = 0; k < count; k++) {
        const x = left + (right - left) * k / (count - 1) + (random() - .5) * 3, from = cord(x);
        const length = (floor - from) * [.93, .8, .97, .86][k], w = 3.2 + random() * 1.3;
        hangFromCord(x, from + 8, x + (random() - .5) * 10, from + length, plainCords[[0, 3, 2, 4][k]], w);
      }
    };

    if (wide) {
      if (led) hangLead(reports[0]);
      const hung = led ? reports.slice(1) : reports;
      if (hung.length) hangStrands(hung);
    } else {
      // Stacked: every report still hangs from the one cord; each cord moves to the text when its turn comes.
      const text = reports[0].left + reports[0].gutter - 13, step = Math.min(6.5, 28 / Math.max(1, reports.length - 1));
      reports.forEach((report, i) => {
        const x = text - i * step, y = cord(x), end = report.bottom + (i < reports.length - 1 ? 6 : 22), { dye } = report;
        const bend = i ? `V${f(report.top - 24)} C${f(x)} ${f(report.top - 8)} ${f(text)} ${f(report.top - 14)} ${f(text)} ${f(report.top + 4)}` : "";
        under = strand(`M${f(x)} ${f(y)} ${bend} L${f(text)} ${f(end)}`, dye, 4.4) + fray(text, end, dye, 4.4) + under;
        over += knot(text, report.headline + 13, dye, 4.6, 4) + report.paragraphs.map(at => knot(text, at + 11, dye, 4.4, 1)).join("") + hitch(x, y, dye, 4.4);
      });
    }

    const carrierWidth = wide ? 11 : 8;
    /** Draw one carrying cord from a tied start to a frayed, drooping end. */
    const carrier = (y: (x: number) => number) => {
      let d = `M-2 ${f(y(-2) + 1)}`;
      for (let x = 8; x < width - 6; x += 8) d += ` L${x} ${f(y(x))}`;
      return strand(`${d} Q${f(width + 1)} ${f(y(width) + 1)} ${f(width - 1)} ${f(y(width) + 17)}`, carrierColor, carrierWidth)
        + knot(3, y(3), "#a98a60", carrierWidth * .75, 4, 90) + fray(width - 1, y(width) + 18, carrierColor, carrierWidth);
    };
    const carriers = (led ? carrier(upper) : "") + (led && reports.length === 1 ? "" : carrier(cord));
    art.innerHTML = `<defs><pattern id="${ply}" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(-37)">`
      + '<path d="M.5 0V4" stroke="#ffeac9" stroke-opacity=".32" stroke-width="1.6"/><path d="M2 0V4" stroke="#432e1a" stroke-opacity=".27" stroke-width=".8"/></pattern></defs>'
      + `<g fill="none" stroke-linecap="round">${under}${carriers}${over}</g>`;
  }

  const observer = new ResizeObserver(redraw);
  observer.observe(publication);
  for (const list of publication.querySelectorAll(".vd-storylist")) observer.observe(list);
  return { redraw, dispose: () => observer.disconnect() };
}
