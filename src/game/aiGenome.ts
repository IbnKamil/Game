/** Tunable weights for the strategic planner. Defaults match the current Expert. */
export interface AiGenome {
  openFarm: number;
  openHouse: number;
  techHouse: number;
  extraHouse: number;
  tower: number;
  farm: number;
  farmRatio: number;
  armyOpening: number;
  armyExpand: number;
  armyPressure: number;
  capture: number;
  neutral: number;
  focus: number;
  humanFocus: number;
}

export const GENOME_KEYS = [
  'openFarm',
  'openHouse',
  'techHouse',
  'extraHouse',
  'tower',
  'farm',
  'farmRatio',
  'armyOpening',
  'armyExpand',
  'armyPressure',
  'capture',
  'neutral',
  'focus',
  'humanFocus',
] as const satisfies readonly (keyof AiGenome)[];

export const DEFAULT_GENOME: AiGenome = {
  openFarm: 900,
  openHouse: 850,
  techHouse: 200,
  extraHouse: 160,
  tower: 120,
  farm: 90,
  farmRatio: 0.85,
  armyOpening: 0.7,
  armyExpand: 0.9,
  armyPressure: 1.05,
  capture: 120,
  neutral: 55,
  focus: 70,
  humanFocus: 55,
};

const LIMITS: Record<keyof AiGenome, [number, number]> = {
  openFarm: [400, 1200],
  openHouse: [400, 1300],
  techHouse: [80, 420],
  extraHouse: [60, 320],
  tower: [40, 260],
  farm: [30, 220],
  farmRatio: [0.35, 1],
  armyOpening: [0.35, 1.2],
  armyExpand: [0.45, 1.4],
  armyPressure: [0.55, 1.6],
  capture: [60, 220],
  neutral: [20, 120],
  focus: [10, 140],
  humanFocus: [0, 120],
};

let active: AiGenome = DEFAULT_GENOME;
let override: AiGenome | null = null;

export function activeGenome(): AiGenome {
  return active;
}

export function setActiveGenome(genome: AiGenome): void {
  active = genome;
}

export function genomeOverride(): AiGenome | null {
  return override;
}

export function setGenomeOverride(genome: AiGenome | null): void {
  override = genome;
}

export function clampGenome(genome: AiGenome): AiGenome {
  const next = { ...genome };
  for (const key of GENOME_KEYS) {
    const [min, max] = LIMITS[key];
    const value = Number(next[key]);
    next[key] = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : DEFAULT_GENOME[key];
  }
  return next;
}

export function mutateGenome(genome: AiGenome, rng: () => number, scale = 0.12): AiGenome {
  const next = { ...genome };
  for (const key of GENOME_KEYS) {
    if (rng() > 0.45) continue;
    const [min, max] = LIMITS[key];
    const span = max - min;
    next[key] = next[key] + (rng() * 2 - 1) * span * scale;
  }
  return clampGenome(next);
}

export function crossoverGenome(a: AiGenome, b: AiGenome, rng: () => number): AiGenome {
  const next = { ...a };
  for (const key of GENOME_KEYS) next[key] = rng() < 0.5 ? a[key] : b[key];
  return clampGenome(next);
}
