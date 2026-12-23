import { CapacitorHttp } from '@capacitor/core';
import { runStrategicAiTurn } from './aiStrategic';
import {
  BUILDING_PROTECTION,
  HOUSE_COST,
  HOUSE_TRAIN_TURNS,
  STARTING_MONEY,
  UNIT_COST,
  UNIT_UPKEEP,
  isHouseBuilding,
} from './constants';
import { addDiplomacyMessage, messagesFor } from './diplomacy';
import {
  calcIncome,
  calcUpkeep,
  defenseStrength,
  farmCost,
  netIncome,
  provincesOfPlayer,
} from './economy';
import type { Game } from './Game';
import { hexNeighbors } from './hex';
import { hasModelCredentials, loadModelSettings, type ModelSettings } from './settings';
import {
  cellKey,
  type PlayerId,
  type SelectionMode,
} from './types';

export interface ModelAction {
  type: 'build' | 'summon' | 'move';
  hex?: string;
  from?: string;
  to?: string;
  building?: SelectionMode;
}

export interface ModelMessage {
  to: PlayerId;
  text: string;
  kind: 'info' | 'offer';
}

export interface ModelReply {
  reasoning: string;
  actions: ModelAction[];
  messages: ModelMessage[];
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

/** Hardest opponent: the configured model plays from a full briefing, then leftover legal moves are finished. */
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
    const reply = await requestModelReply(game, playerId, settings);
    applyModelActions(game, playerId, reply.actions);
    deliverModelMessages(game, playerId, reply.messages);
  } catch (err) {
    console.error('Model turn failed', err);
    game.message = 'Модель не ответила. Ход сыграл эксперт.';
  }

  ensureRecruitmentHouse(game, playerId);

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

export function parseModelReply(raw: string): ModelReply {
  const jsonText = extractJson(raw);
  if (!jsonText) return { reasoning: '', actions: [], messages: [] };
  const parsed = JSON.parse(jsonText) as {
    reasoning?: unknown;
    actions?: unknown;
    messages?: unknown;
  };
  return {
    reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning.slice(0, 600) : '',
    actions: parseActions(parsed.actions),
    messages: parseMessages(parsed.messages),
  };
}

export function parseModelActions(raw: string): ModelAction[] {
  return parseModelReply(raw).actions;
}

/** If the model spent the opening on farms and left no way to recruit, place a house when affordable. */
export function ensureRecruitmentHouse(game: Game, playerId: PlayerId): boolean {
  let built = false;
  for (const prov of provincesOfPlayer(game.provinces, playerId)) {
    const hasHouse = prov.hexes.some((key) => isHouseBuilding(game.cells[key]?.building ?? null));
    if (hasHouse || prov.money < HOUSE_COST[1]) continue;
    const slot = pickHouseHex(game, prov.hexes, playerId);
    if (!slot) continue;
    game.ui = { selectedKey: slot, mode: 'none', hoverKey: null };
    if (game.buildAt(slot, 'buildHouse1')) built = true;
  }
  game.clearSelection();
  return built;
}

async function requestModelReply(
  game: Game,
  playerId: PlayerId,
  settings: ModelSettings,
): Promise<ModelReply> {
  const url = `${settings.baseUrl}/chat/completions`;
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify(buildModelObservation(game, playerId)) },
  ];

  let payload = await postChat(url, settings, {
    model: settings.model,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages,
  });
  if (!payload) {
    payload = await postChat(url, settings, {
      model: settings.model,
      temperature: 0.2,
      messages,
    });
  }
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('Model response missing content');
  return parseModelReply(content);
}

async function postChat(
  url: string,
  settings: ModelSettings,
  body: Record<string, unknown>,
): Promise<any | null> {
  const response = await CapacitorHttp.request({
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`,
    },
    data: body,
    connectTimeout: 20000,
    readTimeout: 60000,
  });
  if (response.status < 200 || response.status >= 300) {
    if (body.response_format) return null;
    throw new Error(`Model HTTP ${response.status}`);
  }
  return typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
}

const SYSTEM_PROMPT = [
  'Ты самый сильный полководец в гекс-стратегии «Дистрикт». Думай несколько ходов вперёд.',
  'Верни только JSON: {"reasoning":"краткий план","actions":[...],"messages":[...]}.',
  'Действия: {"type":"build","hex":"q,r","building":"buildFarm|buildTower|buildStrongTower|buildHouse1|buildHouse2|buildHouse3|buildHouse4"}, {"type":"summon","hex":"q,r"}, {"type":"move","from":"q,r","to":"q,r"}.',
  'Сообщения: {"to":id,"text":"текст игроку","kind":"info|offer"}. Пиши только если есть что предложить, предупредить или о чём договориться. Не спамь.',
  'Правила открытия: стартовые 10 монет. Ферма стоит 12 и дорожает на 2 за каждую уже стоящую ферму в провинции. Домик стоит 25.',
  'Без домика нельзя нанимать войска, защищаться и расширяться. Не застраивай все клетки фермами.',
  'Сначала накопи на домик, оставь свободную клетку, вызови ополченца, затем расширяйся. Фермы полезны, но не вместо армии.',
  'Захват клетки возможен, только если ранг юнита выше защиты клетки. Равный ранг бьёт только большим отрядом.',
  'Считай доход, содержание, защиту границ и угрозы. Не трать последние монеты, если провинция уйдёт в минус.',
  'Ходи только своими юнитами и строй только в своих провинциях.',
].join(' ');

export function buildModelObservation(game: Game, playerId: PlayerId): unknown {
  const farmBonus = game.farmBonusFor(playerId);
  const provinces = provincesOfPlayer(game.provinces, playerId).map((prov) => {
    const freeHexes: string[] = [];
    const buildings: unknown[] = [];
    let houses = 0;
    let farms = 0;
    for (const key of prov.hexes) {
      const cell = game.cells[key];
      if (!cell) continue;
      if (!cell.unit && !cell.building) freeHexes.push(key);
      if (cell.building) {
        buildings.push({ hex: key, kind: cell.building, training: cell.training?.turnsLeft ?? 0 });
        if (isHouseBuilding(cell.building)) houses += 1;
        if (cell.building === 'farm') farms += 1;
      }
    }
    return {
      id: prov.id,
      money: prov.money,
      hexCount: prov.hexes.length,
      hexes: prov.hexes,
      capital: prov.capitalKey,
      income: calcIncome(game.cells, prov, farmBonus),
      upkeep: calcUpkeep(game.cells, prov),
      net: netIncome(game.cells, prov, farmBonus),
      farmCost: farmCost(game.cells, prov),
      farms,
      houses,
      freeHexes,
      buildings,
      canAffordHouse1: prov.money >= HOUSE_COST[1],
      turnsToHouse1: turnsToAfford(prov.money, HOUSE_COST[1], netIncome(game.cells, prov, farmBonus)),
    };
  });

  const units: unknown[] = [];
  const threats: unknown[] = [];
  for (const key of Object.keys(game.cells)) {
    const cell = game.cells[key];
    if (cell.unit) {
      const row = {
        hex: key,
        owner: cell.unit.owner,
        rank: cell.unit.rank,
        count: cell.unit.count ?? 1,
        moved: cell.unit.moved,
        defense: defenseStrength(game.cells, cell.q, cell.r, cell.owner),
      };
      if (cell.unit.owner === playerId && !cell.unit.moved) {
        units.push({ ...row, moves: [...game.moveTargets(key)].slice(0, 16) });
      } else if (cell.unit.owner !== playerId) {
        threats.push(row);
      }
    }
  }

  const borders: unknown[] = [];
  for (const prov of provincesOfPlayer(game.provinces, playerId)) {
    for (const key of prov.hexes) {
      const cell = game.cells[key];
      if (!cell) continue;
      for (const n of hexNeighbors(cell.q, cell.r)) {
        const nk = cellKey(n.q, n.r);
        const other = game.cells[nk];
        if (!other || other.owner === playerId) continue;
        borders.push({
          from: key,
          hex: nk,
          owner: other.owner,
          building: other.building,
          unit: other.unit ? { rank: other.unit.rank, count: other.unit.count ?? 1, owner: other.unit.owner } : null,
          defense: other.owner === 0 ? 0 : defenseStrength(game.cells, other.q, other.r, other.owner),
          tree: other.tree,
        });
      }
    }
  }

  return {
    turn: game.turn,
    you: playerId,
    startingMoney: STARTING_MONEY,
    players: game.players.map((p) => ({
      id: p.id,
      name: p.name,
      team: p.teamId,
      alive: p.alive,
      human: p.isHuman,
      hexes: Object.values(game.cells).filter((c) => c.owner === p.id).length,
    })),
    provinces,
    units: units.slice(0, 60),
    enemyUnits: threats.slice(0, 60),
    borders: borders.slice(0, 80),
    diplomacy: messagesFor(playerId).slice(-16),
    costs: {
      farm: '12 + 2 * число ферм в провинции',
      farmIncome: 4,
      tower: 15,
      strongTower: 35,
      houses: HOUSE_COST,
      houseTrainTurns: HOUSE_TRAIN_TURNS,
      units: UNIT_COST,
      upkeep: UNIT_UPKEEP,
      buildingProtection: BUILDING_PROTECTION,
    },
    priorities: [
      'Если нет домика и хватает монет — построй домик, не ферму',
      'Оставь хотя бы одну свободную клетку',
      'Вызови войска, как только домик готов',
      'Защити столицу и границу, затем расширяйся на нейтральные клетки',
      'Фермы строй после того, как есть чем нанимать и защищаться',
    ],
  };
}

function turnsToAfford(money: number, cost: number, net: number): number {
  if (money >= cost) return 0;
  if (net <= 0) return 99;
  return Math.ceil((cost - money) / net);
}

function pickHouseHex(game: Game, hexes: string[], playerId: PlayerId): string | null {
  const free = hexes.filter((key) => {
    const cell = game.cells[key];
    return !!cell && !cell.unit && !cell.building;
  });
  if (!free.length) return null;
  const scored = free.map((key) => {
    const cell = game.cells[key]!;
    let border = 0;
    for (const n of hexNeighbors(cell.q, cell.r)) {
      const other = game.cells[cellKey(n.q, n.r)];
      if (!other || other.owner !== playerId) border += 1;
    }
    return { key, border, capital: cell.building === 'castle' ? 1 : 0 };
  });
  scored.sort((a, b) => a.border - b.border || a.capital - b.capital);
  return scored[0]?.key ?? null;
}

function deliverModelMessages(game: Game, playerId: PlayerId, outgoing: ModelMessage[]): void {
  for (const msg of outgoing.slice(0, 3)) {
    const target = game.players.find((p) => p.id === msg.to && p.alive);
    if (!target) continue;
    addDiplomacyMessage(game.turn, playerId, msg.to, msg.text, msg.kind);
  }
}

function parseActions(raw: unknown): ModelAction[] {
  if (!Array.isArray(raw)) return [];
  const out: ModelAction[] = [];
  for (const item of raw) {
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

function parseMessages(raw: unknown): ModelMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: ModelMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const to = Number(row.to);
    if (!Number.isFinite(to) || typeof row.text !== 'string') continue;
    out.push({
      to,
      text: row.text,
      kind: row.kind === 'offer' ? 'offer' : 'info',
    });
  }
  return out;
}

function extractJson(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) return trimmed;
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return trimmed.slice(start, end + 1);
}

