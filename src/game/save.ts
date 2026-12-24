import type { DiplomacyMessage } from './diplomacy';
import type { GameConfig, SavedMatchState } from './types';

const MATCH_KEY = 'distrikt.activeMatch.v1';

/** Saves written after equal starting land. Older matches keep the previous random start. */
export const MATCH_RULES = 'equal-start-v1';

export interface SavedMatch {
  version: 1 | 2 | 3;
  rules?: string;
  config: GameConfig;
  state: SavedMatchState;
  diplomacy?: DiplomacyMessage[];
}

export function savedMatchUsesCurrentRules(saved: SavedMatch | null): boolean {
  return !!saved && saved.version === 3 && saved.rules === MATCH_RULES;
}

export function loadMatch(): SavedMatch | null {
  try {
    const raw = localStorage.getItem(MATCH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedMatch;
    if (
      (parsed?.version !== 1 && parsed?.version !== 2 && parsed?.version !== 3) ||
      !parsed.config ||
      !parsed.state?.snapshot
    ) {
      return null;
    }
    if (parsed.state.snapshot.winnerId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveMatch(
  config: GameConfig,
  state: SavedMatchState,
  diplomacy: DiplomacyMessage[] = [],
): void {
  if (state.snapshot.winnerId) {
    clearMatch();
    return;
  }
  const payload: SavedMatch = { version: 3, rules: MATCH_RULES, config, state, diplomacy };
  localStorage.setItem(MATCH_KEY, JSON.stringify(payload));
}

export function clearMatch(): void {
  localStorage.removeItem(MATCH_KEY);
}

export function hasSavedMatch(): boolean {
  return loadMatch() !== null;
}
