import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  WANTED_REPUTATION_THRESHOLD,
  type ItemId,
  type PublicAgentSummary,
  type SpeechBubble,
  type TribeEntity,
} from '@world/shared';
import { type LoadedGltfAsset } from './AssetLibrary.js';
import { disableRaycast, disposeMaterial, disposeObject3D } from './dispose.js';

interface AgentVisualRecord {
  id: string;
  root: THREE.Group;
  data: PublicAgentSummary;
  humanoid: THREE.Group;
  fallbackBody: THREE.Group;
  rigRoot: THREE.Object3D | null;
  mixer: THREE.AnimationMixer | null;
  actions: {
    idle?: THREE.AnimationAction;
    walk?: THREE.AnimationAction;
    run?: THREE.AnimationAction;
  };
  activeClip: 'idle' | 'walk' | 'run';
  headAttachGroup: THREE.Group | null;
  flyingSword: THREE.Group;
  weaponMount: THREE.Group;
  weaponMeshes: Record<string, THREE.Object3D>;
  bedrollGroup: THREE.Group;
  zzzSprite: THREE.Sprite;
  gravestoneGroup: THREE.Group;
  soulGroup: THREE.Group;
  soulHalo: THREE.Mesh;
  aggressorRing: THREE.Mesh;
  nameplate: THREE.Sprite;
  nameplateCanvas: HTMLCanvasElement;
  nameplateTexture: THREE.CanvasTexture;
  nameplateSig: string;
  speechSprite: THREE.Sprite;
  speechCanvas: HTMLCanvasElement;
  speechTexture: THREE.CanvasTexture;
  speechSig: string;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  curX: number;
  curZ: number;
  interpElapsed: number;
  interpDuration: number;
  curFacing: number;
  targetFacing: number;
  walkPhase: number;
  isMoving: boolean;
  moveSpeed: number;
  appearanceSig: string;
  matSkin: THREE.MeshStandardMaterial;
  matHair: THREE.MeshStandardMaterial;
  matOutfit: THREE.MeshStandardMaterial;
  matCloak: THREE.MeshStandardMaterial;
}

export interface AgentPoseInfo {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly facing: number;
  readonly name: string;
  readonly status: PublicAgentSummary['status'];
}

const INTERP_DURATION_SEC = 0.16;
const NAMEPLATE_MAX_DISTANCE = 34;
const MAX_VISIBLE_SPEECHES = 10;

function shortestAngleDelta(from: number, to: number): number {
  let diff = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function createZzzTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 128, 64);
    ctx.font = '700 28px "Noto Serif SC", Georgia, serif';
    ctx.fillStyle = '#a5f3fc';
    ctx.strokeStyle = 'rgba(10, 18, 28, 0.85)';
    ctx.lineWidth = 4;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText('打坐吐纳', 64, 34);
    ctx.fillText('打坐吐纳', 64, 34);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Realistic Xianxia Cultivator (`修士`) Renderer powered by Mixamo skeletal animation (`cultivator_rig.glb`)
 * via `SkeletonUtils.clone` + `THREE.AnimationMixer` (`idle` / `walk` / `run`), dressed with
 * bone-parented flowing Daoist silk robes, topknot & jade hairpins / bamboo wanderer hats (`斗笠`),
 * and hovering luminous Flying Spirit Swords (`御剑飞剑`).
 */
export class AgentRenderer {
  readonly group = new THREE.Group();

  private readonly sharedGeos = new Set<THREE.BufferGeometry>();
  private readonly sharedMats = new Set<THREE.Material>();
  private readonly agents = new Map<string, AgentVisualRecord>();
  private readonly activeSpeeches = new Map<string, SpeechBubble>();

  private rigAsset: LoadedGltfAsset | null = null;
  private selectedAgentId: string | null = null;
  private firstPersonHiddenAgentId: string | null = null;
  private spectatedAgentId: string | null = null;
  private ownedAgentIds = new Set<string>();
  private sampleHeight: (x: number, z: number) => number = () => 0;
  private elapsed = 0;

  private readonly selectionRing: THREE.Mesh;
  private readonly zzzTexture: THREE.CanvasTexture;
  private readonly matZzz: THREE.SpriteMaterial;

  // Shared Xianxia cultivator geometries
  private readonly geoUnitBox: THREE.BoxGeometry;
  private readonly geoUnitCyl: THREE.CylinderGeometry;
  private readonly geoUnitCone: THREE.ConeGeometry;
  private readonly geoHead: THREE.SphereGeometry;
  private readonly geoTopknot: THREE.SphereGeometry;
  private readonly geoBambooHat: THREE.ConeGeometry;
  private readonly geoCrown: THREE.CylinderGeometry;
  private readonly geoScarf: THREE.TorusGeometry;
  private readonly geoRobeSkirt: THREE.CylinderGeometry;
  private readonly geoCape: THREE.CylinderGeometry;
  private readonly geoSoulOrb: THREE.OctahedronGeometry;
  private readonly geoSoulHalo: THREE.TorusGeometry;
  private readonly geoFootRing: THREE.RingGeometry;
  private readonly geoContactShadow: THREE.CircleGeometry;

  // Shared PBR materials
  private readonly matWood: THREE.MeshStandardMaterial;
  private readonly matBamboo: THREE.MeshStandardMaterial;
  private readonly matIron: THREE.MeshStandardMaterial;
  private readonly matGold: THREE.MeshStandardMaterial;
  private readonly matJade: THREE.MeshStandardMaterial;
  private readonly matFlyingBlade: THREE.MeshStandardMaterial;
  private readonly matBedroll: THREE.MeshStandardMaterial;
  private readonly matGrave: THREE.MeshStandardMaterial;
  private readonly matSoulCore: THREE.MeshStandardMaterial;
  private readonly matSoulHalo: THREE.MeshBasicMaterial;
  private readonly matAggressor: THREE.MeshBasicMaterial;
  private readonly matContactShadow: THREE.MeshBasicMaterial;

  constructor() {
    this.group.name = 'AgentsRoot';

    this.geoUnitBox = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    this.geoUnitCyl = this.trackGeo(new THREE.CylinderGeometry(0.5, 0.5, 1, 10));
    this.geoUnitCone = this.trackGeo(new THREE.ConeGeometry(0.5, 1, 8));
    this.geoHead = this.trackGeo(new THREE.SphereGeometry(0.115, 12, 10));
    this.geoTopknot = this.trackGeo(new THREE.SphereGeometry(0.055, 10, 8));
    this.geoBambooHat = this.trackGeo(new THREE.ConeGeometry(0.36, 0.14, 14, 1, true));
    this.geoCrown = this.trackGeo(new THREE.CylinderGeometry(0.068, 0.06, 0.085, 8));
    this.geoScarf = this.trackGeo(new THREE.TorusGeometry(0.125, 0.036, 6, 14));
    this.geoScarf.rotateX(Math.PI / 2);
    this.geoRobeSkirt = this.trackGeo(new THREE.CylinderGeometry(0.16, 0.29, 0.78, 12, 1, true));
    this.geoCape = this.trackGeo(
      new THREE.CylinderGeometry(0.18, 0.34, 1.05, 10, 1, true, Math.PI * 0.64, Math.PI * 0.72),
    );
    this.geoSoulOrb = this.trackGeo(new THREE.OctahedronGeometry(0.36, 0));
    this.geoSoulHalo = this.trackGeo(new THREE.TorusGeometry(0.52, 0.04, 6, 20));
    this.geoFootRing = this.trackGeo(new THREE.RingGeometry(0.58, 0.74, 24));
    this.geoFootRing.rotateX(-Math.PI / 2);
    this.geoContactShadow = this.trackGeo(new THREE.CircleGeometry(0.48, 16));
    this.geoContactShadow.rotateX(-Math.PI / 2);

    this.matWood = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.85 }),
    );
    this.matBamboo = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc2a168,
        roughness: 0.82,
        side: THREE.DoubleSide,
      }),
    );
    this.matIron = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x9fb0c2, metalness: 0.78, roughness: 0.28 }),
    );
    this.matGold = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xe6b84c, metalness: 0.86, roughness: 0.22 }),
    );
    this.matJade = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5eead4,
        emissive: 0x14b8a6,
        emissiveIntensity: 0.9,
        roughness: 0.22,
        metalness: 0.25,
      }),
    );
    this.matFlyingBlade = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdff8ff,
        emissive: 0x38bdf8,
        emissiveIntensity: 1.55,
        metalness: 0.85,
        roughness: 0.14,
      }),
    );
    this.matBedroll = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x2c4b4e, roughness: 0.88 }),
    );
    this.matGrave = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x6c757d, roughness: 0.9 }),
    );
    this.matSoulCore = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x67e8f9,
        emissive: 0x06b6d4,
        emissiveIntensity: 1.8,
        transparent: true,
        opacity: 0.84,
      }),
    );
    this.matSoulHalo = this.trackMat(
      new THREE.MeshBasicMaterial({ color: 0xa5f3fc, transparent: true, opacity: 0.72 }),
    );
    this.matAggressor = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xf87171,
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
      }),
    );
    this.matContactShadow = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x0b1014,
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
      }),
    );

    this.zzzTexture = createZzzTexture();
    this.matZzz = this.trackMat(
      new THREE.SpriteMaterial({ map: this.zzzTexture, transparent: true, depthWrite: false }),
    );

    const selGeo = new THREE.RingGeometry(0.64, 0.8, 32);
    selGeo.rotateX(-Math.PI / 2);
    const selMat = new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
    });
    this.selectionRing = new THREE.Mesh(selGeo, selMat);
    this.selectionRing.visible = false;
    disableRaycast(this.selectionRing);
    this.group.add(this.selectionRing);
  }

  /**
   * Upgrades all live and future agents to the real Mixamo skeletal humanoid rig (`cultivator_rig.glb`)!
   */
  setCultivatorRig(rig: LoadedGltfAsset): void {
    this.rigAsset = rig;
    for (const rec of this.agents.values()) {
      if (!rec.rigRoot) {
        this.attachSkeletalRig(rec, rig);
      }
    }
  }

  setHeightSampler(sampler: (x: number, z: number) => number): void {
    this.sampleHeight = sampler;
  }

  setSelectedAgent(agentId: string | null): void {
    this.selectedAgentId = agentId;
    if (!agentId) {
      this.selectionRing.visible = false;
    }
  }

  /**
   * Hides an agent's body/head & nameplate when the user enters 1st-person eye POV (`spectate_fps`).
   */
  setFirstPersonHiddenAgent(agentId: string | null): void {
    this.firstPersonHiddenAgentId = agentId;
  }

  /**
   * Hides floating nameplate for the currently spectated cultivator (shown cleanly in compass HUD instead).
   */
  setSpectatedAgent(agentId: string | null): void {
    this.spectatedAgentId = agentId;
  }

  setOwnedAgentIds(ids: Iterable<string>): void {
    this.ownedAgentIds = new Set(ids);
  }

  getAgentWorldPosition(agentId: string, out?: THREE.Vector3): THREE.Vector3 | null {
    const rec = this.agents.get(agentId);
    if (!rec) return null;
    return out ? out.copy(rec.root.position) : rec.root.position.clone();
  }

  getAgentPose(agentId: string): AgentPoseInfo | null {
    const rec = this.agents.get(agentId);
    if (!rec) return null;
    return {
      x: rec.root.position.x,
      y: rec.root.position.y,
      z: rec.root.position.z,
      facing: rec.curFacing,
      name: rec.data.name,
      status: rec.data.status,
    };
  }

  syncAgents(
    agents: ReadonlyMap<string, PublicAgentSummary>,
    tribes: ReadonlyMap<string, TribeEntity>,
    speeches: readonly SpeechBubble[],
  ): void {
    for (const [id, rec] of this.agents.entries()) {
      if (!agents.has(id)) {
        this.disposeAgentVisual(rec);
        this.agents.delete(id);
      }
    }

    for (const agent of agents.values()) {
      const tribeColor = agent.tribeId ? (tribes.get(agent.tribeId)?.color ?? '#5eead4') : null;
      const existing = this.agents.get(agent.id);
      if (!existing) {
        const rec = this.createAgentVisual(agent, tribeColor);
        if (this.rigAsset) {
          this.attachSkeletalRig(rec, this.rigAsset);
        }
        this.agents.set(agent.id, rec);
        this.group.add(rec.root);
      } else {
        this.updateAgentTarget(existing, agent, tribeColor);
      }
    }

    this.activeSpeeches.clear();
    for (const bubble of speeches) {
      const prev = this.activeSpeeches.get(bubble.agentId);
      if (!prev || bubble.tick >= prev.tick) {
        this.activeSpeeches.set(bubble.agentId, bubble);
      }
    }
  }

  update(dt: number, camera: THREE.Camera): void {
    this.elapsed += dt;

    const speechCandidates: Array<{ id: string; distSq: number; tick: number }> = [];
    for (const [agentId, bubble] of this.activeSpeeches.entries()) {
      const rec = this.agents.get(agentId);
      if (!rec) continue;
      const dx = rec.root.position.x - camera.position.x;
      const dz = rec.root.position.z - camera.position.z;
      speechCandidates.push({ id: agentId, distSq: dx * dx + dz * dz, tick: bubble.tick });
    }
    speechCandidates.sort((a, b) => a.distSq - b.distSq || b.tick - a.tick);
    const allowedSpeechIds = new Set(
      speechCandidates.slice(0, MAX_VISIBLE_SPEECHES).map((e) => e.id),
    );

    for (const rec of this.agents.values()) {
      // Smooth 160ms interpolation
      rec.interpElapsed = Math.min(rec.interpDuration, rec.interpElapsed + dt);
      const alpha = rec.interpDuration > 0 ? rec.interpElapsed / rec.interpDuration : 1;
      rec.curX = rec.fromX + (rec.toX - rec.fromX) * alpha;
      rec.curZ = rec.fromZ + (rec.toZ - rec.fromZ) * alpha;

      const groundY = this.sampleHeight(rec.curX, rec.curZ);
      rec.root.position.set(rec.curX, groundY, rec.curZ);

      rec.curFacing += shortestAngleDelta(rec.curFacing, rec.targetFacing) * Math.min(1, dt * 11);

      const isHiddenFpp = this.firstPersonHiddenAgentId === rec.id;
      const status = rec.data.status;

      if (status === 'awake') {
        rec.humanoid.visible = !isHiddenFpp;
        rec.humanoid.rotation.set(0, rec.curFacing, 0);
        rec.humanoid.position.set(0, 0, 0);

        // Drive real Mixamo skeletal mocap (`idle` / `walk` / `run`)
        if (rec.mixer) {
          const desiredClip: 'idle' | 'walk' | 'run' = !rec.isMoving
            ? 'idle'
            : rec.moveSpeed > 4.2
              ? 'run'
              : 'walk';
          if (desiredClip !== rec.activeClip) {
            const nextAction = rec.actions[desiredClip];
            const prevAction = rec.actions[rec.activeClip];
            if (nextAction) {
              nextAction.reset().fadeIn(0.22).play();
              if (prevAction && prevAction !== nextAction) {
                prevAction.fadeOut(0.22);
              }
              rec.activeClip = desiredClip;
            }
          }
          rec.mixer.update(dt);
        } else {
          // Gentle fallback stride bob before GLB arrives
          rec.walkPhase += dt * (rec.isMoving ? 9.5 : 2.2);
          rec.fallbackBody.position.y = rec.isMoving
            ? Math.abs(Math.sin(rec.walkPhase)) * 0.06
            : Math.sin(rec.walkPhase) * 0.015;
        }

        // Hovering Flying Spirit Sword (`御剑飞剑`) figure-8 spirit levitation behind right shoulder!
        rec.flyingSword.visible = !isHiddenFpp;
        const swordPhase = this.elapsed * 2.1 + rec.curX * 0.3;
        rec.flyingSword.position.set(
          0.38 + Math.sin(swordPhase * 0.7) * 0.06,
          1.42 + Math.sin(swordPhase) * 0.09,
          -0.38 + Math.cos(swordPhase * 0.5) * 0.05,
        );
        rec.flyingSword.rotation.set(
          0.32 + Math.sin(swordPhase * 0.9) * 0.06,
          0.18,
          -0.28 + Math.cos(swordPhase * 0.6) * 0.05,
        );
      } else if (status === 'sleeping') {
        rec.humanoid.visible = !isHiddenFpp;
        rec.humanoid.position.set(0, 0.12, 0);
        rec.humanoid.rotation.set(0, rec.curFacing, 0);
        rec.flyingSword.visible = false;
        rec.zzzSprite.position.y = 1.65 + Math.sin(this.elapsed * 2.0) * 0.14;
      } else if (status === 'soul') {
        rec.humanoid.visible = false;
        rec.flyingSword.visible = false;
        rec.soulGroup.position.y = 1.25 + Math.sin(this.elapsed * 2.8 + rec.curZ) * 0.22;
        rec.soulGroup.rotation.y = this.elapsed * 1.4;
        rec.soulHalo.rotation.x = Math.PI / 2 + Math.sin(this.elapsed * 2.1) * 0.35;
      } else {
        rec.humanoid.visible = false;
        rec.flyingSword.visible = false;
      }

      if (rec.aggressorRing.visible) {
        rec.aggressorRing.scale.setScalar(1 + Math.sin(this.elapsed * 6.5) * 0.1);
      }

      // Clean minimalist nameplate LOD (hidden in spectate mode & scaled gently so close-ups never bloat)
      const camDist = camera.position.distanceTo(rec.root.position);
      const isSelected = this.selectedAgentId === rec.id;
      const isSpectated = this.spectatedAgentId === rec.id;
      const isOwned = this.ownedAgentIds.has(rec.id);
      rec.nameplate.visible =
        !isHiddenFpp &&
        !isSpectated &&
        (isSelected || isOwned || camDist <= NAMEPLATE_MAX_DISTANCE);
      if (rec.nameplate.visible) {
        const lodScale = Math.max(0.32, Math.min(0.85, camDist * 0.024));
        rec.nameplate.scale.set(2.0 * lodScale, 0.48 * lodScale, 1);
      }

      // Speech bubbles
      const bubble = allowedSpeechIds.has(rec.id) ? this.activeSpeeches.get(rec.id) : undefined;
      if (bubble && !isHiddenFpp && camDist <= 42) {
        const sig = `${bubble.tick}|${bubble.text}`;
        if (rec.speechSig !== sig) {
          rec.speechSig = sig;
          this.redrawSpeechBubble(rec, bubble.text);
        }
        rec.speechSprite.visible = true;
        const sScale = Math.max(0.75, Math.min(1.2, camDist * 0.04));
        rec.speechSprite.scale.set(3.5 * sScale, 1.02 * sScale, 1);
      } else {
        rec.speechSprite.visible = false;
      }
    }

    if (this.selectedAgentId) {
      const sel = this.agents.get(this.selectedAgentId);
      if (sel && this.firstPersonHiddenAgentId !== sel.id) {
        this.selectionRing.visible = true;
        this.selectionRing.position.set(
          sel.root.position.x,
          sel.root.position.y + 0.06,
          sel.root.position.z,
        );
        this.selectionRing.scale.setScalar(1 + Math.sin(this.elapsed * 4.2) * 0.06);
      } else {
        this.selectionRing.visible = false;
      }
    }
  }

  dispose(): void {
    for (const rec of this.agents.values()) {
      this.disposeAgentVisual(rec);
    }
    this.agents.clear();
    this.activeSpeeches.clear();

    this.selectionRing.geometry.dispose();
    disposeMaterial(this.selectionRing.material);
    this.zzzTexture.dispose();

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

  private disposeAgentVisual(rec: AgentVisualRecord): void {
    rec.mixer?.stopAllAction();
    this.group.remove(rec.root);
    rec.nameplateTexture.dispose();
    rec.speechTexture.dispose();

    // Collect GLB shared geometries to skip disposing AssetLibrary buffers
    const skipGeos = new Set<THREE.BufferGeometry>(this.sharedGeos);
    if (this.rigAsset) {
      this.rigAsset.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
          skipGeos.add(obj.geometry);
        }
      });
    }

    disposeObject3D(rec.root, {
      skipSharedGeometries: skipGeos,
      skipSharedMaterials: this.sharedMats,
    });
  }

  private createAgentVisual(
    agent: PublicAgentSummary,
    tribeColor: string | null,
  ): AgentVisualRecord {
    const root = new THREE.Group();
    root.userData = { entityKind: 'agent', entityId: agent.id };

    const matSkin = new THREE.MeshStandardMaterial({
      color: agent.appearance.skinColor,
      roughness: 0.65,
    });
    const matHair = new THREE.MeshStandardMaterial({
      color: agent.appearance.hairColor,
      roughness: 0.52,
      metalness: 0.08,
    });
    const matOutfit = new THREE.MeshStandardMaterial({
      color: agent.appearance.outfitColor,
      roughness: 0.68,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    const matCloak = new THREE.MeshStandardMaterial({
      color: agent.appearance.cloakColor,
      roughness: 0.72,
      metalness: 0.06,
      side: THREE.DoubleSide,
    });

    const contactShadow = new THREE.Mesh(this.geoContactShadow, this.matContactShadow);
    contactShadow.position.y = 0.03;
    disableRaycast(contactShadow);
    root.add(contactShadow);

    const humanoid = new THREE.Group();
    root.add(humanoid);

    // Lightweight immediate fallback Xianxia robed silhouette (swapped cleanly once Mixamo GLB loads)
    const fallbackBody = new THREE.Group();
    const fbSkirt = new THREE.Mesh(this.geoRobeSkirt, matOutfit);
    fbSkirt.position.y = 0.42;
    fbSkirt.castShadow = true;
    const fbTorso = new THREE.Mesh(this.geoUnitCyl, matOutfit);
    fbTorso.scale.set(0.38, 0.66, 0.28);
    fbTorso.position.y = 1.12;
    fbTorso.castShadow = true;
    const fbHead = new THREE.Mesh(this.geoHead, matSkin);
    fbHead.position.y = 1.62;
    const fbTopknot = new THREE.Mesh(this.geoTopknot, matHair);
    fbTopknot.position.set(0, 1.76, -0.02);
    fallbackBody.add(fbSkirt, fbTorso, fbHead, fbTopknot);
    humanoid.add(fallbackBody);

    // Hovering Luminous Xianxia Flying Spirit Sword (`御剑飞剑`) floating behind right shoulder
    const flyingSword = this.buildFlyingSpiritSword();
    humanoid.add(flyingSword);

    // Weapon mount (re-parented to mixamorig:RightHand once skeletal rig attaches)
    const weaponMount = new THREE.Group();
    weaponMount.position.set(0.28, 0.95, 0.18);
    humanoid.add(weaponMount);

    const weaponMeshes = this.buildWeaponMeshes();
    for (const m of Object.values(weaponMeshes)) {
      m.visible = false;
      weaponMount.add(m);
    }

    // Meditation cushion (`打坐蒲团`) for sleeping state
    const bedrollGroup = new THREE.Group();
    const cushion = new THREE.Mesh(this.geoUnitCyl, this.matBedroll);
    cushion.scale.set(0.95, 0.16, 0.95);
    cushion.position.y = 0.08;
    bedrollGroup.add(cushion);
    const zzzSprite = new THREE.Sprite(this.matZzz);
    zzzSprite.position.set(0, 1.65, 0);
    zzzSprite.scale.set(1.2, 0.6, 1);
    disableRaycast(zzzSprite);
    bedrollGroup.add(zzzSprite);
    bedrollGroup.visible = false;
    root.add(bedrollGroup);

    // Daoist stone cairn marker (`陨落灵碑`) for dead state
    const gravestoneGroup = new THREE.Group();
    const baseStone = new THREE.Mesh(this.geoUnitBox, this.matGrave);
    baseStone.scale.set(0.82, 0.22, 0.55);
    baseStone.position.y = 0.11;
    const headStone = new THREE.Mesh(this.geoUnitBox, this.matGrave);
    headStone.scale.set(0.54, 0.92, 0.22);
    headStone.position.y = 0.62;
    gravestoneGroup.add(baseStone, headStone);
    gravestoneGroup.visible = false;
    root.add(gravestoneGroup);

    // Yuan-Shen Spirit Soul Orb (`元神出窍`)
    const soulGroup = new THREE.Group();
    const orb = new THREE.Mesh(this.geoSoulOrb, this.matSoulCore);
    const soulHalo = new THREE.Mesh(this.geoSoulHalo, this.matSoulHalo);
    soulGroup.add(orb, soulHalo);
    soulGroup.position.y = 1.25;
    soulGroup.visible = false;
    root.add(soulGroup);

    // Aggressor crimson ring
    const aggressorRing = new THREE.Mesh(this.geoFootRing, this.matAggressor);
    aggressorRing.position.y = 0.05;
    aggressorRing.visible = false;
    disableRaycast(aggressorRing);
    root.add(aggressorRing);

    // Sleek dark-ink jade-gold nameplate sprite
    const nameplateCanvas = document.createElement('canvas');
    nameplateCanvas.width = 400;
    nameplateCanvas.height = 96;
    const nameplateTexture = new THREE.CanvasTexture(nameplateCanvas);
    nameplateTexture.colorSpace = THREE.SRGBColorSpace;
    const nameplate = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: nameplateTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    nameplate.position.set(0, 2.28, 0);
    nameplate.scale.set(2.35, 0.56, 1);
    nameplate.renderOrder = 10;
    root.add(nameplate);

    // Speech bubble sprite
    const speechCanvas = document.createElement('canvas');
    speechCanvas.width = 560;
    speechCanvas.height = 160;
    const speechTexture = new THREE.CanvasTexture(speechCanvas);
    speechTexture.colorSpace = THREE.SRGBColorSpace;
    const speechSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: speechTexture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    speechSprite.position.set(0, 3.18, 0);
    speechSprite.scale.set(3.5, 1.02, 1);
    speechSprite.visible = false;
    speechSprite.renderOrder = 12;
    disableRaycast(speechSprite);
    root.add(speechSprite);

    const groundY = this.sampleHeight(agent.x, agent.z);
    root.position.set(agent.x, groundY, agent.z);

    const rec: AgentVisualRecord = {
      id: agent.id,
      root,
      data: agent,
      humanoid,
      fallbackBody,
      rigRoot: null,
      mixer: null,
      actions: {},
      activeClip: 'idle',
      headAttachGroup: null,
      flyingSword,
      weaponMount,
      weaponMeshes,
      bedrollGroup,
      zzzSprite,
      gravestoneGroup,
      soulGroup,
      soulHalo,
      aggressorRing,
      nameplate,
      nameplateCanvas,
      nameplateTexture,
      nameplateSig: '',
      speechSprite,
      speechCanvas,
      speechTexture,
      speechSig: '',
      fromX: agent.x,
      fromZ: agent.z,
      toX: agent.x,
      toZ: agent.z,
      curX: agent.x,
      curZ: agent.z,
      interpElapsed: INTERP_DURATION_SEC,
      interpDuration: INTERP_DURATION_SEC,
      curFacing: agent.facing,
      targetFacing: agent.facing,
      walkPhase: 0,
      isMoving: false,
      moveSpeed: 0,
      appearanceSig: this.appearanceSignature(agent),
      matSkin,
      matHair,
      matOutfit,
      matCloak,
    };

    this.applyAgentStateVisuals(rec, tribeColor);
    return rec;
  }

  /**
   * Clones the Mixamo rigged humanoid (`cultivator_rig.glb`), applies per-agent silk Daoist materials,
   * attaches bone-parented flowing robes, hair topknot, bamboo wanderer hat / jade crown, and starts
   * real mocap `idle`/`walk`/`run` skeletal animations!
   */
  private attachSkeletalRig(rec: AgentVisualRecord, rig: LoadedGltfAsset): void {
    const clone = SkeletonUtils.clone(rig.scene);
    // Tag all descendant meshes so raycasting hits this agent cleanly
    clone.traverse((obj) => {
      obj.userData = { entityKind: 'agent', entityId: rec.id };
      if (obj instanceof THREE.Mesh) {
        // Prevent Three.js cm-space SkinnedMesh bounding sphere from falsely frustum-culling close-up cultivators!
        obj.frustumCulled = false;
        if (obj.name.includes('Joints')) {
          // Hide robotic inner joint seams (cuts 42% skinned triangles & yields a cleaner silk silhouette!)
          obj.visible = false;
        } else {
          obj.castShadow = false;
          obj.receiveShadow = true;
          obj.material = rec.matOutfit;
        }
      }
    });

    // Helper: creates a meter-space child group on a cm-space Mixamo bone (`Armature` scale = 0.01)
    // Note: Three.js GLTFLoader sanitizes colons (`mixamorig:Hips` -> `mixamorigHips`), so match both!
    const makeBoneMeterMount = (boneName: string): THREE.Group | null => {
      const sanitized = boneName.replace(/:/g, '');
      const bone = clone.getObjectByName(boneName) ?? clone.getObjectByName(sanitized);
      if (!bone) return null;
      const g = new THREE.Group();
      g.scale.setScalar(100);
      bone.add(g);
      return g;
    };

    // 1. Hips: Flowing Daoist lower robe skirt + gilded waist sash + hanging jade sect pendant
    const hipsMount = makeBoneMeterMount('mixamorig:Hips');
    if (hipsMount) {
      const robeSkirt = new THREE.Mesh(this.geoRobeSkirt, rec.matOutfit);
      robeSkirt.position.set(0, -0.34, 0);
      robeSkirt.castShadow = true;
      const sash = new THREE.Mesh(this.geoUnitCyl, this.matGold);
      sash.scale.set(0.35, 0.075, 0.28);
      sash.position.set(0, 0.02, 0);
      const jadePendant = new THREE.Mesh(this.geoUnitCyl, this.matJade);
      jadePendant.scale.set(0.065, 0.14, 0.025);
      jadePendant.position.set(0.14, -0.1, 0.13);
      hipsMount.add(robeSkirt, sash, jadePendant);
    }

    // 2. Spine2: Billowing Daoist silk cape / shoulder mantle (`大氅`)
    const chestMount = makeBoneMeterMount('mixamorig:Spine2');
    if (chestMount) {
      const cape = new THREE.Mesh(this.geoCape, rec.matCloak);
      cape.position.set(0, -0.38, -0.06);
      cape.rotation.x = 0.09;
      cape.castShadow = true;
      chestMount.add(cape);
    }

    // 3. Head: Skin face cap, flowing black hair + Daoist topknot + jade hairpin + Xianxia accent (`斗笠`/`玉冠`/`丝带`)
    const headMount = makeBoneMeterMount('mixamorig:Head');
    if (headMount) {
      const faceCap = new THREE.Mesh(this.geoHead, rec.matSkin);
      faceCap.position.set(0, 0.095, 0.015);
      const hairCap = new THREE.Mesh(this.geoHead, rec.matHair);
      hairCap.scale.set(1.06, 1.04, 1.08);
      hairCap.position.set(0, 0.11, -0.015);
      const topknot = new THREE.Mesh(this.geoTopknot, rec.matHair);
      topknot.position.set(0, 0.23, -0.02);
      const hairpin = new THREE.Mesh(this.geoUnitCyl, this.matJade);
      hairpin.scale.set(0.018, 0.18, 0.018);
      hairpin.rotation.z = Math.PI / 2;
      hairpin.position.set(0, 0.23, -0.02);
      const backHair = new THREE.Mesh(this.geoUnitCone, rec.matHair);
      backHair.scale.set(0.15, 0.34, 0.09);
      backHair.rotation.x = Math.PI + 0.16;
      backHair.position.set(0, 0.01, -0.11);
      headMount.add(faceCap, hairCap, topknot, hairpin, backHair);

      const accentStyle = rec.data.appearance.accentStyle;
      if (accentStyle === 'hood') {
        // Iconic Wuxia / Xianxia Woven Bamboo Wanderer Hat (`侠客斗笠`)
        const hat = new THREE.Mesh(this.geoBambooHat, this.matBamboo);
        hat.position.set(0, 0.24, 0);
        hat.castShadow = true;
        headMount.add(hat);
      } else if (accentStyle === 'crown') {
        const crown = new THREE.Mesh(this.geoCrown, this.matGold);
        crown.position.set(0, 0.24, -0.02);
        headMount.add(crown);
      } else if (accentStyle === 'scarf') {
        const scarf = new THREE.Mesh(this.geoScarf, rec.matCloak);
        scarf.position.set(0, -0.01, 0);
        headMount.add(scarf);
      } else if (accentStyle === 'feather') {
        const plume = new THREE.Mesh(this.geoUnitCone, this.matGold);
        plume.scale.set(0.045, 0.26, 0.02);
        plume.position.set(0.06, 0.3, -0.03);
        plume.rotation.z = -0.35;
        headMount.add(plume);
      }

      rec.headAttachGroup = headMount;
    }

    // 4. RightHand: Reparent weapon mount cleanly onto live animated right hand bone
    const rightHandMount = makeBoneMeterMount('mixamorig:RightHand');
    if (rightHandMount) {
      rec.humanoid.remove(rec.weaponMount);
      rec.weaponMount.position.set(0, 0.08, 0.04);
      rec.weaponMount.rotation.set(0, 0, 0);
      rightHandMount.add(rec.weaponMount);
    }

    // Setup real AnimationMixer with idle / walk / run mocap clips
    const mixer = new THREE.AnimationMixer(clone);
    const findClip = (name: string): THREE.AnimationClip | undefined =>
      rig.animations.find((c) => c.name.toLowerCase() === name.toLowerCase());

    const idleClip = findClip('idle');
    const walkClip = findClip('walk');
    const runClip = findClip('run');

    const idleAction = idleClip ? mixer.clipAction(idleClip) : undefined;
    const walkAction = walkClip ? mixer.clipAction(walkClip) : undefined;
    const runAction = runClip ? mixer.clipAction(runClip) : undefined;

    if (idleAction) {
      idleAction.time = Math.abs(rec.curX * 3 + rec.curZ * 5) % 2.4;
      idleAction.play();
    }

    rec.rigRoot = clone;
    rec.mixer = mixer;
    rec.actions = { idle: idleAction, walk: walkAction, run: runAction };
    rec.activeClip = 'idle';
    rec.fallbackBody.visible = false;
    rec.humanoid.add(clone);
  }

  private buildFlyingSpiritSword(): THREE.Group {
    const sword = new THREE.Group();
    disableRaycast(sword);
    const blade = new THREE.Mesh(this.geoUnitBox, this.matFlyingBlade);
    blade.scale.set(0.055, 0.96, 0.018);
    blade.position.y = 0.25;
    const tip = new THREE.Mesh(this.geoUnitCone, this.matFlyingBlade);
    tip.scale.set(0.06, 0.16, 0.022);
    tip.position.y = 0.81;
    const guard = new THREE.Mesh(this.geoUnitBox, this.matGold);
    guard.scale.set(0.22, 0.045, 0.045);
    guard.position.y = -0.24;
    const grip = new THREE.Mesh(this.geoUnitCyl, this.matWood);
    grip.scale.set(0.036, 0.22, 0.036);
    grip.position.y = -0.37;
    const pommel = new THREE.Mesh(this.geoUnitCyl, this.matJade);
    pommel.scale.set(0.05, 0.05, 0.05);
    pommel.position.y = -0.5;
    sword.add(blade, tip, guard, grip, pommel);
    return sword;
  }

  private buildWeaponMeshes(): Record<string, THREE.Object3D> {
    const club = new THREE.Mesh(this.geoUnitCyl, this.matWood);
    club.scale.set(0.07, 0.65, 0.07);
    club.position.y = 0.25;

    const spearGroup = new THREE.Group();
    const shaft = new THREE.Mesh(this.geoUnitCyl, this.matWood);
    shaft.scale.set(0.045, 1.35, 0.045);
    shaft.position.y = 0.45;
    const tip = new THREE.Mesh(this.geoUnitCone, this.matIron);
    tip.scale.set(0.11, 0.26, 0.11);
    tip.position.y = 1.2;
    spearGroup.add(shaft, tip);

    const sword = this.buildFlyingSpiritSword();
    sword.scale.setScalar(0.88);
    sword.position.y = 0.42;

    const tempered = this.buildFlyingSpiritSword();
    tempered.scale.setScalar(1.02);
    tempered.position.y = 0.48;

    return {
      wood_club: club,
      stone_spear: spearGroup,
      iron_sword: sword,
      tempered_blade: tempered,
    };
  }

  private appearanceSignature(agent: PublicAgentSummary): string {
    const a = agent.appearance;
    return `${a.skinColor}|${a.hairColor}|${a.outfitColor}|${a.cloakColor}|${a.accentStyle}`;
  }

  private updateAgentTarget(
    rec: AgentVisualRecord,
    agent: PublicAgentSummary,
    tribeColor: string | null,
  ): void {
    const dx = agent.x - rec.toX;
    const dz = agent.z - rec.toZ;
    const dist = Math.hypot(dx, dz);

    rec.fromX = rec.curX;
    rec.fromZ = rec.curZ;
    rec.toX = agent.x;
    rec.toZ = agent.z;
    rec.interpElapsed = 0;
    rec.interpDuration = INTERP_DURATION_SEC;
    rec.isMoving = dist > 0.04;
    rec.moveSpeed = dist / INTERP_DURATION_SEC;

    if (dist > 0.04) {
      rec.targetFacing = Math.atan2(dx, dz);
    } else {
      rec.targetFacing = agent.facing;
    }

    const sig = this.appearanceSignature(agent);
    if (sig !== rec.appearanceSig) {
      rec.appearanceSig = sig;
      rec.matSkin.color.set(agent.appearance.skinColor);
      rec.matHair.color.set(agent.appearance.hairColor);
      rec.matOutfit.color.set(agent.appearance.outfitColor);
      rec.matCloak.color.set(agent.appearance.cloakColor);
    }

    rec.data = agent;
    this.applyAgentStateVisuals(rec, tribeColor);
  }

  private applyAgentStateVisuals(rec: AgentVisualRecord, tribeColor: string | null): void {
    const agent = rec.data;
    const status = agent.status;

    rec.bedrollGroup.visible = status === 'sleeping';
    rec.gravestoneGroup.visible = status === 'dead';
    rec.soulGroup.visible = status === 'soul';
    rec.aggressorRing.visible =
      status === 'awake' && (agent.aggressor || agent.reputation <= WANTED_REPUTATION_THRESHOLD);

    const activeWeapon: ItemId | null = agent.equippedWeapon;
    for (const [key, mesh] of Object.entries(rec.weaponMeshes)) {
      mesh.visible = status === 'awake' && activeWeapon === key;
    }

    const isOwned = this.ownedAgentIds.has(agent.id);
    const hpRatio = agent.maxHp > 0 ? Math.max(0, Math.min(1, agent.hp / agent.maxHp)) : 0;
    const hpBucket = Math.round(hpRatio * 20);
    const wanted = agent.reputation <= WANTED_REPUTATION_THRESHOLD;
    const npSig = `${agent.name}|${tribeColor ?? ''}|${isOwned ? 1 : 0}|${hpBucket}|${wanted ? 1 : 0}|${status}`;
    if (npSig !== rec.nameplateSig) {
      rec.nameplateSig = npSig;
      this.redrawNameplate(rec, tribeColor, isOwned, hpRatio, wanted);
    }
  }

  private redrawNameplate(
    rec: AgentVisualRecord,
    tribeColor: string | null,
    isOwned: boolean,
    hpRatio: number,
    wanted: boolean,
  ): void {
    const ctx = rec.nameplateCanvas.getContext('2d');
    if (!ctx) return;
    const w = rec.nameplateCanvas.width;
    const h = rec.nameplateCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Translucent dark-ink Xianxia jade/gold nameplate
    drawRoundedRect(ctx, 18, 12, w - 36, h - 24, 14);
    ctx.fillStyle = 'rgba(11, 18, 24, 0.72)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = wanted
      ? 'rgba(248, 113, 113, 0.9)'
      : isOwned
        ? 'rgba(246, 208, 110, 0.92)'
        : 'rgba(148, 210, 198, 0.52)';
    ctx.stroke();

    if (tribeColor) {
      ctx.beginPath();
      ctx.arc(46, 42, 9, 0, Math.PI * 2);
      ctx.fillStyle = tribeColor;
      ctx.fill();
    }

    ctx.font = '600 28px "Noto Serif SC", "PingFang SC", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = wanted ? '#fca5a5' : isOwned ? '#fde68a' : '#f1f5f9';
    const label = wanted ? `${rec.data.name} · 魔修` : rec.data.name;
    ctx.fillText(label.slice(0, 14), w * 0.5 + (tribeColor ? 8 : 0), 42);

    // Razor-thin jade HP bar
    const barX = 48;
    const barY = 66;
    const barW = w - 96;
    const barH = 8;
    drawRoundedRect(ctx, barX, barY, barW, barH, 4);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fill();

    if (hpRatio > 0.01) {
      drawRoundedRect(ctx, barX, barY, Math.max(8, barW * hpRatio), barH, 4);
      ctx.fillStyle = hpRatio > 0.5 ? '#34d399' : hpRatio > 0.25 ? '#fbbf24' : '#f87171';
      ctx.fill();
    }

    rec.nameplateTexture.needsUpdate = true;
  }

  private redrawSpeechBubble(rec: AgentVisualRecord, text: string): void {
    const ctx = rec.speechCanvas.getContext('2d');
    if (!ctx) return;
    const w = rec.speechCanvas.width;
    const h = rec.speechCanvas.height;
    ctx.clearRect(0, 0, w, h);

    drawRoundedRect(ctx, 16, 12, w - 32, h - 38, 18);
    ctx.fillStyle = 'rgba(13, 21, 28, 0.84)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(218, 182, 108, 0.72)';
    ctx.stroke();

    ctx.font = '500 26px "Noto Serif SC", "PingFang SC", system-ui, sans-serif';
    ctx.fillStyle = '#f8f4e8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const clean = text.trim();
    const maxPerLine = 17;
    if (clean.length <= maxPerLine) {
      ctx.fillText(clean, w * 0.5, (h - 26) * 0.5 + 4);
    } else {
      const line1 = clean.slice(0, maxPerLine);
      const line2 =
        clean.length > maxPerLine * 2
          ? `${clean.slice(maxPerLine, maxPerLine * 2 - 1)}…`
          : clean.slice(maxPerLine);
      ctx.fillText(line1, w * 0.5, 48);
      ctx.fillText(line2, w * 0.5, 86);
    }

    rec.speechTexture.needsUpdate = true;
  }
}
