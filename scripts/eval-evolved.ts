import { DEFAULT_GENOME, type AiGenome } from '../src/game/aiGenome';
import { EVOLVED_GENOME } from '../src/game/evolvedGenome';
import { challenge, TRAIN_SHAPES } from './matchSim';

function series(genome: AiGenome, opponent: AiGenome | 'expert', label: string, rounds: number, seedBase: number) {
  let hexShare = 0;
  let wins = 0;
  let leads = 0;
  for (let i = 0; i < rounds; i++) {
    const result = challenge(genome, opponent, seedBase + i * 19, TRAIN_SHAPES[i % TRAIN_SHAPES.length]!, i % 2 === 0);
    hexShare += result.hexShare;
    wins += result.wins;
    leads += result.leads;
  }
  console.log(
    JSON.stringify({
      label,
      rounds,
      hexShare: Number((hexShare / rounds).toFixed(4)),
      wins,
      leads,
    }),
  );
}

series(DEFAULT_GENOME, 'expert', 'default-as-evolved-vs-expert', 32, 8000);
series(EVOLVED_GENOME, 'expert', 'champion-vs-expert', 48, 170000);
