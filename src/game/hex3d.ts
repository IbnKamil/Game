import { hexToPixel, pixelToHex } from './hex';

/** Circumradius of a hex in world units (flat-top). */
export const HEX_WORLD_SIZE = 1;

/** Minimum prism height so coasts still read as land above water. */
export const HEX_BASE_HEIGHT = 0.22;

/** Extra height from elevation in [0, 1]. */
export const HEX_ELEV_SCALE = 1.18;

/** Water surface sits just below the lowest land. */
export const WATER_Y = 0.04;

export function hexToWorld(
  q: number,
  r: number,
  size = HEX_WORLD_SIZE,
): { x: number; z: number } {
  const p = hexToPixel(q, r, size);
  return { x: p.x, z: p.y };
}

export function worldToHex(
  x: number,
  z: number,
  size = HEX_WORLD_SIZE,
): { q: number; r: number } {
  return pixelToHex(x, z, size);
}

export function hexTopY(elevation: number): number {
  const e = Number.isFinite(elevation) ? Math.max(0, Math.min(1, elevation)) : 0.45;
  return HEX_BASE_HEIGHT + e * HEX_ELEV_SCALE;
}
