import {
  FARM_BASE_COST,
  HOUSE_COST,
  RECRUIT_LABEL,
  STRONG_TOWER_COST,
  TOWER_COST,
  UNIT_COST,
  UNIT_LABEL,
  DEFENSE_LABEL,
  houseBuildTurnsLeft,
  houseRankFromKind,
  isHouseBuilding,
  isHouseReady,
} from './constants';
import { calcIncome, calcUpkeep, farmCost, netIncome } from './economy';
import type { Game } from './Game';
import type { SelectionMode, UnitRank } from './types';

function syncPortraitDock(shell: HTMLElement): void {
  const sidebar = shell.querySelector('#sidebar') as HTMLElement | null;
  if (!sidebar || shell.classList.contains('panel-collapsed')) {
    shell.style.setProperty('--sidebar-h', '0px');
    return;
  }
  shell.style.setProperty('--sidebar-h', `${Math.round(sidebar.getBoundingClientRect().height)}px`);
}

const UNIT_ICON: Record<UnitRank, string> = {
  1: './militia.png',
  2: './soldier.png',
  3: './specops.png',
  4: './t90-tank.png',
};

export function mountHud(root: HTMLElement): {
  root: HTMLElement;
  shell: HTMLElement;
  panel: HTMLElement;
  update: (game: Game, localPlayerId?: number | null) => void;
  setVisible: (visible: boolean) => void;
  on: (handlers: HudHandlers) => void;
} {
  const shell = document.createElement('div');
  shell.className = 'shell';
  shell.hidden = true;
  shell.innerHTML = `
      <header class="topbar">
        <div class="status" id="statusLine"></div>
        <div class="command-strip" id="commandStrip"></div>
        <div class="top-actions">
          <button type="button" data-act="toggle-chat" title="Переписка">Чат</button>
          <button type="button" data-act="toggle-panel" title="Панель действий">☰</button>
          <button type="button" data-act="undo" title="Ctrl+Z">↩</button>
          <button type="button" class="menu-btn" data-act="menu">Меню</button>
        </div>
      </header>
      <button type="button" class="end-turn-fab primary" data-act="end">Следующий ход</button>
      <div class="chat-panel" id="chatPanel" hidden>
        <div class="chat-head">
          <strong>Переписка</strong>
          <button type="button" data-act="toggle-chat" aria-label="Закрыть чат">×</button>
        </div>
        <div class="chat-log" id="chatLog"></div>
        <div class="chat-compose">
          <select id="chatTarget" aria-label="Кому"></select>
          <input id="chatInput" type="text" maxlength="280" placeholder="Сообщение или ответ" />
          <button type="button" class="primary" data-act="send-chat">Отправить</button>
        </div>
      </div>
      <div class="main">
        <div class="map-viewport" id="mapViewport">
          <div class="map-world" id="mapWorld">
            <canvas id="terrainCanvas"></canvas>
            <canvas id="overlayCanvas"></canvas>
          </div>
          <div class="hex-tooltip" id="hexTooltip" hidden></div>
          <div class="toast" id="toast" hidden></div>
        </div>
        <aside class="sidebar" id="sidebar"></aside>
      </div>
      <div class="modal" id="winModal" hidden>
        <div class="modal-card">
          <h2 id="winTitle">Победа</h2>
          <button type="button" data-act="menu" class="primary">В меню</button>
        </div>
      </div>
      <div class="summon-modal" id="summonModal" hidden>
        <div class="summon-card">
          <button type="button" class="summon-close" data-act="close-summon" aria-label="Закрыть">×</button>
          <div class="summon-title" id="summonTitle">Вызов юнитов</div>
          <div class="summon-body" id="summonBody"></div>
          <div class="summon-actions" id="summonActions"></div>
        </div>
      </div>
  `;
  root.appendChild(shell);

  const panel = shell.querySelector('#sidebar') as HTMLElement;
  const handlers: HudHandlers = {};
  let lastTopbarH = 0;
  let hudLocalId: number | null = null;

  shell.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!t) return;
    const act = t.dataset.act!;
    if (act === 'end') handlers.endTurn?.();
    if (act === 'undo') handlers.undo?.();
    if (act === 'menu') handlers.menu?.();
    if (act === 'toggle-chat') handlers.toggleChat?.();
    if (act === 'send-chat') handlers.sendChat?.();
    if (act === 'toggle-panel') {
      shell.classList.toggle('panel-collapsed');
      syncPortraitDock(shell);
      window.dispatchEvent(new Event('map-relayout'));
    }
    if (act === 'summon') handlers.summon?.();
    if (act === 'close-summon') handlers.closeSummon?.();
    if (act.startsWith('build:')) handlers.build?.(act.slice(6) as SelectionMode);
    if (act.startsWith('recruit:')) handlers.recruit?.(Number(act.slice(8)) as UnitRank);
    if (act.startsWith('pay:')) {
      const [, allyId, amount] = act.split(':');
      handlers.sendMoney?.(Number(allyId), Number(amount));
    }
    if (act.startsWith('gift:')) {
      handlers.giftUnit?.(Number(act.slice(5)));
    }
  });

  function update(game: Game, localPlayerId: number | null = null): void {
    hudLocalId = localPlayerId;
    const status = shell.querySelector('#statusLine')!;
    const player = game.currentPlayer();
    const myTurn = hudLocalId == null ? player.isHuman : player.id === hudLocalId;
    status.innerHTML = `
      <span class="pill" style="--c:${player.color}">${player.name}</span>
      <span class="turn-num">Ход ${game.turn}</span>
      <span class="muted turn-who">${myTurn ? 'ваш ход' : player.isHuman ? 'ход соперника' : 'ход ИИ'}</span>
    `;

    const toast = shell.querySelector('#toast') as HTMLElement;
    toast.hidden = !game.message;
    toast.textContent = game.message;

    const winModal = shell.querySelector('#winModal') as HTMLElement;
    const winTitle = shell.querySelector('#winTitle')!;
    if (game.winnerId) {
      winModal.hidden = false;
      const w = game.players.find((p) => p.id === game.winnerId);
      const team = game.players.filter(
        (p) => p.teamId === w?.teamId && p.alive,
      );
      winTitle.textContent =
        team.length > 1
          ? `Победа команды ${w?.teamId}!`
          : w?.isHuman
            ? 'Победа!'
            : `${w?.name ?? 'ИИ'} победил`;
    } else {
      winModal.hidden = true;
    }

    updateSummonModal(game);
    updateCommandStrip(game);

    const sel = game.ui.selectedKey ? game.cells[game.ui.selectedKey] : null;
    const human = (hudLocalId == null ? game.currentPlayer().isHuman : game.currentPlayerId === hudLocalId) && !game.winnerId;
    const prov = game.selectedProvince();
    const ownProv = !!(prov && prov.owner === game.currentPlayerId);

    let html = `<button type="button" class="side-menu-btn" data-act="menu">Меню</button>`;
    html += `<ul class="players">`;
    for (const p of game.players) {
      const money = game.provinces
        .filter((pr) => pr.owner === p.id)
        .reduce((s, pr) => s + pr.money, 0);
      html += `<li class="${p.alive ? '' : 'dead'} ${p.id === game.currentPlayerId ? 'active' : ''}">
        <span class="dot" style="background:${p.color}"></span>
        <span class="pname">${p.name}</span>
        <span class="muted">К${p.teamId} · ${p.alive ? money + '🪙' : '✕'}${p.isHuman ? '' : ' · ИИ'}</span>
      </li>`;
    }
    html += `</ul>`;

    const allies = human ? game.allies() : [];

    if (!ownProv) {
      html += `<p class="hint">Выберите свою провинцию на карте.</p>`;
    } else if (human && allies.length && prov) {
      html += `<h3>Союзники — деньги</h3><div class="btn-grid">`;
      for (const ally of allies) {
        const dest = game.provinces
          .filter((pr) => pr.owner === ally.id)
          .sort((a, b) => b.hexes.length - a.hexes.length)[0];
        if (!dest) continue;
        const can10 = prov.money >= 10;
        const can25 = prov.money >= 25;
        html += `<div class="ally-pay">
          <span class="dot" style="background:${ally.color}"></span>
          <span>${ally.name}</span>
          <button type="button" data-act="pay:${ally.id}:10" ${can10 ? '' : 'disabled'}>+10🪙</button>
          <button type="button" data-act="pay:${ally.id}:25" ${can25 ? '' : 'disabled'}>+25🪙</button>
        </div>`;
      }
      html += `</div>`;
    }

    if (sel?.unit) {
      const label = UNIT_LABEL[sel.unit.rank];
      const n = sel.unit.count ?? 1;
      const mine = sel.unit.owner === game.currentPlayerId;
      html += `<h3>${label} ×${n}</h3><p class="hint">Ранг ${sel.unit.rank}${sel.unit.moved ? ' · уже ходили' : ''}</p>`;
      if (human && mine && !sel.unit.moved && allies.length) {
        html += `<h3>Передать юнита</h3><div class="btn-grid">`;
        for (const ally of allies) {
          html += `<button type="button" data-act="gift:${ally.id}">→ ${ally.name}</button>`;
        }
        html += `</div>`;
      }
    }

    html += `
      <details class="side-help">
        <summary>Справка</summary>
        <ul class="rules">
          <li>Иконки сверху: стройка домиков и вызов войск</li>
          <li>1 — ополченец, 2 — солдат, 3 — спецназ, 4 — танк</li>
          <li>Равный ранг: атака, если ваш × выше</li>
          <li>Захват: ранг юнита выше защиты клетки</li>
          <li>Палец — сдвиг, два пальца — масштаб и вращение</li>
        </ul>
      </details>
    `;

    panel.innerHTML = html;

    const endBtn = shell.querySelector('.end-turn-fab') as HTMLButtonElement;
    endBtn.disabled =
      !(hudLocalId == null ? game.currentPlayer().isHuman : game.currentPlayerId === hudLocalId) || !!game.winnerId;

    const topbar = shell.querySelector('.topbar') as HTMLElement;
    const h = topbar.offsetHeight;
    shell.style.setProperty('--topbar-h', `${h}px`);
    requestAnimationFrame(() => syncPortraitDock(shell));
    if (h !== lastTopbarH) {
      lastTopbarH = h;
      window.dispatchEvent(new Event('map-relayout'));
    }
  }

  function updateCommandStrip(game: Game): void {
    const strip = shell.querySelector('#commandStrip') as HTMLElement;
    const scroll = strip.scrollLeft;
    const prov = game.selectedProvince();
    const ownProv = !!(prov && prov.owner === game.currentPlayerId);
    const human =
      (hudLocalId == null ? game.currentPlayer().isHuman : game.currentPlayerId === hudLocalId) && !game.winnerId;
    const canAct = human && ownProv && !!prov;

    let money = '—';
    let income = '—';
    let upkeep = '—';
    let net = '—';
    let hexes = '—';
    let netClass = '';
    let farmPrice = FARM_BASE_COST;
    if (ownProv && prov) {
      const farmBonus = game.farmBonusFor(prov.owner);
      const inc = calcIncome(game.cells, prov, farmBonus);
      const up = calcUpkeep(game.cells, prov);
      const n = netIncome(game.cells, prov, farmBonus);
      money = String(prov.money);
      income = String(inc);
      upkeep = String(up);
      net = `${n >= 0 ? '+' : ''}${n}`;
      hexes = String(prov.hexes.length);
      netClass = n < 0 ? 'bad' : 'good';
      farmPrice = farmCost(game.cells, prov);
    }

    let html = `<div class="stat-chips" aria-label="Провинция">
      ${statChip('coins', 'Монеты', money)}
      ${statChip('income', 'Доход', income)}
      ${statChip('upkeep', 'Содержание', upkeep)}
      ${statChip('net', 'Итого', net, netClass)}
      ${statChip('hexes', 'Гексы', hexes)}
    </div>`;

    html += `<div class="icon-rail" aria-label="Стройка">`;
    html += topIconBtn(
      'build:buildFarm',
      './farm-icon.png',
      `Ферма (${farmPrice})`,
      farmPrice,
      canAct && !!prov && prov.money >= farmPrice,
      game.ui.mode === 'buildFarm',
    );
    html += topIconBtn(
      'build:buildTower',
      './firepoint-icon.png',
      `${DEFENSE_LABEL.tower} (${TOWER_COST})`,
      TOWER_COST,
      canAct && !!prov && prov.money >= TOWER_COST,
      game.ui.mode === 'buildTower',
    );
    html += topIconBtn(
      'build:buildStrongTower',
      './defense-line-icon.png',
      `${DEFENSE_LABEL.strongTower} (${STRONG_TOWER_COST})`,
      STRONG_TOWER_COST,
      canAct && !!prov && prov.money >= STRONG_TOWER_COST,
      game.ui.mode === 'buildStrongTower',
    );
    for (const r of [1, 2, 3, 4] as const) {
      html += topIconBtn(
        `build:buildHouse${r}`,
        `./house${r}-icon.png`,
        `${RECRUIT_LABEL[r]} (${HOUSE_COST[r]})`,
        HOUSE_COST[r],
        canAct && !!prov && prov.money >= HOUSE_COST[r],
        game.ui.mode === `buildHouse${r}`,
      );
    }
    html += `</div>`;

    html += `<div class="icon-rail unit-rail" aria-label="Войска">`;
    for (const r of [1, 2, 3, 4] as const) {
      const ready = canAct && !!prov && canRecruit(game, prov.hexes, r, prov.money);
      html += topIconBtn(
        `recruit:${r}`,
        UNIT_ICON[r],
        `${UNIT_LABEL[r]} (${UNIT_COST[r]})`,
        UNIT_COST[r],
        ready,
        false,
        'unit-icon',
      );
    }
    html += `</div>`;

    strip.innerHTML = html;
    strip.scrollLeft = scroll;
  }

  function updateSummonModal(game: Game): void {
    const modal = shell.querySelector('#summonModal') as HTMLElement;
    const title = shell.querySelector('#summonTitle')!;
    const body = shell.querySelector('#summonBody')!;
    const actions = shell.querySelector('#summonActions')!;

    const key = game.ui.selectedKey;
    const cell = key ? game.cells[key] : null;
    const show =
      !!cell &&
      game.ui.mode === 'house' &&
      isHouseBuilding(cell.building) &&
      cell.owner === game.currentPlayerId &&
      !game.winnerId;

    if (!show) {
      modal.hidden = true;
      return;
    }

    const rank = houseRankFromKind(cell!.building!)!;
    const prov = game.getProvince(key!);
    const human = hudLocalId == null ? game.currentPlayer().isHuman : game.currentPlayerId === hudLocalId;
    const name = RECRUIT_LABEL[rank];
    const unitName = UNIT_LABEL[rank];
    const cost = UNIT_COST[rank];

    modal.hidden = false;
    title.textContent = name;

    if (houseBuildTurnsLeft(cell) > 0) {
      body.innerHTML = `
        <p class="summon-unit">${name}</p>
        <p>Идёт строительство. Осталось ходов: <b>${houseBuildTurnsLeft(cell)}</b>.</p>
        <p class="hint">Вызывать юнитов можно после окончания стройки.</p>
      `;
      actions.innerHTML = `<button type="button" data-act="close-summon">Закрыть</button>`;
    } else if (cell!.training) {
      body.innerHTML = `
        <p class="summon-unit">${UNIT_LABEL[cell!.training.rank]}</p>
        <p>Идёт обучение. Осталось ходов: <b>${cell!.training.turnsLeft}</b>.</p>
        <p class="hint">Юнит появится на соседней свободной клетке.</p>
      `;
      actions.innerHTML = `<button type="button" data-act="close-summon">Закрыть</button>`;
    } else {
      body.innerHTML = `
        <p class="summon-unit">${unitName}</p>
        <div class="summon-stats">
          <div><span>Стоимость</span><b>${cost}🪙</b></div>
          <div><span>Время</span><b>${rank} ход(а)</b></div>
          <div><span>Монеты провинции</span><b>${prov?.money ?? 0}🪙</b></div>
        </div>
        <p class="hint">После оплаты юнит появится рядом со зданием через ${rank} ваш(их) ход(а).</p>
      `;
      const can = human && (prov?.money ?? 0) >= cost;
      actions.innerHTML = `
        <button type="button" class="primary" data-act="summon" ${can ? '' : 'disabled'}>
          Вызвать: ${unitName}
        </button>
        <button type="button" data-act="close-summon">Отмена</button>
      `;
    }
  }

  return {
    root,
    shell,
    panel,
    update,
    setVisible(visible: boolean) {
      shell.hidden = !visible;
    },
    on(h) {
      Object.assign(handlers, h);
    },
  };
}

function canRecruit(
  game: Game,
  hexes: string[],
  rank: UnitRank,
  money: number,
): boolean {
  if (money < UNIT_COST[rank]) return false;
  return hexes.some((key) => {
    const cell = game.cells[key];
    return (
      !!cell &&
      cell.owner === game.currentPlayerId &&
      !!cell.building &&
      houseRankFromKind(cell.building) === rank &&
      isHouseReady(cell) &&
      !cell.training
    );
  });
}

function statChip(kind: string, label: string, value: string, extra = ''): string {
  return `<div class="stat-chip" title="${label}">
    <span class="stat-ico stat-ico-${kind}" aria-hidden="true">${statSvg(kind)}</span>
    <b class="${extra}">${value}</b>
  </div>`;
}

function statSvg(kind: string): string {
  if (kind === 'coins') {
    return `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#f4d35e"/><circle cx="12" cy="12" r="5.2" fill="none" stroke="#b8860b" stroke-width="1.4"/><text x="12" y="15.2" text-anchor="middle" font-size="8" font-weight="700" fill="#6b4e00">$</text></svg>`;
  }
  if (kind === 'income') {
    return `<svg viewBox="0 0 24 24"><path d="M12 19V6" stroke="#8ce99a" stroke-width="2.2" stroke-linecap="round"/><path d="M7 11l5-5 5 5" fill="none" stroke="#8ce99a" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  if (kind === 'upkeep') {
    return `<svg viewBox="0 0 24 24"><path d="M12 5v13" stroke="#ff8787" stroke-width="2.2" stroke-linecap="round"/><path d="M7 13l5 5 5-5" fill="none" stroke="#ff8787" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  if (kind === 'net') {
    return `<svg viewBox="0 0 24 24"><path d="M5 12h14" stroke="#3dd6c3" stroke-width="2.2" stroke-linecap="round"/><path d="M12 6v12" stroke="#3dd6c3" stroke-width="2.2" stroke-linecap="round"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24"><polygon points="12,3.5 19.5,8 19.5,16 12,20.5 4.5,16 4.5,8" fill="none" stroke="#9db5b0" stroke-width="1.8"/></svg>`;
}

function topIconBtn(
  act: string,
  iconSrc: string,
  title: string,
  cost: number,
  enabled: boolean,
  active: boolean,
  extraClass = '',
): string {
  return `<button type="button" class="top-icon-btn ${extraClass} ${active ? 'active' : ''}" data-act="${act}" title="${title}" ${enabled ? '' : 'disabled'}>
    <img src="${iconSrc}" alt="" />
    <span>${cost}</span>
  </button>`;
}

interface HudHandlers {
  endTurn?: () => void;
  undo?: () => void;
  menu?: () => void;
  summon?: () => void;
  closeSummon?: () => void;
  build?: (mode: SelectionMode) => void;
  recruit?: (rank: UnitRank) => void;
  sendMoney?: (allyId: number, amount: number) => void;
  giftUnit?: (allyId: number) => void;
  toggleChat?: () => void;
  sendChat?: () => void;
}
