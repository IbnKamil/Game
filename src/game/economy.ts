import {
  BUILDING_INCOME_MOD,
  BUILDING_PROTECTION,
  FOREST_SPREAD_BASE_CHANCE,
  FOREST_SPREAD_PALM_CHANCE,
  INCOME_PER_HEX,
  STARTING_MONEY,
  UNIT_UPKEEP,
  clampForestSpread,
  houseBuildTurnsLeft,
} from './constants';
import { hexNeighbors } from './hex';
import {
  cellKey,
  parseKey,
  type HexCell,
  type PlayerId,
  type Province,
  type Unit,
  type UnitRank,
} from './types';

export function rebuildProvinces(
  cells: Record<string, HexCell>,
  previous: Province[],
  nextProvinceId: { value: number },
): Province[] {
  const visited = new Set<string>();
  const provinces: Province[] = [];
  const prevByCapital = new Map(previous.map((p) => [p.capitalKey, p]));

  for (const key of Object.keys(cells)) {
    const cell = cells[key];
    if (cell.owner === 0 || visited.has(key)) continue;

    const hexes = floodOwner(cells, key, cell.owner, visited);
    if (hexes.length === 0) continue;

    // Capitals: prefer existing castle in province, else place on first hex
    let capitalKey =
      hexes.find((h) => cells[h].building === 'castle') ??
      hexes.find((h) => prevByCapital.has(h)) ??
      hexes[0];

    // Ensure exactly one castle in province
    for (const h of hexes) {
      if (cells[h].building === 'castle' && h !== capitalKey) {
        cells[h].building = null;
      }
    }
    if (cells[capitalKey].building !== 'castle') {
      // Don't overwrite farm/tower/house unless empty
      if (
        cells[capitalKey].building === null ||
        cells[capitalKey].building === 'farm'
      ) {
        cells[capitalKey].building = 'castle';
      } else {
        const empty = hexes.find((h) => cells[h].building === null && !cells[h].unit);
        capitalKey = empty ?? hexes[0];
        cells[capitalKey].building = 'castle';
      }
    }

    provinces.push({
      id: nextProvinceId.value++,
      owner: cell.owner,
      hexes,
      capitalKey,
      money: 0,
      unpaidTurns: 0,
    });
  }

  assignProvinceMoney(previous, provinces);
  return provinces;
}

/**
 * Merge sums every previous treasury once.
 * Split keeps the old treasury on the fragment that still holds the old capital.
 */
function assignProvinceMoney(previous: Province[], provinces: Province[]): void {
  if (previous.length === 0) {
    for (const province of provinces) {
      province.money = STARTING_MONEY;
      province.unpaidTurns = 0;
    }
    return;
  }

  const credit = new Map<Province, number>();
  const unpaid = new Map<Province, number>();
  const touched = new Set<Province>();

  for (const prev of previous) {
    const fragments = provinces.filter(
      (province) =>
        province.owner === prev.owner && province.hexes.some((hex) => prev.hexes.includes(hex)),
    );
    if (fragments.length === 0) continue;
    for (const fragment of fragments) touched.add(fragment);

    const keeper =
      fragments.find((fragment) => fragment.hexes.includes(prev.capitalKey)) ??
      [...fragments].sort((a, b) => b.hexes.length - a.hexes.length || a.capitalKey.localeCompare(b.capitalKey))[0]!;
    credit.set(keeper, (credit.get(keeper) ?? 0) + prev.money);
    unpaid.set(keeper, Math.max(unpaid.get(keeper) ?? 0, prev.unpaidTurns ?? 0));
  }

  for (const province of provinces) {
    if (credit.has(province)) {
      province.money = credit.get(province)!;
      province.unpaidTurns = unpaid.get(province) ?? 0;
    } else if (touched.has(province)) {
      province.money = 0;
      province.unpaidTurns = 0;
    } else {
      province.money = province.hexes.length === 1 ? 0 : STARTING_MONEY;
      province.unpaidTurns = 0;
    }
  }
}

function floodOwner(
  cells: Record<string, HexCell>,
  start: string,
  owner: PlayerId,
  visited: Set<string>,
): string[] {
  const result: string[] = [];
  const stack = [start];
  while (stack.length) {
    const key = stack.pop()!;
    if (visited.has(key)) continue;
    const cell = cells[key];
    if (!cell || cell.owner !== owner) continue;
    visited.add(key);
    result.push(key);
    for (const n of hexNeighbors(cell.q, cell.r)) {
      const nk = cellKey(n.q, n.r);
      if (!visited.has(nk) && cells[nk]?.owner === owner) stack.push(nk);
    }
  }
  return result;
}

export function provinceOfHex(
  provinces: Province[],
  key: string,
): Province | undefined {
  return provinces.find((p) => p.hexes.includes(key));
}

export function provincesOfPlayer(provinces: Province[], owner: PlayerId): Province[] {
  return provinces.filter((p) => p.owner === owner);
}

export function countFarms(cells: Record<string, HexCell>, province: Province): number {
  return province.hexes.filter((h) => cells[h].building === 'farm').length;
}

export function farmCost(cells: Record<string, HexCell>, province: Province): number {
  return 12 + 2 * countFarms(cells, province);
}

export function calcIncome(
  cells: Record<string, HexCell>,
  province: Province,
  farmBonusPerFarm = 0,
): number {
  let income = 0;
  for (const key of province.hexes) {
    const cell = cells[key];
    if (cell.tree) continue;
    income += INCOME_PER_HEX;
    if (cell.building) {
      income += BUILDING_INCOME_MOD[cell.building];
      if (cell.building === 'farm' && farmBonusPerFarm > 0) {
        income += farmBonusPerFarm;
      }
    }
  }
  return income;
}

export function calcUpkeep(cells: Record<string, HexCell>, province: Province): number {
  let upkeep = 0;
  for (const key of province.hexes) {
    const u = cells[key].unit;
    // Only charge the province for its owner's units (allied guests are charged elsewhere)
    if (u && u.owner === province.owner) upkeep += UNIT_UPKEEP[u.rank];
  }
  return upkeep;
}

/** Upkeep for a player's units standing on foreign (incl. ally) hexes. */
export function calcForeignUnitUpkeep(
  cells: Record<string, HexCell>,
  playerId: PlayerId,
): number {
  let upkeep = 0;
  for (const key in cells) {
    const cell = cells[key];
    const u = cell.unit;
    if (u && u.owner === playerId && cell.owner !== playerId) {
      upkeep += UNIT_UPKEEP[u.rank];
    }
  }
  return upkeep;
}

export function netIncome(
  cells: Record<string, HexCell>,
  province: Province,
  farmBonusPerFarm = 0,
): number {
  return calcIncome(cells, province, farmBonusPerFarm) - calcUpkeep(cells, province);
}

type AllyFn = (a: PlayerId, b: PlayerId) => boolean;

function isFriendlyUnit(
  unitOwner: PlayerId,
  forOwner: PlayerId,
  allies?: AllyFn,
): boolean {
  return unitOwner === forOwner || !!allies?.(forOwner, unitOwner);
}

/** Defense strength of a hex for the current owner (unit on hex + adjacent friendly units + buildings). */
export function defenseStrength(
  cells: Record<string, HexCell>,
  q: number,
  r: number,
  forOwner: PlayerId,
  allies?: AllyFn,
): number {
  const key = cellKey(q, r);
  const cell = cells[key];
  if (!cell || cell.owner !== forOwner) return 0;

  let strength = 0;
  if (cell.unit && isFriendlyUnit(cell.unit.owner, forOwner, allies)) {
    strength = Math.max(strength, cell.unit.rank);
  }
  if (cell.building && houseBuildTurnsLeft(cell) <= 0) {
    strength = Math.max(strength, BUILDING_PROTECTION[cell.building]);
  }

  for (const n of hexNeighbors(q, r)) {
    const nc = cells[cellKey(n.q, n.r)];
    if (!nc || nc.owner !== forOwner) continue;
    if (nc.unit && isFriendlyUnit(nc.unit.owner, forOwner, allies)) {
      strength = Math.max(strength, nc.unit.rank);
    }
    // Towers/castles protect adjacent hexes
    if (nc.building && houseBuildTurnsLeft(nc) <= 0) {
      const prot = BUILDING_PROTECTION[nc.building];
      if (prot > 0) strength = Math.max(strength, prot);
    }
  }
  return strength;
}

/** Defense excluding the unit standing on the hex (buildings + adjacent still count). */
export function defenseStrengthExcludingHexUnit(
  cells: Record<string, HexCell>,
  q: number,
  r: number,
  forOwner: PlayerId,
  allies?: AllyFn,
): number {
  const key = cellKey(q, r);
  const cell = cells[key];
  if (!cell || cell.owner !== forOwner) return 0;

  let strength = 0;
  if (cell.building && houseBuildTurnsLeft(cell) <= 0) {
    strength = Math.max(strength, BUILDING_PROTECTION[cell.building]);
  }

  for (const n of hexNeighbors(q, r)) {
    const nc = cells[cellKey(n.q, n.r)];
    if (!nc || nc.owner !== forOwner) continue;
    if (nc.unit && isFriendlyUnit(nc.unit.owner, forOwner, allies)) {
      strength = Math.max(strength, nc.unit.rank);
    }
    if (nc.building && houseBuildTurnsLeft(nc) <= 0) {
      const prot = BUILDING_PROTECTION[nc.building];
      if (prot > 0) strength = Math.max(strength, prot);
    }
  }
  return strength;
}

export function stackPower(rank: UnitRank, count: number): number {
  return Math.max(1, count) * 10 ** (rank - 1);
}

export interface AttackResult {
  /** Move is allowed, including a higher-rank attack that loses to numbers. */
  legal: boolean;
  captured: boolean;
  attackerDied: boolean;
  attackerRemaining: number;
  defenderRemaining: number;
}

function buildingDefenseRank(
  cells: Record<string, HexCell>,
  q: number,
  r: number,
  forOwner: PlayerId,
): number {
  const cell = cells[cellKey(q, r)];
  if (!cell || cell.owner !== forOwner) return 0;
  let strength = 0;
  if (cell.building && houseBuildTurnsLeft(cell) <= 0) {
    strength = Math.max(strength, BUILDING_PROTECTION[cell.building]);
  }
  for (const n of hexNeighbors(q, r)) {
    const nc = cells[cellKey(n.q, n.r)];
    if (!nc || nc.owner !== forOwner || !nc.building || houseBuildTurnsLeft(nc) > 0) continue;
    strength = Math.max(strength, BUILDING_PROTECTION[nc.building]);
  }
  return strength;
}

function strongestCoveringUnit(
  cells: Record<string, HexCell>,
  q: number,
  r: number,
  forOwner: PlayerId,
  allies?: AllyFn,
): Unit | null {
  const cell = cells[cellKey(q, r)];
  if (!cell || cell.owner !== forOwner) return null;
  let best: Unit | null = null;
  const consider = (unit: Unit | null | undefined) => {
    if (!unit || !isFriendlyUnit(unit.owner, forOwner, allies)) return;
    if (!best || stackPower(unit.rank, unit.count ?? 1) > stackPower(best.rank, best.count ?? 1)) {
      best = unit;
    }
  };
  consider(cell.unit);
  for (const n of hexNeighbors(q, r)) {
    const nc = cells[cellKey(n.q, n.r)];
    if (!nc || nc.owner !== forOwner) continue;
    consider(nc.unit);
  }
  return best;
}

function remainingAfterLoss(winnerRank: UnitRank, winnerCount: number, loserPower: number): number {
  const left = stackPower(winnerRank, winnerCount) - loserPower;
  const unit = 10 ** (winnerRank - 1);
  return Math.max(1, Math.floor(left / unit));
}

/** Resolve an attack, including numeric superiority across ranks. */
export function resolveAttack(
  cells: Record<string, HexCell>,
  attacker: Unit,
  targetQ: number,
  targetR: number,
  allies?: AllyFn,
): AttackResult {
  const fail: AttackResult = {
    legal: false,
    captured: false,
    attackerDied: false,
    attackerRemaining: attacker.count ?? 1,
    defenderRemaining: 0,
  };
  const target = cells[cellKey(targetQ, targetR)];
  if (!target) return fail;
  if (target.owner === attacker.owner) return fail;
  if (allies?.(attacker.owner, target.owner)) return fail;
  if (target.unit && allies?.(attacker.owner, target.unit.owner)) return fail;

  const atkCount = attacker.count ?? 1;
  const atkPower = stackPower(attacker.rank, atkCount);
  const buildings = buildingDefenseRank(cells, targetQ, targetR, target.owner);
  if (buildings > 0 && attacker.rank <= buildings) return fail;

  const cover = strongestCoveringUnit(cells, targetQ, targetR, target.owner, allies);
  const defender = target.unit && !allies?.(attacker.owner, target.unit.owner) ? target.unit : null;
  const defenderCount = defender ? (defender.count ?? 1) : 0;

  if (!cover) {
    return {
      legal: true,
      captured: true,
      attackerDied: false,
      attackerRemaining: atkCount,
      defenderRemaining: 0,
    };
  }

  const coverPower = stackPower(cover.rank, cover.count ?? 1);
  const attackerWins =
    atkPower > coverPower || (atkPower === coverPower && attacker.rank > cover.rank);

  if (attackerWins) {
    let remaining = atkCount;
    if (defender) {
      if (attacker.rank === defender.rank) remaining = atkCount - defenderCount;
      else if (attacker.rank < defender.rank) {
        remaining = remainingAfterLoss(attacker.rank, atkCount, stackPower(defender.rank, defenderCount));
      }
    }
    return {
      legal: remaining >= 1,
      captured: remaining >= 1,
      attackerDied: false,
      attackerRemaining: Math.max(1, remaining),
      defenderRemaining: 0,
    };
  }

  // Higher rank may still attack a stronger lower stack, then die and thin it.
  if (
    defender &&
    attacker.rank > defender.rank &&
    cover === defender &&
    stackPower(defender.rank, defenderCount) > atkPower
  ) {
    return {
      legal: true,
      captured: false,
      attackerDied: true,
      attackerRemaining: 0,
      defenderRemaining: remainingAfterLoss(defender.rank, defenderCount, atkPower),
    };
  }

  return fail;
}

/** Can attacker capture target hex? */
export function canCapture(
  cells: Record<string, HexCell>,
  attacker: Unit,
  targetQ: number,
  targetR: number,
  allies?: AllyFn,
): boolean {
  return resolveAttack(cells, attacker, targetQ, targetR, allies).captured;
}

export function canMoveOntoFriendly(
  cells: Record<string, HexCell>,
  unit: Unit,
  targetQ: number,
  targetR: number,
): boolean {
  const target = cells[cellKey(targetQ, targetR)];
  if (!target || target.owner !== unit.owner) return false;
  if (!target.unit) return true;
  // Same-rank stacks may merge
  return target.unit.rank === unit.rank;
}

export function applyIncomeAndStarve(
  cells: Record<string, HexCell>,
  provinces: Province[],
  farmBonusPerFarm = 0,
): { messages: string[]; failedIds: Set<number> } {
  const messages: string[] = [];
  const failedIds = new Set<number>();
  for (const p of provinces) {
    const net = netIncome(cells, p, farmBonusPerFarm);
    p.money += net;
    if (p.money < 0) {
      failedIds.add(p.id);
      const starved = noteUnpaidUpkeep(cells, p);
      messages.push(
        starved
          ? `Провинция игрока ${p.owner} разорена — юниты погибли.`
          : `Провинция игрока ${p.owner} не оплатила содержание. Юниты погибнут, если это повторится на следующем ходу.`,
      );
    }
  }
  return { messages, failedIds };
}

/** First unpaid turn warns and keeps units. The next unpaid turn kills them. */
export function noteUnpaidUpkeep(
  cells: Record<string, HexCell>,
  province: Province,
): boolean {
  const unpaid = (province.unpaidTurns ?? 0) + 1;
  province.unpaidTurns = unpaid;
  province.money = 0;
  if (unpaid < 2) return false;

  for (const key of province.hexes) {
    const cell = cells[key];
    if (cell.unit) {
      cell.unit = null;
      cell.tree = true;
    }
  }
  province.unpaidTurns = 0;
  return true;
}

export function spreadTrees(
  cells: Record<string, HexCell>,
  rng: () => number,
  forestSpread = 100,
): void {
  const speed = clampForestSpread(forestSpread) / 100;
  if (speed <= 0) return;

  const toGrow: string[] = [];
  for (const cell of Object.values(cells)) {
    if (!cell.tree) continue;
    for (const n of hexNeighbors(cell.q, cell.r)) {
      const nk = cellKey(n.q, n.r);
      const nc = cells[nk];
      if (!nc || nc.tree || nc.unit || nc.building) continue;
      const chance = (cell.palm ? FOREST_SPREAD_PALM_CHANCE : FOREST_SPREAD_BASE_CHANCE) * speed;
      if (rng() < chance) toGrow.push(nk);
    }
  }
  for (const key of toGrow) {
    cells[key].tree = true;
    if (rng() < 0.2) cells[key].palm = true;
  }
}

export function resetMovedFlags(cells: Record<string, HexCell>, owner: PlayerId): void {
  for (const cell of Object.values(cells)) {
    if (cell.unit && cell.unit.owner === owner) cell.unit.moved = false;
  }
}

export function adjacentEmptyOwned(
  cells: Record<string, HexCell>,
  q: number,
  r: number,
  owner: PlayerId,
): string[] {
  const result: string[] = [];
  // Prefer adjacent, then the house hex itself if empty
  for (const n of hexNeighbors(q, r)) {
    const nk = cellKey(n.q, n.r);
    const nc = cells[nk];
    if (nc && nc.owner === owner && !nc.unit && !nc.tree) result.push(nk);
  }
  const self = cellKey(q, r);
  const sc = cells[self];
  if (sc && sc.owner === owner && !sc.unit && !sc.tree) result.push(self);
  return result;
}

export function listProvinceUnits(cells: Record<string, HexCell>, province: Province): Unit[] {
  const units: Unit[] = [];
  for (const key of province.hexes) {
    const u = cells[key].unit;
    if (u) units.push(u);
  }
  return units;
}

export function hexLabel(key: string): string {
  const { q, r } = parseKey(key);
  return `(${q},${r})`;
}
