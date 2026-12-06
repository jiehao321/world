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
  type LoadedGltfAsset,
  type PbrSetKey,
  type PbrTextureSet,
  type RockMeshTemplate,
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

    // Fresnel sky reflection on jade-emerald Xianxia water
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
    col *= mix(1.0, 0.55, uNightMix);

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
    waterCol *= mix(1.0, 0.55, uNightMix);
    float alpha = (0.58 + foam * 0.35 + plungeMist * 0.25) * edgeFade;
    gl_FragColor = vec4(waterCol, clamp(alpha, 0.0, 0.92));
  }
`;

/**
 * Generates a lightweight 256x256 RGBA terrain splat weight texture:
 *   R = Moss/Emerald Meadow (Poly Haven `moss`)
 *   G = Cliff Granite / Highland Rock (Poly Haven `cliff`)
 *   B = Ancient Chinese Flagstone Avenues & Courtyards (Poly Haven `flagstone`)
 *   A = Wet Riverbed / Sandy Bank Blend
 */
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

    // Precompute base biome weights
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

    // Paint ancient flagstone avenues & courtyards cleanly into the BLUE channel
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

      // Grand 太南仙坊 ceremonial north-south flagstone avenue & plaza
      ctx.strokeStyle = 'rgba(0, 0, 235, 0.95)';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(hx, hy - 14);
      ctx.lineTo(hx, hy + 34);
      ctx.stroke();

      // Connect nearby town structures to the hub with flagstone lanes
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

        // Stone courtyard pad beneath every building
        const rad =
          s.blueprint === 'market_hall' || s.blueprint === 'bank' || s.blueprint === 'treasury'
            ? 8.5
            : 5.5;
        ctx.fillStyle = 'rgba(0, 0, 240, 0.92)';
        ctx.beginPath();
        ctx.arc(sx, sy, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      // Connect hub to nearest river bridge ford
      if (fords.length > 0) {
        let bestDist = Infinity;
        let bestFord = fords[0]!;
        for (const f of fords) {
          const fx = (f.gx + 0.5) * tileSize - half;
          const fz = (f.gz + 0.5) * tileSize - half;
          const d = (fx - hub.x) ** 2 + (fz - hub.z) ** 2;
          if (d < bestDist) {
            bestDist = d;
            bestFord = f;
          }
        }
        const fx = (bestFord.gx + 0.5) * tileSize - half;
        const fz = (bestFord.gz + 0.5) * tileSize - half;
        const [px, py] = worldToPx(fx, fz);
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(px, py);
        ctx.stroke();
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
 * Realistic Chinese Xianxia Open-World Landscape (`《凡人修仙传》` inspired):
 * - Multi-texture real photographed CC0 PBR splat terrain (moss, cliff granite, ancient flagstones)
 * - Towering Karst/Huangshan emerald-ink mountain spires emerging from a swirling Sea of Clouds (`云海`)
 * - Cascading mountain waterfall (`飞瀑`) & Fresnel jade-emerald river (`碧玉灵溪`)
 * - Grand carved stone & vermilion Mountain Gate Paifang (`太南仙坊` 山门牌坊), arched white-marble moon bridges,
 *   glowing street lanterns, bamboo groves, gnarled cliff pines, spirit peach trees & crystal spirit-stone veins
 * - Photogrammetry mossy rocks & animated soaring white Immortal Cranes (`仙鹤`)
 */
export class TerrainMesh {
  readonly group = new THREE.Group();

  private sampler: TerrainHeightSampler | null = null;
  private terrainData: TerrainSummary | null = null;
  private pbrSets: Record<PbrSetKey, PbrTextureSet> | null = null;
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
  private karstGroup: THREE.Group | null = null;
  private cloudSeaGroup: THREE.Group | null = null;
  private cloudSeaMats: THREE.ShaderMaterial[] = [];
  private waterfallMat: THREE.ShaderMaterial | null = null;
  private landmarksGroup: THREE.Group | null = null;
  private mossyRocksGroup: THREE.Group | null = null;
  private cranesGroup: THREE.Group | null = null;
  private cranes: SoaringCrane[] = [];
  private barges: FloatingBarge[] = [];
  private ambientMeshes: THREE.InstancedMesh[] = [];
  private plaqueTextures: THREE.CanvasTexture[] = [];
  private resourceGroups = new Map<ResourceKind, ResourceKindGroup>();
  private resourceLookup = new Map<string, { kind: ResourceKind; index: number }>();

  private lastPaintedStructureSig = '';
  private readonly dummy = new THREE.Object3D();
  private elapsed = 0;

  // Exposed so WorldScene can place the 1st-person arrival vista directly facing the Mountain Gate & town avenue
  private arrivalGatePos = new THREE.Vector3(1, 0, 39);
  private arrivalLookTarget = new THREE.Vector3(1, 2.5, 25);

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

    const resourceTileSet = new Set<string>();
    const resourceList: ResourceNode[] = [];
    for (const node of resources) {
      resourceTileSet.add(`${node.gx},${node.gz}`);
      resourceList.push(node);
    }

    const structureList = Array.from(structures);
    this.lastPaintedStructureSig = this.computeStructureSig(structureList);

    this.buildPbrTerrainSurface(terrain, this.sampler, structureList, pbrSets);
    this.buildJadeWater(terrain);
    this.buildKarstMountainsAndCloudSea(terrain, pbrSets);
    this.buildXianxiaLandmarks(terrain, this.sampler, structureList, pbrSets);
    this.buildXianxiaResources(resourceList, structureList);
    this.buildXianxiaFlora(terrain, this.sampler, resourceTileSet, structureList);
  }

  /**
   * Scatters real CC0 photogrammetry mossy rocks (`rock_moss_set_01.gltf`) along riverbanks & cliffs.
   */
  applyMossyRocks(templates: readonly RockMeshTemplate[]): void {
    if (!this.terrainData || !this.sampler || templates.length === 0) return;
    if (this.mossyRocksGroup) {
      this.group.remove(this.mossyRocksGroup);
      // Skip disposing shared template geometries & materials owned by AssetLibrary
      this.mossyRocksGroup = null;
    }

    const rocksRoot = new THREE.Group();
    rocksRoot.name = 'PhotogrammetryMossyRocks';
    const { gridSize, tileSize, biomes, seed } = this.terrainData;
    const half = (gridSize * tileSize) / 2;

    const candidates: Array<{ x: number; y: number; z: number; scale: number; rotY: number }> = [];
    for (let gz = 2; gz < gridSize - 2; gz += 1) {
      for (let gx = 2; gx < gridSize - 2; gx += 1) {
        const biome = biomes[gz * gridSize + gx];
        if (biome !== 'rockland' && biome !== 'highland' && biome !== 'forest') continue;
        const h = deterministicHash(gx + 503, gz + 811, seed);
        if (h > 0.045) continue;
        const wx = (gx + 0.5) * tileSize - half + (h - 0.02) * 14;
        const wz = (gz + 0.5) * tileSize - half;
        const wy = this.sampler ? sampleTerrainHeight(this.sampler, wx, wz) : 0;
        if (wy < WATER_LEVEL_Y + 0.05) continue;
        candidates.push({
          x: wx,
          y: wy - 0.14,
          z: wz,
          scale: 0.75 + deterministicHash(gx, gz, seed + 17) * 1.45,
          rotY: h * Math.PI * 38,
        });
      }
    }

    // Sort templates by triangle count ascending so we use lean photogrammetry rock meshes first
    const sortedTemplates = [...templates].sort((a, b) => {
      const ca = a.geometry.index
        ? a.geometry.index.count
        : (a.geometry.attributes['position']?.count ?? 0);
      const cb = b.geometry.index
        ? b.geometry.index.count
        : (b.geometry.attributes['position']?.count ?? 0);
      return ca - cb;
    });
    const activeTemplates = this.softwareMode
      ? sortedTemplates.slice(0, 1)
      : sortedTemplates.slice(0, 3);
    const maxTotalRocks = this.softwareMode ? 8 : 26;
    const perVariant = Math.max(1, Math.floor(maxTotalRocks / activeTemplates.length));

    for (let t = 0; t < activeTemplates.length; t += 1) {
      const tpl = activeTemplates[t]!;
      const subset = candidates
        .filter((_, idx) => idx % activeTemplates.length === t)
        .slice(0, perVariant);
      if (subset.length === 0) continue;
      const inst = new THREE.InstancedMesh(tpl.geometry, tpl.material, subset.length);
      inst.castShadow = !this.softwareMode;
      inst.receiveShadow = true;
      disableRaycast(inst);
      for (let i = 0; i < subset.length; i += 1) {
        const c = subset[i]!;
        this.dummy.position.set(c.x, c.y, c.z);
        this.dummy.rotation.set(0, c.rotY, 0);
        this.dummy.scale.setScalar(c.scale);
        this.dummy.updateMatrix();
        inst.setMatrixAt(i, this.dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      rocksRoot.add(inst);
    }

    this.mossyRocksGroup = rocksRoot;
    this.group.add(rocksRoot);
  }

  /**
   * Spawns a flock of animated white Immortal Cranes (`Stork.glb`) gliding over the Karst peaks & sea of clouds.
   */
  applyCraneModel(asset: LoadedGltfAsset): void {
    this.clearCranes();
    const root = new THREE.Group();
    root.name = 'ImmortalCranes';
    const clip = asset.animations[0];

    const craneSpecs = [
      { cx: 4, cz: 10, r: 28, y: 21, speed: 0.16, phase: 0.2 },
      { cx: 8, cz: 16, r: 34, y: 24, speed: 0.14, phase: 1.5 },
      { cx: -12, cz: 22, r: 30, y: 26, speed: 0.15, phase: 2.9 },
      { cx: 18, cz: -14, r: 38, y: 29, speed: 0.12, phase: 4.1 },
      { cx: -22, cz: -8, r: 42, y: 31, speed: 0.13, phase: 5.2 },
      { cx: 0, cz: 30, r: 24, y: 18.5, speed: 0.18, phase: 0.85 },
      { cx: -6, cz: 18, r: 22, y: 16.5, speed: 0.17, phase: 3.7 },
    ];

    for (let i = 0; i < craneSpecs.length; i += 1) {
      const spec = craneSpecs[i]!;
      const clone = SkeletonUtils.clone(asset.scene);
      clone.scale.setScalar(0.022);
      // Tint gracefully to luminous Immortal White Crane plumage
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
      root.add(clone);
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

    this.cranesGroup = root;
    this.group.add(root);
  }

  syncStructureRoads(structures: Iterable<PublicStructureSummary>): void {
    if (!this.terrainData || !this.splatUniforms) return;
    const list = Array.from(structures);
    const sig = this.computeStructureSig(list);
    if (sig === this.lastPaintedStructureSig) return;
    this.lastPaintedStructureSig = sig;

    const nextSplat = buildTerrainSplatMap(this.terrainData, list);
    const prevSplat = this.splatTexture;
    this.splatTexture = nextSplat;
    this.splatUniforms.uSplatMap.value = nextSplat;
    prevSplat?.dispose();
  }

  updateResourceAmounts(deltas: readonly { id: string; amount: number }[]): void {
    const dirtyMeshes = new Set<THREE.InstancedMesh>();
    for (const delta of deltas) {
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
        const sx = (batch.scaleX ?? batch.baseScale) * scaleFactor;
        const sy = (batch.scaleY ?? batch.baseScale) * scaleFactor;
        const sz = (batch.scaleZ ?? batch.baseScale) * scaleFactor;
        const ox = batch.localOffsetX ?? 0;
        const oz = batch.localOffsetZ ?? 0;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        const wx = node.x + (ox * cosY - oz * sinY) * scaleFactor;
        const wz = node.z + (ox * sinY + oz * cosY) * scaleFactor;
        this.dummy.position.set(wx, groundY + batch.localOffsetY * scaleFactor, wz);
        this.dummy.rotation.set(batch.rotX ?? 0, yaw, batch.rotZ ?? 0);
        this.dummy.scale.set(sx, sy, sz);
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

    for (const barge of this.barges) {
      barge.group.position.y = barge.baseY + Math.sin(this.elapsed * 1.45 + barge.phase) * 0.04;
      barge.group.rotation.z = Math.sin(this.elapsed * 1.05 + barge.phase) * 0.03;
    }

    for (const crane of this.cranes) {
      crane.mixer.update(dt);
      const ang = this.elapsed * crane.orbitSpeed + crane.phase;
      const x = crane.centerX + Math.cos(ang) * crane.orbitRadius;
      const z = crane.centerZ + Math.sin(ang) * crane.orbitRadius;
      const y = crane.baseY + Math.sin(this.elapsed * 0.8 + crane.phase) * 1.2;
      crane.root.position.set(x, y, z);
      // Face tangent along flight orbit
      crane.root.rotation.y = -ang;
      crane.root.rotation.z = 0.14;
    }
  }

  dispose(): void {
    this.clear();
  }

  private clearCranes(): void {
    for (const crane of this.cranes) {
      crane.mixer.stopAllAction();
    }
    this.cranes.length = 0;
    if (this.cranesGroup) {
      this.group.remove(this.cranesGroup);
      // Only dispose cloned materials created for cranes; geometries belong to AssetLibrary
      this.cranesGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material) {
          disposeMaterial(obj.material);
        }
      });
      this.cranesGroup = null;
    }
  }

  private clear(): void {
    this.clearCranes();

    if (this.mossyRocksGroup) {
      this.group.remove(this.mossyRocksGroup);
      this.mossyRocksGroup.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          obj.dispose();
        }
      });
      this.mossyRocksGroup = null;
    }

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

    if (this.karstGroup) {
      this.group.remove(this.karstGroup);
      disposeObject3D(this.karstGroup);
      this.karstGroup = null;
    }
    this.waterfallMat = null;

    if (this.cloudSeaGroup) {
      this.group.remove(this.cloudSeaGroup);
      disposeObject3D(this.cloudSeaGroup);
      this.cloudSeaGroup = null;
    }
    this.cloudSeaMats.length = 0;

    if (this.landmarksGroup) {
      this.group.remove(this.landmarksGroup);
      disposeObject3D(this.landmarksGroup);
      this.landmarksGroup = null;
    }
    this.barges.length = 0;

    for (const tex of this.plaqueTextures) {
      tex.dispose();
    }
    this.plaqueTextures.length = 0;

    for (const mesh of this.ambientMeshes) {
      this.group.remove(mesh);
      mesh.dispose();
      mesh.geometry.dispose();
      disposeMaterial(mesh.material);
    }
    this.ambientMeshes.length = 0;

    for (const group of this.resourceGroups.values()) {
      for (const batch of group.batches) {
        this.group.remove(batch.mesh);
        batch.mesh.dispose();
        batch.mesh.geometry.dispose();
        disposeMaterial(batch.mesh.material);
      }
    }
    this.resourceGroups.clear();
    this.resourceLookup.clear();
  }

  private computeStructureSig(structures: readonly PublicStructureSummary[]): string {
    return structures.map((s) => `${s.id}:${s.gx},${s.gz}`).join('|');
  }

  /**
   * Builds the real-photo PBR splat terrain mesh using downloaded Poly Haven CC0 textures.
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

           // Subtle jade-emerald atmospheric tint on mountain moss for authentic Chinese Shan-Shui Xianxia feel
           mossTex *= vec3(0.82, 0.96, 0.84);
           cliffTex *= vec3(0.84, 0.88, 0.92);
           flagTex *= vec3(0.95, 0.93, 0.88);

           float slopeRock = smoothstep(0.92, 0.72, clamp(vTerrainWorldNormal.y, 0.0, 1.0));
           float wCliff = clamp(splat.g + slopeRock * 0.85, 0.0, 1.0);
           float wFlag = clamp(splat.b, 0.0, 1.0);
           float wWet = clamp(splat.a + smoothstep(0.18, -0.32, vTerrainElevation) * 0.65, 0.0, 1.0);

           vec3 blended = mix(mossTex, cliffTex, wCliff);
           blended = mix(blended, flagTex, wFlag * 0.94);
           vec3 riverbedCol = cliffTex * vec3(0.68, 0.76, 0.72);
           blended = mix(blended, riverbedCol, wWet * (1.0 - wFlag * 0.7));

           diffuseColor.rgb *= blended;
          `,
        );
    };
    mat.customProgramCacheKey = () => 'xianxia-pbr-splat-v1';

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
        uShallowColor: { value: new THREE.Color(0x3ba395) },
        uMidColor: { value: new THREE.Color(0x1f6e72) },
        uDeepColor: { value: new THREE.Color(0x123e4d) },
        uSunColor: { value: new THREE.Color(0xffe9b5) },
        uSkyTint: { value: new THREE.Color(0xa6c8d8) },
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

  /**
   * Builds towering 《凡人修仙传》 Karst / Huangshan vertical mountain spires (`奇峰怪石`),
   * a cascading mountain waterfall, and 3 swirling volumetric Sea of Clouds (`云海`) layers!
   */
  private buildKarstMountainsAndCloudSea(
    terrain: TerrainSummary,
    pbrSets: Record<PbrSetKey, PbrTextureSet>,
  ): void {
    const karstRoot = new THREE.Group();
    karstRoot.name = 'KarstMountainPeaks';
    const seed = terrain.seed;

    // Shared real photographed cliff PBR material with vertex color emerald-ink modulation
    const peakMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: pbrSets.cliff.map,
      normalMap: this.softwareMode ? null : pbrSets.cliff.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughness: 0.92,
      metalness: 0.04,
      vertexColors: true,
    });

    // Helper: creates an authentic Zhangjiajie / Huangshan flat-crested craggy Karst pillar (NO pointy cones!)
    const makeKarstPeak = (
      radius: number,
      height: number,
      seedOffset: number,
      sharpness = 0.82,
    ): THREE.Mesh => {
      const geo = new THREE.CylinderGeometry(radius * 0.44, radius, height, 12, 10, false);
      geo.translate(0, height * 0.5, 0);
      const pos = geo.attributes['position'] as THREE.BufferAttribute;
      const colors = new Float32Array(pos.count * 3);
      const cInk = new THREE.Color(0x52656b);
      const cJade = new THREE.Color(0x4a7a5c);
      const cMist = new THREE.Color(0x88a4aa);
      const tmp = new THREE.Color();

      for (let i = 0; i < pos.count; i += 1) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const hNorm = Math.max(0, Math.min(1, vy / height));
        const ang = Math.atan2(vz, vx);

        // Stepped Karst sandstone strata, vertical clefts & flat mesa summit crown
        const ridge =
          Math.sin(ang * 3 + seedOffset) * 0.28 +
          Math.cos(ang * 5 - seedOffset * 1.7) * 0.18 +
          Math.sin(hNorm * 14 + ang * 2) * 0.07;
        const taper = Math.pow(1 - hNorm * 0.42, sharpness);
        const radialScale = Math.max(0.36, (1 + ridge) * (0.58 + 0.42 * taper));

        pos.setX(i, vx * radialScale);
        pos.setZ(i, vz * radialScale);
        if (hNorm > 0.9) {
          // Asymmetric double-crest crag plateau
          pos.setY(i, vy + (Math.sin(ang * 2 + seedOffset) * 0.05 + 0.02) * height);
        }

        // Lush emerald pine-moss crown cap, weathered granite cliff faces, soft sea-of-clouds base
        if (hNorm < 0.24) {
          tmp.copy(cMist).lerp(cInk, hNorm / 0.24);
        } else if (hNorm > 0.72) {
          tmp.copy(cInk).lerp(cJade, (hNorm - 0.72) / 0.28);
        } else {
          tmp.copy(cInk).lerp(cJade, Math.max(0, ridge) * 0.55);
        }
        colors[i * 3] = tmp.r;
        colors[i * 3 + 1] = tmp.g;
        colors[i * 3 + 2] = tmp.b;
      }

      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, peakMat);
      disableRaycast(mesh);
      return mesh;
    };

    // Inner ring: dramatic towering Karst pillars & Huangshan crags framing the valley horizon
    const innerCount = 26;
    for (let i = 0; i < innerCount; i += 1) {
      const ang = (i / innerCount) * Math.PI * 2 + deterministicHash(i, 3, seed) * 0.16;
      const dist = 84 + deterministicHash(i, 7, seed) * 32;
      const height = 34 + deterministicHash(i, 13, seed) * 44;
      const radius = 14 + deterministicHash(i, 19, seed) * 14;
      const peak = makeKarstPeak(radius, height, i * 2.1 + seed * 0.01, 1.15);
      peak.position.set(Math.cos(ang) * dist, -3.5, Math.sin(ang) * dist);
      karstRoot.add(peak);

      // Twin jagged companion needle beside prominent peaks
      if (i % 2 === 0) {
        const sideAng = ang + 0.07;
        const sideDist = dist - 10;
        const spire = makeKarstPeak(radius * 0.56, height * 0.72, i * 3.7 + 11, 1.5);
        spire.position.set(Math.cos(sideAng) * sideDist, -3.5, Math.sin(sideAng) * sideDist);
        karstRoot.add(spire);
      }
    }

    // Outer colossal Shan-Shui mountain ring (65m - 125m soaring through the sea of clouds!)
    const outerCount = 18;
    for (let i = 0; i < outerCount; i += 1) {
      const ang = (i / outerCount) * Math.PI * 2 + 0.14;
      const dist = 148 + deterministicHash(i, 29, seed) * 48;
      const height = 66 + deterministicHash(i, 37, seed) * 58;
      const radius = 26 + deterministicHash(i, 41, seed) * 20;
      const peak = makeKarstPeak(radius, height, i * 4.3 + 5, 1.05);
      peak.position.set(Math.cos(ang) * dist, -5, Math.sin(ang) * dist);
      karstRoot.add(peak);
    }

    // Hero Iconic Northern Immortal Waterfall Peak (`飞瀑奇峰`) — directly visible behind 太南仙坊!
    const wfPeak = makeKarstPeak(24, 62, 77.7, 1.1);
    wfPeak.position.set(-4, -3, -84);
    karstRoot.add(wfPeak);

    // Animated cascading waterfall ribbon plunging down the cliff face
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
    karstRoot.add(wfMesh);

    this.karstGroup = karstRoot;
    this.group.add(karstRoot);

    // Swirling Volumetric Sea of Clouds (`云海`) around outer valley perimeter
    const cloudRoot = new THREE.Group();
    cloudRoot.name = 'XianxiaCloudSea';
    const cloudLayers = this.softwareMode
      ? [{ y: 7.2, clearR: 64, opacity: 0.58, size: 460 }]
      : [
          { y: 4.8, clearR: 62, opacity: 0.62, size: 520 },
          { y: 12.5, clearR: 78, opacity: 0.48, size: 540 },
          { y: 21.5, clearR: 98, opacity: 0.34, size: 560 },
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

    this.cloudSeaGroup = cloudRoot;
    this.group.add(cloudRoot);
  }

  /**
   * Builds authentic 《凡人修仙传》 architectural landmarks:
   * 1. Grand 3-Tier Carved Stone & Vermilion Mountain Gate Paifang (`太南仙坊` 山门牌坊)
   * 2. Glowing Vermilion Street Palace Lanterns (`宫灯路灯`) lining the main avenue
   * 3. Vaulted White-Marble Arched Moon Bridges (`白玉拱桥`) spanning every river ford
   * 4. Wooden Xianxia River Ferry Skiff (`乌篷灵舟`) moored beside the bridge quay
   */
  private buildXianxiaLandmarks(
    terrain: TerrainSummary,
    sampler: TerrainHeightSampler,
    structures: readonly PublicStructureSummary[],
    pbrSets: Record<PbrSetKey, PbrTextureSet>,
  ): void {
    const root = new THREE.Group();
    root.name = 'XianxiaLandmarks';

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
    const matDarkWood = new THREE.MeshStandardMaterial({
      color: 0x875f42,
      map: pbrSets.wood.map,
      roughness: 0.72,
    });
    const matJadeRoof = new THREE.MeshStandardMaterial({
      color: 0x6ea8a2,
      map: pbrSets.roof.map,
      normalMap: this.softwareMode ? null : pbrSets.roof.normalMap,
      roughness: 0.42,
      metalness: 0.16,
    });
    const matGold = new THREE.MeshStandardMaterial({
      color: 0xdba948,
      metalness: 0.82,
      roughness: 0.24,
    });
    const matLanternGlow = new THREE.MeshStandardMaterial({
      color: 0xffd28a,
      emissive: 0xff8c2b,
      emissiveIntensity: 2.2,
      roughness: 0.25,
    });

    // Helper: builds a glowing vermilion Chinese palace lantern (`宫灯`)
    const makePalaceLantern = (): THREE.Group => {
      const g = new THREE.Group();
      const capTop = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.12, 6), matGold);
      capTop.position.y = 0.22;
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.16, 0.34, 6), matLanternGlow);
      const capBot = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.08, 0.08, 6), matCinnabar);
      capBot.position.y = -0.2;
      const tassel = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.24, 5), matCinnabar);
      tassel.position.y = -0.35;
      g.add(capTop, body, capBot, tassel);
      return g;
    };

    // 1. Locate 太南仙坊 civic center to orient the Grand Mountain Gate Paifang & First-Person Arrival Vista
    const market =
      structures.find((s) => s.blueprint === 'market_hall') ??
      structures.find((s) => s.blueprint === 'bank' || s.blueprint === 'treasury') ??
      structures[0];

    const hubX = market ? market.x : 1;
    const hubZ = market ? market.z : 25;
    const gateX = hubX;
    // Place Mountain Gate cleanly south of the town farms (z = hubZ + 16.2) with unobstructed avenue!
    const gateZ = Math.min(sampler.halfExtent - 11, hubZ + 16.2);
    const gateY = sampleTerrainHeight(sampler, gateX, gateZ);

    // Build Grand 3-Bay Carved Mountain Gate Paifang (`太南仙坊` 山门牌坊)
    const paifang = new THREE.Group();
    paifang.position.set(gateX, gateY, gateZ);

    const pillarXs = [-4.2, -1.9, 1.9, 4.2];
    for (let i = 0; i < pillarXs.length; i += 1) {
      const px = pillarXs[i]!;
      const isInner = i === 1 || i === 2;
      const h = isInner ? 5.6 : 4.3;

      // Carved white-marble drum pedestal (`抱鼓石`)
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.72, 1.05), matMarble);
      base.position.set(px, 0.36, 0);
      base.castShadow = true;
      base.receiveShadow = true;
      paifang.add(base);

      // Towering cinnabar-lacquered timber column
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.24, h, 10), matCinnabar);
      col.position.set(px, 0.65 + h * 0.5, 0);
      col.castShadow = true;
      paifang.add(col);

      // Gilded collar ring
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.04, 6, 12), matGold);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(px, 0.72, 0);
      paifang.add(ring);
    }

    // Horizontal ornate lintel beams (`额枋`)
    const lowerBeam = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.34, 0.42), matCinnabar);
    lowerBeam.position.set(0, 4.45, 0);
    const upperBeam = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.42, 0.46), matCinnabar);
    upperBeam.position.set(0, 5.75, 0);
    paifang.add(lowerBeam, upperBeam);

    // Center & Flanking Sweeping Concave Flying-Eave Roofs (`三楼飞檐牌坊`)
    const mainRoof = new THREE.Mesh(
      createCurvedXianxiaRoofGeometry(5.6, 2.2, 1.35, 0.42, 0.58),
      matJadeRoof,
    );
    mainRoof.position.set(0, 6.0, 0);
    mainRoof.castShadow = true;
    paifang.add(mainRoof);

    const ridgeGold = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.16, 0.16), matGold);
    ridgeGold.position.set(0, 7.36, 0);
    paifang.add(ridgeGold);

    for (const sx of [-3.1, 3.1] as const) {
      const sideRoof = new THREE.Mesh(
        createCurvedXianxiaRoofGeometry(2.9, 1.75, 0.95, 0.3, 0.48),
        matJadeRoof,
      );
      sideRoof.position.set(sx, 4.75, 0);
      sideRoof.castShadow = true;
      paifang.add(sideRoof);

      // Hanging glowing vermilion palace lanterns under flanking eaves
      const lantern = makePalaceLantern();
      lantern.position.set(sx, 4.15, 0.35);
      paifang.add(lantern);
    }

    // Gilded Calligraphy Plaque (`太南仙坊`) mounted facing both north & south
    const plaqueTex = createCalligraphyPlaqueTexture('太南仙坊');
    this.plaqueTextures.push(plaqueTex);
    const plaqueMat = new THREE.MeshStandardMaterial({
      map: plaqueTex,
      roughness: 0.38,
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

    // Street Palace Lantern Posts lining the avenue from Paifang right up to 万宝楼
    for (const dz of [-4.2, -9.2, 4.5] as const) {
      for (const side of [-3.3, 3.3] as const) {
        const lx = gateX + side;
        const lz = gateZ + dz;
        const ly = sampleTerrainHeight(sampler, lx, lz);
        if (ly < WATER_LEVEL_Y + 0.1) continue;
        const postGroup = new THREE.Group();
        postGroup.position.set(lx, ly, lz);
        const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.42, 6), matMarble);
        plinth.position.y = 0.21;
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 3.2, 8), matDarkWood);
        pole.position.y = 1.8;
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.08, 0.08), matCinnabar);
        arm.position.set(side > 0 ? -0.32 : 0.32, 3.25, 0);
        const ltn = makePalaceLantern();
        ltn.position.set(side > 0 ? -0.62 : 0.62, 2.9, 0);
        postGroup.add(plinth, pole, arm, ltn);
        disableRaycast(postGroup);
        root.add(postGroup);
      }
    }

    // Store dramatic human eye-level 1st-person arrival vista right in front of the Mountain Gate!
    const arrivalZ = Math.min(sampler.halfExtent - 3.5, gateZ + 8.6);
    const arrivalY = sampleTerrainHeight(sampler, gateX - 0.5, arrivalZ);
    this.arrivalGatePos.set(gateX - 0.5, arrivalY + 1.92, arrivalZ);
    this.arrivalLookTarget.set(hubX, sampleTerrainHeight(sampler, hubX, hubZ) + 3.4, hubZ - 3.0);

    // 2. Vaulted White-Marble Arched Moon Bridges (`白玉拱桥`) across every river ford cluster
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
      const spanX = (maxX - minX + 1) * tileSize + 2.4;
      const spanZ = (maxZ - minZ + 1) * tileSize + 1.0;

      const bridge = new THREE.Group();
      bridge.position.set(cx, WATER_LEVEL_Y + 0.14, cz);

      // Arched segmented white-marble moon-bridge deck
      const steps = 9;
      for (let s = 0; s < steps; s += 1) {
        const t = (s + 0.5) / steps - 0.5; // -0.5..0.5
        const archY = Math.cos(t * Math.PI) * 0.82;
        const tilt = Math.sin(t * Math.PI) * 0.24;
        const segW = spanX / steps + 0.12;
        const slab = new THREE.Mesh(new THREE.BoxGeometry(segW, 0.28, spanZ), matMarble);
        slab.position.set(t * spanX, archY + 0.18, 0);
        slab.rotation.z = -tilt;
        slab.castShadow = true;
        slab.receiveShadow = true;
        bridge.add(slab);

        // Carved marble balustrades on both edges
        for (const side of [-1, 1] as const) {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(segW, 0.62, 0.16), matMarble);
          rail.position.set(t * spanX, archY + 0.58, side * (spanZ * 0.48));
          rail.rotation.z = -tilt;
          bridge.add(rail);
        }
      }

      // 4 carved corner lotus-lantern pillars at bridge entrances
      for (const endX of [-spanX * 0.48, spanX * 0.48] as const) {
        for (const sideZ of [-spanZ * 0.48, spanZ * 0.48] as const) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.65, 0.32), matMarble);
          post.position.set(endX, 0.9, sideZ);
          const ltn = makePalaceLantern();
          ltn.scale.setScalar(0.75);
          ltn.position.set(endX, 1.98, sideZ);
          bridge.add(post, ltn);
        }
      }

      disableRaycast(bridge);
      root.add(bridge);

      // Moored Xianxia black-canopy river skiff (`乌篷灵舟`) beside the bridge
      if (cIdx === 0) {
        const boat = new THREE.Group();
        const hull = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.36, 1.1), matDarkWood);
        hull.position.y = 0.14;
        const canopy = new THREE.Mesh(
          new THREE.CylinderGeometry(0.58, 0.62, 1.7, 8, 1, false, 0, Math.PI),
          matJadeRoof,
        );
        canopy.rotation.z = Math.PI / 2;
        canopy.position.set(0, 0.36, 0);
        const bowLantern = makePalaceLantern();
        bowLantern.scale.setScalar(0.6);
        bowLantern.position.set(1.55, 0.72, 0);
        boat.add(hull, canopy, bowLantern);
        boat.position.set(cx - 2.2, WATER_LEVEL_Y + 0.04, cz + spanZ * 0.95);
        boat.rotation.y = 0.25;
        disableRaycast(boat);
        root.add(boat);
        this.barges.push({ group: boat, baseY: WATER_LEVEL_Y + 0.04, phase: 0.7 });
      }
    }

    this.landmarksGroup = root;
    this.group.add(root);
  }

  /**
   * Renders all 8 gameplay resource node types with authentic 《凡人修仙传》 Xianxia artistry:
   * - `pine_tree`: Gnarled Huangshan Cliff Pines (`迎客松`)
   * - `oak_tree`: Blossoming Spirit Peach Trees (`灵桃仙树`)
   * - `silver_vein` / `gold_vein`: Glowing Crystalline Spirit-Stone Veins (`中品/上品灵石矿脉`)
   */
  private buildXianxiaResources(
    resources: readonly ResourceNode[],
    structures: readonly PublicStructureSummary[],
  ): void {
    const byKind = new Map<ResourceKind, ResourceNode[]>();
    for (const kind of RESOURCE_KINDS) {
      byKind.set(kind, []);
    }
    const isBlockedByTown = (nx: number, nz: number): boolean => {
      // Keep ceremonial Paifang approach avenue clean of stray bushes/trees
      if (
        Math.abs(nx - this.arrivalGatePos.x) < 5.5 &&
        nz > this.arrivalLookTarget.z &&
        nz < this.arrivalGatePos.z + 2
      ) {
        return true;
      }
      for (const s of structures) {
        const dx = nx - s.x;
        const dz = nz - s.z;
        if (dx * dx + dz * dz < 4.2 * 4.2) return true;
      }
      return false;
    };
    for (const node of resources) {
      if (
        (node.kind === 'oak_tree' || node.kind === 'pine_tree' || node.kind === 'berry_bush') &&
        isBlockedByTown(node.x, node.z)
      ) {
        continue;
      }
      byKind.get(node.kind)?.push(node);
    }

    for (const kind of RESOURCE_KINDS) {
      const nodes = byKind.get(kind) ?? [];
      if (nodes.length === 0) continue;

      const batches = this.createResourceBatchesForKind(kind, nodes.length);
      const ids: string[] = [];
      const idToIndex = new Map<string, number>();

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        ids.push(node.id);
        idToIndex.set(node.id, i);
        this.resourceLookup.set(node.id, { kind, index: i });

        const ratio =
          node.maxAmount > 0 ? Math.max(0, Math.min(1, node.amount / node.maxAmount)) : 0;
        const scaleFactor = ratio <= 0.001 ? 0 : 0.45 + 0.55 * ratio;
        const groundY = this.sampleHeight(node.x, node.z);
        const yaw = ((i * 2.399963) % (Math.PI * 2)) + (node.gx % 5) * 0.25;

        for (const batch of batches) {
          const sx = (batch.scaleX ?? batch.baseScale) * scaleFactor;
          const sy = (batch.scaleY ?? batch.baseScale) * scaleFactor;
          const sz = (batch.scaleZ ?? batch.baseScale) * scaleFactor;
          const ox = batch.localOffsetX ?? 0;
          const oz = batch.localOffsetZ ?? 0;
          const cosY = Math.cos(yaw);
          const sinY = Math.sin(yaw);
          const wx = node.x + (ox * cosY - oz * sinY) * scaleFactor;
          const wz = node.z + (ox * sinY + oz * cosY) * scaleFactor;
          this.dummy.position.set(wx, groundY + batch.localOffsetY * scaleFactor, wz);
          this.dummy.rotation.set(batch.rotX ?? 0, yaw, batch.rotZ ?? 0);
          this.dummy.scale.set(sx, sy, sz);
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
  }

  private createResourceBatchesForKind(kind: ResourceKind, count: number): ResourcePartBatch[] {
    const mkMesh = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      castShadow = !this.softwareMode,
    ): THREE.InstancedMesh => {
      const m = new THREE.InstancedMesh(geo, mat, count);
      m.castShadow = castShadow;
      m.receiveShadow = true;
      disableRaycast(m);
      return m;
    };

    const woodMap = this.pbrSets?.wood.map ?? null;
    const cliffMap = this.pbrSets?.cliff.map ?? null;

    switch (kind) {
      case 'pine_tree': {
        // Gnarled Huangshan Cliff Pine (`迎客松`) with gracefully leaning trunk & horizontal emerald foliage pads
        const trunkMat = new THREE.MeshStandardMaterial({
          color: 0x5c4636,
          map: woodMap,
          roughness: 0.92,
        });
        const padDark = new THREE.MeshStandardMaterial({ color: 0x1e4a38, roughness: 0.84 });
        const padMid = new THREE.MeshStandardMaterial({ color: 0x2c6148, roughness: 0.82 });
        return [
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.14, 0.3, 3.6, 7), trunkMat),
            localOffsetY: 1.72,
            baseScale: 1,
            rotZ: 0.12,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.9, 1.65, 0.55, 8), padDark),
            localOffsetX: -0.35,
            localOffsetY: 3.15,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.75, 1.35, 0.5, 8), padMid),
            localOffsetX: 0.42,
            localOffsetY: 3.85,
            localOffsetZ: 0.25,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.45, 0.98, 0.46, 8), padMid),
            localOffsetX: -0.1,
            localOffsetY: 4.5,
            baseScale: 1,
          },
        ];
      }
      case 'oak_tree': {
        // Ancient Xianxia Mountain Camphor & Blossom Tree (`古樟灵树` — natural layered emerald canopy + subtle pale petals, NO pink balloons!)
        const trunkMat = new THREE.MeshStandardMaterial({
          color: 0x6b523e,
          map: woodMap,
          roughness: 0.88,
        });
        const canopyDeep = new THREE.MeshStandardMaterial({ color: 0x2a5c46, roughness: 0.82 });
        const canopyLight = new THREE.MeshStandardMaterial({ color: 0x417a59, roughness: 0.8 });
        const blossomAccent = new THREE.MeshStandardMaterial({ color: 0xead0d8, roughness: 0.78 });
        return [
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.14, 0.3, 3.2, 7), trunkMat),
            localOffsetY: 1.55,
            baseScale: 1,
            rotZ: -0.07,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.75, 1.72, 0.62, 9), canopyDeep),
            localOffsetY: 3.15,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.55, 1.32, 0.54, 9), canopyLight),
            localOffsetX: 0.55,
            localOffsetY: 3.72,
            localOffsetZ: 0.28,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.35, 0.82, 0.38, 8), blossomAccent),
            localOffsetX: -0.45,
            localOffsetY: 4.18,
            localOffsetZ: -0.2,
            baseScale: 1,
          },
        ];
      }
      case 'berry_bush': {
        // Delicate Low Mountain Spirit-Herb Tufts (`灵草丛`, NO giant green eggs!)
        const leafMat = new THREE.MeshStandardMaterial({ color: 0x356e4d, roughness: 0.84 });
        const herbGlow = new THREE.MeshStandardMaterial({
          color: 0xbefdf0,
          emissive: 0x2dd4bf,
          emissiveIntensity: 1.05,
          roughness: 0.3,
        });
        return [
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.45, 0.58, 0.32, 7), leafMat, false),
            localOffsetY: 0.16,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.OctahedronGeometry(0.11, 0), herbGlow, false),
            localOffsetX: 0.2,
            localOffsetY: 0.42,
            localOffsetZ: 0.12,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.OctahedronGeometry(0.1, 0), herbGlow, false),
            localOffsetX: -0.18,
            localOffsetY: 0.38,
            localOffsetZ: -0.12,
            baseScale: 1,
          },
        ];
      }
      case 'wild_game': {
        // White-spotted Forest Spirit Deer (`灵鹿`)
        const coatMat = new THREE.MeshStandardMaterial({ color: 0xa67a52, roughness: 0.85 });
        const antlerMat = new THREE.MeshStandardMaterial({ color: 0xe6d6b8, roughness: 0.7 });
        return [
          {
            mesh: mkMesh(new THREE.CapsuleGeometry(0.24, 0.56, 4, 8), coatMat, false),
            localOffsetY: 0.68,
            baseScale: 1,
            rotX: Math.PI / 2,
          },
          {
            mesh: mkMesh(new THREE.SphereGeometry(0.2, 8, 6), coatMat, false),
            localOffsetY: 1.06,
            localOffsetZ: 0.44,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.ConeGeometry(0.06, 0.38, 5), antlerMat, false),
            localOffsetX: 0.1,
            localOffsetY: 1.32,
            localOffsetZ: 0.44,
            baseScale: 1,
            rotZ: -0.3,
          },
          {
            mesh: mkMesh(new THREE.ConeGeometry(0.06, 0.38, 5), antlerMat, false),
            localOffsetX: -0.1,
            localOffsetY: 1.32,
            localOffsetZ: 0.44,
            baseScale: 1,
            rotZ: 0.3,
          },
        ];
      }
      case 'stone_vein': {
        const rockMat = new THREE.MeshStandardMaterial({
          color: 0x868c8f,
          map: cliffMap,
          roughness: 0.9,
        });
        return [
          {
            mesh: mkMesh(new THREE.DodecahedronGeometry(0.92, 0), rockMat),
            localOffsetY: 0.48,
            baseScale: 1,
            scaleX: 1.25,
            scaleY: 0.85,
            scaleZ: 1.1,
          },
          {
            mesh: mkMesh(new THREE.DodecahedronGeometry(0.55, 0), rockMat),
            localOffsetX: 0.65,
            localOffsetY: 0.28,
            localOffsetZ: 0.3,
            baseScale: 1,
          },
        ];
      }
      case 'iron_vein': {
        // Dark Xuan-Iron Ore (`玄铁矿脉`)
        const rockMat = new THREE.MeshStandardMaterial({
          color: 0x454e59,
          map: cliffMap,
          roughness: 0.85,
        });
        const ironMat = new THREE.MeshStandardMaterial({
          color: 0x7b93a8,
          metalness: 0.72,
          roughness: 0.32,
        });
        return [
          {
            mesh: mkMesh(new THREE.DodecahedronGeometry(0.95, 0), rockMat),
            localOffsetY: 0.5,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.OctahedronGeometry(0.38, 0), ironMat),
            localOffsetX: 0.42,
            localOffsetY: 0.82,
            baseScale: 1,
          },
        ];
      }
      case 'silver_vein': {
        // Luminous Cyan-Jade Spirit-Stone Vein (`中品灵石矿脉`!)
        const rockMat = new THREE.MeshStandardMaterial({
          color: 0x3b484f,
          map: cliffMap,
          roughness: 0.86,
        });
        const jadeCrystal = new THREE.MeshStandardMaterial({
          color: 0xaef8ff,
          emissive: 0x22d3ee,
          emissiveIntensity: 1.45,
          metalness: 0.25,
          roughness: 0.14,
        });
        return [
          {
            mesh: mkMesh(new THREE.DodecahedronGeometry(0.96, 0), rockMat),
            localOffsetY: 0.45,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.05, 0.24, 1.45, 6), jadeCrystal),
            localOffsetX: 0.12,
            localOffsetY: 1.05,
            baseScale: 1,
            rotZ: -0.18,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.04, 0.18, 1.05, 6), jadeCrystal),
            localOffsetX: -0.35,
            localOffsetY: 0.82,
            localOffsetZ: 0.22,
            baseScale: 1,
            rotZ: 0.32,
          },
        ];
      }
      case 'gold_vein': {
        // Radiant Golden-Amber Top-Grade Spirit-Stone Vein (`上品灵石矿脉`!)
        const rockMat = new THREE.MeshStandardMaterial({
          color: 0x3f372e,
          map: cliffMap,
          roughness: 0.86,
        });
        const goldCrystal = new THREE.MeshStandardMaterial({
          color: 0xffe699,
          emissive: 0xf59e0b,
          emissiveIntensity: 1.65,
          metalness: 0.42,
          roughness: 0.16,
        });
        return [
          {
            mesh: mkMesh(new THREE.DodecahedronGeometry(1.0, 0), rockMat),
            localOffsetY: 0.48,
            baseScale: 1,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.06, 0.26, 1.6, 6), goldCrystal),
            localOffsetX: 0.08,
            localOffsetY: 1.15,
            baseScale: 1,
            rotZ: 0.15,
          },
          {
            mesh: mkMesh(new THREE.CylinderGeometry(0.04, 0.19, 1.12, 6), goldCrystal),
            localOffsetX: -0.34,
            localOffsetY: 0.85,
            localOffsetZ: -0.2,
            baseScale: 1,
            rotZ: -0.34,
          },
        ];
      }
    }
  }

  /**
   * Scatters emerald Chinese Bamboo Groves (`翠竹林`) and riverside lotus reeds organically
   * across empty tiles to complete the 《凡人修仙传》 Xianxia atmosphere!
   */
  private buildXianxiaFlora(
    terrain: TerrainSummary,
    sampler: TerrainHeightSampler,
    resourceTileSet: ReadonlySet<string>,
    structures: readonly PublicStructureSummary[],
  ): void {
    const { gridSize, tileSize, biomes, seed } = terrain;
    const half = (gridSize * tileSize) / 2;

    const blockedTiles = new Set<string>(resourceTileSet);
    for (const s of structures) {
      for (let dz = -2; dz <= 2; dz += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          blockedTiles.add(`${s.gx + dx},${s.gz + dz}`);
        }
      }
    }

    const bambooStalks: Array<{
      x: number;
      y: number;
      z: number;
      h: number;
      lean: number;
      rot: number;
    }> = [];
    const reeds: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [];

    for (let gz = 2; gz < gridSize - 2; gz += 1) {
      for (let gx = 2; gx < gridSize - 2; gx += 1) {
        const key = `${gx},${gz}`;
        if (blockedTiles.has(key)) continue;
        const biome = biomes[gz * gridSize + gx];
        if (biome === 'river') continue;

        const wx = (gx + 0.5) * tileSize - half;
        const wz = (gz + 0.5) * tileSize - half;
        const wy = sampleTerrainHeight(sampler, wx, wz);
        if (wy < WATER_LEVEL_Y + 0.08) continue;

        const h = deterministicHash(gx, gz, seed + 131);
        if ((biome === 'forest' || biome === 'meadow') && h < 0.085 && bambooStalks.length < 260) {
          // Spawn a cluster of 3 slender emerald bamboo stalks (`翠竹`)
          for (let k = 0; k < 3; k += 1) {
            const ox = (deterministicHash(gx + k * 7, gz, seed) - 0.5) * 1.1;
            const oz = (deterministicHash(gx, gz + k * 11, seed) - 0.5) * 1.1;
            bambooStalks.push({
              x: wx + ox,
              y: sampleTerrainHeight(sampler, wx + ox, wz + oz),
              z: wz + oz,
              h: 3.4 + deterministicHash(gx + k, gz + k, seed + 19) * 2.8,
              lean: (deterministicHash(gx, gz + k, seed + 29) - 0.5) * 0.14,
              rot: h * Math.PI * 19 + k,
            });
          }
        } else if (wy < 0.42 && h < 0.24 && reeds.length < 180) {
          reeds.push({
            x: wx,
            y: wy,
            z: wz,
            s: 0.8 + h * 1.8,
            rot: h * Math.PI * 13,
          });
        }
      }
    }

    if (bambooStalks.length > 0) {
      const stalkMat = new THREE.MeshStandardMaterial({ color: 0x458a54, roughness: 0.5 });
      const leafMat = new THREE.MeshStandardMaterial({ color: 0x4f965d, roughness: 0.72 });
      const stalkMesh = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(0.05, 0.068, 1, 6),
        stalkMat,
        bambooStalks.length,
      );
      // Graceful splayed horizontal bamboo foliage spray (NOT spiky arrowhead cones!)
      const leafMesh = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(0.75, 0.28, 0.36, 7),
        leafMat,
        bambooStalks.length,
      );
      stalkMesh.castShadow = !this.softwareMode;
      leafMesh.castShadow = false;
      disableRaycast(stalkMesh);
      disableRaycast(leafMesh);

      for (let i = 0; i < bambooStalks.length; i += 1) {
        const b = bambooStalks[i]!;
        this.dummy.position.set(b.x, b.y + b.h * 0.5, b.z);
        this.dummy.rotation.set(b.lean, b.rot, b.lean * 0.7);
        this.dummy.scale.set(1, b.h, 1);
        this.dummy.updateMatrix();
        stalkMesh.setMatrixAt(i, this.dummy.matrix);

        this.dummy.position.set(b.x + b.lean * 0.6, b.y + b.h * 0.88, b.z);
        this.dummy.rotation.set(0, b.rot, 0);
        this.dummy.scale.set(1.1, 1.0, 1.1);
        this.dummy.updateMatrix();
        leafMesh.setMatrixAt(i, this.dummy.matrix);
      }
      stalkMesh.instanceMatrix.needsUpdate = true;
      leafMesh.instanceMatrix.needsUpdate = true;
      this.ambientMeshes.push(stalkMesh, leafMesh);
      this.group.add(stalkMesh, leafMesh);
    }

    if (reeds.length > 0) {
      const reedMat = new THREE.MeshStandardMaterial({ color: 0x4f7d4e, roughness: 0.82 });
      const reedMesh = new THREE.InstancedMesh(
        new THREE.ConeGeometry(0.24, 1.05, 5),
        reedMat,
        reeds.length,
      );
      disableRaycast(reedMesh);
      for (let i = 0; i < reeds.length; i += 1) {
        const r = reeds[i]!;
        this.dummy.position.set(r.x, r.y + 0.42 * r.s, r.z);
        this.dummy.rotation.set(0, r.rot, 0);
        this.dummy.scale.setScalar(r.s);
        this.dummy.updateMatrix();
        reedMesh.setMatrixAt(i, this.dummy.matrix);
      }
      reedMesh.instanceMatrix.needsUpdate = true;
      this.ambientMeshes.push(reedMesh);
      this.group.add(reedMesh);
    }
  }
}
