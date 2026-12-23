import { runAiTurn } from '../src/game/ai';
import { setGenomeOverride, type AiGenome } from '../src/game/aiGenome';
import { defaultPlayerSetup } from '../src/game/constants';
import { Game } from '../src/game/Game';
import type { AiDifficulty, MapShapeId } from '../src/game/types';

export const TRAIN_SHAPES: MapShapeId[] = [
  'hex',
  'random',
  'crescent',
  'lakes',
  'corridor',
  'star',
  'continent',
  'hourglass',
];

export interface SeatPlan {
  difficulty: AiDifficulty;
  genome?: AiGenome;
}

export interface MatchResult {
  winnerId: number | null;
  hexes: number[];
}

export interface DuelScore {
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

export function playMatch(seed: number, shape: MapShapeId, seats: SeatPlan[], maxTurns = 100): MatchResult {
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

  for (let turn = 0; turn < maxTurns * 8 && !game.winnerId; turn++) {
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

export function duelScore(result: MatchResult, challengerSeats: number[]): DuelScore {
  const challengerHex = challengerSeats.reduce((sum, id) => sum + result.hexes[id - 1]!, 0);
  const totalHex = result.hexes.reduce((sum, n) => sum + n, 0);
  const opponentHex = totalHex - challengerHex;
  const total = Math.max(1, challengerHex + opponentHex);
  return {
    hexShare: challengerHex / total,
    wins: result.winnerId != null && challengerSeats.includes(result.winnerId) ? 1 : 0,
    leads: challengerHex > opponentHex ? 1 : 0,
    games: 1,
  };
}

export function challenge(
  challenger: AiGenome,
  opponent: AiGenome | 'expert',
  seed: number,
  shape: MapShapeId,
  challengerFirst: boolean,
): DuelScore {
  const challengerSeats = challengerFirst ? [1, 2, 3, 4] : [5, 6, 7, 8];
  const seats: SeatPlan[] = Array.from({ length: 8 }, (_, i) => {
    if (challengerSeats.includes(i + 1)) {
      return { difficulty: 'evolved', genome: challenger };
    }
    if (opponent === 'expert') return { difficulty: 'expert' };
    return { difficulty: 'evolved', genome: opponent };
  });
  return duelScore(playMatch(seed, shape, seats), challengerSeats);
}

export function scoreFromDuels(duels: DuelScore[]): number {
  if (duels.length === 0) return 0;
  let share = 0;
  let wins = 0;
  let leads = 0;
  for (const duel of duels) {
    share += duel.hexShare;
    wins += duel.wins;
    leads += duel.leads;
  }
  const games = duels.length;
  return (share / games) * 100 + wins * 8 + leads * 3;
}
