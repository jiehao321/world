import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  RESOURCE_KINDS,
  type PublicStructureSummary,
  type ResourceKind,
  type ResourceNode,
  type TerrainSummary,
} from '@world/shared';
import {
  normalizeModelToHeight,
  type LoadedGltfAsset,
  type NatureModelPack,
  type PbrSetKey,
  type PbrTextureSet,
  type StaticMeshPart,
  type StructureModelPack,
  type WildlifeModelPack,
} from './AssetLibrary.js';
import { disableRaycast, disposeMaterial, disposeObject3D } from './dispose.js';
import {
  buildTerrainHeightSampler,
  fordTileKey,
  sampleTerrainHeight,
  type TerrainHeightSampler,
} from './terrainMath.js';
import {
  createCalligraphyPlaqueTexture,
  createCurvedXianxiaRoofGeometry,
} from './XianxiaGeometry.js';

interface ResourcePartBatch {
  mesh: THREE.InstancedMesh;
  localOffsetY: number;
  baseScale: number;
}

interface ResourceKindGroup {
  kind: ResourceKind;
  ids: string[];
  idToIndex: Map<string, number>;
  nodes: ResourceNode[];
  batches: ResourcePartBatch[];
}

interface AnimatedWildlifeEntry {
  nodeId: string;
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  baseScale: number;
  baseX: number;
  baseZ: number;
}

interface SoaringCrane {
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  orbitRadius: number;
  orbitSpeed: number;
  baseY: number;
  phase: number;
  centerX: number;
  centerZ: number;
}

const WATER_LEVEL_Y = -0.15;

function deterministicHash(a: number, b: number, seed: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const JADE_WATER_VERTEX = /* glsl */ `
  uniform float uTime;
  varying vec2 vWorldPos;
  varying float vWave;
  varying vec3 vWorldNormal;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    float w1 = sin(wp.x * 0.42 + uTime * 1.45) * 0.025;
    float w2 = cos(wp.z * 0.52 - uTime * 1.18) * 0.02;
    wp.y += w1 + w2;
    vWorldPos = wp.xz;
    vWave = w1 + w2;
    float nx = -cos(wp.x * 0.42 + uTime * 1.45) * 0.05;
    float nz = sin(wp.z * 0.52 - uTime * 1.18) * 0.05;
    vWorldNormal = normalize(vec3(nx, 1.0, nz));
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const JADE_WATER_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uShallowColor;
  uniform vec3 uMidColor;
  uniform vec3 uDeepColor;
  uniform vec3 uSunColor;
  uniform vec3 uSkyTint;
  uniform float uNightMix;
  uniform float uHalfExtent;
  varying vec2 vWorldPos;
  varying float vWave;
  varying vec3 vWorldNormal;

  void main() {
    float coastDist = max(abs(vWorldPos.x), abs(vWorldPos.y)) - (uHalfExtent - 6.0);
    float seaMix = smoothstep(0.0, 28.0, coastDist);

    float r1 = sin(vWorldPos.x * 1.35 + vWorldPos.y * 0.58 + uTime * 1.7);
    float r2 = cos(vWorldPos.x * 0.82 - vWorldPos.y * 1.45 - uTime * 1.35);
    float r3 = sin((vWorldPos.x - vWorldPos.y) * 2.15 + uTime * 2.1);
    float ripple = (r1 * 0.42 + r2 * 0.38 + r3 * 0.2) * 0.5 + 0.5;

    vec3 viewDir = normalize(cameraPosition - vec3(vWorldPos.x, -0.15, vWorldPos.y));
    float fresnel = pow(1.0 - max(dot(viewDir, vWorldNormal), 0.0), 3.2);

    vec3 riverCol = mix(uMidColor, uShallowColor, smoothstep(0.22, 0.86, ripple));
    vec3 oceanCol = mix(uDeepColor, uMidColor, smoothstep(0.2, 0.85, ripple) * 0.5);
    vec3 baseCol = mix(riverCol, oceanCol, seaMix);
    baseCol = mix(baseCol, uSkyTint, fresnel * 0.52);

    float glint = smoothstep(0.78, 0.97, ripple + vWave * 3.8);
    float foam = smoothstep(0.89, 0.99, abs(r1 * r2)) * (1.0 - seaMix * 0.72);
    vec3 specTint = mix(uSunColor, vec3(0.75, 0.92, 1.0), uNightMix);
    vec3 col = baseCol + specTint * glint * mix(0.55, 0.28, uNightMix) + vec3(0.92, 0.98, 0.97) * foam * 0.18;
    col *= mix(1.0, 0.58, uNightMix);

    float alpha = mix(0.84, 0.95, seaMix);
    gl_FragColor = vec4(col, alpha);
  }
`;

const CLOUD_SEA_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CLOUD_SEA_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCloudColor;
  uniform vec3 uSunTint;
  uniform float uOpacity;
  uniform float uInnerClearRadius;
  varying vec2 vUv;
  varying vec3 vWorldPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise2(p);
      p = p * 2.05 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    float dist = length(vWorldPos.xz);
    float innerMask = smoothstep(uInnerClearRadius, uInnerClearRadius + 46.0, dist);
    float outerMask = 1.0 - smoothstep(185.0, 275.0, dist);

    vec2 p = vWorldPos.xz * 0.017 + vec2(uTime * 0.018, uTime * 0.009);
    float n1 = fbm(p);
    float n2 = fbm(p * 1.9 - vec2(uTime * 0.014, -uTime * 0.011));
    float billow = smoothstep(0.32, 0.78, n1 * 0.65 + n2 * 0.35);

    vec3 col = mix(uCloudColor * 0.88, uSunTint, smoothstep(0.45, 0.9, n1));
    float alpha = billow * innerMask * outerMask * uOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const WATERFALL_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const WATERFALL_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uNightMix;
  varying vec2 vUv;

  void main() {
    float scrollY = vUv.y * 5.0 + uTime * 2.4;
    float streak1 = sin(vUv.x * 28.0 + sin(scrollY * 1.4) * 1.2) * 0.5 + 0.5;
    float streak2 = cos(vUv.x * 46.0 - scrollY * 2.6) * 0.5 + 0.5;
    float foam = smoothstep(0.35, 0.92, streak1 * 0.6 + streak2 * 0.4);
    float edgeFade = smoothstep(0.0, 0.16, vUv.x) * (1.0 - smoothstep(0.84, 1.0, vUv.x));
    float plungeMist = smoothstep(0.28, 0.0, vUv.y) * 0.65;

    vec3 waterCol = mix(vec3(0.38, 0.76, 0.74), vec3(0.92, 0.98, 0.99), foam * 0.78 + plungeMist);
    waterCol *= mix(1.0, 0.58, uNightMix);
    float alpha = (0.58 + foam * 0.35 + plungeMist * 0.25) * edgeFade;
    gl_FragColor = vec4(waterCol, clamp(alpha, 0.0, 0.92));
  }
`;

function buildTerrainSplatMap(
  terrain: TerrainSummary,
  structures: readonly PublicStructureSummary[],
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const { gridSize, tileSize, biomes, heights, fords } = terrain;
    const half = (gridSize * tileSize) / 2;
    const fordSet = new Set(fords.map((f) => fordTileKey(f.gx, f.gz)));

    const worldToPx = (wx: number, wz: number): [number, number] => [
      ((wx + half) / (gridSize * tileSize)) * size,
      ((wz + half) / (gridSize * tileSize)) * size,
    ];

    for (let py = 0; py < size; py += 1) {
      const gz = Math.min(gridSize - 1, Math.floor((py / size) * gridSize));
      for (let px = 0; px < size; px += 1) {
        const gx = Math.min(gridSize - 1, Math.floor((px / size) * gridSize));
        const idx = gz * gridSize + gx;
        const biome = biomes[idx] ?? 'meadow';
        const h = heights[idx] ?? 0;
        const isFord = fordSet.has(fordTileKey(gx, gz));

        let rMoss = 0.95;
        let gCliff = 0.05;
        let bFlag = 0;
        let aWet = 0;

        if (biome === 'rockland' || biome === 'highland' || h > 2.1) {
          gCliff = 0.85;
          rMoss = 0.15;
        } else if (biome === 'forest') {
          rMoss = 0.92;
          gCliff = 0.08;
        } else if (biome === 'river') {
          aWet = isFord ? 0.25 : 0.95;
          bFlag = isFord ? 0.7 : 0;
          rMoss = 0.05;
        }

        const pIdx = (py * size + px) * 4;
        data[pIdx] = Math.round(rMoss * 255);
        data[pIdx + 1] = Math.round(gCliff * 255);
        data[pIdx + 2] = Math.round(bFlag * 255);
        data[pIdx + 3] = Math.round(aWet * 255);
      }
    }
    ctx.putImageData(img, 0, 0);

    ctx.globalCompositeOperation = 'lighter';
    const civicHubs = structures.filter(
      (s) =>
        s.blueprint === 'market_hall' ||
        s.blueprint === 'bank' ||
        s.blueprint === 'treasury' ||
        s.blueprint === 'campfire' ||
        s.blueprint === 'law_stele',
    );
    const hub = civicHubs[0] ?? structures[0];

    if (hub) {
      const [hx, hy] = worldToPx(hub.x, hub.z);
      ctx.strokeStyle = 'rgba(0, 0, 235, 0.95)';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(hx, hy - 14);
      ctx.lineTo(hx, hy + 42);
      ctx.stroke();

      ctx.lineWidth = 5.5;
      for (const s of structures) {
        const dx = s.x - hub.x;
        const dz = s.z - hub.z;
        if (dx * dx + dz * dz > 24 * 24) continue;
        const [sx, sy] = worldToPx(s.x, s.z);
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(sx, sy);
        ctx.stroke();

        const rad =
          s.blueprint === 'market_hall' || s.blueprint === 'bank' || s.blueprint === 'treasury'
            ? 8.5
            : 5.5;
        ctx.fillStyle = 'rgba(0, 0, 240, 0.92)';
        ctx.beginPath();
        ctx.arc(sx, sy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Full-Asset 3D Open-World Xianxia Landscape Renderer (`《凡人修仙传》` inspired):
 * Uses 100% real professionally sculpted CC0 3D models (Quaternius Stylized Nature MegaKit trees,
 * cherry blossoms, pines, ferns, meadow grass tufts, wildflowers, bamboo, animated stags/deer/foxes,
 * sculpted bridges, piers, village wells/barrels/carts + Poly Haven photogrammetry mossy rocks,
 * ornate Chinese palace lanterns & porcelain vases) over real Poly Haven PBR splat terrain!
 */
export class TerrainMesh {
  readonly group = new THREE.Group();

  private sampler: TerrainHeightSampler | null = null;
  private terrainData: TerrainSummary | null = null;
  private cachedResources: ResourceNode[] = [];
  private cachedStructures: PublicStructureSummary[] = [];
  private pbrSets: Record<PbrSetKey, PbrTextureSet> | null = null;
  private naturePack: NatureModelPack | null = null;
  private structurePack: StructureModelPack | null = null;
  private wildlifePack: WildlifeModelPack | null = null;
  private softwareMode = false;

  private terrainMesh: THREE.Mesh | null = null;
  private splatTexture: THREE.CanvasTexture | null = null;
  private splatUniforms: {
    uSplatMap: { value: THREE.Texture };
    uMossMap: { value: THREE.Texture };
    uCliffMap: { value: THREE.Texture };
    uFlagMap: { value: THREE.Texture };
  } | null = null;

  private waterMesh: THREE.Mesh | null = null;
  private waterShaderMat: THREE.ShaderMaterial | null = null;
  private mountainGroup: THREE.Group | null = null;
  private cloudSeaGroup: THREE.Group | null = null;
  private cloudSeaMats: THREE.ShaderMaterial[] = [];
  private waterfallMat: THREE.ShaderMaterial | null = null;
  private landmarksGroup: THREE.Group | null = null;
  private streetPropsGroup: THREE.Group | null = null;
  private foliageGroup: THREE.Group | null = null;
  private wildlifeGroup: THREE.Group | null = null;
  private cranesGroup: THREE.Group | null = null;

  private animatedWildlife: AnimatedWildlifeEntry[] = [];
  private cranes: SoaringCrane[] = [];
  private plaqueTextures: THREE.CanvasTexture[] = [];
  private resourceGroups = new Map<ResourceKind, ResourceKindGroup>();
  private resourceLookup = new Map<string, { kind: ResourceKind; index: number }>();

  private lastPaintedStructureSig = '';
  private readonly dummy = new THREE.Object3D();
  private elapsed = 0;

  private gatePos = new THREE.Vector3(1, 0, 41);
  private hubPos = new THREE.Vector3(1, 0, 25);
  private arrivalGatePos = new THREE.Vector3(1, 2, 49);
  private arrivalLookTarget = new THREE.Vector3(1, 3.2, 25);

  constructor() {
    this.group.name = 'TerrainRoot';
  }

  getSampler(): TerrainHeightSampler | null {
    return this.sampler;
  }

  sampleHeight(x: number, z: number): number {
    return sampleTerrainHeight(this.sampler, x, z);
  }

  getArrivalVista(): { pos: THREE.Vector3; lookAt: THREE.Vector3 } {
    return {
      pos: this.arrivalGatePos.clone(),
      lookAt: this.arrivalLookTarget.clone(),
    };
  }

  build(
    terrain: TerrainSummary,
    resources: Iterable<ResourceNode>,
    structures: Iterable<PublicStructureSummary>,
    pbrSets: Record<PbrSetKey, PbrTextureSet>,
    softwareMode = false,
  ): void {
    this.clear();
    this.terrainData = terrain;
    this.pbrSets = pbrSets;
    this.softwareMode = softwareMode;
    this.sampler = buildTerrainHeightSampler(terrain);
    this.cachedResources = Array.from(resources);
    this.cachedStructures = Array.from(structures);
    this.lastPaintedStructureSig = this.computeStructureSig(this.cachedStructures);

    this.buildPbrTerrainSurface(terrain, this.sampler, this.cachedStructures, pbrSets);
    this.buildJadeWater(terrain);
    this.buildCloudSeaAndWaterfall();
    this.buildPaifangAndBaseLandmarks(terrain, this.sampler, this.cachedStructures, pbrSets);

    // Mount real 3D art packs immediately if already loaded!
    if (this.naturePack) {
      this.rebuildReal3DNature();
    }
    if (this.structurePack) {
      this.rebuildReal3DLandmarksAndProps();
    }
    if (this.wildlifePack) {
      this.rebuildReal3DWildlife();
    }
  }

  applyNatureModels(pack: NatureModelPack): void {
    this.naturePack = pack;
    if (this.terrainData && this.sampler) {
      this.rebuildReal3DNature();
    }
  }

  applyStructureProps(pack: StructureModelPack): void {
    this.structurePack = pack;
    if (this.terrainData && this.sampler) {
      this.rebuildReal3DLandmarksAndProps();
    }
  }

  applyWildlifeModels(pack: WildlifeModelPack): void {
    this.wildlifePack = pack;
    if (this.terrainData && this.sampler) {
      this.rebuildReal3DWildlife();
    }
  }

  syncStructureRoads(structures: Iterable<PublicStructureSummary>): void {
    if (!this.terrainData || !this.splatUniforms) return;
    const list = Array.from(structures);
    const sig = this.computeStructureSig(list);
    if (sig === this.lastPaintedStructureSig) return;
    this.lastPaintedStructureSig = sig;
    this.cachedStructures = list;

    const nextSplat = buildTerrainSplatMap(this.terrainData, list);
    const prevSplat = this.splatTexture;
    this.splatTexture = nextSplat;
    this.splatUniforms.uSplatMap.value = nextSplat;
    prevSplat?.dispose();
  }

  updateResourceAmounts(deltas: readonly { id: string; amount: number }[]): void {
    const dirtyMeshes = new Set<THREE.InstancedMesh>();
    for (const delta of deltas) {
      // Update animated wildlife visibility if a wild_game node is depleted
      const wildlife = this.animatedWildlife.find((w) => w.nodeId === delta.id);
      if (wildlife) {
        wildlife.root.visible = delta.amount > 0;
        continue;
      }

      const ref = this.resourceLookup.get(delta.id);
      if (!ref) continue;
      const group = this.resourceGroups.get(ref.kind);
      if (!group) continue;
      const node = group.nodes[ref.index];
      if (!node) continue;
      node.amount = delta.amount;

      const ratio = node.maxAmount > 0 ? Math.max(0, Math.min(1, node.amount / node.maxAmount)) : 0;
      const scaleFactor = ratio <= 0.001 ? 0 : 0.45 + 0.55 * ratio;
      const groundY = this.sampleHeight(node.x, node.z);
      const yaw = ((ref.index * 2.399963) % (Math.PI * 2)) + (node.gx % 5) * 0.25;

      for (const batch of group.batches) {
        const s = batch.baseScale * scaleFactor;
        this.dummy.position.set(node.x, groundY + batch.localOffsetY * scaleFactor, node.z);
        this.dummy.rotation.set(0, yaw, 0);
        this.dummy.scale.setScalar(s);
        this.dummy.updateMatrix();
        batch.mesh.setMatrixAt(ref.index, this.dummy.matrix);
        dirtyMeshes.add(batch.mesh);
      }
    }
    for (const mesh of dirtyMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  update(dt: number, nightMix = 0, cloudTint?: THREE.Color, sunColor?: THREE.Color): void {
    this.elapsed += dt;

    if (this.waterShaderMat) {
      this.waterShaderMat.uniforms['uTime']!.value = this.elapsed;
      this.waterShaderMat.uniforms['uNightMix']!.value = nightMix;
      if (sunColor) {
        (this.waterShaderMat.uniforms['uSunColor']!.value as THREE.Color).copy(sunColor);
      }
    }

    for (const mat of this.cloudSeaMats) {
      mat.uniforms['uTime']!.value = this.elapsed;
      if (cloudTint) {
        (mat.uniforms['uCloudColor']!.value as THREE.Color).copy(cloudTint);
      }
      if (sunColor) {
        (mat.uniforms['uSunTint']!.value as THREE.Color).copy(sunColor);
      }
    }

    if (this.waterfallMat) {
      this.waterfallMat.uniforms['uTime']!.value = this.elapsed;
      this.waterfallMat.uniforms['uNightMix']!.value = nightMix;
    }

    for (const w of this.animatedWildlife) {
      if (w.root.visible) {
        w.mixer.update(dt);
      }
    }

    for (const crane of this.cranes) {
      crane.mixer.update(dt);
      const ang = this.elapsed * crane.orbitSpeed + crane.phase;
      const x = crane.centerX + Math.cos(ang) * crane.orbitRadius;
      const z = crane.centerZ + Math.sin(ang) * crane.orbitRadius;
      const y = crane.baseY + Math.sin(this.elapsed * 0.8 + crane.phase) * 1.2;
      crane.root.position.set(x, y, z);
      crane.root.rotation.y = -ang;
      crane.root.rotation.z = 0.14;
    }
  }

  dispose(): void {
    this.clear();
  }

  private clearInstancedGroup(g: THREE.Group | null): void {
    if (!g) return;
    this.group.remove(g);
    g.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        obj.dispose();
      }
    });
  }

  private clearWildlife(): void {
    for (const w of this.animatedWildlife) {
      w.mixer.stopAllAction();
    }
    this.animatedWildlife.length = 0;
    if (this.wildlifeGroup) {
      this.group.remove(this.wildlifeGroup);
      this.wildlifeGroup = null;
    }

    for (const crane of this.cranes) {
      crane.mixer.stopAllAction();
    }
    this.cranes.length = 0;
    if (this.cranesGroup) {
      this.group.remove(this.cranesGroup);
      this.cranesGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material) {
          disposeMaterial(obj.material);
        }
      });
      this.cranesGroup = null;
    }
  }

  private clear(): void {
    this.clearWildlife();
    this.clearInstancedGroup(this.foliageGroup);
    this.foliageGroup = null;
    this.clearInstancedGroup(this.mountainGroup);
    this.mountainGroup = null;

    if (this.streetPropsGroup) {
      this.group.remove(this.streetPropsGroup);
      this.streetPropsGroup = null;
    }

    for (const group of this.resourceGroups.values()) {
      for (const batch of group.batches) {
        this.group.remove(batch.mesh);
        batch.mesh.dispose();
      }
    }
    this.resourceGroups.clear();
    this.resourceLookup.clear();

    if (this.terrainMesh) {
      this.group.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
      disposeMaterial(this.terrainMesh.material);
      this.terrainMesh = null;
    }
    if (this.splatTexture) {
      this.splatTexture.dispose();
      this.splatTexture = null;
    }
    this.splatUniforms = null;

    if (this.waterMesh) {
      this.group.remove(this.waterMesh);
      this.waterMesh.geometry.dispose();
      disposeMaterial(this.waterMesh.material);
      this.waterMesh = null;
      this.waterShaderMat = null;
    }

    if (this.cloudSeaGroup) {
      this.group.remove(this.cloudSeaGroup);
      disposeObject3D(this.cloudSeaGroup);
      this.cloudSeaGroup = null;
    }
    this.cloudSeaMats.length = 0;
    this.waterfallMat = null;

    if (this.landmarksGroup) {
      this.group.remove(this.landmarksGroup);
      disposeObject3D(this.landmarksGroup);
      this.landmarksGroup = null;
    }

    for (const tex of this.plaqueTextures) {
      tex.dispose();
    }
    this.plaqueTextures.length = 0;
  }

  private computeStructureSig(structures: readonly PublicStructureSummary[]): string {
    return structures.map((s) => `${s.id}:${s.gx},${s.gz}`).join('|');
  }

  private isNearStructureOrAvenue(wx: number, wz: number, radius = 4.4): boolean {
    // Keep 太南仙坊 ceremonial approach avenue clean
    if (
      Math.abs(wx - this.gatePos.x) < 5.6 &&
      wz > this.hubPos.z - 2 &&
      wz < this.arrivalGatePos.z + 2
    ) {
      return true;
    }
    const rSq = radius * radius;
    for (const s of this.cachedStructures) {
      const dx = wx - s.x;
      const dz = wz - s.z;
      if (dx * dx + dz * dz < rSq) return true;
    }
    return false;
  }

  /**
   * Builds real-photo PBR splat terrain (Poly Haven moss, cliff granite & ancient Chinese flagstones).
   */
  private buildPbrTerrainSurface(
    terrain: TerrainSummary,
    sampler: TerrainHeightSampler,
    structures: readonly PublicStructureSummary[],
    pbrSets: Record<PbrSetKey, PbrTextureSet>,
  ): void {
    const { gridSize, tileSize } = terrain;
    const { vertexHeights, halfExtent } = sampler;
    const stride = gridSize + 1;
    const vertexCount = stride * stride;

    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);

    for (let vz = 0; vz <= gridSize; vz += 1) {
      for (let vx = 0; vx <= gridSize; vx += 1) {
        const vIdx = vz * stride + vx;
        positions[vIdx * 3] = vx * tileSize - halfExtent;
        positions[vIdx * 3 + 1] = vertexHeights[vIdx] ?? 0;
        positions[vIdx * 3 + 2] = vz * tileSize - halfExtent;
        uvs[vIdx * 2] = vx / gridSize;
        uvs[vIdx * 2 + 1] = vz / gridSize;
      }
    }

    const indices = new Uint32Array(gridSize * gridSize * 6);
    let ptr = 0;
    for (let gz = 0; gz < gridSize; gz += 1) {
      for (let gx = 0; gx < gridSize; gx += 1) {
        const i00 = gz * stride + gx;
        const i10 = i00 + 1;
        const i01 = (gz + 1) * stride + gx;
        const i11 = i01 + 1;
        indices[ptr++] = i00;
        indices[ptr++] = i01;
        indices[ptr++] = i10;
        indices[ptr++] = i10;
        indices[ptr++] = i01;
        indices[ptr++] = i11;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();

    this.splatTexture = buildTerrainSplatMap(terrain, structures);
    const splatUniforms = {
      uSplatMap: { value: this.splatTexture },
      uMossMap: { value: pbrSets.moss.map },
      uCliffMap: { value: pbrSets.cliff.map },
      uFlagMap: { value: pbrSets.flagstone.map },
    };
    this.splatUniforms = splatUniforms;

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.9,
      metalness: 0.02,
      map: pbrSets.moss.map,
      normalMap: this.softwareMode ? null : pbrSets.moss.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: this.softwareMode ? null : pbrSets.moss.roughnessMap,
    });

    mat.onBeforeCompile = (shader) => {
      shader.uniforms['uSplatMap'] = splatUniforms.uSplatMap;
      shader.uniforms['uMossMap'] = splatUniforms.uMossMap;
      shader.uniforms['uCliffMap'] = splatUniforms.uCliffMap;
      shader.uniforms['uFlagMap'] = splatUniforms.uFlagMap;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec2 vTerrainUv;
           varying vec3 vTerrainWorldNormal;
           varying float vTerrainElevation;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vTerrainUv = uv;
           vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
           vTerrainElevation = position.y;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uSplatMap;
           uniform sampler2D uMossMap;
           uniform sampler2D uCliffMap;
           uniform sampler2D uFlagMap;
           varying vec2 vTerrainUv;
           varying vec3 vTerrainWorldNormal;
           varying float vTerrainElevation;`,
        )
        .replace(
          '#include <map_fragment>',
          `
           vec4 splat = texture2D(uSplatMap, vTerrainUv);
           vec3 mossTex = texture2D(uMossMap, vTerrainUv * 18.0).rgb;
           vec3 cliffTex = texture2D(uCliffMap, vTerrainUv * 13.0).rgb;
           vec3 flagTex = texture2D(uFlagMap, vTerrainUv * 26.0).rgb;

           mossTex *= vec3(0.86, 0.98, 0.84);
           cliffTex *= vec3(0.86, 0.9, 0.92);
           flagTex *= vec3(0.96, 0.94, 0.89);

           float slopeRock = smoothstep(0.92, 0.72, clamp(vTerrainWorldNormal.y, 0.0, 1.0));
           float wCliff = clamp(splat.g + slopeRock * 0.85, 0.0, 1.0);
           float wFlag = clamp(splat.b, 0.0, 1.0);
           float wWet = clamp(splat.a + smoothstep(0.18, -0.32, vTerrainElevation) * 0.65, 0.0, 1.0);

           vec3 blended = mix(mossTex, cliffTex, wCliff);
           blended = mix(blended, flagTex, wFlag * 0.94);
           vec3 riverbedCol = cliffTex * vec3(0.68, 0.78, 0.74);
           blended = mix(blended, riverbedCol, wWet * (1.0 - wFlag * 0.7));

           diffuseColor.rgb *= blended;
          `,
        );
    };
    mat.customProgramCacheKey = () => 'xianxia-pbr-splat-v2';

    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = 'XianxiaTerrainSurface';
    disableRaycast(mesh);
    this.terrainMesh = mesh;
    this.group.add(mesh);
  }

  private buildJadeWater(terrain: TerrainSummary): void {
    const halfExtent = (terrain.gridSize * terrain.tileSize) / 2;
    const planeGeo = new THREE.PlaneGeometry(520, 520, 48, 48);
    planeGeo.rotateX(-Math.PI / 2);

    this.waterShaderMat = new THREE.ShaderMaterial({
      vertexShader: JADE_WATER_VERTEX,
      fragmentShader: JADE_WATER_FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uShallowColor: { value: new THREE.Color(0x3ea899) },
        uMidColor: { value: new THREE.Color(0x1f7478) },
        uDeepColor: { value: new THREE.Color(0x124050) },
        uSunColor: { value: new THREE.Color(0xffe9b5) },
        uSkyTint: { value: new THREE.Color(0xb2d2df) },
        uNightMix: { value: 0 },
        uHalfExtent: { value: halfExtent },
      },
    });

    const mesh = new THREE.Mesh(planeGeo, this.waterShaderMat);
    mesh.position.y = WATER_LEVEL_Y;
    mesh.name = 'JadeRiverAndSea';
    disableRaycast(mesh);
    this.waterMesh = mesh;
    this.group.add(mesh);
  }

  private buildCloudSeaAndWaterfall(): void {
    const cloudRoot = new THREE.Group();
    cloudRoot.name = 'XianxiaCloudSeaAndWaterfall';

    const cloudLayers = this.softwareMode
      ? [{ y: 7.5, clearR: 64, opacity: 0.56, size: 460 }]
      : [
          { y: 5.0, clearR: 62, opacity: 0.6, size: 520 },
          { y: 13.0, clearR: 78, opacity: 0.46, size: 540 },
          { y: 22.0, clearR: 98, opacity: 0.34, size: 560 },
        ];

    for (const layer of cloudLayers) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: CLOUD_SEA_VERTEX,
        fragmentShader: CLOUD_SEA_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
          uCloudColor: { value: new THREE.Color(0xeaf2f5) },
          uSunTint: { value: new THREE.Color(0xfff1d6) },
          uOpacity: { value: layer.opacity },
          uInnerClearRadius: { value: layer.clearR },
        },
      });
      this.cloudSeaMats.push(mat);
      const plane = new THREE.PlaneGeometry(layer.size, layer.size, 1, 1);
      plane.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(plane, mat);
      m.position.y = layer.y;
      disableRaycast(m);
      cloudRoot.add(m);
    }

    this.waterfallMat = new THREE.ShaderMaterial({
      vertexShader: WATERFALL_VERTEX,
      fragmentShader: WATERFALL_FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uNightMix: { value: 0 },
      },
    });
    const wfMesh = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 42, 4, 8), this.waterfallMat);
    wfMesh.position.set(-3.2, 18.5, -67.5);
    wfMesh.rotation.x = -0.16;
    disableRaycast(wfMesh);
    cloudRoot.add(wfMesh);

    this.cloudSeaGroup = cloudRoot;
    this.group.add(cloudRoot);
  }

  /**
   * Builds the iconic carved Mountain Gate Paifang (`太南仙坊` 山门牌坊) framing the arrival vista.
   */
  private buildPaifangAndBaseLandmarks(
    _terrain: TerrainSummary,
    sampler: TerrainHeightSampler,
    structures: readonly PublicStructureSummary[],
    pbrSets: Record<PbrSetKey, PbrTextureSet>,
  ): void {
    const root = new THREE.Group();
    root.name = 'XianxiaPaifang';

    const matMarble = new THREE.MeshStandardMaterial({
      color: 0xf2eee4,
      map: pbrSets.flagstone.map,
      normalMap: this.softwareMode ? null : pbrSets.flagstone.normalMap,
      roughness: 0.72,
    });
    const matCinnabar = new THREE.MeshStandardMaterial({
      color: 0xe04d36,
      map: pbrSets.plaster.map,
      normalMap: this.softwareMode ? null : pbrSets.plaster.normalMap,
      roughness: 0.45,
      metalness: 0.06,
    });
    const matJadeRoof = new THREE.MeshStandardMaterial({
      color: 0x72b2ab,
      emissive: 0x16302d,
      emissiveIntensity: 0.35,
      map: pbrSets.roof.map,
      normalMap: this.softwareMode ? null : pbrSets.roof.normalMap,
      roughness: 0.42,
      metalness: 0.16,
      side: THREE.DoubleSide,
    });
    const matGold = new THREE.MeshStandardMaterial({
      color: 0xe6b84c,
      metalness: 0.82,
      roughness: 0.24,
    });

    const market =
      structures.find((s) => s.blueprint === 'market_hall') ??
      structures.find((s) => s.blueprint === 'bank' || s.blueprint === 'treasury') ??
      structures[0];

    const hubX = market ? market.x : 1;
    const hubZ = market ? market.z : 25;
    const gateX = hubX;
    const gateZ = Math.min(sampler.halfExtent - 11, hubZ + 16.2);
    const gateY = sampleTerrainHeight(sampler, gateX, gateZ);

    this.hubPos.set(hubX, sampleTerrainHeight(sampler, hubX, hubZ), hubZ);
    this.gatePos.set(gateX, gateY, gateZ);

    const paifang = new THREE.Group();
    paifang.position.set(gateX, gateY, gateZ);

    const pillarXs = [-4.2, -1.9, 1.9, 4.2];
    for (let i = 0; i < pillarXs.length; i += 1) {
      const px = pillarXs[i]!;
      const isInner = i === 1 || i === 2;
      const h = isInner ? 5.6 : 4.3;

      const baseLower = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.34, 1.12), matMarble);
      baseLower.position.set(px, 0.17, 0);
      baseLower.castShadow = true;
      baseLower.receiveShadow = true;
      const baseUpper = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.36, 0.84), matMarble);
      baseUpper.position.set(px, 0.52, 0);
      baseUpper.castShadow = true;
      baseUpper.receiveShadow = true;
      paifang.add(baseLower, baseUpper);

      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.24, h, 10), matCinnabar);
      col.position.set(px, 0.65 + h * 0.5, 0);
      col.castShadow = true;
      paifang.add(col);

      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.04, 6, 12), matGold);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(px, 0.72, 0);
      paifang.add(ring);
    }

    const lowerBeam = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.34, 0.42), matCinnabar);
    lowerBeam.position.set(0, 4.45, 0);
    const upperBeam = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.42, 0.46), matCinnabar);
    upperBeam.position.set(0, 5.75, 0);
    paifang.add(lowerBeam, upperBeam);

    const mainRoof = new THREE.Mesh(
      createCurvedXianxiaRoofGeometry(5.2, 1.85, 1.32, 0.38, 0.52),
      matJadeRoof,
    );
    mainRoof.position.set(0, 6.02, 0);
    mainRoof.castShadow = true;
    const mainSoffit = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.24, 1.15), matCinnabar);
    mainSoffit.position.set(0, 5.95, 0);
    paifang.add(mainRoof, mainSoffit);

    const ridgeGold = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.16, 0.16), matGold);
    ridgeGold.position.set(0, 7.36, 0);
    paifang.add(ridgeGold);

    for (const sx of [-3.1, 3.1] as const) {
      const sideRoof = new THREE.Mesh(
        createCurvedXianxiaRoofGeometry(2.7, 1.5, 0.92, 0.28, 0.44),
        matJadeRoof,
      );
      sideRoof.position.set(sx, 4.74, 0);
      sideRoof.castShadow = true;
      const sideSoffit = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.2, 0.92), matCinnabar);
      sideSoffit.position.set(sx, 4.68, 0);
      paifang.add(sideRoof, sideSoffit);
    }

    const plaqueTex = createCalligraphyPlaqueTexture('太南仙坊');
    this.plaqueTextures.push(plaqueTex);
    const plaqueMat = new THREE.MeshStandardMaterial({
      map: plaqueTex,
      roughness: 0.35,
      metalness: 0.25,
    });
    const plaqueFrame = new THREE.Mesh(new THREE.BoxGeometry(2.45, 0.92, 0.16), matGold);
    plaqueFrame.position.set(0, 5.25, 0.22);
    const plaqueFaceS = new THREE.Mesh(new THREE.PlaneGeometry(2.34, 0.82), plaqueMat);
    plaqueFaceS.position.set(0, 5.25, 0.31);
    const plaqueFaceN = new THREE.Mesh(new THREE.PlaneGeometry(2.34, 0.82), plaqueMat);
    plaqueFaceN.rotation.y = Math.PI;
    plaqueFaceN.position.set(0, 5.25, 0.13);
    paifang.add(plaqueFrame, plaqueFaceS, plaqueFaceN);

    disableRaycast(paifang);
    root.add(paifang);

    const arrivalZ = Math.min(sampler.halfExtent - 3.5, gateZ + 8.6);
    const arrivalY = sampleTerrainHeight(sampler, gateX - 0.5, arrivalZ);
    this.arrivalGatePos.set(gateX - 0.5, arrivalY + 1.92, arrivalZ);
    this.arrivalLookTarget.set(hubX, sampleTerrainHeight(sampler, hubX, hubZ) + 3.4, hubZ - 3.0);

    this.landmarksGroup = root;
    this.group.add(root);
  }

  /**
   * Populates the entire world with REAL sculpted 3D trees, cherry blossoms, pines, bamboo,
   * ferns, 3D meadow grass tufts, wildflowers, bushes, spirit crystals, mossy boulders & sculpted mountains!
   * ZERO cylinder trees, ZERO traffic-cone reeds, ZERO pink spheres!
   */
  private rebuildReal3DNature(): void {
    const pack = this.naturePack;
    const terrain = this.terrainData;
    const sampler = this.sampler;
    if (!pack || !terrain || !sampler) return;

    // Clear previous instanced resource & foliage groups
    for (const group of this.resourceGroups.values()) {
      for (const batch of group.batches) {
        this.group.remove(batch.mesh);
        batch.mesh.dispose();
      }
    }
    this.resourceGroups.clear();
    this.resourceLookup.clear();

    this.clearInstancedGroup(this.foliageGroup);
    this.foliageGroup = new THREE.Group();
    this.foliageGroup.name = 'Real3DFoliageAndGrass';

    this.clearInstancedGroup(this.mountainGroup);
    this.mountainGroup = new THREE.Group();
    this.mountainGroup.name = 'Real3DSculptedMountains';

    const helperScatter = (
      parent: THREE.Group,
      parts: readonly StaticMeshPart[],
      transforms: ReadonlyArray<{ x: number; y: number; z: number; s: number; rotY: number }>,
      castShadow: boolean,
    ): void => {
      if (parts.length === 0 || transforms.length === 0) return;
      for (const part of parts) {
        const inst = new THREE.InstancedMesh(part.geometry, part.material, transforms.length);
        inst.castShadow = castShadow && !this.softwareMode;
        inst.receiveShadow = true;
        disableRaycast(inst);
        for (let i = 0; i < transforms.length; i += 1) {
          const t = transforms[i]!;
          this.dummy.position.set(t.x, t.y, t.z);
          this.dummy.rotation.set(0, t.rotY, 0);
          this.dummy.scale.setScalar(t.s);
          this.dummy.updateMatrix();
          inst.setMatrixAt(i, this.dummy.matrix);
        }
        inst.instanceMatrix.needsUpdate = true;
        parent.add(inst);
      }
    };

    // 1. REAL Sculpted 3D Mountain Peaks & Ranges encircling the valley!
    const seed = terrain.seed;
    const peakTransforms: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    const rangeTransforms: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    for (let i = 0; i < 24; i += 1) {
      const ang = (i / 24) * Math.PI * 2 + deterministicHash(i, 5, seed) * 0.14;
      const dist = 88 + deterministicHash(i, 11, seed) * 26;
      const h = 38 + deterministicHash(i, 19, seed) * 34;
      peakTransforms.push({
        x: Math.cos(ang) * dist,
        y: -4.0,
        z: Math.sin(ang) * dist,
        s: h,
        rotY: ang + i * 1.1,
      });
    }
    for (let i = 0; i < 16; i += 1) {
      const ang = (i / 16) * Math.PI * 2 + 0.18;
      const dist = 144 + deterministicHash(i, 29, seed) * 38;
      const h = 62 + deterministicHash(i, 37, seed) * 48;
      rangeTransforms.push({
        x: Math.cos(ang) * dist,
        y: -6.0,
        z: Math.sin(ang) * dist,
        s: h,
        rotY: ang * 1.5,
      });
    }
    // Hero northern cliff behind waterfall
    peakTransforms.push({ x: -4, y: -4, z: -84, s: 58, rotY: 0.4 });
    helperScatter(this.mountainGroup, pack.mountainPeak, peakTransforms, false);
    helperScatter(this.mountainGroup, pack.mountainRange, rangeTransforms, false);
    this.group.add(this.mountainGroup);

    // 2. REAL 3D Resource Nodes (Trees, Cherry Blossoms, Pines, Bushes, Crystal Veins, Ore Rocks!)
    const byKind = new Map<ResourceKind, ResourceNode[]>();
    for (const kind of RESOURCE_KINDS) byKind.set(kind, []);
    for (const node of this.cachedResources) {
      if (node.kind === 'wild_game') continue; // Rendered as real animated Stag/Deer/Fox!
      if (
        (node.kind === 'oak_tree' || node.kind === 'pine_tree' || node.kind === 'berry_bush') &&
        this.isNearStructureOrAvenue(node.x, node.z, 4.4)
      ) {
        continue;
      }
      byKind.get(node.kind)?.push(node);
    }

    const pickPartsForKind = (kind: ResourceKind): readonly StaticMeshPart[] => {
      switch (kind) {
        case 'pine_tree':
          return pack.pineTrees[0] ?? [];
        case 'oak_tree':
          // Lush emerald mountain evergreens as primary canopy; pastel sakura & crimson maples are curated hero accents!
          return pack.pineTrees[1] ?? pack.pineTrees[0] ?? [];
        case 'berry_bush':
          return pack.flowerBushes;
        case 'stone_vein':
        case 'iron_vein':
          return pack.rockVein;
        case 'silver_vein':
          return pack.crystalJade;
        case 'gold_vein':
          return pack.crystalGold.length > 0 ? pack.crystalGold : pack.goldVein;
        case 'wild_game':
          return [];
      }
    };

    for (const kind of RESOURCE_KINDS) {
      const nodes = byKind.get(kind) ?? [];
      if (nodes.length === 0) continue;
      const parts = pickPartsForKind(kind);
      if (parts.length === 0) continue;

      const batches: ResourcePartBatch[] = parts.map((part) => {
        const mesh = new THREE.InstancedMesh(part.geometry, part.material, nodes.length);
        mesh.castShadow = !this.softwareMode && (kind === 'pine_tree' || kind === 'oak_tree');
        mesh.receiveShadow = true;
        disableRaycast(mesh);
        return { mesh, localOffsetY: 0, baseScale: 1 };
      });

      const ids: string[] = [];
      const idToIndex = new Map<string, number>();

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        ids.push(node.id);
        idToIndex.set(node.id, i);
        this.resourceLookup.set(node.id, { kind, index: i });

        const ratio =
          node.maxAmount > 0 ? Math.max(0, Math.min(1, node.amount / node.maxAmount)) : 0;
        const sizeJitter = 0.85 + deterministicHash(node.gx, node.gz, seed + 7) * 0.35;
        const scaleFactor = ratio <= 0.001 ? 0 : (0.5 + 0.5 * ratio) * sizeJitter;
        const groundY = this.sampleHeight(node.x, node.z);
        const yaw = ((i * 2.399963) % (Math.PI * 2)) + (node.gx % 5) * 0.25;

        for (const batch of batches) {
          this.dummy.position.set(node.x, groundY - 0.05, node.z);
          this.dummy.rotation.set(0, yaw, 0);
          this.dummy.scale.setScalar(scaleFactor);
          this.dummy.updateMatrix();
          batch.mesh.setMatrixAt(i, this.dummy.matrix);
        }
      }

      for (const batch of batches) {
        batch.mesh.instanceMatrix.needsUpdate = true;
        this.group.add(batch.mesh);
      }

      this.resourceGroups.set(kind, { kind, ids, idToIndex, nodes, batches });
    }

    // 3. REAL 3D Ambient Nature: Bamboo Groves, Twisted Trees, Cherry Blossoms, 3D Grass Tufts, Ferns, Wildflowers & Mossy Rocks!
    const { gridSize, tileSize, biomes } = terrain;
    const half = (gridSize * tileSize) / 2;

    const bambooA: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    const bambooB: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    const grassArr: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    const fernArr: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    const flowerArr: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    const twistedArr: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    const cherryAccentArr: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];
    const mossyRockArr: Array<{ x: number; y: number; z: number; s: number; rotY: number }> = [];

    const maxGrass = this.softwareMode ? 55 : 260;
    const maxFerns = this.softwareMode ? 26 : 120;
    const maxFlowers = this.softwareMode ? 26 : 110;
    const maxBamboo = this.softwareMode ? 30 : 110;
    const maxRocks = this.softwareMode ? 10 : 28;
    const maxCherryGroves = this.softwareMode ? 16 : 30;
    const maxMapleGroves = this.softwareMode ? 14 : 24;

    // Hero Blossoming Sakura Trees framing the 太南仙坊 Mountain Gate entrance (instant Xianxia wow!)
    for (const [ox, oz, s] of [
      [-6.8, -1.6, 1.08],
      [6.8, -1.4, 1.05],
      [-9.8, -7.8, 1.18],
      [10.2, -6.8, 1.12],
      [-7.4, -14.2, 1.06],
      [8.0, -15.5, 1.12],
    ] as const) {
      const wx = this.gatePos.x + ox;
      const wz = this.gatePos.z + oz;
      const wy = sampleTerrainHeight(sampler, wx, wz);
      if (wy > WATER_LEVEL_Y + 0.1) {
        cherryAccentArr.push({ x: wx, y: wy - 0.05, z: wz, s, rotY: ox * 1.4 });
      }
    }

    // Lush meadow grass tufts & wildflowers right along the approach roadside to 太南仙坊!
    for (let i = 0; i < (this.softwareMode ? 14 : 24); i += 1) {
      const side = i % 2 === 0 ? -1 : 1;
      const wx = this.gatePos.x + side * (4.2 + deterministicHash(i, 91, seed) * 5.2);
      const wz = this.gatePos.z - 6 + deterministicHash(i, 97, seed) * 18;
      const wy = sampleTerrainHeight(sampler, wx, wz);
      if (wy < WATER_LEVEL_Y + 0.1) continue;
      grassArr.push({ x: wx, y: wy, z: wz, s: 0.95 + (i % 3) * 0.2, rotY: i * 1.7 });
      if (i % 3 === 0) {
        flowerArr.push({ x: wx + side * 0.6, y: wy, z: wz + 0.4, s: 1.05, rotY: i * 2.1 });
      }
    }

    for (let gz = 2; gz < gridSize - 2; gz += 1) {
      for (let gx = 2; gx < gridSize - 2; gx += 1) {
        const biome = biomes[gz * gridSize + gx];
        if (biome === 'river') continue;

        const h = deterministicHash(gx, gz, seed + 131);
        const h2 = deterministicHash(gx + 37, gz + 83, seed + 17);
        const h3 = deterministicHash(gx + 71, gz + 19, seed + 53);

        // Organic sub-tile scatter jitter so grass, bamboo & trees NEVER align in rigid grid rows!
        const wx = (gx + 0.5 + (h2 - 0.5) * 0.85) * tileSize - half;
        const wz = (gz + 0.5 + (h3 - 0.5) * 0.85) * tileSize - half;
        const wy = sampleTerrainHeight(sampler, wx, wz);
        if (wy < WATER_LEVEL_Y + 0.1) continue;
        if (this.isNearStructureOrAvenue(wx, wz, 3.8)) continue;

        if (
          (biome === 'forest' || biome === 'meadow') &&
          h < 0.045 &&
          bambooA.length + bambooB.length < maxBamboo
        ) {
          const target = h2 > 0.5 ? bambooA : bambooB;
          target.push({ x: wx, y: wy - 0.05, z: wz, s: 0.85 + h2 * 0.45, rotY: h * 60 });
        } else if (biome === 'meadow' && h < 0.22 && grassArr.length < maxGrass) {
          grassArr.push({ x: wx, y: wy, z: wz, s: 0.8 + h2 * 0.55, rotY: h * 45 });
        } else if (biome === 'forest' && h < 0.16 && fernArr.length < maxFerns) {
          fernArr.push({ x: wx, y: wy, z: wz, s: 0.9 + h2 * 0.5, rotY: h * 50 });
        } else if (biome === 'meadow' && h > 0.87 && flowerArr.length < maxFlowers) {
          flowerArr.push({ x: wx, y: wy, z: wz, s: 0.85 + h2 * 0.45, rotY: h * 40 });
        } else if (biome === 'forest' && h > 0.955 && twistedArr.length < maxMapleGroves) {
          twistedArr.push({ x: wx, y: wy - 0.06, z: wz, s: 0.92 + h2 * 0.35, rotY: h * 30 });
        } else if (
          (biome === 'meadow' || biome === 'forest') &&
          h > 0.72 &&
          h < 0.738 &&
          cherryAccentArr.length < maxCherryGroves
        ) {
          cherryAccentArr.push({ x: wx, y: wy - 0.06, z: wz, s: 0.9 + h2 * 0.32, rotY: h * 38 });
        } else if (
          (biome === 'rockland' || biome === 'highland') &&
          h < 0.06 &&
          mossyRockArr.length < maxRocks
        ) {
          mossyRockArr.push({ x: wx, y: wy - 0.15, z: wz, s: 0.8 + h2 * 1.1, rotY: h * 35 });
        }
      }
    }

    helperScatter(this.foliageGroup, pack.bambooStalks[0] ?? [], bambooA, true);
    helperScatter(
      this.foliageGroup,
      pack.bambooStalks[1] ?? pack.bambooStalks[0] ?? [],
      bambooB,
      true,
    );
    helperScatter(this.foliageGroup, pack.grassTufts, grassArr, false);
    helperScatter(this.foliageGroup, pack.ferns, fernArr, false);
    helperScatter(this.foliageGroup, pack.wildflowers, flowerArr, false);
    helperScatter(this.foliageGroup, pack.twistedTrees[0] ?? [], twistedArr, true);
    helperScatter(
      this.foliageGroup,
      pack.cherryTrees[1] ?? pack.cherryTrees[0] ?? [],
      cherryAccentArr,
      true,
    );
    helperScatter(this.foliageGroup, pack.mossyRocks, mossyRockArr, false);

    this.group.add(this.foliageGroup);
  }

  /**
   * Mounts REAL sculpted 3D Bridges (`Bridge.glb`), Pier (`Dock_FirstAge.glb`),
   * Poly Haven Ornate Chinese Palace Lanterns (`chinese_chandelier`), Village Well, Barrels,
   * Crates, Carts, Banners & Antique Porcelain Vases around 太南仙坊!
   */
  private rebuildReal3DLandmarksAndProps(): void {
    const pack = this.structurePack;
    const terrain = this.terrainData;
    const sampler = this.sampler;
    if (!pack || !terrain || !sampler) return;

    if (this.streetPropsGroup) {
      this.group.remove(this.streetPropsGroup);
      this.streetPropsGroup = null;
    }

    const root = new THREE.Group();
    root.name = 'Real3DLandmarksAndProps';

    const placeClone = (
      tpl: THREE.Group | null,
      x: number,
      y: number,
      z: number,
      rotY = 0,
      scale = 1,
    ): void => {
      if (!tpl) return;
      const clone = tpl.clone(true);
      clone.position.set(x, y, z);
      clone.rotation.y = rotY;
      clone.scale.setScalar(scale);
      disableRaycast(clone);
      root.add(clone);
    };

    // 1. Mount REAL Poly Haven Chinese Palace Lanterns (`chinese_chandelier`) under Mountain Gate Paifang!
    if (pack.chineseLantern) {
      placeClone(
        pack.chineseLantern,
        this.gatePos.x - 3.1,
        this.gatePos.y + 3.6,
        this.gatePos.z + 0.3,
        0,
        0.95,
      );
      placeClone(
        pack.chineseLantern,
        this.gatePos.x + 3.1,
        this.gatePos.y + 3.6,
        this.gatePos.z + 0.3,
        0,
        0.95,
      );

      // Street lantern posts flanking the avenue with real ornate Chinese Palace Lanterns!
      const matPole = new THREE.MeshStandardMaterial({ color: 0x5c3624, roughness: 0.72 });
      const matArm = new THREE.MeshStandardMaterial({ color: 0xd94b34, roughness: 0.45 });
      for (const dz of [-4.5, 4.8] as const) {
        for (const side of [-3.6, 3.6] as const) {
          const lx = this.gatePos.x + side;
          const lz = this.gatePos.z + dz;
          const ly = sampleTerrainHeight(sampler, lx, lz);
          if (ly < WATER_LEVEL_Y + 0.1) continue;
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 3.4, 8), matPole);
          pole.position.set(lx, ly + 1.7, lz);
          const arm = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.08, 0.08), matArm);
          arm.position.set(lx + (side > 0 ? -0.36 : 0.36), ly + 3.32, lz);
          disableRaycast(pole);
          disableRaycast(arm);
          root.add(pole, arm);
          placeClone(pack.chineseLantern, lx + (side > 0 ? -0.72 : 0.72), ly + 2.38, lz, 0, 0.85);
        }
      }
    }

    // 2. Rich handcrafted street props along 太南仙坊 plaza & Mountain Gate approaches
    const propPlacements: Array<{
      model: THREE.Group | null;
      dx: number;
      dz: number;
      rotY: number;
      scale: number;
    }> = [
      { model: pack.porcelainVase, dx: -2.6, dz: 1.0, rotY: 0.3, scale: 1.15 },
      { model: pack.porcelainVase, dx: 2.6, dz: 1.0, rotY: -0.4, scale: 1.15 },
      { model: pack.well, dx: 4.4, dz: -5.4, rotY: 0.5, scale: 0.95 },
      { model: pack.cart, dx: -5.6, dz: 3.4, rotY: 0.65, scale: 1.0 },
      { model: pack.barrel, dx: -4.2, dz: -2.8, rotY: 0.2, scale: 1.0 },
      { model: pack.crate, dx: -4.9, dz: -3.2, rotY: 0.4, scale: 1.0 },
      { model: pack.barrel, dx: 4.5, dz: -2.4, rotY: 0.8, scale: 0.95 },
      { model: pack.chestIngots, dx: 3.8, dz: -2.8, rotY: -0.6, scale: 1.0 },
    ];
    for (const p of propPlacements) {
      const wx = this.gatePos.x + p.dx;
      const wz = this.gatePos.z + p.dz;
      const wy = sampleTerrainHeight(sampler, wx, wz);
      if (wy > WATER_LEVEL_Y + 0.08) {
        placeClone(p.model, wx, wy, wz, p.rotY, p.scale);
      }
    }

    // 3. REAL Sculpted Stone Arch Bridges (`Bridge.glb`) & Riverside Pier (`Dock_FirstAge.glb`) across every river ford!
    const { gridSize, tileSize, fords } = terrain;
    const half = (gridSize * tileSize) / 2;
    const visited = new Set<string>();
    const fordLookup = new Set(fords.map((f) => fordTileKey(f.gx, f.gz)));
    const clusters: Array<Array<{ gx: number; gz: number }>> = [];

    for (const f of fords) {
      const k = fordTileKey(f.gx, f.gz);
      if (visited.has(k)) continue;
      const queue = [f];
      const cluster: Array<{ gx: number; gz: number }> = [];
      visited.add(k);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        cluster.push(cur);
        for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nk = fordTileKey(cur.gx + dx, cur.gz + dz);
          if (fordLookup.has(nk) && !visited.has(nk)) {
            visited.add(nk);
            queue.push({ gx: cur.gx + dx, gz: cur.gz + dz });
          }
        }
      }
      clusters.push(cluster);
    }

    for (let cIdx = 0; cIdx < clusters.length; cIdx += 1) {
      const cluster = clusters[cIdx]!;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const cell of cluster) {
        minX = Math.min(minX, cell.gx);
        maxX = Math.max(maxX, cell.gx);
        minZ = Math.min(minZ, cell.gz);
        maxZ = Math.max(maxZ, cell.gz);
      }
      const cx = (minX + maxX + 1) * 0.5 * tileSize - half;
      const cz = (minZ + maxZ + 1) * 0.5 * tileSize - half;
      const spanX = (maxX - minX + 1) * tileSize + 2.6;

      if (pack.bridge) {
        const br = pack.bridge.clone(true);
        br.position.set(cx, WATER_LEVEL_Y + 0.02, cz);
        br.scale.set(spanX / 4.2, 1.15, 1.35);
        disableRaycast(br);
        root.add(br);
      }

      if (cIdx === 0 && pack.dock) {
        placeClone(pack.dock, cx - 2.4, WATER_LEVEL_Y - 0.15, cz + 5.8, Math.PI * 0.5, 1.1);
      }
    }

    this.streetPropsGroup = root;
    this.group.add(root);
  }

  /**
   * Spawns REAL animated 3D Stags, Deer, Spirit Foxes (for `wild_game` nodes) and Soaring Immortal Cranes!
   * ZERO brown potato capsules!
   */
  private rebuildReal3DWildlife(): void {
    const pack = this.wildlifePack;
    if (!pack || !this.sampler) return;
    this.clearWildlife();

    // 1. Animated Wildlife for `wild_game` resource nodes (Stag, Deer, Fox)
    const wildlifeRoot = new THREE.Group();
    wildlifeRoot.name = 'Real3DAnimatedWildlife';
    const animalPool: Array<{ asset: LoadedGltfAsset; height: number }> = [];
    if (pack.stag) animalPool.push({ asset: pack.stag, height: 1.75 });
    if (pack.deer) animalPool.push({ asset: pack.deer, height: 1.45 });
    if (pack.fox) animalPool.push({ asset: pack.fox, height: 0.78 });

    if (animalPool.length > 0) {
      const gameNodes = this.cachedResources
        .filter((n) => n.kind === 'wild_game')
        .slice(0, this.softwareMode ? 8 : 20);
      for (let i = 0; i < gameNodes.length; i += 1) {
        const node = gameNodes[i]!;
        const pick = animalPool[i % animalPool.length]!;
        const cloned = SkeletonUtils.clone(pick.asset.scene);
        const norm = normalizeModelToHeight(cloned, pick.height, this.softwareMode);
        norm.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.frustumCulled = false;
            obj.castShadow = !this.softwareMode;
            obj.receiveShadow = true;
          }
          disableRaycast(obj);
        });

        const gy = this.sampleHeight(node.x, node.z);
        norm.position.set(node.x, gy, node.z);
        norm.rotation.y = (i * 2.39996) % (Math.PI * 2);
        norm.visible = node.amount > 0;

        const mixer = new THREE.AnimationMixer(cloned);
        const clip =
          pick.asset.animations.find((a) => /eating|idle/i.test(a.name)) ??
          pick.asset.animations[0];
        if (clip) {
          const action = mixer.clipAction(clip);
          action.time = i * 0.6;
          action.play();
        }

        wildlifeRoot.add(norm);
        this.animatedWildlife.push({
          nodeId: node.id,
          root: norm,
          mixer,
          baseScale: 1,
          baseX: node.x,
          baseZ: node.z,
        });
      }
    }
    this.wildlifeGroup = wildlifeRoot;
    this.group.add(wildlifeRoot);

    // 2. Soaring White Immortal Cranes (`immortal_crane.glb`)
    if (pack.crane) {
      const cranesRoot = new THREE.Group();
      cranesRoot.name = 'ImmortalCranes';
      const clip = pack.crane.animations[0];
      const craneSpecs = [
        { cx: 4, cz: 10, r: 28, y: 21, speed: 0.16, phase: 0.2 },
        { cx: 8, cz: 16, r: 34, y: 24, speed: 0.14, phase: 1.5 },
        { cx: -12, cz: 22, r: 30, y: 26, speed: 0.15, phase: 2.9 },
        { cx: 18, cz: -14, r: 38, y: 29, speed: 0.12, phase: 4.1 },
        { cx: 0, cz: 30, r: 24, y: 18.5, speed: 0.18, phase: 0.85 },
        { cx: -6, cz: 18, r: 22, y: 16.5, speed: 0.17, phase: 3.7 },
      ];
      for (let i = 0; i < craneSpecs.length; i += 1) {
        const spec = craneSpecs[i]!;
        const clone = SkeletonUtils.clone(pack.crane.scene);
        clone.scale.setScalar(0.022);
        clone.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = false;
            obj.receiveShadow = false;
            disableRaycast(obj);
            if (obj.material instanceof THREE.MeshStandardMaterial) {
              const mat = obj.material.clone();
              mat.color.setHex(0xf8fafc);
              mat.roughness = 0.65;
              obj.material = mat;
            }
          }
        });
        const mixer = new THREE.AnimationMixer(clone);
        if (clip) {
          const act = mixer.clipAction(clip);
          act.time = i * 0.45;
          act.timeScale = 0.72 + (i % 3) * 0.1;
          act.play();
        }
        cranesRoot.add(clone);
        this.cranes.push({
          root: clone,
          mixer,
          orbitRadius: spec.r,
          orbitSpeed: spec.speed,
          baseY: spec.y,
          phase: spec.phase,
          centerX: spec.cx,
          centerZ: spec.cz,
        });
      }
      this.cranesGroup = cranesRoot;
      this.group.add(cranesRoot);
    }
  }
}
