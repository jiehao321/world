import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  WANTED_REPUTATION_THRESHOLD,
  type ItemId,
  type PublicAgentSummary,
  type SpeechBubble,
  type TribeEntity,
} from '@world/shared';
import { normalizeModelToHeight, type CharacterModelPack } from './AssetLibrary.js';
import { disableRaycast, disposeMaterial, disposeObject3D } from './dispose.js';

interface ProceduralBones {
  torso?: THREE.Object3D;
  head?: THREE.Object3D;
  upperArmL?: THREE.Object3D;
  upperArmR?: THREE.Object3D;
  upperLegL?: THREE.Object3D;
  upperLegR?: THREE.Object3D;
  baseQuatTorso?: THREE.Quaternion;
  baseQuatArmL?: THREE.Quaternion;
  baseQuatArmR?: THREE.Quaternion;
  baseQuatLegL?: THREE.Quaternion;
  baseQuatLegR?: THREE.Quaternion;
}

interface AgentVisualRecord {
  id: string;
  root: THREE.Group;
  data: PublicAgentSummary;
  humanoid: THREE.Group;
  modelSlot: THREE.Group;
  fallbackBody: THREE.Group;
  mixer: THREE.AnimationMixer | null;
  actions: {
    idle?: THREE.AnimationAction;
    walk?: THREE.AnimationAction;
    run?: THREE.AnimationAction;
  };
  activeClip: 'idle' | 'walk' | 'run';
  bones: ProceduralBones;
  flyingSwordSlot: THREE.Group;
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

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function shortestAngleDelta(from: number, to: number): number {
  let diff = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function findBone(root: THREE.Object3D, ...names: string[]): THREE.Object3D | undefined {
  for (const name of names) {
    const exact = root.getObjectByName(name);
    if (exact) return exact;
    const stripped = root.getObjectByName(name.replace(/[.:]/g, ''));
    if (stripped) return stripped;
  }
  return undefined;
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
 * Full-Asset 3D Character Renderer for Autonomous AI Cultivators.
 * Mounts 7 distinct professionally sculpted clothed rigged 3D `.glb` characters
 * (`adventurer_m`, `mystic_f`, `elder_king`, `adventurer_f`, `wanderer_m`, `maiden_f`,
 * `knight_guardian`) + real sculpted 3D hovering Flying Spirit Swords (`Katana.glb` / `Sword_Golden.glb`)
 * and real 3D equipped weapons (`Spear.glb`, `Axe.glb`, `Sword_Golden.glb`).
 */
export class AgentRenderer {
  readonly group = new THREE.Group();

  private readonly sharedGeos = new Set<THREE.BufferGeometry>();
  private readonly sharedMats = new Set<THREE.Material>();
  private readonly agents = new Map<string, AgentVisualRecord>();
  private readonly activeSpeeches = new Map<string, SpeechBubble>();

  private charPack: CharacterModelPack | null = null;
  private softwareMode = false;
  private selectedAgentId: string | null = null;
  private firstPersonHiddenAgentId: string | null = null;
  private spectatedAgentId: string | null = null;
  private ownedAgentIds = new Set<string>();
  private sampleHeight: (x: number, z: number) => number = () => 0;
  private elapsed = 0;

  private readonly selectionRing: THREE.Mesh;
  private readonly zzzTexture: THREE.CanvasTexture;
  private readonly matZzz: THREE.SpriteMaterial;

  private readonly geoUnitBox: THREE.BoxGeometry;
  private readonly geoUnitCyl: THREE.CylinderGeometry;
  private readonly geoHead: THREE.SphereGeometry;
  private readonly geoSoulOrb: THREE.OctahedronGeometry;
  private readonly geoSoulHalo: THREE.TorusGeometry;
  private readonly geoFootRing: THREE.RingGeometry;
  private readonly geoContactShadow: THREE.CircleGeometry;

  private readonly matFallbackRobe: THREE.MeshStandardMaterial;
  private readonly matBedroll: THREE.MeshStandardMaterial;
  private readonly matGrave: THREE.MeshStandardMaterial;
  private readonly matSoulCore: THREE.MeshStandardMaterial;
  private readonly matSoulHalo: THREE.MeshBasicMaterial;
  private readonly matAggressor: THREE.MeshBasicMaterial;
  private readonly matContactShadow: THREE.MeshBasicMaterial;
  private readonly tmpQuatA = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly axisX = new THREE.Vector3(1, 0, 0);
  private readonly axisZ = new THREE.Vector3(0, 0, 1);

  constructor() {
    this.group.name = 'AgentsRoot';

    this.geoUnitBox = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    this.geoUnitCyl = this.trackGeo(new THREE.CylinderGeometry(0.5, 0.5, 1, 10));
    this.geoHead = this.trackGeo(new THREE.SphereGeometry(0.14, 10, 8));
    this.geoSoulOrb = this.trackGeo(new THREE.OctahedronGeometry(0.36, 0));
    this.geoSoulHalo = this.trackGeo(new THREE.TorusGeometry(0.52, 0.04, 6, 20));
    this.geoFootRing = this.trackGeo(new THREE.RingGeometry(0.58, 0.74, 24));
    this.geoFootRing.rotateX(-Math.PI / 2);
    this.geoContactShadow = this.trackGeo(new THREE.CircleGeometry(0.5, 16));
    this.geoContactShadow.rotateX(-Math.PI / 2);

    this.matFallbackRobe = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x3b5c63, roughness: 0.75 }),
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

  setSoftwareMode(softwareMode: boolean): void {
    this.softwareMode = softwareMode;
  }

  /**
   * Upgrades all live and future cultivators to our 7 real clothed 3D character models + sculpted swords!
   */
  setCharacterPack(pack: CharacterModelPack): void {
    this.charPack = pack;
    for (const rec of this.agents.values()) {
      this.mountRealCharacterModel(rec, pack);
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

  setFirstPersonHiddenAgent(agentId: string | null): void {
    this.firstPersonHiddenAgentId = agentId;
  }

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
        if (this.charPack) {
          this.mountRealCharacterModel(rec, this.charPack);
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
              if (prevAction && prevAction !== nextAction) prevAction.fadeOut(0.22);
              rec.activeClip = desiredClip;
            }
          }
          rec.mixer.update(dt);
        } else {
          // Exact quaternion-preserving skeletal stride & relaxed heroic arm stance (ZERO T-pose!)
          rec.walkPhase += dt * (rec.isMoving ? 9.5 : 2.1);
          const swing = rec.isMoving ? Math.sin(rec.walkPhase) * 0.48 : 0;
          const idleSway = Math.sin(this.elapsed * 2.1 + rec.curX) * 0.04;

          if (rec.bones.upperArmL && rec.bones.baseQuatArmL) {
            this.tmpQuatA.setFromAxisAngle(this.axisX, -1.18 + idleSway);
            this.tmpQuatB.setFromAxisAngle(this.axisZ, -swing * 0.65);
            rec.bones.upperArmL.quaternion
              .copy(rec.bones.baseQuatArmL)
              .multiply(this.tmpQuatA)
              .multiply(this.tmpQuatB);
          }
          if (rec.bones.upperArmR && rec.bones.baseQuatArmR) {
            this.tmpQuatA.setFromAxisAngle(this.axisX, -1.18 - idleSway);
            this.tmpQuatB.setFromAxisAngle(this.axisZ, -swing * 0.65);
            rec.bones.upperArmR.quaternion
              .copy(rec.bones.baseQuatArmR)
              .multiply(this.tmpQuatA)
              .multiply(this.tmpQuatB);
          }
          if (rec.bones.upperLegL && rec.bones.baseQuatLegL) {
            this.tmpQuatA.setFromAxisAngle(this.axisZ, -swing);
            rec.bones.upperLegL.quaternion.copy(rec.bones.baseQuatLegL).multiply(this.tmpQuatA);
          }
          if (rec.bones.upperLegR && rec.bones.baseQuatLegR) {
            this.tmpQuatA.setFromAxisAngle(this.axisZ, -swing);
            rec.bones.upperLegR.quaternion.copy(rec.bones.baseQuatLegR).multiply(this.tmpQuatA);
          }
          if (rec.bones.torso && rec.bones.baseQuatTorso) {
            this.tmpQuatA.setFromAxisAngle(this.axisX, rec.isMoving ? 0.06 : idleSway * 0.6);
            rec.bones.torso.quaternion.copy(rec.bones.baseQuatTorso).multiply(this.tmpQuatA);
          }
          rec.humanoid.position.y = rec.isMoving ? Math.abs(Math.sin(rec.walkPhase)) * 0.055 : 0;
        }

        // Hovering Sculpted 3D Flying Spirit Sword cleanly angled behind right shoulder!
        rec.flyingSwordSlot.visible = !isHiddenFpp;
        const swordPhase = this.elapsed * 2.1 + rec.curX * 0.3;
        rec.flyingSwordSlot.position.set(
          -0.44 + Math.sin(swordPhase * 0.7) * 0.04,
          1.12 + Math.sin(swordPhase) * 0.07,
          -0.34 + Math.cos(swordPhase * 0.5) * 0.03,
        );
        rec.flyingSwordSlot.rotation.set(
          0.26 + Math.sin(swordPhase * 0.9) * 0.05,
          0.18,
          0.38 + Math.cos(swordPhase * 0.6) * 0.05,
        );
      } else if (status === 'sleeping') {
        rec.humanoid.visible = !isHiddenFpp;
        rec.humanoid.position.set(0, 0.1, 0);
        rec.humanoid.rotation.set(0, rec.curFacing, 0);
        rec.flyingSwordSlot.visible = false;
        rec.zzzSprite.position.y = 1.65 + Math.sin(this.elapsed * 2.0) * 0.14;
      } else if (status === 'soul') {
        rec.humanoid.visible = false;
        rec.flyingSwordSlot.visible = false;
        rec.soulGroup.position.y = 1.25 + Math.sin(this.elapsed * 2.8 + rec.curZ) * 0.22;
        rec.soulGroup.rotation.y = this.elapsed * 1.4;
        rec.soulHalo.rotation.x = Math.PI / 2 + Math.sin(this.elapsed * 2.1) * 0.35;
      } else {
        rec.humanoid.visible = false;
        rec.flyingSwordSlot.visible = false;
      }

      if (rec.aggressorRing.visible) {
        rec.aggressorRing.scale.setScalar(1 + Math.sin(this.elapsed * 6.5) * 0.1);
      }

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

    for (const geo of this.sharedGeos) geo.dispose();
    this.sharedGeos.clear();
    for (const mat of this.sharedMats) disposeMaterial(mat);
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
    // Detach shared GLB clones cleanly before disposing per-agent sprites
    rec.modelSlot.clear();
    rec.flyingSwordSlot.clear();
    rec.weaponMount.clear();
    disposeObject3D(rec.root, {
      skipSharedGeometries: this.sharedGeos,
      skipSharedMaterials: this.sharedMats,
    });
  }

  private createAgentVisual(
    agent: PublicAgentSummary,
    tribeColor: string | null,
  ): AgentVisualRecord {
    const root = new THREE.Group();
    root.userData = { entityKind: 'agent', entityId: agent.id };

    const contactShadow = new THREE.Mesh(this.geoContactShadow, this.matContactShadow);
    contactShadow.position.y = 0.03;
    disableRaycast(contactShadow);
    root.add(contactShadow);

    const humanoid = new THREE.Group();
    root.add(humanoid);

    const modelSlot = new THREE.Group();
    humanoid.add(modelSlot);

    // Lightweight immediate silhouette before 3D clothed characters finish loading
    const fallbackBody = new THREE.Group();
    const fbBody = new THREE.Mesh(this.geoUnitCyl, this.matFallbackRobe);
    fbBody.scale.set(0.45, 1.35, 0.35);
    fbBody.position.y = 0.68;
    const fbHead = new THREE.Mesh(this.geoHead, this.matFallbackRobe);
    fbHead.position.y = 1.54;
    fallbackBody.add(fbBody, fbHead);
    humanoid.add(fallbackBody);

    const flyingSwordSlot = new THREE.Group();
    disableRaycast(flyingSwordSlot);
    humanoid.add(flyingSwordSlot);

    const weaponMount = new THREE.Group();
    weaponMount.position.set(-0.34, 0.88, 0.22);
    humanoid.add(weaponMount);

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

    const soulGroup = new THREE.Group();
    const orb = new THREE.Mesh(this.geoSoulOrb, this.matSoulCore);
    const soulHalo = new THREE.Mesh(this.geoSoulHalo, this.matSoulHalo);
    soulGroup.add(orb, soulHalo);
    soulGroup.position.y = 1.25;
    soulGroup.visible = false;
    root.add(soulGroup);

    const aggressorRing = new THREE.Mesh(this.geoFootRing, this.matAggressor);
    aggressorRing.position.y = 0.05;
    aggressorRing.visible = false;
    disableRaycast(aggressorRing);
    root.add(aggressorRing);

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
    nameplate.position.set(0, 2.26, 0);
    nameplate.scale.set(2.0, 0.48, 1);
    nameplate.renderOrder = 10;
    root.add(nameplate);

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
    speechSprite.position.set(0, 3.15, 0);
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
      modelSlot,
      fallbackBody,
      mixer: null,
      actions: {},
      activeClip: 'idle',
      bones: {},
      flyingSwordSlot,
      weaponMount,
      weaponMeshes: {},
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
    };

    this.applyAgentStateVisuals(rec, tribeColor);
    return rec;
  }

  /**
   * Mounts one of our 7 real sculpted clothed rigged 3D characters + real 3D Flying Spirit Sword
   * + real sculpted 3D weapons (`Spear.glb`, `Sword_Golden.glb`, `Axe.glb`, `Katana.glb`)!
   */
  private mountRealCharacterModel(rec: AgentVisualRecord, pack: CharacterModelPack): void {
    rec.mixer?.stopAllAction();
    rec.mixer = null;
    rec.actions = {};
    rec.bones = {};
    rec.modelSlot.clear();
    rec.flyingSwordSlot.clear();
    rec.weaponMount.clear();
    rec.weaponMeshes = {};

    if (pack.characters.length === 0) return;

    const idx = hashString(rec.id) % pack.characters.length;
    const chosen = pack.characters[idx]!;
    const cloned = SkeletonUtils.clone(chosen.scene);
    const norm = normalizeModelToHeight(cloned, 1.84, this.softwareMode);

    norm.traverse((obj) => {
      obj.userData = { entityKind: 'agent', entityId: rec.id };
      if (obj instanceof THREE.Mesh) {
        obj.frustumCulled = false;
        obj.castShadow = !this.softwareMode;
        obj.receiveShadow = true;
      }
    });

    // Use embedded animation clips when present (e.g. KnightCharacter), else bind clean procedural bones
    if (chosen.animations.length > 0) {
      const mixer = new THREE.AnimationMixer(cloned);
      const idleClip = chosen.animations.find((c) => /idle/i.test(c.name)) ?? chosen.animations[0];
      const walkClip = chosen.animations.find((c) => /walk|run/i.test(c.name)) ?? idleClip;
      const runClip = chosen.animations.find((c) => /run/i.test(c.name)) ?? walkClip;
      const idleAct = idleClip ? mixer.clipAction(idleClip) : undefined;
      const walkAct = walkClip ? mixer.clipAction(walkClip) : undefined;
      const runAct = runClip ? mixer.clipAction(runClip) : undefined;
      if (idleAct) {
        idleAct.time = (idx * 0.45) % 2;
        idleAct.play();
      }
      rec.mixer = mixer;
      rec.actions = { idle: idleAct, walk: walkAct, run: runAct };
      rec.activeClip = 'idle';
    } else {
      const torso = findBone(cloned, 'Torso', 'Chest', 'Spine');
      const upperArmL = findBone(cloned, 'UpperArm.L', 'UpperArmL');
      const upperArmR = findBone(cloned, 'UpperArm.R', 'UpperArmR');
      const upperLegL = findBone(cloned, 'UpperLeg.L', 'UpperLegL');
      const upperLegR = findBone(cloned, 'UpperLeg.R', 'UpperLegR');
      rec.bones = {
        torso,
        head: findBone(cloned, 'Head'),
        upperArmL,
        upperArmR,
        upperLegL,
        upperLegR,
        baseQuatTorso: torso?.quaternion.clone(),
        baseQuatArmL: upperArmL?.quaternion.clone(),
        baseQuatArmR: upperArmR?.quaternion.clone(),
        baseQuatLegL: upperLegL?.quaternion.clone(),
        baseQuatLegR: upperLegR?.quaternion.clone(),
      };
    }

    rec.modelSlot.add(norm);
    rec.fallbackBody.visible = false;

    // Mount REAL sculpted 3D Flying Spirit Sword (`Katana.glb` or `Sword_Golden.glb`) behind right shoulder!
    if (pack.flyingSwords.length > 0) {
      const swordTpl = pack.flyingSwords[idx % pack.flyingSwords.length]!;
      const swordClone = swordTpl.clone(true);
      disableRaycast(swordClone);
      rec.flyingSwordSlot.add(swordClone);
    }

    // Mount REAL sculpted 3D equipped weapons (heroic martial grip height & forward tilt)
    const mountWeapon = (
      key: string,
      tpl: THREE.Group | null,
      offsetY: number,
      tiltX: number,
      tiltZ: number,
    ): void => {
      if (!tpl) return;
      const w = tpl.clone(true);
      w.position.y = offsetY;
      w.rotation.set(tiltX, 0, tiltZ);
      w.visible = rec.data.status === 'awake' && rec.data.equippedWeapon === key;
      disableRaycast(w);
      rec.weaponMount.add(w);
      rec.weaponMeshes[key] = w;
    };
    mountWeapon('wood_club', pack.weapons.axe, -0.18, 0.35, -0.14);
    mountWeapon('stone_spear', pack.weapons.spear, -0.72, 0.28, -0.16);
    mountWeapon('iron_sword', pack.weapons.katana, -0.22, 0.42, -0.12);
    mountWeapon('tempered_blade', pack.weapons.sword, -0.22, 0.42, -0.12);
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
