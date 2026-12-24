import { cellKey, type GameConfig, type HexCell, type Player } from './types';
import {
  DEFAULT_FOREST_DENSITY,
  PLAYER_COLORS,
  START_HEX_COUNT,
  clampForestDensity,
  defaultPlayerSetup,
} from './constants';
import { hexDistance, hexNeighbors } from './hex';
import { buildLandMask, resolveMapShape, type ConcreteMapShape } from './mapShapes';
import { hexElevation } from './topo';

export type { ConcreteMapShape } from './mapShapes';
export { MAP_SHAPE_PRESETS, resolveMapShape } from './mapShapes';

export type Rng = (() => number) & {
  state: () => number;
  setState: (value: number) => void;
};

/** Simple seeded PRNG (mulberry32). */
export function createRng(seed: number): Rng {
  let t = seed >>> 0;
  const rng = (() => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  }) as Rng;
  rng.state = () => t;
  rng.setState = (value: number) => {
    t = value >>> 0;
  };
  return rng;
}

export function generateMap(config: GameConfig): {
  cells: Record<string, HexCell>;
  players: Player[];
  mapShape: ConcreteMapShape;
} {
  const rng = createRng(config.seed);
  const shape = resolveMapShape(config.mapShape, rng);
  const radius = config.mapRadius;
  const mask = buildLandMask(shape, radius, config.seed, rng);

  const cells: Record<string, HexCell> = {};
  for (const key of mask) {
    const [q, r] = key.split(',').map(Number);
    cells[key] = {
      q,
      r,
      owner: 0,
      unit: null,
      building: null,
      tree: false,
      palm: false,
      training: null,
      buildTurnsLeft: 0,
      elevation: hexElevation(q, r, config.seed),
    };
  }

  scatterTrees(cells, rng, config.forestDensity ?? DEFAULT_FOREST_DENSITY);

  const players: Player[] = [];
  for (let i = 1; i <= config.playerCount; i++) {
    const setup =
      config.players[i - 1] ??
      defaultPlayerSetup(i - 1, config.humanPlayerId === i);
    players.push({
      id: i,
      name: setup.name || `Государство ${i}`,
      color: setup.color || PLAYER_COLORS[(i - 1) % PLAYER_COLORS.length],
      isHuman: setup.isHuman,
      alive: true,
      teamId: setup.teamId || i,
      ...(setup.isHuman
        ? {}
        : { aiDifficulty: setup.aiDifficulty ?? config.aiDifficulty }),
    });
  }

  placeStartingProvinces(cells, players, rng, config, shape);

  return { cells, players, mapShape: shape };
}

/** Place trees so that ~forestDensity% of hexes are forested (mid elevations preferred). */
export function scatterTrees(
  cells: Record<string, HexCell>,
  rng: () => number,
  forestDensity: number,
): void {
  const density = clampForestDensity(forestDensity);
  const keys = Object.keys(cells);
  if (keys.length === 0 || density <= 0) return;

  const target = Math.round((keys.length * density) / 100);
  if (target <= 0) return;

  const scored = keys.map((k) => {
    const e = cells[k].elevation;
    const mid = e > 0.25 && e < 0.75 ? 1.5 : 1;
    return { k, score: rng() * mid };
  });
  scored.sort((a, b) => b.score - a.score);

  const n = Math.min(target, scored.length);
  for (let i = 0; i < n; i++) {
    const cell = cells[scored[i]!.k]!;
    cell.tree = true;
    if (rng() < 0.35) cell.palm = true;
  }
}

function placeStartingProvinces(
  cells: Record<string, HexCell>,
  players: Player[],
  rng: () => number,
  config: GameConfig,
  shape: ConcreteMapShape,
): void {
  const keys = Object.keys(cells);
  const land = keys.length;
  // Separation scales with land area so odd shapes still space players out
  let minSeparation = Math.max(3, Math.floor(Math.sqrt(land / Math.max(2, players.length)) * 0.85));
  if (shape === 'corridor') minSeparation = Math.max(3, Math.floor(config.mapRadius * 0.45));
  if (shape === 'isthmus' || shape === 'hourglass') {
    minSeparation = Math.max(3, Math.floor(config.mapRadius * 0.35));
  }

  const forest = keys.map((key) => ({
    key,
    tree: cells[key]!.tree,
    palm: cells[key]!.palm,
  }));

  for (let size = START_HEX_COUNT; size >= 1; size--) {
    restoreNeutralLand(cells, forest);
    if (tryPlaceEqualStarts(cells, players, rng, keys, minSeparation, size, false)) return;
    restoreNeutralLand(cells, forest);
    if (tryPlaceEqualStarts(cells, players, rng, keys, 1, size, true)) return;
  }
}

function restoreNeutralLand(
  cells: Record<string, HexCell>,
  forest: { key: string; tree: boolean; palm: boolean }[],
): void {
  for (const item of forest) {
    const cell = cells[item.key]!;
    cell.owner = 0;
    cell.building = null;
    cell.tree = item.tree;
    cell.palm = item.palm;
  }
}

function tryPlaceEqualStarts(
  cells: Record<string, HexCell>,
  players: Player[],
  rng: () => number,
  keys: string[],
  minSeparation: number,
  size: number,
  relax: boolean,
): boolean {
  const starts: string[] = [];
  const attempts = relax ? 120 : 220;

  for (const player of players) {
    let placed = false;
    for (let attempt = 0; attempt < attempts && !placed; attempt++) {
      const key = keys[Math.floor(rng() * keys.length)];
      if (!key) continue;
      const cell = cells[key];
      if (!cell || cell.owner !== 0) continue;

      const tooClose = starts.some((s) => {
        const [sq, sr] = s.split(',').map(Number);
        return hexDistance({ q: cell.q, r: cell.r }, { q: sq, r: sr }) < minSeparation;
      });
      if (tooClose) continue;

      const blob = growBlob(cells, cell.q, cell.r, size, rng);
      if (blob.length !== size) continue;

      for (const bk of blob) {
        const owned = cells[bk]!;
        owned.owner = player.id;
        owned.tree = false;
        owned.palm = false;
      }
      cells[blob[0]!]!.building = 'castle';
      starts.push(blob[0]!);
      placed = true;
    }
    if (!placed) return false;
  }
  return true;
}

function growBlob(
  cells: Record<string, HexCell>,
  q: number,
  r: number,
  size: number,
  rng: () => number,
): string[] {
  const result: string[] = [];
  const start = cellKey(q, r);
  if (!cells[start] || cells[start].owner !== 0) return result;

  const frontier = [start];
  const seen = new Set<string>([start]);

  while (result.length < size && frontier.length > 0) {
    const idx = Math.floor(rng() * frontier.length);
    const key = frontier.splice(idx, 1)[0];
    result.push(key);
    const cell = cells[key];
    for (const n of hexNeighbors(cell.q, cell.r)) {
      const nk = cellKey(n.q, n.r);
      if (!cells[nk] || seen.has(nk) || cells[nk].owner !== 0) continue;
      seen.add(nk);
      frontier.push(nk);
    }
  }
  return result;
}

export function isLand(cells: Record<string, HexCell>, q: number, r: number): boolean {
  return cellKey(q, r) in cells;
}
