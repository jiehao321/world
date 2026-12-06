import * as THREE from 'three';
import {
  BOUNDARY_RADIUS,
  TILE_SIZE,
  type BlueprintId,
  type CaravanEntity,
  type CombatEffect,
  type PublicLootBagSummary,
  type PublicStructureSummary,
  type TribeEntity,
} from '@world/shared';
import { type PbrSetKey, type PbrTextureSet, type StructureModelPack } from './AssetLibrary.js';
import { disableRaycast, disposeMaterial, disposeObject3D } from './dispose.js';
import { createCalligraphyPlaqueTexture } from './XianxiaGeometry.js';

const POINT_LIGHT_POOL_SIZE = 10;
const MAX_COMBAT_EFFECTS = 64;

interface LightCandidate {
  x: number;
  y: number;
  z: number;
  color: number;
  intensity: number;
  distance: number;
  decay: number;
  distSq: number;
}

interface StructureVisualRecord {
  id: string;
  blueprint: BlueprintId;
  root: THREE.Group;
  modelSlot: THREE.Group;
  fallbackSlot: THREE.Group;
  data: PublicStructureSummary;
  flameOuter?: THREE.Mesh;
  flameInner?: THREE.Mesh;
  floatingOrb?: THREE.Object3D;
  territoryLine?: THREE.LineLoop;
  territoryLineMat?: THREE.LineBasicMaterial;
  hpBarBg?: THREE.Mesh;
  hpBarFill?: THREE.Mesh;
  hpFillMat?: THREE.MeshBasicMaterial;
}

interface LootBagVisualRecord {
  id: string;
  root: THREE.Group;
  modelSlot: THREE.Group;
  baseY: number;
  phase: number;
}

interface CaravanVisualRecord {
  id: string;
  root: THREE.Group;
  modelSlot: THREE.Group;
}

interface TransientCombatVisual {
  id: string;
  kind: 'melee' | 'arrow';
  root: THREE.Group;
  from: THREE.Vector3;
  to: THREE.Vector3;
  age: number;
  duration: number;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Full-Asset 3D Architecture, Market Props, Loot Pouches & Merchant Caravans Renderer.
 * Replaces boxy primitives with 25+ professionally sculpted CC0 3D `.glb`/`.gltf` models
 * (Quaternius RTS/Medieval Village buildings, stalls, watchtowers, temples, carts, cauldrons,
 * treasure chests, barrels + Poly Haven ornate Chinese palace lanterns & antique porcelain vases)
 * paired with gilded Chinese calligraphy plaques (`万宝楼`, `聚宝钱庄`, `藏宝阁`, `炼丹阁`).
 */
export class StructureRenderer {
  readonly structuresGroup = new THREE.Group();
  readonly lootGroup = new THREE.Group();
  readonly caravansGroup = new THREE.Group();
  readonly effectsGroup = new THREE.Group();

  private readonly sharedGeos = new Set<THREE.BufferGeometry>();
  private readonly sharedMats = new Set<THREE.Material>();
  private readonly sharedTextures = new Set<THREE.Texture>();

  private readonly structures = new Map<string, StructureVisualRecord>();
  private readonly lootBags = new Map<string, LootBagVisualRecord>();
  private readonly caravans = new Map<string, CaravanVisualRecord>();
  private readonly effects: TransientCombatVisual[] = [];
  private readonly seenEffectIds = new Set<string>();
  private readonly lightPool: THREE.PointLight[] = [];
  private readonly lightCandidates: LightCandidate[] = [];

  private modelPack: StructureModelPack | null = null;
  private softwareMode = false;

  private selectionRing: THREE.Mesh;
  private selectedKind: 'structure' | 'caravan' | 'loot' | null = null;
  private selectedId: string | null = null;

  private sampleHeight: (x: number, z: number) => number = () => 0;
  private elapsed = 0;

  // Shared minimal accents & FX materials
  private readonly matGold: THREE.MeshStandardMaterial;
  private readonly matSpiritCyan: THREE.MeshStandardMaterial;
  private readonly matFlameOuter: THREE.MeshStandardMaterial;
  private readonly matFlameInner: THREE.MeshStandardMaterial;
  private readonly matFallbackStone: THREE.MeshStandardMaterial;

  private readonly matPlaqueMarket: THREE.MeshStandardMaterial;
  private readonly matPlaqueBank: THREE.MeshStandardMaterial;
  private readonly matPlaqueTreasury: THREE.MeshStandardMaterial;
  private readonly matPlaqueMint: THREE.MeshStandardMaterial;

  private readonly geoUnitBox: THREE.BoxGeometry;
  private readonly geoUnitCone: THREE.ConeGeometry;
  private readonly geoOcta: THREE.OctahedronGeometry;
  private readonly geoPlaquePlane: THREE.PlaneGeometry;
  private readonly geoFallbackRing: THREE.RingGeometry;
  private readonly matFallbackAura: THREE.MeshBasicMaterial;

  constructor() {
    this.structuresGroup.name = 'StructuresRoot';
    this.lootGroup.name = 'LootBagsRoot';
    this.caravansGroup.name = 'CaravansRoot';
    this.effectsGroup.name = 'CombatEffectsRoot';

    this.geoUnitBox = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    this.geoUnitCone = this.trackGeo(new THREE.ConeGeometry(0.5, 1, 8));
    this.geoOcta = this.trackGeo(new THREE.OctahedronGeometry(0.5, 0));
    this.geoPlaquePlane = this.trackGeo(new THREE.PlaneGeometry(1.9, 0.64));
    this.geoFallbackRing = this.trackGeo(new THREE.RingGeometry(1.05, 1.35, 24));
    this.geoFallbackRing.rotateX(-Math.PI / 2);
    this.matFallbackAura = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x5eead4,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );

    this.matGold = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xe6b84c, roughness: 0.24, metalness: 0.84 }),
    );
    this.matSpiritCyan = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xaef8ff,
        emissive: 0x22d3ee,
        emissiveIntensity: 1.85,
        roughness: 0.18,
        metalness: 0.3,
      }),
    );
    this.matFlameOuter = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff922b,
        emissive: 0xff5a1f,
        emissiveIntensity: 2.2,
        roughness: 0.25,
      }),
    );
    this.matFlameInner = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xfff3bf,
        emissive: 0xfacc15,
        emissiveIntensity: 2.5,
        roughness: 0.18,
      }),
    );
    this.matFallbackStone = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x8f877b, roughness: 0.85 }),
    );

    const makePlaqueMat = (text: string, color = '#f4d078'): THREE.MeshStandardMaterial => {
      const tex = createCalligraphyPlaqueTexture(text, color);
      this.sharedTextures.add(tex);
      return this.trackMat(
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.25 }),
      );
    };
    this.matPlaqueMarket = makePlaqueMat('万宝楼');
    this.matPlaqueBank = makePlaqueMat('聚宝钱庄');
    this.matPlaqueTreasury = makePlaqueMat('藏宝阁', '#a5f3fc');
    this.matPlaqueMint = makePlaqueMat('炼丹阁');

    const selGeo = new THREE.RingGeometry(1.65, 1.98, 36);
    selGeo.rotateX(-Math.PI / 2);
    const selMat = new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
    });
    this.selectionRing = new THREE.Mesh(selGeo, selMat);
    this.selectionRing.visible = false;
    disableRaycast(this.selectionRing);
    this.structuresGroup.add(this.selectionRing);
  }

  initLightPool(softwareMode: boolean): void {
    this.softwareMode = softwareMode;
    if (this.lightPool.length > 0) return;
    const count = softwareMode ? 2 : POINT_LIGHT_POOL_SIZE;
    for (let i = 0; i < count; i += 1) {
      const light = new THREE.PointLight(0xffaa4d, 0, 14, 1.7);
      light.castShadow = false;
      light.visible = false;
      this.lightPool.push(light);
      this.structuresGroup.add(light);
    }
  }

  setPbrSets(pbrSets: Record<PbrSetKey, PbrTextureSet>, _enableNormalMaps = true): void {
    this.matFallbackStone.map = pbrSets.flagstone.map;
    this.matFallbackStone.needsUpdate = true;
  }

  /**
   * Upgrades every existing and future building, loot bag & caravan to its real 3D GLB model!
   */
  setModelPack(pack: StructureModelPack): void {
    this.modelPack = pack;
    for (const rec of this.structures.values()) {
      this.mountRealStructureModel(rec, pack);
    }
    for (const bag of this.lootBags.values()) {
      this.mountRealLootBagModel(bag, pack);
    }
    for (const caravan of this.caravans.values()) {
      this.mountRealCaravanModel(caravan, pack);
    }
  }

  setHeightSampler(sampler: (x: number, z: number) => number): void {
    this.sampleHeight = sampler;
  }

  setSelection(kind: 'structure' | 'caravan' | 'loot' | null, id: string | null): void {
    this.selectedKind = kind;
    this.selectedId = id;
    if (!kind || !id) {
      this.selectionRing.visible = false;
    }
  }

  syncStructures(
    structures: ReadonlyMap<string, PublicStructureSummary>,
    tribes: ReadonlyMap<string, TribeEntity>,
  ): void {
    for (const [id, rec] of this.structures.entries()) {
      if (!structures.has(id)) {
        this.disposeStructureRecord(rec);
        this.structures.delete(id);
      }
    }

    for (const s of structures.values()) {
      const existing = this.structures.get(s.id);
      if (!existing || existing.blueprint !== s.blueprint) {
        if (existing) {
          this.disposeStructureRecord(existing);
        }
        const rec = this.createStructureVisual(s, tribes);
        if (this.modelPack) {
          this.mountRealStructureModel(rec, this.modelPack);
        }
        this.structures.set(s.id, rec);
        this.structuresGroup.add(rec.root);
      } else {
        this.updateStructureVisual(existing, s, tribes);
      }
    }
  }

  syncLootBags(lootBags: ReadonlyMap<string, PublicLootBagSummary>): void {
    for (const [id, rec] of this.lootBags.entries()) {
      if (!lootBags.has(id)) {
        this.lootGroup.remove(rec.root);
        this.lootBags.delete(id);
      }
    }

    for (const bag of lootBags.values()) {
      const groundY = this.sampleHeight(bag.x, bag.z);
      const existing = this.lootBags.get(bag.id);
      if (!existing) {
        const root = new THREE.Group();
        root.userData = { entityKind: 'loot', entityId: bag.id };
        const modelSlot = new THREE.Group();
        root.add(modelSlot);

        const beacon = new THREE.Mesh(this.geoOcta, this.matSpiritCyan);
        beacon.scale.setScalar(0.18);
        beacon.position.y = 0.95;
        root.add(beacon);

        root.position.set(bag.x, groundY, bag.z);
        this.lootGroup.add(root);
        const rec: LootBagVisualRecord = {
          id: bag.id,
          root,
          modelSlot,
          baseY: groundY,
          phase: (bag.x * 0.7 + bag.z * 1.1) % (Math.PI * 2),
        };
        if (this.modelPack) {
          this.mountRealLootBagModel(rec, this.modelPack);
        }
        this.lootBags.set(bag.id, rec);
      } else {
        existing.baseY = groundY;
        existing.root.position.x = bag.x;
        existing.root.position.z = bag.z;
      }
    }
  }

  syncCaravans(caravans: ReadonlyMap<string, CaravanEntity>): void {
    for (const [id, rec] of this.caravans.entries()) {
      if (!caravans.has(id)) {
        this.caravansGroup.remove(rec.root);
        this.caravans.delete(id);
      }
    }

    for (const caravan of caravans.values()) {
      const groundY = this.sampleHeight(caravan.x, caravan.z);
      const existing = this.caravans.get(caravan.id);
      if (!existing) {
        const root = new THREE.Group();
        root.userData = { entityKind: 'caravan', entityId: caravan.id };
        const modelSlot = new THREE.Group();
        root.add(modelSlot);
        root.position.set(caravan.x, groundY, caravan.z);
        this.caravansGroup.add(root);
        const rec: CaravanVisualRecord = { id: caravan.id, root, modelSlot };
        if (this.modelPack) {
          this.mountRealCaravanModel(rec, this.modelPack);
        }
        this.caravans.set(caravan.id, rec);
      } else {
        existing.root.position.set(caravan.x, groundY, caravan.z);
      }
    }
  }

  ingestCombatEffects(effects: readonly CombatEffect[]): void {
    for (const fx of effects) {
      if (this.seenEffectIds.has(fx.id)) continue;
      this.seenEffectIds.add(fx.id);
      if (this.seenEffectIds.size > 400) {
        const first = this.seenEffectIds.values().next().value;
        if (first !== undefined) this.seenEffectIds.delete(first);
      }

      const fromY = this.sampleHeight(fx.fromX, fx.fromZ) + 1.25;
      const toY = this.sampleHeight(fx.toX, fx.toZ) + 1.15;
      const from = new THREE.Vector3(fx.fromX, fromY, fx.fromZ);
      const to = new THREE.Vector3(fx.toX, toY, fx.toZ);

      const root = new THREE.Group();
      disableRaycast(root);

      if (fx.kind === 'melee') {
        const slashMat = new THREE.MeshBasicMaterial({
          color: 0x67e8f9,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
        });
        const slashGeo = new THREE.RingGeometry(0.45, 1.05, 16, 1, -Math.PI * 0.42, Math.PI * 0.84);
        const slash = new THREE.Mesh(slashGeo, slashMat);
        slash.rotation.x = -Math.PI / 2;
        root.add(slash);
        root.position.copy(from).lerp(to, 0.68);
        root.lookAt(to.x, root.position.y, to.z);
      } else {
        const boltMat = new THREE.MeshBasicMaterial({ color: 0xfde68a });
        const boltGeo = new THREE.ConeGeometry(0.09, 1.15, 6);
        boltGeo.rotateX(Math.PI / 2);
        const bolt = new THREE.Mesh(boltGeo, boltMat);
        root.add(bolt);
        root.position.copy(from);
        root.lookAt(to);
      }

      this.effectsGroup.add(root);
      this.effects.push({
        id: fx.id,
        kind: fx.kind,
        root,
        from,
        to,
        age: 0,
        duration: fx.kind === 'melee' ? 0.34 : 0.42,
      });

      while (this.effects.length > MAX_COMBAT_EFFECTS) {
        const oldest = this.effects.shift();
        if (oldest) {
          this.effectsGroup.remove(oldest.root);
          disposeObject3D(oldest.root);
        }
      }
    }
  }

  update(dt: number, camera: THREE.Camera): void {
    this.elapsed += dt;
    this.lightCandidates.length = 0;

    for (const rec of this.structures.values()) {
      const s = rec.data;

      if (s.blueprint === 'campfire' && s.lit && s.fuel > 0) {
        const flick = 0.9 + Math.sin(this.elapsed * 10 + s.x) * 0.12;
        const dx = rec.root.position.x - camera.position.x;
        const dz = rec.root.position.z - camera.position.z;
        this.lightCandidates.push({
          x: rec.root.position.x,
          y: rec.root.position.y + 1.5,
          z: rec.root.position.z,
          color: 0xff9f45,
          intensity: 3.6 * flick,
          distance: 15,
          decay: 1.7,
          distSq: dx * dx + dz * dz,
        });
      }

      if (rec.flameOuter && rec.flameInner) {
        const active = s.blueprint === 'mint';
        rec.flameOuter.visible = active;
        rec.flameInner.visible = active;
        if (active) {
          const flick = 0.88 + Math.sin(this.elapsed * 11 + s.x) * 0.14;
          rec.flameOuter.scale.set(0.42 * flick, 0.78 * flick, 0.42 * flick);
          rec.flameOuter.rotation.y = this.elapsed * 2.1;
          rec.flameInner.scale.set(0.24 * flick, 0.52 * flick, 0.24 * flick);

          const dx = rec.root.position.x - camera.position.x;
          const dz = rec.root.position.z - camera.position.z;
          this.lightCandidates.push({
            x: rec.root.position.x,
            y: rec.root.position.y + 1.8,
            z: rec.root.position.z,
            color: 0x67e8f9,
            intensity: 3.2 * flick,
            distance: 15,
            decay: 1.7,
            distSq: dx * dx + dz * dz,
          });
        }
      }

      if (
        s.blueprint === 'market_hall' ||
        s.blueprint === 'bank' ||
        s.blueprint === 'treasury' ||
        s.blueprint === 'shop_stall'
      ) {
        const dx = rec.root.position.x - camera.position.x;
        const dz = rec.root.position.z - camera.position.z;
        this.lightCandidates.push({
          x: rec.root.position.x,
          y: rec.root.position.y + 3.2,
          z: rec.root.position.z + 1.8,
          color: s.blueprint === 'treasury' ? 0x5eead4 : 0xffb357,
          intensity: 3.1,
          distance: 16,
          decay: 1.65,
          distSq: dx * dx + dz * dz,
        });
      }

      if (rec.floatingOrb) {
        rec.floatingOrb.rotation.y = this.elapsed * 1.1;
        rec.floatingOrb.position.y =
          ((rec.floatingOrb.userData['baseY'] as number | undefined) ?? 3.0) +
          Math.sin(this.elapsed * 2.4 + s.x) * 0.14;
      }

      if (rec.hpBarBg && rec.hpBarFill) {
        const ratio = s.maxHp > 0 ? Math.max(0, Math.min(1, s.hp / s.maxHp)) : 1;
        const distSq =
          (rec.root.position.x - camera.position.x) ** 2 +
          (rec.root.position.z - camera.position.z) ** 2;
        const showHp = ratio < 0.65 && distSq < 14 * 14;
        rec.hpBarBg.visible = showHp;
        rec.hpBarFill.visible = showHp;
        if (showHp) {
          rec.hpBarBg.quaternion.copy(camera.quaternion);
          rec.hpBarFill.quaternion.copy(camera.quaternion);
        }
      }
    }

    this.lightCandidates.sort((a, b) => a.distSq - b.distSq);
    for (let i = 0; i < this.lightPool.length; i += 1) {
      const light = this.lightPool[i]!;
      const cand = this.lightCandidates[i];
      if (cand && cand.distSq < 95 * 95) {
        light.visible = true;
        light.position.set(cand.x, cand.y, cand.z);
        light.color.setHex(cand.color);
        light.intensity = cand.intensity;
        light.distance = cand.distance;
        light.decay = cand.decay;
      } else {
        light.visible = false;
        light.intensity = 0;
      }
    }

    for (const bag of this.lootBags.values()) {
      bag.root.position.y = bag.baseY + Math.sin(this.elapsed * 3.1 + bag.phase) * 0.06;
      bag.root.rotation.y = this.elapsed * 0.8 + bag.phase;
    }

    for (let i = this.effects.length - 1; i >= 0; i -= 1) {
      const fx = this.effects[i]!;
      fx.age += dt;
      const t = Math.min(1, fx.age / fx.duration);
      if (fx.kind === 'arrow') {
        fx.root.position.lerpVectors(fx.from, fx.to, t);
        fx.root.position.y += Math.sin(t * Math.PI) * 0.55;
      } else {
        fx.root.scale.setScalar(0.8 + t * 0.85);
      }
      if (fx.age >= fx.duration) {
        this.effectsGroup.remove(fx.root);
        disposeObject3D(fx.root);
        this.effects.splice(i, 1);
      }
    }

    if (this.selectedKind && this.selectedId) {
      let targetObj: THREE.Object3D | undefined;
      let scale = 1.2;
      if (this.selectedKind === 'structure') {
        targetObj = this.structures.get(this.selectedId)?.root;
        scale = 1.75;
      } else if (this.selectedKind === 'caravan') {
        targetObj = this.caravans.get(this.selectedId)?.root;
        scale = 1.35;
      } else if (this.selectedKind === 'loot') {
        targetObj = this.lootBags.get(this.selectedId)?.root;
        scale = 0.65;
      }
      if (targetObj) {
        this.selectionRing.visible = true;
        this.selectionRing.position.set(
          targetObj.position.x,
          targetObj.position.y + 0.09,
          targetObj.position.z,
        );
        this.selectionRing.scale.setScalar(scale * (1 + Math.sin(this.elapsed * 4.2) * 0.06));
      } else {
        this.selectionRing.visible = false;
      }
    }
  }

  dispose(): void {
    for (const rec of this.structures.values()) {
      this.disposeStructureRecord(rec);
    }
    this.structures.clear();
    this.lootBags.clear();
    this.caravans.clear();

    for (const fx of this.effects) {
      this.effectsGroup.remove(fx.root);
      disposeObject3D(fx.root);
    }
    this.effects.length = 0;

    this.selectionRing.geometry.dispose();
    disposeMaterial(this.selectionRing.material);

    for (const light of this.lightPool) {
      light.dispose();
    }
    this.lightPool.length = 0;

    for (const tex of this.sharedTextures) {
      tex.dispose();
    }
    this.sharedTextures.clear();

    for (const geo of this.sharedGeos) {
      geo.dispose();
    }
    this.sharedGeos.clear();

    for (const mat of this.sharedMats) {
      disposeMaterial(mat);
    }
    this.sharedMats.clear();
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.sharedGeos.add(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.sharedMats.add(mat);
    return mat;
  }

  private disposeStructureRecord(rec: StructureVisualRecord): void {
    this.structuresGroup.remove(rec.root);
    // Clear modelSlot first so AssetLibrary's shared GLB geometries/materials are NOT disposed here
    rec.modelSlot.clear();
    disposeObject3D(rec.root, {
      skipSharedGeometries: this.sharedGeos,
      skipSharedMaterials: this.sharedMats,
    });
  }

  private createStructureVisual(
    s: PublicStructureSummary,
    tribes: ReadonlyMap<string, TribeEntity>,
  ): StructureVisualRecord {
    const root = new THREE.Group();
    root.userData = { entityKind: 'structure', entityId: s.id };
    const groundY = this.sampleHeight(s.x, s.z);
    root.position.set(s.x, groundY, s.z);

    const modelSlot = new THREE.Group();
    const fallbackSlot = new THREE.Group();
    root.add(modelSlot, fallbackSlot);

    // Subtle jade formation aura ring while 3D GLB streams in (ZERO ugly dark brown blocks!)
    const auraRing = new THREE.Mesh(this.geoFallbackRing, this.matFallbackAura);
    auraRing.position.y = 0.08;
    disableRaycast(auraRing);
    fallbackSlot.add(auraRing);

    const rec: StructureVisualRecord = {
      id: s.id,
      blueprint: s.blueprint,
      root,
      modelSlot,
      fallbackSlot,
      data: s,
    };

    // Spirit alchemy flame overlay for mint cauldron (campfire.glb already has real sculpted 3D flames!)
    if (s.blueprint === 'mint') {
      const flameOuter = new THREE.Mesh(this.geoUnitCone, this.matSpiritCyan);
      flameOuter.position.set(0, 1.48, 2.0);
      const flameInner = new THREE.Mesh(this.geoUnitCone, this.matFlameInner);
      flameInner.position.set(0, 1.4, 2.0);
      root.add(flameOuter, flameInner);
      rec.flameOuter = flameOuter;
      rec.flameInner = flameInner;
    }

    // Floating luminous spirit orb for boundary_stone & treasury
    if (s.blueprint === 'boundary_stone' || s.blueprint === 'treasury') {
      const orb = new THREE.Mesh(this.geoOcta, this.matSpiritCyan);
      const baseY = s.blueprint === 'treasury' ? 6.2 : 3.35;
      orb.scale.set(0.32, 0.52, 0.32);
      orb.position.set(0, baseY, 0);
      orb.userData['baseY'] = baseY;
      root.add(orb);
      rec.floatingOrb = orb;
    }

    // Territory formation perimeter ring for boundary_stone
    if (s.blueprint === 'boundary_stone') {
      const radius = BOUNDARY_RADIUS * TILE_SIZE;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 48; i += 1) {
        const ang = (i / 48) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(ang) * radius, 0.22, Math.sin(ang) * radius));
      }
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const tribeColor = s.tribeId ? (tribes.get(s.tribeId)?.color ?? '#38bdf8') : '#38bdf8';
      const lineMat = new THREE.LineBasicMaterial({
        color: tribeColor,
        transparent: true,
        opacity: 0.45,
      });
      const loop = new THREE.LineLoop(lineGeo, lineMat);
      disableRaycast(loop);
      root.add(loop);
      rec.territoryLine = loop;
      rec.territoryLineMat = lineMat;
    }

    // Subtle HP bar (only shown when actively damaged < 75% HP & within 18m)
    const hpBgMat = new THREE.MeshBasicMaterial({ color: 0x0f172a, side: THREE.DoubleSide });
    const hpFillMat = new THREE.MeshBasicMaterial({ color: 0x34d399, side: THREE.DoubleSide });
    const hpBg = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.16), hpBgMat);
    const hpFill = new THREE.Mesh(new THREE.PlaneGeometry(1.74, 0.11), hpFillMat);
    hpBg.position.set(0, 6.2, 0);
    hpFill.position.set(0, 6.2, 0.01);
    hpBg.visible = false;
    hpFill.visible = false;
    disableRaycast(hpBg);
    disableRaycast(hpFill);
    root.add(hpBg, hpFill);
    rec.hpBarBg = hpBg;
    rec.hpBarFill = hpFill;
    rec.hpFillMat = hpFillMat;

    this.updateStructureVisual(rec, s, tribes);
    return rec;
  }

  /**
   * Mounts the real professionally sculpted 3D GLB architecture + props + Chinese plaque & lanterns!
   */
  private mountRealStructureModel(rec: StructureVisualRecord, pack: StructureModelPack): void {
    rec.modelSlot.clear();
    const s = rec.data;

    let template: THREE.Group | undefined;
    if (s.blueprint === 'shelter' && pack.shelterVariants.length > 0) {
      template = pack.shelterVariants[hashString(s.id) % pack.shelterVariants.length];
    } else if (s.blueprint === 'boundary_stone') {
      template = pack.boundaryMonument ?? pack.blueprints.law_stele;
    } else {
      template = pack.blueprints[s.blueprint];
    }

    if (!template) return;

    const model = template.clone(true);
    if (s.blueprint === 'boundary_stone' && pack.boundaryMonument) {
      model.position.y = 0.28;
      const base = new THREE.Mesh(this.geoUnitBox, this.matFallbackStone);
      base.scale.set(1.5, 0.34, 1.5);
      base.position.y = 0.17;
      rec.modelSlot.add(base);
    }

    model.traverse((obj) => {
      obj.userData = { entityKind: 'structure', entityId: s.id };
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = !this.softwareMode;
        obj.receiveShadow = true;
      }
    });
    rec.modelSlot.add(model);
    rec.fallbackSlot.visible = false;

    const addProp = (
      tpl: THREE.Group | null,
      x: number,
      y: number,
      z: number,
      rotY = 0,
      scale = 1,
    ): void => {
      if (!tpl) return;
      const c = tpl.clone(true);
      c.position.set(x, y, z);
      c.rotation.y = rotY;
      c.scale.setScalar(scale);
      disableRaycast(c);
      rec.modelSlot.add(c);
    };

    const addPlaque = (mat: THREE.MeshStandardMaterial, y: number, z: number): void => {
      const frame = new THREE.Mesh(this.geoUnitBox, this.matGold);
      frame.scale.set(1.92, 0.68, 0.12);
      frame.position.set(0, y, z);
      const face = new THREE.Mesh(this.geoPlaquePlane, mat);
      face.scale.set(0.95, 0.95, 1);
      face.position.set(0, y, z + 0.07);
      disableRaycast(frame);
      disableRaycast(face);
      rec.modelSlot.add(frame, face);
    };

    // Bespoke Xianxia dressing props neatly fitted to each normalized landmark footprint!
    if (s.blueprint === 'market_hall') {
      addPlaque(this.matPlaqueMarket, 2.85, 2.95);
      addProp(pack.chineseLantern, -2.1, 2.15, 2.95, 0, 0.85);
      addProp(pack.chineseLantern, 2.1, 2.15, 2.95, 0, 0.85);
      addProp(pack.barrel, -2.7, 0, 2.6, 0.3, 0.95);
      addProp(pack.crate, 2.7, 0, 2.5, -0.4, 0.95);
      addProp(pack.porcelainVase, -1.4, 0, 3.0, 0, 0.95);
      addProp(pack.porcelainVase, 1.4, 0, 3.0, 0, 0.95);
    } else if (s.blueprint === 'bank') {
      addPlaque(this.matPlaqueBank, 3.25, 2.75);
      addProp(pack.chestIngots, -1.65, 0, 2.7, 0.35, 1.0);
      addProp(pack.chestIngots, 1.65, 0, 2.7, -0.35, 1.0);
      addProp(pack.chineseLantern, -1.9, 2.35, 2.75, 0, 0.8);
      addProp(pack.chineseLantern, 1.9, 2.35, 2.75, 0, 0.8);
    } else if (s.blueprint === 'treasury') {
      addPlaque(this.matPlaqueTreasury, 3.45, 2.75);
      addProp(pack.banner, -2.35, 0, 2.4, 0.15, 1.05);
      addProp(pack.banner, 2.35, 0, 2.4, -0.15, 1.05);
    } else if (s.blueprint === 'mint') {
      addPlaque(this.matPlaqueMint, 3.1, 2.15);
      addProp(pack.cauldron, 0, 0, 2.0, 0, 1.1);
      addProp(pack.barrel, -1.9, 0, 1.8, 0.4, 0.9);
    } else if (s.blueprint === 'shop_stall') {
      addProp(pack.barrel, -1.45, 0, 0.9, 0.2, 0.88);
      addProp(pack.crate, 1.45, 0, 0.8, 0.5, 0.88);
      addProp(pack.porcelainVase, 0.75, 0, 1.05, 0, 0.82);
      addProp(pack.chineseLantern, 1.18, 1.92, 0.95, 0, 0.62);
    }
  }

  private mountRealLootBagModel(rec: LootBagVisualRecord, pack: StructureModelPack): void {
    rec.modelSlot.clear();
    if (!pack.lootBag) return;
    const clone = pack.lootBag.clone(true);
    clone.traverse((o) => {
      o.userData = { entityKind: 'loot', entityId: rec.id };
    });
    rec.modelSlot.add(clone);
  }

  private mountRealCaravanModel(rec: CaravanVisualRecord, pack: StructureModelPack): void {
    rec.modelSlot.clear();
    if (!pack.cart) return;
    const cart = pack.cart.clone(true);
    cart.scale.setScalar(1.25);
    cart.traverse((o) => {
      o.userData = { entityKind: 'caravan', entityId: rec.id };
      if (o instanceof THREE.Mesh) {
        o.castShadow = !this.softwareMode;
        o.receiveShadow = true;
      }
    });
    rec.modelSlot.add(cart);
    if (pack.banner) {
      const ban = pack.banner.clone(true);
      ban.scale.setScalar(0.85);
      ban.position.set(-0.9, 0.2, -1.1);
      disableRaycast(ban);
      rec.modelSlot.add(ban);
    }
  }

  private updateStructureVisual(
    rec: StructureVisualRecord,
    s: PublicStructureSummary,
    tribes: ReadonlyMap<string, TribeEntity>,
  ): void {
    rec.data = s;
    const groundY = this.sampleHeight(s.x, s.z);
    rec.root.position.set(s.x, groundY, s.z);

    if (rec.territoryLineMat && s.tribeId) {
      const color = tribes.get(s.tribeId)?.color;
      if (color) rec.territoryLineMat.color.set(color);
    }

    if (rec.hpBarBg && rec.hpBarFill && rec.hpFillMat) {
      const ratio = s.maxHp > 0 ? Math.max(0, Math.min(1, s.hp / s.maxHp)) : 1;
      rec.hpBarBg.visible = false;
      rec.hpBarFill.visible = false;
      if (ratio < 0.65) {
        rec.hpBarFill.scale.x = Math.max(0.02, ratio);
        rec.hpFillMat.color.setHex(ratio > 0.5 ? 0x34d399 : ratio > 0.25 ? 0xfbbf24 : 0xf87171);
      }
    }
  }
}
