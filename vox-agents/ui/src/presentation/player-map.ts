/** Lays out the hex map on the Play page: decorative land, with one lit territory for each player. */

/** Who leads a player on the map: the person, an LLM or Vox Populi. */
export type MapLead = 'you' | 'llm' | 'vp';

/** A tile as column and row. Odd rows sit half a tile to the right. */
type Tile = readonly [column: number, row: number];

/** One player's tiles, as SVG shapes. */
export interface Territory {
  lead: MapLead;
  /** Its own tiles, as one path. */
  land: string;
  /** The outline of its land. */
  border: string;
  /** The points of its center tile, and that tile's center. */
  seat: string;
  center: readonly [x: number, y: number];
}

const radius = 18, columns = 23, rows = 13;
/** The drawing's size, in the units of its shapes. */
export const mapSize = { width: 656, height: 320 };
/** The person's tile, near the middle of the visible part. */
const home: Tile = [15, 4];

/** A small repeatable random source, so that a setup always gets the same map. */
function randomFrom(seed: number): () => number {
  return () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

/** Turn a setup's ID into a seed. */
function seedOf(text: string): number {
  return [...text].reduce((seed, character) => (seed * 31 + character.charCodeAt(0)) >>> 0, 7);
}

/** The center of a tile. */
function centerOf([column, row]: Tile): readonly [number, number] {
  return [Math.round(((column + (row % 2) / 2) * radius * Math.sqrt(3) - 8) * 10) / 10, row * radius * 1.5 - 4];
}

/** One of a tile's six corners, as an SVG point. */
function corner(tile: Tile, index: number): string {
  const [x, y] = centerOf(tile), angle = Math.PI / 180 * (60 * index - 30);
  return `${(x + radius * Math.cos(angle)).toFixed(1)},${(y + radius * Math.sin(angle)).toFixed(1)}`;
}

/** All corners of a tile, as SVG points. */
const cornersOf = (tile: Tile): string => [0, 1, 2, 3, 4, 5].map(index => corner(tile, index)).join(' ');

/** A path around each of the tiles. */
const pathOf = (tiles: readonly Tile[]): string => tiles.map(tile => `M${cornersOf(tile)}Z`).join('');

/** The neighbors of a tile, in the order of the edges between its corners. */
function neighbors([column, row]: Tile): Tile[] {
  const right = column + row % 2;
  return [[column + 1, row], [right, row + 1], [right - 1, row + 1], [column - 1, row], [right - 1, row - 1], [right, row - 1]];
}

/** The number of steps between two tiles. */
function distance(from: Tile, to: Tile): number {
  /** A tile in cube coordinates, where distances are the largest difference. */
  const cube = ([column, row]: Tile): number[] => { const q = column - (row - row % 2) / 2; return [q, row, -q - row]; };
  const other = cube(to);
  return Math.max(...cube(from).map((value, index) => Math.abs(value - other[index]!)));
}

/** Spread the players over the visible part of the map, as far apart as their number allows. */
function placeSeats(count: number, seed: number): Tile[] {
  let seats: Tile[] = [];
  for (let gap = 4; gap > 0; gap--) {
    // The edges are for a full map only, so that whole territories stay in view.
    const [left, bottom] = gap < 3 ? [7, 8] : [9, 7];
    const spots: Tile[] = [];
    for (let row = 1; row < bottom; row++) for (let column = left; column < 20; column++) spots.push([column, row]);
    for (let attempt = 0; attempt < 60; attempt++) {
      const random = randomFrom(seed + attempt * 97);
      const shuffled = spots.map(spot => ({ spot, order: random() })).sort((one, other) => one.order - other.order);
      seats = [home];
      for (const { spot } of shuffled) {
        if (seats.length < count && seats.every(seat => distance(seat, spot) >= gap)) seats.push(spot);
      }
      if (seats.length === count) return seats;
    }
  }
  return seats;
}

/** The map's land in three shades, and the grid over it. The same for every setup. */
export const mapLand = ((): { grid: string; shades: string[] } => {
  const random = randomFrom(5), tiles: Tile[] = [], shades: Tile[][] = [[], [], []];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      tiles.push([column, row]);
      // Half of the tiles stay empty.
      shades[Math.floor(random() * 6) - 3]?.push([column, row]);
    }
  }
  return { grid: pathOf(tiles), shades: shades.map(pathOf) };
})();

/**
 * Give each player a center tile and the free land around it.
 *
 * @param name What the map belongs to. The same name always gives the same map.
 * @param leads Who leads each player. The first one gets the middle of the map.
 */
export function layOutPlayers(name: string, leads: readonly MapLead[]): Territory[] {
  if (!leads.length) return [];
  const seats = placeSeats(leads.length, seedOf(name));
  const owners = new Map(seats.map((seat, index) => [String(seat), index]));
  seats.forEach((seat, index) => {
    for (const tile of neighbors(seat)) if (!owners.has(String(tile))) owners.set(String(tile), index);
  });
  return seats.map((seat, index) => {
    const own = [seat, ...neighbors(seat)].filter(tile => owners.get(String(tile)) === index);
    const border = own.flatMap(tile => neighbors(tile).map((other, edge) =>
      owners.get(String(other)) === index ? '' : `M${corner(tile, edge)}L${corner(tile, (edge + 1) % 6)}`)).join('');
    return { lead: leads[index]!, land: pathOf(own), border, seat: cornersOf(seat), center: centerOf(seat) };
  });
}
