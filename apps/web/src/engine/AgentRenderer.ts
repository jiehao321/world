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
  matSkin: THREE.MeshStandardMaterial;
  matHair: THREE.MeshStandardMaterial;
  matOutfit: THREE.MeshStandardMaterial;
  matCloak: THREE.MeshStandardMaterial;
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

  // Shared geometries
  private readonly geoHead: THREE.BoxGeometry;
  private readonly geoHair: THREE.BoxGeometry;
  private readonly geoTorso: THREE.BoxGeometry;
  private readonly geoLimb: THREE.BoxGeometry;
  private readonly geoCloak: THREE.BoxGeometry;
  private readonly geoHood: THREE.ConeGeometry;
  private readonly geoCrown: THREE.CylinderGeometry;
  private readonly geoScarf: THREE.CylinderGeometry;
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

    this.geoHead = this.trackGeo(new THREE.BoxGeometry(0.42, 0.42, 0.42));
    this.geoHair = this.trackGeo(new THREE.BoxGeometry(0.46, 0.16, 0.46));
    this.geoTorso = this.trackGeo(new THREE.BoxGeometry(0.48, 0.62, 0.3));
    this.geoLimb = this.trackGeo(new THREE.BoxGeometry(0.16, 0.56, 0.16));
    this.geoCloak = this.trackGeo(new THREE.BoxGeometry(0.52, 0.68, 0.08));
    this.geoHood = this.trackGeo(new THREE.ConeGeometry(0.32, 0.34, 5));
    this.geoCrown = this.trackGeo(new THREE.CylinderGeometry(0.24, 0.21, 0.14, 6));
    this.geoScarf = this.trackGeo(new THREE.CylinderGeometry(0.26, 0.28, 0.12, 7));
    this.geoFeather = this.trackGeo(new THREE.ConeGeometry(0.08, 0.38, 4));
    this.geoUnitBox = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    this.geoUnitCyl = this.trackGeo(new THREE.CylinderGeometry(0.5, 0.5, 1, 6));
    this.geoUnitCone = this.trackGeo(new THREE.ConeGeometry(0.5, 1, 5));
    this.geoSoulOrb = this.trackGeo(new THREE.OctahedronGeometry(0.36, 0));
    this.geoSoulHalo = this.trackGeo(new THREE.TorusGeometry(0.52, 0.045, 6, 18));
    this.geoFootRing = this.trackGeo(new THREE.RingGeometry(0.55, 0.72, 20));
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

    const selGeo = new THREE.RingGeometry(0.68, 0.86, 24);
    selGeo.rotateX(-Math.PI / 2);
    const selMat = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.95,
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
        const lodScale = Math.max(0.85, Math.min(1.55, camDist * 0.032));
        rec.nameplate.scale.set(2.85 * lodScale, 0.78 * lodScale, 1);
      }

      // Speech bubbles
      const bubble = allowedSpeechIds.has(rec.id) ? this.activeSpeeches.get(rec.id) : undefined;
      if (bubble && camDist <= 78) {
        const sig = `${bubble.tick}|${bubble.text}`;
        if (rec.speechSig !== sig) {
          rec.speechSig = sig;
          this.redrawSpeechBubble(rec, bubble.text);
        }
        rec.speechSprite.visible = true;
        const sScale = Math.max(0.85, Math.min(1.35, camDist * 0.03));
        rec.speechSprite.scale.set(3.8 * sScale, 1.15 * sScale, 1);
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

    const matSkin = new THREE.MeshStandardMaterial({
      color: agent.appearance.skinColor,
      flatShading: true,
      roughness: 0.78,
    });
    const matHair = new THREE.MeshStandardMaterial({
      color: agent.appearance.hairColor,
      flatShading: true,
      roughness: 0.86,
    });
    const matOutfit = new THREE.MeshStandardMaterial({
      color: agent.appearance.outfitColor,
      flatShading: true,
      roughness: 0.82,
    });
    const matCloak = new THREE.MeshStandardMaterial({
      color: agent.appearance.cloakColor,
      flatShading: true,
      roughness: 0.88,
    });

    const humanoid = new THREE.Group();

    const torso = new THREE.Mesh(this.geoTorso, matOutfit);
    torso.position.y = 0.88;
    torso.castShadow = true;
    humanoid.add(torso);

    const head = new THREE.Mesh(this.geoHead, matSkin);
    head.position.y = 1.44;
    head.castShadow = true;
    humanoid.add(head);

    const hair = new THREE.Mesh(this.geoHair, matHair);
    hair.position.set(0, 1.63, -0.02);
    hair.castShadow = true;
    humanoid.add(hair);

    const cloak = new THREE.Mesh(this.geoCloak, matCloak);
    cloak.position.set(0, 0.86, -0.2);
    cloak.rotation.x = 0.12;
    cloak.castShadow = true;
    humanoid.add(cloak);

    // Accent style
    if (agent.appearance.accentStyle === 'hood') {
      const hood = new THREE.Mesh(this.geoHood, matCloak);
      hood.position.set(0, 1.72, -0.04);
      humanoid.add(hood);
    } else if (agent.appearance.accentStyle === 'crown') {
      const crown = new THREE.Mesh(this.geoCrown, this.matGold);
      crown.position.set(0, 1.74, 0);
      humanoid.add(crown);
    } else if (agent.appearance.accentStyle === 'scarf') {
      const scarf = new THREE.Mesh(this.geoScarf, matCloak);
      scarf.position.set(0, 1.22, 0);
      humanoid.add(scarf);
    } else if (agent.appearance.accentStyle === 'feather') {
      const feather = new THREE.Mesh(this.geoFeather, this.matGold);
      feather.position.set(0.18, 1.78, -0.02);
      feather.rotation.z = -0.35;
      humanoid.add(feather);
    }

    const leftLeg = new THREE.Mesh(this.geoLimb, matOutfit);
    leftLeg.position.set(-0.14, 0.28, 0);
    leftLeg.castShadow = true;
    humanoid.add(leftLeg);

    const rightLeg = new THREE.Mesh(this.geoLimb, matOutfit);
    rightLeg.position.set(0.14, 0.28, 0);
    rightLeg.castShadow = true;
    humanoid.add(rightLeg);

    const leftArm = new THREE.Mesh(this.geoLimb, matOutfit);
    leftArm.position.set(-0.34, 0.9, 0);
    leftArm.castShadow = true;
    humanoid.add(leftArm);

    const rightArm = new THREE.Mesh(this.geoLimb, matOutfit);
    rightArm.position.set(0.34, 0.9, 0);
    rightArm.castShadow = true;
    humanoid.add(rightArm);

    // Equipped armor overlays
    const armorCloakMesh = new THREE.Mesh(this.geoCloak, this.matFur);
    armorCloakMesh.scale.set(1.25, 1.12, 1.8);
    armorCloakMesh.position.set(0, 0.88, -0.22);
    armorCloakMesh.visible = false;
    humanoid.add(armorCloakMesh);

    const armorPlateMesh = new THREE.Mesh(this.geoTorso, this.matIron);
    armorPlateMesh.scale.set(1.12, 1.04, 1.18);
    armorPlateMesh.position.set(0, 0.88, 0);
    armorPlateMesh.visible = false;
    humanoid.add(armorPlateMesh);

    const armorParkaMesh = new THREE.Mesh(this.geoTorso, this.matParka);
    armorParkaMesh.scale.set(1.2, 1.1, 1.24);
    armorParkaMesh.position.set(0, 0.86, 0);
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

    // Nameplate sprite
    const nameplateCanvas = document.createElement('canvas');
    nameplateCanvas.width = 320;
    nameplateCanvas.height = 88;
    const nameplateTexture = new THREE.CanvasTexture(nameplateCanvas);
    nameplateTexture.colorSpace = THREE.SRGBColorSpace;
    const nameplateMat = new THREE.SpriteMaterial({
      map: nameplateTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const nameplate = new THREE.Sprite(nameplateMat);
    nameplate.position.set(0, 2.38, 0);
    nameplate.scale.set(2.85, 0.78, 1);
    nameplate.renderOrder = 10;
    root.add(nameplate);

    // Speech bubble sprite
    const speechCanvas = document.createElement('canvas');
    speechCanvas.width = 420;
    speechCanvas.height = 128;
    const speechTexture = new THREE.CanvasTexture(speechCanvas);
    speechTexture.colorSpace = THREE.SRGBColorSpace;
    const speechMat = new THREE.SpriteMaterial({
      map: speechTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const speechSprite = new THREE.Sprite(speechMat);
    speechSprite.position.set(0, 3.35, 0);
    speechSprite.scale.set(3.8, 1.15, 1);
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

    // Frosted slate badge background
    drawRoundedRect(ctx, 10, 8, w - 20, h - 16, 16);
    ctx.fillStyle = isOwned ? 'rgba(20, 34, 46, 0.88)' : 'rgba(13, 19, 28, 0.82)';
    ctx.fill();
    ctx.strokeStyle = isOwned
      ? 'rgba(230, 168, 76, 0.85)'
      : wanted
        ? 'rgba(248, 113, 113, 0.8)'
        : 'rgba(217, 160, 91, 0.35)';
    ctx.lineWidth = isOwned ? 3 : 2;
    ctx.stroke();

    // Tribe color dot
    let textStartX = 28;
    if (tribeColor) {
      ctx.beginPath();
      ctx.arc(32, 34, 8, 0, Math.PI * 2);
      ctx.fillStyle = tribeColor;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      textStartX = 48;
    }

    // Status tag
    const agent = rec.data;
    let badgeText = '';
    let badgeBg = '';
    if (agent.status === 'soul') {
      badgeText = '魂魄';
      badgeBg = '#0891b2';
    } else if (agent.status === 'sleeping') {
      badgeText = '沉睡';
      badgeBg = '#3b82f6';
    } else if (agent.status === 'dead') {
      badgeText = '重伤';
      badgeBg = '#64748b';
    } else if (agent.aggressor) {
      badgeText = '激战';
      badgeBg = '#dc2626';
    } else if (wanted) {
      badgeText = '通缉';
      badgeBg = '#b91c1c';
    }

    ctx.font = '600 24px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#f3ead8';
    ctx.textBaseline = 'middle';
    const maxNameWidth = badgeText ? w - textStartX - 88 : w - textStartX - 24;
    ctx.fillText(agent.name, textStartX, 35, maxNameWidth);

    if (badgeText) {
      drawRoundedRect(ctx, w - 82, 18, 60, 30, 8);
      ctx.fillStyle = badgeBg;
      ctx.fill();
      ctx.font = '700 17px system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(badgeText, w - 52, 34);
      ctx.textAlign = 'left';
    }

    // HP bar
    const barX = 24;
    const barY = 58;
    const barW = w - 48;
    const barH = 12;
    drawRoundedRect(ctx, barX, barY, barW, barH, 6);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fill();

    const ratio = agent.maxHp > 0 ? Math.max(0, Math.min(1, agent.hp / agent.maxHp)) : 0;
    if (ratio > 0) {
      drawRoundedRect(ctx, barX, barY, Math.max(10, barW * ratio), barH, 6);
      ctx.fillStyle = ratio > 0.55 ? '#4ade80' : ratio > 0.25 ? '#f59e0b' : '#ef4444';
      ctx.fill();
    }

    rec.nameplateTexture.needsUpdate = true;
  }

  private redrawSpeechBubble(rec: AgentVisualRecord, rawText: string): void {
    const ctx = rec.speechCanvas.getContext('2d');
    if (!ctx) return;
    const w = rec.speechCanvas.width;
    const h = rec.speechCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Bubble body
    drawRoundedRect(ctx, 12, 10, w - 24, h - 32, 18);
    ctx.fillStyle = 'rgba(246, 239, 226, 0.94)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(181, 134, 54, 0.9)';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Pointer triangle
    ctx.beginPath();
    ctx.moveTo(w / 2 - 12, h - 22);
    ctx.lineTo(w / 2 + 12, h - 22);
    ctx.lineTo(w / 2, h - 4);
    ctx.closePath();
    ctx.fillStyle = 'rgba(246, 239, 226, 0.94)';
    ctx.fill();

    // Wrap text up to 2 lines cleanly
    ctx.font = '600 22px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#1b2430';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const chars = Array.from(rawText.trim());
    const maxPerLine = 15;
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
      ctx.fillText(line1, w / 2, 42, w - 52);
      ctx.fillText(line2, w / 2, 72, w - 52);
    } else {
      ctx.fillText(line1, w / 2, 57, w - 52);
    }

    rec.speechTexture.needsUpdate = true;
  }
}
