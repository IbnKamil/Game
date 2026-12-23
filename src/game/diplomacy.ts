import type { PlayerId } from './types';

export type DiplomacyKind = 'info' | 'offer' | 'reply';

export interface DiplomacyMessage {
  id: number;
  turn: number;
  from: PlayerId;
  to: PlayerId;
  text: string;
  kind: DiplomacyKind;
}

const MAX_TEXT = 280;
let messages: DiplomacyMessage[] = [];
let nextId = 1;

export function resetDiplomacy(saved?: DiplomacyMessage[]): void {
  messages = (saved ?? []).map((m) => ({ ...m, text: clip(m.text) }));
  nextId = messages.reduce((max, m) => Math.max(max, m.id), 0) + 1;
}

export function exportDiplomacy(): DiplomacyMessage[] {
  return messages.map((m) => ({ ...m }));
}

export function listDiplomacy(): DiplomacyMessage[] {
  return messages.map((m) => ({ ...m }));
}

export function addDiplomacyMessage(
  turn: number,
  from: PlayerId,
  to: PlayerId,
  text: string,
  kind: DiplomacyKind,
): DiplomacyMessage | null {
  const clean = clip(text);
  if (!clean || from === to) return null;
  const msg: DiplomacyMessage = { id: nextId++, turn, from, to, text: clean, kind };
  messages.push(msg);
  if (messages.length > 80) messages = messages.slice(-80);
  return msg;
}

export function messagesFor(playerId: PlayerId): DiplomacyMessage[] {
  return messages.filter((m) => m.from === playerId || m.to === playerId).map((m) => ({ ...m }));
}

function clip(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}
