import type { MapRenderer } from './mapRenderer';
import { webglAvailable } from './mapRenderer';
import { Renderer } from './renderer';
import { Renderer3D } from './renderer3d';

export function createMapRenderer(viewport: HTMLElement): MapRenderer {
  if (webglAvailable()) {
    try {
      return new Renderer3D(viewport);
    } catch (err) {
      console.warn('WebGL renderer failed, falling back to 2D', err);
    }
  }
  const world = viewport.querySelector('#mapWorld') as HTMLElement | null;
  if (world) world.hidden = false;
  viewport.querySelector('#mapCanvas3d')?.remove();
  return new Renderer(viewport);
}
