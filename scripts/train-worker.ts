import { parentPort } from 'node:worker_threads';
import type { AiGenome } from '../src/game/aiGenome';
import { challenge, scoreFromDuels, TRAIN_SHAPES, type DuelScore } from './matchSim';
import type { MapShapeId } from '../src/game/types';

export interface EvalJob {
  genome: AiGenome;
  champion: AiGenome;
  generation: number;
  index: number;
  expertGames: number;
  championGames: number;
}

function evaluate(job: EvalJob): { score: number; expert: number; vsChampion: number; games: number } {
  const expertDuels: DuelScore[] = [];
  const championDuels: DuelScore[] = [];

  for (let g = 0; g < job.expertGames; g++) {
    const shape = TRAIN_SHAPES[(job.generation + job.index + g) % TRAIN_SHAPES.length] as MapShapeId;
    expertDuels.push(
      challenge(job.genome, 'expert', 41000 + job.generation * 211 + job.index * 29 + g * 13, shape, g % 2 === 0),
    );
  }
  for (let g = 0; g < job.championGames; g++) {
    const shape = TRAIN_SHAPES[(job.generation * 3 + job.index + g) % TRAIN_SHAPES.length] as MapShapeId;
    championDuels.push(
      challenge(
        job.genome,
        job.champion,
        52000 + job.generation * 173 + job.index * 31 + g * 11,
        shape,
        g % 2 === 0,
      ),
    );
  }

  const expert = scoreFromDuels(expertDuels);
  const vsChampion = scoreFromDuels(championDuels);
  return {
    score: expert * 0.62 + vsChampion * 0.38,
    expert,
    vsChampion,
    games: expertDuels.length + championDuels.length,
  };
}

parentPort?.on('message', (job: EvalJob & { taskId: number }) => {
  const result = evaluate(job);
  parentPort?.postMessage({ taskId: job.taskId, ...result });
});
