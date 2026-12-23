import { CapacitorHttp } from '@capacitor/core';
import { runStrategicAiTurn } from './aiStrategic';
import { HOUSE_COST, UNIT_COST, houseRankFromKind, isHouseBuilding } from './constants';
import { farmCost, provincesOfPlayer } from './economy';
import type { Game } from './Game';
import { hasModelCredentials, loadModelSettings, type ModelSettings } from './settings';
import type { PlayerId, SelectionMode, UnitRank } from './types';

interface ModelAction {
  type: 'build' | 'summon' | 'move';
  hex?: string;
  from?: string;
  to?: string;
  building?: SelectionMode;
}

const BUILD_MODES: SelectionMode[] = [
  'buildFarm',
  'buildTower',
  'buildStrongTower',
  'buildHouse1',
  'buildHouse2',
  'buildHouse3',
  'buildHouse4',
];

/** Hardest opponent: the configured model plays, then the expert planner finishes leftovers. */
export async function runModelTurn(game: Game, playerId: PlayerId): Promise<void> {
  if (game.winnerId || game.currentPlayerId !== playerId) return;
  const settings = loadModelSettings();
  if (!hasModelCredentials(settings)) {
    game.message = 'Для сложности «Модель» нужен API-ключ в настройках. Ход сыграл эксперт.';
    runStrategicAiTurn(game, playerId);
    return;
  }

  game.message = `Модель ${settings.model} думает…`;
  try {
    const actions = await requestModelActions(game, playerId, settings);
    applyModelActions(game, playerId, actions);
  } catch (err) {
    console.error('Model turn failed', err);
    game.message = 'Модель не ответила. Ход сыграл эксперт.';
  }

  if (!game.winnerId && game.currentPlayerId === playerId) {
    runStrategicAiTurn(game, playerId);
  }
}

export function applyModelActions(game: Game, playerId: PlayerId, actions: ModelAction[]): number {
  let applied = 0;
  for (const action of actions.slice(0, 80)) {
    if (game.winnerId || game.currentPlayerId !== playerId) break;
    if (action.type === 'build' && action.hex && action.building && BUILD_MODES.includes(action.building)) {
      const before = game.cells[action.hex]?.building ?? null;
      game.ui = { selectedKey: action.hex, mode: 'none', hoverKey: null };
      if (game.buildAt(action.hex, action.building) && (game.cells[action.hex]?.building ?? null) !== before) {
        applied += 1;
      }
      continue;
    }
    if (action.type === 'summon' && action.hex) {
      if (game.summonAt(action.hex)) applied += 1;
      continue;
    }
    if (action.type === 'move' && action.from && action.to) {
      const unitId = game.cells[action.from]?.unit?.id;
      if (!unitId) continue;
      const fromOwner = game.cells[action.from]?.owner;
      const destOwner = game.cells[action.to]?.owner;
      game.moveUnitTo(action.from, action.to);
      const moved =
        game.cells[action.to]?.unit?.id === unitId ||
        game.cells[action.from]?.unit?.id !== unitId ||
        game.cells[action.to]?.owner !== destOwner ||
        game.cells[action.from]?.owner !== fromOwner;
      if (moved) applied += 1;
    }
  }
  game.clearSelection();
  return applied;
}

export function parseModelActions(raw: string): ModelAction[] {
  const jsonText = extractJson(raw);
  if (!jsonText) return [];
  const parsed = JSON.parse(jsonText) as { actions?: unknown };
  if (!Array.isArray(parsed.actions)) return [];
  const out: ModelAction[] = [];
  for (const item of parsed.actions) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (row.type === 'build' && typeof row.hex === 'string' && typeof row.building === 'string') {
      out.push({ type: 'build', hex: row.hex, building: row.building as SelectionMode });
    } else if (row.type === 'summon' && typeof row.hex === 'string') {
      out.push({ type: 'summon', hex: row.hex });
    } else if (row.type === 'move' && typeof row.from === 'string' && typeof row.to === 'string') {
      out.push({ type: 'move', from: row.from, to: row.to });
    }
  }
  return out;
}

async function requestModelActions(
  game: Game,
  playerId: PlayerId,
  settings: ModelSettings,
): Promise<ModelAction[]> {
  const url = `${settings.baseUrl}/chat/completions`;
  const body = {
    model: settings.model,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content:
          'Ты самый сильный ИИ в гекс-стратегии. Верни только JSON вида {"actions":[...]}. ' +
          'Допустимые действия: {"type":"build","hex":"q,r","building":"buildFarm|buildTower|buildStrongTower|buildHouse1|buildHouse2|buildHouse3|buildHouse4"}, ' +
          '{"type":"summon","hex":"q,r"}, {"type":"move","from":"q,r","to":"q,r"}. ' +
          'Ходи только своими юнитами и строй только в своих провинциях. Сначала экономика и набор, потом атака.',
      },
      {
        role: 'user',
        content: JSON.stringify(buildModelObservation(game, playerId)),
      },
    ],
  };

  const response = await CapacitorHttp.request({
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`,
    },
    data: body,
    connectTimeout: 20000,
    readTimeout: 45000,
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Model HTTP ${response.status}`);
  }
  const payload = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('Model response missing content');
  return parseModelActions(content);
}

function buildModelObservation(game: Game, playerId: PlayerId): unknown {
  const provinces = provincesOfPlayer(game.provinces, playerId).map((prov) => ({
    id: prov.id,
    money: prov.money,
    hexes: prov.hexes.length,
    capital: prov.capitalKey,
    farmCost: farmCost(game.cells, prov),
  }));

  const units: unknown[] = [];
  const houses: unknown[] = [];
  const buildHexes: string[] = [];
  for (const prov of provincesOfPlayer(game.provinces, playerId)) {
    for (const key of prov.hexes) {
      const cell = game.cells[key];
      if (!cell) continue;
      if (!cell.unit && !cell.building) buildHexes.push(key);
      if (cell.unit && cell.unit.owner === playerId && !cell.unit.moved) {
        units.push({
          hex: key,
          rank: cell.unit.rank,
          count: cell.unit.count ?? 1,
          moves: [...game.moveTargets(key)].slice(0, 12),
        });
      }
      if (isHouseBuilding(cell.building) && cell.owner === playerId) {
        const rank = houseRankFromKind(cell.building!) as UnitRank;
        houses.push({
          hex: key,
          rank,
          cost: UNIT_COST[rank],
          training: cell.training?.turnsLeft ?? 0,
        });
      }
    }
  }

  return {
    turn: game.turn,
    you: playerId,
    players: game.players.map((p) => ({
      id: p.id,
      name: p.name,
      team: p.teamId,
      alive: p.alive,
      human: p.isHuman,
    })),
    provinces,
    units: units.slice(0, 40),
    houses,
    buildHexes: buildHexes.slice(0, 40),
    costs: {
      farm: 'растёт с числом ферм',
      tower: 15,
      strongTower: 35,
      houses: HOUSE_COST,
      units: UNIT_COST,
    },
    rules: [
      'Захват клетки: ранг юнита выше защиты клетки',
      'Равный ранг: атака только если ваш отряд больше',
      'Юнит ходит один раз за ход',
      'Домик вызывает юнита своего ранга за несколько ходов',
    ],
  };
}

function extractJson(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) return trimmed;
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return trimmed.slice(start, end + 1);
}
