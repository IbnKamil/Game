import { Capacitor } from '@capacitor/core';

export type UiPlatform = 'android' | 'pc';
export type PlatformPreference = 'auto' | UiPlatform;

const PLATFORM_KEY = 'distrikt.uiPlatform.v1';

export function loadPlatformPreference(): PlatformPreference {
  try {
    const raw = localStorage.getItem(PLATFORM_KEY);
    if (raw === 'android' || raw === 'pc' || raw === 'auto') return raw;
  } catch {
    /* ignore */
  }
  return 'auto';
}

export function savePlatformPreference(pref: PlatformPreference): void {
  localStorage.setItem(PLATFORM_KEY, pref);
}

export function resolvePlatform(pref = loadPlatformPreference()): UiPlatform {
  if (pref === 'android' || pref === 'pc') return pref;
  if (Capacitor.isNativePlatform()) return 'android';
  const coarse = window.matchMedia?.('(pointer: coarse)').matches;
  const narrow = Math.min(window.innerWidth, window.innerHeight) <= 500;
  return coarse || narrow ? 'android' : 'pc';
}

export function applyPlatform(platform = resolvePlatform()): UiPlatform {
  document.documentElement.dataset.platform = platform;
  return platform;
}
