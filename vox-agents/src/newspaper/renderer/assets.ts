/**
 * Newspaper asset registry and lookups.
 *
 * The reader build swaps the design document reader for bundled JSON, so the compiled reader stays browser-safe.
 */
import type { RendererFamily } from "../contracts/design.js";
import { readBuiltInDesignDocuments } from "../design-assets-source.js";
import { normalizeDesignAssets } from "./design-assets.js";

/** Kinds of asset that a registered newspaper asset can represent. */
export type NewspaperAssetKind = "font" | "image" | "ornament" | "vote-icon";

/** A single asset available to the shared renderer and the exporter. */
export interface NewspaperAsset {
  id: string;
  kind: NewspaperAssetKind;
  path: string;
  mediaType: string;
  width?: number;
  height?: number;
  license: string;
  licensePath?: string;
  attribution: string;
  /** A variable font with a width axis also gives the range it covers as `stretch`. */
  font?: { family: string; weight: number | `${number} ${number}`; stretch?: `${number}% ${number}%`; style: "normal" | "italic"; fallback: string };
}

/** Fonts shared by every design. */
const sharedNewspaperFontAssets = {
  "font-city-sung-400": {
    id: "font-city-sung-400",
    kind: "font",
    font: { family: "City Sung Latin", weight: 400, style: "normal", fallback: "FangSong, Georgia, serif" },
    path: "assets/designs/central-daily-press/city-sung-latin.woff",
    mediaType: "font/woff",
    license: "OFL-1.1",
    licensePath: "assets/designs/central-daily-press/city-sung-OFL.txt",
    attribution: "Fangsong Latin subset from Zhejiang JadeFoci Technology Co. Ltd.",
  },
  "font-city-kai-700": {
    id: "font-city-kai-700",
    kind: "font",
    font: { family: "City Kai Latin", weight: 700, style: "normal", fallback: "KaiTi, Georgia, serif" },
    path: "assets/designs/central-daily-press/city-kai-latin.woff",
    mediaType: "font/woff",
    license: "OFL-1.1",
    licensePath: "assets/designs/central-daily-press/wencai-OFL.txt",
    attribution: "Latin subset of LXGW WenKai TC by the LXGW WenKai Project Authors.",
  },
  "font-amiri-400": {
    id: "font-amiri-400",
    kind: "font",
    font: { family: "Amiri", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/amiri-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/amiri-OFL.txt",
    attribution: "Amiri by Khaled Hosny and the Amiri Project Authors.",
  },
  "font-amiri-700": {
    id: "font-amiri-700",
    kind: "font",
    font: { family: "Amiri", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/amiri-bold.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/amiri-OFL.txt",
    attribution: "Amiri by Khaled Hosny and the Amiri Project Authors.",
  },
  "font-yuji-mai-400": {
    id: "font-yuji-mai-400",
    kind: "font",
    font: { family: "Yuji Mai", weight: 400, style: "normal", fallback: '"Noto Serif", Georgia, serif' },
    path: "assets/fonts/yuji-mai-normal-400.woff",
    mediaType: "font/woff",
    license: "OFL-1.1",
    licensePath: "assets/licenses/yujimai-OFL.txt",
    attribution: "Yuji Mai by Kinuta Font Factory, subset to Latin lettering.",
  },
  "font-kaisei-tokumin-400": {
    id: "font-kaisei-tokumin-400",
    kind: "font",
    font: { family: "Kaisei Tokumin", weight: 400, style: "normal", fallback: '"Noto Serif", Georgia, serif' },
    path: "assets/fonts/kaisei-tokumin-normal-400.woff",
    mediaType: "font/woff",
    license: "OFL-1.1",
    licensePath: "assets/licenses/kaiseitokumin-OFL.txt",
    attribution: "Kaisei Tokumin by the Kaisei Project Authors, subset to Latin lettering.",
  },
  "font-kaisei-tokumin-700": {
    id: "font-kaisei-tokumin-700",
    kind: "font",
    font: { family: "Kaisei Tokumin", weight: 700, style: "normal", fallback: '"Noto Serif", Georgia, serif' },
    path: "assets/fonts/kaisei-tokumin-normal-700.woff",
    mediaType: "font/woff",
    license: "OFL-1.1",
    licensePath: "assets/licenses/kaiseitokumin-OFL.txt",
    attribution: "Kaisei Tokumin by the Kaisei Project Authors, subset to Latin lettering.",
  },
  "font-unifrakturmaguntia-400": {
    id: "font-unifrakturmaguntia-400",
    kind: "font",
    font: { family: "UnifrakturMaguntia", weight: 400, style: "normal", fallback: '"Bodoni Moda", Georgia, serif' },
    path: "assets/fonts/unifrakturmaguntia-normal-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/unifrakturmaguntia-OFL.txt",
    attribution: "UnifrakturMaguntia by j. 'mach' wust and Peter Wiegel.",
  },
  "font-bodoni-moda-400": {
    id: "font-bodoni-moda-400",
    kind: "font",
    font: { family: "Bodoni Moda", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/bodoni-moda-normal-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/bodonimoda-OFL.txt",
    attribution: "Bodoni Moda by the Bodoni Moda Project Authors.",
  },
  "font-bodoni-moda-700": {
    id: "font-bodoni-moda-700",
    kind: "font",
    font: { family: "Bodoni Moda", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/bodoni-moda-normal-700.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/bodonimoda-OFL.txt",
    attribution: "Bodoni Moda by the Bodoni Moda Project Authors.",
  },
  "font-bodoni-moda-900": {
    id: "font-bodoni-moda-900",
    kind: "font",
    font: { family: "Bodoni Moda", weight: 900, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/bodoni-moda-normal-900.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/bodonimoda-OFL.txt",
    attribution: "Bodoni Moda by the Bodoni Moda Project Authors.",
  },
  "font-bodoni-moda-italic-400": {
    id: "font-bodoni-moda-italic-400",
    kind: "font",
    font: { family: "Bodoni Moda", weight: 400, style: "italic", fallback: "Georgia, serif" },
    path: "assets/fonts/bodoni-moda-italic-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/bodonimoda-OFL.txt",
    attribution: "Bodoni Moda by the Bodoni Moda Project Authors.",
  },
  "font-libre-caslon-400": {
    id: "font-libre-caslon-400",
    kind: "font",
    font: { family: "Libre Caslon Text", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/libre-caslon-text-normal-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/librecaslontext-OFL.txt",
    attribution: "Libre Caslon Text by the Libre Caslon Text Project Authors.",
  },
  "font-libre-caslon-700": {
    id: "font-libre-caslon-700",
    kind: "font",
    font: { family: "Libre Caslon Text", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/libre-caslon-text-normal-700.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/librecaslontext-OFL.txt",
    attribution: "Libre Caslon Text by the Libre Caslon Text Project Authors.",
  },
  "font-libre-caslon-italic-400": {
    id: "font-libre-caslon-italic-400",
    kind: "font",
    font: { family: "Libre Caslon Text", weight: 400, style: "italic", fallback: "Georgia, serif" },
    path: "assets/fonts/libre-caslon-text-italic-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/librecaslontext-OFL.txt",
    attribution: "Libre Caslon Text by the Libre Caslon Text Project Authors.",
  },
  "font-im-fell-english-400": {
    id: "font-im-fell-english-400",
    kind: "font",
    font: { family: "IM Fell English", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/im-fell-english-normal-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/im-fell-english-OFL.txt",
    attribution: "IM Fell English by Igino Marini.",
  },
  "font-im-fell-english-italic-400": {
    id: "font-im-fell-english-italic-400",
    kind: "font",
    font: { family: "IM Fell English", weight: 400, style: "italic", fallback: "Georgia, serif" },
    path: "assets/fonts/im-fell-english-italic-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/im-fell-english-OFL.txt",
    attribution: "IM Fell English by Igino Marini.",
  },
  "font-libre-baskerville": {
    id: "font-libre-baskerville",
    kind: "font",
    font: { family: "Libre Baskerville", weight: "400 700", style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/libre-baskerville-variable.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/libre-baskerville-OFL.txt",
    attribution: "Libre Baskerville by the Libre Baskerville Project Authors.",
  },
  "font-libre-baskerville-italic": {
    id: "font-libre-baskerville-italic",
    kind: "font",
    font: { family: "Libre Baskerville", weight: "400 700", style: "italic", fallback: "Georgia, serif" },
    path: "assets/fonts/libre-baskerville-italic-variable.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/libre-baskerville-OFL.txt",
    attribution: "Libre Baskerville by the Libre Baskerville Project Authors.",
  },
  "font-inter-400": {
    id: "font-inter-400",
    kind: "font",
    font: { family: "Inter", weight: 400, style: "normal", fallback: "Arial, sans-serif" },
    path: "assets/fonts/inter-normal-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/inter-OFL.txt",
    attribution: "Inter by the Inter Project Authors.",
  },
  "font-inter-500": {
    id: "font-inter-500",
    kind: "font",
    font: { family: "Inter", weight: 500, style: "normal", fallback: "Arial, sans-serif" },
    path: "assets/fonts/inter-normal-500.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/inter-OFL.txt",
    attribution: "Inter by the Inter Project Authors.",
  },
  "font-inter-600": {
    id: "font-inter-600",
    kind: "font",
    font: { family: "Inter", weight: 600, style: "normal", fallback: "Arial, sans-serif" },
    path: "assets/fonts/inter-normal-600.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/inter-OFL.txt",
    attribution: "Inter by the Inter Project Authors.",
  },
  "font-inter-700": {
    id: "font-inter-700",
    kind: "font",
    font: { family: "Inter", weight: 700, style: "normal", fallback: "Arial, sans-serif" },
    path: "assets/fonts/inter-normal-700.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/inter-OFL.txt",
    attribution: "Inter by the Inter Project Authors.",
  },
  "font-inter-800": {
    id: "font-inter-800",
    kind: "font",
    font: { family: "Inter", weight: 800, style: "normal", fallback: "Arial, sans-serif" },
    path: "assets/fonts/inter-normal-800.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/inter-OFL.txt",
    attribution: "Inter by the Inter Project Authors.",
  },
  "font-cinzel-400": {
    id: "font-cinzel-400",
    kind: "font",
    font: { family: "Cinzel", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/cinzel-normal-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/cinzel-OFL.txt",
    attribution: "Cinzel by Natanael Gama and the Cinzel Project Authors.",
  },
  "font-cinzel-700": {
    id: "font-cinzel-700",
    kind: "font",
    font: { family: "Cinzel", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/cinzel-normal-700.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/cinzel-OFL.txt",
    attribution: "Cinzel by Natanael Gama and the Cinzel Project Authors.",
  },
  "font-cinzel-900": {
    id: "font-cinzel-900",
    kind: "font",
    font: { family: "Cinzel", weight: 900, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/cinzel-normal-900.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/cinzel-OFL.txt",
    attribution: "Cinzel by Natanael Gama and the Cinzel Project Authors.",
  },
  "font-alegreya-variable": {
    id: "font-alegreya-variable",
    kind: "font",
    font: { family: "Alegreya", weight: "400 900", style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/alegreya-variable.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/alegreya-OFL.txt",
    attribution: "Alegreya by the Alegreya Project Authors.",
  },
  "font-charm-400": {
    id: "font-charm-400",
    kind: "font",
    font: { family: "Charm", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/charm-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/charm-OFL.txt",
    attribution: "Charm by The Charm Project Authors.",
  },
  "font-charm-700": {
    id: "font-charm-700",
    kind: "font",
    font: { family: "Charm", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/charm-bold.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/charm-OFL.txt",
    attribution: "Charm by The Charm Project Authors.",
  },
  "font-estonia-400": {
    id: "font-estonia-400",
    kind: "font",
    font: { family: "Estonia", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/estonia-regular.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/licenses/estonia-OFL.txt",
    attribution: "Estonia by the Estonia Project Authors.",
  },
  "font-fondamento-400": {
    id: "font-fondamento-400",
    kind: "font",
    font: { family: "Fondamento", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/fondamento-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/fondamento-OFL.txt",
    attribution: "Fondamento by Brian J. Bonislawsky.",
  },
  "font-vollkorn-variable": {
    id: "font-vollkorn-variable",
    kind: "font",
    font: { family: "Vollkorn", weight: "400 900", style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/vollkorn-variable.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/vollkorn-OFL.txt",
    attribution: "Vollkorn by the Vollkorn Project Authors.",
  },
  "font-uncial-antiqua-400": {
    id: "font-uncial-antiqua-400",
    kind: "font",
    font: { family: "Uncial Antiqua", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/uncial-antiqua-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/uncialantiqua-OFL.txt",
    attribution: "Uncial Antiqua by Brian J. Bonislawsky.",
  },
  "font-gentium-book-plus-400": {
    id: "font-gentium-book-plus-400",
    kind: "font",
    font: { family: "Gentium Book Plus", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/gentium-book-plus-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/gentiumbookplus-OFL.txt",
    attribution: "Gentium Book Plus by SIL International.",
  },
  "font-gentium-book-plus-700": {
    id: "font-gentium-book-plus-700",
    kind: "font",
    font: { family: "Gentium Book Plus", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/gentium-book-plus-bold.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/gentiumbookplus-OFL.txt",
    attribution: "Gentium Book Plus by SIL International.",
  },
  "font-almendra-sc-400": {
    id: "font-almendra-sc-400",
    kind: "font",
    font: { family: "Almendra SC", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/almendra-sc-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/almendra-sc-OFL.txt",
    attribution: "Almendra SC by Ana Sanfelippo.",
  },
  "font-cardo-400": {
    id: "font-cardo-400",
    kind: "font",
    font: { family: "Cardo", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/cardo-normal-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/cardo-OFL.txt",
    attribution: "Cardo by David J. Perry.",
  },
  "font-cardo-700": {
    id: "font-cardo-700",
    kind: "font",
    font: { family: "Cardo", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/cardo-normal-700.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/cardo-OFL.txt",
    attribution: "Cardo by David J. Perry.",
  },
  "font-cardo-italic-400": {
    id: "font-cardo-italic-400",
    kind: "font",
    font: { family: "Cardo", weight: 400, style: "italic", fallback: "Georgia, serif" },
    path: "assets/fonts/cardo-italic-400.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/cardo-OFL.txt",
    attribution: "Cardo by David J. Perry.",
  },
  "font-cormorant-garamond-italic-600": {
    id: "font-cormorant-garamond-italic-600",
    kind: "font",
    font: { family: "Cormorant Garamond", weight: 600, style: "italic", fallback: "Georgia, serif" },
    path: "assets/fonts/cormorant-garamond-italic-600.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/licenses/cormorant-garamond-OFL.txt",
    attribution: "Cormorant Garamond by the Cormorant Project Authors.",
  },
  "font-marcellus-400": {
    id: "font-marcellus-400",
    kind: "font",
    font: { family: "Marcellus", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/marcellus-normal-400.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/licenses/marcellus-OFL.txt",
    attribution: "Marcellus by Brian J. Bonislawsky.",
  },
  "font-literata-400": {
    id: "font-literata-400",
    kind: "font",
    font: { family: "Literata", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/literata-normal-400.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/licenses/literata-OFL.txt",
    attribution: "Literata by the Literata Project Authors.",
  },
  "font-literata-700": {
    id: "font-literata-700",
    kind: "font",
    font: { family: "Literata", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/literata-normal-700.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/licenses/literata-OFL.txt",
    attribution: "Literata by the Literata Project Authors.",
  },
  "font-literata-italic-400": {
    id: "font-literata-italic-400",
    kind: "font",
    font: { family: "Literata", weight: 400, style: "italic", fallback: "Georgia, serif" },
    path: "assets/fonts/literata-italic-400.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/licenses/literata-OFL.txt",
    attribution: "Literata by the Literata Project Authors.",
  },
  "font-bedstead-400": {
    id: "font-bedstead-400",
    kind: "font",
    font: { family: "Bedstead", weight: 400, style: "normal", fallback: '"Courier New", monospace' },
    path: "assets/fonts/bedstead.otf",
    mediaType: "font/otf",
    license: "CC0-1.0",
    licensePath: "assets/licenses/bedstead-CC0.txt",
    attribution: "Bedstead by Ben Harris.",
  },
  "font-courier-prime-400": {
    id: "font-courier-prime-400",
    kind: "font",
    font: { family: "Courier Prime", weight: 400, style: "normal", fallback: '"Courier New", monospace' },
    path: "assets/fonts/courier-prime-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/courier-prime-OFL.txt",
    attribution: "Courier Prime by Alan Dague-Greene for Quote-Unquote Apps.",
  },
  "font-courier-prime-700": {
    id: "font-courier-prime-700",
    kind: "font",
    font: { family: "Courier Prime", weight: 700, style: "normal", fallback: '"Courier New", monospace' },
    path: "assets/fonts/courier-prime-bold.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/courier-prime-OFL.txt",
    attribution: "Courier Prime by Alan Dague-Greene for Quote-Unquote Apps.",
  },
  "font-league-gothic-400": {
    id: "font-league-gothic-400",
    kind: "font",
    font: { family: "League Gothic", weight: 400, style: "normal", fallback: '"Franklin Gothic Demi Cond", "Arial Narrow", sans-serif' },
    path: "assets/fonts/league-gothic.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/league-gothic-OFL.txt",
    attribution: "League Gothic by The League of Moveable Type.",
  },
  "font-schola-400": {
    id: "font-schola-400",
    kind: "font",
    font: { family: "TeX Gyre Schola", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/texgyreschola-regular.otf",
    mediaType: "font/otf",
    license: "GUST Font License",
    licensePath: "assets/licenses/GUST-FONT-LICENSE.txt",
    attribution: "TeX Gyre Schola by the GUST e-foundry.",
  },
  "font-schola-700": {
    id: "font-schola-700",
    kind: "font",
    font: { family: "TeX Gyre Schola", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/fonts/texgyreschola-bold.otf",
    mediaType: "font/otf",
    license: "GUST Font License",
    licensePath: "assets/licenses/GUST-FONT-LICENSE.txt",
    attribution: "TeX Gyre Schola by the GUST e-foundry.",
  },
  "font-schola-italic-400": {
    id: "font-schola-italic-400",
    kind: "font",
    font: { family: "TeX Gyre Schola", weight: 400, style: "italic", fallback: "Georgia, serif" },
    path: "assets/fonts/texgyreschola-italic.otf",
    mediaType: "font/otf",
    license: "GUST Font License",
    licensePath: "assets/licenses/GUST-FONT-LICENSE.txt",
    attribution: "TeX Gyre Schola by the GUST e-foundry.",
  },
  "font-ibm-plex-mono-400": {
    id: "font-ibm-plex-mono-400",
    kind: "font",
    font: { family: "IBM Plex Mono", weight: 400, style: "normal", fallback: 'Consolas, "Liberation Mono", monospace' },
    path: "assets/fonts/ibm-plex-mono-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/ibm-plex-mono-OFL.txt",
    attribution: "IBM Plex Mono by IBM.",
  },
  "font-ibm-plex-mono-600": {
    id: "font-ibm-plex-mono-600",
    kind: "font",
    font: { family: "IBM Plex Mono", weight: 600, style: "normal", fallback: 'Consolas, "Liberation Mono", monospace' },
    path: "assets/fonts/ibm-plex-mono-semibold.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/licenses/ibm-plex-mono-OFL.txt",
    attribution: "IBM Plex Mono by IBM.",
  },
  "font-heros-400": {
    id: "font-heros-400",
    kind: "font",
    font: { family: "TeX Gyre Heros", weight: 400, style: "normal", fallback: '"Helvetica Neue", Arial, sans-serif' },
    path: "assets/fonts/texgyreheros-regular.otf",
    mediaType: "font/otf",
    license: "GUST Font License",
    licensePath: "assets/licenses/GUST-FONT-LICENSE.txt",
    attribution: "TeX Gyre Heros by the GUST e-foundry.",
  },
  "font-heros-700": {
    id: "font-heros-700",
    kind: "font",
    font: { family: "TeX Gyre Heros", weight: 700, style: "normal", fallback: '"Helvetica Neue", Arial, sans-serif' },
    path: "assets/fonts/texgyreheros-bold.otf",
    mediaType: "font/otf",
    license: "GUST Font License",
    licensePath: "assets/licenses/GUST-FONT-LICENSE.txt",
    attribution: "TeX Gyre Heros by the GUST e-foundry.",
  },
  "font-stretched-leaf-400": {
    id: "font-stretched-leaf-400",
    kind: "font",
    font: { family: "Stretched Leaf", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/designs/angular-script-leaf/stretched-leaf.woff2",
    mediaType: "font/woff2",
    license: "Vox Deorum project asset",
    attribution: "Latin capitals and lowercase drawn for Vox Deorum after early Kufic lettering.",
  },
  "font-eczar-variable": {
    id: "font-eczar-variable",
    kind: "font",
    font: { family: "Eczar", weight: "400 800", style: "normal", fallback: "Georgia, serif" },
    path: "assets/designs/bazaar-print-weekly/eczar-variable.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/bazaar-print-weekly/eczar-OFL.txt",
    attribution: "Latin subset of Eczar by the Eczar Project Authors.",
  },
  "font-suez-one-400": {
    id: "font-suez-one-400",
    kind: "font",
    font: { family: "Suez One", weight: 400, style: "normal", fallback: "Rockwell, Georgia, serif" },
    path: "assets/designs/bazaar-print-weekly/suez-one.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/bazaar-print-weekly/suezone-OFL.txt",
    attribution: "Latin subset of Suez One by the Suez One Project Authors.",
  },
  "font-amaranth-700": {
    id: "font-amaranth-700",
    kind: "font",
    font: { family: "Amaranth", weight: 700, style: "normal", fallback: '"Trebuchet MS", sans-serif' },
    path: "assets/designs/bazaar-print-weekly/amaranth-bold.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/bazaar-print-weekly/amaranth-OFL.txt",
    attribution: "Latin subset of Amaranth by Gesine Todt.",
  },
  "font-onionskin-type-400": {
    id: "font-onionskin-type-400",
    kind: "font",
    font: { family: "Onionskin Type", weight: 400, style: "normal", fallback: '"Courier New", monospace' },
    path: "assets/designs/carbon-copy-typescript/onionskin-type.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/carbon-copy-typescript/onionskin-OFL.txt",
    attribution: "English subset adapted from TT2020 by Fredrick Brennan.",
  },
  "font-onionskin-struck-400": {
    id: "font-onionskin-struck-400",
    kind: "font",
    font: { family: "Onionskin Struck", weight: 400, style: "normal", fallback: '"Courier New", monospace' },
    path: "assets/designs/carbon-copy-typescript/onionskin-struck.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/carbon-copy-typescript/onionskin-OFL.txt",
    attribution: "English subset adapted from TT2020 by Fredrick Brennan.",
  },
  "font-onionskin-block-400": {
    id: "font-onionskin-block-400",
    kind: "font",
    font: { family: "Onionskin Block", weight: 400, style: "normal", fallback: '"Courier New", monospace' },
    path: "assets/designs/carbon-copy-typescript/onionskin-block.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/carbon-copy-typescript/onionskin-OFL.txt",
    attribution: "Display letters built from typed characters of TT2020 by Fredrick Brennan.",
  },
  "font-besley-variable": {
    id: "font-besley-variable",
    kind: "font",
    font: { family: "Besley", weight: "400 900", style: "normal", fallback: "Georgia, serif" },
    path: "assets/designs/newsstand-photo-monthly/besley-variable.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/newsstand-photo-monthly/besley-OFL.txt",
    attribution: "Latin subset of Besley by the Besley Project Authors.",
  },
  "font-besley-italic-variable": {
    id: "font-besley-italic-variable",
    kind: "font",
    font: { family: "Besley", weight: "400 900", style: "italic", fallback: "Georgia, serif" },
    path: "assets/designs/newsstand-photo-monthly/besley-italic-variable.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/newsstand-photo-monthly/besley-OFL.txt",
    attribution: "Latin subset of Besley by the Besley Project Authors.",
  },
  "font-rokkitt-variable": {
    id: "font-rokkitt-variable",
    kind: "font",
    font: { family: "Rokkitt", weight: "100 900", style: "normal", fallback: "Rockwell, Georgia, serif" },
    path: "assets/designs/newsstand-photo-monthly/rokkitt-variable.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/newsstand-photo-monthly/rokkitt-OFL.txt",
    attribution: "Latin subset of Rokkitt by the Rokkitt Project Authors.",
  },
  "font-knewave-400": {
    id: "font-knewave-400",
    kind: "font",
    font: { family: "Knewave", weight: 400, style: "normal", fallback: "Impact, sans-serif" },
    path: "assets/designs/newsstand-photo-monthly/knewave-regular.ttf",
    mediaType: "font/ttf",
    license: "OFL-1.1",
    licensePath: "assets/designs/newsstand-photo-monthly/knewave-OFL.txt",
    attribution: "Knewave by Tyler Finck.",
  },
  "font-alegreya-sans-500": {
    id: "font-alegreya-sans-500",
    kind: "font",
    font: { family: "Alegreya Sans", weight: 500, style: "normal", fallback: '"Gill Sans", sans-serif' },
    path: "assets/designs/pecked-rock-panel/alegreya-sans-medium.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/pecked-rock-panel/alegreya-sans-OFL.txt",
    attribution: "Latin subset of Alegreya Sans by the Alegreya Sans Project Authors.",
  },
  "font-alegreya-sans-500-italic": {
    id: "font-alegreya-sans-500-italic",
    kind: "font",
    font: { family: "Alegreya Sans", weight: 500, style: "italic", fallback: '"Gill Sans", sans-serif' },
    path: "assets/designs/pecked-rock-panel/alegreya-sans-medium-italic.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/pecked-rock-panel/alegreya-sans-OFL.txt",
    attribution: "Latin subset of Alegreya Sans by the Alegreya Sans Project Authors.",
  },
  "font-alegreya-sans-700": {
    id: "font-alegreya-sans-700",
    kind: "font",
    font: { family: "Alegreya Sans", weight: 700, style: "normal", fallback: '"Gill Sans", sans-serif' },
    path: "assets/designs/pecked-rock-panel/alegreya-sans-bold.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/pecked-rock-panel/alegreya-sans-OFL.txt",
    attribution: "Latin subset of Alegreya Sans by the Alegreya Sans Project Authors.",
  },
  "font-peckline-400": {
    id: "font-peckline-400",
    kind: "font",
    font: { family: "Peckline", weight: 400, style: "normal", fallback: '"Gill Sans", sans-serif' },
    path: "assets/designs/pecked-rock-panel/peckline.woff2",
    mediaType: "font/woff2",
    license: "Vox Deorum project asset",
    attribution: "Capitals drawn for Vox Deorum with a hammered line.",
  },
  "font-markazi-variable": {
    id: "font-markazi-variable",
    kind: "font",
    font: { family: "Markazi Text", weight: "400 700", style: "normal", fallback: "Georgia, serif" },
    path: "assets/designs/rotogravure-illustrated-weekly/markazi-text.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/rotogravure-illustrated-weekly/markazi-text-OFL.txt",
    attribution: "Latin and Arabic subset of Markazi Text by the Markazi Text Project Authors.",
  },
  "font-aref-ruqaa-700": {
    id: "font-aref-ruqaa-700",
    kind: "font",
    font: { family: "Aref Ruqaa", weight: 700, style: "normal", fallback: "Georgia, serif" },
    path: "assets/designs/rotogravure-illustrated-weekly/aref-ruqaa-bold.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/rotogravure-illustrated-weekly/aref-ruqaa-OFL.txt",
    attribution: "Latin subset of Aref Ruqaa by the Aref Ruqaa Project Authors.",
  },
  "font-alfa-slab-one-400": {
    id: "font-alfa-slab-one-400",
    kind: "font",
    font: { family: "Alfa Slab One", weight: 400, style: "normal", fallback: "Rockwell, Georgia, serif" },
    path: "assets/designs/silkscreen-poster-sheet/alfa-slab-one.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/silkscreen-poster-sheet/alfa-slab-one-OFL.txt",
    attribution: "Alfa Slab One by JM Solé.",
  },
  "font-young-serif-400": {
    id: "font-young-serif-400",
    kind: "font",
    font: { family: "Young Serif", weight: 400, style: "normal", fallback: "Georgia, serif" },
    path: "assets/designs/story-card-stack/young-serif.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/designs/story-card-stack/young-serif-OFL.txt",
    attribution: "Latin subset of Young Serif by the Young Serif Project Authors.",
  },
  "font-archivo-variable": {
    id: "font-archivo-variable",
    kind: "font",
    font: { family: "Archivo", weight: "100 900", stretch: "62% 125%", style: "normal", fallback: '"Helvetica Neue", Arial, sans-serif' },
    path: "assets/fonts/archivo-variable.woff2",
    mediaType: "font/woff2",
    license: "OFL-1.1",
    licensePath: "assets/licenses/archivo-OFL.txt",
    attribution: "Latin subset of Archivo by the Archivo Project Authors.",
  },
} as const satisfies Record<string, NewspaperAsset>;

/** Renderer families that publish their own default vote marks. */
const defaultVoteFamilies = ["inscription", "broadsheet", "feed"] as const;
/** A renderer family with default vote marks. */
type DefaultVoteFamily = (typeof defaultVoteFamilies)[number];
/** The direction a vote mark points. */
type VoteDirection = "up" | "down";
/** The two states a vote mark can show. */
type VoteState = "neutral" | "selected";
/** A vote mark id belonging to one of the default renderer families. */
type FamilyVoteIconId = `vote-${DefaultVoteFamily}-${VoteDirection}-${VoteState}`;

/** Get both states of a drawn vote mark. */
function voteIconPair<style extends string, direction extends VoteDirection>(style: style, direction: direction) {
  return {
    neutral: `vote-${style}-${direction}-neutral`,
    selected: `vote-${style}-${direction}-selected`,
  } as const;
}

/** Register each family's default vote marks for both the reader and game capture. */
function familyVoteIconEntries(): Array<[string, NewspaperAsset]> {
  return defaultVoteFamilies.flatMap(family => (["up", "down"] as const).flatMap(direction =>
    Object.values(voteIconPair(family, direction)).map<[string, NewspaperAsset]>(id => [id, {
      id,
      kind: "vote-icon",
      path: `assets/families/${family}/${id.replace(`vote-${family}-`, "vote-")}.svg`,
      mediaType: "image/svg+xml",
      width: 24,
      height: 24,
      license: "Vox Deorum project asset",
      attribution: `Authored vote icon for the ${family} renderer family.`,
    }]),
  ));
}

/** Most folios use the family icons. The zine cycles through three sets in page order. */
const folioVoteStyles = new Map<string, string[]>([
  ["cut-and-paste-zine", ["zine-circle", "zine-arrow", "zine-box"]],
  ["handprint-shelter", ["handprint-shelter"]],
  ["potsherd-dispatches", ["potsherd-dispatches"]],
  ["scribes-roll", ["scribes-roll"]],
  ["angular-script-leaf", ["angular-script-leaf"]],
  ["bazaar-print-weekly", ["bazaar-print-weekly"]],
  ["carbon-copy-typescript", ["carbon-copy-typescript"]],
  ["newsstand-photo-monthly", ["newsstand-photo-monthly"]],
  ["pecked-rock-panel", ["pecked-rock-panel"]],
  ["rotogravure-illustrated-weekly", ["rotogravure-illustrated-weekly"]],
  ["silkscreen-poster-sheet", ["silkscreen-poster-sheet"]],
  ["story-card-stack", ["story-card-stack"]],
]);
const registeredVoteStyles = [...folioVoteStyles.values()].flat();

/** Choose the marks for a story, leaving other publications on their family defaults. */
export function getStoryVoteStyle(designId: string, index: number): string | undefined {
  const styles = folioVoteStyles.get(designId);
  return styles?.[index % styles.length];
}

/** Register each folio's marks for both the reader and game capture. */
function folioVoteIconEntries(): Array<[string, NewspaperAsset]> {
  return registeredVoteStyles.flatMap(style => (["up", "down"] as const).flatMap(direction =>
    Object.values(voteIconPair(style, direction)).map<[string, NewspaperAsset]>(id => [id, {
      id,
      kind: "vote-icon",
      path: style.startsWith("zine-")
        ? `assets/families/zine/${id.replace("vote-zine-", "vote-")}.svg`
        : `assets/designs/${style}/${id.replace(`vote-${style}-`, "vote-")}.svg`,
      mediaType: "image/svg+xml",
      width: 24,
      height: 24,
      license: "Vox Deorum project asset",
      attribution: "Authored vote icon for the newspaper.",
    }]),
  ));
}

let assetRegistry: ReadonlyMap<string, NewspaperAsset> | undefined;

/** Load authored definitions on first use so a bad design cannot break server startup. */
function getAssetRegistry(): ReadonlyMap<string, NewspaperAsset> {
  return assetRegistry ??= new Map([
    ...Object.entries(sharedNewspaperFontAssets),
    ...familyVoteIconEntries(),
    ...folioVoteIconEntries(),
    ...normalizeDesignAssets(readBuiltInDesignDocuments()),
  ]);
}

/** Vote icon asset pairs by renderer family and direction. */
export const newspaperVoteIconAssets = {
  inscription: {
    up: voteIconPair("inscription", "up"),
    down: voteIconPair("inscription", "down"),
  },
  broadsheet: {
    up: voteIconPair("broadsheet", "up"),
    down: voteIconPair("broadsheet", "down"),
  },
  feed: {
    up: voteIconPair("feed", "up"),
    down: voteIconPair("feed", "down"),
  },
  folio: {
    up: voteIconPair("broadsheet", "up"),
    down: voteIconPair("broadsheet", "down"),
  },
} as const satisfies Record<
  RendererFamily,
  Record<VoteDirection, { neutral: FamilyVoteIconId; selected: FamilyVoteIconId }>
>;

/** Resolve a story's two vote assets for a direction, falling back to the family pair. */
export function getNewspaperVoteIconPair(family: RendererFamily, direction: VoteDirection, style?: string) {
  return family === "folio" && style && registeredVoteStyles.includes(style)
    ? voteIconPair(style, direction)
    : newspaperVoteIconAssets[family][direction];
}

/** List the pairs accepted by the export bridge or a saved renderer-family bundle. */
export function listNewspaperVoteIconPairs(family: RendererFamily, direction: VoteDirection, designId?: string) {
  const base = newspaperVoteIconAssets[family][direction];
  if (family !== "folio") return [base];
  // Saved bundles identify only the family. Live exports know the publication too.
  const styles = designId === undefined ? registeredVoteStyles : folioVoteStyles.get(designId) ?? [];
  return [base, ...styles.map(style => voteIconPair(style, direction))];
}

/** Return a registered asset, or undefined for an unknown id. */
export function getNewspaperAsset(id: string): NewspaperAsset | undefined {
  return getAssetRegistry().get(id);
}

/** Resolve every bundled weight and style belonging to the selected font's family. */
export function getNewspaperFontFaces(id: string): NewspaperAsset[] {
  const assets = getAssetRegistry();
  const family = assets.get(id)?.font?.family;
  return family ? [...assets.values()].filter(asset => asset.font?.family === family) : [];
}

