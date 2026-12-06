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
import { type PbrSetKey, type PbrTextureSet } from './AssetLibrary.js';
import { disableRaycast, disposeMaterial, disposeObject3D } from './dispose.js';
import {
  createCalligraphyPlaqueTexture,
  createCurvedXianxiaRoofGeometry,
  createOctagonalPagodaRoofGeometry,
} from './XianxiaGeometry.js';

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
  data: PublicStructureSummary;
  flameOuter?: THREE.Mesh;
  flameInner?: THREE.Mesh;
  smokePuffs?: THREE.Mesh[];
  floatingOrb?: THREE.Object3D;
  lockBadge?: THREE.Mesh;
  gateLeaf?: THREE.Group;
  territoryLine?: THREE.LineLoop;
  territoryLineMat?: THREE.LineBasicMaterial;
  steleRuneMat?: THREE.MeshStandardMaterial;
  bankBannerMat?: THREE.MeshStandardMaterial;
  herbGroup?: THREE.Group;
  hpBarBg?: THREE.Mesh;
  hpBarFill?: THREE.Mesh;
  hpFillMat?: THREE.MeshBasicMaterial;
}

interface LootBagVisualRecord {
  id: string;
  root: THREE.Group;
  baseY: number;
  phase: number;
}

interface CaravanVisualRecord {
  id: string;
  root: THREE.Group;
  pennant?: THREE.Mesh;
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

/**
 * Authentic Tang-Song Daoist / Chinese Xianxia Architecture Renderer (`《凡人修仙传》` inspired).
 * Renders all 16 building blueprints at human eye-height scale using real CC0 Poly Haven PBR maps,
 * sweeping concave flying-eave roofs (`飞檐翘角`), octagonal pagodas (`藏宝阁`), cinnabar lacquered
 * columns, gilded calligraphy plaques (`匾额`), glowing vermilion palace lanterns (`宫灯`),
 * spirit-storage pouches (`储物袋`), merchant carriages (`灵车`), and sword-qi combat effects.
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

  private selectionRing: THREE.Mesh;
  private selectedKind: 'structure' | 'caravan' | 'loot' | null = null;
  private selectedId: string | null = null;

  private sampleHeight: (x: number, z: number) => number = () => 0;
  private elapsed = 0;

  // Shared Tang-Song Xianxia PBR materials (upgraded with real Poly Haven PBR maps via setPbrSets)
  private readonly matCinnabar: THREE.MeshStandardMaterial;
  private readonly matDarkTimber: THREE.MeshStandardMaterial;
  private readonly matPlaster: THREE.MeshStandardMaterial;
  private readonly matJadeRoof: THREE.MeshStandardMaterial;
  private readonly matCharcoalRoof: THREE.MeshStandardMaterial;
  private readonly matMarble: THREE.MeshStandardMaterial;
  private readonly matGranite: THREE.MeshStandardMaterial;
  private readonly matBronze: THREE.MeshStandardMaterial;
  private readonly matGold: THREE.MeshStandardMaterial;
  private readonly matLanternGlow: THREE.MeshStandardMaterial;
  private readonly matWindowGlow: THREE.MeshStandardMaterial;
  private readonly matSpiritCyan: THREE.MeshStandardMaterial;
  private readonly matFlameOuter: THREE.MeshStandardMaterial;
  private readonly matFlameInner: THREE.MeshStandardMaterial;
  private readonly matSilkRed: THREE.MeshStandardMaterial;
  private readonly matSilkJade: THREE.MeshStandardMaterial;
  private readonly matSoil: THREE.MeshStandardMaterial;
  private readonly matSpiritHerb: THREE.MeshStandardMaterial;
  private readonly matSlateBoard: THREE.MeshStandardMaterial;
  private readonly matSmoke: THREE.MeshStandardMaterial;

  // Plaque materials (gilded brushwork)
  private readonly matPlaqueMarket: THREE.MeshStandardMaterial;
  private readonly matPlaqueBank: THREE.MeshStandardMaterial;
  private readonly matPlaqueTreasury: THREE.MeshStandardMaterial;
  private readonly matPlaqueMint: THREE.MeshStandardMaterial;

  // Shared architectural & curved flying-eave geometries
  private readonly geoUnitBox: THREE.BoxGeometry;
  private readonly geoUnitCyl: THREE.CylinderGeometry;
  private readonly geoUnitCone: THREE.ConeGeometry;
  private readonly geoOcta: THREE.OctahedronGeometry;
  private readonly geoSphere: THREE.IcosahedronGeometry;
  private readonly geoCurvedRoof: THREE.BufferGeometry;
  private readonly geoCurvedRoofWide: THREE.BufferGeometry;
  private readonly geoPagodaRoof: THREE.BufferGeometry;

  constructor() {
    this.structuresGroup.name = 'StructuresRoot';
    this.lootGroup.name = 'LootBagsRoot';
    this.caravansGroup.name = 'CaravansRoot';
    this.effectsGroup.name = 'CombatEffectsRoot';

    this.geoUnitBox = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    this.geoUnitCyl = this.trackGeo(new THREE.CylinderGeometry(0.5, 0.5, 1, 10));
    this.geoUnitCone = this.trackGeo(new THREE.ConeGeometry(0.5, 1, 8));
    this.geoOcta = this.trackGeo(new THREE.OctahedronGeometry(0.5, 0));
    this.geoSphere = this.trackGeo(new THREE.IcosahedronGeometry(0.5, 1));
    this.geoCurvedRoof = this.trackGeo(createCurvedXianxiaRoofGeometry(1, 1, 0.52, 0.17, 0.45));
    this.geoCurvedRoofWide = this.trackGeo(createCurvedXianxiaRoofGeometry(1, 1, 0.48, 0.16, 0.58));
    this.geoPagodaRoof = this.trackGeo(createOctagonalPagodaRoofGeometry(1, 0.72, 0.22));

    // Bright, crisp Tang-Song Xianxia PBR materials (calibrated so dark Poly Haven textures never crush to black!)
    this.matCinnabar = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xde4b35, roughness: 0.46, metalness: 0.06 }),
    );
    this.matDarkTimber = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x8b6144, roughness: 0.72, metalness: 0.04 }),
    );
    this.matPlaster = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xf7f1e3, roughness: 0.85, metalness: 0.02 }),
    );
    this.matJadeRoof = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x6ba8a2, roughness: 0.42, metalness: 0.16 }),
    );
    this.matCharcoalRoof = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x7b8d9c, roughness: 0.46, metalness: 0.12 }),
    );
    this.matMarble = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xf0ece2, roughness: 0.7, metalness: 0.04 }),
    );
    this.matGranite = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xa6aeb4, roughness: 0.84, metalness: 0.04 }),
    );
    this.matBronze = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x8c9e84, roughness: 0.36, metalness: 0.65 }),
    );
    this.matGold = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xe0b04e, roughness: 0.24, metalness: 0.84 }),
    );
    this.matLanternGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffd596,
        emissive: 0xff7b24,
        emissiveIntensity: 2.35,
        roughness: 0.28,
      }),
    );
    this.matWindowGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffe4b0,
        emissive: 0xf59e3d,
        emissiveIntensity: 1.55,
        roughness: 0.32,
      }),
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
    this.matSilkRed = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x9e2420, roughness: 0.76, side: THREE.DoubleSide }),
    );
    this.matSilkJade = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x246b60, roughness: 0.72, side: THREE.DoubleSide }),
    );
    this.matSoil = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x4b3828, roughness: 0.96 }),
    );
    this.matSpiritHerb = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x6ee7b7,
        emissive: 0x10b981,
        emissiveIntensity: 0.72,
        roughness: 0.45,
      }),
    );
    this.matSlateBoard = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x1f2830, roughness: 0.78 }),
    );
    this.matSmoke = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe6edf2,
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
      }),
    );

    // Gilded Chinese calligraphy plaques (`匾额`)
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

    // Selection beacon ring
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

  /**
   * Initializes the pooled palace-lantern & brazier PointLights (10 on hardware GPU, 2 on software WebGL
   * so SwiftShader compiles 5x faster PBR shaders without visual compromise).
   */
  initLightPool(softwareMode: boolean): void {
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

  /**
   * Attaches real downloaded Poly Haven CC0 PBR textures (Diffuse + Normal + Roughness)
   * onto all Tang-Song Xianxia architectural materials!
   */
  setPbrSets(pbrSets: Record<PbrSetKey, PbrTextureSet>, enableNormalMaps = true): void {
    const bind = (
      mat: THREE.MeshStandardMaterial,
      set: PbrTextureSet,
      normalStrength = 0.8,
    ): void => {
      mat.map = set.map;
      mat.normalMap = enableNormalMaps ? set.normalMap : null;
      mat.normalScale.set(normalStrength, normalStrength);
      mat.roughnessMap = enableNormalMaps ? set.roughnessMap : null;
      mat.needsUpdate = true;
    };

    bind(this.matCinnabar, pbrSets.plaster, 0.35);
    bind(this.matDarkTimber, pbrSets.wood, 0.65);
    bind(this.matPlaster, pbrSets.plaster, 0.55);
    bind(this.matJadeRoof, pbrSets.roof, 0.85);
    bind(this.matCharcoalRoof, pbrSets.roof, 0.8);
    bind(this.matMarble, pbrSets.flagstone, 0.5);
    bind(this.matGranite, pbrSets.cliff, 0.75);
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
        disposeObject3D(rec.root, {
          skipSharedGeometries: this.sharedGeos,
          skipSharedMaterials: this.sharedMats,
        });
        this.lootBags.delete(id);
      }
    }

    for (const bag of lootBags.values()) {
      const groundY = this.sampleHeight(bag.x, bag.z);
      const existing = this.lootBags.get(bag.id);
      if (!existing) {
        const root = new THREE.Group();
        root.userData = { entityKind: 'loot', entityId: bag.id };

        // Xianxia embroidered Spirit-Storage Pouch (`储物袋`) with glowing jade drawstring
        const pouch = new THREE.Mesh(this.geoSphere, this.matSilkJade);
        pouch.scale.set(0.42, 0.48, 0.36);
        pouch.position.y = 0.32;
        pouch.castShadow = true;

        const tie = new THREE.Mesh(this.geoUnitCyl, this.matGold);
        tie.scale.set(0.24, 0.08, 0.24);
        tie.position.y = 0.56;

        const beacon = new THREE.Mesh(this.geoOcta, this.matSpiritCyan);
        beacon.scale.setScalar(0.2);
        beacon.position.y = 0.92;

        root.add(pouch, tie, beacon);
        root.position.set(bag.x, groundY, bag.z);
        this.lootGroup.add(root);
        this.lootBags.set(bag.id, {
          id: bag.id,
          root,
          baseY: groundY,
          phase: (bag.x * 0.7 + bag.z * 1.1) % (Math.PI * 2),
        });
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
        disposeObject3D(rec.root, {
          skipSharedGeometries: this.sharedGeos,
          skipSharedMaterials: this.sharedMats,
        });
        this.caravans.delete(id);
      }
    }

    for (const caravan of caravans.values()) {
      const groundY = this.sampleHeight(caravan.x, caravan.z);
      const existing = this.caravans.get(caravan.id);
      if (!existing) {
        const root = new THREE.Group();
        root.userData = { entityKind: 'caravan', entityId: caravan.id };

        // Ornate Chinese Xianxia Merchant Spirit-Carriage (`商会灵车`) with curved canopy roof & lanterns
        const chassis = new THREE.Mesh(this.geoUnitBox, this.matDarkTimber);
        chassis.scale.set(1.7, 0.38, 2.75);
        chassis.position.y = 0.75;
        chassis.castShadow = true;
        root.add(chassis);

        const cabin = new THREE.Mesh(this.geoUnitBox, this.matCinnabar);
        cabin.scale.set(1.5, 1.05, 1.95);
        cabin.position.y = 1.45;
        cabin.castShadow = true;
        root.add(cabin);

        const roof = new THREE.Mesh(this.geoCurvedRoof, this.matJadeRoof);
        roof.scale.set(2.15, 0.78, 2.65);
        roof.position.y = 1.98;
        roof.castShadow = true;
        root.add(roof);

        for (const wx of [-0.92, 0.92] as const) {
          for (const wz of [-0.9, 0.9] as const) {
            const wheel = new THREE.Mesh(this.geoUnitCyl, this.matDarkTimber);
            wheel.scale.set(0.84, 0.16, 0.84);
            wheel.rotation.z = Math.PI / 2;
            wheel.position.set(wx, 0.44, wz);
            root.add(wheel);
          }
        }

        const lantern = this.buildPalaceLantern(0.75);
        lantern.position.set(0, 1.75, 1.42);
        root.add(lantern);

        const pole = new THREE.Mesh(this.geoUnitCyl, this.matGold);
        pole.scale.set(0.06, 2.6, 0.06);
        pole.position.set(-0.78, 2.05, -1.05);
        const pennant = new THREE.Mesh(this.geoUnitBox, this.matSilkRed);
        pennant.scale.set(0.05, 0.65, 0.95);
        pennant.position.set(-0.78, 2.95, -0.58);
        root.add(pole, pennant);

        root.position.set(caravan.x, groundY, caravan.z);
        this.caravansGroup.add(root);
        this.caravans.set(caravan.id, { id: caravan.id, root, pennant });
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
        // Luminous Xianxia Sword-Qi Crescent Arc (`剑气斩`)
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
        // Flying Sword-Qi Spirit Bolt (`飞剑流光`)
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

      // Animate bronze brazier / alchemy cauldron flames & smoke
      if (rec.flameOuter && rec.flameInner) {
        const active =
          (s.blueprint === 'campfire' && s.lit && s.fuel > 0) || s.blueprint === 'mint';
        rec.flameOuter.visible = active;
        rec.flameInner.visible = active;
        if (active) {
          const flick = 0.88 + Math.sin(this.elapsed * 11 + s.x) * 0.14;
          rec.flameOuter.scale.set(0.45 * flick, 0.82 * flick, 0.45 * flick);
          rec.flameOuter.rotation.y = this.elapsed * 2.1;
          rec.flameInner.scale.set(0.26 * flick, 0.54 * flick, 0.26 * flick);

          const dx = rec.root.position.x - camera.position.x;
          const dz = rec.root.position.z - camera.position.z;
          this.lightCandidates.push({
            x: rec.root.position.x,
            y: rec.root.position.y + 1.9,
            z: rec.root.position.z,
            color: s.blueprint === 'mint' ? 0x67e8f9 : 0xff9f45,
            intensity: (s.blueprint === 'mint' ? 3.2 : 3.8) * flick,
            distance: 15,
            decay: 1.7,
            distSq: dx * dx + dz * dz,
          });
        }
      }

      // Warm palace-lantern glow pools for major Xianxia civic halls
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
          z: rec.root.position.z + 1.4,
          color: s.blueprint === 'treasury' ? 0x5eead4 : 0xffb357,
          intensity: 3.1,
          distance: 16,
          decay: 1.65,
          distSq: dx * dx + dz * dz,
        });
      }

      // Floating glowing spirit-array orb / formation crystal
      if (rec.floatingOrb) {
        rec.floatingOrb.rotation.y = this.elapsed * 1.1;
        rec.floatingOrb.position.y =
          ((rec.floatingOrb.userData['baseY'] as number | undefined) ?? 3.0) +
          Math.sin(this.elapsed * 2.4 + s.x) * 0.14;
      }

      if (rec.smokePuffs) {
        const showSmoke =
          (s.blueprint === 'campfire' && s.lit && s.fuel > 0) || s.blueprint === 'mint';
        for (let i = 0; i < rec.smokePuffs.length; i += 1) {
          const puff = rec.smokePuffs[i]!;
          puff.visible = showSmoke;
          if (showSmoke) {
            const cycle = (this.elapsed * 0.42 + i / rec.smokePuffs.length) % 1;
            puff.position.set(
              Math.sin(cycle * 6 + i) * 0.22,
              1.6 + cycle * 2.8,
              Math.cos(cycle * 5 + i) * 0.18,
            );
            puff.scale.setScalar(0.18 + cycle * 0.44);
          }
        }
      }

      if (rec.steleRuneMat) {
        rec.steleRuneMat.emissiveIntensity = 1.0 + Math.sin(this.elapsed * 2.5 + s.z) * 0.35;
      }

      // Only show damaged structure HP bars when actively under siege (< 75% HP) AND within 18m (billboarded)
      if (rec.hpBarBg && rec.hpBarFill) {
        const ratio = s.maxHp > 0 ? Math.max(0, Math.min(1, s.hp / s.maxHp)) : 1;
        const distSq =
          (rec.root.position.x - camera.position.x) ** 2 +
          (rec.root.position.z - camera.position.z) ** 2;
        const showHp = ratio < 0.75 && distSq < 18 * 18;
        rec.hpBarBg.visible = showHp;
        rec.hpBarFill.visible = showHp;
        if (showHp) {
          rec.hpBarBg.quaternion.copy(camera.quaternion);
          rec.hpBarFill.quaternion.copy(camera.quaternion);
        }
      }
    }

    // Assign pooled lights to closest active lanterns/braziers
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

    // Bob Spirit-Storage Pouches
    for (const bag of this.lootBags.values()) {
      bag.root.position.y = bag.baseY + Math.sin(this.elapsed * 3.1 + bag.phase) * 0.08;
      bag.root.rotation.y = this.elapsed * 0.9 + bag.phase;
    }

    // Flutter merchant caravan silk pennants
    for (const caravan of this.caravans.values()) {
      if (caravan.pennant) {
        caravan.pennant.rotation.y = Math.sin(this.elapsed * 5.2) * 0.22;
      }
    }

    // Advance sword-qi combat effects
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

    // Selection beacon
    if (this.selectedKind && this.selectedId) {
      let targetObj: THREE.Object3D | undefined;
      let scale = 1.2;
      if (this.selectedKind === 'structure') {
        targetObj = this.structures.get(this.selectedId)?.root;
        scale = 1.65;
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
        const pulse = scale * (1 + Math.sin(this.elapsed * 4.2) * 0.06);
        this.selectionRing.scale.setScalar(pulse);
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

    for (const rec of this.lootBags.values()) {
      this.lootGroup.remove(rec.root);
      disposeObject3D(rec.root, {
        skipSharedGeometries: this.sharedGeos,
        skipSharedMaterials: this.sharedMats,
      });
    }
    this.lootBags.clear();

    for (const rec of this.caravans.values()) {
      this.caravansGroup.remove(rec.root);
      disposeObject3D(rec.root, {
        skipSharedGeometries: this.sharedGeos,
        skipSharedMaterials: this.sharedMats,
      });
    }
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
    disposeObject3D(rec.root, {
      skipSharedGeometries: this.sharedGeos,
      skipSharedMaterials: this.sharedMats,
    });
  }

  private buildPalaceLantern(scale = 1): THREE.Group {
    const g = new THREE.Group();
    const top = new THREE.Mesh(this.geoUnitCone, this.matGold);
    top.scale.set(0.36, 0.14, 0.36);
    top.position.y = 0.24;
    const body = new THREE.Mesh(this.geoUnitCyl, this.matLanternGlow);
    body.scale.set(0.34, 0.36, 0.34);
    const bot = new THREE.Mesh(this.geoUnitCyl, this.matCinnabar);
    bot.scale.set(0.24, 0.08, 0.24);
    bot.position.y = -0.22;
    const tassel = new THREE.Mesh(this.geoUnitCyl, this.matSilkRed);
    tassel.scale.set(0.06, 0.22, 0.06);
    tassel.position.y = -0.36;
    g.add(top, body, bot, tassel);
    g.scale.setScalar(scale);
    return g;
  }

  private addBox(
    parent: THREE.Object3D,
    mat: THREE.Material,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    castShadow = true,
  ): THREE.Mesh {
    const m = new THREE.Mesh(this.geoUnitBox, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  private addCyl(
    parent: THREE.Object3D,
    mat: THREE.Material,
    diameter: number,
    h: number,
    x: number,
    y: number,
    z: number,
    castShadow = true,
  ): THREE.Mesh {
    const m = new THREE.Mesh(this.geoUnitCyl, mat);
    m.scale.set(diameter, h, diameter);
    m.position.set(x, y, z);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  private createStructureVisual(
    s: PublicStructureSummary,
    tribes: ReadonlyMap<string, TribeEntity>,
  ): StructureVisualRecord {
    const root = new THREE.Group();
    root.userData = { entityKind: 'structure', entityId: s.id };
    const groundY = this.sampleHeight(s.x, s.z);
    root.position.set(s.x, groundY, s.z);

    const rec: StructureVisualRecord = {
      id: s.id,
      blueprint: s.blueprint,
      root,
      data: s,
    };

    switch (s.blueprint) {
      case 'market_hall':
        this.buildWanbaoPavilion(root);
        break;
      case 'bank':
        this.buildJubaoBank(root, rec);
        break;
      case 'treasury':
        this.buildCangbaoPagoda(root, rec);
        break;
      case 'watchtower':
        this.buildStarWatchPagoda(root, rec);
        break;
      case 'mint':
        this.buildAlchemyHall(root, rec);
        break;
      case 'shelter':
        this.buildDaoistCourtyard(root);
        break;
      case 'shop_stall':
        this.buildXianxiaStall(root);
        break;
      case 'price_board':
        this.buildPriceKiosk(root);
        break;
      case 'law_stele':
        this.buildLawStele(root, rec);
        break;
      case 'campfire':
        this.buildSpiritBrazier(root, rec);
        break;
      case 'farm_plot':
        this.buildSpiritHerbField(root, rec);
        break;
      case 'workbench':
        this.buildForgePavilion(root);
        break;
      case 'storage':
        this.buildSpiritWarehouse(root);
        break;
      case 'wall':
        this.buildSectWall(root);
        break;
      case 'gate':
        this.buildSectGate(root, rec);
        break;
      case 'boundary_stone':
        this.buildFormationPillar(root, rec, tribes);
        break;
    }

    // Subtle HP bar (only visible when damaged)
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

  /** `market_hall` → 万宝楼 (Grand 2-Story Tang-Song Flying-Eave Exchange Pavilion, ~8.2m tall!) */
  private buildWanbaoPavilion(root: THREE.Group): void {
    // Double-stepped carved white-marble terrace plinth (`须弥座台基`)
    this.addBox(root, this.matMarble, 6.4, 0.48, 5.4, 0, 0.24, 0);
    this.addBox(root, this.matMarble, 5.7, 0.36, 4.7, 0, 0.66, 0);
    // Front marble ceremonial stairs
    this.addBox(root, this.matMarble, 2.2, 0.24, 0.9, 0, 0.12, 3.05);
    this.addBox(root, this.matMarble, 2.0, 0.48, 0.55, 0, 0.36, 2.75);

    // 1st floor recessed white plaster hall + warm glowing lattice doors/windows
    this.addBox(root, this.matPlaster, 4.2, 2.6, 3.2, 0, 2.14, 0);
    this.addBox(root, this.matWindowGlow, 1.85, 1.95, 3.3, 0, 1.95, 0, false);
    this.addBox(root, this.matDarkTimber, 0.12, 2.0, 3.34, 0, 1.95, 0, false);

    // 8 Cinnabar-red lacquered outer colonnade pillars (`朱漆回廊柱`)
    for (const px of [-2.45, -0.95, 0.95, 2.45] as const) {
      for (const pz of [-1.95, 1.95] as const) {
        this.addCyl(root, this.matCinnabar, 0.28, 2.75, px, 2.2, pz);
      }
    }

    // 1st-tier sweeping concave flying-eave roof (`重檐歇山顶`)
    const lowerRoof = new THREE.Mesh(this.geoCurvedRoofWide, this.matJadeRoof);
    lowerRoof.scale.set(6.8, 1.45, 5.6);
    lowerRoof.position.set(0, 3.45, 0);
    lowerRoof.castShadow = true;
    lowerRoof.receiveShadow = true;
    root.add(lowerRoof);

    // 2nd floor gallery chamber + gilded glowing windows
    this.addBox(root, this.matCinnabar, 3.6, 2.05, 2.7, 0, 4.95, 0);
    this.addBox(root, this.matWindowGlow, 2.6, 1.15, 2.8, 0, 5.05, 0, false);
    this.addBox(root, this.matWindowGlow, 3.7, 1.15, 1.7, 0, 5.05, 0, false);

    // 2nd-tier majestic flying-eave crown roof + gilded golden ridge & finial (`宝顶`)
    const upperRoof = new THREE.Mesh(this.geoCurvedRoofWide, this.matJadeRoof);
    upperRoof.scale.set(5.4, 1.85, 4.5);
    upperRoof.position.set(0, 5.95, 0);
    upperRoof.castShadow = true;
    root.add(upperRoof);

    this.addBox(root, this.matGold, 2.7, 0.22, 0.22, 0, 7.82, 0, false);
    const finial = new THREE.Mesh(this.geoOcta, this.matGold);
    finial.scale.set(0.32, 0.56, 0.32);
    finial.position.set(0, 8.18, 0);
    root.add(finial);

    // Gilded Calligraphy Plaque (`万宝楼`) hanging prominently above front entrance
    this.addBox(root, this.matGold, 2.1, 0.78, 0.14, 0, 3.55, 2.38, false);
    const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.98, 0.68), this.matPlaqueMarket);
    plaque.position.set(0, 3.55, 2.46);
    root.add(plaque);

    // 4 Glowing Palace Lanterns under the lower eaves
    for (const lx of [-2.45, 2.45] as const) {
      for (const lz of [-2.05, 2.05] as const) {
        const ltn = this.buildPalaceLantern(0.85);
        ltn.position.set(lx, 3.12, lz);
        root.add(ltn);
      }
    }
  }

  /** `bank` → 聚宝钱庄 (Fortified Granite & Cinnabar Spirit-Stone Vault Hall, ~6.4m tall) */
  private buildJubaoBank(root: THREE.Group, rec: StructureVisualRecord): void {
    this.addBox(root, this.matMarble, 5.4, 0.65, 4.6, 0, 0.32, 0);
    this.addBox(root, this.matGranite, 4.6, 2.95, 3.8, 0, 2.12, 0);

    // Cinnabar-red corner timber pilasters & gilded trim
    for (const px of [-2.32, 2.32] as const) {
      for (const pz of [-1.92, 1.92] as const) {
        this.addCyl(root, this.matCinnabar, 0.28, 3.05, px, 2.15, pz);
      }
    }

    // Iron-studded vermilion vault gates + golden lion knockers
    this.addBox(root, this.matCinnabar, 1.65, 2.25, 0.18, 0, 1.78, 1.92);
    this.addBox(root, this.matGold, 0.18, 0.18, 0.24, -0.35, 1.85, 1.95, false);
    this.addBox(root, this.matGold, 0.18, 0.18, 0.24, 0.35, 1.85, 1.95, false);

    // Sweeping dark-jade flying-eave roof
    const roof = new THREE.Mesh(this.geoCurvedRoofWide, this.matJadeRoof);
    roof.scale.set(6.0, 1.95, 5.2);
    roof.position.set(0, 3.6, 0);
    roof.castShadow = true;
    root.add(roof);
    this.addBox(root, this.matGold, 2.9, 0.2, 0.2, 0, 5.56, 0, false);

    // Gilded Plaque (`聚宝钱庄`)
    this.addBox(root, this.matGold, 1.95, 0.72, 0.12, 0, 3.4, 2.12, false);
    const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.84, 0.62), this.matPlaqueBank);
    plaque.position.set(0, 3.4, 2.19);
    root.add(plaque);

    // Hanging sect silk banners flanking gate
    const bannerMat = new THREE.MeshStandardMaterial({
      color: 0xc28a2e,
      roughness: 0.7,
      side: THREE.DoubleSide,
    });
    rec.bankBannerMat = bannerMat;
    for (const bx of [-1.5, 1.5] as const) {
      const banner = new THREE.Mesh(this.geoUnitBox, bannerMat);
      banner.scale.set(0.42, 1.55, 0.05);
      banner.position.set(bx, 2.15, 2.02);
      root.add(banner);
    }

    for (const lx of [-2.15, 2.15] as const) {
      const ltn = this.buildPalaceLantern(0.8);
      ltn.position.set(lx, 3.1, 2.18);
      root.add(ltn);
    }
  }

  /** `treasury` → 藏宝阁 (3-Story Octagonal Xianxia Pagoda, ~9.4m tall!) */
  private buildCangbaoPagoda(root: THREE.Group, rec: StructureVisualRecord): void {
    // Octagonal carved white-marble terrace plinth
    const base = new THREE.Mesh(new THREE.CylinderGeometry(2.85, 3.1, 0.75, 8), this.matMarble);
    base.position.y = 0.37;
    base.castShadow = true;
    base.receiveShadow = true;
    root.add(base);

    const tiers = [
      { y: 0.75, r: 2.15, h: 2.25, roofR: 3.15, roofH: 1.25 },
      { y: 3.05, r: 1.68, h: 1.9, roofR: 2.52, roofH: 1.15 },
      { y: 5.05, r: 1.24, h: 1.6, roofR: 1.95, roofH: 1.35 },
    ];

    for (let i = 0; i < tiers.length; i += 1) {
      const t = tiers[i]!;
      const wall = new THREE.Mesh(
        new THREE.CylinderGeometry(t.r, t.r, t.h, 8),
        i === 0 ? this.matPlaster : this.matCinnabar,
      );
      wall.position.y = t.y + t.h * 0.5;
      wall.castShadow = true;
      wall.receiveShadow = true;
      root.add(wall);

      // Glowing spirit-jade window bands on upper tiers
      const winBand = new THREE.Mesh(
        new THREE.CylinderGeometry(t.r + 0.04, t.r + 0.04, 0.62, 8),
        i === 2 ? this.matSpiritCyan : this.matWindowGlow,
      );
      winBand.position.y = t.y + t.h * 0.55;
      root.add(winBand);

      // Sweeping 8-sided upturned flying-eave pagoda roof
      const roof = new THREE.Mesh(this.geoPagodaRoof, this.matJadeRoof);
      roof.scale.set(t.roofR, t.roofH, t.roofR);
      roof.position.y = t.y + t.h - 0.05;
      roof.castShadow = true;
      root.add(roof);
    }

    // Golden Pagoda Spire (`鎏金刹顶`) + hovering cyan Spirit-Treasure Orb
    this.addCyl(root, this.matGold, 0.16, 1.35, 0, 8.35, 0, false);
    const orb = new THREE.Mesh(this.geoOcta, this.matSpiritCyan);
    orb.scale.setScalar(0.38);
    orb.position.set(0, 9.25, 0);
    orb.userData['baseY'] = 9.25;
    root.add(orb);
    rec.floatingOrb = orb;

    // Plaque (`藏宝阁`)
    this.addBox(root, this.matGold, 1.65, 0.62, 0.12, 0, 2.75, 2.28, false);
    const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.56, 0.54), this.matPlaqueTreasury);
    plaque.position.set(0, 2.75, 2.35);
    root.add(plaque);
  }

  /** `watchtower` → 观星御剑台 (Tall Stone & Cinnabar Daoist Observatory Tower, ~8.6m tall) */
  private buildStarWatchPagoda(root: THREE.Group, rec: StructureVisualRecord): void {
    // Tapered stone citadel plinth
    const stoneBase = new THREE.Mesh(
      new THREE.CylinderGeometry(1.45, 1.95, 4.4, 8),
      this.matGranite,
    );
    stoneBase.position.y = 2.2;
    stoneBase.castShadow = true;
    stoneBase.receiveShadow = true;
    root.add(stoneBase);

    // Timber balcony collar
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(1.95, 1.6, 0.36, 8), this.matDarkTimber);
    deck.position.y = 4.48;
    root.add(deck);

    // 4 Open pavilion cinnabar columns
    for (let i = 0; i < 4; i += 1) {
      const ang = (i / 4) * Math.PI * 2 + Math.PI / 4;
      this.addCyl(
        root,
        this.matCinnabar,
        0.18,
        2.1,
        Math.cos(ang) * 1.35,
        5.65,
        Math.sin(ang) * 1.35,
      );
    }

    // Sweeping octagonal pavilion spire roof
    const roof = new THREE.Mesh(this.geoPagodaRoof, this.matCharcoalRoof);
    roof.scale.set(2.45, 1.55, 2.45);
    roof.position.y = 6.65;
    roof.castShadow = true;
    root.add(roof);

    // Hovering luminous Jade Observation Crystal inside open gallery
    const crystal = new THREE.Mesh(this.geoOcta, this.matSpiritCyan);
    crystal.scale.set(0.32, 0.52, 0.32);
    crystal.position.set(0, 5.7, 0);
    crystal.userData['baseY'] = 5.7;
    root.add(crystal);
    rec.floatingOrb = crystal;
  }

  /** `mint` → 炼丹炼器坊 (Open-Sided Alchemy Pavilion + Glowing Bronze Three-Legged Cauldron!) */
  private buildAlchemyHall(root: THREE.Group, rec: StructureVisualRecord): void {
    this.addBox(root, this.matMarble, 4.2, 0.42, 4.2, 0, 0.21, 0);

    for (const px of [-1.75, 1.75] as const) {
      for (const pz of [-1.75, 1.75] as const) {
        this.addCyl(root, this.matCinnabar, 0.24, 2.85, px, 1.82, pz);
      }
    }

    const roof = new THREE.Mesh(this.geoCurvedRoof, this.matCharcoalRoof);
    roof.scale.set(4.85, 1.55, 4.85);
    roof.position.y = 3.2;
    roof.castShadow = true;
    root.add(roof);

    // Plaque (`炼丹阁`)
    this.addBox(root, this.matGold, 1.5, 0.56, 0.12, 0, 3.05, 1.92, false);
    const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.48), this.matPlaqueMint);
    plaque.position.set(0, 3.05, 1.99);
    root.add(plaque);

    // Central Ornate Bronze Alchemy Cauldron (`青铜炼丹炉`)
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.72, 12, 10), this.matBronze);
    body.scale.set(1, 0.82, 1);
    body.position.y = 1.18;
    body.castShadow = true;
    root.add(body);

    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.54, 0.08, 8, 16), this.matGold);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 1.62;
    root.add(rim);

    const flameOuter = new THREE.Mesh(this.geoUnitCone, this.matSpiritCyan);
    flameOuter.position.set(0, 2.02, 0);
    const flameInner = new THREE.Mesh(this.geoUnitCone, this.matFlameInner);
    flameInner.position.set(0, 1.95, 0);
    root.add(flameOuter, flameInner);
    rec.flameOuter = flameOuter;
    rec.flameInner = flameInner;

    const smokePuffs: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i += 1) {
      const puff = new THREE.Mesh(this.geoSphere, this.matSmoke);
      disableRaycast(puff);
      root.add(puff);
      smokePuffs.push(puff);
    }
    rec.smokePuffs = smokePuffs;
  }

  /** `shelter` → 青瓦白墙修仙雅舍 (Tang-Song White-Plaster & Dark-Jade Tile Courtyard House) */
  private buildDaoistCourtyard(root: THREE.Group): void {
    this.addBox(root, this.matMarble, 4.0, 0.36, 3.4, 0, 0.18, 0);
    this.addBox(root, this.matPlaster, 3.4, 2.35, 2.75, 0, 1.54, 0);

    // Exposed dark timber corner posts & eaves beam
    for (const px of [-1.72, 1.72] as const) {
      for (const pz of [-1.4, 1.4] as const) {
        this.addCyl(root, this.matDarkTimber, 0.18, 2.4, px, 1.54, pz);
      }
    }

    // Carved wooden doorway & glowing warm lattice windows
    this.addBox(root, this.matCinnabar, 0.92, 1.85, 0.14, 0, 1.28, 1.38);
    this.addBox(root, this.matWindowGlow, 0.68, 0.72, 0.12, -1.05, 1.68, 1.38, false);
    this.addBox(root, this.matWindowGlow, 0.68, 0.72, 0.12, 1.05, 1.68, 1.38, false);

    // Sweeping concave dark-jade flying-eave roof
    const roof = new THREE.Mesh(this.geoCurvedRoofWide, this.matJadeRoof);
    roof.scale.set(4.55, 1.42, 3.85);
    roof.position.y = 2.68;
    roof.castShadow = true;
    root.add(roof);

    // Warm doorway palace lantern
    const ltn = this.buildPalaceLantern(0.68);
    ltn.position.set(0.68, 2.32, 1.68);
    root.add(ltn);
  }

  /** `shop_stall` → 坊市灵铺 (Xianxia Silk & Lacquer Stall with Glowing Jade Slips & Elixirs) */
  private buildXianxiaStall(root: THREE.Group): void {
    this.addBox(root, this.matDarkTimber, 2.6, 0.95, 1.25, 0, 0.48, 0);
    for (const px of [-1.25, 1.25] as const) {
      for (const pz of [-0.58, 0.58] as const) {
        this.addCyl(root, this.matCinnabar, 0.13, 2.45, px, 1.22, pz);
      }
    }

    const roof = new THREE.Mesh(this.geoCurvedRoofWide, this.matSilkRed);
    roof.scale.set(3.2, 0.85, 2.15);
    roof.position.y = 2.38;
    roof.castShadow = true;
    root.add(roof);

    // Glowing jade slips (`玉简`) & golden elixir gourds on counter
    for (let i = -2; i <= 2; i += 1) {
      const slip = new THREE.Mesh(this.geoUnitBox, i % 2 === 0 ? this.matSpiritCyan : this.matGold);
      slip.scale.set(0.24, 0.08, 0.34);
      slip.position.set(i * 0.42, 1.0, 0.15);
      root.add(slip);
    }

    const ltn = this.buildPalaceLantern(0.65);
    ltn.position.set(1.22, 2.1, 0.82);
    root.add(ltn);
  }

  /** `price_board` → 灵石行情碑亭 (Curved-Eave Timber Notice Kiosk) */
  private buildPriceKiosk(root: THREE.Group): void {
    for (const px of [-0.95, 0.95] as const) {
      this.addCyl(root, this.matCinnabar, 0.15, 2.55, px, 1.28, 0);
    }
    this.addBox(root, this.matSlateBoard, 1.75, 1.18, 0.14, 0, 1.62, 0);
    this.addBox(root, this.matGold, 1.45, 0.08, 0.18, 0, 1.95, 0, false);
    this.addBox(root, this.matGold, 1.45, 0.06, 0.18, 0, 1.65, 0, false);
    this.addBox(root, this.matGold, 1.45, 0.06, 0.18, 0, 1.35, 0, false);

    const roof = new THREE.Mesh(this.geoCurvedRoofWide, this.matCharcoalRoof);
    roof.scale.set(2.55, 0.68, 1.35);
    roof.position.y = 2.52;
    roof.castShadow = true;
    root.add(roof);
  }

  /** `law_stele` → 宗门律碑 (Carved Jade-Granite Monolith with Luminous Gold Runes) */
  private buildLawStele(root: THREE.Group, rec: StructureVisualRecord): void {
    this.addBox(root, this.matMarble, 1.85, 0.42, 1.35, 0, 0.21, 0);
    this.addBox(root, this.matGranite, 1.18, 2.85, 0.42, 0, 1.82, 0);

    const runeMat = new THREE.MeshStandardMaterial({
      color: 0xfde68a,
      emissive: 0xf59e0b,
      emissiveIntensity: 1.15,
      roughness: 0.25,
    });
    rec.steleRuneMat = runeMat;
    for (let r = 0; r < 5; r += 1) {
      this.addBox(root, runeMat, 0.72, 0.09, 0.46, 0, 1.05 + r * 0.36, 0, false);
    }

    const cap = new THREE.Mesh(this.geoCurvedRoofWide, this.matJadeRoof);
    cap.scale.set(1.95, 0.62, 1.18);
    cap.position.y = 3.22;
    cap.castShadow = true;
    root.add(cap);
  }

  /** `campfire` → 聚灵青铜火鼎 (Ornate Bronze Tripod Brazier with Spirit Flames) */
  private buildSpiritBrazier(root: THREE.Group, rec: StructureVisualRecord): void {
    // Carved stone hearth base
    const hearth = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.12, 0.28, 8), this.matMarble);
    hearth.position.y = 0.14;
    hearth.receiveShadow = true;
    root.add(hearth);

    // Bronze tripod basin (`青铜火鼎`)
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.46, 0.62, 10), this.matBronze);
    bowl.position.y = 0.68;
    bowl.castShadow = true;
    root.add(bowl);

    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.07, 6, 16), this.matGold);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.98;
    root.add(rim);

    const flameOuter = new THREE.Mesh(this.geoUnitCone, this.matFlameOuter);
    flameOuter.position.set(0, 1.38, 0);
    const flameInner = new THREE.Mesh(this.geoUnitCone, this.matFlameInner);
    flameInner.position.set(0, 1.28, 0);
    root.add(flameOuter, flameInner);
    rec.flameOuter = flameOuter;
    rec.flameInner = flameInner;

    const smokePuffs: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i += 1) {
      const puff = new THREE.Mesh(this.geoSphere, this.matSmoke);
      disableRaycast(puff);
      root.add(puff);
      smokePuffs.push(puff);
    }
    rec.smokePuffs = smokePuffs;
  }

  /** `farm_plot` → 灵草灵田 (Stone-Bordered Terraced Luminous Spirit-Herb Field) */
  private buildSpiritHerbField(root: THREE.Group, rec: StructureVisualRecord): void {
    this.addBox(root, this.matMarble, 3.1, 0.24, 3.1, 0, 0.12, 0, false);
    this.addBox(root, this.matSoil, 2.75, 0.28, 2.75, 0, 0.15, 0, false);

    const herbGroup = new THREE.Group();
    for (let rz = -1; rz <= 1; rz += 1) {
      for (let rx = -1; rx <= 1; rx += 1) {
        const stem = new THREE.Mesh(this.geoUnitCone, this.matSpiritHerb);
        stem.scale.set(0.32, 0.68, 0.32);
        stem.position.set(rx * 0.78, 0.56, rz * 0.78);
        herbGroup.add(stem);
      }
    }
    root.add(herbGroup);
    rec.herbGroup = herbGroup;
  }

  /** `workbench` → 炼器锻造台 */
  private buildForgePavilion(root: THREE.Group): void {
    this.addBox(root, this.matDarkTimber, 2.2, 0.92, 1.35, 0, 0.46, 0);
    this.addBox(root, this.matBronze, 0.85, 0.42, 0.52, -0.45, 1.12, 0);
    this.addBox(root, this.matGold, 0.52, 0.12, 0.18, 0.5, 0.98, 0.12);
    const canopy = new THREE.Mesh(this.geoCurvedRoofWide, this.matCharcoalRoof);
    canopy.scale.set(2.9, 0.78, 2.05);
    canopy.position.y = 2.45;
    canopy.castShadow = true;
    root.add(canopy);
    for (const px of [-1.05, 1.05] as const) {
      for (const pz of [-0.62, 0.62] as const) {
        this.addCyl(root, this.matCinnabar, 0.12, 2.45, px, 1.22, pz);
      }
    }
  }

  /** `storage` → 灵材库房 */
  private buildSpiritWarehouse(root: THREE.Group): void {
    this.addBox(root, this.matGranite, 3.1, 1.95, 2.6, 0, 0.98, 0);
    this.addBox(root, this.matCinnabar, 1.1, 1.55, 0.15, 0, 0.8, 1.32);
    const roof = new THREE.Mesh(this.geoCurvedRoofWide, this.matCharcoalRoof);
    roof.scale.set(3.85, 1.15, 3.35);
    roof.position.y = 1.92;
    roof.castShadow = true;
    root.add(roof);
  }

  /** `wall` → 青石宗门城墙 */
  private buildSectWall(root: THREE.Group): void {
    this.addBox(root, this.matGranite, 2.1, 2.75, 0.88, 0, 1.38, 0);
    const cap = new THREE.Mesh(this.geoCurvedRoofWide, this.matJadeRoof);
    cap.scale.set(2.25, 0.45, 1.25);
    cap.position.y = 2.72;
    root.add(cap);
  }

  /** `gate` → 朱漆宗门城门 */
  private buildSectGate(root: THREE.Group, rec: StructureVisualRecord): void {
    this.addBox(root, this.matGranite, 0.72, 3.25, 0.95, -1.15, 1.62, 0);
    this.addBox(root, this.matGranite, 0.72, 3.25, 0.95, 1.15, 1.62, 0);
    this.addBox(root, this.matCinnabar, 3.1, 0.46, 0.9, 0, 3.18, 0);

    const roof = new THREE.Mesh(this.geoCurvedRoofWide, this.matJadeRoof);
    roof.scale.set(3.85, 1.05, 1.85);
    roof.position.y = 3.4;
    roof.castShadow = true;
    root.add(roof);

    const gateLeaf = new THREE.Group();
    gateLeaf.position.set(-0.78, 0, 0);
    this.addBox(gateLeaf, this.matCinnabar, 1.52, 2.65, 0.18, 0.76, 1.34, 0);
    root.add(gateLeaf);
    rec.gateLeaf = gateLeaf;
  }

  /** `boundary_stone` → 护山大阵阵石 (Floating Spirit Formation Obelisk + Territory Ring) */
  private buildFormationPillar(
    root: THREE.Group,
    rec: StructureVisualRecord,
    tribes: ReadonlyMap<string, TribeEntity>,
  ): void {
    this.addBox(root, this.matMarble, 1.45, 0.42, 1.45, 0, 0.21, 0);
    this.addCyl(root, this.matGranite, 0.62, 2.1, 0, 1.45, 0);

    const crystal = new THREE.Mesh(this.geoOcta, this.matSpiritCyan);
    crystal.scale.set(0.42, 0.78, 0.42);
    crystal.position.set(0, 3.15, 0);
    crystal.userData['baseY'] = 3.15;
    root.add(crystal);
    rec.floatingOrb = crystal;

    // Subtle territory formation perimeter circle
    const radius = BOUNDARY_RADIUS * TILE_SIZE;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 48; i += 1) {
      const ang = (i / 48) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(ang) * radius, 0.22, Math.sin(ang) * radius));
    }
    const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const tribeColor = rec.data.tribeId
      ? (tribes.get(rec.data.tribeId)?.color ?? '#38bdf8')
      : '#38bdf8';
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

  private updateStructureVisual(
    rec: StructureVisualRecord,
    s: PublicStructureSummary,
    tribes: ReadonlyMap<string, TribeEntity>,
  ): void {
    rec.data = s;
    const groundY = this.sampleHeight(s.x, s.z);
    rec.root.position.set(s.x, groundY, s.z);

    if (rec.gateLeaf) {
      rec.gateLeaf.rotation.y = s.gateOpen ? Math.PI * 0.42 : 0;
    }

    if (rec.herbGroup) {
      const vitality = s.maxHp > 0 ? Math.max(0.4, Math.min(1, s.hp / s.maxHp)) : 1;
      rec.herbGroup.scale.set(1, vitality, 1);
    }

    if (rec.territoryLineMat && s.tribeId) {
      const color = tribes.get(s.tribeId)?.color;
      if (color) rec.territoryLineMat.color.set(color);
    }

    if (rec.bankBannerMat && s.tribeId) {
      const color = tribes.get(s.tribeId)?.color;
      if (color) rec.bankBannerMat.color.set(color);
    }

    if (rec.hpBarBg && rec.hpBarFill && rec.hpFillMat) {
      const ratio = s.maxHp > 0 ? Math.max(0, Math.min(1, s.hp / s.maxHp)) : 1;
      const showHp = ratio < 0.75;
      rec.hpBarBg.visible = showHp;
      rec.hpBarFill.visible = showHp;
      if (showHp) {
        rec.hpBarFill.scale.x = Math.max(0.02, ratio);
        rec.hpFillMat.color.setHex(ratio > 0.5 ? 0x34d399 : ratio > 0.25 ? 0xfbbf24 : 0xf87171);
      }
    }
  }
}
