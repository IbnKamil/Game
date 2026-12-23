import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import {
  DEFAULT_GENOME,
  clampGenome,
  crossoverGenome,
  mutateGenome,
  type AiGenome,
} from '../src/game/aiGenome';
import { EVOLVED_GENOME, EVOLVED_TRAINING } from '../src/game/evolvedGenome';
import { createRng } from '../src/game/mapgen';
import { challenge, scoreFromDuels, TRAIN_SHAPES } from './matchSim';
import type { EvalJob } from './train-worker';

const POP = Number(process.env.TRAIN_POP ?? 16);
const GENERATIONS = Number(process.env.TRAIN_GENERATIONS ?? 36);
const EXPERT_GAMES = Number(process.env.TRAIN_EXPERT_GAMES ?? 8);
const CHAMPION_GAMES = Number(process.env.TRAIN_CHAMPION_GAMES ?? 4);
const WORKERS = Math.max(1, Number(process.env.TRAIN_WORKERS ?? 4));
const PLAYOFF_GAMES = Number(process.env.TRAIN_PLAYOFF_GAMES ?? 24);
const DRY_RUN = process.env.TRAIN_DRY === '1';
const WORKER_BUNDLE = new URL('../.train-worker.mjs', import.meta.url);

interface Ranked {
  genome: AiGenome;
  score: number;
  expert: number;
  vsChampion: number;
}

function genomesEqual(a: AiGenome, b: AiGenome): boolean {
  return JSON.stringify(clampGenome(a)) === JSON.stringify(clampGenome(b));
}

function uniqueGenomes(genomes: AiGenome[]): AiGenome[] {
  const out: AiGenome[] = [];
  for (const genome of genomes) {
    if (!out.some((other) => genomesEqual(other, genome))) out.push(clampGenome(genome));
  }
  return out;
}

function nextGeneration(ranked: Ranked[], rng: () => number, champion: AiGenome, generation: number): AiGenome[] {
  const next = uniqueGenomes([
    champion,
    DEFAULT_GENOME,
    ...ranked.slice(0, 4).map((row) => row.genome),
  ]);
  const scale = generation < GENERATIONS * 0.45 ? 0.1 : generation < GENERATIONS * 0.75 ? 0.07 : 0.045;
  while (next.length < POP) {
    const a = ranked[Math.floor(rng() * Math.min(6, ranked.length))]!.genome;
    const b = ranked[Math.floor(rng() * Math.min(6, ranked.length))]!.genome;
    next.push(mutateGenome(crossoverGenome(a, b, rng), rng, scale));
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

function heldOutVsExpert(genome: AiGenome, games: number, seedBase: number): { score: number; hexShare: number; wins: number; leads: number } {
  const duels = [];
  for (let i = 0; i < games; i++) {
    duels.push(challenge(genome, 'expert', seedBase + i * 17, TRAIN_SHAPES[i % TRAIN_SHAPES.length]!, i % 2 === 0));
  }
  let hexShare = 0;
  let wins = 0;
  let leads = 0;
  for (const duel of duels) {
    hexShare += duel.hexShare;
    wins += duel.wins;
    leads += duel.leads;
  }
  return { score: scoreFromDuels(duels), hexShare: hexShare / games, wins, leads };
}

function heldOutHeadToHead(challenger: AiGenome, champion: AiGenome, games: number, seedBase: number) {
  const duels = [];
  for (let i = 0; i < games; i++) {
    duels.push(challenge(challenger, champion, seedBase + i * 19, TRAIN_SHAPES[i % TRAIN_SHAPES.length]!, i % 2 === 0));
  }
  let hexShare = 0;
  let wins = 0;
  let leads = 0;
  for (const duel of duels) {
    hexShare += duel.hexShare;
    wins += duel.wins;
    leads += duel.leads;
  }
  return { score: scoreFromDuels(duels), hexShare: hexShare / games, wins, leads, games };
}

class WorkerPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: Array<{
    job: EvalJob & { taskId: number };
    resolve: (value: { score: number; expert: number; vsChampion: number; games: number }) => void;
    reject: (error: Error) => void;
  }> = [];
  private pending = new Map<
    number,
    {
      resolve: (value: { score: number; expert: number; vsChampion: number; games: number }) => void;
      reject: (error: Error) => void;
      worker: Worker;
    }
  >();
  private nextId = 1;

  constructor(size: number) {
    for (let i = 0; i < size; i++) {
      const worker = new Worker(WORKER_BUNDLE);
      worker.on('message', (msg: { taskId: number; score: number; expert: number; vsChampion: number; games: number }) => {
        const pending = this.pending.get(msg.taskId);
        if (!pending) return;
        this.pending.delete(msg.taskId);
        pending.resolve(msg);
        this.idle.push(pending.worker);
        this.pump();
      });
      worker.on('error', (error) => {
        for (const [taskId, pending] of this.pending) {
          if (pending.worker === worker) {
            this.pending.delete(taskId);
            pending.reject(error);
          }
        }
      });
      this.workers.push(worker);
      this.idle.push(worker);
    }
  }

  run(job: EvalJob): Promise<{ score: number; expert: number; vsChampion: number; games: number }> {
    const taskId = this.nextId++;
    return new Promise((resolve, reject) => {
      this.queue.push({ job: { ...job, taskId }, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    while (this.idle.length && this.queue.length) {
      const worker = this.idle.pop()!;
      const item = this.queue.shift()!;
      this.pending.set(item.job.taskId, { resolve: item.resolve, reject: item.reject, worker });
      worker.postMessage(item.job);
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.terminate()));
  }
}

const bundled = spawnSync(
  'npx',
  ['esbuild', 'scripts/train-worker.ts', '--bundle', '--platform=node', '--format=esm', '--outfile=.train-worker.mjs'],
  { cwd: new URL('..', import.meta.url), stdio: 'inherit' },
);
if (bundled.status !== 0) {
  throw new Error('Failed to bundle training worker');
}

const rng = createRng(Number(process.env.TRAIN_SEED ?? 20261226));
const reigning = clampGenome(EVOLVED_GENOME);
let population = uniqueGenomes([
  reigning,
  DEFAULT_GENOME,
  mutateGenome(reigning, rng, 0.08),
  mutateGenome(reigning, rng, 0.12),
  mutateGenome(DEFAULT_GENOME, rng, 0.1),
]);
while (population.length < POP) population.push(mutateGenome(reigning, rng, 0.14));

const started = Date.now();
let matches = 0;
let best = { genome: { ...reigning }, score: -1 };
const hall: AiGenome[] = [reigning, DEFAULT_GENOME];

const pool = new WorkerPool(WORKERS);

try {
  for (let generation = 0; generation < GENERATIONS; generation++) {
    const ranked = (
      await Promise.all(
        population.map(async (genome, index) => {
          const result = await pool.run({
            genome,
            champion: reigning,
            generation,
            index,
            expertGames: EXPERT_GAMES,
            championGames: CHAMPION_GAMES,
          });
          matches += result.games;
          return { genome, score: result.score, expert: result.expert, vsChampion: result.vsChampion };
        }),
      )
    ).sort((a, b) => b.score - a.score);

    if (ranked[0]!.score > best.score) best = { genome: { ...ranked[0]!.genome }, score: ranked[0]!.score };
    for (const row of ranked.slice(0, 3)) {
      if (!hall.some((genome) => genomesEqual(genome, row.genome))) hall.push({ ...row.genome });
    }

    console.log(
      JSON.stringify({
        generation,
        best: Number(ranked[0]!.score.toFixed(2)),
        expert: Number(ranked[0]!.expert.toFixed(2)),
        vsChampion: Number(ranked[0]!.vsChampion.toFixed(2)),
        median: Number(ranked[Math.floor(ranked.length / 2)]!.score.toFixed(2)),
        elapsedSec: Math.round((Date.now() - started) / 1000),
        matches,
      }),
    );
    population = nextGeneration(ranked, rng, reigning, generation);
  }
} finally {
  await pool.close();
}

const playoff = uniqueGenomes([reigning, DEFAULT_GENOME, best.genome, ...hall, ...population.slice(0, 4)]).slice(0, 8);
console.log(JSON.stringify({ playoff: playoff.length, matches }));

const playoffRows = playoff.map((genome, index) => {
  const vsExpert = heldOutVsExpert(genome, PLAYOFF_GAMES, 70000);
  matches += PLAYOFF_GAMES;
  const vsChampion = genomesEqual(genome, reigning)
    ? { score: 50, hexShare: 0.5, wins: 0, leads: 0, games: 0 }
    : heldOutHeadToHead(genome, reigning, 16, 81000);
  matches += vsChampion.games;
  const row = {
    index,
    vsExpert,
    vsChampion,
    crownedScore: vsExpert.hexShare * 100 + (vsChampion.hexShare - 0.5) * 40,
  };
  console.log(JSON.stringify({ playoff: row, genome }));
  return { genome, ...row };
});

playoffRows.sort(
  (a, b) => b.vsExpert.hexShare - a.vsExpert.hexShare || b.vsChampion.hexShare - a.vsChampion.hexShare,
);
const winner = playoffRows[0]!;
const reigningRow = playoffRows.find((row) => genomesEqual(row.genome, reigning))!;

const notWorseVsExpert = winner.vsExpert.hexShare + 0.004 >= reigningRow.vsExpert.hexShare;
const improvesExpert = winner.vsExpert.hexShare >= reigningRow.vsExpert.hexShare + 0.02;
const holdsChampion = winner.vsChampion.hexShare >= 0.48;
const beatsChampion = winner.vsChampion.hexShare >= 0.52;
const keepReigning =
  genomesEqual(winner.genome, reigning) ||
  !notWorseVsExpert ||
  !holdsChampion ||
  !(improvesExpert || beatsChampion);

const champion = keepReigning ? reigning : winner.genome;
const championScore = keepReigning ? reigningRow.vsExpert.score : winner.vsExpert.score;
const totalGenerations = EVOLVED_TRAINING.generations + GENERATIONS;
const totalMatches = EVOLVED_TRAINING.matches + matches;

if (!DRY_RUN) writeChampion(champion, totalGenerations, totalMatches, championScore);
console.log(
  JSON.stringify(
    {
      done: true,
      keptReigning: keepReigning,
      matches,
      totalMatches,
      reigning: reigningRow.vsExpert,
      winner: { vsExpert: winner.vsExpert, vsChampion: winner.vsChampion },
      genome: champion,
    },
    null,
    2,
  ),
);
