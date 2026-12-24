import * as THREE from 'three';
import type { Game } from './Game';
import { HEX_DIRS } from './hex';
import {
  HEX_WORLD_SIZE,
  WATER_Y,
  hexToWorld,
  hexTopY,
  worldToHex,
} from './hex3d';
import type { MapRenderer } from './mapRenderer';
import {
  buildingSpriteUrl,
  forestSpriteUrl,
  guntruckSpriteUrl,
  unitSpriteUrl,
} from './sprites';
import { topoWithOwner } from './topo';
import { cellKey, type BuildingKind, type HexCell, type UnitRank } from './types';

const HEX_R = HEX_WORLD_SIZE * 0.98;
const MIN_DIST = 6;
const MAX_DIST = 320;
/** Polar angle from +Y: ~55° elevation, matching the planned camera tilt. */
const DEFAULT_PHI = 0.61;
const DEFAULT_THETA = 0.55;

/**
 * WebGL hex map: extruded terrain, water, lights, sprite props, raycast pick.
 */
export class Renderer3D implements MapRenderer {
  viewport: HTMLElement;
  canvas: HTMLCanvasElement;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();

  private terrain: THREE.InstancedMesh | null = null;
  private pickMesh: THREE.InstancedMesh | null = null;
  private highlightMesh: THREE.InstancedMesh | null = null;
  private borderLines: THREE.LineSegments | null = null;
  private water: THREE.Mesh | null = null;
  private props = new THREE.Group();
  private sun: THREE.DirectionalLight;

  private cells: HexCell[] = [];
  private cellIndex = new Map<string, number>();
  private dummy = new THREE.Object3D();
  private color = new THREE.Color();
  private ownerTint = new THREE.Color();
  private textures = new Map<string, THREE.Texture>();
  private propMaterials = new Map<string, THREE.MeshBasicMaterial>();
  private ringMaterials = new Map<string, THREE.MeshBasicMaterial>();
  private propGeometry = new THREE.PlaneGeometry(1, 1);
  private ringGeometry = new THREE.RingGeometry(0.22, 0.3, 16);
  private loader = new THREE.TextureLoader();

  private target = new THREE.Vector3();
  private theta = DEFAULT_THETA;
  private phi = DEFAULT_PHI;
  private distance = 28;
  private fitDistance = 28;
  private mapRadius = 12;

  private cacheRevision = -1;
  private cacheOwnerSig = '';
  private lastOverlayKey = '';
  private lastPropsKey = '';
  private cellsRef: Record<string, HexCell> | null = null;
  private raf = 0;
  private disposed = false;

  constructor(viewport: HTMLElement) {
    this.viewport = viewport;
    const world = viewport.querySelector('#mapWorld') as HTMLElement | null;
    if (world) world.hidden = true;
    viewport.querySelector('#mapCanvas3d')?.remove();

    this.canvas = document.createElement('canvas');
    this.canvas.id = 'mapCanvas3d';
    viewport.appendChild(this.canvas);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      alpha: false,
    });
    this.renderer.setPixelRatio(1);
    this.renderer.shadowMap.enabled = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x143542, 1);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x143542, 40, 160);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 2500);

    const hemi = new THREE.HemisphereLight(0xd7ecff, 0x3d4a32, 0.72);
    this.scene.add(hemi);
    this.sun = new THREE.DirectionalLight(0xfff1d0, 1.15);
    this.sun.position.set(18, 28, 12);
    this.sun.castShadow = false;
    this.sun.shadow.camera.near = 2;
    this.sun.shadow.camera.far = 120;
    this.sun.shadow.bias = -0.0008;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.scene.add(this.props);
    this.resize();
    this.applyCamera();
    this.requestRender();
  }

  resize(): void {
    const w = Math.max(1, this.viewport.clientWidth);
    const h = Math.max(1, this.viewport.clientHeight);
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  centerOnMap(game: Game): void {
    this.resize();
    this.syncCells(game);
    if (this.cells.length === 0) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const cell of this.cells) {
      const p = hexToWorld(cell.q, cell.r);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    this.target.set((minX + maxX) / 2, 0.4, (minZ + maxZ) / 2);
    const span = Math.max(maxX - minX, maxZ - minZ, 8);
    this.mapRadius = span * 0.55;
    const vFov = (this.camera.fov * Math.PI) / 180;
    const half = span * 0.62;
    const distV = half / Math.tan(vFov / 2);
    const distH = half / (Math.tan(vFov / 2) * Math.max(0.4, this.camera.aspect));
    this.fitDistance = Math.min(MAX_DIST, Math.max(MIN_DIST, Math.max(distV, distH) * 1.18));
    this.distance = this.fitDistance;
    this.theta = DEFAULT_THETA;
    this.phi = DEFAULT_PHI;
    this.updateShadowFrustum();
    this.applyCamera();
  }

  resetView(game: Game): void {
    this.centerOnMap(game);
  }

  zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.groundPoint(sx, sy);
    this.distance = Math.min(MAX_DIST, Math.max(MIN_DIST, this.distance / factor));
    this.applyCamera();
    if (!before) return;
    const after = this.groundPoint(sx, sy);
    if (!after) return;
    this.target.x += before.x - after.x;
    this.target.z += before.z - after.z;
    this.applyCamera();
  }

  panBy(dx: number, dy: number): void {
    const panScale = this.distance * 0.0018;
    const right = new THREE.Vector3();
    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    right.crossVectors(forward, this.camera.up).normalize();
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
    else forward.normalize();
    this.target.addScaledVector(right, -dx * panScale);
    this.target.addScaledVector(forward, dy * panScale);
    this.applyCamera();
  }

  orbitBy(dx: number, dy: number): void {
    this.theta -= dx * 0.0055;
    this.phi = Math.min(1.28, Math.max(0.38, this.phi + dy * 0.0045));
    this.applyCamera();
  }

  screenToHex(sx: number, sy: number): { q: number; r: number } {
    const hit = this.pick(sx, sy);
    if (hit) return hit;
    const ground = this.groundPoint(sx, sy);
    if (!ground) return { q: 9999, r: 9999 };
    return worldToHex(ground.x, ground.z);
  }

  invalidateMapCache(): void {
    this.cacheRevision = -1;
    this.lastOverlayKey = '';
    this.lastPropsKey = '';
  }

  draw(game: Game): void {
    this.ensureTerrain(game);
    this.drawOverlay(game, true);
  }

  drawOverlay(game: Game, force = false): void {
    this.ensureTerrain(game);
    const key = overlayStateKey(game);
    if (!force && key === this.lastOverlayKey) return;
    this.lastOverlayKey = key;
    this.rebuildHighlights(game);
    const propsKey = `${game.terrainRevision}|${game.unitsRevision}|${this.cacheOwnerSig}|${this.cells.length}`;
    if (propsKey !== this.lastPropsKey) {
      this.lastPropsKey = propsKey;
      this.rebuildProps(game);
    }
    this.requestRender();
  }

  dispose(): void {
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.clearProps();
    this.disposeMesh(this.terrain);
    this.disposeMesh(this.pickMesh);
    this.disposeMesh(this.highlightMesh);
    if (this.borderLines) {
      this.scene.remove(this.borderLines);
      this.borderLines.geometry.dispose();
      (this.borderLines.material as THREE.Material).dispose();
    }
    if (this.water) {
      this.scene.remove(this.water);
      this.water.geometry.dispose();
      (this.water.material as THREE.Material).dispose();
    }
    for (const tex of this.textures.values()) tex.dispose();
    this.textures.clear();
    for (const mat of this.propMaterials.values()) mat.dispose();
    this.propMaterials.clear();
    for (const mat of this.ringMaterials.values()) mat.dispose();
    this.ringMaterials.clear();
    this.propGeometry.dispose();
    this.ringGeometry.dispose();
    this.renderer.dispose();
    this.canvas.remove();
    const world = this.viewport.querySelector('#mapWorld') as HTMLElement | null;
    if (world) world.hidden = false;
  }

  private requestRender(): void {
    if (this.disposed || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.disposed) return;
      this.renderer.render(this.scene, this.camera);
    });
  }

  private applyCamera(): void {
    const sinPhi = Math.sin(this.phi);
    this.camera.position.set(
      this.target.x + this.distance * sinPhi * Math.sin(this.theta),
      this.target.y + this.distance * Math.cos(this.phi),
      this.target.z + this.distance * sinPhi * Math.cos(this.theta),
    );
    this.camera.lookAt(this.target);
    this.sun.target.position.copy(this.target);
    this.sun.position.set(this.target.x + 18, 28, this.target.z + 12);
    this.requestRender();
  }

  private updateShadowFrustum(): void {
    const r = Math.max(16, this.mapRadius + 8);
    const cam = this.sun.shadow.camera;
    cam.left = -r;
    cam.right = r;
    cam.top = r;
    cam.bottom = -r;
    cam.near = 2;
    cam.far = Math.max(140, this.mapRadius * 8);
    cam.updateProjectionMatrix();
    const cells = this.cells.length;
    const size = cells > 2500 ? 1024 : 2048;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  }

  private syncCells(game: Game): void {
    if (this.cellsRef === game.cells && this.cells.length === Object.keys(game.cells).length) {
      return;
    }
    this.cellsRef = game.cells;
    this.cells = Object.values(game.cells);
    this.cellIndex.clear();
    for (let i = 0; i < this.cells.length; i++) {
      const c = this.cells[i]!;
      this.cellIndex.set(cellKey(c.q, c.r), i);
    }
    this.cacheRevision = -1;
  }

  private ensureTerrain(game: Game): void {
    this.syncCells(game);
    let ownerSig = '';
    for (const p of game.players) ownerSig += `${p.id}:${p.color};`;
    if (
      this.cacheRevision === game.terrainRevision &&
      ownerSig === this.cacheOwnerSig &&
      this.terrain
    ) {
      return;
    }
    this.cacheOwnerSig = ownerSig;
    this.rebuildTerrain(game);
    this.cacheRevision = game.terrainRevision;
    this.lastOverlayKey = '';
    this.lastPropsKey = '';
  }

  private rebuildTerrain(game: Game): void {
    const n = this.cells.length;
    if (n === 0) return;

    this.disposeMesh(this.terrain);
    this.disposeMesh(this.pickMesh);
    this.disposeMesh(this.highlightMesh);
    if (this.borderLines) {
      this.scene.remove(this.borderLines);
      this.borderLines.geometry.dispose();
      (this.borderLines.material as THREE.Material).dispose();
      this.borderLines = null;
    }

    const prism = new THREE.CylinderGeometry(HEX_R, HEX_R, 1, 6, 1, false, Math.PI / 2);
    prism.translate(0, 0.5, 0);
    const mat = new THREE.MeshLambertMaterial({
      flatShading: true,
    });
    this.terrain = new THREE.InstancedMesh(prism, mat, n);
    this.terrain.castShadow = false;
    this.terrain.receiveShadow = false;
    this.terrain.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const pickGeo = new THREE.CylinderGeometry(HEX_R, HEX_R, 0.04, 6, 1, false, Math.PI / 2);
    const pickMat = new THREE.MeshBasicMaterial({ visible: false });
    this.pickMesh = new THREE.InstancedMesh(pickGeo, pickMat, n);

    const hiGeo = new THREE.CylinderGeometry(HEX_R * 0.92, HEX_R * 0.92, 0.05, 6, 1, false, Math.PI / 2);
    const hiMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.highlightMesh = new THREE.InstancedMesh(hiGeo, hiMat, n);
    this.highlightMesh.count = 0;
    this.pickMesh.frustumCulled = false;
    this.terrain.frustumCulled = false;
    this.highlightMesh.frustumCulled = false;

    const ownerColors = new Map<number, string>();
    for (const p of game.players) ownerColors.set(p.id, p.color);

    for (let i = 0; i < n; i++) {
      const cell = this.cells[i]!;
      const { x, z } = hexToWorld(cell.q, cell.r);
      const h = hexTopY(cell.elevation ?? 0.45);
      this.dummy.position.set(x, 0, z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, h, 1);
      this.dummy.updateMatrix();
      this.terrain.setMatrixAt(i, this.dummy.matrix);

      this.dummy.position.set(x, h + 0.01, z);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.pickMesh.setMatrixAt(i, this.dummy.matrix);

      const ownerCol = cell.owner === 0 ? null : (ownerColors.get(cell.owner) ?? null);
      const fill = topoWithOwner(cell.elevation ?? 0.45, ownerCol, cell.owner !== 0);
      this.color.set(fill);
      if (cell.owner !== 0 && ownerCol) {
        this.ownerTint.set(ownerCol);
        this.color.lerp(this.ownerTint, 0.22);
      }
      this.terrain.setColorAt(i, this.color);
    }
    this.terrain.instanceMatrix.needsUpdate = true;
    if (this.terrain.instanceColor) this.terrain.instanceColor.needsUpdate = true;
    this.pickMesh.instanceMatrix.needsUpdate = true;
    this.pickMesh.computeBoundingSphere();
    this.terrain.computeBoundingSphere();

    this.scene.add(this.terrain);
    this.scene.add(this.pickMesh);
    this.scene.add(this.highlightMesh);

    this.rebuildBorders(game);
    this.ensureWater();
    this.updateShadowFrustum();
  }

  private rebuildBorders(game: Game): void {
    const positions: number[] = [];
    const colors: number[] = [];
    const pushEdge = (
      x: number,
      z: number,
      y: number,
      i0: number,
      i1: number,
      rgb: [number, number, number],
    ) => {
      const a0 = (Math.PI / 180) * (60 * i0);
      const a1 = (Math.PI / 180) * (60 * i1);
      positions.push(
        x + HEX_R * Math.cos(a0),
        y,
        z + HEX_R * Math.sin(a0),
        x + HEX_R * Math.cos(a1),
        y,
        z + HEX_R * Math.sin(a1),
      );
      colors.push(rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2]);
    };

    for (const cell of this.cells) {
      const { x, z } = hexToWorld(cell.q, cell.r);
      const y = hexTopY(cell.elevation ?? 0.45) + 0.03;
      for (let d = 0; d < 6; d++) {
        const dir = HEX_DIRS[d]!;
        const nk = cellKey(cell.q + dir.q, cell.r + dir.r);
        const nc = game.cells[nk];
        if (!nc) {
          pushEdge(x, z, y, d, (d + 1) % 6, [0.08, 0.16, 0.18]);
          continue;
        }
        if (nc.owner === cell.owner) continue;
        if (cell.owner > nc.owner) continue;
        const coast = cell.owner === 0 || nc.owner === 0;
        pushEdge(x, z, y, d, (d + 1) % 6, coast ? [0.85, 0.9, 0.88] : [1, 1, 1]);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.7 });
    this.borderLines = new THREE.LineSegments(geo, mat);
    this.scene.add(this.borderLines);
  }

  private ensureWater(): void {
    if (this.water) {
      this.scene.remove(this.water);
      this.water.geometry.dispose();
      (this.water.material as THREE.Material).dispose();
    }
    const size = Math.max(480, this.mapRadius * 28);
    const geo = new THREE.CircleGeometry(size, 72);
    const mat = new THREE.MeshLambertMaterial({
      color: 0x1b6f86,
      transparent: true,
      opacity: 0.82,
    });
    this.water = new THREE.Mesh(geo, mat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(this.target.x, WATER_Y, this.target.z);
    this.water.receiveShadow = false;
    this.scene.add(this.water);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = Math.max(36, this.mapRadius * 2.4);
      this.scene.fog.far = Math.max(140, this.mapRadius * 9);
    }
  }

  private rebuildHighlights(game: Game): void {
    if (!this.highlightMesh) return;
    const keys: { key: string; color: string }[] = [];
    if (game.ui.mode === 'unit' && game.ui.selectedKey) {
      for (const k of game.moveTargets(game.ui.selectedKey)) keys.push({ key: k, color: '#ffd43b' });
    } else if (game.ui.mode.startsWith('build')) {
      for (const k of game.buildTargets(game.ui.mode)) keys.push({ key: k, color: '#69db7c' });
    }
    if (game.ui.hoverKey) keys.push({ key: game.ui.hoverKey, color: '#a5d8ff' });
    if (game.ui.selectedKey) keys.push({ key: game.ui.selectedKey, color: '#fff6c2' });

    let n = 0;
    for (const item of keys) {
      const idx = this.cellIndex.get(item.key);
      if (idx === undefined) continue;
      const cell = this.cells[idx]!;
      const { x, z } = hexToWorld(cell.q, cell.r);
      const y = hexTopY(cell.elevation ?? 0.45) + 0.04;
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.highlightMesh.setMatrixAt(n, this.dummy.matrix);
      this.color.set(item.color);
      this.highlightMesh.setColorAt(n, this.color);
      n += 1;
    }
    this.highlightMesh.count = n;
    this.highlightMesh.instanceMatrix.needsUpdate = true;
    if (this.highlightMesh.instanceColor) this.highlightMesh.instanceColor.needsUpdate = true;
  }

  private rebuildProps(game: Game): void {
    this.clearProps();
    const ownerColors = new Map<number, string>();
    for (const p of game.players) ownerColors.set(p.id, p.color);
    const batches = new Map<string, PropInstance[]>();
    const addProp = (url: string, x: number, y: number, z: number, scale: number, opacity = 1) => {
      const list = batches.get(url);
      const item = { x, y, z, scale, opacity };
      if (list) list.push(item);
      else batches.set(url, [item]);
    };

    for (const cell of this.cells) {
      const { x, z } = hexToWorld(cell.q, cell.r);
      const y = hexTopY(cell.elevation ?? 0.45);

      if (cell.tree) {
        const groves: Array<[number, number, number]> = [
          [0.02, 0.04, 0.72],
          [0.3, 0.16, 0.5],
          [-0.26, 0.18, 0.48],
        ];
        for (const [ox, oz, scale] of groves) {
          addProp(forestSpriteUrl(), x + ox, y + scale * 0.42, z + oz, scale);
        }
      }
      if (cell.building) {
        const size = buildingScale(cell.building);
        addProp(buildingSpriteUrl(cell.building), x, y + size * 0.42, z, size);
        const badgeTurns = cell.training?.turnsLeft ?? ((cell.buildTurnsLeft ?? 0) > 0 ? cell.buildTurnsLeft : 0);
        if (badgeTurns > 0) {
          const badge = this.makeTextSprite(String(badgeTurns));
          badge.position.set(x + 0.38, y + size * 0.85, z);
          this.props.add(badge);
        }
      }
      if (cell.unit) {
        const team = ownerColors.get(cell.unit.owner) ?? '#212529';
        const rank = cell.unit.rank as UnitRank;
        const uy = cell.building ? y + 0.72 : y + 0.48;
        const opacity = cell.unit.moved ? 0.55 : 1;
        if (rank === 3) {
          addProp(guntruckSpriteUrl(), x + 0.18, uy - 0.06, z + 0.12, 0.7, opacity);
        }
        const unitScale = rank === 4 ? 0.95 : 0.72;
        addProp(unitSpriteUrl(rank), x, uy, z, unitScale, opacity);

        const ring = new THREE.Mesh(this.ringGeometry, this.ringMaterial(team));
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(x, y + 0.035, z);
        this.props.add(ring);

        const count = cell.unit.count ?? 1;
        if (count > 1) {
          const badge = this.makeTextSprite(`×${count}`);
          badge.position.set(x + 0.32, uy + 0.38, z);
          this.props.add(badge);
        }
      }
    }

    for (const [url, items] of batches) this.props.add(this.makePropBatch(url, items));
  }

  private makePropBatch(url: string, items: PropInstance[]): THREE.InstancedMesh {
    const geometry = this.propGeometry.clone();
    const opacity = new Float32Array(items.length);
    const mesh = new THREE.InstancedMesh(geometry, this.propMaterial(url), items.length);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      this.dummy.position.set(item.x, item.y, item.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(item.scale, item.scale, 1);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      opacity[i] = item.opacity;
    }
    geometry.setAttribute('aOpacity', new THREE.InstancedBufferAttribute(opacity, 1));
    mesh.instanceMatrix.needsUpdate = true;
    return mesh;
  }

  private propMaterial(url: string): THREE.MeshBasicMaterial {
    const hit = this.propMaterials.get(url);
    if (hit) return hit;
    const mat = new THREE.MeshBasicMaterial({
      map: this.texture(url),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      alphaTest: 0.08,
    });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aOpacity;
          varying float vOpacity;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vOpacity = aOpacity;`,
        )
        .replace(
          '#include <project_vertex>',
          `vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float sx = length(instanceMatrix[0].xyz);
          float sy = length(instanceMatrix[1].xyz);
          mvPosition.xy += transformed.xy * vec2(sx, sy);
          gl_Position = projectionMatrix * mvPosition;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vOpacity;`,
        )
        .replace(
          '#include <opaque_fragment>',
          `diffuseColor.a *= vOpacity;
          #include <opaque_fragment>`,
        );
    };
    mat.customProgramCacheKey = () => 'distrikt-prop-billboard';
    this.propMaterials.set(url, mat);
    return mat;
  }

  private ringMaterial(color: string): THREE.MeshBasicMaterial {
    const hit = this.ringMaterials.get(color);
    if (hit) return hit;
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    this.ringMaterials.set(color, mat);
    return mat;
  }

  private makeTextSprite(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 64);
    ctx.fillStyle = 'rgba(8,16,20,0.72)';
    ctx.roundRect(8, 10, 112, 44, 10);
    ctx.fill();
    ctx.fillStyle = '#fff6c2';
    ctx.font = 'bold 32px Outfit, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 64, 34);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const spr = new THREE.Sprite(mat);
    spr.scale.set(0.55, 0.28, 1);
    spr.userData.ephemeral = tex;
    return spr;
  }

  private texture(url: string): THREE.Texture {
    const hit = this.textures.get(url);
    if (hit) return hit;
    const tex = this.loader.load(url, (loaded) => {
      const img = loaded.image as HTMLImageElement | undefined;
      if (!img || !img.width) return;
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const px = data.data;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i]! < 18 && px[i + 1]! < 18 && px[i + 2]! < 18) px[i + 3] = 0;
      }
      ctx.putImageData(data, 0, 0);
      loaded.image = canvas as unknown as HTMLImageElement;
      loaded.needsUpdate = true;
      this.requestRender();
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.textures.set(url, tex);
    return tex;
  }

  private pick(sx: number, sy: number): { q: number; r: number } | null {
    if (!this.pickMesh) return null;
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((sx) / rect.width) * 2 - 1;
    this.pointer.y = -((sy) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObject(this.pickMesh, false);
    const id = hits[0]?.instanceId;
    if (id === undefined) return null;
    const cell = this.cells[id];
    return cell ? { q: cell.q, r: cell.r } : null;
  }

  private groundPoint(sx: number, sy: number): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = (sx / rect.width) * 2 - 1;
    this.pointer.y = -(sy / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const out = new THREE.Vector3();
    const ok = this.raycaster.ray.intersectPlane(plane, out);
    return ok ? out : null;
  }

  private clearProps(): void {
    for (const child of [...this.props.children]) {
      this.props.remove(child);
      if (child instanceof THREE.InstancedMesh) {
        child.geometry.dispose();
      } else if (child instanceof THREE.Sprite) {
        const map = child.material.map;
        if (child.userData.ephemeral && map) map.dispose();
        child.material.dispose();
      }
    }
  }

  private disposeMesh(mesh: THREE.InstancedMesh | null): void {
    if (!mesh) return;
    this.scene.remove(mesh);
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  }
}

function overlayStateKey(game: Game): string {
  return `${game.ui.mode}|${game.ui.selectedKey}|${game.ui.hoverKey}|${game.terrainRevision}|${game.unitsRevision}`;
}

interface PropInstance {
  x: number;
  y: number;
  z: number;
  scale: number;
  opacity: number;
}

function buildingScale(kind: BuildingKind): number {
  if (kind === 'castle') return 1.15;
  if (kind === 'farm') return 0.95;
  if (kind === 'tower' || kind === 'strongTower') return 1.05;
  return 1.0;
}
