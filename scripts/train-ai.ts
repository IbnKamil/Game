import { writeFileSync } from 'node:fs';
import { runAiTurn } from '../src/game/ai';
import {
  DEFAULT_GENOME,
  clampGenome,
  crossoverGenome,
  mutateGenome,
  setGenomeOverride,
  type AiGenome,
} from '../src/game/aiGenome';
import { EVOLVED_GENOME } from '../src/game/evolvedGenome';
import { defaultPlayerSetup } from '../src/game/constants';
import { Game } from '../src/game/Game';
import { createRng } from '../src/game/mapgen';
import type { AiDifficulty, MapShapeId } from '../src/game/types';

const SHAPES: MapShapeId[] = ['hex', 'random', 'crescent', 'lakes', 'corridor', 'star', 'continent', 'hourglass'];
const POP = 12;
const GENERATIONS = Number(process.env.TRAIN_GENERATIONS ?? 28);
const MAX_TURNS = 100;

interface DuelScore {
  hexShare: number;
  wins: number;
  leads: number;
  games: number;
}

function hexesOf(game: Game, ids: number[]): number {
  let n = 0;
  for (const key in game.cells) if (ids.includes(game.cells[key].owner)) n += 1;
  return n;
}

function playMatch(
  seed: number,
  shape: MapShapeId,
  seats: { difficulty: AiDifficulty; genome?: AiGenome }[],
): { winnerId: number | null; hexes: number[] } {
  const players = seats.map((_, i) => {
    const setup = defaultPlayerSetup(i, false);
    setup.aiDifficulty = seats[i]!.difficulty;
    return setup;
  });
  const game = new Game({
    mapRadius: 9,
    playerCount: 8,
    seed,
    players,
    aiDifficulty: 'expert',
    mapShape: shape,
    forestDensity: 10,
    forestSpread: 100,
  });

  for (let turn = 0; turn < MAX_TURNS * 8 && !game.winnerId; turn++) {
    const id = game.currentPlayerId;
    if (!game.currentPlayer()?.alive) {
      game.endTurn();
      continue;
    }
    setGenomeOverride(seats[id - 1]!.genome ?? null);
    runAiTurn(game, id);
    setGenomeOverride(null);
    game.endTurn();
  }

  return {
    winnerId: game.winnerId,
    hexes: seats.map((_, i) => hexesOf(game, [i + 1])),
  };
}

/** Four evolved seats against four experts, with the evolved side rotated. */
function challengeExpert(genome: AiGenome, seed: number, shape: MapShapeId, evolvedFirst: boolean): DuelScore {
  const evolvedSeats = evolvedFirst ? [1, 2, 3, 4] : [5, 6, 7, 8];
  const seats = Array.from({ length: 8 }, (_, i) =>
    evolvedSeats.includes(i + 1)
      ? { difficulty: 'evolved' as const, genome }
      : { difficulty: 'expert' as const },
  );
  const result = playMatch(seed, shape, seats);
  const evolvedHex = evolvedSeats.reduce((sum, id) => sum + result.hexes[id - 1]!, 0);
  const expertHex = result.hexes.reduce((sum, n) => sum + n, 0) - evolvedHex;
  const total = Math.max(1, evolvedHex + expertHex);
  return {
    hexShare: evolvedHex / total,
    wins: result.winnerId != null && evolvedSeats.includes(result.winnerId) ? 1 : 0,
    leads: evolvedHex > expertHex ? 1 : 0,
    games: 1,
  };
}

function evaluate(genome: AiGenome, generation: number, index: number): number {
  let share = 0;
  let wins = 0;
  let leads = 0;
  const games = 6;
  for (let g = 0; g < games; g++) {
    const shape = SHAPES[(generation + index + g) % SHAPES.length]!;
    const duel = challengeExpert(genome, 3000 + generation * 131 + index * 17 + g * 9, shape, g % 2 === 0);
    share += duel.hexShare;
    wins += duel.wins;
    leads += duel.leads;
  }
  return (share / games) * 100 + wins * 8 + leads * 3;
}

function nextGeneration(ranked: { genome: AiGenome; score: number }[], rng: () => number): AiGenome[] {
  const next = ranked.slice(0, 3).map((row) => ({ ...row.genome }));
  if (!next.some((g) => g.openHouse === DEFAULT_GENOME.openHouse && g.capture === DEFAULT_GENOME.capture)) {
    next.push({ ...DEFAULT_GENOME });
  }
  while (next.length < POP) {
    const a = ranked[Math.floor(rng() * 5)]!.genome;
    const b = ranked[Math.floor(rng() * 5)]!.genome;
    next.push(mutateGenome(crossoverGenome(a, b, rng), rng, 0.08));
  }
  return next.slice(0, POP);
}

function writeChampion(genome: AiGenome, generations: number, matches: number, championScore: number): void {
  const body = `import type { AiGenome } from './aiGenome';

/** Replaced by scripts/train-ai.ts after tournament selection. */
export const EVOLVED_GENOME: AiGenome = ${JSON.stringify(clampGenome(genome), null, 2)};

export const EVOLVED_TRAINING = {
  generations: ${generations},
  matches: ${matches},
  championScore: ${championScore.toFixed(3)},
};
`;
  writeFileSync(new URL('../src/game/evolvedGenome.ts', import.meta.url), body);
}

const rng = createRng(20261224);
let population: AiGenome[] = [{ ...DEFAULT_GENOME }, { ...EVOLVED_GENOME }];
while (population.length < POP) population.push(mutateGenome(DEFAULT_GENOME, rng, 0.12));

const started = Date.now();
let matches = 0;
let best = { genome: { ...DEFAULT_GENOME }, score: -1 };

for (let generation = 0; generation < GENERATIONS; generation++) {
  const ranked = population
    .map((genome, index) => {
      const score = evaluate(genome, generation, index);
      matches += 6;
      return { genome, score };
    })
    .sort((a, b) => b.score - a.score);
  if (ranked[0]!.score > best.score) best = { genome: { ...ranked[0]!.genome }, score: ranked[0]!.score };
  console.log(
    JSON.stringify({
      generation,
      best: Number(ranked[0]!.score.toFixed(2)),
      median: Number(ranked[Math.floor(ranked.length / 2)]!.score.toFixed(2)),
      elapsedSec: Math.round((Date.now() - started) / 1000),
    }),
  );
  population = nextGeneration(ranked, rng);
}

writeChampion(best.genome, GENERATIONS, matches, best.score);
console.log(JSON.stringify({ done: true, matches, bestScore: best.score, genome: best.genome }, null, 2));
