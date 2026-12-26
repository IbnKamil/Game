import type { GameConfig, GameSnapshot, SelectionMode } from '../game/types';
import type { DiplomacyMessage } from '../game/diplomacy';

export const DEFAULT_SERVER_URL = 'wss://distrikt-online.onrender.com';
export const RECONNECT_GRACE_MS = 45_000;

export type NetAction =
  | { type: 'build'; key: string; mode: SelectionMode }
  | { type: 'move'; from: string; to: string }
  | { type: 'summon'; key: string }
  | { type: 'endTurn' }
  | { type: 'transfer'; allyId: number; amount: number }
  | { type: 'gift'; key: string; allyId: number }
  | { type: 'chat'; to: number; text: string };

export interface RoomSeatView {
  playerId: number;
  name: string;
  occupied: boolean;
  connected: boolean;
  host: boolean;
}

export interface RoomView {
  code: string;
  started: boolean;
  host: boolean;
  playerId: number;
  seats: RoomSeatView[];
  playerCount: number;
}

export interface MatchStateView {
  config: GameConfig;
  snapshot: GameSnapshot;
  rngState: number;
  diplomacy: DiplomacyMessage[];
  playerId: number;
}

export type ClientMessage =
  | { type: 'hello'; token?: string; name?: string }
  | { type: 'createRoom'; config: GameConfig; publicRoom?: boolean }
  | { type: 'joinRoom'; code: string }
  | { type: 'quickMatch'; config: GameConfig }
  | { type: 'startMatch' }
  | { type: 'action'; action: NetAction }
  | { type: 'leave' }
  | { type: 'ping' };

export type ServerMessage =
  | { type: 'welcome'; token: string }
  | { type: 'room'; room: RoomView }
  | { type: 'state'; state: MatchStateView }
  | { type: 'error'; message: string }
  | { type: 'left' }
  | { type: 'pong' };
