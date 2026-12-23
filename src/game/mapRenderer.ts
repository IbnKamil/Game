import type { Game } from './Game';

/** Shared camera / draw API for 2D fallback and WebGL 3D. */
export interface MapRenderer {
  centerOnMap(game: Game): void;
  zoomAt(sx: number, sy: number, factor: number): void;
  panBy(dx: number, dy: number): void;
  screenToHex(sx: number, sy: number): { q: number; r: number };
  invalidateMapCache(): void;
  draw(game: Game): void;
  drawOverlay(game: Game, force?: boolean): void;
  resize(): void;
  /** 3D orbit; omitted on the 2D fallback. */
  orbitBy?(dx: number, dy: number): void;
  resetView?(game: Game): void;
  dispose?(): void;
}

export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl')
    );
  } catch {
    return false;
  }
}
