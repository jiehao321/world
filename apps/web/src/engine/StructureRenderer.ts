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
  lockBadge?: THREE.Mesh;
  gateLeaf?: THREE.Group;
  territoryRing?: THREE.Mesh;
  territoryDisc?: THREE.Mesh;
  territoryMat?: THREE.MeshBasicMaterial;
  territoryDiscMat?: THREE.MeshBasicMaterial;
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

/**
 * Renders all 16 stylized Low-Poly blueprints, loot bags, Wilderness Caravans,
 * and transient 3D combat effects using shared geometry/material pools with clean `.dispose()`.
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

  // Shared materials
  private readonly matWoodDark: THREE.MeshStandardMaterial;
  private readonly matWoodWarm: THREE.MeshStandardMaterial;
  private readonly matRoofTimber: THREE.MeshStandardMaterial;
  private readonly matStoneLight: THREE.MeshStandardMaterial;
  private readonly matStoneDark: THREE.MeshStandardMaterial;
  private readonly matIron: THREE.MeshStandardMaterial;
  private readonly matGold: THREE.MeshStandardMaterial;
  private readonly matWindowGlow: THREE.MeshStandardMaterial;
  private readonly matFlameOuter: THREE.MeshStandardMaterial;
  private readonly matFlameInner: THREE.MeshStandardMaterial;
  private readonly matAwningRed: THREE.MeshStandardMaterial;
  private readonly matAwningCream: THREE.MeshStandardMaterial;
  private readonly matTerracotta: THREE.MeshStandardMaterial;
  private readonly matSoil: THREE.MeshStandardMaterial;
  private readonly matWheat: THREE.MeshStandardMaterial;
  private readonly matFurnaceGlow: THREE.MeshStandardMaterial;
  private readonly matSlateBoard: THREE.MeshStandardMaterial;
  private readonly matLeather: THREE.MeshStandardMaterial;
  private readonly matCanvas: THREE.MeshStandardMaterial;

  // Shared geometries
  private readonly geoUnitBox: THREE.BoxGeometry;
  private readonly geoUnitCyl: THREE.CylinderGeometry;
  private readonly geoUnitCone: THREE.ConeGeometry;
  private readonly geoOcta: THREE.OctahedronGeometry;
  private readonly geoSphere: THREE.IcosahedronGeometry;
  private readonly geoBoundaryRing: THREE.RingGeometry;
  private readonly geoBoundaryDisc: THREE.CircleGeometry;

  constructor() {
    this.structuresGroup.name = 'StructuresRoot';
    this.lootGroup.name = 'LootBagsRoot';
    this.caravansGroup.name = 'CaravansRoot';
    this.effectsGroup.name = 'CombatEffectsRoot';

    this.matWoodDark = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x5b3f28, flatShading: true, roughness: 0.9 }),
    );
    this.matWoodWarm = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x8f643c, flatShading: true, roughness: 0.86 }),
    );
    this.matRoofTimber = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x6f3926, flatShading: true, roughness: 0.84 }),
    );
    this.matStoneLight = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x9aa2aa, flatShading: true, roughness: 0.88 }),
    );
    this.matStoneDark = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x5c646e, flatShading: true, roughness: 0.9 }),
    );
    this.matIron = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b444f,
        metalness: 0.72,
        roughness: 0.34,
        flatShading: true,
      }),
    );
    this.matGold = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe9b949,
        emissive: 0x614209,
        emissiveIntensity: 0.35,
        metalness: 0.85,
        roughness: 0.24,
        flatShading: true,
      }),
    );
    this.matWindowGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffd27d,
        emissive: 0xffa630,
        emissiveIntensity: 0.85,
        roughness: 0.4,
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
    this.matAwningRed = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xb63a3a, flatShading: true, roughness: 0.82 }),
    );
    this.matAwningCream = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xeee2c6, flatShading: true, roughness: 0.85 }),
    );
    this.matTerracotta = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xc26c3a, flatShading: true, roughness: 0.8 }),
    );
    this.matSoil = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x4d3a27, flatShading: true, roughness: 0.96 }),
    );
    this.matWheat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xdcb44a, flatShading: true, roughness: 0.82 }),
    );
    this.matFurnaceGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff8b3d,
        emissive: 0xff4500,
        emissiveIntensity: 1.35,
        flatShading: true,
        roughness: 0.3,
      }),
    );
    this.matSlateBoard = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x1c2733, flatShading: true, roughness: 0.72 }),
    );
    this.matLeather = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x8e562e, flatShading: true, roughness: 0.8 }),
    );
    this.matCanvas = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xe9dec7, flatShading: true, roughness: 0.88 }),
    );

    this.geoUnitBox = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    this.geoUnitCyl = this.trackGeo(new THREE.CylinderGeometry(0.5, 0.5, 1, 7));
    this.geoUnitCone = this.trackGeo(new THREE.ConeGeometry(0.5, 1, 6));
    this.geoOcta = this.trackGeo(new THREE.OctahedronGeometry(0.5, 0));
    this.geoSphere = this.trackGeo(new THREE.IcosahedronGeometry(0.5, 0));

    const boundaryWorldRadius = BOUNDARY_RADIUS * TILE_SIZE;
    this.geoBoundaryRing = this.trackGeo(
      new THREE.RingGeometry(boundaryWorldRadius - 0.32, boundaryWorldRadius, 48),
    );
    this.geoBoundaryRing.rotateX(-Math.PI / 2);
    this.geoBoundaryDisc = this.trackGeo(new THREE.CircleGeometry(boundaryWorldRadius - 0.32, 48));
    this.geoBoundaryDisc.rotateX(-Math.PI / 2);

    const selGeo = new THREE.RingGeometry(1.15, 1.42, 28);
    selGeo.rotateX(-Math.PI / 2);
    const selMat = new THREE.MeshBasicMaterial({
      color: 0xf4c430,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    });
    this.selectionRing = new THREE.Mesh(selGeo, selMat);
    this.selectionRing.visible = false;
    this.selectionRing.name = 'StructureSelectionRing';
    disableRaycast(this.selectionRing);
    this.structuresGroup.add(this.selectionRing);

    // Fixed-size always-visible PointLight pool (idle lights stay visible=true with intensity=0)
    // so NUM_POINT_LIGHTS never changes and Three.js never triggers PBR shader recompilation.
    for (let i = 0; i < POINT_LIGHT_POOL_SIZE; i += 1) {
      const light = new THREE.PointLight(0xff8c38, 0, 14, 1.7);
      light.visible = true;
      light.castShadow = false;
      this.lightPool.push(light);
      this.structuresGroup.add(light);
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
        break;
      }
      case 'shelter': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.12, 0], [1.9, 0.24, 1.85]);
        this.addPart(root, this.geoUnitBox, this.matWoodWarm, [0, 0.82, 0], [1.68, 1.18, 1.65]);
        this.addPart(
          root,
          this.geoUnitCone,
          this.matRoofTimber,
          [0, 1.82, 0],
          [2.42, 1.15, 2.38],
          [0, Math.PI / 4, 0],
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneLight,
          [0.46, 1.85, -0.4],
          [0.32, 0.95, 0.32],
        );
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 0.62, 0.84], [0.48, 0.85, 0.08]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matWindowGlow,
          [-0.52, 0.86, 0.84],
          [0.32, 0.32, 0.08],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matWindowGlow,
          [0.52, 0.86, 0.84],
          [0.32, 0.32, 0.08],
          undefined,
          false,
        );
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 1.32, 0.92],
          [0.24, 0.28, 0.14],
          undefined,
          false,
        );
        break;
      }
      case 'storage': {
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 0.68, 0], [1.75, 1.25, 1.65]);
        this.addPart(root, this.geoUnitBox, this.matIron, [0, 0.68, 0], [1.8, 0.14, 1.7]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matRoofTimber,
          [0, 1.44, 0],
          [1.92, 0.26, 1.8],
          [0.12, 0, 0],
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matWoodWarm,
          [-0.62, 0.28, 0.92],
          [0.45, 0.45, 0.42],
        );
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 0.88, 0.9],
          [0.24, 0.28, 0.14],
          undefined,
          false,
        );
        break;
      }
      case 'wall': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.35, 0], [1.96, 0.7, 0.88]);
        for (let i = -2; i <= 2; i += 1) {
          this.addPart(
            root,
            this.geoUnitCyl,
            this.matWoodDark,
            [i * 0.36, 1.15, 0],
            [0.3, 1.5, 0.3],
          );
          this.addPart(
            root,
            this.geoUnitCone,
            this.matWoodWarm,
            [i * 0.36, 2.02, 0],
            [0.3, 0.32, 0.3],
          );
        }
        break;
      }
      case 'gate': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [-0.82, 1.05, 0], [0.42, 2.1, 0.72]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0.82, 1.05, 0], [0.42, 2.1, 0.72]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 2.18, 0], [2.1, 0.34, 0.68]);

        const gatePivot = new THREE.Group();
        gatePivot.position.set(-0.6, 0.1, 0);
        this.addPart(
          gatePivot,
          this.geoUnitBox,
          this.matWoodWarm,
          [0.6, 0.92, 0],
          [1.22, 1.82, 0.24],
        );
        this.addPart(gatePivot, this.geoUnitBox, this.matIron, [0.6, 0.55, 0], [1.24, 0.14, 0.28]);
        this.addPart(gatePivot, this.geoUnitBox, this.matIron, [0.6, 1.35, 0], [1.24, 0.14, 0.28]);
        root.add(gatePivot);
        rec.gateLeaf = gatePivot;
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 2.52, 0.2],
          [0.26, 0.3, 0.16],
          undefined,
          false,
        );
        break;
      }
      case 'watchtower': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.5, 0], [1.55, 1.0, 1.55]);
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 1.9, 0], [1.18, 2.2, 1.18]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 3.12, 0], [1.68, 0.28, 1.68]);
        for (const [cx, cz] of [
          [-0.72, -0.72],
          [0.72, -0.72],
          [-0.72, 0.72],
          [0.72, 0.72],
        ] as const) {
          this.addPart(root, this.geoUnitBox, this.matWoodWarm, [cx, 3.5, cz], [0.28, 0.55, 0.28]);
        }
        this.addPart(
          root,
          this.geoUnitCone,
          this.matRoofTimber,
          [0, 4.18, 0],
          [2.1, 0.92, 2.1],
          [0, Math.PI / 4, 0],
        );
        this.addPart(
          root,
          this.geoOcta,
          this.matFlameOuter,
          [0, 3.55, 0],
          [0.34, 0.4, 0.34],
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

        const ringMat = new THREE.MeshBasicMaterial({
          color: tColor,
          transparent: true,
          opacity: 0.6,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
        });
        const ring = new THREE.Mesh(this.geoBoundaryRing, ringMat);
        ring.position.y = 0.22;
        disableRaycast(ring);
        root.add(ring);

        const discMat = new THREE.MeshBasicMaterial({
          color: tColor,
          transparent: true,
          opacity: 0.08,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
        });
        const disc = new THREE.Mesh(this.geoBoundaryDisc, discMat);
        disc.position.y = 0.2;
        disableRaycast(disc);
        root.add(disc);

        rec.territoryRing = ring;
        rec.territoryDisc = disc;
        rec.territoryMat = ringMat;
        rec.territoryDiscMat = discMat;
        break;
      }
      case 'law_stele': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.2, 0], [1.4, 0.4, 0.9]);
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 1.48, 0], [1.15, 2.25, 0.42]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 2.68, 0], [1.28, 0.24, 0.5]);
        const steleMat = new THREE.MeshStandardMaterial({
          color: 0x56d8e8,
          emissive: 0x2ec4d6,
          emissiveIntensity: s.lawId ? 1.15 : 0.2,
          roughness: 0.3,
        });
        this.addPart(
          root,
          this.geoUnitBox,
          steleMat,
          [0, 1.72, 0.22],
          [0.76, 0.14, 0.04],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          steleMat,
          [0, 1.42, 0.22],
          [0.68, 0.14, 0.04],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          steleMat,
          [0, 1.12, 0.22],
          [0.74, 0.14, 0.04],
          undefined,
          false,
        );
        rec.steleRuneMat = steleMat;
        break;
      }
      case 'farm_plot': {
        this.addPart(root, this.geoUnitBox, this.matSoil, [0, 0.08, 0], [1.88, 0.16, 1.88]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 0.28, 0.92], [1.9, 0.12, 0.08]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 0.28, -0.92], [1.9, 0.12, 0.08]);
        const wheatGroup = new THREE.Group();
        for (let row = -1; row <= 1; row += 1) {
          for (let col = -1; col <= 1; col += 1) {
            this.addPart(
              wheatGroup,
              this.geoUnitCone,
              this.matWheat,
              [col * 0.52, 0.45, row * 0.52],
              [0.34, 0.72, 0.34],
            );
          }
        }
        root.add(wheatGroup);
        rec.wheatGroup = wheatGroup;
        break;
      }
      case 'workbench': {
        this.addPart(root, this.geoUnitBox, this.matWoodWarm, [0, 0.78, 0], [1.65, 0.18, 1.0]);
        for (const [lx, lz] of [
          [-0.68, -0.38],
          [0.68, -0.38],
          [-0.68, 0.38],
          [0.68, 0.38],
        ] as const) {
          this.addPart(root, this.geoUnitBox, this.matWoodDark, [lx, 0.36, lz], [0.16, 0.72, 0.16]);
        }
        this.addPart(root, this.geoUnitBox, this.matIron, [0.35, 1.02, 0], [0.46, 0.3, 0.3]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneLight,
          [-0.42, 0.98, 0],
          [0.34, 0.22, 0.34],
        );
        break;
      }
      case 'mint': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.82, 0], [1.82, 1.64, 1.75]);
        this.addPart(root, this.geoUnitBox, this.matIron, [0, 1.74, 0], [1.96, 0.24, 1.9]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matStoneDark,
          [0.55, 2.35, -0.45],
          [0.48, 1.35, 0.48],
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matFurnaceGlow,
          [0, 0.55, 0.9],
          [0.74, 0.62, 0.08],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matGold,
          [0, 2.12, 0.4],
          [0.52, 0.14, 0.52],
          [Math.PI / 2, 0, 0],
        );
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [-0.68, 1.1, 0.92],
          [0.22, 0.26, 0.14],
          undefined,
          false,
        );
        break;
      }
      case 'shop_stall': {
        this.addPart(root, this.geoUnitBox, this.matWoodWarm, [0, 0.45, 0.35], [1.75, 0.85, 0.75]);
        for (const [px, pz] of [
          [-0.8, -0.6],
          [0.8, -0.6],
          [-0.8, 0.65],
          [0.8, 0.65],
        ] as const) {
          this.addPart(root, this.geoUnitBox, this.matWoodDark, [px, 1.0, pz], [0.14, 1.9, 0.14]);
        }
        // Classic red & cream striped awning
        for (let i = 0; i < 5; i += 1) {
          const mat = i % 2 === 0 ? this.matAwningRed : this.matAwningCream;
          this.addPart(
            root,
            this.geoUnitBox,
            mat,
            [-0.72 + i * 0.36, 1.94, 0.05],
            [0.36, 0.14, 1.65],
            [0.18, 0, 0],
          );
        }
        this.addPart(root, this.geoUnitBox, this.matGold, [-0.35, 1.0, 0.35], [0.32, 0.26, 0.32]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matWoodDark,
          [0.35, 1.0, 0.35],
          [0.36, 0.26, 0.32],
        );
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 1.35, 0.78],
          [0.2, 0.24, 0.12],
          undefined,
          false,
        );
        break;
      }
      case 'market_hall': {
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 0.2, 0], [2.2, 0.4, 2.2]);
        for (const [px, pz] of [
          [-0.88, -0.88],
          [0, -0.88],
          [0.88, -0.88],
          [-0.88, 0.88],
          [0, 0.88],
          [0.88, 0.88],
        ] as const) {
          this.addPart(
            root,
            this.geoUnitCyl,
            this.matStoneLight,
            [px, 1.25, pz],
            [0.26, 1.75, 0.26],
          );
        }
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0, 2.18, 0], [2.32, 0.24, 2.32]);
        this.addPart(
          root,
          this.geoUnitCone,
          this.matTerracotta,
          [0, 2.86, 0],
          [2.8, 1.15, 2.8],
          [0, Math.PI / 4, 0],
        );
        this.addPart(root, this.geoOcta, this.matGold, [0, 3.65, 0], [0.46, 0.56, 0.46]);
        break;
      }
      case 'price_board': {
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [-0.55, 0.88, 0], [0.14, 1.75, 0.14]);
        this.addPart(root, this.geoUnitBox, this.matWoodDark, [0.55, 0.88, 0], [0.14, 1.75, 0.14]);
        this.addPart(root, this.geoUnitBox, this.matSlateBoard, [0, 1.28, 0], [1.38, 0.96, 0.12]);
        this.addPart(
          root,
          this.geoUnitBox,
          this.matGold,
          [0, 1.5, 0.08],
          [0.95, 0.08, 0.03],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matAwningCream,
          [0, 1.28, 0.08],
          [0.85, 0.07, 0.03],
          undefined,
          false,
        );
        this.addPart(
          root,
          this.geoUnitBox,
          this.matAwningCream,
          [0, 1.06, 0.08],
          [0.76, 0.07, 0.03],
          undefined,
          false,
        );
        this.addPart(root, this.geoUnitBox, this.matRoofTimber, [0, 1.84, 0], [1.56, 0.16, 0.36]);
        break;
      }
      case 'bank': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.24, 0], [2.1, 0.48, 2.0]);
        this.addPart(root, this.geoUnitBox, this.matStoneLight, [0, 1.18, -0.1], [1.85, 1.48, 1.5]);
        for (const px of [-0.72, -0.26, 0.26, 0.72]) {
          this.addPart(
            root,
            this.geoUnitCyl,
            this.matAwningCream,
            [px, 1.2, 0.82],
            [0.22, 1.48, 0.22],
          );
        }
        this.addPart(root, this.geoUnitBox, this.matIron, [0, 0.95, 0.66], [0.56, 1.02, 0.12]);
        const bankBannerMat = new THREE.MeshStandardMaterial({
          color: s.insolvent ? 0xd93838 : 0xd4a437,
          emissive: s.insolvent ? 0x991b1b : 0x523b08,
          emissiveIntensity: s.insolvent ? 1.1 : 0.35,
          flatShading: true,
          roughness: 0.4,
        });
        this.addPart(
          root,
          this.geoUnitCone,
          bankBannerMat,
          [0, 2.38, 0.05],
          [2.42, 0.92, 2.25],
          [0, Math.PI / 4, 0],
        );
        rec.bankBannerMat = bankBannerMat;
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0, 1.72, 0.94],
          [0.24, 0.28, 0.16],
          undefined,
          false,
        );
        break;
      }
      case 'treasury': {
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 0.22, 0], [2.05, 0.44, 2.05]);
        this.addPart(root, this.geoUnitBox, this.matIron, [0, 1.18, 0], [1.84, 1.56, 1.84]);
        this.addPart(root, this.geoUnitBox, this.matStoneDark, [0, 2.06, 0], [2.0, 0.28, 2.0]);
        // Armored vault wheel door
        this.addPart(
          root,
          this.geoUnitCyl,
          this.matGold,
          [0, 1.08, 0.94],
          [0.76, 0.12, 0.76],
          [Math.PI / 2, 0, 0],
        );
        this.addPart(root, this.geoUnitBox, this.matGold, [0, 2.38, 0], [0.65, 0.4, 0.65]);
        rec.lockBadge = this.addPart(
          root,
          this.geoOcta,
          this.matGold,
          [0.7, 1.65, 0.96],
          [0.22, 0.26, 0.14],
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

    if (
      rec.blueprint === 'boundary_stone' &&
      rec.territoryMat &&
      rec.territoryDiscMat &&
      rec.steleRuneMat
    ) {
      const c = new THREE.Color(tribeColor);
      rec.territoryMat.color.copy(c);
      rec.territoryDiscMat.color.copy(c);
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
      const show = ratio < 0.99;
      rec.hpBarBg.visible = show;
      if (show) {
        rec.hpBarFill.scale.x = Math.max(0.02, ratio);
        rec.hpBarFill.position.x = -(1 - ratio) * 0.71;
        rec.hpFillMat.color.setHex(ratio > 0.5 ? 0x4ade80 : ratio > 0.25 ? 0xfbbf24 : 0xf87171);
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
