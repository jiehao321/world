import * as THREE from 'three';
import {
  WANTED_REPUTATION_THRESHOLD,
  type ItemId,
  type PublicAgentSummary,
  type SpeechBubble,
  type TribeEntity,
} from '@world/shared';
import { disableRaycast, disposeMaterial, disposeObject3D } from './dispose.js';

interface AgentVisualRecord {
  id: string;
  root: THREE.Group;
  data: PublicAgentSummary;
  humanoid: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  weaponMount: THREE.Group;
  armorCloakMesh: THREE.Mesh;
  armorPlateMesh: THREE.Mesh;
  armorParkaMesh: THREE.Mesh;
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
  // Interpolation buffer (150ms smooth lerp)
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
  appearanceSig: string;
  // Per-agent dynamic materials (disposed on agent removal)
  matSkin: THREE.MeshLambertMaterial;
  matHair: THREE.MeshLambertMaterial;
  matOutfit: THREE.MeshLambertMaterial;
  matCloak: THREE.MeshLambertMaterial;
}

const INTERP_DURATION_SEC = 0.16;
const NAMEPLATE_MAX_DISTANCE = 62;
const MAX_VISIBLE_SPEECHES = 12;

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
    ctx.font = '700 32px system-ui, sans-serif';
    ctx.fillStyle = '#93c5fd';
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.lineWidth = 5;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText('Zzz', 64, 34);
    ctx.fillText('Zzz', 64, 34);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Renders procedural Low-Poly customizable humanoids with smooth 150ms interpolation,
 * visible weapons/armor, sleeping/dead/soul visuals, LOD sprite nameplates, and speech bubbles.
 */
export class AgentRenderer {
  readonly group = new THREE.Group();

  private readonly sharedGeos = new Set<THREE.BufferGeometry>();
  private readonly sharedMats = new Set<THREE.Material>();
  private readonly agents = new Map<string, AgentVisualRecord>();
  private readonly activeSpeeches = new Map<string, SpeechBubble>();

  private selectedAgentId: string | null = null;
  private ownedAgentIds = new Set<string>();
  private sampleHeight: (x: number, z: number) => number = () => 0;
  private elapsed = 0;

  private readonly selectionRing: THREE.Mesh;
  private readonly zzzTexture: THREE.CanvasTexture;
  private readonly matZzz: THREE.SpriteMaterial;

  // Shared sculpted medieval figurine geometries (NO Minecraft cubes!)
  private readonly geoHead: THREE.SphereGeometry;
  private readonly geoHair: THREE.SphereGeometry;
  private readonly geoTorso: THREE.CylinderGeometry;
  private readonly geoTunicSkirt: THREE.CylinderGeometry;
  private readonly geoBelt: THREE.CylinderGeometry;
  private readonly geoLimb: THREE.CapsuleGeometry;
  private readonly geoCloak: THREE.CylinderGeometry;
  private readonly geoHood: THREE.ConeGeometry;
  private readonly geoCrown: THREE.CylinderGeometry;
  private readonly geoScarf: THREE.TorusGeometry;
  private readonly geoFeather: THREE.ConeGeometry;
  private readonly geoUnitBox: THREE.BoxGeometry;
  private readonly geoUnitCyl: THREE.CylinderGeometry;
  private readonly geoUnitCone: THREE.ConeGeometry;
  private readonly geoSoulOrb: THREE.OctahedronGeometry;
  private readonly geoSoulHalo: THREE.TorusGeometry;
  private readonly geoFootRing: THREE.RingGeometry;

  // Shared static materials
  private readonly matWood: THREE.MeshStandardMaterial;
  private readonly matStone: THREE.MeshStandardMaterial;
  private readonly matIron: THREE.MeshStandardMaterial;
  private readonly matGold: THREE.MeshStandardMaterial;
  private readonly matBladeGlow: THREE.MeshStandardMaterial;
  private readonly matFur: THREE.MeshStandardMaterial;
  private readonly matParka: THREE.MeshStandardMaterial;
  private readonly matBedroll: THREE.MeshStandardMaterial;
  private readonly matGrave: THREE.MeshStandardMaterial;
  private readonly matSoulCore: THREE.MeshStandardMaterial;
  private readonly matSoulHalo: THREE.MeshBasicMaterial;
  private readonly matAggressor: THREE.MeshBasicMaterial;

  constructor() {
    this.group.name = 'AgentsRoot';

    this.geoHead = this.trackGeo(new THREE.SphereGeometry(0.21, 12, 10));
    this.geoHair = this.trackGeo(
      new THREE.SphereGeometry(0.225, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.56),
    );
    this.geoTorso = this.trackGeo(new THREE.CylinderGeometry(0.22, 0.18, 0.56, 10));
    this.geoTunicSkirt = this.trackGeo(new THREE.CylinderGeometry(0.18, 0.27, 0.34, 10));
    this.geoBelt = this.trackGeo(new THREE.CylinderGeometry(0.195, 0.195, 0.08, 10));
    this.geoLimb = this.trackGeo(new THREE.CapsuleGeometry(0.075, 0.36, 4, 8));
    this.geoCloak = this.trackGeo(
      new THREE.CylinderGeometry(0.22, 0.34, 0.78, 10, 1, true, Math.PI * 0.65, Math.PI * 0.7),
    );
    this.geoHood = this.trackGeo(new THREE.ConeGeometry(0.26, 0.36, 8));
    this.geoCrown = this.trackGeo(new THREE.CylinderGeometry(0.21, 0.19, 0.12, 8));
    this.geoScarf = this.trackGeo(new THREE.TorusGeometry(0.19, 0.065, 6, 12));
    this.geoScarf.rotateX(Math.PI / 2);
    this.geoFeather = this.trackGeo(new THREE.ConeGeometry(0.06, 0.38, 6));
    this.geoUnitBox = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    this.geoUnitCyl = this.trackGeo(new THREE.CylinderGeometry(0.5, 0.5, 1, 8));
    this.geoUnitCone = this.trackGeo(new THREE.ConeGeometry(0.5, 1, 6));
    this.geoSoulOrb = this.trackGeo(new THREE.OctahedronGeometry(0.36, 0));
    this.geoSoulHalo = this.trackGeo(new THREE.TorusGeometry(0.52, 0.045, 6, 18));
    this.geoFootRing = this.trackGeo(new THREE.RingGeometry(0.55, 0.72, 24));
    this.geoFootRing.rotateX(-Math.PI / 2);

    this.matWood = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x7b5231, flatShading: true, roughness: 0.9 }),
    );
    this.matStone = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x8d959e, flatShading: true, roughness: 0.85 }),
    );
    this.matIron = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xa6b5c4,
        metalness: 0.75,
        roughness: 0.3,
        flatShading: true,
      }),
    );
    this.matGold = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf4c430,
        metalness: 0.85,
        roughness: 0.24,
        flatShading: true,
      }),
    );
    this.matBladeGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe2f1ff,
        emissive: 0x60a5fa,
        emissiveIntensity: 0.65,
        metalness: 0.9,
        roughness: 0.16,
        flatShading: true,
      }),
    );
    this.matFur = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x6d5039, flatShading: true, roughness: 0.95 }),
    );
    this.matParka = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xc2d5e3, flatShading: true, roughness: 0.86 }),
    );
    this.matBedroll = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x5c4433, flatShading: true, roughness: 0.92 }),
    );
    this.matGrave = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x6f7782, flatShading: true, roughness: 0.9 }),
    );
    this.matSoulCore = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x38e8ff,
        emissive: 0x22d3ee,
        emissiveIntensity: 1.4,
        transparent: true,
        opacity: 0.78,
        flatShading: true,
      }),
    );
    this.matSoulHalo = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.65,
      }),
    );
    this.matAggressor = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xf87171,
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
      }),
    );

    this.zzzTexture = createZzzTexture();
    this.matZzz = this.trackMat(
      new THREE.SpriteMaterial({
        map: this.zzzTexture,
        transparent: true,
        depthWrite: false,
      }),
    );

    const selGeo = new THREE.RingGeometry(0.66, 0.86, 28);
    selGeo.rotateX(-Math.PI / 2);
    const selMat = new THREE.MeshBasicMaterial({
      color: 0xe3b857,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
    });
    this.selectionRing = new THREE.Mesh(selGeo, selMat);
    this.selectionRing.visible = false;
    this.selectionRing.name = 'AgentSelectionRing';
    disableRaycast(this.selectionRing);
    this.group.add(this.selectionRing);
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

  setOwnedAgentIds(ids: Iterable<string>): void {
    this.ownedAgentIds = new Set(ids);
  }

  getAgentWorldPosition(agentId: string, out?: THREE.Vector3): THREE.Vector3 | null {
    const rec = this.agents.get(agentId);
    if (!rec) return null;
    if (out) {
      return out.copy(rec.root.position);
    }
    return rec.root.position.clone();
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
      const tribeColor = agent.tribeId ? (tribes.get(agent.tribeId)?.color ?? '#e6a84c') : null;
      const existing = this.agents.get(agent.id);
      if (!existing) {
        const rec = this.createAgentVisual(agent, tribeColor);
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

    // Pick at most MAX_VISIBLE_SPEECHES closest active speakers to camera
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
      speechCandidates.slice(0, MAX_VISIBLE_SPEECHES).map((entry) => entry.id),
    );

    for (const rec of this.agents.values()) {
      // Smooth 160ms position interpolation
      rec.interpElapsed = Math.min(rec.interpDuration, rec.interpElapsed + dt);
      const alpha = rec.interpDuration > 0 ? rec.interpElapsed / rec.interpDuration : 1;
      rec.curX = rec.fromX + (rec.toX - rec.fromX) * alpha;
      rec.curZ = rec.fromZ + (rec.toZ - rec.fromZ) * alpha;

      const groundY = this.sampleHeight(rec.curX, rec.curZ);
      rec.root.position.set(rec.curX, groundY, rec.curZ);

      // Smooth facing rotation
      rec.curFacing += shortestAngleDelta(rec.curFacing, rec.targetFacing) * Math.min(1, dt * 12);

      const status = rec.data.status;
      if (status === 'awake') {
        rec.humanoid.rotation.set(0, rec.curFacing, 0);
        if (rec.isMoving) {
          rec.walkPhase += dt * 11.5;
          const swing = Math.sin(rec.walkPhase) * 0.55;
          rec.leftLeg.rotation.x = swing;
          rec.rightLeg.rotation.x = -swing;
          rec.leftArm.rotation.x = -swing * 0.7;
          rec.rightArm.rotation.x = swing * 0.7;
          rec.humanoid.position.y = Math.abs(Math.sin(rec.walkPhase)) * 0.08;
        } else {
          rec.leftLeg.rotation.x *= 0.82;
          rec.rightLeg.rotation.x *= 0.82;
          rec.leftArm.rotation.x *= 0.82;
          rec.rightArm.rotation.x *= 0.82;
          rec.humanoid.position.y = Math.sin(this.elapsed * 2.4 + rec.curX) * 0.02;
        }
      } else if (status === 'sleeping') {
        rec.humanoid.position.set(0, 0.24, 0);
        rec.humanoid.rotation.set(-Math.PI / 2, rec.curFacing, 0);
        rec.zzzSprite.position.y = 1.25 + Math.sin(this.elapsed * 2.2) * 0.16;
      } else if (status === 'soul') {
        rec.soulGroup.position.y = 1.15 + Math.sin(this.elapsed * 2.8 + rec.curZ) * 0.22;
        rec.soulGroup.rotation.y = this.elapsed * 1.4;
        rec.soulHalo.rotation.x = Math.PI / 2 + Math.sin(this.elapsed * 2.1) * 0.35;
      }

      if (rec.aggressorRing.visible) {
        const pulse = 1 + Math.sin(this.elapsed * 6.5) * 0.1;
        rec.aggressorRing.scale.setScalar(pulse);
      }

      // Nameplate LOD culling
      const camDist = camera.position.distanceTo(rec.root.position);
      const isSelected = this.selectedAgentId === rec.id;
      const isOwned = this.ownedAgentIds.has(rec.id);
      rec.nameplate.visible = isSelected || isOwned || camDist <= NAMEPLATE_MAX_DISTANCE;
      if (rec.nameplate.visible) {
        const lodScale = Math.max(0.88, Math.min(1.45, camDist * 0.03));
        rec.nameplate.scale.set(3.2 * lodScale, 0.76 * lodScale, 1);
      }

      // Speech bubbles (positioned cleanly above nameplate with zero overlap)
      const bubble = allowedSpeechIds.has(rec.id) ? this.activeSpeeches.get(rec.id) : undefined;
      if (bubble && camDist <= 78) {
        const sig = `${bubble.tick}|${bubble.text}`;
        if (rec.speechSig !== sig) {
          rec.speechSig = sig;
          this.redrawSpeechBubble(rec, bubble.text);
        }
        rec.speechSprite.visible = true;
        const sScale = Math.max(0.92, Math.min(1.38, camDist * 0.032));
        rec.speechSprite.scale.set(4.5 * sScale, 1.3 * sScale, 1);
      } else {
        rec.speechSprite.visible = false;
      }
    }

    // Update selection ring
    if (this.selectedAgentId) {
      const sel = this.agents.get(this.selectedAgentId);
      if (sel) {
        this.selectionRing.visible = true;
        this.selectionRing.position.set(
          sel.root.position.x,
          sel.root.position.y + 0.07,
          sel.root.position.z,
        );
        const pulse = 1 + Math.sin(this.elapsed * 4.2) * 0.07;
        this.selectionRing.scale.setScalar(pulse);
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
    this.group.remove(rec.root);
    rec.nameplateTexture.dispose();
    rec.speechTexture.dispose();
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

    const matSkin = new THREE.MeshLambertMaterial({
      color: agent.appearance.skinColor,
    });
    const matHair = new THREE.MeshLambertMaterial({
      color: agent.appearance.hairColor,
    });
    const matOutfit = new THREE.MeshLambertMaterial({
      color: agent.appearance.outfitColor,
    });
    const matCloak = new THREE.MeshLambertMaterial({
      color: agent.appearance.cloakColor,
      side: THREE.DoubleSide,
    });

    const humanoid = new THREE.Group();
    humanoid.scale.setScalar(1.24);

    // Subtle soft ground contact shadow disc
    const contactShadowGeo = new THREE.CircleGeometry(0.52, 16);
    contactShadowGeo.rotateX(-Math.PI / 2);
    const contactShadowMat = new THREE.MeshBasicMaterial({
      color: 0x16110c,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    const contactShadow = new THREE.Mesh(contactShadowGeo, contactShadowMat);
    contactShadow.position.y = 0.04;
    disableRaycast(contactShadow);
    root.add(contactShadow);

    // Sculpted medieval torso, flared surcoat tunic & leather belt
    const torso = new THREE.Mesh(this.geoTorso, matOutfit);
    torso.position.y = 0.94;
    torso.castShadow = true;
    humanoid.add(torso);

    const tunicSkirt = new THREE.Mesh(this.geoTunicSkirt, matOutfit);
    tunicSkirt.position.y = 0.58;
    tunicSkirt.castShadow = true;
    humanoid.add(tunicSkirt);

    const belt = new THREE.Mesh(this.geoBelt, this.matWood);
    belt.position.y = 0.72;
    humanoid.add(belt);

    const head = new THREE.Mesh(this.geoHead, matSkin);
    head.position.y = 1.44;
    head.castShadow = true;
    humanoid.add(head);

    const hair = new THREE.Mesh(this.geoHair, matHair);
    hair.position.set(0, 1.47, -0.015);
    hair.rotation.x = -0.18;
    hair.castShadow = true;
    humanoid.add(hair);

    const cloak = new THREE.Mesh(this.geoCloak, matCloak);
    cloak.position.set(0, 0.88, -0.06);
    cloak.rotation.x = 0.08;
    cloak.castShadow = true;
    humanoid.add(cloak);

    // Medieval headwear & mantle accents
    if (agent.appearance.accentStyle === 'hood') {
      const hood = new THREE.Mesh(this.geoHood, matCloak);
      hood.position.set(0, 1.66, -0.05);
      hood.rotation.x = -0.18;
      humanoid.add(hood);
    } else if (agent.appearance.accentStyle === 'crown') {
      const crown = new THREE.Mesh(this.geoCrown, this.matGold);
      crown.position.set(0, 1.64, 0);
      humanoid.add(crown);
    } else if (agent.appearance.accentStyle === 'scarf') {
      const scarf = new THREE.Mesh(this.geoScarf, matCloak);
      scarf.position.set(0, 1.24, 0);
      humanoid.add(scarf);
    } else if (agent.appearance.accentStyle === 'feather') {
      const feather = new THREE.Mesh(this.geoFeather, this.matGold);
      feather.position.set(0.16, 1.72, -0.02);
      feather.rotation.z = -0.38;
      humanoid.add(feather);
    }

    const leftLeg = new THREE.Mesh(this.geoLimb, this.matWood);
    leftLeg.position.set(-0.12, 0.28, 0);
    leftLeg.castShadow = true;
    humanoid.add(leftLeg);

    const rightLeg = new THREE.Mesh(this.geoLimb, this.matWood);
    rightLeg.position.set(0.12, 0.28, 0);
    rightLeg.castShadow = true;
    humanoid.add(rightLeg);

    const leftArm = new THREE.Mesh(this.geoLimb, matOutfit);
    leftArm.position.set(-0.29, 0.94, 0);
    leftArm.castShadow = true;
    humanoid.add(leftArm);

    const rightArm = new THREE.Mesh(this.geoLimb, matOutfit);
    rightArm.position.set(0.29, 0.94, 0);
    rightArm.castShadow = true;
    humanoid.add(rightArm);

    // Equipped armor overlays
    const armorCloakMesh = new THREE.Mesh(this.geoCloak, this.matFur);
    armorCloakMesh.scale.set(1.12, 1.06, 1.12);
    armorCloakMesh.position.set(0, 0.9, -0.07);
    armorCloakMesh.visible = false;
    humanoid.add(armorCloakMesh);

    const armorPlateMesh = new THREE.Mesh(this.geoTorso, this.matIron);
    armorPlateMesh.scale.set(1.12, 1.04, 1.14);
    armorPlateMesh.position.set(0, 0.94, 0);
    armorPlateMesh.visible = false;
    humanoid.add(armorPlateMesh);

    const armorParkaMesh = new THREE.Mesh(this.geoTorso, this.matParka);
    armorParkaMesh.scale.set(1.2, 1.08, 1.2);
    armorParkaMesh.position.set(0, 0.93, 0);
    armorParkaMesh.visible = false;
    humanoid.add(armorParkaMesh);

    // Equipped weapon mount on right arm
    const weaponMount = new THREE.Group();
    weaponMount.position.set(0.02, -0.24, 0.22);
    rightArm.add(weaponMount);

    const weaponMeshes = this.buildWeaponMeshes();
    for (const mesh of Object.values(weaponMeshes)) {
      mesh.visible = false;
      weaponMount.add(mesh);
    }

    root.add(humanoid);

    // Sleeping bedroll + Zzz sprite
    const bedrollGroup = new THREE.Group();
    const matMesh = new THREE.Mesh(this.geoUnitBox, this.matBedroll);
    matMesh.scale.set(0.85, 0.14, 1.55);
    matMesh.position.y = 0.08;
    bedrollGroup.add(matMesh);
    const zzzSprite = new THREE.Sprite(this.matZzz);
    zzzSprite.position.set(0, 1.25, 0);
    zzzSprite.scale.set(1.15, 0.58, 1);
    disableRaycast(zzzSprite);
    bedrollGroup.add(zzzSprite);
    bedrollGroup.visible = false;
    root.add(bedrollGroup);

    // Dead gravestone marker
    const gravestoneGroup = new THREE.Group();
    const baseStone = new THREE.Mesh(this.geoUnitBox, this.matGrave);
    baseStone.scale.set(0.82, 0.2, 0.55);
    baseStone.position.y = 0.1;
    gravestoneGroup.add(baseStone);
    const headStone = new THREE.Mesh(this.geoUnitBox, this.matGrave);
    headStone.scale.set(0.58, 0.85, 0.24);
    headStone.position.y = 0.58;
    headStone.castShadow = true;
    gravestoneGroup.add(headStone);
    gravestoneGroup.visible = false;
    root.add(gravestoneGroup);

    // Soul cyan floating wisp
    const soulGroup = new THREE.Group();
    const orb = new THREE.Mesh(this.geoSoulOrb, this.matSoulCore);
    soulGroup.add(orb);
    const soulHalo = new THREE.Mesh(this.geoSoulHalo, this.matSoulHalo);
    soulGroup.add(soulHalo);
    soulGroup.position.y = 1.15;
    soulGroup.visible = false;
    root.add(soulGroup);

    // Aggressor ring
    const aggressorRing = new THREE.Mesh(this.geoFootRing, this.matAggressor);
    aggressorRing.position.y = 0.06;
    aggressorRing.visible = false;
    disableRaycast(aggressorRing);
    root.add(aggressorRing);

    // Nameplate sprite (high-DPI crisp badge)
    const nameplateCanvas = document.createElement('canvas');
    nameplateCanvas.width = 440;
    nameplateCanvas.height = 104;
    const nameplateTexture = new THREE.CanvasTexture(nameplateCanvas);
    nameplateTexture.colorSpace = THREE.SRGBColorSpace;
    const nameplateMat = new THREE.SpriteMaterial({
      map: nameplateTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const nameplate = new THREE.Sprite(nameplateMat);
    nameplate.position.set(0, 2.78, 0);
    nameplate.scale.set(3.2, 0.76, 1);
    nameplate.renderOrder = 10;
    root.add(nameplate);

    // Speech bubble sprite (elevated cleanly above nameplate)
    const speechCanvas = document.createElement('canvas');
    speechCanvas.width = 580;
    speechCanvas.height = 168;
    const speechTexture = new THREE.CanvasTexture(speechCanvas);
    speechTexture.colorSpace = THREE.SRGBColorSpace;
    const speechMat = new THREE.SpriteMaterial({
      map: speechTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const speechSprite = new THREE.Sprite(speechMat);
    speechSprite.position.set(0, 4.15, 0);
    speechSprite.scale.set(4.5, 1.3, 1);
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
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      weaponMount,
      armorCloakMesh,
      armorPlateMesh,
      armorParkaMesh,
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
      appearanceSig: this.appearanceSignature(agent),
      matSkin,
      matHair,
      matOutfit,
      matCloak,
    };

    this.applyAgentStateVisuals(rec, tribeColor);
    return rec;
  }

  private buildWeaponMeshes(): Record<string, THREE.Object3D> {
    const club = new THREE.Mesh(this.geoUnitCyl, this.matWood);
    club.scale.set(0.12, 0.72, 0.12);
    club.rotation.x = Math.PI / 2.2;
    club.position.z = 0.25;

    const spearGroup = new THREE.Group();
    const shaft = new THREE.Mesh(this.geoUnitCyl, this.matWood);
    shaft.scale.set(0.06, 1.25, 0.06);
    shaft.rotation.x = Math.PI / 2.2;
    shaft.position.z = 0.35;
    const tip = new THREE.Mesh(this.geoUnitCone, this.matStone);
    tip.scale.set(0.14, 0.3, 0.14);
    tip.rotation.x = Math.PI / 2.2;
    tip.position.z = 1.02;
    spearGroup.add(shaft, tip);

    const swordGroup = new THREE.Group();
    const hilt = new THREE.Mesh(this.geoUnitBox, this.matGold);
    hilt.scale.set(0.24, 0.06, 0.06);
    hilt.position.z = 0.06;
    const blade = new THREE.Mesh(this.geoUnitBox, this.matIron);
    blade.scale.set(0.08, 0.05, 0.85);
    blade.position.z = 0.48;
    swordGroup.add(hilt, blade);

    const temperedGroup = new THREE.Group();
    const tHilt = new THREE.Mesh(this.geoUnitBox, this.matGold);
    tHilt.scale.set(0.28, 0.07, 0.07);
    tHilt.position.z = 0.06;
    const tBlade = new THREE.Mesh(this.geoUnitBox, this.matBladeGlow);
    tBlade.scale.set(0.1, 0.05, 0.98);
    tBlade.position.z = 0.55;
    temperedGroup.add(tHilt, tBlade);

    return {
      wood_club: club,
      stone_spear: spearGroup,
      iron_sword: swordGroup,
      tempered_blade: temperedGroup,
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

    // Teleport smoothly if distance jumped drastically (e.g. respawn)
    if (dist > 14) {
      rec.fromX = agent.x;
      rec.fromZ = agent.z;
      rec.toX = agent.x;
      rec.toZ = agent.z;
      rec.curX = agent.x;
      rec.curZ = agent.z;
      rec.interpElapsed = INTERP_DURATION_SEC;
      rec.isMoving = false;
    } else if (dist > 0.03) {
      rec.fromX = rec.curX;
      rec.fromZ = rec.curZ;
      rec.toX = agent.x;
      rec.toZ = agent.z;
      rec.interpElapsed = 0;
      rec.isMoving = true;
    } else {
      rec.isMoving = false;
    }

    rec.targetFacing = agent.facing;
    rec.data = agent;

    const appSig = this.appearanceSignature(agent);
    if (appSig !== rec.appearanceSig) {
      rec.appearanceSig = appSig;
      rec.matSkin.color.set(agent.appearance.skinColor);
      rec.matHair.color.set(agent.appearance.hairColor);
      rec.matOutfit.color.set(agent.appearance.outfitColor);
      rec.matCloak.color.set(agent.appearance.cloakColor);
    }

    this.applyAgentStateVisuals(rec, tribeColor);
  }

  private applyAgentStateVisuals(rec: AgentVisualRecord, tribeColor: string | null): void {
    const agent = rec.data;

    rec.humanoid.visible = agent.status === 'awake' || agent.status === 'sleeping';
    rec.bedrollGroup.visible = agent.status === 'sleeping';
    rec.gravestoneGroup.visible = agent.status === 'dead';
    rec.soulGroup.visible = agent.status === 'soul';
    rec.aggressorRing.visible =
      agent.status === 'awake' && (agent.aggressor || agent.inCombatSecondsLeft > 0);

    // Weapons & armor
    const equippedWeapon: ItemId | null = agent.equippedWeapon;
    for (const [key, mesh] of Object.entries(rec.weaponMeshes)) {
      mesh.visible = equippedWeapon === key;
    }
    rec.armorCloakMesh.visible = agent.equippedArmor === 'fur_cloak';
    rec.armorPlateMesh.visible = agent.equippedArmor === 'iron_armor';
    rec.armorParkaMesh.visible = agent.equippedArmor === 'caravan_parka';

    const wanted = agent.reputation <= WANTED_REPUTATION_THRESHOLD;
    const isOwned = this.ownedAgentIds.has(agent.id);
    const sig = `${agent.name}|${Math.round(agent.hp)}/${agent.maxHp}|${tribeColor ?? ''}|${agent.status}|${agent.aggressor ? '1' : '0'}|${wanted ? '1' : '0'}|${isOwned ? '1' : '0'}`;
    if (sig !== rec.nameplateSig) {
      rec.nameplateSig = sig;
      this.redrawNameplate(rec, tribeColor, wanted, isOwned);
    }
  }

  private redrawNameplate(
    rec: AgentVisualRecord,
    tribeColor: string | null,
    wanted: boolean,
    isOwned: boolean,
  ): void {
    const ctx = rec.nameplateCanvas.getContext('2d');
    if (!ctx) return;
    const w = rec.nameplateCanvas.width;
    const h = rec.nameplateCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const agent = rec.data;
    const ratio = agent.maxHp > 0 ? Math.max(0, Math.min(1, agent.hp / agent.maxHp)) : 0;
    const showHpBar = ratio < 0.96 || agent.aggressor || agent.status === 'dead';
    const boxY = showHpBar ? 10 : 18;
    const boxH = showHpBar ? h - 20 : h - 36;

    // Tailored Illuminated Parchment Nameplate Banner (auto-sized tightly to text width!)
    let badgeText = '';
    let badgeBg = '';
    if (agent.status === 'soul') {
      badgeText = '魂魄';
      badgeBg = '#2c6882';
    } else if (agent.status === 'sleeping') {
      badgeText = '安寝';
      badgeBg = '#3e5c82';
    } else if (agent.status === 'dead') {
      badgeText = '重伤';
      badgeBg = '#63594f';
    } else if (agent.aggressor) {
      badgeText = '激战';
      badgeBg = '#9c2620';
    } else if (wanted) {
      badgeText = '通缉';
      badgeBg = '#8c1d18';
    }

    ctx.font = '700 30px "Noto Serif SC", "Songti SC", Georgia, serif';
    const measuredName = Math.min(230, ctx.measureText(agent.name).width);
    const dotPad = tribeColor ? 34 : 0;
    const badgePad = badgeText ? 86 : 0;
    const boxW = Math.min(
      w - 24,
      Math.max(showHpBar ? 230 : 148, measuredName + dotPad + badgePad + 54),
    );
    const boxX = (w - boxW) * 0.5;

    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 10);
    ctx.fillStyle = isOwned ? 'rgba(248, 236, 204, 0.96)' : 'rgba(243, 232, 206, 0.93)';
    ctx.fill();
    ctx.strokeStyle = isOwned ? '#b8832c' : wanted ? '#9c2620' : '#7d5c33';
    ctx.lineWidth = isOwned ? 3.8 : 2.6;
    ctx.stroke();

    drawRoundedRect(ctx, boxX + 5, boxY + 5, boxW - 10, boxH - 10, 7);
    ctx.strokeStyle = 'rgba(138, 102, 52, 0.32)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const textY = showHpBar ? boxY + 30 : boxY + boxH / 2;
    let cursorX = boxX + 24;

    if (tribeColor) {
      ctx.beginPath();
      ctx.arc(cursorX + 8, textY, 9, 0, Math.PI * 2);
      ctx.fillStyle = tribeColor;
      ctx.fill();
      ctx.strokeStyle = '#6b4d27';
      ctx.lineWidth = 2;
      ctx.stroke();
      cursorX += 28;
    }

    ctx.fillStyle = '#2a1d12';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(agent.name, cursorX, textY, 230);

    if (badgeText) {
      const bx = boxX + boxW - 88;
      drawRoundedRect(ctx, bx, textY - 17, 72, 34, 7);
      ctx.fillStyle = badgeBg;
      ctx.fill();
      ctx.font = '700 19px "Noto Serif SC", serif';
      ctx.fillStyle = '#fbf3e0';
      ctx.textAlign = 'center';
      ctx.fillText(badgeText, bx + 36, textY + 1);
      ctx.textAlign = 'left';
    }

    // Only draw HP bar when injured or in combat
    if (showHpBar) {
      const barX = boxX + 20;
      const barY = boxY + 58;
      const barW = boxW - 40;
      const barH = 11;
      drawRoundedRect(ctx, barX, barY, barW, barH, 5);
      ctx.fillStyle = 'rgba(42, 29, 18, 0.2)';
      ctx.fill();

      if (ratio > 0) {
        drawRoundedRect(ctx, barX, barY, Math.max(10, barW * ratio), barH, 5);
        ctx.fillStyle = ratio > 0.55 ? '#3c7a47' : ratio > 0.25 ? '#c48324' : '#a82924';
        ctx.fill();
      }
    }

    rec.nameplateTexture.needsUpdate = true;
  }

  private redrawSpeechBubble(rec: AgentVisualRecord, rawText: string): void {
    const ctx = rec.speechCanvas.getContext('2d');
    if (!ctx) return;
    const w = rec.speechCanvas.width;
    const h = rec.speechCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Warm parchment comic bubble with subtle drop shadow
    ctx.save();
    ctx.shadowColor = 'rgba(10, 15, 22, 0.38)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 5;
    drawRoundedRect(ctx, 18, 14, w - 36, h - 46, 26);
    ctx.fillStyle = 'rgba(252, 247, 236, 0.96)';
    ctx.fill();
    ctx.restore();

    drawRoundedRect(ctx, 18, 14, w - 36, h - 46, 26);
    ctx.strokeStyle = 'rgba(196, 144, 62, 0.92)';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Pointer triangle
    ctx.beginPath();
    ctx.moveTo(w / 2 - 15, h - 32);
    ctx.lineTo(w / 2 + 15, h - 32);
    ctx.lineTo(w / 2, h - 8);
    ctx.closePath();
    ctx.fillStyle = 'rgba(252, 247, 236, 0.96)';
    ctx.fill();

    // Crisp legible 2-line Chinese typography
    ctx.font = '700 28px "Noto Sans SC", system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#1b2430';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const chars = Array.from(rawText.trim());
    const maxPerLine = 16;
    let line1: string;
    let line2 = '';
    if (chars.length <= maxPerLine) {
      line1 = chars.join('');
    } else {
      line1 = chars.slice(0, maxPerLine).join('');
      const rest = chars.slice(maxPerLine);
      line2 =
        rest.length > maxPerLine ? `${rest.slice(0, maxPerLine - 1).join('')}…` : rest.join('');
    }

    if (line2) {
      ctx.fillText(line1, w / 2, 56, w - 64);
      ctx.fillText(line2, w / 2, 94, w - 64);
    } else {
      ctx.fillText(line1, w / 2, 75, w - 64);
    }

    rec.speechTexture.needsUpdate = true;
  }
}
