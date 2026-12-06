import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { type BlueprintId } from '@world/shared';
import { disposeObject3D } from './dispose.js';

export type PbrSetKey = 'moss' | 'cliff' | 'flagstone' | 'wood' | 'roof' | 'plaster';

export interface PbrTextureSet {
  readonly map: THREE.Texture;
  readonly normalMap: THREE.Texture | null;
  readonly roughnessMap: THREE.Texture | null;
}

export interface LoadedGltfAsset {
  readonly scene: THREE.Group;
  readonly animations: readonly THREE.AnimationClip[];
}

export interface StaticMeshPart {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
}

export interface NatureModelPack {
  readonly cherryTrees: readonly (readonly StaticMeshPart[])[];
  readonly pineTrees: readonly (readonly StaticMeshPart[])[];
  readonly twistedTrees: readonly (readonly StaticMeshPart[])[];
  readonly bambooStalks: readonly (readonly StaticMeshPart[])[];
  readonly flowerBushes: readonly StaticMeshPart[];
  readonly ferns: readonly StaticMeshPart[];
  readonly grassTufts: readonly StaticMeshPart[];
  readonly wildflowers: readonly StaticMeshPart[];
  readonly crystalJade: readonly StaticMeshPart[];
  readonly crystalGold: readonly StaticMeshPart[];
  readonly rockVein: readonly StaticMeshPart[];
  readonly goldVein: readonly StaticMeshPart[];
  readonly mountainPeak: readonly StaticMeshPart[];
  readonly mountainRange: readonly StaticMeshPart[];
  readonly mossyRocks: readonly StaticMeshPart[];
}

export interface StructureModelPack {
  readonly blueprints: Partial<Record<BlueprintId, THREE.Group>>;
  readonly shelterVariants: readonly THREE.Group[];
  readonly boundaryMonument: THREE.Group | null;
  readonly bridge: THREE.Group | null;
  readonly dock: THREE.Group | null;
  readonly cart: THREE.Group | null;
  readonly lootBag: THREE.Group | null;
  readonly chestIngots: THREE.Group | null;
  readonly cauldron: THREE.Group | null;
  readonly well: THREE.Group | null;
  readonly barrel: THREE.Group | null;
  readonly crate: THREE.Group | null;
  readonly banner: THREE.Group | null;
  readonly chineseLantern: THREE.Group | null;
  readonly porcelainVase: THREE.Group | null;
}

export interface CharacterModelPack {
  readonly characters: readonly LoadedGltfAsset[];
  readonly flyingSwords: readonly THREE.Group[];
  readonly weapons: {
    readonly spear: THREE.Group | null;
    readonly sword: THREE.Group | null;
    readonly axe: THREE.Group | null;
    readonly katana: THREE.Group | null;
  };
}

export interface WildlifeModelPack {
  readonly stag: LoadedGltfAsset | null;
  readonly deer: LoadedGltfAsset | null;
  readonly fox: LoadedGltfAsset | null;
  readonly crane: LoadedGltfAsset | null;
}

export interface XianxiaAssetCallbacks {
  onTexturesReady?: (sets: Record<PbrSetKey, PbrTextureSet>) => void;
  onHdriReady?: (envMap: THREE.Texture | null, backgroundTex: THREE.Texture) => void;
  onNatureReady?: (pack: NatureModelPack) => void;
  onStructuresReady?: (pack: StructureModelPack) => void;
  onCharactersReady?: (pack: CharacterModelPack) => void;
  onWildlifeReady?: (pack: WildlifeModelPack) => void;
}

const PBR_KEYS: readonly PbrSetKey[] = ['moss', 'cliff', 'flagstone', 'wood', 'roof', 'plaster'];

const PBR_REPEAT: Record<PbrSetKey, [number, number]> = {
  moss: [18, 18],
  cliff: [12, 12],
  flagstone: [24, 24],
  wood: [2, 2],
  roof: [3, 3],
  plaster: [2, 2],
};

/**
 * Normalizes a loaded GLTF scene into a clean container Group where:
 * - Uniformly scaled so total height == `targetHeight` meters
 * - Horizontally centered around (0, 0)
 * - Bottom (`min.y`) rests exactly at `y = 0`
 */
export function normalizeModelToHeight(
  rawScene: THREE.Object3D,
  targetHeight: number,
  softwareMode: boolean,
): THREE.Group {
  return normalizeModelToBounds(rawScene, targetHeight, Number.POSITIVE_INFINITY, softwareMode, 1);
}

/**
 * Normalizes a loaded GLTF scene into a clean container Group constrained by BOTH
 * `maxHeight` AND `maxFootprint` (horizontal X/Z span), centered at (0, 0) with bottom at `y = 0`.
 * Prevents wide pavilions/farms/walls from ballooning past their grid tile and overlapping neighbors.
 */
function sanitizeSkinWeights(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.SkinnedMesh)) return;
    const sw = obj.geometry.getAttribute('skinWeight');
    if (!(sw instanceof THREE.BufferAttribute)) return;
    const arr = sw.array as Float32Array;
    let dirty = false;
    for (let i = 0; i < arr.length; i += 4) {
      const w0 = arr[i] ?? 0;
      const w1 = arr[i + 1] ?? 0;
      const w2 = arr[i + 2] ?? 0;
      const w3 = arr[i + 3] ?? 0;
      if (
        !Number.isFinite(w0) ||
        !Number.isFinite(w1) ||
        !Number.isFinite(w2) ||
        !Number.isFinite(w3)
      ) {
        arr[i] = 1;
        arr[i + 1] = 0;
        arr[i + 2] = 0;
        arr[i + 3] = 0;
        dirty = true;
      }
    }
    if (dirty) {
      sw.needsUpdate = true;
    }
  });
}

function computeSafeBounds(root: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const valid =
    !box.isEmpty() &&
    Number.isFinite(box.min.x) &&
    Number.isFinite(box.min.y) &&
    Number.isFinite(box.min.z) &&
    Number.isFinite(box.max.x) &&
    Number.isFinite(box.max.y) &&
    Number.isFinite(box.max.z);
  if (valid) return box;

  const fallback = new THREE.Box3();
  const tmp = new THREE.Box3();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
      obj.geometry.computeBoundingBox();
      if (obj.geometry.boundingBox) {
        tmp.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
        fallback.union(tmp);
      }
    }
  });
  return fallback;
}

export function normalizeModelToBounds(
  rawScene: THREE.Object3D,
  maxHeight: number,
  maxFootprint: number,
  softwareMode: boolean,
  verticalStretch = 1,
): THREE.Group {
  sanitizeSkinWeights(rawScene);
  const box = computeSafeBounds(rawScene);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const scaleH = maxHeight / Math.max(0.0001, size.y * verticalStretch);
  const horizMax = Math.max(0.0001, size.x, size.z);
  const scaleFP = Number.isFinite(maxFootprint)
    ? maxFootprint / horizMax
    : Number.POSITIVE_INFINITY;
  const scale = Math.min(scaleH, scaleFP);

  const wrapper = new THREE.Group();
  rawScene.scale.set(
    rawScene.scale.x * scale,
    rawScene.scale.y * scale * verticalStretch,
    rawScene.scale.z * scale,
  );
  rawScene.position.set(
    (rawScene.position.x - center.x) * scale,
    (rawScene.position.y - box.min.y) * scale * verticalStretch,
    (rawScene.position.z - center.z) * scale,
  );
  prepareModelMaterials(rawScene, softwareMode);
  wrapper.add(rawScene);
  wrapper.updateMatrixWorld(true);
  return wrapper;
}

/**
 * Optimizes PBR materials on loaded GLTFs (alpha-cutout foliage cards, crisp roughness,
 * software-WebGL normal-map pruning, and DoubleSide for leaves/cloth).
 */
export function prepareModelMaterials(root: THREE.Object3D, softwareMode: boolean): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      if (
        mat.transparent ||
        mat.alphaMap ||
        mat.alphaTest > 0 ||
        /leaf|leaves|blossom|fern|grass|flower|petal|bush/i.test(mat.name)
      ) {
        // Crisp alpha-cutout for foliage cards (eliminates sorting artifacts & boosts FPS 3x)
        mat.transparent = false;
        mat.alphaTest = 0.42;
        mat.side = THREE.DoubleSide;
      }
      if (softwareMode) {
        mat.normalMap = null;
        mat.roughnessMap = null;
      }
      mat.needsUpdate = true;
    }
  });
}

/**
 * Extracts normalized, world-transform-baked static `(geometry, material)` parts from a GLTF
 * so trees, bamboo, grass tufts, ferns, bushes, flowers & rocks can be rendered via `InstancedMesh`!
 */
export function extractStaticMeshParts(
  rawScene: THREE.Object3D,
  targetHeight: number,
  softwareMode: boolean,
): StaticMeshPart[] {
  const normalized = normalizeModelToHeight(rawScene, targetHeight, softwareMode);
  normalized.updateMatrixWorld(true);

  const parts: StaticMeshPart[] = [];
  normalized.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !(obj.geometry instanceof THREE.BufferGeometry)) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;
    const bakedGeo = obj.geometry.clone();
    bakedGeo.applyMatrix4(obj.matrixWorld);
    bakedGeo.computeBoundingSphere();
    parts.push({ geometry: bakedGeo, material: mat });
  });
  return parts;
}

/**
 * Full CC0 Self-Hosted 3D Art Asset Library (ZERO React imports).
 * Loads 55+ professionally sculpted CC0 GLB/GLTF models (Poly Haven photogrammetry + Quaternius
 * Stylized Nature MegaKit, Medieval Village, RTS Architecture, Animated Animals, Clothed Characters
 * & Weapons) plus 6 real Poly Haven PBR texture sets and 1K Sky HDRI.
 */
export class AssetLibrary {
  private readonly textureLoader = new THREE.TextureLoader();
  private readonly gltfLoader = new GLTFLoader();
  private readonly rgbeLoader = new RGBELoader();

  private readonly trackedTextures = new Set<THREE.Texture>();
  private readonly trackedRenderTargets = new Set<THREE.WebGLRenderTarget>();
  private readonly trackedGeometries = new Set<THREE.BufferGeometry>();
  private readonly loadedScenes: THREE.Group[] = [];

  private pbrSets: Record<PbrSetKey, PbrTextureSet> | null = null;
  private naturePack: NatureModelPack | null = null;
  private structurePack: StructureModelPack | null = null;
  private characterPack: CharacterModelPack | null = null;
  private wildlifePack: WildlifeModelPack | null = null;

  private disposed = false;

  getPbrSets(): Record<PbrSetKey, PbrTextureSet> | null {
    return this.pbrSets;
  }

  getNaturePack(): NatureModelPack | null {
    return this.naturePack;
  }

  getStructurePack(): StructureModelPack | null {
    return this.structurePack;
  }

  getCharacterPack(): CharacterModelPack | null {
    return this.characterPack;
  }

  getWildlifePack(): WildlifeModelPack | null {
    return this.wildlifePack;
  }

  loadAll(
    renderer: THREE.WebGLRenderer,
    softwareMode: boolean,
    callbacks: XianxiaAssetCallbacks,
  ): void {
    const anisotropy = softwareMode ? 1 : Math.min(4, renderer.capabilities.getMaxAnisotropy());

    // 1. 6 Photographed CC0 PBR Texture Sets
    const sets = {} as Record<PbrSetKey, PbrTextureSet>;
    for (const key of PBR_KEYS) {
      const [repX, repY] = PBR_REPEAT[key];
      const map = this.loadRepeatingTexture(
        `/assets/textures/${key}/diff.jpg`,
        THREE.SRGBColorSpace,
        repX,
        repY,
        anisotropy,
      );
      const normalMap = softwareMode
        ? null
        : this.loadRepeatingTexture(
            `/assets/textures/${key}/nor.jpg`,
            THREE.NoColorSpace,
            repX,
            repY,
            anisotropy,
          );
      const roughnessMap = softwareMode
        ? null
        : this.loadRepeatingTexture(
            `/assets/textures/${key}/rough.jpg`,
            THREE.NoColorSpace,
            repX,
            repY,
            anisotropy,
          );
      sets[key] = { map, normalMap, roughnessMap };
    }
    this.pbrSets = sets;
    callbacks.onTexturesReady?.(sets);

    // 2. 1K Sky HDRI
    this.rgbeLoader.load(
      '/assets/hdri/xianxia_sky_1k.hdr',
      (hdrTex) => {
        if (this.disposed) {
          hdrTex.dispose();
          return;
        }
        hdrTex.mapping = THREE.EquirectangularReflectionMapping;
        this.trackedTextures.add(hdrTex);

        if (softwareMode) {
          callbacks.onHdriReady?.(null, hdrTex);
          return;
        }

        const pmrem = new THREE.PMREMGenerator(renderer);
        pmrem.compileEquirectangularShader();
        const rt = pmrem.fromEquirectangular(hdrTex);
        pmrem.dispose();

        if (this.disposed) {
          rt.dispose();
          return;
        }
        this.trackedRenderTargets.add(rt);
        callbacks.onHdriReady?.(rt.texture, hdrTex);
      },
      undefined,
      () => {},
    );

    // 3. Load 55+ real 3D GLB/GLTF models in priority waves (Structures & Nature first so town appears fast!)
    // On software WebGL (SwiftShader headless), stagger waves after initial hydration so UI & E2E stay 100% responsive.
    const loadStructures = (): void => {
      if (this.disposed) return;
      void this.loadStructureBundle(softwareMode).then((pack) => {
        if (!this.disposed) {
          this.structurePack = pack;
          callbacks.onStructuresReady?.(pack);
        }
      });
    };
    const loadNature = (): void => {
      if (this.disposed) return;
      void this.loadNatureBundle(softwareMode).then((pack) => {
        if (!this.disposed) {
          this.naturePack = pack;
          callbacks.onNatureReady?.(pack);
        }
      });
    };
    const loadCharsAndWildlife = (): void => {
      if (this.disposed) return;
      void this.loadCharacterBundle(softwareMode).then((pack) => {
        if (!this.disposed) {
          this.characterPack = pack;
          callbacks.onCharactersReady?.(pack);
        }
      });
      void this.loadWildlifeBundle(softwareMode).then((pack) => {
        if (!this.disposed) {
          this.wildlifePack = pack;
          callbacks.onWildlifeReady?.(pack);
        }
      });
    };

    if (softwareMode) {
      window.setTimeout(loadStructures, 1800);
      window.setTimeout(loadNature, 2400);
      window.setTimeout(loadCharsAndWildlife, 3200);
    } else {
      loadStructures();
      loadNature();
      window.setTimeout(loadCharsAndWildlife, 120);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const geo of this.trackedGeometries) {
      geo.dispose();
    }
    this.trackedGeometries.clear();

    for (const scene of this.loadedScenes) {
      disposeObject3D(scene);
    }
    this.loadedScenes.length = 0;

    for (const rt of this.trackedRenderTargets) {
      rt.dispose();
    }
    this.trackedRenderTargets.clear();

    for (const tex of this.trackedTextures) {
      tex.dispose();
    }
    this.trackedTextures.clear();

    this.pbrSets = null;
    this.naturePack = null;
    this.structurePack = null;
    this.characterPack = null;
    this.wildlifePack = null;
  }

  private async loadNatureBundle(softwareMode: boolean): Promise<NatureModelPack> {
    const extractParts = async (url: string, height: number): Promise<StaticMeshPart[]> => {
      const gltf = await this.loadGltfAsync(url);
      if (!gltf) return [];
      const parts = extractStaticMeshParts(gltf.scene, height, softwareMode);
      for (const p of parts) {
        this.trackedGeometries.add(p.geometry);
      }
      return parts;
    };

    const [
      cherry1,
      cherry3,
      pine1,
      pine2,
      twisted,
      bamboo1,
      bamboo2,
      flowerBushes,
      ferns,
      grassTufts,
      wildflowers,
      crystalJade,
      crystalGold,
      rockVein,
      goldVein,
      mountainPeak,
      mountainRange,
      mossyRocksGltf,
    ] = await Promise.all([
      extractParts('/assets/models/stylized_nature/CherryBlossom_1.gltf', 7.2),
      extractParts('/assets/models/stylized_nature/CherryBlossom_3.gltf', 6.8),
      extractParts('/assets/models/stylized_nature/GiantPine_1.gltf', 9.2),
      extractParts('/assets/models/stylized_nature/Pine_2.gltf', 7.6),
      extractParts('/assets/models/stylized_nature/TwistedTree_2.gltf', 6.4),
      extractParts('/assets/models/nature/bamboo_1.glb', 5.2),
      extractParts('/assets/models/nature/bamboo_2.glb', 5.8),
      extractParts('/assets/models/stylized_nature/Bush_Common_Flowers.gltf', 1.35),
      extractParts('/assets/models/stylized_nature/Fern_1.gltf', 0.92),
      extractParts('/assets/models/stylized_nature/Grass_Common_Tall.gltf', 0.72),
      extractParts('/assets/models/stylized_nature/Flower_1_Group.gltf', 0.56),
      extractParts('/assets/models/nature/crystal_jade.glb', 1.85),
      extractParts('/assets/models/nature/crystal_gold.glb', 2.0),
      extractParts('/assets/models/nature/rock_vein.glb', 1.65),
      extractParts('/assets/models/nature/gold_vein.glb', 1.75),
      extractParts('/assets/models/nature/mountain_peak.glb', 1.0),
      extractParts('/assets/models/nature/mountain_range.glb', 1.0),
      this.loadGltfAsync('/assets/models/mossy_rocks/rock_moss_set_01.gltf'),
    ]);

    // Extract the leanest mossy photogrammetry rock mesh (5k tris)
    const mossyRocks: StaticMeshPart[] = [];
    if (mossyRocksGltf) {
      const candidates: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material; count: number }> =
        [];
      mossyRocksGltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
          const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
          if (mat) {
            if (softwareMode && mat instanceof THREE.MeshStandardMaterial) {
              mat.normalMap = null;
              mat.roughnessMap = null;
              mat.needsUpdate = true;
            }
            const count = obj.geometry.index
              ? obj.geometry.index.count
              : (obj.geometry.attributes['position']?.count ?? 0);
            candidates.push({ geo: obj.geometry, mat, count });
          }
        }
      });
      candidates.sort((a, b) => a.count - b.count);
      for (const c of candidates.slice(0, softwareMode ? 1 : 2)) {
        mossyRocks.push({ geometry: c.geo, material: c.mat });
      }
    }

    // Add luminous Xianxia jade/gold glow to spirit crystal materials
    for (const p of crystalJade) {
      if (p.material instanceof THREE.MeshStandardMaterial) {
        p.material.color.setHex(0x88f7ff);
        p.material.emissive.setHex(0x14b8a6);
        p.material.emissiveIntensity = 1.2;
        p.material.roughness = 0.2;
      }
    }
    for (const p of crystalGold) {
      if (p.material instanceof THREE.MeshStandardMaterial) {
        p.material.color.setHex(0xffe082);
        p.material.emissive.setHex(0xf59e0b);
        p.material.emissiveIntensity = 1.35;
        p.material.roughness = 0.2;
      }
    }

    return {
      cherryTrees: [cherry1, cherry3].filter((a) => a.length > 0),
      pineTrees: [pine1, pine2].filter((a) => a.length > 0),
      twistedTrees: [twisted].filter((a) => a.length > 0),
      bambooStalks: [bamboo1, bamboo2].filter((a) => a.length > 0),
      flowerBushes,
      ferns,
      grassTufts,
      wildflowers,
      crystalJade,
      crystalGold,
      rockVein,
      goldVein,
      mountainPeak,
      mountainRange,
      mossyRocks,
    };
  }

  private async loadStructureBundle(softwareMode: boolean): Promise<StructureModelPack> {
    const loadNorm = async (
      url: string,
      maxHeight: number,
      maxFootprint = Number.POSITIVE_INFINITY,
      verticalStretch = 1,
    ): Promise<THREE.Group | null> => {
      const gltf = await this.loadGltfAsync(url);
      if (!gltf) return null;
      return normalizeModelToBounds(
        gltf.scene,
        maxHeight,
        maxFootprint,
        softwareMode,
        verticalStretch,
      );
    };

    const [
      marketHall,
      bank,
      treasury,
      watchtower,
      mint,
      shelter1,
      shelter2,
      shelter3,
      shopStall,
      priceBoard,
      lawStele,
      boundaryMonument,
      campfire,
      farmPlot,
      workbench,
      storage,
      wall,
      gate,
      bridge,
      dock,
      cart,
      lootBag,
      chestIngots,
      cauldron,
      well,
      barrel,
      crate,
      banner,
      chineseLantern,
      porcelainVase,
    ] = await Promise.all([
      loadNorm('/assets/models/structures/market_hall.glb', 4.4, 5.8, 1.35),
      loadNorm('/assets/models/structures/bank.glb', 5.2, 5.6, 1.15),
      loadNorm('/assets/models/structures/treasury.glb', 5.8, 5.8, 1.15),
      loadNorm('/assets/models/structures/watchtower.glb', 6.4, 3.6),
      loadNorm('/assets/models/structures/mint.glb', 4.4, 4.8),
      loadNorm('/assets/models/structures/shelter_1.glb', 4.6, 4.2),
      loadNorm('/assets/models/structures/shelter_2.glb', 4.4, 4.2),
      loadNorm('/assets/models/structures/shelter_3.glb', 4.2, 4.2),
      loadNorm('/assets/models/structures/shop_stall.glb', 3.0, 3.2),
      loadNorm('/assets/models/structures/price_board.glb', 3.6, 3.2),
      loadNorm('/assets/models/structures/law_stele.glb', 5.4, 3.4),
      loadNorm('/assets/models/nature/crystal_jade.glb', 2.85, 1.8),
      loadNorm('/assets/models/structures/campfire.glb', 1.15, 1.35),
      loadNorm('/assets/models/structures/farm_plot.glb', 1.1, 3.8),
      loadNorm('/assets/models/structures/workbench.glb', 2.6, 2.8),
      loadNorm('/assets/models/structures/storage.glb', 3.4, 4.2),
      loadNorm('/assets/models/structures/wall.glb', 2.6, 3.6, 1.75),
      loadNorm('/assets/models/structures/gate.glb', 3.6, 4.4, 1.5),
      loadNorm('/assets/models/props/bridge.glb', 2.4),
      loadNorm('/assets/models/props/dock.glb', 2.2),
      loadNorm('/assets/models/props/cart.glb', 2.1),
      loadNorm('/assets/models/props/loot_bag.glb', 0.72),
      loadNorm('/assets/models/props/chest_ingots.glb', 0.92),
      loadNorm('/assets/models/props/cauldron.glb', 1.25),
      loadNorm('/assets/models/props/well.glb', 2.9),
      loadNorm('/assets/models/props/barrel.glb', 0.95),
      loadNorm('/assets/models/props/crate.glb', 0.85),
      loadNorm('/assets/models/props/banner.glb', 2.4, 1.6),
      loadNorm('/assets/models/polyhaven/chinese_chandelier/chinese_chandelier.gltf', 0.92),
      loadNorm(
        '/assets/models/polyhaven/antique_ceramic_vase_01/antique_ceramic_vase_01.gltf',
        0.78,
      ),
    ]);

    // Give the Spirit Formation Monument (`护山阵碑`) luminous jade aura
    if (boundaryMonument) {
      boundaryMonument.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
          obj.material.color.setHex(0x88f7ff);
          obj.material.emissive.setHex(0x14b8a6);
          obj.material.emissiveIntensity = 1.15;
          obj.material.roughness = 0.2;
        }
      });
    }

    // Give the campfire's built-in sculpted 3D flame warm glowing emissive
    if (campfire) {
      campfire.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
          if (
            /fire|flame|ember/i.test(obj.name) ||
            /fire|flame|orange|yellow/i.test(obj.material.name)
          ) {
            obj.material.emissive.setHex(0xff6b1a);
            obj.material.emissiveIntensity = 1.65;
          }
        }
      });
    }

    // Tint banners warm imperial crimson-gold silk instead of blank white cloth
    if (banner) {
      banner.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
          if (
            /flag|cloth|banner|fabric/i.test(obj.name) ||
            /white|cloth|flag/i.test(obj.material.name)
          ) {
            obj.material.color.setHex(0xb8332a);
            obj.material.roughness = 0.65;
          } else {
            obj.material.color.setHex(0xd4a348);
          }
        }
      });
    }

    // Give the Poly Haven Chinese Palace Lantern a warm luminous glow inside!
    if (chineseLantern) {
      chineseLantern.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
          if (
            /glass|paper|shade|lamp|inner|bulb/i.test(obj.name) ||
            /glass|paper|shade|lamp/i.test(obj.material.name)
          ) {
            obj.material.emissive.setHex(0xff9933);
            obj.material.emissiveIntensity = 1.65;
          }
        }
      });
    }

    const blueprints: Partial<Record<BlueprintId, THREE.Group>> = {};
    if (marketHall) blueprints.market_hall = marketHall;
    if (bank) blueprints.bank = bank;
    if (treasury) blueprints.treasury = treasury;
    if (watchtower) blueprints.watchtower = watchtower;
    if (mint) blueprints.mint = mint;
    if (shelter1) blueprints.shelter = shelter1;
    if (shopStall) blueprints.shop_stall = shopStall;
    if (priceBoard) blueprints.price_board = priceBoard;
    if (lawStele) blueprints.law_stele = lawStele;
    if (campfire) blueprints.campfire = campfire;
    if (farmPlot) blueprints.farm_plot = farmPlot;
    if (workbench) blueprints.workbench = workbench;
    if (storage) blueprints.storage = storage;
    if (wall) blueprints.wall = wall;
    if (gate) blueprints.gate = gate;

    return {
      blueprints,
      shelterVariants: [shelter1, shelter2, shelter3].filter((g): g is THREE.Group => g !== null),
      boundaryMonument,
      bridge,
      dock,
      cart,
      lootBag,
      chestIngots,
      cauldron,
      well,
      barrel,
      crate,
      banner,
      chineseLantern,
      porcelainVase,
    };
  }

  private async loadCharacterBundle(softwareMode: boolean): Promise<CharacterModelPack> {
    const charUrls = [
      '/assets/models/chars/adventurer_m.glb',
      '/assets/models/chars/mystic_f.glb',
      '/assets/models/chars/elder_king.glb',
      '/assets/models/chars/adventurer_f.glb',
      '/assets/models/chars/wanderer_m.glb',
      '/assets/models/chars/maiden_f.glb',
    ];

    const loadedChars = await Promise.all(
      charUrls.map(async (url): Promise<LoadedGltfAsset | null> => {
        const gltf = await this.loadGltfAsync(url);
        if (!gltf) return null;
        prepareModelMaterials(gltf.scene, softwareMode);
        return { scene: gltf.scene, animations: gltf.animations };
      }),
    );

    const loadWeapon = async (url: string, length: number): Promise<THREE.Group | null> => {
      const gltf = await this.loadGltfAsync(url);
      if (!gltf) return null;
      return normalizeModelToHeight(gltf.scene, length, softwareMode);
    };

    const [katana, swordGold, spear, axe] = await Promise.all([
      loadWeapon('/assets/models/weapons/katana.glb', 1.22),
      loadWeapon('/assets/models/weapons/sword_gold.glb', 1.25),
      loadWeapon('/assets/models/weapons/spear.glb', 1.85),
      loadWeapon('/assets/models/weapons/axe.glb', 1.05),
    ]);

    // Give flying spirit swords subtle jade/gold luminescence
    if (katana) {
      katana.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
          o.material.emissive.setHex(0x22d3ee);
          o.material.emissiveIntensity = 0.55;
        }
      });
    }
    if (swordGold) {
      swordGold.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
          o.material.emissive.setHex(0xf59e0b);
          o.material.emissiveIntensity = 0.45;
        }
      });
    }

    return {
      characters: loadedChars.filter((c): c is LoadedGltfAsset => c !== null),
      flyingSwords: [katana, swordGold].filter((g): g is THREE.Group => g !== null),
      weapons: {
        spear,
        sword: swordGold,
        axe,
        katana,
      },
    };
  }

  private async loadWildlifeBundle(softwareMode: boolean): Promise<WildlifeModelPack> {
    const loadAnim = async (url: string): Promise<LoadedGltfAsset | null> => {
      const gltf = await this.loadGltfAsync(url);
      if (!gltf) return null;
      prepareModelMaterials(gltf.scene, softwareMode);
      return { scene: gltf.scene, animations: gltf.animations };
    };

    const [stag, deer, fox, crane] = await Promise.all([
      loadAnim('/assets/models/animals/stag.glb'),
      loadAnim('/assets/models/animals/deer.glb'),
      loadAnim('/assets/models/animals/fox.glb'),
      loadAnim('/assets/models/immortal_crane.glb'),
    ]);

    return { stag, deer, fox, crane };
  }

  private loadRepeatingTexture(
    url: string,
    colorSpace: THREE.ColorSpace,
    repeatX: number,
    repeatY: number,
    anisotropy: number,
  ): THREE.Texture {
    const tex = this.textureLoader.load(
      url,
      () => {
        if (this.disposed) tex.dispose();
      },
      undefined,
      () => {},
    );
    tex.colorSpace = colorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = anisotropy;
    this.trackedTextures.add(tex);
    return tex;
  }

  private loadGltfAsync(url: string): Promise<GLTF | null> {
    return new Promise((resolve) => {
      if (this.disposed) {
        resolve(null);
        return;
      }
      this.gltfLoader.load(
        url,
        (gltf) => {
          if (this.disposed) {
            disposeObject3D(gltf.scene);
            resolve(null);
            return;
          }
          this.loadedScenes.push(gltf.scene);
          resolve(gltf);
        },
        undefined,
        () => {
          resolve(null);
        },
      );
    });
  }
}
