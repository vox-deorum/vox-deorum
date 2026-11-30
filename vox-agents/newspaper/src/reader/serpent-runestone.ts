/** The painted runestone is drawn once behind the masthead and the active page. */
type Point = [number, number];
type BandPoint = [number, number, number];
type Ribbon = { left: Point[]; right: Point[] };
type Edges = { left: number; right: number; top: number; bottom: number };

/** Returns a unit vector. */
function unit(x: number, y: number): Point { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; }

/** Eases a 0 to 1 value with soft ends. */
function smooth(t: number): number { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }

/** Formats a point list as SVG path data. */
function pd(pts: Point[]): string { return "M" + pts.map(function (q) { return q[0].toFixed(1) + " " + q[1].toFixed(1); }).join("L"); }

/** Formats one point for path data. */
function pt(x: number, y: number): string { return x.toFixed(1) + " " + y.toFixed(1); }

/** Seeded random numbers so the stone looks the same between redraws. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return function () { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Closes a point loop with a smooth curve through every point. */
function smoothClosed(p: Point[]): string {
  const n = p.length;
  let d = "M" + pt(p[0][0], p[0][1]);
  for (let i = 0; i < n; i++) {
    const p0 = p[(i - 1 + n) % n], p1 = p[i], p2 = p[(i + 1) % n], p3 = p[(i + 2) % n];
    d += "C" + pt(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6) + " " + pt(p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6) + " " + pt(p2[0], p2[1]);
  }
  return d + "Z";
}

/** Height of the stone's top edge: a rounded peak left of centre and a falling right shoulder, after the painted stone. */
const topProfile: readonly Point[] = [[0, 54], [0.05, 30], [0.2, 8], [0.34, 0], [0.5, 9], [0.68, 16], [0.83, 30], [0.96, 47], [1, 73]];
function topY(x: number, W: number, k: number): number {
  const u = Math.max(0, Math.min(1, x / W));
  for (let i = 1; i < topProfile.length; i++) {
    if (u <= topProfile[i][0]) {
      const a = topProfile[i - 1], b = topProfile[i], e = (1 - Math.cos(Math.PI * (u - a[0]) / (b[0] - a[0]))) / 2;
      return (a[1] + (b[1] - a[1]) * e) * k + 2;
    }
  }
  return topProfile[topProfile.length - 1][1] * k + 2;
}

/** Samples the centre line and width of the serpent's painted bands. */
class Trace {
  readonly points: BandPoint[] = [];

  /** Append a point unless it repeats the previous one. */
  add(x: number, y: number, w: number): this {
    const last = this.points.at(-1);
    if (!last || Math.hypot(x - last[0], y - last[1]) > 0.3) this.points.push([x, y, w]);
    return this;
  }

  /** Add a cubic curve, easing the width towards its new value. */
  cubic(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number, w: number): this {
    const a = this.points[this.points.length - 1];
    const len = Math.hypot(c1x - a[0], c1y - a[1]) + Math.hypot(c2x - c1x, c2y - c1y) + Math.hypot(x - c2x, y - c2y);
    const n = Math.max(2, Math.ceil(len / 3));
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      this.add(u * u * u * a[0] + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x,
        u * u * u * a[1] + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y, a[2] + (w - a[2]) * t);
    }
    return this;
  }

  /** Add a straight run. */
  line(x: number, y: number, w: number): this {
    const [x0, y0] = this.points[this.points.length - 1];
    return this.cubic((2 * x0 + x) / 3, (2 * y0 + y) / 3, (x0 + 2 * x) / 3, (y0 + 2 * y) / 3, x, y, w);
  }

  /** Add a rounded turn at a corner. */
  quad(cx: number, cy: number, x: number, y: number, w: number): this {
    const [x0, y0] = this.points[this.points.length - 1];
    return this.cubic((x0 + 2 * cx) / 3, (y0 + 2 * cy) / 3, (x + 2 * cx) / 3, (y + 2 * cy) / 3, x, y, w);
  }

  /** Continue smoothly through a series of points, keeping the current heading. */
  through(pts: BandPoint[]): this {
    const a = this.points[this.points.length - 1], b = this.points[Math.max(0, this.points.length - 3)];
    const dir = unit(a[0] - b[0], a[1] - b[1]), gap = Math.hypot(pts[0][0] - a[0], pts[0][1] - a[1]);
    const list: BandPoint[] = [[a[0] - dir[0] * gap, a[1] - dir[1] * gap, a[2]], a, ...pts];
    const e = list[list.length - 1], f = list[list.length - 2];
    list.push([2 * e[0] - f[0], 2 * e[1] - f[1], e[2]]);
    for (let i = 1; i < list.length - 2; i++) {
      const p0 = list[i - 1], p1 = list[i], p2 = list[i + 1], p3 = list[i + 2];
      this.cubic(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6,
        p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1], p2[2]);
    }
    return this;
  }
}

/** Turns a centre line into the two edges of a painted band with a slight, non-repeating swell. */
function ribbon(p: BandPoint[], R: () => number): Ribbon {
  const n = p.length, s = [0], f1 = R() * 6.28, f2 = R() * 6.28;
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  const nr = p.map(function (_point, i) {
    const a = p[Math.max(0, i - 2)], b = p[Math.min(n - 1, i + 2)], t = unit(b[0] - a[0], b[1] - a[1]);
    return [-t[1], t[0]];
  });
  const w = p.map(function (q, i) { return q[2] * (1 + 0.06 * Math.sin(s[i] / 41 + f1) + 0.04 * Math.sin(s[i] / 17.3 + f2)); });
  return {
    left: p.map(function (q, i) { return [q[0] + nr[i][0] * w[i], q[1] + nr[i][1] * w[i]]; }),
    right: p.map(function (q, i) { return [q[0] - nr[i][0] * w[i], q[1] - nr[i][1] * w[i]]; })
  };
}

/** Paints one run of a band: flat colour plus its black contour along both sides, closing at a tail tip if asked. */
function chunk(rb: Ribbon, a: number, z: number, closeEnd: boolean, fill: string, ew: number): string {
  const L = rb.left.slice(a, z + 1), Rt = rb.right.slice(a, z + 1);
  const back = pd(Rt.slice().reverse()).slice(1);
  const edge = closeEnd ? pd(L) + "L" + back : pd(L) + pd(Rt);
  return '<path d="' + pd(L) + "L" + back + 'Z" fill="' + fill + '"/>' +
    '<path d="' + edge + '" fill="none" stroke="#17120f" stroke-width="' + ew + '" stroke-linejoin="round" stroke-linecap="round"/>';
}

/** Draws a slightly uneven rectangle of paint. */
function roughRect(x0: number, y0: number, x1: number, y1: number, R: () => number, j: number): string {
  const pts: Point[] = [];
  /** Walks one side of the rectangle in short jittered steps. */
  function side(ax: number, ay: number, bx: number, by: number): void {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 60));
    for (let i = 0; i < n; i++) { const t = i / n; pts.push([ax + (bx - ax) * t + (R() - 0.5) * j, ay + (by - ay) * t + (R() - 0.5) * j]); }
  }
  side(x0, y0, x1, y0); side(x1, y0, x1, y1); side(x1, y1, x0, y1); side(x0, y1, x0, y0);
  return pd(pts) + "Z";
}

/** Builds the stone's outline: peaked top edge, near-upright right side, heavy uneven base. */
function stoneOutline(W: number, H: number, k: number, R: () => number): string {
  const pts: Point[] = [];
  for (let x = 10 * k + 4; x < W - 14; x += 46) pts.push([x, topY(x, W, k) + (R() - 0.5) * 3 * k]);
  pts.push([W - 3, topY(W, W, k) + 14 * k], [W, H * 0.3], [W - 5 * k, H * 0.58], [W - 1, H * 0.84], [W - 6 * k, H - 30 * k],
    [W - 24 * k, H - 2], [W * 0.7, H], [W * 0.44, H - 4 * k], [W * 0.18, H - 1], [26 * k, H - 6 * k], [4 * k, H - 40 * k],
    [0, H * 0.7], [3 * k, H * 0.42], [1, topY(0, W, k) + 22 * k]);
  return smoothClosed(pts);
}

/** Draws the serpent's head at the left end of its body, facing out of the stone, in units of the neck's half width. */
function headSvg(xn: number, yN: number, h: number, ew: number): string {
  /** Maps head units to stone coordinates. */
  function P(x: number, y: number): string { return pt(xn + x * h, yN + y * h); }
  const outline = "M" + P(0, -1) + "C" + P(-0.45, -1.1) + " " + P(-1.05, -1.08) + " " + P(-1.45, -0.9) +
    "C" + P(-1.8, -0.72) + " " + P(-2.15, -0.5) + " " + P(-2.38, -0.16) +
    "C" + P(-2.46, -0.02) + " " + P(-2.36, 0.1) + " " + P(-2.18, 0.12) +
    "C" + P(-2.3, 0.42) + " " + P(-1.9, 0.82) + " " + P(-1.4, 0.95) +
    "C" + P(-0.9, 1.06) + " " + P(-0.4, 1.06) + " " + P(0, 1);
  const mouth = "M" + P(-2.2, 0.13) + "C" + P(-1.8, 0.2) + " " + P(-1.4, 0.26) + " " + P(-1.08, 0.4) +
    "C" + P(-0.92, 0.48) + " " + P(-0.98, 0.66) + " " + P(-1.14, 0.6);
  const eye = "M" + P(-1.62, -0.42) + "Q" + P(-1.25, -0.8) + " " + P(-0.86, -0.44) + "Q" + P(-1.25, -0.16) + " " + P(-1.62, -0.42) + "Z";
  const st = '" fill="none" stroke="#17120f" stroke-width="' + ew + '" stroke-linecap="round" stroke-linejoin="round"/>';
  return '<path d="' + outline + "L" + P(0.25, 1) + "L" + P(0.25, -1) + 'Z" fill="#8e3426"/>' +
    '<path d="' + outline + st + '<path d="' + mouth + st +
    '<path d="' + eye + '" fill="#e9e0cc" stroke="#17120f" stroke-width="' + ew + '"/>' +
    '<circle cx="' + (xn - 1.22 * h).toFixed(1) + '" cy="' + (yN - 0.45 * h).toFixed(1) + '" r="' + (0.12 * h).toFixed(1) + '" fill="#17120f"/>';
}

/** SVG filters: granite grain for bare rock, and flat absorbed paint with pits and occasional flaked breaks. */
function filtersSvg(W: number, H: number): string {
  const reg = 'filterUnits="userSpaceOnUse" x="-30" y="-30" width="' + (W + 60) + '" height="' + (H + 60) + '" color-interpolation-filters="sRGB"';
  return '<filter id="sh" x="-10%" y="-10%" width="120%" height="125%"><feGaussianBlur stdDeviation="14"/></filter>' +
    '<filter id="gr" ' + reg + '>' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves="2" seed="3" result="w"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="w" scale="5" xChannelSelector="R" yChannelSelector="G" result="s"/>' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2" seed="5" result="n"/>' +
      '<feColorMatrix in="n" type="matrix" values="0 0 0 0 .93 0 0 0 0 .88 0 0 0 0 .8 2.6 0 0 0 -1.5" result="lt"/>' +
      '<feColorMatrix in="n" type="matrix" values="0 0 0 0 .06 0 0 0 0 .05 0 0 0 0 .04 0 -2.6 0 0 1.05" result="dk"/>' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.01 0.028" numOctaves="3" seed="9" result="m"/>' +
      '<feColorMatrix in="m" type="matrix" values="0 0 0 0 .62 0 0 0 0 .42 0 0 0 0 .34 1.1 0 0 0 -.48" result="v"/>' +
      '<feMerge result="all"><feMergeNode in="s"/><feMergeNode in="v"/><feMergeNode in="dk"/><feMergeNode in="lt"/></feMerge>' +
      '<feComposite in="all" in2="s" operator="in"/></filter>' +
    '<filter id="pf" ' + reg + '>' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="2" seed="7" result="w"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="w" scale="5" xChannelSelector="R" yChannelSelector="G" result="d"/>' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.7" numOctaves="2" seed="2" result="g"/>' +
      '<feColorMatrix in="g" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 9 0 0 0 -2.8" result="fine"/>' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.022" numOctaves="3" seed="11" result="c"/>' +
      '<feColorMatrix in="c" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -14 0 0 0 10.1" result="flake"/>' +
      '<feComposite in="fine" in2="flake" operator="in" result="keep"/>' +
      '<feComposite in="d" in2="keep" operator="in" result="p"/>' +
      '<feColorMatrix in="g" type="matrix" values=".5 0 0 0 .62 .5 0 0 0 .62 .5 0 0 0 .62 0 0 0 0 1" result="tone"/>' +
      '<feBlend in="p" in2="tone" mode="multiply" result="t"/>' +
      '<feComposite in="t" in2="p" operator="in"/></filter>' +
    '<filter id="pw" ' + reg + '>' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="2" seed="13" result="w"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="w" scale="3" xChannelSelector="R" yChannelSelector="G" result="d"/>' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.7" numOctaves="2" seed="17" result="g"/>' +
      '<feColorMatrix in="g" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 5.4 0 0 0 -.8" result="fine"/>' +
      '<feComposite in="d" in2="fine" operator="in" result="p"/>' +
      '<feColorMatrix in="g" type="matrix" values=".3 0 0 0 .78 .3 0 0 0 .78 .3 0 0 0 .78 0 0 0 0 1" result="tone"/>' +
      '<feBlend in="p" in2="tone" mode="multiply" result="t"/>' +
      '<feComposite in="t" in2="p" operator="in"/></filter>';
}

/** Shape the painted face and its interlaced serpent around the live writing field. */
function drawStone(W: number, H: number, bandBot: number, footY: number, title: Edges, tab?: Edges): string {
  const ph = W <= 600, k = ph ? 0.45 : 1;
  const R = seeded(ph ? 71 : 29);

  const facet = ph ? 8 : 30, mrg = ph ? 5 : 9, ew = ph ? 1.5 : 2.2;
  const hwR = ph ? 6 : 14, hwB = ph ? 7.5 : 13, hwG = ph ? 4.5 : 8;
  const xr = W - (ph ? 12 : 34), rc = ph ? 18 : 34, taper = ph ? 22 : 60;
  const xg = facet + (ph ? 12 : 22);
  const yb = footY - (ph ? 4 : 6);
  const s = ph ? 0.72 : 1.25;
  const kx = facet + 70 * s + 10;
  /** Maps knot units to stone coordinates, carrying a half width. */
  function K(x: number, y: number, w: number): BandPoint { return [kx + x * s, yb + y * s, w]; }
  /** Centre and half width of the top run at x: upper edge follows the stone's top, lower edge sits under the title. */
  function topHalf(x: number): Point { const up = topY(x, W, k) + mrg; return [(up + bandBot) / 2, Math.max(hwR, (bandBot - up) / 2)]; }

  /** Serpent body: head at the upper left, across the top, down the right, along the base, one loop crossing itself, curled tail. */
  const xn = title.left - (ph ? 8 : 14), nk = topHalf(xn), yN = nk[0];
  const h = Math.max(ph ? 10 : 18, Math.min(nk[1], (xn - facet - 4) / 2.42));
  const xEnd = xr - rc, tl = ph ? 24 : 48, yc = bandBot - hwR;
  const T = new Trace();
  T.add(xn, yN, h);
  for (let x = xn + 4; x < xEnd; x += 4) {
    const c = topHalf(x);
    let y = c[0], w = c[1];
    if (x < xn + tl) { const e = smooth((x - xn) / tl); y = yN + (y - yN) * e; w = h + (w - h) * e; }
    if (x > xEnd - taper) { const e = smooth((x - xEnd + taper) / taper); y += (yc - y) * e; w += (hwR - w) * e; }
    T.add(x, y, w);
  }
  const yTurn = Math.max(yc + rc + 4, yb - rc);
  T.line(xEnd, yc, hwR).quad(xr, yc, xr, yc + rc, hwR).line(xr, yTurn, hwR).quad(xr, yb, xr - rc, yb, hwB)
    .line(kx + 40 * s, yb, hwB)
    .through([K(8, 2, hwB), K(-18, 18, hwB), K(-26, 46, hwB), K(-12, 74, hwB), K(18, 84, hwB)]);
  const split = T.points.length - 1;
  T.through([K(44, 70, hwB), K(50, 44, hwB), K(34, 30, hwB), K(4, 30, hwB), K(-22, 31, hwB), K(-48, 36, hwB * 0.85),
    K(-64, 50, hwB * 0.62), K(-62, 68, hwB * 0.45), K(-46, 74, hwB * 0.32), K(-38, 62, hwB * 0.24), K(-46, 55, hwB * 0.16)]);
  const body = ribbon(T.points, seeded(83));

  /** Pale lappet: leaves the jaw, runs down the left of the writing, over the loop's first pass, under its second, curling inside. */
  const G = new Trace();
  G.add(xn - 1.3 * h, yN + 0.6 * h, hwG)
    .through([[xn - 1.6 * h, bandBot + 6, hwG], [xg, bandBot + (ph ? 46 : 86), hwG]])
    .line(xg, Math.max(bandBot + (ph ? 50 : 90), yb - 56 * s), hwG)
    .through([K(-46, 4, hwG), K(-14, 20, hwG), K(12, 30, hwG), K(20, 48, hwG * 0.8), K(12, 60, hwG * 0.6), K(2, 54, hwG * 0.42), K(6, 46, hwG * 0.28)]);
  const lappet = ribbon(G.points, seeded(41));

  // The selected section is painted on a plate hanging from the band.
  const pTop = tab && (tab.top - bandBot > 30 ? tab.top - 2 : bandBot - 8);
  const plate = tab && pTop !== undefined
    ? '<path d="' + pd([[tab.left - 3, pTop], [tab.right + 3, pTop + 1], [tab.right + 2, tab.bottom + 1], [tab.left - 2, tab.bottom + 2]]) + 'Z" fill="#8e3426" stroke="#17120f" stroke-width="' + ew + '" stroke-linejoin="round"/>'
    : "";

  const outline = stoneOutline(W, H, k, R);
  const arris: Point[] = [];
  for (let y = topY(facet, W, k) - 8; y < H + 70; y += 70) arris.push([facet + (R() - 0.5) * 5 * k - Math.min(1, Math.max(0, (y - bandBot) / 560)) * 6 * k, y]);
  const facetD = "M-30 -30L" + pd(arris).slice(1) + "L-30 " + (H + 30) + "Z";
  const lightRadius = Math.max(310, W * 0.79);
  const blue = K(15, 57, 0);
  const frontPaint = roughRect(xg - hwG - 6, bandBot - 10, xr, yb, seeded(48), ph ? 5 : 12);
  const frontBlue = "M" + pt(xg - 7, bandBot + 14) + "C" + pt(W * .27, bandBot - 2) + " " + pt(W * .57, bandBot + 23) + " " + pt(xr + 4, bandBot - 5) +
    "L" + pt(xr + 2, yb - 7) + "C" + pt(W * .58, yb - 19) + " " + pt(W * .21, yb + 5) + " " + pt(xg - 4, yb + 3) + "Z";
  const crownX = Math.max(W * .7, title.right + 25);
  const upperKnot = !ph && (W - crownX > 120)
    ? '<g transform="translate(' + crownX.toFixed(1) + " " + (bandBot - 49) + ') scale(' + Math.min(.8, (W - crownX - 50) / 205).toFixed(2) + ')">' +
      '<path fill="#4864b5" d="M-20 34Q-9 0 49-6T156-10L198 10 204 43 112 56 22 61Z"/>' +
      '<path fill="none" stroke="#211912" stroke-linejoin="round" stroke-linecap="round" stroke-width="18" d="M-2 35C36 46 69 18 52 4 32-11 10 6 19 29 30 54 85 55 106 29 133-4 105-15 89 2 72 21 102 53 133 44 155 38 165 10 187 8"/>' +
      '<path fill="none" stroke="#d5a341" stroke-linejoin="round" stroke-linecap="round" stroke-width="13" d="M-2 35C36 46 69 18 52 4 32-11 10 6 19 29 30 54 85 55 106 29 133-4 105-15 89 2 72 21 102 53 133 44 155 38 165 10 187 8"/></g>'
    : "";
  const footPanel = '<g transform="translate(' + (kx + (ph ? 41 : 62)).toFixed(1) + ' ' + (yb + (ph ? 27 : 26)).toFixed(1) + ') scale(' + (ph ? '.57' : '.83') + ')">' +
    '<path fill="#435cab" d="M-28 23C-16-8 18-16 44-6L129-5 168 17 159 62 110 72 9 68-21 49Z"/>' +
    '<path d="M-12 26C17 9 43 20 39 39 34 60 7 61 3 43-3 19 46-1 69 14 96 30 64 60 80 62 103 66 107 12 130 9 151 6 155 27 139 42 124 55 115 45 123 34" fill="none" stroke="#241813" stroke-width="18" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<path d="M-12 26C17 9 43 20 39 39 34 60 7 61 3 43-3 19 46-1 69 14 96 30 64 60 80 62 103 66 107 12 130 9 151 6 155 27 139 42 124 55 115 45 123 34" fill="none" stroke="#c99843" stroke-width="13" stroke-linejoin="round" stroke-linecap="round"/></g>';

  return "<defs>" + filtersSvg(W, H) +
      '<clipPath id="cp"><path d="' + outline + '"/></clipPath>' +
      '<linearGradient id="blue-field" gradientUnits="userSpaceOnUse" x1="' + (W * 0.05) + '" y1="' + bandBot + '" x2="' + (W * 0.98) + '" y2="' + (bandBot + Math.max(470, W * .58)) + '"><stop offset="0" stop-color="#303957"/><stop offset=".32" stop-color="#242d4e"/><stop offset=".72" stop-color="#222839"/><stop offset="1" stop-color="#343954"/></linearGradient>' +
      '<radialGradient id="rk" gradientUnits="userSpaceOnUse" cx="' + (W * 0.58) + '" cy="' + (bandBot + 70) + '" r="' + lightRadius + '">' +
        '<stop offset="0" stop-color="#6b5e53"/><stop offset=".55" stop-color="#54483f"/><stop offset="1" stop-color="#3a312b"/></radialGradient>' +
      '<radialGradient id="lt" gradientUnits="userSpaceOnUse" cx="' + (W * 0.6) + '" cy="' + (bandBot + 16) + '" r="' + lightRadius + '">' +
        '<stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset=".5" stop-color="#000" stop-opacity=".06"/><stop offset="1" stop-color="#000" stop-opacity=".5"/></radialGradient>' +
    "</defs>" +
    '<path d="' + outline + '" fill="#000" opacity=".6" filter="url(#sh)" transform="translate(4 12)"/>' +
    '<g filter="url(#gr)"><path d="' + outline + '" fill="url(#rk)"/>' +
      '<path d="' + facetD + '" fill="#0c0907" opacity=".45" clip-path="url(#cp)"/></g>' +
    '<g filter="url(#pw)"><path d="' + frontPaint + '" fill="#212535"/><path d="' + frontBlue + '" fill="url(#blue-field)" opacity=".94"/></g>' +
    '<g filter="url(#pf)">' +
      '<ellipse cx="' + blue[0].toFixed(1) + '" cy="' + blue[1].toFixed(1) + '" rx="' + (27 * s).toFixed(1) + '" ry="' + (19 * s).toFixed(1) + '" fill="#3a4fb2"/>' +
      plate +
      chunk(body, 0, split, false, "#a74630", ew) + upperKnot + footPanel +
      chunk(lappet, 0, lappet.left.length - 1, true, "#c1b392", ew) +
      chunk(body, split - 1, body.left.length - 1, true, "#a74630", ew) +
    "</g>" +
    '<g filter="url(#pw)">' + headSvg(xn, yN, h, ew) + "</g>" +
    '<rect x="-30" y="-30" width="' + (W + 60) + '" height="' + (H + 60) + '" fill="url(#lt)" clip-path="url(#cp)"/>';
}

/** Fit the study's SVG to the live masthead, writing field, and stone foot. */
export function mountSerpentRunestone(publication: HTMLElement, prefix: string, showTabPaint: boolean) {
  const masthead = publication.querySelector<HTMLElement>(".vd-masthead");
  const title = publication.querySelector<HTMLElement>(".vd-title");
  const drawing = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  drawing.classList.add("vd-runestone-face");
  drawing.setAttribute("aria-hidden", "true");
  drawing.setAttribute("focusable", "false");
  publication.prepend(drawing);
  for (const foot of publication.querySelectorAll(".vd-end-rule")) {
    const credit = document.createElement("span");
    credit.className = "vd-runestone-credit";
    credit.textContent = "Pigments follow the modern Jelling reconstruction.";
    foot.removeAttribute("aria-hidden");
    foot.append(credit);
  }

  let lastGeometry = "";
  /** Redraw when the page, masthead, or selected tab moves. */
  function redraw(): void {
    const page = publication.querySelector<HTMLElement>(".vd-page:not([hidden])");
    const foot = page?.querySelector(".vd-end-rule");
    if (!masthead || !title || !foot) return;

    const paper = publication.getBoundingClientRect();
    if (!paper.width) return;
    const narrow = paper.width <= 600;
    const inset = narrow ? 6 : Math.max(10, Math.round((paper.width - 1120) / 2));
    const topInset = narrow ? 6 : 8;
    const left = paper.left + inset;
    const top = paper.top + topInset;

    /** Read an element in stone coordinates. */
    function edges(element: Element): Edges {
      const rect = element.getBoundingClientRect();
      return { left: rect.left - left, right: rect.right - left, top: rect.top - top, bottom: rect.bottom - top };
    }

    const width = Math.round(paper.width - 2 * inset);
    const bottom = edges(foot);
    const height = Math.round(bottom.bottom);
    const bandBottom = edges(masthead).bottom;
    const titleEdges = edges(title);
    const tab = showTabPaint ? publication.querySelector('.vd-tab[aria-selected="true"]') : null;
    const tabEdges = tab ? edges(tab) : undefined;
    const geometry = JSON.stringify([width, height, bandBottom, bottom.top, titleEdges, tabEdges]);
    if (geometry === lastGeometry) return;
    lastGeometry = geometry;

    drawing.style.left = inset + "px";
    drawing.style.top = topInset + "px";
    drawing.setAttribute("width", String(width));
    drawing.setAttribute("height", String(height));
    drawing.setAttribute("viewBox", "0 0 " + width + " " + height);
    drawing.innerHTML = drawStone(width, height, bandBottom, bottom.top, titleEdges, tabEdges)
      .replace(/(id="|url\(#)([a-z][a-z-]*)/g, "$1" + prefix + "-stone-$2");
  }

  const observer = new ResizeObserver(redraw);
  observer.observe(publication);
  if (masthead) observer.observe(masthead);
  for (const content of publication.querySelectorAll(".vd-page-content")) observer.observe(content);
  return { redraw, dispose: () => observer.disconnect() };
}
