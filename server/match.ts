import { runAiTurn } from '../src/game/ai';
import { defaultPlayerSetup } from '../src/game/constants';
import type { DiplomacyMessage } from '../src/game/diplomacy';
import { Game } from '../src/game/Game';
import type { GameConfig, PlayerSetup } from '../src/game/types';
import {
  RECONNECT_GRACE_MS,
  type MatchStateView,
  type NetAction,
  type RoomView,
} from '../src/net/protocol';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface Seat {
  playerId: number;
  name: string;
  token: string | null;
  connected: boolean;
  host: boolean;
}

export interface Room {
  code: string;
  publicRoom: boolean;
  quick: boolean;
  started: boolean;
  config: GameConfig;
  seats: Seat[];
  game: Game | null;
  diplomacy: DiplomacyMessage[];
  nextDiplomacyId: number;
  dropTimers: Map<string, ReturnType<typeof setTimeout>>;
}

export interface MatchHubOptions {
  reconnectGraceMs?: number;
  now?: () => number;
  onChange?: (room: Room) => void;
}

export class MatchHub {
  readonly rooms = new Map<string, Room>();
  private readonly tokens = new Map<string, { roomCode: string; playerId: number }>();
  private readonly reconnectGraceMs: number;
  private readonly onChange?: (room: Room) => void;

  constructor(options: MatchHubOptions = {}) {
    this.reconnectGraceMs = options.reconnectGraceMs ?? RECONNECT_GRACE_MS;
    this.onChange = options.onChange;
  }

  createRoom(token: string, name: string, config: GameConfig, publicRoom: boolean, quick = false): Room {
    this.leave(token);
    const clean = sanitizeConfig(config);
    const room: Room = {
      code: this.freshCode(),
      publicRoom,
      quick,
      started: false,
      config: clean,
      seats: Array.from({ length: clean.playerCount }, (_, i) => ({
        playerId: i + 1,
        name: clean.players[i]?.name || defaultPlayerSetup(i, false).name,
        token: null,
        connected: false,
        host: i === 0,
      })),
      game: null,
      diplomacy: [],
      nextDiplomacyId: 1,
      dropTimers: new Map(),
    };
    this.rooms.set(room.code, room);
    this.sit(room, token, name, 0);
    return room;
  }

  joinRoom(token: string, name: string, code: string): Room {
    const room = this.rooms.get(code.trim().toUpperCase());
    if (!room) throw new Error('Комната не найдена.');
    if (room.started) {
      const seat = room.seats.find((s) => s.token === token);
      if (!seat) throw new Error('Партия уже началась.');
      this.reconnect(token);
      return room;
    }
    const existing = room.seats.find((s) => s.token === token);
    if (existing) {
      existing.connected = true;
      existing.name = name || existing.name;
      return room;
    }
    const free = room.seats.find((s) => !s.token);
    if (!free) throw new Error('В комнате нет свободного места.');
    this.leave(token);
    this.sit(room, token, name, free.playerId - 1);
    return room;
  }

  quickMatch(token: string, name: string, config: GameConfig): Room {
    const clean = sanitizeConfig(config);
    const open = [...this.rooms.values()].find(
      (room) =>
        room.publicRoom &&
        room.quick &&
        !room.started &&
        room.config.playerCount === clean.playerCount &&
        room.seats.some((seat) => !seat.token),
    );
    const room = open ? this.joinRoom(token, name, open.code) : this.createRoom(token, name, clean, true, true);
    this.maybeAutoStart(room);
    return room;
  }

  startMatch(token: string): Room {
    const room = this.roomOf(token);
    const seat = this.seatOf(room, token);
    if (!seat.host) throw new Error('Начать партию может только создатель комнаты.');
    this.begin(room);
    return room;
  }

  maybeAutoStart(room: Room): boolean {
    if (!room.quick || room.started) return false;
    const humans = room.seats.filter((seat) => seat.token && seat.connected).length;
    if (humans < 2) return false;
    this.begin(room);
    return true;
  }

  applyAction(token: string, action: NetAction): Room {
    const room = this.roomOf(token);
    const seat = this.seatOf(room, token);
    const game = room.game;
    if (!room.started || !game) throw new Error('Партия ещё не началась.');
    if (!seat.connected) throw new Error('Нет связи с комнатой.');
    if (action.type === 'chat') {
      this.addChat(room, seat.playerId, action.to, action.text);
      return room;
    }
    if (game.currentPlayerId !== seat.playerId || !game.currentPlayer().isHuman) {
      throw new Error('Сейчас ход другого игрока.');
    }
    if (game.winnerId) throw new Error('Партия уже закончена.');

    if (action.type === 'build') game.buildAt(action.key, action.mode);
    else if (action.type === 'move') game.moveUnitTo(action.from, action.to);
    else if (action.type === 'summon') game.summonAt(action.key);
    else if (action.type === 'transfer') {
      const from = game.selectedProvince() ?? game.provinces.find((p) => p.owner === seat.playerId);
      if (from) game.selectHex(from.capitalKey);
      game.sendMoneyToAlly(action.allyId, action.amount);
    }
    else if (action.type === 'gift') game.giftUnit(action.key, action.allyId);
    else if (action.type === 'endTurn') {
      game.endTurn();
      this.playAiTurns(room);
    } else {
      throw new Error('Неизвестное действие.');
    }
    return room;
  }

  disconnect(token: string): Room | null {
    const loc = this.tokens.get(token);
    if (!loc) return null;
    const room = this.rooms.get(loc.roomCode);
    if (!room) return null;
    const seat = room.seats.find((s) => s.playerId === loc.playerId);
    if (!seat) return null;
    seat.connected = false;
    if (!room.started) {
      this.releaseSeat(room, seat);
      return room;
    }
    const timer = setTimeout(() => this.abandon(token), this.reconnectGraceMs);
    room.dropTimers.set(token, timer);
    return room;
  }

  reconnect(token: string): Room {
    const room = this.roomOf(token);
    const seat = this.seatOf(room, token);
    const timer = room.dropTimers.get(token);
    if (timer) clearTimeout(timer);
    room.dropTimers.delete(token);
    seat.connected = true;
    if (room.game) {
      const player = room.game.players.find((p) => p.id === seat.playerId);
      if (player) player.isHuman = true;
    }
    return room;
  }

  leave(token: string): void {
    const loc = this.tokens.get(token);
    if (!loc) return;
    const room = this.rooms.get(loc.roomCode);
    this.tokens.delete(token);
    if (!room) return;
    const timer = room.dropTimers.get(token);
    if (timer) clearTimeout(timer);
    room.dropTimers.delete(token);
    const seat = room.seats.find((s) => s.playerId === loc.playerId);
    if (!seat) return;
    if (!room.started) this.releaseSeat(room, seat);
    else {
      seat.connected = false;
      seat.token = null;
      this.abandonSeat(room, seat);
    }
  }

  roomView(room: Room, token: string): RoomView {
    const seat = this.seatOf(room, token);
    return {
      code: room.code,
      started: room.started,
      host: seat.host,
      playerId: seat.playerId,
      playerCount: room.config.playerCount,
      seats: room.seats.map((s) => ({
        playerId: s.playerId,
        name: s.name,
        occupied: !!s.token,
        connected: s.connected,
        host: s.host,
      })),
    };
  }

  stateView(room: Room, token: string): MatchStateView {
    if (!room.game) throw new Error('Партия ещё не началась.');
    const seat = this.seatOf(room, token);
    return {
      config: room.game.config,
      snapshot: room.game.snapshot(),
      rngState: room.game.rngState(),
      diplomacy: room.diplomacy.map((m) => ({ ...m })),
      playerId: seat.playerId,
    };
  }

  roomOf(token: string): Room {
    const loc = this.tokens.get(token);
    const room = loc ? this.rooms.get(loc.roomCode) : undefined;
    if (!room) throw new Error('Вы не в комнате.');
    return room;
  }

  private begin(room: Room): void {
    if (room.started) throw new Error('Партия уже началась.');
    const humans = room.seats.filter((seat) => seat.token && seat.connected);
    if (humans.length < 2) throw new Error('Нужны хотя бы два игрока.');
    const players: PlayerSetup[] = room.seats.map((seat, i) => {
      const setup = room.config.players[i] ?? defaultPlayerSetup(i, false);
      const human = !!seat.token && seat.connected;
      return {
        ...setup,
        name: seat.name || setup.name,
        isHuman: human,
        aiDifficulty: human ? undefined : setup.aiDifficulty ?? room.config.aiDifficulty,
      };
    });
    room.config = { ...room.config, players, seed: room.config.seed || ((Math.random() * 1e9) | 0) };
    room.game = new Game(room.config);
    room.game.saveTurnCheckpoint();
    room.started = true;
    this.playAiTurns(room);
  }

  private playAiTurns(room: Room): void {
    const game = room.game;
    if (!game) return;
    let guard = 0;
    while (!game.winnerId && !game.currentPlayer().isHuman && guard < 16) {
      guard += 1;
      const playerId = game.currentPlayerId;
      if (!game.currentPlayer().alive) {
        game.endTurn();
        continue;
      }
      runAiTurn(game, playerId);
      if (game.currentPlayerId !== playerId) continue;
      game.endTurn();
    }
  }

  private addChat(room: Room, from: number, to: number, text: string): void {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 280);
    if (!clean || from === to) throw new Error('Пустое сообщение.');
    if (!room.game?.players.some((p) => p.id === to)) throw new Error('Нет такого государства.');
    room.diplomacy.push({
      id: room.nextDiplomacyId++,
      turn: room.game.turn,
      from,
      to,
      text: clean,
      kind: 'reply',
    });
    if (room.diplomacy.length > 80) room.diplomacy = room.diplomacy.slice(-80);
  }

  private abandon(token: string): void {
    const loc = this.tokens.get(token);
    if (!loc) return;
    const room = this.rooms.get(loc.roomCode);
    const seat = room?.seats.find((s) => s.playerId === loc.playerId);
    if (!room || !seat || seat.connected) return;
    seat.token = null;
    this.tokens.delete(token);
    room.dropTimers.delete(token);
    this.abandonSeat(room, seat);
    this.onChange?.(room);
  }

  private abandonSeat(room: Room, seat: Seat): void {
    const game = room.game;
    if (!game) return;
    const player = game.players.find((p) => p.id === seat.playerId);
    if (player) {
      player.isHuman = false;
      player.aiDifficulty = player.aiDifficulty ?? room.config.aiDifficulty;
    }
    if (game.currentPlayerId === seat.playerId) this.playAiTurns(room);
  }

  private sit(room: Room, token: string, name: string, index: number): void {
    const seat = room.seats[index]!;
    seat.token = token;
    seat.connected = true;
    if (name.trim()) seat.name = name.trim();
    seat.host = index === 0;
    this.tokens.set(token, { roomCode: room.code, playerId: seat.playerId });
  }

  private releaseSeat(room: Room, seat: Seat): void {
    if (seat.token) this.tokens.delete(seat.token);
    const wasHost = seat.host;
    seat.token = null;
    seat.connected = false;
    seat.host = false;
    if (room.seats.every((s) => !s.token)) {
      this.rooms.delete(room.code);
      return;
    }
    if (wasHost) {
      const next = room.seats.find((s) => s.token);
      if (next) next.host = true;
    }
  }

  private seatOf(room: Room, token: string): Seat {
    const seat = room.seats.find((s) => s.token === token);
    if (!seat) throw new Error('Вы не в этой комнате.');
    return seat;
  }

  private freshCode(): string {
    for (let i = 0; i < 20; i++) {
      let code = '';
      for (let n = 0; n < 5; n++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Не удалось создать код комнаты.');
  }
}

export function newToken(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeConfig(config: GameConfig): GameConfig {
  const playerCount = Math.min(8, Math.max(2, Math.floor(config.playerCount || 2)));
  const players = Array.from({ length: playerCount }, (_, i) => {
    const setup = config.players?.[i] ?? defaultPlayerSetup(i, i === 0);
    return {
      ...defaultPlayerSetup(i, false),
      ...setup,
      isHuman: false,
    };
  });
  return {
    mapRadius: Math.min(45, Math.max(5, Math.floor(config.mapRadius || 9))),
    playerCount,
    seed: Math.floor(config.seed || (Math.random() * 1e9) | 0),
    players,
    aiDifficulty: config.aiDifficulty || 'normal',
    forestDensity: config.forestDensity,
    forestSpread: config.forestSpread,
    mapShape: config.mapShape ?? 'random',
  };
}
