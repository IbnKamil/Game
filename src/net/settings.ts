import { DEFAULT_SERVER_URL } from './protocol';

const KEY = 'distrikt.onlineServer.v1';
const SESSION_KEY = 'distrikt.onlineSession.v1';

export interface OnlineSessionSave {
  url: string;
  token: string;
  name: string;
}

export function loadServerUrl(): string {
  try {
    return localStorage.getItem(KEY)?.trim() || DEFAULT_SERVER_URL;
  } catch {
    return DEFAULT_SERVER_URL;
  }
}

export function saveServerUrl(url: string): void {
  localStorage.setItem(KEY, url.trim() || DEFAULT_SERVER_URL);
}

export function loadOnlineSession(): OnlineSessionSave | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OnlineSessionSave>;
    if (!parsed.url || !parsed.token) return null;
    return { url: parsed.url, token: parsed.token, name: parsed.name ?? '' };
  } catch {
    return null;
  }
}

export function saveOnlineSession(session: OnlineSessionSave): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearOnlineSession(): void {
  localStorage.removeItem(SESSION_KEY);
}
