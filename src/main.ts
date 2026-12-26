import '@fontsource/outfit/400.css';
import '@fontsource/outfit/600.css';
import '@fontsource/outfit/700.css';
import '@fontsource/source-serif-4/600.css';
import '@fontsource/source-serif-4/700.css';
import './style.css';
import { runAiTurn } from './game/ai';
import { runModelTurn } from './game/aiModel';
import { Game } from './game/Game';
import { clearMatch, hasSavedMatch, loadMatch, saveMatch, savedMatchUsesCurrentRules } from './game/save';
import { addDiplomacyMessage, exportDiplomacy, listDiplomacy, resetDiplomacy } from './game/diplomacy';
import { applyOrientationPreference, applyOrientationLayout, watchOrientationLayout } from './game/orientation';
import { applyPlatform } from './game/platform';
import { defaultMenuState, menuToConfig, mountMenu } from './game/menu';
import { OnlineClient } from './net/client';
import type { MatchStateView, NetAction, RoomView } from './net/protocol';
import { loadOnlineSession, loadServerUrl } from './net/settings';
import { createMapRenderer } from './game/createMapRenderer';
import type { MapRenderer } from './game/mapRenderer';
import { preloadUnitSprites } from './game/sprites';
import type { GameConfig, SelectionMode, UnitRank } from './game/types';
import { cellKey } from './game/types';
import { mountHud } from './game/ui';
import {
  BUILDING_INCOME_MOD,
  DEFENSE_LABEL,
  INCOME_PER_HEX,
  RECRUIT_LABEL,
  UNIT_LABEL,
  houseRankFromKind,
} from './game/constants';
import { defenseStrength } from './game/economy';

applyPlatform();
applyOrientationLayout();
watchOrientationLayout();
void applyOrientationPreference();

const app = document.querySelector<HTMLDivElement>('#app')!;
const menuState = defaultMenuState();
const hud = mountHud(app);

let game: Game | null = null;
let renderer: MapRenderer | null = null;
let viewport: HTMLElement | null = null;
let aiEpoch = 0;
const aiTimers = new Set<number>();
const onlineClient = new OnlineClient();
let onlineRoom: RoomView | null = null;
let onlinePlayerId: number | null = null;
let onlineStatus = '';
let onlineMatch = false;

const menu = mountMenu(
  app,
  menuState,
  (config) => {
    startGame(config);
  },
  {
    hasSave: () => hasSavedMatch(),
    saveNeedsNewStart: () => hasSavedMatch() && !savedMatchUsesCurrentRules(loadMatch()),
    onContinue: () => resumeSavedGame(),
    online: {
      status: () => onlineStatus,
      room: () => onlineRoom,
      onCreate: () => void enterOnline('create'),
      onJoin: (code) => void enterOnline('join', code),
      onQuick: () => void enterOnline('quick'),
      onStart: () => onlineClient.startMatch(),
      onLeave: () => {
        leaveOnline();
        menu.showOnline();
      },
    },
  },
);

async function enterOnline(mode: 'create' | 'join' | 'quick', code = ''): Promise<void> {
  const state = menu.getState();
  const config = menuToConfig(state);
  onlineStatus = 'Подключение…';
  menu.refresh();
  try {
    if (!onlineClient.connected) {
      await onlineClient.connect(loadServerUrl(), '', onlineHandlers());
    }
    if (mode === 'create') onlineClient.createRoom(config);
    else if (mode === 'join') onlineClient.joinRoom(code);
    else onlineClient.quickMatch(config);
  } catch (err) {
    onlineStatus = err instanceof Error ? err.message : 'Сервер недоступен.';
    menu.showOnline();
  }
}

function onlineHandlers() {
  return {
    onRoom: (room: RoomView) => {
      onlineRoom = room;
      onlinePlayerId = room.playerId;
      onlineStatus = room.started ? '' : 'Ожидание игроков.';
      if (!room.started) menu.showOnline();
    },
    onState: (state: MatchStateView) => applyOnlineState(state),
    onError: (message: string) => {
      onlineStatus = message;
      if (!onlineMatch) menu.showOnline();
      else if (game) {
        game.message = message;
        render();
      }
    },
    onLeft: () => {
      onlineRoom = null;
      onlineMatch = false;
      onlinePlayerId = null;
      onlineStatus = '';
      menu.showOnline();
    },
    onClose: () => {
      if (!onlineMatch && !onlineRoom) return;
      onlineStatus = 'Связь потеряна. Пробуем вернуться…';
      const saved = loadOnlineSession();
      if (!saved) return;
      window.setTimeout(() => {
        void onlineClient.connect(saved.url, saved.name, onlineHandlers(), saved.token).catch(() => {
          onlineStatus = 'Сервер недоступен.';
          if (!onlineMatch) menu.showOnline();
        });
      }, 800);
    },
  };
}

function applyOnlineState(state: MatchStateView): void {
  onlineMatch = true;
  onlinePlayerId = state.playerId;
  resetDiplomacy(state.diplomacy);
  const saved = {
    snapshot: state.snapshot,
    rngState: state.rngState,
    checkpoint: null,
    ui: { selectedKey: null, mode: 'none' as const, hoverKey: null },
  };
  if (!renderer || !game) {
    stopAi();
    menu.hide();
    hud.setVisible(true);
    game = new Game(state.config, saved);
    openMatch();
    return;
  }
  game.restore(state.snapshot);
  renderer?.invalidateMapCache();
  render();
}

function leaveOnline(): void {
  onlineClient.leave();
  onlineClient.close();
  onlineRoom = null;
  onlineMatch = false;
  onlinePlayerId = null;
  onlineStatus = '';
}

async function resumeOnlineSession(): Promise<boolean> {
  const saved = loadOnlineSession();
  if (!saved) return false;
  try {
    await onlineClient.connect(saved.url, saved.name, onlineHandlers(), saved.token);
    return true;
  } catch {
    return false;
  }
}

function startGame(config: GameConfig): void {
  leaveOnline();
  stopAi();
  menu.hide();
  hud.setVisible(true);
  game = new Game(config);
  game.saveTurnCheckpoint();
  resetDiplomacy();
  openMatch();
}

function resumeSavedGame(): void {
  const saved = loadMatch();
  if (!saved) {
    menu.show();
    return;
  }
  stopAi();
  menu.hide();
  hud.setVisible(true);
  game = new Game(saved.config, saved.state);
  resetDiplomacy(saved.diplomacy);
  openMatch();
}

function openMatch(): void {
  if (!game) return;
  viewport = document.querySelector('#mapViewport');
  if (!viewport) return;
  renderer?.dispose?.();
  renderer = createMapRenderer(viewport);
  bindViewport(viewport);
  renderer.centerOnMap(game);
  render();
  persistMatch();
  preloadUnitSprites(() => {
    renderer?.invalidateMapCache();
    paint();
  });
  scheduleAi();
}

function localPlayerId(): number | null {
  if (!game) return null;
  if (onlineMatch) return onlinePlayerId;
  return game.players.find((p) => p.isHuman)?.id ?? null;
}

function canControl(): boolean {
  if (!game || game.winnerId) return false;
  if (!onlineMatch) return game.currentPlayer().isHuman;
  return onlinePlayerId != null && game.currentPlayerId === onlinePlayerId;
}

function sendOnline(action: NetAction): void {
  onlineClient.act(action);
}

function persistMatch(): void {
  if (!game || onlineMatch) return;
  if (game.winnerId) {
    clearMatch();
    return;
  }
  try {
    saveMatch(game.config, game.exportSave(), exportDiplomacy());
  } catch (err) {
    console.error('Match save failed', err);
  }
}

function backToMenu(): void {
  if (onlineMatch || onlineRoom) leaveOnline();
  persistMatch();
  stopAi();
  renderer?.dispose?.();
  renderer = null;
  game = null;
  hud.setVisible(false);
  hideHexTooltip();
  menu.show();
}

function paint(): void {
  if (!game || !renderer) return;
  renderer.draw(game);
}

function paintOverlay(): void {
  if (!game || !renderer) return;
  renderer.drawOverlay(game);
}

function render(): void {
  paint();
  if (game) hud.update(game, onlineMatch ? onlinePlayerId : null);
  refreshChat();
  persistMatch();
}

function refreshChat(): void {
  if (!game) return;
  const log = document.querySelector('#chatLog');
  const target = document.querySelector('#chatTarget') as HTMLSelectElement | null;
  if (!log || !target) return;
  const localId = localPlayerId();
  const human = game.players.find((p) => p.id === localId);
  const names = new Map(game.players.map((p) => [p.id, p.name]));
  const rows = listDiplomacy().filter((m) => !human || m.from === human.id || m.to === human.id);
  log.innerHTML = rows.length
    ? rows
        .map(
          (m) =>
            `<div class="chat-line"><b>${names.get(m.from) ?? m.from}</b> → ${names.get(m.to) ?? m.to}: ${escapeHtml(m.text)}</div>`,
        )
        .join('')
    : `<div class="chat-line">${onlineMatch ? 'Пока нет сообщений.' : 'Пока нет сообщений. ИИ может написать вам сам.'}</div>`;
  const current = target.value;
  target.innerHTML = game.players
    .filter((p) => p.alive && (!human || p.id !== human.id))
    .map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`)
    .join('');
  if ([...target.options].some((o) => o.value === current)) target.value = current;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function stopAi(): void {
  aiEpoch += 1;
  for (const id of aiTimers) window.clearTimeout(id);
  aiTimers.clear();
}

function delay(ms: number, epoch: number): Promise<boolean> {
  return new Promise((resolve) => {
    const id = window.setTimeout(() => {
      aiTimers.delete(id);
      resolve(epoch === aiEpoch);
    }, ms);
    aiTimers.add(id);
  });
}

async function scheduleAi(): Promise<void> {
  for (const id of aiTimers) window.clearTimeout(id);
  aiTimers.clear();
  const epoch = ++aiEpoch;
  if (!game || game.winnerId || onlineMatch) return;

  while (game && !game.winnerId && epoch === aiEpoch) {
    const player = game.currentPlayer();
    if (!player || player.isHuman) return;
    if (!player.alive) {
      game.endTurn();
      render();
      continue;
    }

    const playerId = game.currentPlayerId;
    const still = await delay(16, epoch);
    if (!still || !game || game.winnerId) return;
    if (game.currentPlayerId !== playerId) continue;

    try {
      if (game.aiDifficultyFor(playerId) === 'model') {
        hud.update(game);
        const before = listDiplomacy().length;
        await runModelTurn(game, playerId);
        const human = game.players.find((p) => p.isHuman);
        const incoming = listDiplomacy()
          .slice(before)
          .find((m) => human && m.to === human.id);
        if (incoming) {
          const from = game.players.find((p) => p.id === incoming.from);
          game.message = `${from?.name ?? 'ИИ'}: ${incoming.text}`;
        }
      } else {
        runAiTurn(game, playerId);
      }
    } catch (err) {
      console.error('AI turn failed', err);
    }
    paint();
    await delay(0, epoch);
    if (!game || game.winnerId || epoch !== aiEpoch) return;
    if (game.currentPlayerId !== playerId) continue;
    game.endTurn();
    render();
  }
}

function endTurnFlow(): void {
  if (!game || !canControl()) return;
  if (onlineMatch) {
    sendOnline({ type: 'endTurn' });
    return;
  }
  game.endTurn();
  render();
  void scheduleAi();
}

function recruitFromProvince(rank: UnitRank): void {
  if (!game) return;
  const prov = game.selectedProvince();
  if (!prov || prov.owner !== game.currentPlayerId) {
    game.message = 'Сначала выберите свою провинцию.';
    return;
  }
  const selected = game.ui.selectedKey;
  const selectedCell = selected ? game.cells[selected] : null;
  const selectedReady =
    !!selected &&
    !!selectedCell &&
    selectedCell.owner === game.currentPlayerId &&
    !!selectedCell.building &&
    houseRankFromKind(selectedCell.building) === rank &&
    !selectedCell.training;
  const key =
    (selectedReady ? selected : null) ??
    prov.hexes.find((hex) => {
      const cell = game!.cells[hex];
      return (
        !!cell &&
        cell.owner === game!.currentPlayerId &&
        !!cell.building &&
        houseRankFromKind(cell.building) === rank &&
        !cell.training
      );
    }) ??
    null;
  if (!key) {
    game.message = `Нет свободного здания для вызова: ${UNIT_LABEL[rank]}.`;
    return;
  }
  if (onlineMatch) {
    sendOnline({ type: 'summon', key });
    return;
  }
  game.ui.mode = 'none';
  game.selectHex(key);
  game.summonFromHouse();
  if (game.cells[key]?.training) game.clearSelection();
}

hud.on({
  endTurn: endTurnFlow,
  undo: () => {
    if (!canControl() || onlineMatch) return;
    game!.undo();
    renderer?.invalidateMapCache();
    render();
  },
  menu: backToMenu,
  toggleChat: () => {
    const panel = document.querySelector('#chatPanel') as HTMLElement | null;
    if (panel) panel.hidden = !panel.hidden;
    refreshChat();
  },
  sendChat: () => {
    if (!game) return;
    const localId = localPlayerId();
    const human = game.players.find((p) => p.id === localId && p.alive);
    const target = document.querySelector('#chatTarget') as HTMLSelectElement | null;
    const input = document.querySelector('#chatInput') as HTMLInputElement | null;
    if (!human || !target || !input) return;
    const to = Number(target.value);
    if (onlineMatch) {
      sendOnline({ type: 'chat', to, text: input.value });
      input.value = '';
      return;
    }
    if (!addDiplomacyMessage(game.turn, human.id, to, input.value, 'reply')) return;
    input.value = '';
    refreshChat();
    persistMatch();
  },
  summon: () => {
    if (!game || !canControl()) return;
    if (onlineMatch) {
      const key = game.ui.selectedKey;
      if (key) sendOnline({ type: 'summon', key });
      return;
    }
    game.summonFromHouse();
    render();
  },
  closeSummon: () => {
    game?.clearSelection();
    paintOverlay();
    hud.update(game!);
  },
  build: (mode: SelectionMode) => {
    game?.setBuildMode(mode);
    paintOverlay();
    hud.update(game!);
  },
  recruit: (rank) => {
    if (!game || !canControl()) return;
    if (onlineMatch) {
      recruitFromProvince(rank);
      return;
    }
    recruitFromProvince(rank);
    render();
  },
  sendMoney: (allyId, amount) => {
    if (!game || !canControl()) return;
    if (onlineMatch) {
      sendOnline({ type: 'transfer', allyId, amount });
      return;
    }
    game.sendMoneyToAlly(allyId, amount);
    render();
  },
  giftUnit: (allyId) => {
    if (!game || !canControl()) return;
    const key = game.ui.selectedKey;
    if (!key) return;
    if (onlineMatch) {
      sendOnline({ type: 'gift', key, allyId });
      return;
    }
    game.giftUnit(key, allyId);
    render();
  },
});

let bound = false;
let panning = false;
let orbiting = false;
let panButton = -1;
let panLastX = 0;
let panLastY = 0;
let panMoved = false;
let overlayRaf = 0;
let hudRaf = 0;
let tooltipX = 0;
let tooltipY = 0;
let ignoreNextClick = false;
let touchActive = false;
let touchMoved = false;
let touchStartX = 0;
let touchStartY = 0;
let pinchDist = 0;
let pinchAngle = 0;
let pinchMidX = 0;
let pinchMidY = 0;
const TAP_SLOP = 14;

function selectAt(vp: HTMLElement, clientX: number, clientY: number): void {
  if (!game || !renderer || !canControl()) return;
  const rect = mapPointerRect(vp);
  const { q, r } = renderer.screenToHex(clientX - rect.left, clientY - rect.top);
  const key = cellKey(q, r);
  if (onlineMatch && game.cells[key]) {
    const mode = game.ui.mode;
    if (mode.startsWith('build')) {
      sendOnline({ type: 'build', key, mode });
      return;
    }
    if (mode === 'unit' && game.ui.selectedKey) {
      sendOnline({ type: 'move', from: game.ui.selectedKey, to: key });
      return;
    }
  }
  if (!game.cells[key]) game.clearSelection();
  else game.selectHex(key);
  tooltipX = clientX - rect.left;
  tooltipY = clientY - rect.top;
  updateHexTooltip(game.cells[key] ? key : null);
  paint();
  scheduleHud();
}

function touchDistance(a: Touch, b: Touch): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

function touchAngle(a: Touch, b: Touch): number {
  return Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX);
}

function scheduleOverlay(): void {
  if (overlayRaf) return;
  overlayRaf = window.requestAnimationFrame(() => {
    overlayRaf = 0;
    paintOverlay();
  });
}

function scheduleHud(): void {
  if (hudRaf) return;
  hudRaf = window.requestAnimationFrame(() => {
    hudRaf = 0;
    if (game) {
      hud.update(game, onlineMatch ? onlinePlayerId : null);
      refreshChat();
      persistMatch();
    }
  });
}

function bindViewport(vp: HTMLElement): void {
  if (bound) return;
  bound = true;

  vp.addEventListener('auxclick', (e) => {
    if (e.button === 1) e.preventDefault();
  });

  vp.addEventListener('mousedown', (e) => {
    if (!game || !renderer || hud.shell.hidden) return;
    const canOrbit = typeof renderer.orbitBy === 'function';
    if (canOrbit && (e.button === 2 || e.button === 1) && !e.altKey) {
      e.preventDefault();
      orbiting = true;
      panButton = e.button;
      panMoved = false;
      panLastX = e.clientX;
      panLastY = e.clientY;
      vp.style.cursor = 'grabbing';
      return;
    }
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      panning = true;
      panButton = e.button;
      panMoved = false;
      panLastX = e.clientX;
      panLastY = e.clientY;
      vp.style.cursor = 'grabbing';
    }
  });

  window.addEventListener('mousemove', (e) => {
    if ((!panning && !orbiting) || !renderer) return;
    const dx = e.clientX - panLastX;
    const dy = e.clientY - panLastY;
    if (dx === 0 && dy === 0) return;
    panMoved = true;
    if (orbiting) renderer.orbitBy?.(dx, dy);
    else renderer.panBy(dx, dy);
    panLastX = e.clientX;
    panLastY = e.clientY;
  });

  window.addEventListener('mouseup', (e) => {
    if ((panning || orbiting) && e.button === panButton) {
      const dragged = panMoved;
      panning = false;
      orbiting = false;
      panButton = -1;
      if (viewport) viewport.style.cursor = 'crosshair';
      // Right/middle drags do not emit click, so clear the flag here.
      // Left-drag keeps panMoved so the following click is ignored.
      if (e.button !== 0 || !dragged) panMoved = false;
    }
  });

  vp.addEventListener('contextmenu', (e) => {
    if (!hud.shell.hidden) e.preventDefault();
  });

  vp.addEventListener('click', (e) => {
    if (ignoreNextClick) {
      ignoreNextClick = false;
      return;
    }
    if (!game || !renderer || !canControl()) return;
    if (panMoved) {
      panMoved = false;
      return;
    }
    if (e.altKey) return;
    selectAt(vp, e.clientX, e.clientY);
  });

  vp.addEventListener(
    'touchstart',
    (e) => {
      if (!game || !renderer || hud.shell.hidden) return;
      e.preventDefault();
      touchActive = true;
      ignoreNextClick = true;
      if (e.touches.length === 1) {
        const t = e.touches[0]!;
        touchMoved = false;
        touchStartX = t.clientX;
        touchStartY = t.clientY;
        panLastX = t.clientX;
        panLastY = t.clientY;
        pinchDist = 0;
      } else if (e.touches.length >= 2) {
        const a = e.touches[0]!;
        const b = e.touches[1]!;
        touchMoved = true;
        pinchDist = touchDistance(a, b);
        pinchAngle = touchAngle(a, b);
        pinchMidX = (a.clientX + b.clientX) / 2;
        pinchMidY = (a.clientY + b.clientY) / 2;
      }
    },
    { passive: false },
  );

  vp.addEventListener(
    'touchmove',
    (e) => {
      if (!touchActive || !renderer || hud.shell.hidden) return;
      e.preventDefault();
      if (e.touches.length === 1 && pinchDist === 0) {
        const t = e.touches[0]!;
        const dx = t.clientX - panLastX;
        const dy = t.clientY - panLastY;
        if (Math.hypot(t.clientX - touchStartX, t.clientY - touchStartY) > TAP_SLOP) {
          touchMoved = true;
        }
        if (touchMoved && (dx !== 0 || dy !== 0)) {
          renderer.panBy(dx, dy);
          panLastX = t.clientX;
          panLastY = t.clientY;
          hideHexTooltip();
        }
        return;
      }
      if (e.touches.length >= 2) {
        const a = e.touches[0]!;
        const b = e.touches[1]!;
        const dist = touchDistance(a, b);
        const angle = touchAngle(a, b);
        const midX = (a.clientX + b.clientX) / 2;
        const midY = (a.clientY + b.clientY) / 2;
        const rect = mapPointerRect(vp);
        if (pinchDist > 8 && dist > 8) {
          renderer.zoomAt(midX - rect.left, midY - rect.top, dist / pinchDist);
        }
        const dAngle = angle - pinchAngle;
        const wrapped = Math.atan2(Math.sin(dAngle), Math.cos(dAngle));
        if (renderer.orbitBy) {
          renderer.orbitBy(-wrapped * 90, (midY - pinchMidY) * 0.85);
        }
        renderer.panBy(midX - pinchMidX, midY - pinchMidY);
        pinchDist = dist;
        pinchAngle = angle;
        pinchMidX = midX;
        pinchMidY = midY;
        touchMoved = true;
        hideHexTooltip();
      }
    },
    { passive: false },
  );

  const endTouch = (e: TouchEvent) => {
    if (!touchActive) return;
    e.preventDefault();
    if (e.touches.length >= 2) {
      const a = e.touches[0]!;
      const b = e.touches[1]!;
      pinchDist = touchDistance(a, b);
      pinchAngle = touchAngle(a, b);
      pinchMidX = (a.clientX + b.clientX) / 2;
      pinchMidY = (a.clientY + b.clientY) / 2;
      return;
    }
    if (e.touches.length === 1) {
      const t = e.touches[0]!;
      panLastX = t.clientX;
      panLastY = t.clientY;
      pinchDist = 0;
      touchMoved = true;
      return;
    }
    touchActive = false;
    pinchDist = 0;
    if (!touchMoved) {
      const t = e.changedTouches[0];
      if (t) selectAt(vp, t.clientX, t.clientY);
    }
    window.setTimeout(() => {
      ignoreNextClick = false;
    }, 400);
  };

  vp.addEventListener('touchend', endTouch, { passive: false });
  vp.addEventListener('touchcancel', endTouch, { passive: false });

  vp.addEventListener('mousemove', (e) => {
    if (!game || !renderer || panning) return;
    const rect = mapPointerRect(vp);
    const { q, r } = renderer.screenToHex(e.clientX - rect.left, e.clientY - rect.top);
    const key = cellKey(q, r);
    const next = game.cells[key] ? key : null;
    tooltipX = e.clientX - rect.left;
    tooltipY = e.clientY - rect.top;
    if (next !== game.ui.hoverKey) {
      game.ui.hoverKey = next;
      scheduleOverlay();
    }
    updateHexTooltip(next);
  });

  vp.addEventListener(
    'wheel',
    (e) => {
      if (!game || !renderer || hud.shell.hidden) return;
      e.preventDefault();
      const rect = mapPointerRect(vp);
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      renderer.zoomAt(e.clientX - rect.left, e.clientY - rect.top, factor);
    },
    { passive: false },
  );
}

window.addEventListener('resize', () => {
  if (!game || !renderer) return;
  renderer.resize();
  renderer.centerOnMap(game);
  render();
});

window.addEventListener('orientationchange', () => {
  window.dispatchEvent(new Event('resize'));
});

window.addEventListener('map-relayout', () => {
  if (!game || !renderer) return;
  renderer.resize();
  paint();
});

window.addEventListener('keydown', (e) => {
  if (!game || hud.shell.hidden) return;
  if (e.repeat) return;
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'ё' || e.key === 'Ё' || e.key === '`') {
    e.preventDefault();
    endTurnFlow();
  }
  if (e.key === 'z' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    if (!canControl() || onlineMatch) return;
    game.undo();
    renderer?.invalidateMapCache();
    render();
  }
  if (e.key === 'Escape') {
    game.clearSelection();
    paintOverlay();
    scheduleHud();
  }
  if (e.key === '+' || e.key === '=') {
    renderer?.zoomAt((viewport?.clientWidth ?? 0) / 2, (viewport?.clientHeight ?? 0) / 2, 1.1);
  }
  if (e.key === '-' || e.key === '_') {
    renderer?.zoomAt((viewport?.clientWidth ?? 0) / 2, (viewport?.clientHeight ?? 0) / 2, 1 / 1.1);
  }
  if (e.key === 'Home') {
    e.preventDefault();
    if (game && renderer) {
      if (renderer.resetView) renderer.resetView(game);
      else renderer.centerOnMap(game);
    }
  }
  const panStep = 42;
  if (e.key === 'w' || e.key === 'W' || e.key === 'ArrowUp') renderer?.panBy(0, panStep);
  if (e.key === 's' || e.key === 'S' || e.key === 'ArrowDown') renderer?.panBy(0, -panStep);
  if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') renderer?.panBy(panStep, 0);
  if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight') renderer?.panBy(-panStep, 0);

  // Building hotkeys (require selected own province — setBuildMode checks)
  if (canControl()) {
    const buildHotkeys: Record<string, SelectionMode> = {
      '1': 'buildFarm',
      '2': 'buildTower',
      '3': 'buildStrongTower',
      '4': 'buildHouse1',
      '5': 'buildHouse2',
      '6': 'buildHouse3',
      '7': 'buildHouse4',
    };
    const mode = buildHotkeys[e.key];
    if (mode) {
      e.preventDefault();
      game.setBuildMode(mode);
      paintOverlay();
      scheduleHud();
    }
  }
});

function mapPointerRect(vp: HTMLElement): DOMRect {
  const canvas = vp.querySelector('#mapCanvas3d');
  return (canvas ?? vp).getBoundingClientRect();
}

function hideHexTooltip(): void {
  const tip = document.querySelector('#hexTooltip') as HTMLElement | null;
  if (tip) tip.hidden = true;
}

function updateHexTooltip(key: string | null): void {
  const tip = document.querySelector('#hexTooltip') as HTMLElement | null;
  if (!tip || !game || !key || !game.cells[key]) {
    hideHexTooltip();
    return;
  }
  const cell = game.cells[key]!;
  const owner = game.players.find((p) => p.id === cell.owner);
  const def =
    cell.owner === 0
      ? 0
      : defenseStrength(game.cells, cell.q, cell.r, cell.owner, (a, b) => game!.isAlly(a, b));
  const bits: string[] = [];
  bits.push(owner ? owner.name : 'Нейтральная земля');
  if (cell.building === 'castle') bits.push('Столица');
  else if (cell.building === 'farm') bits.push('Ферма');
  else if (cell.building === 'tower') bits.push(DEFENSE_LABEL.tower);
  else if (cell.building === 'strongTower') bits.push(DEFENSE_LABEL.strongTower);
  else if (cell.building) {
    const rank = houseRankFromKind(cell.building);
    if (rank) {
      bits.push(RECRUIT_LABEL[rank]);
      if ((cell.buildTurnsLeft ?? 0) > 0) bits.push(`Строительство ${cell.buildTurnsLeft}`);
    }
  }
  if (cell.tree) bits.push('Лес');
  if (cell.unit) {
    const uOwner = game.players.find((p) => p.id === cell.unit!.owner);
    bits.push(`${UNIT_LABEL[cell.unit.rank]} ×${cell.unit.count ?? 1} · ${uOwner?.name ?? ''}`);
  }
  if (cell.owner !== 0) {
    bits.push(`Защита ${def}`);
    const hexIncome = cell.tree
      ? 0
      : INCOME_PER_HEX + (cell.building ? BUILDING_INCOME_MOD[cell.building] : 0);
    bits.push(`Доход ${hexIncome}`);
  }
  tip.hidden = false;
  tip.textContent = bits.join(' · ');
  const pad = 14;
  const vw = viewport?.clientWidth ?? 0;
  const vh = viewport?.clientHeight ?? 0;
  let left = tooltipX + pad;
  let top = tooltipY + pad;
  tip.style.left = '0px';
  tip.style.top = '0px';
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  if (left + tw > vw - 8) left = tooltipX - tw - pad;
  if (top + th > vh - 8) top = tooltipY - th - pad;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, top)}px`;
}

function persistOnHide(): void {
  persistMatch();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') persistOnHide();
});
window.addEventListener('pagehide', persistOnHide);
window.addEventListener('freeze', persistOnHide);

if (loadOnlineSession()) {
  menu.show();
  void resumeOnlineSession();
} else if (savedMatchUsesCurrentRules(loadMatch())) resumeSavedGame();
else menu.show();
