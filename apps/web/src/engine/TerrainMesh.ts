import * as THREE from 'three';
import {
  RESOURCE_KINDS,
  type PublicStructureSummary,
  type ResourceKind,
  type ResourceNode,
  type TerrainSummary,
} from '@world/shared';
import { disposeMaterial, disposeObject3D } from './dispose.js';
import { buildPaintedTerrainTextures, type MedievalTexturePack } from './MedievalTextures.js';
import {
  buildTerrainHeightSampler,
  fordTileKey,
  sampleTerrainHeight,
  type TerrainHeightSampler,
} from './terrainMath.js';

interface ResourcePartBatch {
  mesh: THREE.InstancedMesh;
  localOffsetX?: number;
  localOffsetY: number;
  localOffsetZ?: number;
  baseScale: number;
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
  rotX?: number;
  rotZ?: number;
}

interface ResourceKindGroup {
  kind: ResourceKind;
  ids: string[];
  idToIndex: Map<string, number>;
  nodes: ResourceNode[];
  batches: ResourcePartBatch[];
}

interface FloatingBarge {
  group: THREE.Group;
  baseY: number;
  phase: number;
}

const WATER_LEVEL_Y = -0.15;

function deterministicHash(a: number, b: number, seed: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const MEDIEVAL_WATER_VERTEX = /* glsl */ `
  uniform float uTime;
  varying vec2 vWorldPos;
  varying float vWave;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    float w = sin(wp.x * 0.48 + uTime * 1.65) * 0.022 + cos(wp.z * 0.56 - uTime * 1.35) * 0.018;
    wp.y += w;
    vWorldPos = wp.xz;
    vWave = w;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const MEDIEVAL_WATER_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uShallowColor;
  uniform vec3 uMidColor;
  uniform vec3 uDeepColor;
  uniform vec3 uSunColor;
  uniform float uNightMix;
  uniform float uHalfExtent;
  varying vec2 vWorldPos;
  varying float vWave;

  void main() {
    // Distance outside continent coastline determines deep-sea vs shallow cove/river color
    float coastDist = max(abs(vWorldPos.x), abs(vWorldPos.y)) - (uHalfExtent - 6.0);
    float seaMix = smoothstep(0.0, 26.0, coastDist);

    // Multi-directional analytical wave interference for realistic Anno 1800 water sheen
    float w1 = sin(vWorldPos.x * 1.25 + vWorldPos.y * 0.65 + uTime * 1.85);
    float w2 = cos(vWorldPos.x * 0.78 - vWorldPos.y * 1.38 - uTime * 1.45);
    float w3 = sin((vWorldPos.x - vWorldPos.y) * 2.05 + uTime * 2.25);
    float ripple = (w1 * 0.42 + w2 * 0.38 + w3 * 0.2) * 0.5 + 0.5;

    vec3 riverCol = mix(uMidColor, uShallowColor, smoothstep(0.24, 0.84, ripple));
    vec3 oceanCol = mix(uDeepColor, uMidColor, smoothstep(0.2, 0.85, ripple) * 0.55);
    vec3 baseCol = mix(riverCol, oceanCol, seaMix);

    // Subtle sunlit specular glints & flowing current foam ribbons
    float glint = smoothstep(0.76, 0.96, ripple + vWave * 3.4);
    float foam = smoothstep(0.87, 0.98, abs(w1 * w2)) * (1.0 - seaMix * 0.65);
    vec3 specTint = mix(uSunColor, vec3(0.72, 0.88, 1.0), uNightMix);
    vec3 col = baseCol + specTint * glint * mix(0.46, 0.28, uNightMix) + vec3(0.92, 0.96, 0.98) * foam * 0.22;
    col *= mix(1.0, 0.56, uNightMix);

    float alpha = mix(0.86, 0.96, seaMix);
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Medieval Grand Strategy Landscape Renderer (Anno 1800 / Manor Lords / Civilization inspired):
 * - Smoothly contoured peninsula with 1024x1024 painted PBR diffuse + bump terrain texture
 *   (sunlit meadows, mossy woods, stone cliffs, cobblestone plazas & medieval dirt roads)
 * - Unified shimmering river & coastal sea shader with depth gradient and specular glints
 * - Continuous sculpted alpine mountain range horizon (zero raw pyramid cones)
 * - Vaulted cut-stone medieval arch bridges across every river ford + timber harbor quay & barges
 * - Naturalistic multi-tiered spruce pines, autumn-tinted oaks, mossy boulders, river reeds & wildlife
 */
export class TerrainMesh {
  readonly group = new THREE.Group();

  private sampler: TerrainHeightSampler | null = null;
  private terrainData: TerrainSummary | null = null;

  private terrainMesh: THREE.Mesh | null = null;
  private terrainMap: THREE.CanvasTexture | null = null;
  private terrainBump: THREE.CanvasTexture | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private waterShaderMat: THREE.ShaderMaterial | null = null;
  private horizonMesh: THREE.Mesh | null = null;
  private landmarksGroup: THREE.Group | null = null;
  private barges: FloatingBarge[] = [];
  private ambientMeshes: THREE.InstancedMesh[] = [];
  private resourceGroups = new Map<ResourceKind, ResourceKindGroup>();
  private resourceLookup = new Map<string, { kind: ResourceKind; index: number }>();

  private lastPaintedStructureSig = '';
  private readonly dummy = new THREE.Object3D();
  private elapsed = 0;

  constructor() {
    this.group.name = 'TerrainRoot';
  }

  getSampler(): TerrainHeightSampler | null {
    return this.sampler;
  }

  sampleHeight(x: number, z: number): number {
    return sampleTerrainHeight(this.sampler, x, z);
  }

  private softwareMode = false;

  build(
    terrain: TerrainSummary,
    resources: Iterable<ResourceNode>,
    structures: Iterable<PublicStructureSummary>,
    texPack: MedievalTexturePack,
    softwareMode = false,
  ): void {
    this.clear();
    this.terrainData = terrain;
    this.softwareMode = softwareMode;
    this.sampler = buildTerrainHeightSampler(terrain);

    const resourceTileSet = new Set<string>();
    const resourceList: ResourceNode[] = [];
    for (const node of resources) {
      resourceTileSet.add(`${node.gx},${node.gz}`);
      resourceList.push(node);
    }

    const structureList = Array.from(structures);
    this.lastPaintedStructureSig = this.computeStructureSig(structureList);

    this.buildTerrainSurface(terrain, this.sampler, structureList);
    this.buildUnifiedWater(terrain);
    this.buildAlpineHorizon(terrain);
    this.buildMedievalLandmarks(terrain, this.sampler, structureList, texPack);
    this.buildResources(resourceList, texPack);
    this.buildAmbientFlora(terrain, this.sampler, resourceTileSet, structureList);
  }

  /**
   * Repaints cobblestone plazas & medieval roads when new civic buildings are erected.
   */
  syncStructureRoads(structures: Iterable<PublicStructureSummary>): void {
    if (!this.terrainData || !this.sampler || !this.terrainMesh) return;
    const list = Array.from(structures);
    const sig = this.computeStructureSig(list);
    if (sig === this.lastPaintedStructureSig) return;
    this.lastPaintedStructureSig = sig;

    const { map, bumpMap } = buildPaintedTerrainTextures(this.terrainData, this.sampler, list);
    const mat = this.terrainMesh.material;
    if (mat instanceof THREE.MeshLambertMaterial) {
      const oldMap = this.terrainMap;
      const oldBump = this.terrainBump;
      mat.map = map;
      mat.bumpMap = this.softwareMode ? null : bumpMap;
      mat.needsUpdate = true;
      this.terrainMap = map;
      this.terrainBump = bumpMap;
      oldMap?.dispose();
      oldBump?.dispose();
    } else {
      map.dispose();
      bumpMap.dispose();
    }
  }

  updateResourceAmounts(deltas: ReadonlyArray<{ id: string; amount: number }>): void {
    for (const delta of deltas) {
      const ref = this.resourceLookup.get(delta.id);
      if (!ref) continue;
      const group = this.resourceGroups.get(ref.kind);
      if (!group) continue;
      const node = group.nodes[ref.index];
      if (!node) continue;
      node.amount = delta.amount;
      this.writeResourceInstanceMatrix(group, ref.index);
    }
  }

  update(dt: number, nightMix = 0): void {
    this.elapsed += dt;
    if (this.waterShaderMat) {
      const timeUniform = this.waterShaderMat.uniforms['uTime'];
      const nightUniform = this.waterShaderMat.uniforms['uNightMix'];
      if (timeUniform) timeUniform.value = this.elapsed;
      if (nightUniform) nightUniform.value = nightMix;
    }

    // Gentle bobbing on moored medieval river barges
    for (const barge of this.barges) {
      barge.group.position.y = barge.baseY + Math.sin(this.elapsed * 1.45 + barge.phase) * 0.035;
      barge.group.rotation.z = Math.sin(this.elapsed * 1.15 + barge.phase) * 0.025;
      barge.group.rotation.x = Math.cos(this.elapsed * 0.9 + barge.phase) * 0.015;
    }

    const gameGroup = this.resourceGroups.get('wild_game');
    if (gameGroup) {
      for (let i = 0; i < gameGroup.nodes.length; i += 1) {
        const node = gameGroup.nodes[i];
        if (!node || node.amount <= 0) continue;
        this.writeResourceInstanceMatrix(gameGroup, i, this.elapsed);
      }
    }
  }

  dispose(): void {
    this.clear();
  }

  private computeStructureSig(structures: readonly PublicStructureSummary[]): string {
    return structures
      .map((s) => `${s.id}:${s.gx},${s.gz}`)
      .sort()
      .join('|');
  }

  private clear(): void {
    if (this.terrainMesh) {
      this.terrainMesh.geometry.dispose();
      disposeMaterial(this.terrainMesh.material);
      this.group.remove(this.terrainMesh);
      this.terrainMesh = null;
    }
    if (this.terrainMap) {
      this.terrainMap.dispose();
      this.terrainMap = null;
    }
    if (this.terrainBump) {
      this.terrainBump.dispose();
      this.terrainBump = null;
    }
    if (this.waterMesh) {
      this.waterMesh.geometry.dispose();
      disposeMaterial(this.waterMesh.material);
      this.group.remove(this.waterMesh);
      this.waterMesh = null;
      this.waterShaderMat = null;
    }
    if (this.horizonMesh) {
      this.horizonMesh.geometry.dispose();
      disposeMaterial(this.horizonMesh.material);
      this.group.remove(this.horizonMesh);
      this.horizonMesh = null;
    }
    if (this.landmarksGroup) {
      disposeObject3D(this.landmarksGroup);
      this.group.remove(this.landmarksGroup);
      this.landmarksGroup = null;
    }
    this.barges = [];

    for (const mesh of this.ambientMeshes) {
      mesh.dispose();
      mesh.geometry.dispose();
      disposeMaterial(mesh.material);
      this.group.remove(mesh);
    }
    this.ambientMeshes = [];

    for (const rGroup of this.resourceGroups.values()) {
      for (const batch of rGroup.batches) {
        batch.mesh.dispose();
        batch.mesh.geometry.dispose();
        disposeMaterial(batch.mesh.material);
        this.group.remove(batch.mesh);
      }
    }
    this.resourceGroups.clear();
    this.resourceLookup.clear();
    this.sampler = null;
    this.terrainData = null;
  }

  /**
   * Builds a smoothly contoured indexed terrain mesh draped in a 1024x1024 painted medieval
   * landscape texture + bump map (eliminating toy faceted checkerboards completely).
   */
  private buildTerrainSurface(
    terrain: TerrainSummary,
    sampler: TerrainHeightSampler,
    structures: readonly PublicStructureSummary[],
  ): void {
    const { gridSize, tileSize } = terrain;
    const half = sampler.halfExtent;
    const stride = gridSize + 1;

    const vertCount = stride * stride;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    for (let vz = 0; vz <= gridSize; vz += 1) {
      for (let vx = 0; vx <= gridSize; vx += 1) {
        const idx = vz * stride + vx;
        positions[idx * 3] = vx * tileSize - half;
        positions[idx * 3 + 1] = sampler.vertexHeights[idx] ?? 0;
        positions[idx * 3 + 2] = vz * tileSize - half;
        uvs[idx * 2] = vx / gridSize;
        uvs[idx * 2 + 1] = 1 - vz / gridSize;
      }
    }

    const indices = new Uint32Array(gridSize * gridSize * 6);
    let iOff = 0;
    for (let gz = 0; gz < gridSize; gz += 1) {
      for (let gx = 0; gx < gridSize; gx += 1) {
        const i00 = gz * stride + gx;
        const i10 = gz * stride + (gx + 1);
        const i01 = (gz + 1) * stride + gx;
        const i11 = (gz + 1) * stride + (gx + 1);

        indices[iOff++] = i00;
        indices[iOff++] = i01;
        indices[iOff++] = i10;

        indices[iOff++] = i10;
        indices[iOff++] = i01;
        indices[iOff++] = i11;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();

    const { map, bumpMap } = buildPaintedTerrainTextures(terrain, sampler, structures);
    this.terrainMap = map;
    this.terrainBump = bumpMap;

    const material = new THREE.MeshLambertMaterial({
      map,
      ...(this.softwareMode ? {} : { bumpMap, bumpScale: 0.14 }),
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.name = 'TerrainSurface';
    this.terrainMesh = mesh;
    this.group.add(mesh);
  }

  /**
   * Unified shimmering water sheet covering both the winding river and coastal sea.
   */
  private buildUnifiedWater(terrain: TerrainSummary): void {
    const half = (terrain.gridSize * terrain.tileSize) / 2;
    const geo = new THREE.PlaneGeometry(520, 520, 24, 24);
    geo.rotateX(-Math.PI / 2);

    const mat = new THREE.ShaderMaterial({
      vertexShader: MEDIEVAL_WATER_VERTEX,
      fragmentShader: MEDIEVAL_WATER_FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uShallowColor: { value: new THREE.Color(0x429aa8) },
        uMidColor: { value: new THREE.Color(0x215f7c) },
        uDeepColor: { value: new THREE.Color(0x163d59) },
        uSunColor: { value: new THREE.Color(0xffe8b6) },
        uNightMix: { value: 0 },
        uHalfExtent: { value: half },
      },
    });

    const water = new THREE.Mesh(geo, mat);
    water.position.y = WATER_LEVEL_Y;
    water.name = 'MedievalWater';
    water.raycast = () => {};
    this.waterMesh = water;
    this.waterShaderMat = mat;
    this.group.add(water);
  }

  /**
   * Sculpted continuous panoramic alpine mountain ridge surrounding the distant sea
   * (organic multi-ridged peaks with atmospheric foothills & snow-dusted crests — zero raw cones).
   */
  private buildAlpineHorizon(terrain: TerrainSummary): void {
    const seed = terrain.seed;
    const angularSegs = 128;
    const radialSegs = 6;
    const innerR = 104;
    const outerR = 220;

    const vertCount = (angularSegs + 1) * (radialSegs + 1);
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const tmpCol = new THREE.Color();

    const foothillCol = new THREE.Color(0x475e56);
    const slateCol = new THREE.Color(0x637380);
    const snowCol = new THREE.Color(0xdfe7f0);

    for (let r = 0; r <= radialSegs; r += 1) {
      const rt = r / radialSegs;
      const radius = innerR + (outerR - innerR) * rt;
      // Ridge envelope peaks near rt = 0.52 and tapers smoothly into the sea at inner/outer edges
      const ridgeEnv = Math.sin(rt * Math.PI);

      for (let a = 0; a <= angularSegs; a += 1) {
        const idx = r * (angularSegs + 1) + a;
        const theta = (a / angularSegs) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        // Multi-frequency alpine mountain ridge silhouette
        const wave1 = Math.sin(theta * 5 + seed * 0.01) * 0.5 + 0.5;
        const wave2 = Math.cos(theta * 11 - seed * 0.017) * 0.5 + 0.5;
        const wave3 = Math.sin(theta * 23 + rt * 5.2 + seed * 0.023) * 0.5 + 0.5;
        const northBoost = sinT < -0.1 ? 1.38 : 0.72;
        const ridgeHeight =
          (wave1 * 0.48 + wave2 * 0.34 + wave3 * 0.18) * 34 * northBoost * ridgeEnv;
        const y = -1.6 + ridgeHeight;

        positions[idx * 3] = cosT * radius;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = sinT * radius;

        // Elevation-based alpine coloration (pine foothills -> slate rock -> snow ridge)
        if (y < 6) {
          tmpCol.copy(foothillCol).lerp(slateCol, Math.max(0, y / 6));
        } else if (y < 17) {
          tmpCol.copy(slateCol).lerp(snowCol, Math.max(0, (y - 6) / 11) * 0.55);
        } else {
          tmpCol.copy(slateCol).lerp(snowCol, Math.min(0.95, 0.55 + (y - 17) / 14));
        }
        colors[idx * 3] = tmpCol.r;
        colors[idx * 3 + 1] = tmpCol.g;
        colors[idx * 3 + 2] = tmpCol.b;
      }
    }

    const indices: number[] = [];
    for (let r = 0; r < radialSegs; r += 1) {
      for (let a = 0; a < angularSegs; a += 1) {
        const i00 = r * (angularSegs + 1) + a;
        const i10 = i00 + 1;
        const i01 = (r + 1) * (angularSegs + 1) + a;
        const i11 = i01 + 1;
        indices.push(i00, i01, i10, i10, i01, i11);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshLambertMaterial({
      vertexColors: true,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    mesh.name = 'AlpineHorizon';
    this.horizonMesh = mesh;
    this.group.add(mesh);
  }

  /**
   * Builds iconic medieval world infrastructure (zero gameplay collision conflict):
   * - Cut-stone arched medieval bridges across every river ford crossing
   * - Timber riverside harbor quay & gently bobbing moored medieval merchant barges
   */
  private buildMedievalLandmarks(
    terrain: TerrainSummary,
    sampler: TerrainHeightSampler,
    structures: readonly PublicStructureSummary[],
    texPack: MedievalTexturePack,
  ): void {
    const root = new THREE.Group();
    root.name = 'MedievalLandmarks';

    const matStone = new THREE.MeshLambertMaterial({
      map: texPack.stoneAshlarMap,
      ...(this.softwareMode ? {} : { bumpMap: texPack.stoneAshlarBump, bumpScale: 0.08 }),
    });
    const matCobble = new THREE.MeshLambertMaterial({
      map: texPack.cobbleMap,
      ...(this.softwareMode ? {} : { bumpMap: texPack.cobbleBump, bumpScale: 0.06 }),
    });
    const matOak = new THREE.MeshLambertMaterial({
      map: texPack.agedOakMap,
      ...(this.softwareMode ? {} : { bumpMap: texPack.agedOakBump, bumpScale: 0.06 }),
    });
    const matIron = new THREE.MeshStandardMaterial({
      color: 0x383d42,
      metalness: 0.72,
      roughness: 0.42,
    });
    const matLantern = new THREE.MeshStandardMaterial({
      color: 0xffe49e,
      emissive: 0xffa030,
      emissiveIntensity: 1.5,
      roughness: 0.3,
    });
    const matSail = new THREE.MeshLambertMaterial({ color: 0xeae0cb });
    const matBanner = new THREE.MeshLambertMaterial({ color: 0x8f2922 });

    const { gridSize, tileSize, biomes } = terrain;
    const half = sampler.halfExtent;

    // 1. Group contiguous ford tiles & build a vaulted medieval stone bridge over each crossing
    const visited = new Set<string>();
    const fordList = terrain.fords;
    const bridgeCenters: Array<{ gx: number; gz: number; wx: number; wz: number }> = [];

    for (const ford of fordList) {
      const startKey = fordTileKey(ford.gx, ford.gz);
      if (visited.has(startKey)) continue;
      const cluster: Array<{ gx: number; gz: number }> = [];
      const queue = [ford];
      visited.add(startKey);

      while (queue.length > 0) {
        const cur = queue.shift()!;
        cluster.push(cur);
        for (const other of fordList) {
          const ok = fordTileKey(other.gx, other.gz);
          if (visited.has(ok)) continue;
          if (Math.abs(other.gx - cur.gx) + Math.abs(other.gz - cur.gz) <= 2) {
            visited.add(ok);
            queue.push(other);
          }
        }
      }

      if (cluster.length === 0) continue;
      const avgGx = cluster.reduce((s, c) => s + c.gx, 0) / cluster.length;
      const avgGz = cluster.reduce((s, c) => s + c.gz, 0) / cluster.length;
      const wx = (avgGx + 0.5) * tileSize - half;
      const wz = (avgGz + 0.5) * tileSize - half;
      bridgeCenters.push({ gx: Math.round(avgGx), gz: Math.round(avgGz), wx, wz });

      // Detect river axis so the bridge spans cleanly across water from bank to bank
      let riverNS = 0;
      let riverEW = 0;
      for (let d = -2; d <= 2; d += 1) {
        const gxC = Math.round(avgGx);
        const gzC = Math.round(avgGz);
        if (biomes[Math.max(0, Math.min(gridSize - 1, gzC + d)) * gridSize + gxC] === 'river') {
          riverNS += 1;
        }
        if (biomes[gzC * gridSize + Math.max(0, Math.min(gridSize - 1, gxC + d))] === 'river') {
          riverEW += 1;
        }
      }
      const spanAlongX = riverNS >= riverEW;

      const bridge = new THREE.Group();
      bridge.position.set(wx, 0.15, wz);
      bridge.rotation.y = spanAlongX ? 0 : Math.PI / 2;

      const spanLen = Math.max(5.8, cluster.length * tileSize + 2.4);
      const deckW = 2.6;

      // Arched cobblestone roadway deck (3 gently cambered segments)
      const segs = 3;
      const segLen = spanLen / segs;
      for (let s = 0; s < segs; s += 1) {
        const sx = (s - 1) * segLen;
        const archLift = s === 1 ? 0.24 : 0.08;
        const deck = new THREE.Mesh(new THREE.BoxGeometry(segLen + 0.18, 0.28, deckW), matCobble);
        deck.position.set(sx, archLift, 0);
        deck.rotation.z = s === 0 ? 0.075 : s === 2 ? -0.075 : 0;
        deck.receiveShadow = true;
        deck.castShadow = true;
        bridge.add(deck);

        // Low cut-stone side parapets
        for (const pz of [-deckW * 0.5 + 0.14, deckW * 0.5 - 0.14]) {
          const wall = new THREE.Mesh(new THREE.BoxGeometry(segLen + 0.12, 0.58, 0.26), matStone);
          wall.position.set(sx, archLift + 0.36, pz);
          wall.rotation.z = deck.rotation.z;
          wall.castShadow = true;
          wall.receiveShadow = true;
          bridge.add(wall);
        }
      }

      // Massive stone masonry piers anchored into the riverbed
      for (const px of [-spanLen * 0.36, 0, spanLen * 0.36]) {
        const pier = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.45, deckW + 0.28), matStone);
        pier.position.set(px, -0.58, 0);
        pier.castShadow = true;
        pier.receiveShadow = true;
        bridge.add(pier);
      }

      // Four bridgehead stone bollards topped with wrought-iron medieval lanterns
      for (const bx of [-spanLen * 0.46, spanLen * 0.46]) {
        for (const bz of [-deckW * 0.5 + 0.14, deckW * 0.5 - 0.14]) {
          const bollard = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.92, 0.42), matStone);
          bollard.position.set(bx, 0.46, bz);
          bollard.castShadow = true;
          bridge.add(bollard);

          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.9, 6), matIron);
          post.position.set(bx, 1.32, bz);
          bridge.add(post);

          const lamp = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), matLantern);
          lamp.position.set(bx, 1.82, bz);
          bridge.add(lamp);
        }
      }

      bridge.traverse((obj) => {
        obj.raycast = () => {};
      });
      root.add(bridge);
    }

    // 2. Build a medieval riverside timber harbor quay & moored wooden trade barges near central crossing
    const occupied = new Set(structures.map((s) => `${s.gx},${s.gz}`));
    const mainBridge = bridgeCenters[Math.floor(bridgeCenters.length / 2)] ?? bridgeCenters[0];
    if (mainBridge) {
      let harborSite: { gx: number; gz: number; waterDirX: number; waterDirZ: number } | null =
        null;
      let bestDist = Infinity;

      for (let gz = 6; gz < gridSize - 6; gz += 1) {
        for (let gx = 6; gx < gridSize - 6; gx += 1) {
          const b = biomes[gz * gridSize + gx];
          if (
            b === 'river' ||
            occupied.has(`${gx},${gz}`) ||
            sampler.fordKeySet.has(fordTileKey(gx, gz))
          ) {
            continue;
          }
          // Check adjacent river tile
          const dirs: ReadonlyArray<[number, number]> = [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ];
          for (const [dx, dz] of dirs) {
            const nx = gx + dx;
            const nz = gz + dz;
            if (biomes[nz * gridSize + nx] !== 'river') continue;
            if (sampler.fordKeySet.has(fordTileKey(nx, nz))) continue;
            const d = Math.hypot(gx - mainBridge.gx, gz - mainBridge.gz);
            if (d >= 3 && d <= 10 && d < bestDist) {
              bestDist = d;
              harborSite = { gx, gz, waterDirX: dx, waterDirZ: dz };
            }
          }
        }
      }

      if (harborSite) {
        const hx = (harborSite.gx + 0.5) * tileSize - half;
        const hz = (harborSite.gz + 0.5) * tileSize - half;
        const hy = Math.max(0.05, this.sampleHeight(hx, hz));
        const yaw = Math.atan2(harborSite.waterDirX, harborSite.waterDirZ);

        const quay = new THREE.Group();
        quay.position.set(hx, hy, hz);
        quay.rotation.y = yaw;

        // Stone embankment bulkhead + timber pier extending into river
        const bulkhead = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.9, 1.5), matStone);
        bulkhead.position.set(0, -0.25, 0.3);
        bulkhead.receiveShadow = true;
        bulkhead.castShadow = true;
        quay.add(bulkhead);

        const pierDeck = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.16, 3.2), matOak);
        pierDeck.position.set(0, 0.12, 1.85);
        pierDeck.castShadow = true;
        pierDeck.receiveShadow = true;
        quay.add(pierDeck);

        for (const px of [-0.88, 0.88]) {
          for (const pz of [0.95, 2.0, 3.15]) {
            const piling = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 1.55, 6), matOak);
            piling.position.set(px, -0.35, pz);
            piling.castShadow = true;
            quay.add(piling);
          }
        }

        // Dockside cargo barrels, crates & harbor lantern mast
        for (const [cx, cy, cz] of [
          [-0.95, 0.42, 0.25],
          [-0.6, 0.36, 0.55],
          [0.9, 0.4, 0.35],
        ] as const) {
          const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.2, 0.48, 8), matOak);
          barrel.position.set(cx, cy, cz);
          barrel.castShadow = true;
          quay.add(barrel);
        }
        const lanternMast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 2.4, 6), matOak);
        lanternMast.position.set(0.95, 1.25, 3.15);
        quay.add(lanternMast);
        const harborLamp = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), matLantern);
        harborLamp.position.set(0.95, 2.52, 3.15);
        quay.add(harborLamp);

        // Moored medieval wooden trade barge gently bobbing beside the pier
        const barge = new THREE.Group();
        const hull = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.42, 2.65), matOak);
        hull.position.set(0, 0.08, 0);
        hull.castShadow = true;
        barge.add(hull);
        const prow = new THREE.Mesh(new THREE.ConeGeometry(0.62, 0.85, 4), matOak);
        prow.rotation.set(Math.PI / 2, Math.PI / 4, 0);
        prow.position.set(0, 0.12, 1.65);
        barge.add(prow);
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 2.25, 6), matOak);
        mast.position.set(0, 1.25, 0.1);
        barge.add(mast);
        const furledSail = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 1.45, 7), matSail);
        furledSail.rotation.z = Math.PI / 2;
        furledSail.position.set(0, 1.72, 0.14);
        barge.add(furledSail);
        const pennant = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.24, 0.62), matBanner);
        pennant.position.set(0, 2.28, -0.2);
        barge.add(pennant);
        const cargoCrate = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.4, 0.65), matSail);
        cargoCrate.position.set(0, 0.46, -0.55);
        barge.add(cargoCrate);

        const bargeY = WATER_LEVEL_Y - hy + 0.08;
        barge.position.set(1.75, bargeY, 2.3);
        barge.rotation.y = 0.22;
        quay.add(barge);
        this.barges.push({ group: barge, baseY: bargeY, phase: 0.8 });

        quay.traverse((obj) => {
          obj.raycast = () => {};
        });
        root.add(quay);
      }
    }

    this.landmarksGroup = root;
    this.group.add(root);
  }

  private buildResources(resources: readonly ResourceNode[], texPack: MedievalTexturePack): void {
    const byKind = new Map<ResourceKind, ResourceNode[]>();
    for (const kind of RESOURCE_KINDS) {
      byKind.set(kind, []);
    }
    for (const node of resources) {
      byKind.get(node.kind)?.push({ ...node });
    }

    // Autumn / late-summer Manor Lords painterly canopy tints for oaks
    const oakPalette = [0xffffff, 0xe8e0b8, 0xd4e2b8, 0xdfb87c, 0xc7d8a8];

    for (const kind of RESOURCE_KINDS) {
      const nodes = byKind.get(kind) ?? [];
      if (nodes.length === 0) continue;

      const batches = this.createBatchesForKind(kind, nodes.length, texPack);
      const idToIndex = new Map<string, number>();
      const ids: string[] = [];

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        ids.push(node.id);
        idToIndex.set(node.id, i);
        this.resourceLookup.set(node.id, { kind, index: i });
      }

      const rGroup: ResourceKindGroup = { kind, ids, idToIndex, nodes, batches };
      this.resourceGroups.set(kind, rGroup);

      const tmpColor = new THREE.Color();
      for (let i = 0; i < nodes.length; i += 1) {
        this.writeResourceInstanceMatrix(rGroup, i);
        if (kind === 'oak_tree') {
          const h = deterministicHash(nodes[i]!.gx, nodes[i]!.gz, 515);
          const hex = oakPalette[Math.floor(h * oakPalette.length)] ?? 0xffffff;
          tmpColor.setHex(hex);
          for (let b = 1; b < batches.length; b += 1) {
            batches[b]!.mesh.setColorAt(i, tmpColor);
          }
        }
      }

      for (const batch of batches) {
        if (batch.mesh.instanceColor) batch.mesh.instanceColor.needsUpdate = true;
        this.group.add(batch.mesh);
      }
    }
  }

  private createBatchesForKind(
    kind: ResourceKind,
    count: number,
    texPack: MedievalTexturePack,
  ): ResourcePartBatch[] {
    const makeMesh = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      castShadow = true,
      receiveShadow = false,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.name = `Resource_${kind}`;
      return mesh;
    };

    switch (kind) {
      case 'pine_tree': {
        // Tall northern European spruce/cypress silhouette with textured bark & pine needle crowns
        const trunk = makeMesh(
          new THREE.CylinderGeometry(0.11, 0.24, 1.75, 7),
          new THREE.MeshLambertMaterial({ map: texPack.barkMap }),
          false,
        );
        const tier1 = makeMesh(
          new THREE.ConeGeometry(1.12, 1.95, 8),
          new THREE.MeshLambertMaterial({ map: texPack.foliagePineMap, color: 0xd2e2cf }),
          true,
        );
        const tier2 = makeMesh(
          new THREE.ConeGeometry(0.86, 1.75, 8),
          new THREE.MeshLambertMaterial({ map: texPack.foliagePineMap, color: 0xe3efe0 }),
          false,
        );
        const tier3 = makeMesh(
          new THREE.ConeGeometry(0.56, 1.4, 7),
          new THREE.MeshLambertMaterial({ map: texPack.foliagePineMap, color: 0xf2faef }),
          false,
        );
        return [
          { mesh: trunk, localOffsetY: 0.85, baseScale: 1.2 },
          { mesh: tier1, localOffsetY: 2.0, baseScale: 1.2 },
          { mesh: tier2, localOffsetY: 3.02, baseScale: 1.2 },
          { mesh: tier3, localOffsetY: 3.88, baseScale: 1.2 },
        ];
      }
      case 'oak_tree': {
        // Broad gnarled European oak/birch with textured foliage clusters & sunlit autumn hues
        const trunk = makeMesh(
          new THREE.CylinderGeometry(0.16, 0.34, 1.65, 7),
          new THREE.MeshLambertMaterial({ map: texPack.barkMap }),
          false,
        );
        const crownA = makeMesh(
          new THREE.IcosahedronGeometry(1.18, 1),
          new THREE.MeshLambertMaterial({ map: texPack.foliageOakMap }),
          true,
        );
        const crownB = makeMesh(
          new THREE.IcosahedronGeometry(0.84, 1),
          new THREE.MeshLambertMaterial({ map: texPack.foliageOakMap }),
          false,
        );
        const crownC = makeMesh(
          new THREE.IcosahedronGeometry(0.76, 1),
          new THREE.MeshLambertMaterial({ map: texPack.foliageOakMap }),
          false,
        );
        return [
          { mesh: trunk, localOffsetY: 0.82, baseScale: 1.18 },
          { mesh: crownA, localOffsetY: 2.35, baseScale: 1.18, scaleY: 0.84 },
          {
            mesh: crownB,
            localOffsetX: 0.66,
            localOffsetY: 1.98,
            localOffsetZ: 0.32,
            baseScale: 1.14,
            scaleY: 0.82,
          },
          {
            mesh: crownC,
            localOffsetX: -0.58,
            localOffsetY: 1.92,
            localOffsetZ: -0.4,
            baseScale: 1.12,
            scaleY: 0.8,
          },
        ];
      }
      case 'berry_bush': {
        const bushA = makeMesh(
          new THREE.IcosahedronGeometry(0.58, 1),
          new THREE.MeshLambertMaterial({ map: texPack.foliageOakMap, color: 0xbcd4a8 }),
          false,
        );
        const bushB = makeMesh(
          new THREE.IcosahedronGeometry(0.42, 0),
          new THREE.MeshLambertMaterial({ map: texPack.foliageOakMap, color: 0xd0e2bc }),
          false,
        );
        const berries = makeMesh(
          new THREE.OctahedronGeometry(0.16, 0),
          new THREE.MeshLambertMaterial({ color: 0xb6283d }),
          false,
        );
        return [
          { mesh: bushA, localOffsetY: 0.38, baseScale: 1.0, scaleY: 0.78 },
          {
            mesh: bushB,
            localOffsetX: 0.34,
            localOffsetY: 0.32,
            localOffsetZ: 0.22,
            baseScale: 1.0,
            scaleY: 0.78,
          },
          {
            mesh: berries,
            localOffsetX: 0.18,
            localOffsetY: 0.64,
            localOffsetZ: 0.2,
            baseScale: 1.0,
          },
        ];
      }
      case 'stone_vein': {
        const main = makeMesh(
          new THREE.DodecahedronGeometry(0.86, 0),
          new THREE.MeshLambertMaterial({
            map: texPack.stoneAshlarMap,
            color: 0xd6d2c8,
            flatShading: true,
          }),
          true,
        );
        const side = makeMesh(
          new THREE.DodecahedronGeometry(0.56, 0),
          new THREE.MeshLambertMaterial({
            map: texPack.stoneDarkMap,
            color: 0xc8c3ba,
            flatShading: true,
          }),
          false,
        );
        return [
          { mesh: main, localOffsetY: 0.42, baseScale: 1.08, scaleY: 0.74 },
          {
            mesh: side,
            localOffsetX: 0.58,
            localOffsetY: 0.26,
            localOffsetZ: 0.28,
            baseScale: 1.0,
            scaleY: 0.68,
          },
        ];
      }
      case 'iron_vein': {
        const rock = makeMesh(
          new THREE.DodecahedronGeometry(0.86, 0),
          new THREE.MeshLambertMaterial({ map: texPack.stoneDarkMap, flatShading: true }),
          true,
        );
        const oreA = makeMesh(
          new THREE.OctahedronGeometry(0.42, 0),
          new THREE.MeshStandardMaterial({
            color: 0x7e92a8,
            metalness: 0.72,
            roughness: 0.32,
            flatShading: true,
          }),
          false,
        );
        return [
          { mesh: rock, localOffsetY: 0.4, baseScale: 1.08, scaleY: 0.78 },
          { mesh: oreA, localOffsetY: 0.78, baseScale: 1.05, rotZ: 0.22 },
        ];
      }
      case 'silver_vein': {
        const rock = makeMesh(
          new THREE.DodecahedronGeometry(0.82, 0),
          new THREE.MeshLambertMaterial({ map: texPack.stoneDarkMap, flatShading: true }),
          true,
        );
        const spireA = makeMesh(
          new THREE.OctahedronGeometry(0.42, 0),
          new THREE.MeshStandardMaterial({
            color: 0xdbe7f5,
            emissive: 0x4b6b94,
            emissiveIntensity: 0.42,
            metalness: 0.88,
            roughness: 0.18,
            flatShading: true,
          }),
          false,
        );
        return [
          { mesh: rock, localOffsetY: 0.38, baseScale: 1.06, scaleY: 0.76 },
          { mesh: spireA, localOffsetY: 0.84, baseScale: 1.05, scaleY: 1.48, rotZ: 0.18 },
        ];
      }
      case 'gold_vein': {
        const rock = makeMesh(
          new THREE.DodecahedronGeometry(0.84, 0),
          new THREE.MeshLambertMaterial({ map: texPack.stoneDarkMap, flatShading: true }),
          true,
        );
        const spireA = makeMesh(
          new THREE.OctahedronGeometry(0.44, 0),
          new THREE.MeshStandardMaterial({
            color: 0xf4c446,
            emissive: 0x9c6512,
            emissiveIntensity: 0.48,
            metalness: 0.9,
            roughness: 0.2,
            flatShading: true,
          }),
          false,
        );
        return [
          { mesh: rock, localOffsetY: 0.38, baseScale: 1.06, scaleY: 0.76 },
          { mesh: spireA, localOffsetY: 0.86, baseScale: 1.05, scaleY: 1.42, rotZ: -0.2 },
        ];
      }
      case 'wild_game': {
        const body = makeMesh(
          new THREE.CapsuleGeometry(0.24, 0.56, 4, 8),
          new THREE.MeshLambertMaterial({ color: 0x9e6f46 }),
          true,
        );
        const neckHead = makeMesh(
          new THREE.CapsuleGeometry(0.14, 0.34, 4, 6),
          new THREE.MeshLambertMaterial({ color: 0xb68559 }),
          false,
        );
        const antlers = makeMesh(
          new THREE.ConeGeometry(0.22, 0.34, 4),
          new THREE.MeshLambertMaterial({ color: 0xdccbb0 }),
          false,
        );
        return [
          { mesh: body, localOffsetY: 0.52, baseScale: 1.06, rotX: Math.PI / 2 },
          { mesh: neckHead, localOffsetY: 0.88, localOffsetZ: 0.42, baseScale: 1.06, rotX: 0.2 },
          { mesh: antlers, localOffsetY: 1.22, localOffsetZ: 0.46, baseScale: 1.0, rotX: Math.PI },
        ];
      }
    }
  }

  /**
   * Scatters subtle naturalistic European valley flora (golden meadow grass tufts, wildflowers,
   * mossy boulders, river reeds) while keeping settlement plazas clean.
   */
  private buildAmbientFlora(
    terrain: TerrainSummary,
    sampler: TerrainHeightSampler,
    resourceTileSet: ReadonlySet<string>,
    structures: readonly PublicStructureSummary[],
  ): void {
    const { gridSize, tileSize, biomes, seed } = terrain;
    const half = sampler.halfExtent;

    const grassPoints: Array<{ x: number; z: number; s: number; r: number }> = [];
    const flowerPoints: Array<{ x: number; z: number; s: number; r: number; c: number }> = [];
    const boulderPoints: Array<{ x: number; z: number; s: number; r: number }> = [];
    const reedPoints: Array<{ x: number; z: number; s: number; r: number }> = [];

    const flowerPalette = [0xf5e28c, 0xf2ebe0, 0xd8a8b8, 0xc4d8eb];

    const isNearBuilding = (wx: number, wz: number): boolean => {
      for (const s of structures) {
        if (Math.hypot(s.x - wx, s.z - wz) < 3.4) return true;
      }
      return false;
    };

    for (let gz = 4; gz < gridSize - 4; gz += 1) {
      for (let gx = 4; gx < gridSize - 4; gx += 1) {
        const biome = biomes[gz * gridSize + gx] ?? 'meadow';
        if (biome === 'river') continue;
        const isFord = sampler.fordKeySet.has(fordTileKey(gx, gz));
        const hasResource = resourceTileSet.has(`${gx},${gz}`);
        const baseX = (gx + 0.5) * tileSize - half;
        const baseZ = (gz + 0.5) * tileSize - half;
        if (isFord || isNearBuilding(baseX, baseZ)) continue;

        const h1 = deterministicHash(gx, gz, seed ^ 0x1337);
        const h2 = deterministicHash(gx + 19, gz + 37, seed ^ 0x55aa);
        const h3 = deterministicHash(gx + 71, gz + 11, seed ^ 0x9933);

        const nearRiver =
          biomes[gz * gridSize + Math.max(0, gx - 1)] === 'river' ||
          biomes[gz * gridSize + Math.min(gridSize - 1, gx + 1)] === 'river' ||
          biomes[Math.max(0, gz - 1) * gridSize + gx] === 'river' ||
          biomes[Math.min(gridSize - 1, gz + 1) * gridSize + gx] === 'river';

        if (nearRiver && h1 < 0.42) {
          reedPoints.push({
            x: baseX + (h2 - 0.5) * 1.4,
            z: baseZ + (h3 - 0.5) * 1.4,
            s: 0.8 + h1 * 0.65,
            r: h3 * Math.PI * 2,
          });
        }

        if ((biome === 'meadow' || biome === 'forest') && h1 < 0.24) {
          grassPoints.push({
            x: baseX + (h2 - 0.5) * 1.4,
            z: baseZ + (h3 - 0.5) * 1.4,
            s: 0.72 + h2 * 0.55,
            r: h3 * Math.PI * 2,
          });
        }

        if (biome === 'meadow' && !hasResource && h2 < 0.08) {
          flowerPoints.push({
            x: baseX + (h1 - 0.5) * 1.4,
            z: baseZ + (h3 - 0.5) * 1.4,
            s: 0.65 + h1 * 0.45,
            r: h2 * Math.PI * 2,
            c: flowerPalette[Math.floor(h3 * flowerPalette.length)] ?? 0xf5e28c,
          });
        }

        if ((biome === 'rockland' || biome === 'highland' || nearRiver) && h1 < 0.16) {
          boulderPoints.push({
            x: baseX + (h2 - 0.5) * 1.5,
            z: baseZ + (h3 - 0.5) * 1.5,
            s: 0.6 + h3 * 0.85,
            r: h1 * Math.PI * 2,
          });
        }
      }
    }

    const addInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      items: ReadonlyArray<{ x: number; z: number; s: number; r: number; c?: number }>,
      yOffset: number,
      scaleY = 1,
    ): void => {
      if (items.length === 0) {
        geo.dispose();
        disposeMaterial(mat);
        return;
      }
      const mesh = new THREE.InstancedMesh(geo, mat, items.length);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      const tmpColor = new THREE.Color();
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i]!;
        const y = this.sampleHeight(it.x, it.z);
        this.dummy.position.set(it.x, y + yOffset * it.s, it.z);
        this.dummy.rotation.set(0, it.r, 0);
        this.dummy.scale.set(it.s, it.s * scaleY, it.s);
        this.dummy.updateMatrix();
        mesh.setMatrixAt(i, this.dummy.matrix);
        if (it.c !== undefined) {
          tmpColor.setHex(it.c);
          mesh.setColorAt(i, tmpColor);
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.ambientMeshes.push(mesh);
      this.group.add(mesh);
    };

    // Olive-gold valley grass tufts
    addInstanced(
      new THREE.ConeGeometry(0.16, 0.42, 4),
      new THREE.MeshLambertMaterial({ color: 0x6f8d42, flatShading: true }),
      grassPoints,
      0.14,
    );

    // Subtle meadow wildflower specks
    addInstanced(
      new THREE.OctahedronGeometry(0.11, 0),
      new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }),
      flowerPoints,
      0.12,
    );

    // Weathered limestone field boulders
    addInstanced(
      new THREE.DodecahedronGeometry(0.24, 0),
      new THREE.MeshLambertMaterial({ color: 0x858075, flatShading: true }),
      boulderPoints,
      0.08,
      0.58,
    );

    // Tall riverside cattail reeds
    addInstanced(
      new THREE.ConeGeometry(0.1, 0.72, 4),
      new THREE.MeshLambertMaterial({ color: 0x5c7838, flatShading: true }),
      reedPoints,
      0.26,
    );
  }

  private writeResourceInstanceMatrix(rGroup: ResourceKindGroup, index: number, timeSec = 0): void {
    const node = rGroup.nodes[index];
    if (!node) return;
    const baseY = this.sampleHeight(node.x, node.z);
    const ratio = node.maxAmount > 0 ? Math.max(0, Math.min(1, node.amount / node.maxAmount)) : 0;
    const sizeJitter = 0.86 + deterministicHash(node.gx, node.gz, 99) * 0.3;
    const scale = node.amount <= 0 ? 0.0001 : (0.55 + ratio * 0.45) * sizeJitter;
    const rotY = deterministicHash(node.gx, node.gz, 42) * Math.PI * 2;
    const bob =
      rGroup.kind === 'wild_game' && node.amount > 0
        ? Math.sin(timeSec * 2.4 + index * 1.3) * 0.04
        : 0;
    const effectiveRotY =
      rotY + (rGroup.kind === 'wild_game' ? Math.sin(timeSec * 0.7 + index) * 0.35 : 0);
    const cosR = Math.cos(effectiveRotY);
    const sinR = Math.sin(effectiveRotY);

    for (const batch of rGroup.batches) {
      const lx = (batch.localOffsetX ?? 0) * scale;
      const lz = (batch.localOffsetZ ?? 0) * scale;
      const wx = node.x + lx * cosR + lz * sinR;
      const wz = node.z - lx * sinR + lz * cosR;
      const s = scale * batch.baseScale;

      this.dummy.position.set(wx, baseY + batch.localOffsetY * scale + bob, wz);
      this.dummy.rotation.set(batch.rotX ?? 0, effectiveRotY, batch.rotZ ?? 0);
      this.dummy.scale.set(
        s * (batch.scaleX ?? 1),
        s * (batch.scaleY ?? 1),
        s * (batch.scaleZ ?? 1),
      );
      this.dummy.updateMatrix();
      batch.mesh.setMatrixAt(index, this.dummy.matrix);
      batch.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
