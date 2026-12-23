import { runAiTurn } from '../src/game/ai';
import { DEFAULT_GENOME, setGenomeOverride, type AiGenome } from '../src/game/aiGenome';
import { defaultPlayerSetup } from '../src/game/constants';
import { EVOLVED_GENOME } from '../src/game/evolvedGenome';
import { Game } from '../src/game/Game';
import type { MapShapeId } from '../src/game/types';

const SHAPES: MapShapeId[] = ['hex', 'random', 'crescent', 'lakes', 'corridor', 'star', 'continent', 'hourglass'];

function hexes(game: Game, ids: number[]): number {
  let n = 0;
  for (const key in game.cells) if (ids.includes(game.cells[key].owner)) n += 1;
  return n;
}

function play(seed: number, shape: MapShapeId, evolvedSeats: number[], genome: AiGenome) {
  const players = Array.from({ length: 8 }, (_, i) => {
    const setup = defaultPlayerSetup(i, false);
    setup.aiDifficulty = evolvedSeats.includes(i + 1) ? 'evolved' : 'expert';
    return setup;
  });
  const game = new Game({
    mapRadius: 9,
    playerCount: 8,
    seed,
    players,
    aiDifficulty: 'expert',
    mapShape: shape,
  });
  for (let turn = 0; turn < 100 * 8 && !game.winnerId; turn++) {
    const id = game.currentPlayerId;
    if (!game.currentPlayer()?.alive) {
      game.endTurn();
      continue;
    }
    if (evolvedSeats.includes(id)) setGenomeOverride(genome);
    runAiTurn(game, id);
    setGenomeOverride(null);
    game.endTurn();
  }
  const expertSeats = [1, 2, 3, 4, 5, 6, 7, 8].filter((id) => !evolvedSeats.includes(id));
  return {
    evolvedHex: hexes(game, evolvedSeats),
    expertHex: hexes(game, expertSeats),
    winnerEvolved: game.winnerId != null && evolvedSeats.includes(game.winnerId),
    winnerExpert: game.winnerId != null && expertSeats.includes(game.winnerId),
  };
}

function series(genome: AiGenome, label: string) {
  let evolvedHex = 0;
  let expertHex = 0;
  let evolvedWins = 0;
  let expertWins = 0;
  let evolvedLead = 0;
  const rounds = 32;
  for (let i = 0; i < rounds; i++) {
    const evolvedFirst = i % 2 === 0;
    const seats = evolvedFirst ? [1, 2, 3, 4] : [5, 6, 7, 8];
    const result = play(8000 + i * 19, SHAPES[i % SHAPES.length]!, seats, genome);
    evolvedHex += result.evolvedHex;
    expertHex += result.expertHex;
    if (result.winnerEvolved) evolvedWins += 1;
    if (result.winnerExpert) expertWins += 1;
    if (result.evolvedHex > result.expertHex) evolvedLead += 1;
  }
  console.log(JSON.stringify({ label, rounds, evolvedHex, expertHex, evolvedWins, expertWins, evolvedLead }));
}

series(DEFAULT_GENOME, 'default-as-evolved');
series(EVOLVED_GENOME, 'trained');
