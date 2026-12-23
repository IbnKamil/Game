import type { GameConfig, SavedMatchState } from './types';

const MATCH_KEY = 'distrikt.activeMatch.v1';

export interface SavedMatch {
  version: 1;
  config: GameConfig;
  state: SavedMatchState;
}

export function loadMatch(): SavedMatch | null {
  try {
    const raw = localStorage.getItem(MATCH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedMatch;
    if (parsed?.version !== 1 || !parsed.config || !parsed.state?.snapshot) return null;
    if (parsed.state.snapshot.winnerId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveMatch(config: GameConfig, state: SavedMatchState): void {
  if (state.snapshot.winnerId) {
    clearMatch();
    return;
  }
  const payload: SavedMatch = { version: 1, config, state };
  localStorage.setItem(MATCH_KEY, JSON.stringify(payload));
}

export function clearMatch(): void {
  localStorage.removeItem(MATCH_KEY);
}

export function hasSavedMatch(): boolean {
  return loadMatch() !== null;
}
