import { describe, expect, it } from 'vitest';
import { defaultPlayerSetup } from '../src/game/constants';
import type { GameConfig } from '../src/game/types';
import { MatchHub } from './match';

function config(playerCount = 2): GameConfig {
  return {
    mapRadius: 6,
    playerCount,
    seed: 42,
    players: Array.from({ length: playerCount }, (_, i) => defaultPlayerSetup(i, false)),
    aiDifficulty: 'easy',
    mapShape: 'hex',
    forestDensity: 0,
  };
}

describe('online match hub', () => {
  it('creates a room and lets a second player join by code', () => {
    const hub = new MatchHub();
    const room = hub.createRoom('a', 'Анна', config(), false);
    expect(room.code).toHaveLength(5);
    const joined = hub.joinRoom('b', 'Борис', room.code);
    expect(joined.seats.filter((s) => s.token).map((s) => s.name)).toEqual(['Анна', 'Борис']);
  });

  it('seats a quick match into an open room with the same player count', () => {
    const hub = new MatchHub();
    const first = hub.quickMatch('a', 'Анна', config(2));
    expect(first.started).toBe(false);
    const second = hub.quickMatch('b', 'Борис', config(2));
    expect(second.code).toBe(first.code);
    expect(second.started).toBe(true);
    expect(second.game?.players.filter((p) => p.isHuman)).toHaveLength(2);
  });

  it('rejects an action from the player who does not own the turn', () => {
    const hub = new MatchHub();
    const room = hub.createRoom('a', 'Анна', config(), false);
    hub.joinRoom('b', 'Борис', room.code);
    hub.startMatch('a');
    expect(() => hub.applyAction('b', { type: 'endTurn' })).toThrow(/другого игрока/);
    const before = hub.stateView(room, 'a').snapshot.currentPlayerId;
    expect(before).toBe(1);
    hub.applyAction('a', { type: 'endTurn' });
    expect(hub.stateView(room, 'b').snapshot.currentPlayerId).toBe(2);
    expect(hub.stateView(room, 'a').snapshot.cells).toEqual(hub.stateView(room, 'b').snapshot.cells);
  });

  it('hands a dropped seat to the AI after the reconnect grace', async () => {
    const hub = new MatchHub({ reconnectGraceMs: 20 });
    const room = hub.createRoom('a', 'Анна', config(), false);
    hub.joinRoom('b', 'Борис', room.code);
    hub.startMatch('a');
    hub.disconnect('a');
    expect(room.game?.currentPlayer().isHuman).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(room.game?.players.find((p) => p.id === 1)?.isHuman).toBe(false);
    expect(room.game?.currentPlayerId).toBe(2);
  });

  it('restores a dropped player who reconnects before the grace ends', () => {
    const hub = new MatchHub({ reconnectGraceMs: 40 });
    const room = hub.createRoom('a', 'Анна', config(), false);
    hub.joinRoom('b', 'Борис', room.code);
    hub.startMatch('a');
    hub.disconnect('a');
    hub.reconnect('a');
    expect(room.seats.find((s) => s.playerId === 1)?.connected).toBe(true);
    expect(room.game?.players.find((p) => p.id === 1)?.isHuman).toBe(true);
    hub.applyAction('a', { type: 'endTurn' });
    expect(hub.stateView(room, 'b').snapshot.currentPlayerId).toBe(2);
  });
});
