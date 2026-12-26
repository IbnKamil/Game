import {
  AI_DIFFICULTY_PRESETS,
  DEFAULT_FOREST_DENSITY,
  DEFAULT_FOREST_SPREAD,
  DEFAULT_NATION_NAMES,
  FOREST_DENSITY_MAX,
  FOREST_DENSITY_MIN,
  FOREST_SPREAD_MAX,
  FOREST_SPREAD_MIN,
  MAP_SIZE_PRESETS,
  PLAYER_COLORS,
  clampForestDensity,
  clampForestSpread,
  defaultPlayerSetup,
  mapRadiusFromSize,
  type AiDifficultyId,
  type MapSizeId,
} from './constants';
import { MAP_SHAPE_PRESETS } from './mapShapes';
import { drawUnitFigurine, preloadUnitSprites } from './sprites';
import {
  DEFAULT_MODEL_SETTINGS,
  MODEL_PRESETS,
  PROVIDER_PRESETS,
  loadModelSettings,
  saveModelSettings,
} from './settings';
import {
  applyOrientationPreference,
  loadOrientationPreference,
  saveOrientationPreference,
  type OrientationPreference,
} from './orientation';
import {
  applyPlatform,
  loadPlatformPreference,
  savePlatformPreference,
  type PlatformPreference,
} from './platform';
import type { AiDifficulty, GameConfig, MapShapeId, PlayerSetup } from './types';
import type { RoomView } from '../net/protocol';
import { loadServerUrl, saveServerUrl } from '../net/settings';

export interface MenuState {
  playerCount: number;
  humanCount: number;
  mapSize: MapSizeId;
  mapShape: MapShapeId;
  /** Target forest coverage 0–100%. */
  forestDensity: number;
  /** Tree spread speed each full turn 0–100%. */
  forestSpread: number;
  players: PlayerSetup[];
}

export function defaultMenuState(): MenuState {
  const playerCount = 4;
  const humanCount = 1;
  return {
    playerCount,
    humanCount,
    mapSize: 'medium',
    mapShape: 'random',
    forestDensity: DEFAULT_FOREST_DENSITY,
    forestSpread: DEFAULT_FOREST_SPREAD,
    players: Array.from({ length: playerCount }, (_, i) =>
      defaultPlayerSetup(i, i < humanCount),
    ),
  };
}

export function syncPlayers(state: MenuState): void {
  const next: PlayerSetup[] = [];
  for (let i = 0; i < state.playerCount; i++) {
    const prev = state.players[i];
    if (prev) {
      next.push({
        ...prev,
        isHuman: i < state.humanCount,
        teamId: prev.teamId || i + 1,
      });
    } else {
      next.push(defaultPlayerSetup(i, i < state.humanCount));
    }
  }
  for (let i = 0; i < next.length; i++) {
    next[i].isHuman = i < state.humanCount;
    if (!next[i].teamId) next[i].teamId = i + 1;
    // Clamp team id to available player slots
    if (next[i].teamId < 1) next[i].teamId = 1;
    if (next[i].teamId > state.playerCount) next[i].teamId = state.playerCount;
    if (next[i].isHuman) {
      delete next[i].aiDifficulty;
    } else if (!next[i].aiDifficulty) {
      next[i].aiDifficulty = 'normal';
    }
  }
  state.players = next;
}

export function menuToConfig(state: MenuState): GameConfig {
  syncPlayers(state);
  // Global fallback for older call sites; each AI nation uses its own difficulty.
  const aiFallback =
    state.players.find((p) => !p.isHuman)?.aiDifficulty ?? ('normal' as AiDifficulty);
  return {
    mapRadius: mapRadiusFromSize(state.mapSize),
    playerCount: state.playerCount,
    seed: (Math.random() * 1e9) | 0,
    players: state.players.map((p) => ({ ...p })),
    aiDifficulty: aiFallback,
    forestDensity: clampForestDensity(state.forestDensity ?? DEFAULT_FOREST_DENSITY),
    forestSpread: clampForestSpread(state.forestSpread ?? DEFAULT_FOREST_SPREAD),
    mapShape: state.mapShape ?? 'random',
  };
}

export function mountMenu(
  root: HTMLElement,
  initial: MenuState,
  onStart: (config: GameConfig) => void,
  options?: {
    onContinue?: () => void;
    hasSave?: () => boolean;
    saveNeedsNewStart?: () => boolean;
    online?: {
      status: () => string;
      room: () => RoomView | null;
      onCreate: () => void;
      onJoin: (code: string) => void;
      onQuick: () => void;
      onStart: () => void;
      onLeave: () => void;
    };
  },
): { show: () => void; hide: () => void; getState: () => MenuState; refresh: () => void; showOnline: () => void } {
  const state: MenuState = structuredClone(initial);
  syncPlayers(state);
  let tab: 'home' | 'match' | 'nations' | 'settings' | 'online' = 'home';
  let serverUrl = loadServerUrl();
  let modelSettings = loadModelSettings();
  let platformPref: PlatformPreference = loadPlatformPreference();
  let orientationPref: OrientationPreference = loadOrientationPreference();

  const el = document.createElement('div');
  el.className = 'menu-screen';
  el.id = 'startMenu';
  root.appendChild(el);

  function persistNames(): void {
    el.querySelectorAll<HTMLInputElement>('[data-name]').forEach((input) => {
      const i = Number(input.dataset.name);
      if (!state.players[i]) return;
      state.players[i].name = input.value.trim() || DEFAULT_NATION_NAMES[i];
    });
  }

  function matchTabHtml(): string {
    const shapeHint =
      MAP_SHAPE_PRESETS.find((s) => s.id === state.mapShape)?.hint ?? '';
    return `
      <div class="menu-grid">
        <label class="field">
          <span>Всего игроков</span>
          <input type="range" min="2" max="8" value="${state.playerCount}" data-field="playerCount" />
          <b>${state.playerCount}</b>
        </label>
        <label class="field">
          <span>Игроков (не ИИ)</span>
          <input type="range" min="1" max="${state.playerCount}" value="${state.humanCount}" data-field="humanCount" />
          <b>${state.humanCount}</b>
        </label>
        <label class="field field-wide">
          <span>Размер карты</span>
          <div class="seg">
            ${MAP_SIZE_PRESETS.map(
              (p) => `
              <button type="button" class="seg-btn ${state.mapSize === p.id ? 'active' : ''}" data-map="${p.id}">
                ${p.label}
              </button>`,
            ).join('')}
          </div>
        </label>
        <label class="field field-wide">
          <span>Форма карты</span>
          <div class="seg seg-wrap">
            ${MAP_SHAPE_PRESETS.map(
              (s) => `
              <button type="button" class="seg-btn ${state.mapShape === s.id ? 'active' : ''}" data-shape="${s.id}">
                ${s.label}
              </button>`,
            ).join('')}
          </div>
          <em class="field-hint">${shapeHint}</em>
        </label>
        <label class="field field-wide">
          <span>Лесистость карты</span>
          <input
            type="range"
            min="${FOREST_DENSITY_MIN}"
            max="${FOREST_DENSITY_MAX}"
            step="5"
            value="${clampForestDensity(state.forestDensity)}"
            data-field="forestDensity"
          />
          <b>${clampForestDensity(state.forestDensity)}%</b>
        </label>
        <label class="field field-wide">
          <span>Скорость распространения леса</span>
          <input
            type="range"
            min="${FOREST_SPREAD_MIN}"
            max="${FOREST_SPREAD_MAX}"
            step="5"
            value="${clampForestSpread(state.forestSpread)}"
            data-field="forestSpread"
          />
          <b>${clampForestSpread(state.forestSpread)}%</b>
        </label>
      </div>
      <div class="menu-legend">
        <div class="legend-item"><canvas data-preview="unit1" width="88" height="44"></canvas><span>1 — ополченец</span></div>
        <div class="legend-item"><canvas data-preview="unit2" width="88" height="44"></canvas><span>2 — солдат</span></div>
        <div class="legend-item"><canvas data-preview="unit3" width="88" height="44"></canvas><span>3 — спецназ</span></div>
        <div class="legend-item"><canvas data-preview="unit4" width="88" height="44"></canvas><span>4 — танк</span></div>
      </div>
    `;
  }

  function nationsTabHtml(): string {
    return `
      <div class="nation-list">
        ${state.players
          .map(
            (p, i) => `
          <div class="nation-row" style="--c:${p.color}">
            <span class="nation-idx">${i + 1}</span>
            <input type="text" maxlength="28" value="${escapeAttr(p.name)}" data-name="${i}" aria-label="Название государства ${i + 1}" />
            <input type="color" value="${toColorInput(p.color)}" data-color="${i}" aria-label="Цвет ${i + 1}" />
            <label class="nation-team">
              <span>Команда</span>
              <select data-team="${i}" aria-label="Команда ${i + 1}">
                ${Array.from({ length: state.playerCount }, (_, t) => {
                  const tid = t + 1;
                  return `<option value="${tid}" ${p.teamId === tid ? 'selected' : ''}>${tid}</option>`;
                }).join('')}
              </select>
            </label>
            ${
              p.isHuman
                ? `<span class="nation-role">Игрок</span>`
                : `<label class="nation-ai-diff">
              <span>Сложность</span>
              <select data-ai-diff="${i}" aria-label="Сложность ИИ ${i + 1}">
                ${AI_DIFFICULTY_PRESETS.map((d) => {
                  const cur = (p.aiDifficulty ?? 'normal') as AiDifficultyId;
                  return `<option value="${d.id}" ${cur === d.id ? 'selected' : ''}>${d.label}</option>`;
                }).join('')}
              </select>
            </label>`
            }
          </div>`,
          )
          .join('')}
      </div>
      <em class="field-hint">Одинаковый номер команды — союзники. Сложность задаётся отдельно для каждого ИИ.</em>
    `;
  }

  function render(): void {
    persistNames();
    syncPlayers(state);
    const body =
      tab === 'home'
        ? `
        <div class="menu-hero">
          <img class="menu-icon" src="./icon.png" alt="" width="88" height="88" />
          <div class="menu-brand">Дистрикт</div>
          <p class="menu-lead">Война государств на гексагональной карте</p>
        </div>
        <div class="menu-home">
          ${
            options?.saveNeedsNewStart?.()
              ? `<p class="menu-save-note">Прошлая партия начата без равного старта. Новая игра даст всем одинаковое число клеток.</p>`
              : ''
          }
          ${
            options?.hasSave?.() && !options?.saveNeedsNewStart?.()
              ? `<button type="button" class="primary menu-start" data-act="continue">Продолжить</button>`
              : ''
          }
          <button type="button" class="${options?.hasSave?.() && !options?.saveNeedsNewStart?.() ? 'menu-home-btn' : 'primary menu-start'}" data-act="start">Начать игру</button>
          ${
            options?.hasSave?.() && options?.saveNeedsNewStart?.()
              ? `<button type="button" class="menu-home-btn" data-act="continue">Продолжить прошлую партию</button>`
              : ''
          }
          <button type="button" class="menu-home-btn" data-tab="online">Игра по сети</button>
          <button type="button" class="menu-home-btn" data-tab="match">Партия</button>
          <button type="button" class="menu-home-btn" data-tab="nations">Государства</button>
          <button type="button" class="menu-home-btn" data-tab="settings">Настройки</button>
        </div>`
        : `
        <div class="menu-tabbar">
          <button type="button" data-tab="home">Назад</button>
          <strong>${tab === 'match' ? 'Партия' : tab === 'nations' ? 'Государства' : tab === 'online' ? 'Игра по сети' : 'Настройки'}</strong>
        </div>
        <div class="menu-tab-body">
          ${tab === 'match' ? matchTabHtml() : tab === 'nations' ? nationsTabHtml() : tab === 'online' ? onlineTabHtml() : settingsTabHtml()}
        </div>
        ${
          tab === 'settings'
            ? `<button type="button" class="primary menu-start" data-act="save-settings">Сохранить</button>`
            : tab === 'online'
              ? ''
              : `<button type="button" class="primary menu-start" data-act="start">Начать игру</button>`
        }`;

    el.innerHTML = `<div class="menu-card ${tab === 'home' ? 'menu-card-home' : ''}">${body}</div>`;

    if (tab === 'match') paintPreviews(el);

    el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        persistNames();
        persistSettingsFromForm();
        tab = (btn.dataset.tab as typeof tab) || 'home';
        render();
      });
    });

    el.querySelectorAll<HTMLInputElement>('[data-field]').forEach((input) => {
      input.addEventListener('input', () => {
        const field = input.dataset.field!;
        const value = Number(input.value);
        if (field === 'playerCount') {
          state.playerCount = value;
          if (state.humanCount > value) state.humanCount = value;
          render();
          return;
        }
        if (field === 'humanCount') {
          state.humanCount = value;
          render();
          return;
        }
        if (field === 'forestDensity') {
          state.forestDensity = clampForestDensity(value);
          const label = input.parentElement?.querySelector('b');
          if (label) label.textContent = `${state.forestDensity}%`;
          return;
        }
        if (field === 'forestSpread') {
          state.forestSpread = clampForestSpread(value);
          const label = input.parentElement?.querySelector('b');
          if (label) label.textContent = `${state.forestSpread}%`;
        }
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-map]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mapSize = btn.dataset.map as MapSizeId;
        render();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-shape]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mapShape = btn.dataset.shape as MapShapeId;
        render();
      });
    });

    el.querySelectorAll<HTMLInputElement>('[data-name]').forEach((input) => {
      input.addEventListener('change', () => {
        const i = Number(input.dataset.name);
        state.players[i].name = input.value.trim() || DEFAULT_NATION_NAMES[i];
      });
      input.addEventListener('input', () => {
        const i = Number(input.dataset.name);
        state.players[i].name = input.value;
      });
    });

    el.querySelectorAll<HTMLInputElement>('[data-color]').forEach((input) => {
      input.addEventListener('input', () => {
        const i = Number(input.dataset.color);
        state.players[i].color = input.value;
        const row = input.closest('.nation-row') as HTMLElement;
        row.style.setProperty('--c', input.value);
      });
    });

    el.querySelectorAll<HTMLSelectElement>('[data-team]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const i = Number(sel.dataset.team);
        state.players[i].teamId = Number(sel.value) || i + 1;
      });
    });

    el.querySelectorAll<HTMLSelectElement>('[data-ai-diff]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const i = Number(sel.dataset.aiDiff);
        state.players[i].aiDifficulty = sel.value as AiDifficulty;
      });
    });

    el.querySelector<HTMLSelectElement>('[data-setting="modelPreset"]')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      const modelInput = el.querySelector<HTMLInputElement>('[data-setting="model"]');
      if (value !== 'custom' && modelInput) modelInput.value = value;
    });

    el.querySelector<HTMLSelectElement>('[data-setting="orientation"]')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value as OrientationPreference;
      orientationPref = value === 'portrait' || value === 'landscape' ? value : 'auto';
      saveOrientationPreference(orientationPref);
      void applyOrientationPreference(orientationPref);
    });

    el.querySelector<HTMLSelectElement>('[data-setting="provider"]')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      const preset = PROVIDER_PRESETS.find((p) => p.id === value);
      if (!preset) return;
      const base = el.querySelector<HTMLInputElement>('[data-setting="baseUrl"]');
      const model = el.querySelector<HTMLInputElement>('[data-setting="model"]');
      const modelPreset = el.querySelector<HTMLSelectElement>('[data-setting="modelPreset"]');
      if (base) base.value = preset.baseUrl;
      if (model) model.value = preset.model;
      if (modelPreset) modelPreset.value = preset.model;
    });

    el.querySelector('[data-act="start"]')?.addEventListener('click', () => {
      el.querySelectorAll<HTMLInputElement>('[data-name]').forEach((input) => {
        const i = Number(input.dataset.name);
        state.players[i].name = input.value.trim() || DEFAULT_NATION_NAMES[i];
      });
      persistSettingsFromForm();
      onStart(menuToConfig(state));
    });

    el.querySelector('[data-act="continue"]')?.addEventListener('click', () => {
      options?.onContinue?.();
    });

    el.querySelectorAll<HTMLButtonElement>('[data-online]').forEach((btn) => {
      btn.addEventListener('click', () => {
        persistSettingsFromForm();
        const act = btn.dataset.online;
        if (act === 'create') options?.online?.onCreate();
        else if (act === 'quick') options?.online?.onQuick();
        else if (act === 'start') options?.online?.onStart();
        else if (act === 'leave') options?.online?.onLeave();
        else if (act === 'join') {
          const code = el.querySelector<HTMLInputElement>('[data-online-code]')?.value ?? '';
          options?.online?.onJoin(code);
        }
      });
    });

    el.querySelector('[data-act="save-settings"]')?.addEventListener('click', () => {
      persistSettingsFromForm();
      tab = 'home';
      render();
    });

    const keyInput = el.querySelector<HTMLInputElement>('[data-setting="apiKey"]');
    if (keyInput) keyInput.value = modelSettings.apiKey;
  }

  function settingsTabHtml(): string {
    const preset = MODEL_PRESETS.includes(modelSettings.model as (typeof MODEL_PRESETS)[number])
      ? modelSettings.model
      : 'custom';
    return `
      <div class="settings-list">
        <label class="settings-field">
          <span>Сервер сетевой игры</span>
          <input type="url" data-setting="serverUrl" value="${escapeAttr(serverUrl)}" placeholder="wss://distrikt-online.onrender.com" />
        </label>
        <label class="settings-field">
          <span>Версия интерфейса</span>
          <select data-setting="platform">
            <option value="auto" ${platformPref === 'auto' ? 'selected' : ''}>Авто</option>
            <option value="android" ${platformPref === 'android' ? 'selected' : ''}>Android</option>
            <option value="pc" ${platformPref === 'pc' ? 'selected' : ''}>ПК</option>
          </select>
        </label>
        <label class="settings-field">
          <span>Ориентация</span>
          <select data-setting="orientation">
            <option value="auto" ${orientationPref === 'auto' ? 'selected' : ''}>Авто</option>
            <option value="portrait" ${orientationPref === 'portrait' ? 'selected' : ''}>Вертикальная</option>
            <option value="landscape" ${orientationPref === 'landscape' ? 'selected' : ''}>Горизонтальная</option>
          </select>
        </label>
        <label class="settings-field">
          <span>Провайдер</span>
          <select data-setting="provider">
            ${PROVIDER_PRESETS.map((p) => {
              const selected = modelSettings.baseUrl === p.baseUrl ? 'selected' : '';
              return `<option value="${p.id}" ${selected}>${p.label}</option>`;
            }).join('')}
            <option value="custom" ${PROVIDER_PRESETS.some((p) => p.baseUrl === modelSettings.baseUrl) ? '' : 'selected'}>Другой</option>
          </select>
        </label>
        <label class="settings-field">
          <span>API-ключ</span>
          <input type="password" data-setting="apiKey" autocomplete="off" spellcheck="false" placeholder="sk-..." />
        </label>
        <label class="settings-field">
          <span>Модель</span>
          <select data-setting="modelPreset">
            ${MODEL_PRESETS.map(
              (id) => `<option value="${id}" ${preset === id ? 'selected' : ''}>${id}</option>`,
            ).join('')}
            <option value="custom" ${preset === 'custom' ? 'selected' : ''}>Другая</option>
          </select>
        </label>
        <label class="settings-field">
          <span>Имя модели</span>
          <input type="text" data-setting="model" maxlength="80" value="${escapeAttr(modelSettings.model)}" />
        </label>
        <label class="settings-field">
          <span>Адрес API</span>
          <input type="url" data-setting="baseUrl" value="${escapeAttr(modelSettings.baseUrl || DEFAULT_MODEL_SETTINGS.baseUrl)}" />
        </label>
        <p class="field-hint">Ключ хранится только на этом устройстве. Сложность «Модель» — самый сильный противник и ходит через выбранную модель.</p>
        <p class="field-hint"><a href="https://distrikt-online.onrender.com/privacy" target="_blank" rel="noopener noreferrer">Политика конфиденциальности</a></p>
      </div>`;
  }

  function persistSettingsFromForm(): void {
    const key = el.querySelector<HTMLInputElement>('[data-setting="apiKey"]');
    const model = el.querySelector<HTMLInputElement>('[data-setting="model"]');
    const base = el.querySelector<HTMLInputElement>('[data-setting="baseUrl"]');
    const serverInput = el.querySelector<HTMLInputElement>('[data-setting="serverUrl"]');
    if (serverInput) {
      serverUrl = serverInput.value.trim() || serverUrl;
      saveServerUrl(serverUrl);
    }
    const platform = el.querySelector<HTMLSelectElement>('[data-setting="platform"]');
    if (platform) {
      platformPref = platform.value as PlatformPreference;
      savePlatformPreference(platformPref);
      applyPlatform();
    }
    const orientation = el.querySelector<HTMLSelectElement>('[data-setting="orientation"]');
    if (orientation) {
      const value = orientation.value;
      orientationPref = value === 'portrait' || value === 'landscape' ? value : 'auto';
      saveOrientationPreference(orientationPref);
      void applyOrientationPreference(orientationPref);
    }
    if (!key && !model && !base) return;
    modelSettings = {
      apiKey: key?.value ?? modelSettings.apiKey,
      model: model?.value.trim() || modelSettings.model,
      baseUrl: base?.value.trim() || modelSettings.baseUrl,
    };
    saveModelSettings(modelSettings);
    modelSettings = loadModelSettings();
  }

  function show(): void {
    el.hidden = false;
    tab = 'home';
    render();
  }

  function hide(): void {
    el.hidden = true;
  }

  function onlineTabHtml(): string {
    const room = options?.online?.room() ?? null;
    const status = options?.online?.status() ?? '';
    if (!room) {
      return `
        <p class="menu-lead">${status || 'Создайте комнату, войдите по коду или найдите соперника.'}</p>
        <label class="settings-field"><span>Код комнаты</span><input type="text" data-online-code maxlength="8" placeholder="ABCDE" /></label>
        <div class="menu-home">
          <button type="button" class="primary menu-start" data-online="create">Создать комнату</button>
          <button type="button" class="menu-home-btn" data-online="join">Войти по коду</button>
          <button type="button" class="menu-home-btn" data-online="quick">Быстрый поиск</button>
        </div>
        <p class="field-hint">Карта и число государств берутся из вкладки «Партия». Адрес сервера — в настройках.</p>`;
    }
    const seats = room.seats
      .map((seat) => `<li>${seat.name}${seat.host ? ' · создатель' : ''}${seat.occupied ? '' : ' · свободно'}${seat.connected ? '' : seat.occupied ? ' · нет связи' : ''}</li>`)
      .join('');
    return `
      <p class="menu-lead">Код комнаты: <b>${room.code}</b></p>
      <ul class="players">${seats}</ul>
      <p class="field-hint">${status}</p>
      <div class="menu-home">
        ${room.host && !room.started ? `<button type="button" class="primary menu-start" data-online="start">Начать партию</button>` : ''}
        <button type="button" class="menu-home-btn" data-online="leave">Выйти из комнаты</button>
      </div>`;
  }

  render();
  return {
    show,
    hide,
    getState: () => structuredClone(state),
    refresh: () => render(),
    showOnline: () => {
      tab = 'online';
      el.hidden = false;
      render();
    },
  };
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function toColorInput(color: string): string {
  if (color.startsWith('#') && (color.length === 7 || color.length === 4)) {
    if (color.length === 4) {
      return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
    }
    return color;
  }
  return PLAYER_COLORS[0];
}

function paintPreviews(root: HTMLElement): void {
  const color = '#2f9e44';
  const paint = (): void => {
    for (const rank of [1, 2, 3, 4] as const) {
      const canvas = root.querySelector<HTMLCanvasElement>(`[data-preview="unit${rank}"]`);
      if (!canvas) continue;
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawUnitFigurine(ctx, canvas.width / 2, canvas.height / 2 + 8, rank, false, color, { count: 1 });
    }
  };
  paint();
  preloadUnitSprites(paint);
}
