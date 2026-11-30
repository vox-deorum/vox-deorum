/** Draw the Winter Count Hide study around the live masthead and reports. */
import { createElement } from "./dom.js";

const svgNamespace = "http://www.w3.org/2000/svg";

type Point = [number, number];
type EdgePoint = [x: number, y: number, lobe: number, inwardX: number, inwardY: number];

interface WritingField {
  left: number;
  top: number;
  width: number;
  height: number;
}

// Outline of the skin, clockwise from the upper left leg. Each point is
// [share of width, px from there, share of height, px from there, lobe weight].
// The px values scale with the lobe size, so the legs keep their shape on tall phone pages.
const outline = [
  [0, 34, 0, 3, 1], [0, 118, 0, 17, .4], [0, 214, 0, 32, 0],
  [.31, 0, 0, 29, 0], [.5, 0, 0, 36, 0], [.69, 0, 0, 27, 0],
  [1, -232, 0, 31, 0], [1, -128, 0, 13, .4], [1, -58, 0, 2, 1], [1, -28, 0, 42, .6], [1, -50, 0, 134, 0],
  [1, -58, .3, 0, 0],
  [1, -54, .5, -13, .3], [1, -6, .5, -4, 1], [1, -3, .5, 7, 1], [1, -52, .5, 10, .3],
  [1, -62, .72, 0, 0],
  [1, -47, 1, -150, 0], [1, -24, 1, -58, .6], [1, -36, 1, -3, 1], [1, -122, 1, -15, .4], [1, -228, 1, -33, 0],
  [.7, 0, 1, -28, 0], [.49, 0, 1, -37, 0], [.27, 0, 1, -29, 0],
  [0, 236, 1, -32, 0], [0, 132, 1, -16, .4], [0, 44, 1, -2, 1], [0, 18, 1, -56, .6], [0, 44, 1, -152, 0],
  [0, 58, .7, 0, 0],
  [0, 55, .56, 0, 0], [0, 24, .53, 0, .6], [0, 16, .5, 0, .8], [0, 27, .465, 0, .6], [0, 57, .43, 0, 0],
  [0, 60, .28, 0, 0], [0, 42, 0, 142, 0], [0, 11, 0, 52, .6]
];

/* Seeded random numbers, so the hide keeps the same cut and wear on every redraw. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  /** Advance the seeded sequence. */
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Round to one decimal place to keep path data short. */
function r1(n: number): number { return Math.round(n * 10) / 10; }

/* Build the cut edge as dense points: smooth through the outline, then roughen it along the inward normal.
   Each point is [x, y, lobe weight, inward x, inward y]. */
function cutEdge(w: number, h: number, L: number): EdgePoint[] {
  const rnd = seeded(1837);
  const ctrl = outline.map(o => [o[0] * w + o[1] * L, o[2] * h + o[3] * L, o[4]]);
  const n = ctrl.length, raw: number[][] = [];
  let i: number, j: number;
  for (i = 0; i < n; i++) {
    const a = ctrl[(i - 1 + n) % n], p = ctrl[i], b = ctrl[(i + 1) % n];
    const s = [(a[0] + p[0]) / 2, (a[1] + p[1]) / 2, (a[2] + p[2]) / 2];
    const e = [(p[0] + b[0]) / 2, (p[1] + b[1]) / 2, (p[2] + b[2]) / 2];
    const len = Math.hypot(p[0] - s[0], p[1] - s[1]) + Math.hypot(e[0] - p[0], e[1] - p[1]);
    const k = Math.max(2, Math.ceil(len / 5));
    for (j = 0; j < k; j++) {
      const t = j / k, u = 1 - t;
      raw.push([
        u * u * s[0] + 2 * u * t * p[0] + t * t * e[0],
        u * u * s[1] + 2 * u * t * p[1] + t * t * e[1],
        u * u * s[2] + 2 * u * t * p[2] + t * t * e[2]
      ]);
    }
  }
  const m = raw.length, out: EdgePoint[] = [];
  let dist = 0, notch = 0, depth = 0;
  const ph1 = rnd() * 6.283, ph2 = rnd() * 6.283;
  for (i = 0; i < m; i++) {
    const pr = raw[(i - 1 + m) % m], nx = raw[(i + 1) % m], q = raw[i];
    let tx = nx[0] - pr[0], ty = nx[1] - pr[1], tl = Math.hypot(tx, ty) || 1;
    tx /= tl; ty /= tl;
    const ix = -ty, iy = tx;
    if (i) dist += Math.hypot(q[0] - raw[i - 1][0], q[1] - raw[i - 1][1]);
    let d = L * (2.2 * Math.sin(dist / 57 + ph1) + 1.3 * Math.sin(dist / 19 + ph2)) + (rnd() - 0.5) * 1.2 * L;
    // Now and then a small nick cut into the edge.
    if (notch > 0) { d += depth * Math.sin(Math.PI * notch / 4); notch--; }
    else if (rnd() < 0.018) { notch = 4; depth = (3 + rnd() * 6) * L; }
    out.push([
      Math.max(1, Math.min(w - 1, q[0] + ix * d)),
      Math.max(1, Math.min(h - 1, q[1] + iy * d)),
      q[2], ix, iy
    ]);
  }
  return out;
}

/* Turn edge points into a closed path string. */
function edgePath(pts: EdgePoint[]): string {
  let s = 'M' + r1(pts[0][0]) + ' ' + r1(pts[0][1]);
  for (let i = 1; i < pts.length; i++) s += 'L' + r1(pts[i][0]) + ' ' + r1(pts[i][1]);
  return s + 'Z';
}

/* Smooth closed curve through the midpoints of a ring of points. */
function smoothClosed(pts: Point[]): string {
  const n = pts.length;
  /** Find the midpoint between two outline points. */
  function mid(a: Point, b: Point): Point { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
  const m0 = mid(pts[n - 1], pts[0]);
  let d = 'M' + r1(m0[0]) + ' ' + r1(m0[1]);
  for (let i = 0; i < n; i++) {
    const p = pts[i], m = mid(p, pts[(i + 1) % n]);
    d += 'Q' + r1(p[0]) + ' ' + r1(p[1]) + ' ' + r1(m[0]) + ' ' + r1(m[1]);
  }
  return d + 'Z';
}

/* An irregular rounded patch, used for bleeds and stains. */
function blob(cx: number, cy: number, rx: number, ry: number, rnd: () => number): string {
  const pts: Point[] = [], ph = rnd() * 6.283;
  for (let i = 0; i < 9; i++) {
    const a = ph + i / 9 * 6.283, k = 0.72 + rnd() * 0.5;
    pts.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  return smoothClosed(pts);
}

/* Paint the skin itself: color bleeds, smoke at the rim, a quieter writing area, tanning streaks, creases and puckers. */
function drawTexture(w: number, h: number, L: number, pts: EdgePoint[], d: string, field: WritingField): string {
  const rnd = seeded(2291), o: string[] = [];
  let i: number, k: number;
  o.push('<defs>',
    '<filter id="tx-wash" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="' + r1(10 + 24 * L) + '"/></filter>',
    '<filter id="tx-soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="' + r1(1.6 + 1.6 * L) + '"/></filter>',
    '<filter id="tx-hair" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation=".55"/></filter>',
    '<filter id="tx-grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2" seed="7"/>',
    '<feColorMatrix type="matrix" values="0 0 0 0 .32  0 0 0 0 .22  0 0 0 0 .12  1.2 0 0 0 -.52"/></filter>',
    '</defs>');

  // Blue green bleed through the middle of the skin, with a few looser patches.
  /** Cap the vertical bleed so it stays soft on tall narrow pages. */
  const cap = function (fx: number, fy: number) { return Math.min(fy * h, fx * w * 1.6 + 60); };
  const bleeds: [number, number, number, number, string, number][] = [
    [.2, .52, .2, .11, '#6f9e95', .27], [.43, .47, .19, .1, '#7ea79d', .24], [.64, .53, .18, .1, '#6f9e95', .26],
    [.86, .46, .1, .15, '#7c97a3', .24], [.24, .8, .15, .08, '#86a99c', .2], [.9, .2, .07, .07, '#7c97a3', .18]
  ];
  o.push('<g filter="url(#tx-wash)">');
  bleeds.forEach(b => {
    o.push('<path d="' + blob(b[0] * w, b[1] * h, b[2] * w, cap(b[2], b[3]), rnd) + '" fill="' + b[4] + '" fill-opacity="' + b[5] + '"/>');
  });
  // Warmer, smoked stains close to the rim.
  [[.06, .12, .08, .1], [.95, .85, .07, .1], [.55, .97, .2, .04], [.4, .03, .18, .04], [.03, .78, .05, .09]].forEach(b => {
    o.push('<path d="' + blob(b[0] * w, b[1] * h, b[2] * w, cap(b[2], b[3]), rnd) + '" fill="#8a5a2e" fill-opacity=".17"/>');
  });
  o.push('<path d="' + d + '" fill="none" stroke="#5b3d22" stroke-opacity=".3" stroke-width="' + r1(110 * L) + '"/>');
  o.push('</g>');
  // A yellowed margin just inside the cut.
  o.push('<path d="' + d + '" fill="none" stroke="#8b6a42" stroke-opacity=".26" stroke-width="' + r1(26 * L + 4) + '" filter="url(#tx-soft)"/>');

  // The writing area: paler and calmer, but the bleed still shows through.
  if (field.width) {
    const cx = field.left + field.width / 2, cy = field.top + field.height / 2;
    o.push('<ellipse cx="' + r1(cx) + '" cy="' + r1(cy) + '" rx="' + r1(field.width * 0.56) + '" ry="' + r1(field.height * 0.5 + 20)
      + '" fill="#f5edd6" fill-opacity=".3" filter="url(#tx-wash)"/>');
  }

  // Tanning streaks fanning from the spine toward the top and bottom edges.
  let dark = '';
  for (i = 0; i < 18; i++) {
    const up = i % 2 === 0;
    const x0 = w * (0.1 + 0.8 * rnd()), y0 = h * 0.5 + (rnd() - 0.5) * 40 * L;
    const yEnd = up ? (40 + rnd() * 60) * L : h - (40 + rnd() * 60) * L;
    const y1 = y0 + (yEnd - y0) * (0.45 + rnd() * 0.5);
    const drift = (x0 - w / 2) * (0.12 + rnd() * 0.2) + (rnd() - 0.5) * 30 * L;
    const seg = 'M' + r1(x0) + ' ' + r1(y0)
      + 'C' + r1(x0 + drift * 0.1 + (rnd() - 0.5) * 30 * L) + ' ' + r1(y0 + (y1 - y0) * 0.35)
      + ' ' + r1(x0 + drift * 0.8) + ' ' + r1(y0 + (y1 - y0) * 0.7)
      + ' ' + r1(x0 + drift) + ' ' + r1(y1);
    if (i % 3 === 2) dark += seg;
    else o.push('<path d="' + seg + '" fill="none" stroke="#fff6e2" stroke-opacity="' + r1(0.18 + rnd() * 0.2)
      + '" stroke-width="' + r1((2 + rnd() * 7) * L + 1) + '" stroke-linecap="round" filter="url(#tx-soft)"/>');
  }
  // The spine line, faint, with a lighter ridge beside it.
  let spine = 'M' + r1(w * 0.07) + ' ' + r1(h * 0.5);
  for (i = 1; i <= 12; i++) spine += 'L' + r1(w * (0.07 + 0.58 * i / 12)) + ' ' + r1(h * 0.5 + Math.sin(i * 1.7) * 4 * L + (rnd() - 0.5) * 3);
  o.push('<path d="' + spine + '" fill="none" stroke="#fff3d8" stroke-opacity=".32" stroke-width="' + r1(3 * L + 1) + '" transform="translate(0 2.2)" filter="url(#tx-soft)"/>');
  dark += spine;
  o.push('<path d="' + dark + '" fill="none" stroke="#6a4a2c" stroke-opacity=".11" stroke-width="' + r1(1.2 * L + .6) + '" filter="url(#tx-hair)"/>');

  // Creases, mostly where the legs fold.
  let crease = '';
  for (i = 0; i < 10; i++) {
    let p = pts[Math.floor(rnd() * pts.length)];
    if (p[2] < 0.3 && rnd() < 0.6) p = pts[Math.floor(rnd() * pts.length)];
    const len = (50 + rnd() * 120) * L, ang = Math.atan2(p[4], p[3]) + (rnd() - 0.5) * 1.1;
    const sx = p[0] + p[3] * 10 * L, sy = p[1] + p[4] * 10 * L;
    const ex = sx + Math.cos(ang) * len, ey = sy + Math.sin(ang) * len;
    crease += 'M' + r1(sx) + ' ' + r1(sy) + 'Q' + r1((sx + ex) / 2 + (rnd() - 0.5) * 20 * L) + ' ' + r1((sy + ey) / 2 + (rnd() - 0.5) * 20 * L) + ' ' + r1(ex) + ' ' + r1(ey);
  }
  o.push('<path d="' + crease + '" fill="none" stroke="#4a321d" stroke-opacity=".2" stroke-width=".9" filter="url(#tx-hair)"/>');

  // Shallow puckers running along the edge: a shadow line with a lit ridge just inside it.
  let pd = '', pl = '', n = pts.length;
  for (i = 0; i < n; i += 6) {
    if (rnd() > 0.42 + 0.5 * pts[i][2]) continue;
    const sp = 3 + Math.floor(rnd() * 5), dep = (7 + rnd() * 18) * L, bow = (2 + rnd() * 5) * L;
    for (k = -sp; k <= sp; k++) {
      const q = pts[(i + k + n) % n], off = dep + bow * Math.cos(Math.PI * k / (2 * sp)), cmd = k === -sp ? 'M' : 'L';
      pd += cmd + r1(q[0] + q[3] * off) + ' ' + r1(q[1] + q[4] * off);
      pl += cmd + r1(q[0] + q[3] * (off + 1.8)) + ' ' + r1(q[1] + q[4] * (off + 1.8));
    }
  }
  o.push('<path d="' + pd + '" fill="none" stroke="#4b321e" stroke-opacity=".17" stroke-width="1.1" filter="url(#tx-hair)"/>');
  o.push('<path d="' + pl + '" fill="none" stroke="#fff4dc" stroke-opacity=".4" stroke-width="1.5" filter="url(#tx-hair)"/>');

  // Fine grain over the whole skin.
  o.push('<rect width="' + w + '" height="' + h + '" filter="url(#tx-grain)" opacity=".45"/>');

  return o.join('');
}

/* Draw the dark hair left along the cut edge, longer at the legs and the tail. */
function drawRim(L: number, pts: EdgePoint[], d: string): string {
  const rnd = seeded(5521), fw = Math.max(5, 13 * L);
  const cols = ['#21160e', '#33241a', '#47321f', '#5a412a'], hair = ['', '', '', ''];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], lobe = p[2], tx = p[4], ty = -p[3];
    const count = rnd() < 0.5 + 0.5 * lobe ? 2 : 1;
    for (let k = 0; k < count; k++) {
      const len = (3 + rnd() * 6 + lobe * (6 + rnd() * 8)) * L + 1.5;
      const b = rnd() * 0.5 * fw, side = (rnd() - 0.5) * 4, lean = (rnd() - 0.5) * 1.1 * len;
      const sx = p[0] + p[3] * b + tx * side, sy = p[1] + p[4] * b + ty * side;
      const ex = p[0] - p[3] * len + tx * lean, ey = p[1] - p[4] * len + ty * lean;
      hair[Math.floor(rnd() * 4)] += 'M' + r1(sx) + ' ' + r1(sy) + 'L' + r1(ex) + ' ' + r1(ey);
    }
  }
  const hw = r1(Math.max(0.9, 1.6 * L));
  let o = '<defs><filter id="rim-rough" x="-5%" y="-5%" width="110%" height="110%">'
    + '<feTurbulence type="fractalNoise" baseFrequency=".09" numOctaves="2" seed="3" result="n"/>'
    + '<feDisplacementMap in="SourceGraphic" in2="n" scale="' + r1(7 * L + 3) + '" xChannelSelector="R" yChannelSelector="G"/></filter></defs>'
    + '<g filter="url(#rim-rough)"><path d="' + d + '" fill="none" stroke="#3a281b" stroke-width="' + r1(fw) + '" stroke-linejoin="round"/>';
  hair.forEach((s, c) => {
    o += '<path d="' + s + '" fill="none" stroke="' + cols[c] + '" stroke-opacity=".9" stroke-width="' + hw + '" stroke-linecap="round"/>';
  });
  o += '</g><path d="' + d + '" fill="none" stroke="#1d130b" stroke-opacity=".45" stroke-width="1.3"/>';
  return o;
}

const paintFilters = `<filter id="bleed" x="-12%" y="-14%" width="124%" height="128%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="2" seed="11" result="grit"/>
      <feDisplacementMap in="SourceGraphic" in2="grit" scale="3" xChannelSelector="R" yChannelSelector="G" result="rough"/>
      <feGaussianBlur in="rough" stdDeviation="2.2" result="soft"/>
      <feComponentTransfer in="soft" result="halo"><feFuncA type="linear" slope=".4"/></feComponentTransfer>
      <feTurbulence type="fractalNoise" baseFrequency=".04" numOctaves="2" seed="5" result="patch"/>
      <feColorMatrix in="patch" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -1.6 0 0 0 1.55" result="density"/>
      <feComposite in="rough" in2="density" operator="in" result="uneven"/>
      <feMerge><feMergeNode in="halo"/><feMergeNode in="uneven"/></feMerge>
    </filter>
    <!-- Title ink: slightly rough edges, patches where the pigment sits thinner, and a faint soak into the skin. -->
    <filter id="ink-title" x="-3%" y="-14%" width="106%" height="128%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="1" seed="4" result="grit"/>
      <feDisplacementMap in="SourceGraphic" in2="grit" scale="1.5" xChannelSelector="R" yChannelSelector="G" result="rough"/>
      <feGaussianBlur in="rough" stdDeviation="1" result="soft"/>
      <feComponentTransfer in="soft" result="halo"><feFuncA type="linear" slope=".3"/></feComponentTransfer>
      <feTurbulence type="fractalNoise" baseFrequency=".03 .09" numOctaves="2" seed="9" result="patch"/>
      <feColorMatrix in="patch" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -.55 0 0 0 1.16" result="density"/>
      <feComposite in="rough" in2="density" operator="in" result="uneven"/>
      <feMerge><feMergeNode in="halo"/><feMergeNode in="uneven"/></feMerge>
    </filter>
    <!-- Story head ink: the same idea, kept light so long heads stay crisp. -->
    <filter id="ink-head" x="-2%" y="-10%" width="104%" height="120%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="1" seed="12" result="grit"/>
      <feDisplacementMap in="SourceGraphic" in2="grit" scale=".8" xChannelSelector="R" yChannelSelector="G" result="rough"/>
      <feGaussianBlur in="rough" stdDeviation=".7" result="soft"/>
      <feComponentTransfer in="soft" result="halo"><feFuncA type="linear" slope=".2"/></feComponentTransfer>
      <feTurbulence type="fractalNoise" baseFrequency=".04 .1" numOctaves="2" seed="21" result="patch"/>
      <feColorMatrix in="patch" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -.35 0 0 0 1.1" result="density"/>
      <feComposite in="rough" in2="density" operator="in" result="uneven"/>
      <feMerge><feMergeNode in="halo"/><feMergeNode in="uneven"/></feMerge>
    </filter>`;

const paintedTitle = `<span class="vd-hide-word" style="--r:-.6deg"><b style="--w:900;--c:#120a04">T</b><b style="--w:820;--c:#1f1309">h</b><b style="--w:760;--c:#30200f">e</b></span> <span class="vd-hide-word" style="--r:.35deg"><b style="--w:900;--c:#140b05">C</b><b style="--w:870;--c:#1a1007">o</b><b style="--w:830;--c:#23160b">u</b><b style="--w:790;--c:#2c1d0e">n</b><b style="--w:750;--c:#382512">t</b></span> <span class="vd-hide-word" style="--r:-.9deg"><b style="--w:820;--c:#24170b">o</b><b style="--w:760;--c:#33220f">f</b></span> <span class="vd-hide-word" style="--r:.5deg"><b style="--w:900;--c:#110904">W</b><b style="--w:850;--c:#1d1208">i</b><b style="--w:880;--c:#160d06">n</b><b style="--w:810;--c:#26180b">t</b><b style="--w:780;--c:#2f1f0f">e</b><b style="--w:830;--c:#211509">r</b><b style="--w:760;--c:#372412">s</b></span>`;

/** Prefix the local filters so multiple readers can render together. */
function scopePaint(markup: string, prefix: string): string {
  return markup.replace(/(id="|url\(#)([a-z][a-z-]*)/g, "$1" + prefix + "-$2");
}

/** Create a decorative SVG with no tab stop or accessible content. */
function decorativeSvg(className: string): SVGSVGElement {
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.classList.add(className);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  return svg;
}

/** Size a decorative SVG to the skin's natural coordinates. */
function sizeDrawing(drawing: SVGSVGElement, width: number, height: number): void {
  drawing.setAttribute("width", String(width));
  drawing.setAttribute("height", String(height));
  drawing.setAttribute("viewBox", `0 0 ${width} ${height}`);
}

/** Build the clipped skin and the hair drawn outside its edge. */
function createSheet(prefix: string) {
  const sheet = createElement("div", "vd-hide-sheet");
  sheet.setAttribute("aria-hidden", "true");
  const interior = createElement("div", "vd-hide-interior");
  const texture = decorativeSvg("vd-hide-texture");
  const rim = decorativeSvg("vd-hide-rim");
  interior.append(texture);
  sheet.append(interior, rim);

  /** Recut and paint the hide to its current physical width and height. */
  function paint(width: number, height: number, lobe: number, field: WritingField): void {
    const points = cutEdge(width, height, lobe);
    const path = edgePath(points);
    sheet.style.width = `${width}px`;
    sheet.style.height = `${height}px`;
    sizeDrawing(texture, width, height);
    sizeDrawing(rim, width, height);
    interior.style.clipPath = `path("${path}")`;
    texture.innerHTML = scopePaint(drawTexture(width, height, lobe, points, path, field), prefix);
    rim.innerHTML = scopePaint(drawRim(lobe, points, path), prefix);
  }

  return { sheet, paint };
}

/** Add the approved lettering and measured skin around the shared reader. */
export function mountWinterCountHide(publication: HTMLElement, instancePrefix: string, splitExport: boolean) {
  const prefix = `${instancePrefix}-hide`;
  const definitions = decorativeSvg("vd-hide-definitions");
  definitions.setAttribute("width", "0");
  definitions.setAttribute("height", "0");
  definitions.innerHTML = `<defs>${scopePaint(paintFilters, prefix)}</defs>`;
  const live = createSheet(`${prefix}-live`);
  const fixed = splitExport ? createSheet(`${prefix}-fixed`) : undefined;
  publication.prepend(definitions, live.sheet);
  if (fixed) {
    fixed.sheet.classList.add("vd-hide-fixed");
    live.sheet.after(fixed.sheet);
  }
  for (const [css, name] of [["mark", "bleed"], ["title", "ink-title"], ["head", "ink-head"]]) {
    publication.style.setProperty(`--hide-${css}-paint`, `url(#${prefix}-${name})`);
  }

  const header = publication.querySelector<HTMLElement>(".vd-header");
  const title = header?.querySelector<HTMLElement>(".vd-title");
  if (title?.textContent === "The Count of Winters") {
    const strokes = createElement("span", "vd-hide-lettering");
    strokes.setAttribute("aria-hidden", "true");
    strokes.innerHTML = paintedTitle;
    title.setAttribute("aria-label", title.textContent);
    title.replaceChildren(strokes);
  }
  header?.append(createMarkGroup("head", ["grazer", "geese"]));
  publication.append(createMarkGroup("flank", ["hare", "reeds"]));
  for (const foot of publication.querySelectorAll(".vd-end-rule")) {
    foot.append(createMarkGroup("foot", ["fox", "fish"]));
  }

  const firstPage = publication.querySelector(".vd-page");
  let liveGeometry = "";
  let fixedGeometry = "";

  /** Read the base and writing field after the active section has reflowed. */
  function redraw(): void {
    const page = publication.querySelector<HTMLElement>(".vd-page:not([hidden])");
    const content = page?.querySelector(".vd-storylist");
    const foot = page?.querySelector(".vd-end-rule");
    if (!header || !content || !foot) return;
    const paper = publication.getBoundingClientRect();
    if (!paper.width) return;
    const phone = paper.width <= 640;
    const inset = phone ? 6 : Math.max(14, Math.round((paper.width - 1176) / 2));
    const top = phone ? 6 : 8;
    const width = Math.round(paper.width - inset * 2);
    const height = Math.round(foot.getBoundingClientRect().bottom - paper.top - top);
    if (width <= 0 || height <= 0) return;
    const reports = content.getBoundingClientRect();
    const field: WritingField = {
      left: reports.left - paper.left - inset,
      top: header.getBoundingClientRect().top - paper.top + (phone ? 36 : paper.width < 940 ? 60 : 62) - top,
      width: reports.width,
      height,
    };
    field.height -= field.top;
    const lobe = phone ? .36 : paper.width < 940 ? .62 : Math.min(1, width / 1176);
    const geometry = JSON.stringify([width, height, lobe, field]);
    const cut = header.getBoundingClientRect().bottom - paper.top - top;

    publication.style.setProperty("--hide-flank-height", `${height}px`);
    live.sheet.style.left = `${inset}px`;
    live.sheet.style.top = `${top}px`;
    if (geometry !== liveGeometry) {
      liveGeometry = geometry;
      live.paint(width, height, lobe, field);
    }

    if (fixed) {
      // Lua reuses one header for every page. Carry the front's skin into
      // the first few lines of each page and blend it into that page's hide.
      fixed.sheet.style.left = `${inset}px`;
      fixed.sheet.style.top = `${top}px`;
      fixed.sheet.style.setProperty("--hide-cut", `${cut}px`);
      if ((!fixedGeometry || page === firstPage) && geometry !== fixedGeometry) {
        fixedGeometry = geometry;
        fixed.paint(width, height, lobe, field);
      }
      const showFixed = geometry !== fixedGeometry;
      fixed.sheet.hidden = !showFixed;
      live.sheet.style.clipPath = showFixed ? `inset(${cut}px -28px -28px)` : "";
    }
  }

  const observer = new ResizeObserver(redraw);
  observer.observe(publication);
  if (header) observer.observe(header);
  for (const content of publication.querySelectorAll(".vd-page-content")) observer.observe(content);
  return {
    redraw,
    /** Stop repainting when the reader is removed. */
    dispose: () => observer.disconnect(),
  };
}

/** Place a set of pictographs in a decorative margin group. */
function createMarkGroup(position: string, names: string[]): HTMLElement {
  const group = createElement("div", `vd-hide-count-${position}`);
  group.setAttribute("aria-hidden", "true");
  for (const name of names) group.append(createElement("span", `vd-hide-mark vd-hide-${name}`));
  return group;
}
