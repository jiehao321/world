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
import { disableRaycast, disposeMaterial, disposeObject3D } from './dispose.js';
import { type MedievalTexturePack } from './MedievalTextures.js';

const POINT_LIGHT_POOL_SIZE = 8;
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
  lockBadge?: THREE.Mesh;
  gateLeaf?: THREE.Group;
  territoryLine?: THREE.LineLoop;
  territoryLineMat?: THREE.LineBasicMaterial;
  steleRuneMat?: THREE.MeshStandardMaterial;
  bankBannerMat?: THREE.MeshStandardMaterial;
  wheatGroup?: THREE.Group;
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

function createGableRoofGeometry(): THREE.BufferGeometry {
  // Unit triangular prism roof along Z axis: width=1 (-0.5..0.5), height=1 (0..1), depth=1 (-0.5..0.5)
  const positions = new Float32Array([
    // Left roof slope (2 tris)
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0, 1, 0.5, -0.5, 0, -0.5, 0, 1, 0.5, 0, 1, -0.5,
    // Right roof slope (2 tris)
    0.5, 0, 0.5, 0.5, 0, -0.5, 0, 1, -0.5, 0.5, 0, 0.5, 0, 1, -0.5, 0, 1, 0.5,
    // Front gable triangle
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0.5,
    // Back gable triangle
    0.5, 0, -0.5, -0.5, 0, -0.5, 0, 1, -0.5,
    // Underside eaves
    -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 0.5, 1, 0,
    0, 1, 0, 0.5, 1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Renders all 16 medieval architectural blueprints, loot satchels, merchant caravans,
 * glowing hearths, and combat effects with authentic Anno 1800 / Manor Lords craftsmanship.
 */
export class StructureRenderer {
  readonly structuresGroup = new THREE.Group();
  readonly lootGroup = new THREE.Group();
  readonly caravansGroup = new THREE.Group();
  readonly effectsGroup = new THREE.Group();

  private readonly sharedGeos = new Set<THREE.BufferGeometry>();
  private readonly sharedMats = new Set<THREE.Material>();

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

  // Shared architectural materials (upgraded with procedural medieval PBR maps via setTexturePack)
  private readonly matWoodDark: THREE.MeshLambertMaterial;
  private readonly matWoodWarm: THREE.MeshLambertMaterial;
  private readonly matHalfTimber: THREE.MeshLambertMaterial;
  private readonly matRoofTimber: THREE.MeshLambertMaterial;
  private readonly matRoofSlate: THREE.MeshLambertMaterial;
  private readonly matStoneLight: THREE.MeshLambertMaterial;
  private readonly matStoneDark: THREE.MeshLambertMaterial;
  private readonly matCobble: THREE.MeshLambertMaterial;
  private readonly matIron: THREE.MeshStandardMaterial;
  private readonly matGold: THREE.MeshStandardMaterial;
  private readonly matWindowGlow: THREE.MeshStandardMaterial;
  private readonly matFlameOuter: THREE.MeshStandardMaterial;
  private readonly matFlameInner: THREE.MeshStandardMaterial;
  private readonly matAwningRed: THREE.MeshLambertMaterial;
  private readonly matAwningCream: THREE.MeshLambertMaterial;
  private readonly matAwningStriped: THREE.MeshLambertMaterial;
  private readonly matTerracotta: THREE.MeshLambertMaterial;
  private readonly matSoil: THREE.MeshLambertMaterial;
  private readonly matWheat: THREE.MeshLambertMaterial;
  private readonly matFurnaceGlow: THREE.MeshStandardMaterial;
  private readonly matSlateBoard: THREE.MeshLambertMaterial;
  private readonly matLeather: THREE.MeshLambertMaterial;
  private readonly matCanvas: THREE.MeshLambertMaterial;
  private readonly matSmoke: THREE.MeshLambertMaterial;

  // Shared geometries
  private readonly geoUnitBox: THREE.BoxGeometry;
  private readonly geoUnitCyl: THREE.CylinderGeometry;
  private readonly geoUnitCone: THREE.ConeGeometry;
  private readonly geoGableRoof: THREE.BufferGeometry;
  private readonly geoOcta: THREE.OctahedronGeometry;
  private readonly geoSphere: THREE.IcosahedronGeometry;

  constructor() {
    this.structuresGroup.name = 'StructuresRoot';
    this.lootGroup.name = 'LootBagsRoot';
    this.caravansGroup.name = 'CaravansRoot';
    this.effectsGroup.name = 'CombatEffectsRoot';

    this.matWoodDark = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x5c3e26 }));
    this.matWoodWarm = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x8f663e }));
    this.matHalfTimber = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf2e8d5 }));
    this.matRoofTimber = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x8b442c }));
    this.matRoofSlate = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x45505e }));
    this.matStoneLight = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xd6cfc0 }));
    this.matStoneDark = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x857f76 }));
    this.matCobble = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xc2b8a3 }));
    this.matIron = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b424a,
        metalness: 0.72,
        roughness: 0.36,
      }),
    );
    this.matGold = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xddb14c,
        emissive: 0x5c3e0a,
        emissiveIntensity: 0.32,
        metalness: 0.85,
        roughness: 0.24,
      }),
    );
    this.matWindowGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffe29c,
        emissive: 0xffa634,
        emissiveIntensity: 0.95,
        roughness: 0.35,
      }),
    );
    this.matFlameOuter = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff7b29,
        emissive: 0xff5a1f,
        emissiveIntensity: 1.4,
        flatShading: true,
        roughness: 0.3,
      }),
    );
    this.matFlameInner = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffe066,
        emissive: 0xffc300,
        emissiveIntensity: 1.8,
        flatShading: true,
        roughness: 0.2,
      }),
    );
    this.matAwningRed = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x962b24 }));
    this.matAwningCream = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xede0c2 }));
    this.matAwningStriped = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    this.matTerracotta = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xc8653c }));
    this.matSoil = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x5c462a }));
    this.matWheat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xd9b048 }));
    this.matFurnaceGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff8b3d,
        emissive: 0xff4500,
        emissiveIntensity: 1.35,
        roughness: 0.3,
      }),
    );
    this.matSlateBoard = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x262f3a }));
    this.matLeather = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x7e4d29 }));
    this.matCanvas = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe8ddc4 }));
    this.matSmoke = this.trackMat(
      new THREE.MeshLambertMaterial({
        color: 0xebe6dc,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      }),
    );

    this.geoUnitBox = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    this.geoUnitCyl = this.trackGeo(new THREE.CylinderGeometry(0.5, 0.5, 1, 8));
    this.geoUnitCone = this.trackGeo(new THREE.ConeGeometry(0.5, 1, 8));
    this.geoGableRoof = this.trackGeo(createGableRoofGeometry());
    this.geoOcta = this.trackGeo(new THREE.OctahedronGeometry(0.5, 0));
    this.geoSphere = this.trackGeo(new THREE.IcosahedronGeometry(0.5, 0));

    const selGeo = new THREE.RingGeometry(1.22, 1.46, 32);
    selGeo.rotateX(-Math.PI / 2);
    const selMat = new THREE.MeshBasicMaterial({
      color: 0xdba948,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
    });
    this.selectionRing = new THREE.Mesh(selGeo, selMat);
    this.selectionRing.visible = false;
    this.selectionRing.name = 'StructureSelectionRing';
    disableRaycast(this.selectionRing);
    this.structuresGroup.add(this.selectionRing);

    // Fixed-size always-visible PointLight pool (idle lights stay visible=true with intensity=0)
    // so NUM_POINT_LIGHTS never changes and Three.js never triggers PBR shader recompilation.
    for (let i = 0; i < POINT_LIGHT_POOL_SIZE; i += 1) {
      const light = new THREE.PointLight(0xff9a44, 0, 15, 1.65);
      light.visible = true;
      light.castShadow = false;
      this.lightPool.push(light);
      this.structuresGroup.add(light);
    }
  }

  /**
   * Binds the shared procedural medieval PBR textures to all architectural materials.
   */
  setTexturePack(texPack: MedievalTexturePack, useBump = true): void {
    this.matStoneLight.map = texPack.stoneAshlarMap;
    this.matStoneLight.bumpMap = useBump ? texPack.stoneAshlarBump : null;
    this.matStoneLight.bumpScale = 0.08;
    this.matStoneLight.color.setHex(0xffffff);
    this.matStoneLight.needsUpdate = true;

    this.matStoneDark.map = texPack.stoneDarkMap;
    this.matStoneDark.bumpMap = useBump ? texPack.stoneAshlarBump : null;
    this.matStoneDark.bumpScale = 0.09;
    this.matStoneDark.color.setHex(0xffffff);
    this.matStoneDark.needsUpdate = true;

    this.matHalfTimber.map = texPack.halfTimberMap;
    this.matHalfTimber.bumpMap = useBump ? texPack.halfTimberBump : null;
    this.matHalfTimber.bumpScale = 0.07;
    this.matHalfTimber.color.setHex(0xffffff);
    this.matHalfTimber.needsUpdate = true;

    this.matTerracotta.map = texPack.terracottaRoofMap;
    this.matTerracotta.bumpMap = useBump ? texPack.terracottaRoofBump : null;
    this.matTerracotta.bumpScale = 0.08;
    this.matTerracotta.color.setHex(0xffffff);
    this.matTerracotta.needsUpdate = true;

    this.matRoofTimber.map = texPack.terracottaRoofMap;
    this.matRoofTimber.bumpMap = useBump ? texPack.terracottaRoofBump : null;
    this.matRoofTimber.bumpScale = 0.07;
    this.matRoofTimber.color.setHex(0xe8d5c2);
    this.matRoofTimber.needsUpdate = true;

    this.matRoofSlate.map = texPack.slateRoofMap;
    this.matRoofSlate.bumpMap = useBump ? texPack.terracottaRoofBump : null;
    this.matRoofSlate.bumpScale = 0.06;
    this.matRoofSlate.color.setHex(0xffffff);
    this.matRoofSlate.needsUpdate = true;

    this.matWoodDark.map = texPack.agedOakMap;
    this.matWoodDark.bumpMap = useBump ? texPack.agedOakBump : null;
    this.matWoodDark.bumpScale = 0.06;
    this.matWoodDark.color.setHex(0xc8b29b);
    this.matWoodDark.needsUpdate = true;

    this.matWoodWarm.map = texPack.agedOakMap;
    this.matWoodWarm.bumpMap = useBump ? texPack.agedOakBump : null;
    this.matWoodWarm.bumpScale = 0.05;
    this.matWoodWarm.color.setHex(0xf2dec2);
    this.matWoodWarm.needsUpdate = true;

    this.matCobble.map = texPack.cobbleMap;
    this.matCobble.bumpMap = useBump ? texPack.cobbleBump : null;
    this.matCobble.bumpScale = 0.06;
    this.matCobble.color.setHex(0xffffff);
    this.matCobble.needsUpdate = true;

    this.matWindowGlow.map = texPack.windowLitMap;
    this.matWindowGlow.emissiveMap = texPack.windowLitMap;
    this.matWindowGlow.color.setHex(0xffffff);
    this.matWindowGlow.needsUpdate = true;

    this.matAwningStriped.map = texPack.awningStripedMap;
    this.matAwningStriped.needsUpdate = true;

    this.matSoil.map = texPack.wheatMap;
    this.matSoil.color.setHex(0xffffff);
    this.matSoil.needsUpdate = true;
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
        this.structuresGroup.remove(rec.root);
        disposeObject3D(rec.root, {
          skipSharedGeometries: this.sharedGeos,
          skipSharedMaterials: this.sharedMats,
        });
        this.structures.delete(id);
      }
    }

    for (const s of structures.values()) {
      const existing = this.structures.get(s.id);
      const tribeColor = s.tribeId ? (tribes.get(s.tribeId)?.color ?? '#e6a84c') : '#9aa2aa';
      if (!existing) {
        const rec = this.createStructureVisual(s, tribeColor);
        this.structures.set(s.id, rec);
        this.structuresGroup.add(rec.root);
      } else {
        existing.data = s;
        existing.root.position.set(s.x, this.sampleHeight(s.x, s.z), s.z);
        this.updateStructureVisualState(existing, tribeColor);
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

    let idx = 0;
    for (const bag of lootBags.values()) {
      idx += 1;
      const y = this.sampleHeight(bag.x, bag.z);
      const existing = this.lootBags.get(bag.id);
      if (!existing) {
        const root = new THREE.Group();
        root.userData = { entityKind: 'loot', entityId: bag.id };

        const pouch = new THREE.Mesh(this.geoSphere, this.matLeather);
        pouch.scale.set(0.65, 0.52, 0.65);
        pouch.position.y = 0.28;
        pouch.castShadow = true;
        root.add(pouch);

        const tie = new THREE.Mesh(this.geoUnitCone, this.matGold);
        tie.scale.set(0.32, 0.26, 0.32);
        tie.position.y = 0.56;
        root.add(tie);

        const glowGeo = new THREE.RingGeometry(0.45, 0.62, 16);
        glowGeo.rotateX(-Math.PI / 2);
        const glowMat = new THREE.MeshBasicMaterial({
          color: 0xf6c453,
          transparent: true,
          opacity: 0.7,
          side: THREE.DoubleSide,
        });
        const glow = new THREE.Mesh(glowGeo, glowMat);
        glow.position.y = 0.05;
        disableRaycast(glow);
        root.add(glow);

        root.position.set(bag.x, y, bag.z);
        this.lootGroup.add(root);
        this.lootBags.set(bag.id, { id: bag.id, root, baseY: y, phase: idx * 1.1 });
      } else {
        existing.baseY = y;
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

    for (const c of caravans.values()) {
      const y = this.sampleHeight(c.x, c.z);
      const existing = this.caravans.get(c.id);
      if (!existing) {
        const rec = this.createCaravanVisual(c);
        rec.root.position.set(c.x, y, c.z);
        this.caravansGroup.add(rec.root);
        this.caravans.set(c.id, rec);
      } else {
        existing.root.position.set(c.x, y, c.z);
      }
    }
  }

  ingestCombatEffects(effects: readonly CombatEffect[]): void {
    // Avoid queuing transient meshes while background tab rAF is paused
    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }

    for (const fx of effects) {
      if (this.seenEffectIds.has(fx.id)) continue;
      this.seenEffectIds.add(fx.id);
      if (this.seenEffectIds.size > 200) {
        const first = this.seenEffectIds.values().next().value;
        if (first !== undefined) this.seenEffectIds.delete(first);
      }

      // Enforce hard queue cap so burst combat never grows unbounded
      while (this.effects.length >= MAX_COMBAT_EFFECTS) {
        const oldest = this.effects.shift();
        if (oldest) {
          this.effectsGroup.remove(oldest.root);
          disposeObject3D(oldest.root, {
            skipSharedGeometries: this.sharedGeos,
            skipSharedMaterials: this.sharedMats,
          });
        }
      }

      const fromY = this.sampleHeight(fx.fromX, fx.fromZ) + (fx.kind === 'arrow' ? 3.2 : 1.0);
      const toY = this.sampleHeight(fx.toX, fx.toZ) + 0.9;
      const from = new THREE.Vector3(fx.fromX, fromY, fx.fromZ);
      const to = new THREE.Vector3(fx.toX, toY, fx.toZ);

      const root = new THREE.Group();
      if (fx.kind === 'melee') {
        const ringGeo = new THREE.RingGeometry(0.2, 0.55, 16);
        ringGeo.rotateX(-Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xff5a45,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
        });
        const slash = new THREE.Mesh(ringGeo, ringMat);
        slash.position.copy(to);
        root.add(slash);

        const spark = new THREE.Mesh(
          this.geoOcta,
          new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.95 }),
        );
        spark.scale.setScalar(0.38);
        spark.position.copy(to);
        root.add(spark);
      } else {
        const shaft = new THREE.Mesh(
          this.geoUnitCyl,
          new THREE.MeshBasicMaterial({ color: 0xffe066 }),
        );
        shaft.scale.set(0.08, 0.9, 0.08);
        shaft.rotation.x = Math.PI / 2;
        const arrowPivot = new THREE.Group();
        arrowPivot.add(shaft);
        arrowPivot.position.copy(from);
        root.add(arrowPivot);

        const lineGeo = new THREE.BufferGeometry().setFromPoints([from, to]);
        const lineMat = new THREE.LineBasicMaterial({
          color: 0xffb703,
          transparent: true,
          opacity: 0.75,
        });
        root.add(new THREE.Line(lineGeo, lineMat));
      }

      this.effectsGroup.add(root);
      this.effects.push({
        id: fx.id,
        kind: fx.kind,
        root,
        from,
        to,
        age: 0,
        duration: fx.kind === 'arrow' ? 0.36 : 0.45,
      });
    }
  }

  update(dt: number, camera: THREE.Camera): void {
    this.elapsed += dt;
    this.lightCandidates.length = 0;

    for (const rec of this.structures.values()) {
      if (rec.blueprint === 'campfire' && rec.flameOuter && rec.flameInner) {
        const isLit = rec.data.lit && rec.data.fuel > 0;
        rec.flameOuter.visible = isLit;
        rec.flameInner.visible = isLit;
        if (isLit) {
          const flicker =
            0.88 +
            Math.sin(this.elapsed * 13.5 + rec.data.gx) * 0.14 +
            Math.cos(this.elapsed * 21) * 0.07;
          rec.flameOuter.scale.set(0.52 * flicker, 0.82 * flicker, 0.52 * flicker);
          rec.flameInner.scale.set(0.32 * flicker, 0.56 * flicker, 0.32 * flicker);
          rec.flameOuter.rotation.y = this.elapsed * 2.1;

          const lx = rec.root.position.x;
          const ly = rec.root.position.y + 1.05;
          const lz = rec.root.position.z;
          const dx = lx - camera.position.x;
          const dz = lz - camera.position.z;
          this.lightCandidates.push({
            x: lx,
            y: ly,
            z: lz,
            color: 0xff8c38,
            intensity: 4.5 * flicker,
            distance: 13,
            decay: 1.7,
            distSq: dx * dx + dz * dz,
          });
        }
        if (rec.smokePuffs) {
          for (let p = 0; p < rec.smokePuffs.length; p += 1) {
            const puff = rec.smokePuffs[p]!;
            puff.visible = isLit;
            if (!isLit) continue;
            const cycle = (this.elapsed * 0.42 + p * 0.333 + rec.data.gx * 0.17) % 1;
            const sway = Math.sin(this.elapsed * 1.4 + p * 2.1) * 0.22 * cycle;
            puff.position.set(
              sway,
              1.05 + cycle * 2.9,
              Math.cos(this.elapsed * 1.1 + p) * 0.14 * cycle,
            );
            const s = (0.24 + cycle * 0.56) * Math.sin(cycle * Math.PI);
            puff.scale.setScalar(Math.max(0.01, s));
            puff.rotation.y = this.elapsed * 0.6 + p;
          }
        }
      }

      if (rec.blueprint === 'boundary_stone' && rec.territoryLineMat) {
        rec.territoryLineMat.opacity = 0.44 + Math.sin(this.elapsed * 2.0 + rec.data.gx) * 0.14;
      }

      if (rec.blueprint === 'gate' && rec.gateLeaf) {
        const targetAngle = rec.data.gateOpen ? -Math.PI * 0.48 : 0;
        rec.gateLeaf.rotation.y += (targetAngle - rec.gateLeaf.rotation.y) * Math.min(1, dt * 8);
      }

      if (rec.blueprint === 'farm_plot' && rec.wheatGroup) {
        rec.wheatGroup.rotation.z = Math.sin(this.elapsed * 1.9 + rec.data.gx) * 0.05;
      }

      if (rec.blueprint === 'bank' && rec.bankBannerMat && rec.data.insolvent) {
        const pulse = 0.55 + Math.sin(this.elapsed * 5.2) * 0.45;
        rec.bankBannerMat.emissiveIntensity = 0.8 + pulse * 0.9;
      }

      if (rec.hpBarBg && rec.hpBarBg.visible) {
        rec.hpBarBg.lookAt(camera.position);
      }
    }

    for (const bag of this.lootBags.values()) {
      bag.root.position.y = bag.baseY + Math.sin(this.elapsed * 2.8 + bag.phase) * 0.08;
      bag.root.rotation.y = this.elapsed * 0.85 + bag.phase;
    }

    for (const c of this.caravans.values()) {
      if (c.pennant) {
        c.pennant.rotation.y = Math.sin(this.elapsed * 3.1) * 0.25;
      }
      const lx = c.root.position.x;
      const ly = c.root.position.y + 1.65;
      const lz = c.root.position.z + 1.55;
      const dx = lx - camera.position.x;
      const dz = lz - camera.position.z;
      this.lightCandidates.push({
        x: lx,
        y: ly,
        z: lz,
        color: 0xffbe55,
        intensity: 3.2 + Math.sin(this.elapsed * 7.4) * 0.4,
        distance: 16,
        decay: 1.6,
        distSq: dx * dx + dz * dz,
      });
    }

    // Assign closest active heat/lantern sources to the fixed PointLight pool
    if (this.lightCandidates.length > POINT_LIGHT_POOL_SIZE) {
      this.lightCandidates.sort((a, b) => a.distSq - b.distSq);
    }
    for (let i = 0; i < this.lightPool.length; i += 1) {
      const light = this.lightPool[i]!;
      const cand = this.lightCandidates[i];
      if (cand) {
        light.position.set(cand.x, cand.y, cand.z);
        light.color.setHex(cand.color);
        light.intensity = cand.intensity;
        light.distance = cand.distance;
        light.decay = cand.decay;
      } else {
        light.intensity = 0;
      }
    }

    // Update transient combat effects
    for (let i = this.effects.length - 1; i >= 0; i -= 1) {
      const fx = this.effects[i]!;
      fx.age += dt;
      const t = Math.min(1, fx.age / fx.duration);
      if (fx.kind === 'melee') {
        const slash = fx.root.children[0];
        if (slash instanceof THREE.Mesh) {
          slash.scale.setScalar(1 + t * 2.2);
          if (slash.material instanceof THREE.MeshBasicMaterial) {
            slash.material.opacity = 1 - t;
          }
        }
        const spark = fx.root.children[1];
        if (spark instanceof THREE.Mesh) {
          spark.position.y = fx.to.y + t * 0.9;
          spark.rotation.y += dt * 10;
          if (spark.material instanceof THREE.MeshBasicMaterial) {
            spark.material.opacity = 1 - t;
          }
        }
      } else {
        const arrowPivot = fx.root.children[0];
        if (arrowPivot) {
          arrowPivot.position.lerpVectors(fx.from, fx.to, t);
          arrowPivot.position.y += Math.sin(t * Math.PI) * 1.4;
          arrowPivot.lookAt(fx.to);
        }
        const line = fx.root.children[1];
        if (line instanceof THREE.Line && line.material instanceof THREE.LineBasicMaterial) {
          line.material.opacity = (1 - t) * 0.7;
        }
      }

      if (fx.age >= fx.duration) {
        this.effectsGroup.remove(fx.root);
        disposeObject3D(fx.root, {
          skipSharedGeometries: this.sharedGeos,
          skipSharedMaterials: this.sharedMats,
        });
        this.effects.splice(i, 1);
      }
    }

    // Update selection highlight ring
    if (this.selectedKind && this.selectedId) {
      let targetObj: THREE.Object3D | undefined;
      let scale = 1.0;
      if (this.selectedKind === 'structure') {
        targetObj = this.structures.get(this.selectedId)?.root;
        scale = 1.15;
      } else if (this.selectedKind === 'caravan') {
        targetObj = this.caravans.get(this.selectedId)?.root;
        scale = 1.8;
      } else if (this.selectedKind === 'loot') {
        targetObj = this.lootBags.get(this.selectedId)?.root;
        scale = 0.75;
      }
      if (targetObj) {
        this.selectionRing.visible = true;
        this.selectionRing.position.set(
          targetObj.position.x,
          targetObj.position.y + 0.08,
          targetObj.position.z,
        );
        const pulse = 1 + Math.sin(this.elapsed * 4.5) * 0.06;
        this.selectionRing.scale.setScalar(scale * pulse);
      } else {
        this.selectionRing.visible = false;
      }
    }
  }

  dispose(): void {
    for (const rec of this.structures.values()) {
      disposeObject3D(rec.root, {
        skipSharedGeometries: this.sharedGeos,
        skipSharedMaterials: this.sharedMats,
      });
    }
    this.structures.clear();

    for (const rec of this.lootBags.values()) {
      disposeObject3D(rec.root, {
        skipSharedGeometries: this.sharedGeos,
        skipSharedMaterials: this.sharedMats,
      });
    }
    this.lootBags.clear();

    for (const rec of this.caravans.values()) {
      disposeObject3D(rec.root, {
        skipSharedGeometries: this.sharedGeos,
        skipSharedMaterials: this.sharedMats,
      });
    }
    this.caravans.clear();

    for (const fx of this.effects) {
      disposeObject3D(fx.root, {
        skipSharedGeometries: this.sharedGeos,
        skipSharedMaterials: this.sharedMats,
      });
    }
    this.effects.length = 0;

    for (const light of this.lightPool) {
      this.structuresGroup.remove(light);
      light.dispose();
    }
    this.lightPool.length = 0;

    this.selectionRing.geometry.dispose();
    disposeMaterial(this.selectionRing.material);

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

  private addPart(
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: readonly [number, number, number],
    scale: readonly [number, number, number],
    rot?: readonly [number, number, number],
    castShadow = true,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.scale.set(scale[0], scale[1], scale[2]);
    if (rot) {
      mesh.rotation.set(rot[0], rot[1], rot[2]);
    }
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private createStructureVisual(
    s: PublicStructureSummary,
    tribeColor: string,
  ): StructureVisualRecord {
    const root = new THREE.Group();
    root.userData = { entityKind: 'structure', entityId: s.id };
    const y = this.sampleHeight(s.x, s.z);
    root.position.set(s.x, y, s.z);

    const rec: StructureVisualRecord = {
      id: s.id,
      blueprint: s.blueprint,
      root,
      data: s,
    };

    switch (s.blueprint) {
      case 'campfire': {
        for (let i = 0; i < 6; i += 1) {
          const ang = (i / 6) * Math.PI * 2;
          this.addPart(
            root,
            this.geoSphere,
            this.matStoneDark,
            [Math.cos(ang) * 0.55, 0.14, Math.sin(ang) * 0.55],
            [0.32, 0.22, 0.32],
          );
        }
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matWoodDark,
          [0, 0.16, 0],
          [0.16, 0.85, 0.16],
          [Math.PI / 2, 0, 0.4],
        );
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matWoodDark,
          [0, 0.16, 0],
          [0.16, 0.85, 0.16],
          [Math.PI / 2, 0, -0.5],
        );
        rec.flameOuter = this.addPart(
          root,
          this.geoUnitCone,
          this.matFlameOuter,
          [0, 0.56, 0],
          [0.52, 0.82, 0.52],
          undefined,
          false,
        );
        rec.flameInner = this.addPart(
          root,
          this.geoUnitCone,
          this.matFlameInner,
          [0, 0.48, 0],
          [0.32, 0.56, 0.32],
          undefined,
          false,
        );
        const puffs: THREE.Mesh[] = [];
        for (let p = 0; p < 3; p += 1) {
          const puff = this.addPart(
            root,
            this.geoSphere,
            this.matSmoke,
            [0, 1.2 + p * 0.7, 0],
            [0.32, 0.28, 0.32],
            undefined,
            false,
          );
          disableRaycast(puff);
          puffs.push(puff);
        }
        rec.smokePuffs = puffs;
        break;
      }
      case 'shelter': {
        // Authentic Medieval Half-Timbered Tudor/Fachwerk Townhouse (Manor Lords style)
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.05, 0], [2.28, 0.1, 2.18]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.34, 0], [1.88, 0.52, 1.74]);
        // Jettying overhanging Fachwerk upper story
        this.addPart(root, this.geoUnitBox, this.matHalfTimber, [0, 1.12, 0], [2.02, 1.06, 1.88]);
        // Overhanging pitched terracotta clay-tile gable roof + oak ridge beam
        this.addPart(root, this.geoGableRoof, this.matTerracotta, [0, 1.62, 0], [2.36, 1.18, 2.22]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 2.78, 0], [0.14, 0.14, 2.3]);
        // Dressed stone chimney
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneLight,
          [0.58, 2.32, -0.42],
          [0.36, 1.35, 0.36],
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneDark,
          [0.58, 3.02, -0.42],
          [0.44, 0.1, 0.44],
        );
        // Arched oak portal + glowing diamond-leaded cottage windows
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 0.56, 0.89], [0.48, 0.82, 0.08]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 1.02, 0.96], [0.68, 0.1, 0.24]);
        for (const [wx, wy, wz] of [
          [-0.56, 1.18, 0.95],
          [0.56, 1.18, 0.95],
          [-0.56, 1.18, -0.95],
          [0.56, 1.18, -0.95],
        ] as const) {
          this.addPart(
            root,
            this.geoUnitBox,
            this.matWindowGlow,
            [wx, wy, wz],
            [0.36, 0.42, 0.06],
            undefined,
            false,
          );
        }
        // Timber side barrel
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matWoodWarm,
          [-1.08, 0.28, 0.45],
          [0.3, 0.44, 0.3],
        );
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 1.62, 1.02],
          [0.2, 0.24, 0.12],
          undefined,
          false,
        );
        break;
      }
      case 'storage': {
        // Timber-framed Granary & Guild Warehouse with pitched slate roof & cargo sacks
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.2, 0], [2.05, 0.4, 1.9]);
        this.addPart(root, this.geoUnitBox, this.matHalfTimber, [0, 0.98, 0], [1.92, 1.18, 1.76]);
        this.addPart(root, this.geoGableRoof, this.matRoofSlate, [0, 1.54, 0], [2.22, 0.95, 2.08]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 0.72, 0.9], [0.78, 0.96, 0.08]);
        this.addPart(root, this.geoUnitBox, this.matIron, [0, 0.72, 0.95], [0.82, 0.12, 0.04]);
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matWoodWarm,
          [-0.74, 0.34, 1.05],
          [0.34, 0.48, 0.34],
        );
        this.addPart(root, this.geoUnitBox, this.matCanvas, [0.68, 0.32, 1.02], [0.46, 0.42, 0.42]);
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 1.38, 0.96],
          [0.22, 0.26, 0.12],
          undefined,
          false,
        );
        break;
      }
      case 'wall': {
        // Medieval Crenellated Ashlar Stone Rampart with merlons & timber wall-walk
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.28, 0], [2.0, 0.56, 1.02]);
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 1.15, 0], [2.0, 1.24, 0.84]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 1.62, -0.35], [1.98, 0.14, 0.42]);
        for (const mx of [-0.72, 0, 0.72]) {
          this.addPart(
            root,
            this.geoUnitBox,
            this.matStoneLight,
            [mx, 1.96, 0.28],
            [0.44, 0.42, 0.28],
          );
        }
        break;
      }
      case 'gate': {
        // Fortified Medieval City Gatehouse with flanking crenellated bastions
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneLight,
          [-0.88, 1.25, 0],
          [0.58, 2.5, 0.96],
        );
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0.88, 1.25, 0], [0.58, 2.5, 0.96]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 2.3, 0], [2.36, 0.48, 0.96]);
        for (const mx of [-0.88, -0.3, 0.3, 0.88]) {
          this.addPart(
            root,
            this.geoUnitBox,
            this.matStoneLight,
            [mx, 2.72, 0.34],
            [0.36, 0.38, 0.26],
          );
        }

        const gatePivot = new THREE.Group();
        gatePivot.position.set(-0.58, 0.1, 0);
        this.addPart(
          gatePivot,
          this.geoUnitBox,
          this.matWoodDark,
          [0.58, 0.96, 0],
          [1.18, 1.9, 0.24],
        );
        this.addPart(gatePivot, this.geoUnitBox, this.matIron, [0.58, 0.56, 0], [1.22, 0.14, 0.28]);
        this.addPart(gatePivot, this.geoUnitBox, this.matIron, [0.58, 1.38, 0], [1.22, 0.14, 0.28]);
        root.add(gatePivot);
        rec.gateLeaf = gatePivot;
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 2.34, 0.56],
          [0.24, 0.28, 0.14],
          undefined,
          false,
        );
        break;
      }
      case 'watchtower': {
        // Tapered Medieval Stone Keep Tower with cantilevered timber hoardings & conical slate spire
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.46, 0], [1.82, 0.92, 1.82]);
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 2.02, 0], [1.42, 2.28, 1.42]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matWindowGlow,
          [0, 2.2, 0.72],
          [0.18, 0.52, 0.06],
          undefined,
          false,
        );
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 3.24, 0], [1.86, 0.22, 1.86]);
        this.addPart(root, this.geoUnitBox, this.matHalfTimber, [0, 3.74, 0], [1.74, 0.82, 1.74]);
        this.addPart(
          root,
          this.geoUnitCone,
          this.matRoofSlate,
          [0, 4.78, 0],
          [2.25, 1.35, 2.25],
          [0, Math.PI / 4, 0],
        );
        this.addPart(root, this.geoUnitCyl, this.matIron, [0, 5.65, 0], [0.06, 0.65, 0.06]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matAwningRed,
          [0.28, 5.82, 0],
          [0.56, 0.24, 0.04],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoOcta,
          this.matFlameOuter,
          [0, 3.74, 0.96],
          [0.22, 0.28, 0.22],
          undefined,
          false,
        );
        break;
      }
      case 'boundary_stone': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.22, 0], [1.2, 0.44, 1.2]);
        this.addPart(root, this.geoUnitCyl, this.matStoneLight, [0, 1.35, 0], [0.58, 2.1, 0.58]);
        this.addPart(root, this.geoUnitCone, this.matStoneLight, [0, 2.65, 0], [0.6, 0.55, 0.6]);

        const tColor = new THREE.Color(tribeColor);
        const runeMat = new THREE.MeshStandardMaterial({
          color: tColor,
          emissive: tColor,
          emissiveIntensity: 0.9,
          flatShading: true,
        });
        this.addPart(
          root,
          this.geoOcta,
          runeMat,
          [0, 1.6, 0],
          [0.64, 0.75, 0.64],
          undefined,
          false,
        );
        rec.steleRuneMat = runeMat;

        // Terrain-conforming glowing territory perimeter line (no muddy solid disc)
        const segments = 72;
        const radius = BOUNDARY_RADIUS * TILE_SIZE;
        const linePositions = new Float32Array(segments * 3);
        const baseGroundY = this.sampleHeight(s.x, s.z);
        for (let i = 0; i < segments; i += 1) {
          const ang = (i / segments) * Math.PI * 2;
          const lx = Math.cos(ang) * radius;
          const lz = Math.sin(ang) * radius;
          const sampleY = this.sampleHeight(s.x + lx, s.z + lz);
          linePositions[i * 3] = lx;
          linePositions[i * 3 + 1] = Math.max(-0.1, sampleY - baseGroundY) + 0.24;
          linePositions[i * 3 + 2] = lz;
        }
        const lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
        const lineMat = new THREE.LineBasicMaterial({
          color: tColor,
          transparent: true,
          opacity: 0.48,
          depthWrite: false,
        });
        const territoryLine = new THREE.LineLoop(lineGeo, lineMat);
        disableRaycast(territoryLine);
        root.add(territoryLine);

        rec.territoryLine = territoryLine;
        rec.territoryLineMat = lineMat;
        break;
      }
      case 'law_stele': {
        // Carved Royal City Charter Obelisk & Brass Edict Plaque on stepped stone plinth
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.1, 0], [1.9, 0.2, 1.9]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.36, 0], [1.45, 0.34, 1.2]);
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 1.62, 0], [1.02, 2.2, 0.52]);
        this.addPart(root, this.geoGableRoof, this.matStoneDark, [0, 2.72, 0], [1.18, 0.52, 0.66]);
        this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 3.42, 0],
          [0.24, 0.32, 0.24],
          undefined,
          false,
        );
        const steleMat = new THREE.MeshStandardMaterial({
          color: 0xe6be62,
          emissive: 0x996b18,
          emissiveIntensity: s.lawId ? 0.9 : 0.25,
          metalness: 0.72,
          roughness: 0.3,
        });
        this.addPart(
          root,
          this.geoUnitBox,
          steleMat,
          [0, 1.65, 0.28],
          [0.72, 1.05, 0.05],
          undefined,
          false,
        );
        rec.steleRuneMat = steleMat;
        break;
      }
      case 'farm_plot': {
        // Enclosed Medieval Cropland with furrowed soil, golden wheat sheaves & split-rail oak fence
        this.addPart(root, this.geoUnitBox, this.matSoil, [0, 0.06, 0], [2.1, 0.12, 2.1]);
        for (const [fx, fz] of [
          [-1.02, -1.02],
          [1.02, -1.02],
          [-1.02, 1.02],
          [1.02, 1.02],
        ] as const) {
          this.addPart(root, this.geoUnitBox, this.matWoodDark, [fx, 0.26, fz], [0.1, 0.52, 0.1]);
        }
        this.addPart(root, this.geoUnitBox, this.matWoodWarm, [0, 0.32, 1.02], [2.08, 0.08, 0.06]);
        this.addPart(root, this.geoUnitBox, this.matWoodWarm, [0, 0.32, -1.02], [2.08, 0.08, 0.06]);
        this.addPart(root, this.geoUnitBox, this.matWoodWarm, [1.02, 0.32, 0], [0.06, 0.08, 2.08]);
        this.addPart(root, this.geoUnitBox, this.matWoodWarm, [-1.02, 0.32, 0], [0.06, 0.08, 2.08]);
        const wheatGroup = new THREE.Group();
        for (let row = -1; row <= 1; row += 1) {
          for (let col = -1; col <= 1; col += 1) {
            this.addPart(
              wheatGroup,
              this.geoUnitCone,
              this.matWheat,
              [col * 0.56, 0.44, row * 0.56],
              [0.42, 0.72, 0.42],
              undefined,
              false,
            );
          }
        }
        root.add(wheatGroup);
        rec.wheatGroup = wheatGroup;
        break;
      }
      case 'workbench': {
        // Covered Medieval Artisan Workshop Lean-To with anvil, workbench & timber shed roof
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.05, 0], [2.0, 0.1, 1.85]);
        for (const [px, pz] of [
          [-0.86, -0.76],
          [0.86, -0.76],
          [-0.86, 0.76],
          [0.86, 0.76],
        ] as const) {
          this.addPart(root, this.geoUnitBox, this.matWoodDark, [px, 0.92, pz], [0.14, 1.8, 0.14]);
        }
        this.addPart(
          root,
          this.geoUnitBox,
          this.matRoofTimber,
          [0, 1.86, 0],
          [2.08, 0.16, 1.88],
          [0.16, 0, 0],
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matWoodWarm,
          [-0.18, 0.68, -0.15],
          [1.35, 0.14, 0.75],
        );
        this.addPart(root, this.geoUnitBox, this.matIron, [0.46, 0.52, 0.32], [0.44, 0.34, 0.28]);
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matWoodDark,
          [0.46, 0.22, 0.32],
          [0.42, 0.36, 0.42],
        );
        break;
      }
      case 'mint': {
        // Royal Coinage Foundry & Forge with ashlar walls, glowing furnace, smokestack & golden coin crest
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.06, 0], [2.35, 0.12, 2.25]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.92, 0], [1.96, 1.66, 1.86]);
        this.addPart(root, this.geoGableRoof, this.matRoofSlate, [0, 1.72, 0], [2.25, 1.05, 2.18]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneLight,
          [0.64, 2.38, -0.48],
          [0.54, 1.72, 0.54],
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matFurnaceGlow,
          [0, 0.56, 0.95],
          [0.76, 0.66, 0.08],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matGold,
          [0, 2.15, 0.96],
          [0.52, 0.12, 0.52],
          [Math.PI / 2, 0, 0],
        );
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [-0.72, 1.15, 0.96],
          [0.2, 0.24, 0.12],
          undefined,
          false,
        );
        break;
      }
      case 'shop_stall': {
        // Cobblestone Medieval Guild Stall with striped woven awning & cargo barrels
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.05, 0], [2.15, 0.1, 2.0]);
        this.addPart(root, this.geoUnitBox, this.matWoodWarm, [0, 0.48, 0.34], [1.78, 0.84, 0.72]);
        for (const [px, pz] of [
          [-0.82, -0.62],
          [0.82, -0.62],
          [-0.82, 0.66],
          [0.82, 0.66],
        ] as const) {
          this.addPart(root, this.geoUnitBox, this.matWoodDark, [px, 1.04, pz], [0.13, 1.96, 0.13]);
        }
        this.addPart(
          root,
          this.geoUnitBox,
          this.matAwningStriped,
          [0, 2.02, 0.04],
          [1.98, 0.12, 1.72],
          [0.18, 0, 0],
        );
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matWoodDark,
          [-0.55, 0.36, -0.32],
          [0.36, 0.52, 0.36],
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matCanvas,
          [0.46, 0.34, -0.34],
          [0.48, 0.44, 0.42],
        );
        this.addPart(root, this.geoUnitBox, this.matGold, [-0.34, 1.02, 0.34], [0.32, 0.24, 0.3]);
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 1.42, 0.78],
          [0.2, 0.24, 0.12],
          undefined,
          false,
        );
        break;
      }
      case 'market_hall': {
        // Grand Medieval Guildhall & Market Exchange (Anno 1800 / Manor Lords centerpiece!)
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.08, 0], [3.35, 0.16, 3.1]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.3, 0], [2.85, 0.32, 2.55]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneLight,
          [0, 0.98, -0.18],
          [2.45, 1.12, 1.75],
        );
        for (const px of [-1.1, -0.38, 0.38, 1.1]) {
          this.addPart(
            root,
            this.geoUnitCyl,
            this.matStoneLight,
            [px, 1.02, 1.02],
            [0.24, 1.16, 0.24],
          );
        }
        this.addPart(root, this.geoUnitBox, this.matHalfTimber, [0, 2.02, 0], [2.78, 1.08, 2.38]);
        for (const wx of [-0.78, 0, 0.78]) {
          this.addPart(
            root,
            this.geoUnitBox,
            this.matWindowGlow,
            [wx, 2.04, 1.21],
            [0.38, 0.48, 0.06],
            undefined,
            false,
          );
          this.addPart(
            root,
            this.geoUnitBox,
            this.matWindowGlow,
            [wx, 2.04, -1.21],
            [0.38, 0.48, 0.06],
            undefined,
            false,
          );
        }
        this.addPart(
          root,
          this.geoGableRoof,
          this.matTerracotta,
          [0, 2.52, 0],
          [3.16, 1.45, 2.72],
          [0, Math.PI / 2, 0],
        );
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 4.18, 0], [0.68, 0.85, 0.68]);
        this.addPart(
          root,
          this.geoUnitCone,
          this.matRoofSlate,
          [0, 4.98, 0],
          [0.95, 0.88, 0.95],
          [0, Math.PI / 4, 0],
        );
        this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 5.56, 0],
          [0.26, 0.36, 0.26],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matAwningRed,
          [-1.25, 1.98, 1.24],
          [0.24, 0.78, 0.04],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matAwningRed,
          [1.25, 1.98, 1.24],
          [0.24, 0.78, 0.04],
          undefined,
          false,
        );
        break;
      }
      case 'price_board': {
        // Roofed Town Crier's Market Quotation Kiosk
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.05, 0], [1.75, 0.1, 1.0]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [-0.62, 0.95, 0], [0.14, 1.85, 0.14]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0.62, 0.95, 0], [0.14, 1.85, 0.14]);
        this.addPart(root, this.geoUnitBox, this.matSlateBoard, [0, 1.32, 0], [1.38, 0.98, 0.12]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matGold,
          [0, 1.54, 0.08],
          [0.96, 0.08, 0.03],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matAwningCream,
          [0, 1.3, 0.08],
          [0.88, 0.07, 0.03],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matAwningCream,
          [0, 1.08, 0.08],
          [0.78, 0.07, 0.03],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoGableRoof,
          this.matRoofTimber,
          [0, 1.86, 0],
          [0.64, 0.36, 1.72],
          [0, Math.PI / 2, 0],
        );
        break;
      }
      case 'bank': {
        // Fortified Florentine / Hanseatic Stone Merchant Bank with classical colonnade & gilded crest
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.07, 0], [2.95, 0.14, 2.75]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.34, 0], [2.52, 0.44, 2.32]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneLight,
          [0, 1.48, -0.14],
          [2.32, 1.88, 1.86],
        );
        for (const px of [-0.92, -0.34, 0.34, 0.92]) {
          this.addPart(
            root,
            this.geoUnitCyl,
            this.matStoneLight,
            [px, 1.45, 0.96],
            [0.24, 1.82, 0.24],
          );
        }
        this.addPart(root, this.geoUnitBox, this.matIron, [0, 1.15, 0.81], [0.64, 1.18, 0.12]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matWindowGlow,
          [-0.74, 1.72, 0.81],
          [0.34, 0.44, 0.06],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matWindowGlow,
          [0.74, 1.72, 0.81],
          [0.34, 0.44, 0.06],
          undefined,
          false,
        );
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 2.48, 0.04], [2.56, 0.2, 2.34]);
        this.addPart(
          root,
          this.geoGableRoof,
          this.matRoofSlate,
          [0, 2.58, 0.02],
          [2.58, 1.12, 2.36],
        );
        const bankBannerMat = new THREE.MeshStandardMaterial({
          color: s.insolvent ? 0xc92a2a : 0xdba948,
          emissive: s.insolvent ? 0x8a1515 : 0x5c400a,
          emissiveIntensity: s.insolvent ? 1.1 : 0.35,
          metalness: 0.78,
          roughness: 0.28,
        });
        this.addPart(
          root,
          this.geoUnitCyl,
          bankBannerMat,
          [0, 3.04, 1.24],
          [0.58, 0.12, 0.58],
          [Math.PI / 2, 0, 0],
        );
        rec.bankBannerMat = bankBannerMat;
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 1.92, 1.1],
          [0.22, 0.26, 0.14],
          undefined,
          false,
        );
        break;
      }
      case 'treasury': {
        // Citadel Stone Keep Vault with crenellated battlements, four corner turrets & royal vault wheel
        this.addPart(root, this.geoUnitBox, this.matCobble, [0, 0.07, 0], [2.85, 0.14, 2.85]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.38, 0], [2.42, 0.52, 2.42]);
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 1.56, 0], [2.14, 1.92, 2.14]);
        for (const [tx, tz] of [
          [-1.02, -1.02],
          [1.02, -1.02],
          [-1.02, 1.02],
          [1.02, 1.02],
        ] as const) {
          this.addPart(
            root,
            this.geoUnitCyl,
            this.matStoneDark,
            [tx, 1.72, tz],
            [0.58, 2.55, 0.58],
          );
          this.addPart(
            root,
            this.geoUnitCone,
            this.matRoofSlate,
            [tx, 3.35, tz],
            [0.72, 0.78, 0.72],
          );
        }
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 2.62, 0], [2.26, 0.24, 2.26]);
        this.addPart(root, this.geoUnitBox, this.matIron, [0, 1.15, 1.08], [0.78, 1.24, 0.12]);
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matGold,
          [0, 1.15, 1.16],
          [0.58, 0.1, 0.58],
          [Math.PI / 2, 0, 0],
        );
        this.addPart(root, this.geoUnitCyl, this.matIron, [0, 3.25, 0], [0.06, 1.1, 0.06]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matGold,
          [0.34, 3.56, 0],
          [0.68, 0.34, 0.05],
          undefined,
          false,
        );
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0.62, 1.88, 1.12],
          [0.2, 0.24, 0.12],
          undefined,
          false,
        );
        break;
      }
    }

    // Floating damage HP bar (visible only when damaged!)
    const hpBgGeo = new THREE.PlaneGeometry(1.5, 0.16);
    const hpBgMat = new THREE.MeshBasicMaterial({ color: 0x0f1722, side: THREE.DoubleSide });
    const hpBg = new THREE.Mesh(hpBgGeo, hpBgMat);
    hpBg.position.set(0, 3.2, 0);
    hpBg.visible = false;
    disableRaycast(hpBg);

    const hpFillGeo = new THREE.PlaneGeometry(1.42, 0.1);
    const hpFillMat = new THREE.MeshBasicMaterial({ color: 0x4ade80, side: THREE.DoubleSide });
    const hpFill = new THREE.Mesh(hpFillGeo, hpFillMat);
    hpFill.position.z = 0.01;
    disableRaycast(hpFill);
    hpBg.add(hpFill);
    root.add(hpBg);
    rec.hpBarBg = hpBg;
    rec.hpBarFill = hpFill;
    rec.hpFillMat = hpFillMat;

    this.updateStructureVisualState(rec, tribeColor);
    return rec;
  }

  private updateStructureVisualState(rec: StructureVisualRecord, tribeColor: string): void {
    const s = rec.data;
    if (rec.lockBadge) {
      rec.lockBadge.visible = s.locked;
    }

    if (rec.blueprint === 'campfire') {
      const isLit = s.lit && s.fuel > 0;
      if (rec.flameOuter) rec.flameOuter.visible = isLit;
      if (rec.flameInner) rec.flameInner.visible = isLit;
    }

    if (rec.blueprint === 'boundary_stone' && rec.territoryLineMat && rec.steleRuneMat) {
      const c = new THREE.Color(tribeColor);
      rec.territoryLineMat.color.copy(c);
      rec.steleRuneMat.color.copy(c);
      rec.steleRuneMat.emissive.copy(c);
    }

    if (rec.blueprint === 'law_stele' && rec.steleRuneMat) {
      rec.steleRuneMat.emissiveIntensity = s.lawId ? 1.15 : 0.2;
    }

    if (rec.blueprint === 'bank' && rec.bankBannerMat) {
      if (s.insolvent) {
        rec.bankBannerMat.color.setHex(0xe03131);
        rec.bankBannerMat.emissive.setHex(0xb01a1a);
      } else {
        rec.bankBannerMat.color.setHex(0xd4a437);
        rec.bankBannerMat.emissive.setHex(0x523b08);
        rec.bankBannerMat.emissiveIntensity = 0.35;
      }
    }

    if (rec.hpBarBg && rec.hpBarFill && rec.hpFillMat) {
      const ratio = s.maxHp > 0 ? Math.max(0, Math.min(1, s.hp / s.maxHp)) : 1;
      const show = ratio < 0.65;
      rec.hpBarBg.visible = show;
      if (show) {
        rec.hpBarFill.scale.x = Math.max(0.02, ratio);
        rec.hpBarFill.position.x = -(1 - ratio) * 0.71;
        rec.hpFillMat.color.setHex(ratio > 0.5 ? 0xfbbf24 : 0xf87171);
      }
    }
  }

  private createCaravanVisual(c: CaravanEntity): CaravanVisualRecord {
    const root = new THREE.Group();
    root.userData = { entityKind: 'caravan', entityId: c.id };

    // Wagon chassis
    this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 0.65, 0], [1.6, 0.45, 2.5]);
    // Covered canvas canopy
    this.addPart(
      root,
      this.geoUnitCyl,
      this.matCanvas,
      [0, 1.38, 0],
      [1.55, 2.35, 1.55],
      [Math.PI / 2, 0, 0],
    );
    this.addPart(root, this.geoUnitBox, this.matAwningRed, [0, 1.85, 0], [0.22, 0.14, 2.42]);
    // Four wagon wheels
    for (const [wx, wz] of [
      [-0.88, -0.78],
      [0.88, -0.78],
      [-0.88, 0.78],
      [0.88, 0.78],
    ] as const) {
      this.addPart(
        root,
        this.geoUnitCyl,
        this.matWoodWarm,
        [wx, 0.42, wz],
        [0.82, 0.16, 0.82],
        [0, 0, Math.PI / 2],
      );
    }
    // Hanging trade lantern + pennant mast
    this.addPart(root, this.geoUnitCyl, this.matWoodDark, [0, 1.9, 1.32], [0.1, 2.6, 0.1]);
    const pennant = this.addPart(
      root,
      this.geoUnitBox,
      this.matGold,
      [0.35, 2.95, 1.32],
      [0.7, 0.36, 0.06],
      undefined,
      false,
    );
    this.addPart(
      root,
      this.geoOcta,
      this.matWindowGlow,
      [0, 1.28, 1.52],
      [0.28, 0.34, 0.28],
      undefined,
      false,
    );

    return { id: c.id, root, pennant };
  }
}
