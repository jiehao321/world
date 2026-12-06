import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  WORLD_HALF_EXTENT,
  type DayPhase,
  type WeatherType,
  type WorldInitPayload,
  type WorldTickPayload,
  type WorldTimeState,
} from '@world/shared';
import { type SelectedEntity, type WorldState } from '../store/worldStore.js';
import { AgentRenderer } from './AgentRenderer.js';
import { disposeMaterial } from './dispose.js';
import { InputPicker } from './InputPicker.js';
import { createMedievalTexturePack, type MedievalTexturePack } from './MedievalTextures.js';
import { StructureRenderer } from './StructureRenderer.js';
import { TerrainMesh } from './TerrainMesh.js';

export interface WorldSceneCallbacks {
  onSelectEntity?: (entity: SelectedEntity | null) => void;
  onFollowStopped?: () => void;
  onWebglFallback?: (reason: string) => void;
}

interface FlyToAnimation {
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  elapsed: number;
  duration: number;
}

interface AtmospherePreset {
  skyZenith: THREE.Color;
  skyHorizon: THREE.Color;
  fog: THREE.Color;
  fogDensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  starOpacity: number;
  cloudTint: THREE.Color;
  nightMix: number;
}

const ATMOSPHERE_BY_PHASE: Record<DayPhase, AtmospherePreset> = {
  dawn: {
    skyZenith: new THREE.Color(0x4a6b94),
    skyHorizon: new THREE.Color(0xf6be8c),
    fog: new THREE.Color(0xe3bfa0),
    fogDensity: 0.0034,
    hemiSky: new THREE.Color(0xffe1c2),
    hemiGround: new THREE.Color(0x635743),
    hemiIntensity: 1.08,
    sunColor: new THREE.Color(0xffc982),
    sunIntensity: 2.15,
    starOpacity: 0.1,
    cloudTint: new THREE.Color(0xffead4),
    nightMix: 0.14,
  },
  day: {
    skyZenith: new THREE.Color(0x3a73ad),
    skyHorizon: new THREE.Color(0xdbe5e2),
    fog: new THREE.Color(0xcfd9d6),
    fogDensity: 0.0028,
    hemiSky: new THREE.Color(0xf0f6fa),
    hemiGround: new THREE.Color(0x6c6348),
    hemiIntensity: 1.15,
    sunColor: new THREE.Color(0xfff0cc),
    sunIntensity: 2.3,
    starOpacity: 0,
    cloudTint: new THREE.Color(0xfcf9f2),
    nightMix: 0,
  },
  dusk: {
    skyZenith: new THREE.Color(0x323f68),
    skyHorizon: new THREE.Color(0xea9158),
    fog: new THREE.Color(0xc98b6c),
    fogDensity: 0.0038,
    hemiSky: new THREE.Color(0xffbd8a),
    hemiGround: new THREE.Color(0x4e3f3c),
    hemiIntensity: 0.98,
    sunColor: new THREE.Color(0xff9b54),
    sunIntensity: 1.95,
    starOpacity: 0.22,
    cloudTint: new THREE.Color(0xffcdb0),
    nightMix: 0.28,
  },
  night: {
    skyZenith: new THREE.Color(0x13233d),
    skyHorizon: new THREE.Color(0x2d4869),
    fog: new THREE.Color(0x233b57),
    fogDensity: 0.0042,
    hemiSky: new THREE.Color(0x8eb8e8),
    hemiGround: new THREE.Color(0x303e4d),
    hemiIntensity: 0.94,
    sunColor: new THREE.Color(0xc8e0ff),
    sunIntensity: 1.28,
    starOpacity: 0.9,
    cloudTint: new THREE.Color(0x6b82a1),
    nightMix: 0.64,
  },
};

const BLIZZARD_FOG_COLOR = new THREE.Color(0xc5d8e8);
const RAIN_FOG_COLOR = new THREE.Color(0x546b82);
const SNOW_PARTICLE_COUNT = 1400;
const RAIN_STREAK_COUNT = 650;
const STAR_COUNT = 380;
const CLOUD_COUNT = 16;

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDirection;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDirection = normalize(wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunGlowColor;
  varying vec3 vWorldDirection;

  void main() {
    float h = clamp(vWorldDirection.y, 0.0, 1.0);
    float grad = sqrt(h);
    vec3 col = mix(uHorizonColor, uZenithColor, grad);
    float sunAmt = max(dot(normalize(vWorldDirection), normalize(uSunDir)), 0.0);
    float s2 = sunAmt * sunAmt;
    float s4 = s2 * s2;
    float s16 = s4 * s4 * s4 * s4;
    col += uSunGlowColor * (s16 * 0.42 + s16 * s16 * s16 * 0.65);
    gl_FragColor = vec4(col, 1.0);
  }
`;

function isSoftwareWebGL(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = String(
      ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    );
    return /swiftshader|llvmpipe|software|mesa offscreen|lavapipe/i.test(rendererStr);
  } catch {
    return false;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

interface CloudPuffInstance {
  cloudIdx: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

interface CloudEntry {
  x: number;
  z: number;
  speed: number;
  baseY: number;
  phase: number;
}

/**
 * Independent 60fps Three.js wilderness renderer (ZERO React imports).
 * Features painterly atmospheric sky dome, drifting low-poly clouds, warm cinematic lighting,
 * OrbitControls + WASD + smooth focus/follow camera, weather particles, and strict `.dispose()`.
 */
export class WorldScene {
  private readonly container: HTMLElement;
  private readonly callbacks: WorldSceneCallbacks;

  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls | null = null;
  private picker: InputPicker | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly terrainMesh = new TerrainMesh();
  private readonly structureRenderer = new StructureRenderer();
  private readonly agentRenderer = new AgentRenderer();
  private texPack: MedievalTexturePack | null = null;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;
  private readonly skyDome: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly skyZenith = new THREE.Color(0x2f82cc);
  private readonly skyHorizon = new THREE.Color(0xccebfa);
  private readonly cloudInstanced: THREE.InstancedMesh;
  private readonly cloudMat: THREE.MeshLambertMaterial;
  private readonly clouds: CloudEntry[] = [];
  private readonly cloudPuffs: CloudPuffInstance[] = [];
  private readonly cloudDummy = new THREE.Object3D();
  private softwareMode = false;

  private readonly starPoints: THREE.Points;
  private readonly starMat: THREE.PointsMaterial;
  private readonly snowPoints: THREE.Points;
  private readonly snowPositions: Float32Array;
  private readonly snowVelocities: Float32Array;
  private readonly snowMat: THREE.PointsMaterial;
  private readonly rainLines: THREE.LineSegments;
  private readonly rainPositions: Float32Array;
  private readonly rainSpeeds: Float32Array;
  private readonly rainMat: THREE.LineBasicMaterial;

  private currentWorldTime: WorldTimeState = {
    tick: 0,
    day: 1,
    hour: 10,
    phase: 'day',
    weather: 'clear',
    ambientTemp: 18,
  };
  private currentNightMix = 0;
  private hasInitialFramed = false;
  private defaultFocusX = -2;
  private defaultFocusZ = 2;

  private readonly pressedKeys = new Set<string>();
  private flyAnim: FlyToAnimation | null = null;
  private followAgentId: string | null = null;
  private rafId: number | null = null;
  private softwareTimerId: number | null = null;
  private softwareFrameCounter = 0;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private disposed = false;

  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpPan = new THREE.Vector3();
  private readonly tmpFollowPos = new THREE.Vector3();
  private readonly tmpFollowTarget = new THREE.Vector3();
  private readonly tmpFollowDelta = new THREE.Vector3();
  private readonly tmpTargetZenith = new THREE.Color();
  private readonly tmpTargetHorizon = new THREE.Color();
  private readonly tmpTargetFog = new THREE.Color();
  private readonly tmpSunDir = new THREE.Vector3(0.5, 0.7, 0.3);

  constructor(container: HTMLElement, callbacks: WorldSceneCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0xbcdcec, 0.0028);
    this.scene.fog = this.fog;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.5, 580);
    this.camera.position.set(-16, 22, 30);

    // Gradient sky dome
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenithColor: { value: this.skyZenith },
        uHorizonColor: { value: this.skyHorizon },
        uSunDir: { value: this.tmpSunDir },
        uSunGlowColor: { value: new THREE.Color(0xffe8b6) },
      },
    });
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(320, 20, 12), this.skyMat);
    this.skyDome.frustumCulled = false;
    this.scene.add(this.skyDome);

    // Warm painterly wilderness lighting
    this.hemiLight = new THREE.HemisphereLight(0xecf8ff, 0x617a4f, 1.18);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff6dc, 2.25);
    this.sunLight.position.set(52, 62, 34);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 220;
    this.sunLight.shadow.camera.left = -72;
    this.sunLight.shadow.camera.right = 72;
    this.sunLight.shadow.camera.top = 72;
    this.sunLight.shadow.camera.bottom = -72;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);

    // Drifting low-poly clouds (all puffs batched into 1 InstancedMesh draw call)
    this.cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      flatShading: true,
    });
    for (let i = 0; i < CLOUD_COUNT; i += 1) {
      const x = ((i * 37) % 240) - 120;
      const z = ((i * 53) % 220) - 110;
      const y = 30 + (i % 5) * 4.2;
      this.clouds.push({
        x,
        z,
        speed: 0.75 + (i % 4) * 0.35,
        baseY: y,
        phase: i * 1.3,
      });
      const puffs = 3 + (i % 3);
      for (let p = 0; p < puffs; p += 1) {
        const s = 2.4 + ((i * 7 + p * 3) % 5) * 0.55;
        this.cloudPuffs.push({
          cloudIdx: i,
          offsetX: (p - (puffs - 1) * 0.5) * 2.8,
          offsetY: (p % 2) * 0.55,
          offsetZ: (((p * 3) % 3) - 1) * 0.9,
          scaleX: s * 1.4,
          scaleY: s * 0.62,
          scaleZ: s,
        });
      }
    }
    const puffGeo = new THREE.DodecahedronGeometry(1, 0);
    this.cloudInstanced = new THREE.InstancedMesh(puffGeo, this.cloudMat, this.cloudPuffs.length);
    this.cloudInstanced.castShadow = false;
    this.cloudInstanced.receiveShadow = false;
    this.cloudInstanced.frustumCulled = false;
    this.cloudInstanced.raycast = () => {};
    this.updateCloudMatrices();
    this.scene.add(this.cloudInstanced);

    // Night starfield
    const starPositions = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i += 1) {
      const theta = (i * 2.3999632) % (Math.PI * 2);
      const phi = Math.acos(0.16 + ((i * 0.6180339) % 0.8));
      const r = 270;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi) + 14;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xeef5ff,
      size: 1.8,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.starPoints = new THREE.Points(starGeo, this.starMat);
    this.scene.add(this.starPoints);

    // Blizzard 3D snow particle system
    this.snowPositions = new Float32Array(SNOW_PARTICLE_COUNT * 3);
    this.snowVelocities = new Float32Array(SNOW_PARTICLE_COUNT * 3);
    for (let i = 0; i < SNOW_PARTICLE_COUNT; i += 1) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * 145;
      this.snowPositions[i * 3 + 1] = Math.random() * 46;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 145;
      this.snowVelocities[i * 3] = 8.5 + Math.random() * 5;
      this.snowVelocities[i * 3 + 1] = -(7 + Math.random() * 4.5);
      this.snowVelocities[i * 3 + 2] = 3 + Math.random() * 4;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    this.snowMat = new THREE.PointsMaterial({
      color: 0xf4f9ff,
      size: 0.56,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.snowPoints = new THREE.Points(snowGeo, this.snowMat);
    this.snowPoints.visible = false;
    this.snowPoints.frustumCulled = false;
    this.scene.add(this.snowPoints);

    // Rain streak particle system
    this.rainPositions = new Float32Array(RAIN_STREAK_COUNT * 6);
    this.rainSpeeds = new Float32Array(RAIN_STREAK_COUNT);
    for (let i = 0; i < RAIN_STREAK_COUNT; i += 1) {
      const rx = (Math.random() - 0.5) * 140;
      const ry = Math.random() * 44;
      const rz = (Math.random() - 0.5) * 140;
      this.rainPositions[i * 6] = rx;
      this.rainPositions[i * 6 + 1] = ry;
      this.rainPositions[i * 6 + 2] = rz;
      this.rainPositions[i * 6 + 3] = rx - 0.22;
      this.rainPositions[i * 6 + 4] = ry - 1.35;
      this.rainPositions[i * 6 + 5] = rz - 0.12;
      this.rainSpeeds[i] = 24 + Math.random() * 10;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    this.rainMat = new THREE.LineBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(rainGeo, this.rainMat);
    this.rainLines.visible = false;
    this.rainLines.frustumCulled = false;
    this.scene.add(this.rainLines);

    this.scene.add(this.terrainMesh.group);
    this.scene.add(this.structureRenderer.structuresGroup);
    this.scene.add(this.structureRenderer.lootGroup);
    this.scene.add(this.structureRenderer.caravansGroup);
    this.scene.add(this.structureRenderer.effectsGroup);
    this.scene.add(this.agentRenderer.group);

    this.initRenderer();
  }

  private initRenderer(): void {
    let webgl: THREE.WebGLRenderer;
    try {
      webgl = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : '浏览器不支持 WebGL 渲染上下文。';
      console.warn('[WorldScene] WebGL initialization failed, triggering fallback:', reason);
      this.callbacks.onWebglFallback?.(reason);
      return;
    }

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.softwareMode = isSoftwareWebGL(webgl.getContext());
    webgl.setPixelRatio(this.softwareMode ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    webgl.setSize(width, height);
    webgl.shadowMap.enabled = true;
    webgl.shadowMap.type = THREE.PCFSoftShadowMap;
    if (this.softwareMode) {
      // Keep silky PCFSoft shadows on software WebGL while updating shadow map periodically
      webgl.shadowMap.autoUpdate = false;
      webgl.shadowMap.needsUpdate = true;
    }
    webgl.toneMapping = THREE.ACESFilmicToneMapping;
    webgl.toneMappingExposure = 1.22;
    webgl.outputColorSpace = THREE.SRGBColorSpace;
    webgl.domElement.style.display = 'block';
    webgl.domElement.style.width = '100%';
    webgl.domElement.style.height = '100%';

    this.container.appendChild(webgl.domElement);
    this.renderer = webgl;

    const controls = new OrbitControls(this.camera, webgl.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minPolarAngle = 0.28;
    controls.maxPolarAngle = 1.32;
    controls.minDistance = 9;
    controls.maxDistance = 110;
    controls.target.set(-2, 0.8, 2);
    controls.update();
    this.controls = controls;

    this.picker = new InputPicker(
      webgl.domElement,
      this.camera,
      {
        agents: this.agentRenderer.group,
        caravans: this.structureRenderer.caravansGroup,
        lootBags: this.structureRenderer.lootGroup,
        structures: this.structureRenderer.structuresGroup,
      },
      (entity) => {
        this.callbacks.onSelectEntity?.(entity);
      },
    );

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.handleResize();
      });
      this.resizeObserver.observe(this.container);
    } else {
      window.addEventListener('resize', this.handleResize);
    }

    this.lastFrameMs = performance.now();
    if (this.softwareMode) {
      // Let initial React HUD mount & paint cleanly before software WebGL shader compilation
      this.softwareTimerId = window.setTimeout(() => {
        this.softwareTimerId = null;
        if (!this.disposed) {
          this.rafId = window.requestAnimationFrame(this.animate);
        }
      }, 120);
    } else {
      this.rafId = window.requestAnimationFrame(this.animate);
    }
  }

  applyWorldInit(payload: WorldInitPayload, state: WorldState): void {
    this.currentWorldTime = { ...payload.worldTime };
    if (!this.renderer) return;
    if (!this.texPack) {
      this.texPack = createMedievalTexturePack(this.softwareMode ? 1 : 4);
      this.structureRenderer.setTexturePack(this.texPack, !this.softwareMode);
    }
    this.terrainMesh.build(
      payload.terrain,
      state.resources.values(),
      state.structures.values(),
      this.texPack,
      this.softwareMode,
    );

    const samplerFn = (x: number, z: number): number => this.terrainMesh.sampleHeight(x, z);
    this.structureRenderer.setHeightSampler(samplerFn);
    this.agentRenderer.setHeightSampler(samplerFn);

    this.structureRenderer.syncStructures(state.structures, state.tribes);
    this.structureRenderer.syncLootBags(state.lootBags);
    this.structureRenderer.syncCaravans(state.caravans);
    this.agentRenderer.syncAgents(state.agents, state.tribes, state.speeches);
    if (this.softwareMode) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    // Frame the grand medieval city-state plaza / bridgehead / civic cluster at an Anno-style 3/4 vista
    if (!this.hasInitialFramed && this.controls) {
      this.hasInitialFramed = true;
      let fx = 0;
      let fz = 0;
      const structures = Array.from(state.structures.values());
      const civicHeart = structures.find(
        (s) =>
          s.blueprint === 'market_hall' || s.blueprint === 'bank' || s.blueprint === 'treasury',
      );
      if (civicHeart) {
        fx = civicHeart.x;
        fz = civicHeart.z;
      } else if (payload.terrain.fords.length > 0) {
        const midFord = payload.terrain.fords[Math.floor(payload.terrain.fords.length / 2)]!;
        const half = (payload.terrain.gridSize * payload.terrain.tileSize) / 2;
        fx = (midFord.gx + 0.5) * payload.terrain.tileSize - half;
        fz = (midFord.gz + 0.5) * payload.terrain.tileSize - half;
      } else {
        const awake = Array.from(state.agents.values()).filter((a) => a.status === 'awake');
        if (awake[0]) {
          fx = awake[0].x;
          fz = awake[0].z;
        }
      }
      this.defaultFocusX = fx;
      this.defaultFocusZ = fz;
      const gy = this.terrainMesh.sampleHeight(fx, fz);
      this.controls.target.set(fx, gy + 1.1, fz - 1.5);
      this.camera.position.set(fx - 15.5, gy + 14.2, fz + 23.5);
      this.controls.update();
    }
  }

  applyWorldTick(payload: WorldTickPayload, state: WorldState): void {
    this.currentWorldTime = { ...payload.worldTime };
    if (!this.renderer) return;

    if (payload.resourcesDelta.length > 0) {
      this.terrainMesh.updateResourceAmounts(payload.resourcesDelta);
    }
    this.terrainMesh.syncStructureRoads(state.structures.values());
    this.structureRenderer.syncStructures(state.structures, state.tribes);
    this.structureRenderer.syncLootBags(state.lootBags);
    this.structureRenderer.syncCaravans(state.caravans);
    if (payload.combatEffects.length > 0) {
      this.structureRenderer.ingestCombatEffects(payload.combatEffects);
    }
    this.agentRenderer.syncAgents(state.agents, state.tribes, state.speeches);
  }

  setSelectedEntity(entity: SelectedEntity | null): void {
    if (!entity) {
      this.agentRenderer.setSelectedAgent(null);
      this.structureRenderer.setSelection(null, null);
      return;
    }
    if (entity.kind === 'agent') {
      this.agentRenderer.setSelectedAgent(entity.id);
      this.structureRenderer.setSelection(null, null);
    } else {
      this.agentRenderer.setSelectedAgent(null);
      this.structureRenderer.setSelection(entity.kind, entity.id);
    }
  }

  setOwnedAgentIds(ids: Iterable<string>): void {
    this.agentRenderer.setOwnedAgentIds(ids);
  }

  setFollowAgent(agentId: string | null): void {
    this.followAgentId = agentId;
  }

  flyTo(x: number, z: number, distance = 22): void {
    if (!this.controls) return;
    this.followAgentId = null;

    const clampedX = Math.max(-WORLD_HALF_EXTENT + 4, Math.min(WORLD_HALF_EXTENT - 4, x));
    const clampedZ = Math.max(-WORLD_HALF_EXTENT + 4, Math.min(WORLD_HALF_EXTENT - 4, z));
    const groundY = this.terrainMesh.sampleHeight(clampedX, clampedZ);
    const endTarget = new THREE.Vector3(clampedX, groundY + 0.9, clampedZ);

    const offset = this.camera.position.clone().sub(this.controls.target);
    if (offset.lengthSq() < 1) {
      offset.set(-10, 14, 18);
    }
    offset.normalize().multiplyScalar(Math.max(12, Math.min(72, distance)));
    if (offset.y < 8) {
      offset.y = Math.max(9.5, distance * 0.5);
    }

    this.flyAnim = {
      startTarget: this.controls.target.clone(),
      endTarget,
      startPos: this.camera.position.clone(),
      endPos: endTarget.clone().add(offset),
      elapsed: 0,
      duration: 0.72,
    };
  }

  resetCamera(): void {
    this.followAgentId = null;
    if (!this.controls) return;
    const gy = this.terrainMesh.sampleHeight(this.defaultFocusX, this.defaultFocusZ);
    this.flyAnim = {
      startTarget: this.controls.target.clone(),
      endTarget: new THREE.Vector3(this.defaultFocusX, gy + 1.1, this.defaultFocusZ - 1.5),
      startPos: this.camera.position.clone(),
      endPos: new THREE.Vector3(this.defaultFocusX - 15.5, gy + 14.2, this.defaultFocusZ + 23.5),
      elapsed: 0,
      duration: 0.75,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.softwareTimerId !== null) {
      window.clearTimeout(this.softwareTimerId);
      this.softwareTimerId = null;
    }

    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('resize', this.handleResize);

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.picker?.dispose();
    this.picker = null;

    this.controls?.dispose();
    this.controls = null;

    this.terrainMesh.dispose();
    this.structureRenderer.dispose();
    this.agentRenderer.dispose();
    this.texPack?.dispose();
    this.texPack = null;

    this.sunLight.dispose();
    this.hemiLight.dispose();

    this.skyDome.geometry.dispose();
    disposeMaterial(this.skyMat);

    this.cloudInstanced.dispose();
    this.cloudInstanced.geometry.dispose();
    disposeMaterial(this.cloudMat);

    this.starPoints.geometry.dispose();
    disposeMaterial(this.starMat);
    this.snowPoints.geometry.dispose();
    disposeMaterial(this.snowMat);
    this.rainLines.geometry.dispose();
    disposeMaterial(this.rainMat);

    if (this.renderer) {
      this.renderer.dispose();
      const canvas = this.renderer.domElement;
      if (canvas.parentElement === this.container) {
        this.container.removeChild(canvas);
      }
      this.renderer = null;
    }
  }

  private readonly handleResize = (): void => {
    if (!this.renderer || this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.softwareMode ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTypingTarget(event.target)) return;
    const key = event.key.toLowerCase();
    if (
      key === 'w' ||
      key === 'a' ||
      key === 's' ||
      key === 'd' ||
      key === 'arrowup' ||
      key === 'arrowdown' ||
      key === 'arrowleft' ||
      key === 'arrowright'
    ) {
      this.pressedKeys.add(key);
      this.flyAnim = null;
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.key.toLowerCase());
  };

  private readonly handleWindowBlur = (): void => {
    this.pressedKeys.clear();
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.pressedKeys.clear();
    }
  };

  private readonly animate = (nowMs: number): void => {
    if (this.disposed || !this.renderer) return;
    this.rafId = null;

    const dt = Math.min(0.08, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.elapsedSec += dt;

    this.updateAtmosphere(dt);
    this.updateClouds(dt);
    this.updateWeatherParticles(dt, this.currentWorldTime.weather);
    this.terrainMesh.update(dt, this.currentNightMix);
    this.structureRenderer.update(dt, this.camera);
    this.agentRenderer.update(dt, this.camera);
    this.updateCameraMotion(dt);

    this.controls?.update();
    if (this.softwareMode) {
      this.softwareFrameCounter += 1;
      if (this.softwareFrameCounter % 15 === 0) {
        this.renderer.shadowMap.needsUpdate = true;
      }
    }
    this.renderer.render(this.scene, this.camera);

    if (this.softwareMode) {
      // Yield CPU briefly on software WebGL (SwiftShader/llvmpipe) so UI & DOM remain snappy
      this.softwareTimerId = window.setTimeout(() => {
        this.softwareTimerId = null;
        if (!this.disposed) {
          this.rafId = window.requestAnimationFrame(this.animate);
        }
      }, 220);
    } else {
      this.rafId = window.requestAnimationFrame(this.animate);
    }
  };

  private updateClouds(dt: number): void {
    for (const c of this.clouds) {
      c.x += c.speed * dt;
      if (c.x > 135) {
        c.x = -135;
      }
    }
    this.updateCloudMatrices();
  }

  private updateCloudMatrices(): void {
    for (let i = 0; i < this.cloudPuffs.length; i += 1) {
      const puff = this.cloudPuffs[i]!;
      const c = this.clouds[puff.cloudIdx]!;
      const bobY = Math.sin(this.elapsedSec * 0.4 + c.phase) * 0.45;
      this.cloudDummy.position.set(
        c.x + puff.offsetX,
        c.baseY + bobY + puff.offsetY,
        c.z + puff.offsetZ,
      );
      this.cloudDummy.scale.set(puff.scaleX, puff.scaleY, puff.scaleZ);
      this.cloudDummy.updateMatrix();
      this.cloudInstanced.setMatrixAt(i, this.cloudDummy.matrix);
    }
    this.cloudInstanced.instanceMatrix.needsUpdate = true;
  }

  private updateCameraMotion(dt: number): void {
    if (!this.controls) return;

    if (this.flyAnim) {
      this.flyAnim.elapsed += dt;
      const t = Math.min(1, this.flyAnim.elapsed / this.flyAnim.duration);
      const ease = 1 - Math.pow(1 - t, 3);
      this.controls.target.lerpVectors(this.flyAnim.startTarget, this.flyAnim.endTarget, ease);
      this.camera.position.lerpVectors(this.flyAnim.startPos, this.flyAnim.endPos, ease);
      if (t >= 1) {
        this.flyAnim = null;
      }
      return;
    }

    if (this.followAgentId) {
      const pos = this.agentRenderer.getAgentWorldPosition(this.followAgentId, this.tmpFollowPos);
      if (pos) {
        this.tmpFollowTarget.set(pos.x, pos.y + 1.15, pos.z);
        this.tmpFollowDelta.subVectors(this.tmpFollowTarget, this.controls.target);
        const step = Math.min(1, dt * 6.5);
        this.controls.target.addScaledVector(this.tmpFollowDelta, step);
        this.camera.position.addScaledVector(this.tmpFollowDelta, step);
      }
    }

    if (this.pressedKeys.size > 0) {
      let forwardAmt = 0;
      let rightAmt = 0;
      if (this.pressedKeys.has('w') || this.pressedKeys.has('arrowup')) forwardAmt += 1;
      if (this.pressedKeys.has('s') || this.pressedKeys.has('arrowdown')) forwardAmt -= 1;
      if (this.pressedKeys.has('d') || this.pressedKeys.has('arrowright')) rightAmt += 1;
      if (this.pressedKeys.has('a') || this.pressedKeys.has('arrowleft')) rightAmt -= 1;

      if (forwardAmt !== 0 || rightAmt !== 0) {
        if (this.followAgentId !== null) {
          this.followAgentId = null;
          this.callbacks.onFollowStopped?.();
        }
        this.camera.getWorldDirection(this.tmpForward);
        this.tmpForward.y = 0;
        if (this.tmpForward.lengthSq() > 0.0001) {
          this.tmpForward.normalize();
        }
        this.tmpRight.crossVectors(this.tmpForward, THREE.Object3D.DEFAULT_UP).normalize();

        const camDist = this.camera.position.distanceTo(this.controls.target);
        const speed = Math.max(16, Math.min(62, camDist * 0.9)) * dt;
        this.tmpPan
          .set(0, 0, 0)
          .addScaledVector(this.tmpForward, forwardAmt)
          .addScaledVector(this.tmpRight, rightAmt)
          .normalize()
          .multiplyScalar(speed);

        const nextTargetX = Math.max(
          -WORLD_HALF_EXTENT,
          Math.min(WORLD_HALF_EXTENT, this.controls.target.x + this.tmpPan.x),
        );
        const nextTargetZ = Math.max(
          -WORLD_HALF_EXTENT,
          Math.min(WORLD_HALF_EXTENT, this.controls.target.z + this.tmpPan.z),
        );
        const appliedX = nextTargetX - this.controls.target.x;
        const appliedZ = nextTargetZ - this.controls.target.z;

        this.controls.target.x = nextTargetX;
        this.controls.target.z = nextTargetZ;
        this.camera.position.x += appliedX;
        this.camera.position.z += appliedZ;
      }
    }
  }

  private updateAtmosphere(dt: number): void {
    const preset = ATMOSPHERE_BY_PHASE[this.currentWorldTime.phase];
    const weather = this.currentWorldTime.weather;
    const lerpSpeed = Math.min(1, dt * 1.8);

    this.tmpTargetZenith.copy(preset.skyZenith);
    this.tmpTargetHorizon.copy(preset.skyHorizon);
    this.tmpTargetFog.copy(preset.fog);
    let targetFogDensity = preset.fogDensity;
    let targetSunIntensity = preset.sunIntensity;

    if (weather === 'blizzard') {
      this.tmpTargetZenith.lerp(BLIZZARD_FOG_COLOR, 0.6);
      this.tmpTargetHorizon.lerp(BLIZZARD_FOG_COLOR, 0.78);
      this.tmpTargetFog.lerp(BLIZZARD_FOG_COLOR, 0.76);
      targetFogDensity = 0.0098;
      targetSunIntensity *= 0.62;
    } else if (weather === 'rain') {
      this.tmpTargetZenith.lerp(RAIN_FOG_COLOR, 0.55);
      this.tmpTargetHorizon.lerp(RAIN_FOG_COLOR, 0.6);
      this.tmpTargetFog.lerp(RAIN_FOG_COLOR, 0.55);
      targetFogDensity = Math.max(targetFogDensity, 0.0064);
      targetSunIntensity *= 0.74;
    } else if (weather === 'cloudy') {
      targetFogDensity *= 1.15;
      targetSunIntensity *= 0.88;
    }

    this.skyZenith.lerp(this.tmpTargetZenith, lerpSpeed);
    this.skyHorizon.lerp(this.tmpTargetHorizon, lerpSpeed);
    this.fog.color.lerp(this.tmpTargetFog, lerpSpeed);
    this.fog.density += (targetFogDensity - this.fog.density) * lerpSpeed;

    this.hemiLight.color.lerp(preset.hemiSky, lerpSpeed);
    this.hemiLight.groundColor.lerp(preset.hemiGround, lerpSpeed);
    this.hemiLight.intensity += (preset.hemiIntensity - this.hemiLight.intensity) * lerpSpeed;

    this.sunLight.color.lerp(preset.sunColor, lerpSpeed);
    this.sunLight.intensity += (targetSunIntensity - this.sunLight.intensity) * lerpSpeed;
    this.cloudMat.color.lerp(preset.cloudTint, lerpSpeed);
    this.currentNightMix += (preset.nightMix - this.currentNightMix) * lerpSpeed;

    const targetStarOpacity = weather === 'blizzard' || weather === 'rain' ? 0 : preset.starOpacity;
    this.starMat.opacity += (targetStarOpacity - this.starMat.opacity) * lerpSpeed;
    this.starPoints.visible = this.starMat.opacity > 0.02;

    const hour = this.currentWorldTime.hour;
    const isNight = hour < 5.5 || hour >= 20.0;
    const angle = isNight
      ? ((hour >= 20 ? hour - 20 : hour + 4) / 9.5) * Math.PI
      : ((hour - 5.5) / 14.5) * Math.PI;
    const radius = 88;
    const sx = Math.cos(angle) * radius;
    const sy = Math.max(24, Math.sin(angle) * radius);
    const sz = isNight ? -34 : 32;
    this.sunLight.position.set(sx, sy, sz);
    this.tmpSunDir.set(sx, sy, sz).normalize();
    const sunGlow = this.skyMat.uniforms['uSunGlowColor'];
    if (sunGlow && sunGlow.value instanceof THREE.Color) {
      sunGlow.value.copy(preset.sunColor);
    }
  }

  private updateWeatherParticles(dt: number, weather: WeatherType): void {
    const isBlizzard = weather === 'blizzard';
    const isRain = weather === 'rain';

    this.snowPoints.visible = isBlizzard;
    this.rainLines.visible = isRain;

    if (isBlizzard) {
      const posAttr = this.snowPoints.geometry.getAttribute('position');
      if (posAttr instanceof THREE.BufferAttribute) {
        const arr = this.snowPositions;
        const vel = this.snowVelocities;
        for (let i = 0; i < SNOW_PARTICLE_COUNT; i += 1) {
          const i3 = i * 3;
          let x = (arr[i3] ?? 0) + (vel[i3] ?? 10) * dt;
          let y = (arr[i3 + 1] ?? 0) + (vel[i3 + 1] ?? -8) * dt;
          let z = (arr[i3 + 2] ?? 0) + (vel[i3 + 2] ?? 4) * dt;
          if (y < -1) y = 44;
          if (x > 72) x -= 144;
          if (z > 72) z -= 144;
          arr[i3] = x;
          arr[i3 + 1] = y;
          arr[i3 + 2] = z;
        }
        posAttr.needsUpdate = true;
      }
    }

    if (isRain) {
      const posAttr = this.rainLines.geometry.getAttribute('position');
      if (posAttr instanceof THREE.BufferAttribute) {
        const arr = this.rainPositions;
        for (let i = 0; i < RAIN_STREAK_COUNT; i += 1) {
          const i6 = i * 6;
          const spd = this.rainSpeeds[i] ?? 28;
          let y0 = (arr[i6 + 1] ?? 0) - spd * dt;
          let x0 = (arr[i6] ?? 0) - 3.2 * dt;
          const z0 = arr[i6 + 2] ?? 0;
          if (y0 < 0) {
            y0 = 42 + Math.random() * 6;
            x0 = (Math.random() - 0.5) * 140;
          }
          arr[i6] = x0;
          arr[i6 + 1] = y0;
          arr[i6 + 2] = z0;
          arr[i6 + 3] = x0 - 0.22;
          arr[i6 + 4] = y0 - 1.35;
          arr[i6 + 5] = z0 - 0.12;
        }
        posAttr.needsUpdate = true;
      }
    }
  }
}
