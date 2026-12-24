import { Capacitor } from '@capacitor/core';
import { ScreenOrientation } from '@capacitor/screen-orientation';

export type OrientationPreference = 'auto' | 'portrait' | 'landscape';

const ORIENTATION_KEY = 'distrikt.orientation.v1';

export function parseOrientationPreference(value: unknown): OrientationPreference {
  return value === 'portrait' || value === 'landscape' || value === 'auto' ? value : 'auto';
}

export function loadOrientationPreference(): OrientationPreference {
  try {
    return parseOrientationPreference(localStorage.getItem(ORIENTATION_KEY));
  } catch {
    return 'auto';
  }
}

export function saveOrientationPreference(pref: OrientationPreference): void {
  localStorage.setItem(ORIENTATION_KEY, pref);
}

export function currentViewportOrientation(): 'portrait' | 'landscape' {
  return window.innerHeight >= window.innerWidth ? 'portrait' : 'landscape';
}

export function applyOrientationLayout(): 'portrait' | 'landscape' {
  const orientation = currentViewportOrientation();
  document.documentElement.dataset.orientation = orientation;
  return orientation;
}

export async function applyOrientationPreference(
  pref = loadOrientationPreference(),
): Promise<OrientationPreference> {
  document.documentElement.dataset.orientationPref = pref;
  applyOrientationLayout();
  try {
    if (pref === 'auto') {
      if (Capacitor.isNativePlatform()) await ScreenOrientation.unlock();
      else {
        const orientation = screen.orientation as ScreenOrientation & { unlock?: () => void };
        orientation?.unlock?.();
      }
    } else if (Capacitor.isNativePlatform()) {
      await ScreenOrientation.lock({ orientation: pref });
    } else {
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (mode: 'portrait' | 'landscape') => Promise<void>;
      };
      if (orientation?.lock) await orientation.lock(pref);
    }
  } catch {
    /* Browser or WebView may refuse the lock; layout still follows the viewport. */
  }
  applyOrientationLayout();
  window.dispatchEvent(new Event('resize'));
  window.dispatchEvent(new Event('map-relayout'));
  return pref;
}

export function watchOrientationLayout(): void {
  const sync = () => {
    applyOrientationLayout();
  };
  window.addEventListener('resize', sync);
  window.addEventListener('orientationchange', sync);
  screen.orientation?.addEventListener?.('change', sync);
}
