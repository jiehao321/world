import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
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
import { AssetLibrary } from './AssetLibrary.js';
import { disposeMaterial } from './dispose.js';
import { InputPicker } from './InputPicker.js';
import { StructureRenderer } from './StructureRenderer.js';
import { TerrainMesh } from './TerrainMesh.js';

export type CameraMode = 'fps' | 'spectate_tps' | 'spectate_fps' | 'overview';

export interface LookAtTarget {
  readonly entity: SelectedEntity;
  readonly distance: number;
}

export interface CameraTelemetry {
  readonly mode: CameraMode;
  readonly isFlying: boolean;
  readonly pointerLocked: boolean;
  readonly yawDeg: number;
  readonly altitude: number;
  readonly lookAt: LookAtTarget | null;
}

export interface WorldSceneCallbacks {
  onSelectEntity?: (entity: SelectedEntity | null) => void;
  onFollowStopped?: () => void;
  onCameraTelemetry?: (telemetry: CameraTelemetry) => void;
  onWebglFallback?: (reason: string) => void;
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
  hdriIntensity: number;
  envIntensity: number;
}

const ATMOSPHERE_BY_PHASE: Record<DayPhase, AtmospherePreset> = {
  dawn: {
    skyZenith: new THREE.Color(0x3a648c),
    skyHorizon: new THREE.Color(0xf3c296),
    fog: new THREE.Color(0xdcc7b0),
    fogDensity: 0.0046,
    hemiSky: new THREE.Color(0xffe7cb),
    hemiGround: new THREE.Color(0x3a4d46),
    hemiIntensity: 1.05,
    sunColor: new THREE.Color(0xffcd8a),
    sunIntensity: 2.35,
    starOpacity: 0.08,
    cloudTint: new THREE.Color(0xffe9d2),
    nightMix: 0.14,
    hdriIntensity: 0.88,
    envIntensity: 0.78,
  },
  day: {
    skyZenith: new THREE.Color(0x3172a8),
    skyHorizon: new THREE.Color(0xd3e6e4),
    fog: new THREE.Color(0xc2dbd8),
    fogDensity: 0.0042,
    hemiSky: new THREE.Color(0xeef8fa),
    hemiGround: new THREE.Color(0x3d5549),
    hemiIntensity: 1.15,
    sunColor: new THREE.Color(0xfff1d2),
    sunIntensity: 2.5,
    starOpacity: 0,
    cloudTint: new THREE.Color(0xf4f9fa),
    nightMix: 0,
    hdriIntensity: 1.02,
    envIntensity: 0.88,
  },
  dusk: {
    skyZenith: new THREE.Color(0x28385e),
    skyHorizon: new THREE.Color(0xe5965c),
    fog: new THREE.Color(0xc48f70),
    fogDensity: 0.0049,
    hemiSky: new THREE.Color(0xffbe88),
    hemiGround: new THREE.Color(0x36323a),
    hemiIntensity: 0.96,
    sunColor: new THREE.Color(0xff9a52),
    sunIntensity: 2.1,
    starOpacity: 0.25,
    cloudTint: new THREE.Color(0xffcca8),
    nightMix: 0.3,
    hdriIntensity: 0.72,
    envIntensity: 0.65,
  },
  night: {
    skyZenith: new THREE.Color(0x0c1a2e),
    skyHorizon: new THREE.Color(0x1e3852),
    fog: new THREE.Color(0x162b40),
    fogDensity: 0.0054,
    hemiSky: new THREE.Color(0x7caad8),
    hemiGround: new THREE.Color(0x1c2b36),
    hemiIntensity: 0.86,
    sunColor: new THREE.Color(0xbce0ff),
    sunIntensity: 1.25,
    starOpacity: 0.92,
    cloudTint: new THREE.Color(0x526b82),
    nightMix: 0.68,
    hdriIntensity: 0.2,
    envIntensity: 0.35,
  },
};

const BLIZZARD_FOG_COLOR = new THREE.Color(0xc4d9e6);
const RAIN_FOG_COLOR = new THREE.Color(0x4d677a);
const SNOW_PARTICLE_COUNT = 1200;
const RAIN_STREAK_COUNT = 600;
const SPIRIT_MOTE_COUNT = 240;
const STAR_COUNT = 420;
const EYE_HEIGHT = 1.82;

function createSoftParticleTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.75)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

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

function shortestAngleDelta(from: number, to: number): number {
  let diff = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function findTaggedEntity(obj: THREE.Object3D | null): SelectedEntity | null {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    const kind = cur.userData?.entityKind as SelectedEntity['kind'] | undefined;
    const id = cur.userData?.entityId as string | undefined;
    if (kind && id) {
      return { kind, id };
    }
    cur = cur.parent;
  }
  return null;
}

/**
 * Independent 60fps Three.js Chinese Xianxia Open-World Renderer (`《凡人修仙传》` inspired, ZERO React imports).
 * Features:
 * - Real CC0 1K Sky HDRI + PMREM IBL reflections & ACESFilmic tone mapping
 * - Hardware-GPU `EffectComposer` + `UnrealBloomPass` + `OutputPass` (cleanly bypassed on SwiftShader)
 * - PUBG-style First-Person Free-Roam (`WASD` + drag/PointerLock look + Jump + `F` 3D Sword-Flight),
 *   Over-the-Shoulder Cultivator Spectate (`spectate_tps`), 1st-Person Cultivator Eye POV (`spectate_fps`),
 *   and High-Altitude Overview (`overview`)
 * - Center-reticle look-at entity raycaster & throttled compass telemetry
 */
export class WorldScene {
  private readonly container: HTMLElement;
  private readonly callbacks: WorldSceneCallbacks;

  private renderer: THREE.WebGLRenderer | null = null;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls | null = null;
  private picker: InputPicker | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly assets = new AssetLibrary();
  private readonly terrainMesh = new TerrainMesh();
  private readonly structureRenderer = new StructureRenderer();
  private readonly agentRenderer = new AgentRenderer();

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;
  private readonly fallbackSkyColor = new THREE.Color(0x9bc4d1);
  private readonly skySphere: THREE.Mesh;
  private readonly skySphereMat: THREE.MeshBasicMaterial;

  private readonly starPoints: THREE.Points;
  private readonly starMat: THREE.PointsMaterial;
  private readonly softParticleTex: THREE.CanvasTexture;
  private readonly spiritMotes: THREE.Points;
  private readonly spiritPositions: Float32Array;
  private readonly spiritMat: THREE.PointsMaterial;
  private readonly snowPoints: THREE.Points;
  private readonly snowPositions: Float32Array;
  private readonly snowVelocities: Float32Array;
  private readonly snowMat: THREE.PointsMaterial;
  private readonly rainLines: THREE.LineSegments;
  private readonly rainPositions: Float32Array;
  private readonly rainSpeeds: Float32Array;
  private readonly rainMat: THREE.LineBasicMaterial;

  private softwareMode = false;
  private hasHdriBackground = false;
  private pendingInit: { payload: WorldInitPayload; state: WorldState } | null = null;
  private terrainBuilt = false;

  private currentWorldTime: WorldTimeState = {
    tick: 0,
    day: 1,
    hour: 10,
    phase: 'day',
    weather: 'clear',
    ambientTemp: 18,
  };
  private currentNightMix = 0;

  // PUBG-style Camera State
  private cameraMode: CameraMode = 'fps';
  private isFlying = false;
  private pointerLocked = false;
  private followAgentId: string | null = null;
  private fpsPos = new THREE.Vector3(0.4, 2.2, 42);
  private fpsYaw = 0; // 0 = looking toward -Z (North, straight down 太南仙坊 avenue!)
  private fpsPitch = 0.04;
  private fpsVelY = 0;
  private fpsGrounded = true;
  private headBobPhase = 0;
  private spectateYawOffset = 0;
  private spectatePitch = 0.08;
  private snapSpectateNextFrame = false;
  private mouseLooking = false;
  private lastMouseX = 0;
  private lastMouseY = 0;

  private readonly pressedKeys = new Set<string>();
  private readonly centerRaycaster = new THREE.Raycaster();
  private readonly centerNdc = new THREE.Vector2(0, 0);
  private lastLookAt: LookAtTarget | null = null;
  private lookAtCooldown = 0;
  private telemetryCooldown = 0;
  private lastTelemetrySig = '';

  private rafId: number | null = null;
  private softwareTimerId: number | null = null;
  private softwareFrameCounter = 0;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private disposed = false;

  private readonly tmpTargetFog = new THREE.Color();
  private readonly tmpSkyTint = new THREE.Color();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpMove = new THREE.Vector3();
  private readonly tmpDesiredCam = new THREE.Vector3();
  private readonly tmpDesiredLook = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(container: HTMLElement, callbacks: WorldSceneCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = this.fallbackSkyColor;
    this.fog = new THREE.FogExp2(0xc2dbd8, 0.0042);
    this.scene.fog = this.fog;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    // True AAA First-Person FOV (64 deg) for dramatic human-scale spatial presence
    this.camera = new THREE.PerspectiveCamera(64, width / height, 0.25, 620);
    this.camera.position.copy(this.fpsPos);

    // Direct equirectangular HDRI sky dome (zero cubemap prefilter cost; displays real Poly Haven sky photo!)
    this.skySphereMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    this.skySphere = new THREE.Mesh(new THREE.SphereGeometry(440, 28, 18), this.skySphereMat);
    this.skySphere.frustumCulled = false;
    this.skySphere.visible = false;
    this.scene.add(this.skySphere);

    // Cinematic sunlit Xianxia lighting (bright hemisphere bounce + warm key sun + subtle cool rim fill)
    this.hemiLight = new THREE.HemisphereLight(0xf4fbff, 0x5c7365, 1.48);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d2, 2.75);
    this.sunLight.position.set(58, 66, 38);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 8;
    this.sunLight.shadow.camera.far = 220;
    this.sunLight.shadow.camera.left = -74;
    this.sunLight.shadow.camera.right = 74;
    this.sunLight.shadow.camera.top = 74;
    this.sunLight.shadow.camera.bottom = -74;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);

    // Night starfield
    const starPositions = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i += 1) {
      const theta = (i * 2.3999632) % (Math.PI * 2);
      const phi = Math.acos(0.14 + ((i * 0.6180339) % 0.82));
      const r = 340;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi) + 18;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xeef6ff,
      size: 1.9,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.starPoints = new THREE.Points(starGeo, this.starMat);
    this.scene.add(this.starPoints);

    this.softParticleTex = createSoftParticleTexture();

    // Floating Golden-Jade Ambient Spirit-Qi Motes (`天地灵气光尘`)
    this.spiritPositions = new Float32Array(SPIRIT_MOTE_COUNT * 3);
    for (let i = 0; i < SPIRIT_MOTE_COUNT; i += 1) {
      this.spiritPositions[i * 3] = (Math.random() - 0.5) * 90;
      this.spiritPositions[i * 3 + 1] = 0.8 + Math.random() * 14;
      this.spiritPositions[i * 3 + 2] = (Math.random() - 0.5) * 90 + 18;
    }
    const spiritGeo = new THREE.BufferGeometry();
    spiritGeo.setAttribute('position', new THREE.BufferAttribute(this.spiritPositions, 3));
    this.spiritMat = new THREE.PointsMaterial({
      color: 0xaefce4,
      map: this.softParticleTex,
      size: 0.34,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.spiritMotes = new THREE.Points(spiritGeo, this.spiritMat);
    this.spiritMotes.frustumCulled = false;
    this.scene.add(this.spiritMotes);

    // Blizzard snow particles (soft circular flakes, NO blocky squares!)
    this.snowPositions = new Float32Array(SNOW_PARTICLE_COUNT * 3);
    this.snowVelocities = new Float32Array(SNOW_PARTICLE_COUNT * 3);
    for (let i = 0; i < SNOW_PARTICLE_COUNT; i += 1) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * 145;
      this.snowPositions[i * 3 + 1] = Math.random() * 44;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 145;
      this.snowVelocities[i * 3] = 8.5 + Math.random() * 5;
      this.snowVelocities[i * 3 + 1] = -(7 + Math.random() * 4.5);
      this.snowVelocities[i * 3 + 2] = 3 + Math.random() * 4;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    this.snowMat = new THREE.PointsMaterial({
      color: 0xf4f9ff,
      map: this.softParticleTex,
      size: 0.42,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });
    this.snowPoints = new THREE.Points(snowGeo, this.snowMat);
    this.snowPoints.visible = false;
    this.snowPoints.frustumCulled = false;
    this.scene.add(this.snowPoints);

    // Rain streak lines
    this.rainPositions = new Float32Array(RAIN_STREAK_COUNT * 6);
    this.rainSpeeds = new Float32Array(RAIN_STREAK_COUNT);
    for (let i = 0; i < RAIN_STREAK_COUNT; i += 1) {
      const rx = (Math.random() - 0.5) * 140;
      const ry = Math.random() * 42;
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
      opacity: 0.42,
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
    webgl.shadowMap.type = this.softwareMode ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
    if (this.softwareMode) {
      this.sunLight.shadow.mapSize.set(512, 512);
      webgl.shadowMap.autoUpdate = false;
      webgl.shadowMap.needsUpdate = true;
    }
    this.structureRenderer.initLightPool(this.softwareMode);
    this.agentRenderer.setSoftwareMode(this.softwareMode);
    webgl.toneMapping = THREE.ACESFilmicToneMapping;
    webgl.toneMappingExposure = 1.12;
    webgl.outputColorSpace = THREE.SRGBColorSpace;
    webgl.domElement.style.display = 'block';
    webgl.domElement.style.width = '100%';
    webgl.domElement.style.height = '100%';

    this.container.appendChild(webgl.domElement);
    this.renderer = webgl;

    // Hardware GPU post-processing pipeline (`UnrealBloomPass` for lanterns, flying swords & spirit crystals!)
    if (!this.softwareMode) {
      const composer = new EffectComposer(webgl);
      composer.addPass(new RenderPass(this.scene, this.camera));
      const bloom = new UnrealBloomPass(new THREE.Vector2(width, height), 0.34, 0.52, 0.88);
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
      this.composer = composer;
      this.bloomPass = bloom;
    }

    // OrbitControls only enabled when user switches into 'overview' mode
    const controls = new OrbitControls(this.camera, webgl.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minPolarAngle = 0.2;
    controls.maxPolarAngle = 1.38;
    controls.minDistance = 8;
    controls.maxDistance = 125;
    controls.enabled = false;
    this.controls = controls;

    // Click entity picker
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
        if (this.pointerLocked) return;
        this.callbacks.onSelectEntity?.(entity);
      },
    );

    // Load self-hosted CC0 HDRI + 6 PBR texture sets + 55+ sculpted 3D models (Nature, Structures, Characters, Wildlife)!
    this.assets.loadAll(webgl, this.softwareMode, {
      onTexturesReady: (sets) => {
        this.structureRenderer.setPbrSets(sets, !this.softwareMode);
        if (this.pendingInit && !this.terrainBuilt) {
          this.buildWorldFromInit(this.pendingInit.payload, this.pendingInit.state);
        }
      },
      onHdriReady: (envMap, backgroundTex) => {
        if (envMap) {
          this.scene.environment = envMap;
          this.scene.environmentIntensity = 0.88;
        }
        this.skySphereMat.map = backgroundTex;
        this.skySphereMat.needsUpdate = true;
        this.skySphere.visible = true;
        this.hasHdriBackground = true;
      },
      onNatureReady: (pack) => {
        this.terrainMesh.applyNatureModels(pack);
      },
      onStructuresReady: (pack) => {
        this.structureRenderer.setModelPack(pack);
        this.terrainMesh.applyStructureProps(pack);
      },
      onCharactersReady: (pack) => {
        this.agentRenderer.setCharacterPack(pack);
      },
      onWildlifeReady: (pack) => {
        this.terrainMesh.applyWildlifeModels(pack);
      },
    });

    // PUBG-style mouse-look & PointerLock listeners
    webgl.domElement.addEventListener('pointerdown', this.handleCanvasPointerDown);
    webgl.domElement.addEventListener('dblclick', this.handleCanvasDoubleClick);
    window.addEventListener('pointermove', this.handleWindowPointerMove);
    window.addEventListener('pointerup', this.handleWindowPointerUp);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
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
      // Let initial React HUD & WebSocket world_init paint cleanly before software WebGL shader compilation
      this.softwareTimerId = window.setTimeout(() => {
        this.softwareTimerId = null;
        if (!this.disposed) {
          this.rafId = window.requestAnimationFrame(this.animate);
        }
      }, 750);
    } else {
      this.rafId = window.requestAnimationFrame(this.animate);
    }
  }

  applyWorldInit(payload: WorldInitPayload, state: WorldState): void {
    this.currentWorldTime = { ...payload.worldTime };
    this.pendingInit = { payload, state };
    if (!this.renderer) return;
    if (this.assets.getPbrSets()) {
      this.buildWorldFromInit(payload, state);
    }
  }

  private buildWorldFromInit(payload: WorldInitPayload, state: WorldState): void {
    const pbrSets = this.assets.getPbrSets();
    if (!pbrSets || !this.renderer) return;

    this.terrainBuilt = true;
    this.terrainMesh.build(
      payload.terrain,
      state.resources.values(),
      state.structures.values(),
      pbrSets,
      this.softwareMode,
    );

    const naturePack = this.assets.getNaturePack();
    if (naturePack) {
      this.terrainMesh.applyNatureModels(naturePack);
    }
    const structPack = this.assets.getStructurePack();
    if (structPack) {
      this.structureRenderer.setModelPack(structPack);
      this.terrainMesh.applyStructureProps(structPack);
    }
    const charPack = this.assets.getCharacterPack();
    if (charPack) {
      this.agentRenderer.setCharacterPack(charPack);
    }
    const wildlifePack = this.assets.getWildlifePack();
    if (wildlifePack) {
      this.terrainMesh.applyWildlifeModels(wildlifePack);
    }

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

    // Spawn 1st-person camera directly on the 太南仙坊 Mountain Gate arrival avenue!
    this.placeAtArrivalVista();
  }

  applyWorldTick(payload: WorldTickPayload, state: WorldState): void {
    this.currentWorldTime = { ...payload.worldTime };
    if (!this.renderer || !this.terrainBuilt) return;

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

  getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  setCameraMode(mode: CameraMode, targetAgentId?: string | null): void {
    if (targetAgentId !== undefined) {
      this.followAgentId = targetAgentId;
    }
    if ((mode === 'spectate_tps' || mode === 'spectate_fps') && !this.followAgentId) {
      this.cameraMode = 'fps';
    } else {
      this.cameraMode = mode;
    }

    if (this.cameraMode === 'overview') {
      this.exitPointerLock();
      this.isFlying = false;
      this.agentRenderer.setFirstPersonHiddenAgent(null);
      this.agentRenderer.setSpectatedAgent(null);
      if (this.controls) {
        const vista = this.terrainMesh.getArrivalVista();
        this.controls.target.set(vista.lookAt.x, vista.lookAt.y, vista.lookAt.z + 3);
        this.camera.position.set(vista.lookAt.x - 16, vista.lookAt.y + 18, vista.lookAt.z + 28);
        this.camera.fov = 50;
        this.camera.updateProjectionMatrix();
        this.controls.enabled = true;
        this.controls.update();
      }
    } else {
      if (this.controls) {
        this.controls.enabled = false;
      }
      this.camera.fov = this.cameraMode === 'spectate_fps' ? 72 : 64;
      this.camera.updateProjectionMatrix();
      this.agentRenderer.setFirstPersonHiddenAgent(
        this.cameraMode === 'spectate_fps' ? this.followAgentId : null,
      );
      this.agentRenderer.setSpectatedAgent(
        this.cameraMode === 'spectate_tps' || this.cameraMode === 'spectate_fps'
          ? this.followAgentId
          : null,
      );
      if (this.cameraMode === 'fps') {
        this.followAgentId = null;
      }
    }
    this.emitTelemetry(true);
  }

  cycleCameraMode(): void {
    if (this.followAgentId) {
      if (this.cameraMode === 'spectate_tps') {
        this.setCameraMode('spectate_fps', this.followAgentId);
      } else if (this.cameraMode === 'spectate_fps') {
        this.setCameraMode('fps', null);
        this.callbacks.onFollowStopped?.();
      } else {
        this.setCameraMode('spectate_tps', this.followAgentId);
      }
      return;
    }
    if (this.cameraMode === 'fps') {
      this.setCameraMode('overview');
    } else {
      this.setCameraMode('fps');
    }
  }

  toggleFlight(): void {
    if (this.cameraMode !== 'fps') {
      this.setCameraMode('fps', null);
      this.callbacks.onFollowStopped?.();
    }
    this.isFlying = !this.isFlying;
    if (
      this.isFlying &&
      this.fpsPos.y < this.terrainMesh.sampleHeight(this.fpsPos.x, this.fpsPos.z) + 4
    ) {
      this.fpsPos.y += 3.5;
    }
    this.fpsVelY = 0;
    this.emitTelemetry(true);
  }

  requestPointerLock(): void {
    if (!this.renderer) return;
    if (this.cameraMode === 'overview') {
      this.setCameraMode('fps', null);
    }
    try {
      this.renderer.domElement.requestPointerLock?.();
    } catch {
      // Headless browsers may ignore PointerLock
    }
  }

  exitPointerLock(): void {
    if (document.pointerLockElement) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore
      }
    }
  }

  setFollowAgent(agentId: string | null): void {
    this.followAgentId = agentId;
    if (agentId) {
      this.spectateYawOffset = 0;
      this.spectatePitch = 0.08;
      this.snapSpectateNextFrame = true;
      if (this.cameraMode !== 'spectate_fps') {
        this.setCameraMode('spectate_tps', agentId);
      } else {
        this.agentRenderer.setFirstPersonHiddenAgent(agentId);
        this.agentRenderer.setSpectatedAgent(agentId);
      }
    } else {
      this.agentRenderer.setFirstPersonHiddenAgent(null);
      this.agentRenderer.setSpectatedAgent(null);
      if (this.cameraMode === 'spectate_tps' || this.cameraMode === 'spectate_fps') {
        this.setCameraMode('fps', null);
      }
    }
  }

  flyTo(x: number, z: number, altitudeOffset = 0): void {
    this.followAgentId = null;
    this.agentRenderer.setFirstPersonHiddenAgent(null);

    const cx = Math.max(-WORLD_HALF_EXTENT + 3, Math.min(WORLD_HALF_EXTENT - 3, x));
    const cz = Math.max(-WORLD_HALF_EXTENT + 3, Math.min(WORLD_HALF_EXTENT - 3, z));
    const gy = this.terrainMesh.sampleHeight(cx, cz);

    if (this.cameraMode === 'overview' && this.controls) {
      this.controls.target.set(cx, gy + 1.2, cz);
      this.camera.position.set(cx - 12, gy + 15, cz + 18);
      this.controls.update();
      return;
    }

    // Teleport smoothly to street-level eye height facing the target spot!
    const standZ = Math.min(WORLD_HALF_EXTENT - 2, cz + 6.5);
    const standY = this.terrainMesh.sampleHeight(cx, standZ);
    this.cameraMode = 'fps';
    this.isFlying = altitudeOffset > 3;
    this.fpsPos.set(cx, standY + EYE_HEIGHT + altitudeOffset, standZ);
    this.fpsYaw = Math.atan2(cx - this.fpsPos.x, -(cz - this.fpsPos.z));
    this.fpsPitch = -0.05;
    this.fpsVelY = 0;
    this.emitTelemetry(true);
  }

  resetCamera(): void {
    this.followAgentId = null;
    this.agentRenderer.setFirstPersonHiddenAgent(null);
    this.isFlying = false;
    this.cameraMode = 'fps';
    if (this.controls) {
      this.controls.enabled = false;
    }
    this.camera.fov = 64;
    this.camera.updateProjectionMatrix();
    this.placeAtArrivalVista();
    this.emitTelemetry(true);
  }

  private placeAtArrivalVista(): void {
    const vista = this.terrainMesh.getArrivalVista();
    this.fpsPos.copy(vista.pos);
    const dx = vista.lookAt.x - vista.pos.x;
    const dy = vista.lookAt.y - vista.pos.y;
    const dz = vista.lookAt.z - vista.pos.z;
    const horiz = Math.max(0.001, Math.hypot(dx, dz));
    this.fpsYaw = Math.atan2(-dx, -dz);
    this.fpsPitch = Math.atan2(dy, horiz);
    this.camera.position.copy(this.fpsPos);
    this.tmpEuler.set(this.fpsPitch, this.fpsYaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this.tmpEuler);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.exitPointerLock();

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.softwareTimerId !== null) {
      window.clearTimeout(this.softwareTimerId);
      this.softwareTimerId = null;
    }

    window.removeEventListener('pointermove', this.handleWindowPointerMove);
    window.removeEventListener('pointerup', this.handleWindowPointerUp);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('resize', this.handleResize);

    if (this.renderer) {
      this.renderer.domElement.removeEventListener('pointerdown', this.handleCanvasPointerDown);
      this.renderer.domElement.removeEventListener('dblclick', this.handleCanvasDoubleClick);
    }

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.picker?.dispose();
    this.picker = null;
    this.controls?.dispose();
    this.controls = null;

    this.terrainMesh.dispose();
    this.structureRenderer.dispose();
    this.agentRenderer.dispose();
    this.assets.dispose();

    this.sunLight.dispose();
    this.hemiLight.dispose();

    this.skySphere.geometry.dispose();
    disposeMaterial(this.skySphereMat);

    this.starPoints.geometry.dispose();
    disposeMaterial(this.starMat);
    this.softParticleTex.dispose();
    this.spiritMotes.geometry.dispose();
    disposeMaterial(this.spiritMat);
    this.snowPoints.geometry.dispose();
    disposeMaterial(this.snowMat);
    this.rainLines.geometry.dispose();
    disposeMaterial(this.rainMat);

    this.bloomPass?.dispose();
    this.composer?.dispose();
    this.bloomPass = null;
    this.composer = null;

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
    this.composer?.setSize(width, height);
  };

  private readonly handleCanvasPointerDown = (e: PointerEvent): void => {
    if (this.cameraMode === 'overview') return;
    if (e.button === 0 || e.button === 2) {
      this.mouseLooking = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    }
  };

  private readonly handleCanvasDoubleClick = (): void => {
    if (this.cameraMode !== 'overview') {
      this.requestPointerLock();
    }
  };

  private readonly handleWindowPointerMove = (e: PointerEvent): void => {
    if (this.cameraMode === 'overview') return;
    let dx = 0;
    let dy = 0;
    if (this.pointerLocked) {
      dx = e.movementX;
      dy = e.movementY;
    } else if (this.mouseLooking) {
      dx = e.clientX - this.lastMouseX;
      dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    } else {
      return;
    }

    const sens = this.pointerLocked ? 0.0022 : 0.0034;
    if (this.cameraMode === 'fps') {
      this.fpsYaw -= dx * sens;
      this.fpsPitch = Math.max(-1.28, Math.min(1.22, this.fpsPitch - dy * sens));
    } else if (this.cameraMode === 'spectate_tps' || this.cameraMode === 'spectate_fps') {
      this.spectateYawOffset -= dx * sens;
      this.spectatePitch = Math.max(-0.55, Math.min(0.85, this.spectatePitch + dy * sens));
    }
  };

  private readonly handleWindowPointerUp = (): void => {
    this.mouseLooking = false;
  };

  private readonly handlePointerLockChange = (): void => {
    this.pointerLocked = Boolean(
      this.renderer && document.pointerLockElement === this.renderer.domElement,
    );
    this.emitTelemetry(true);
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTypingTarget(event.target)) return;
    const key = event.key.toLowerCase();
    this.pressedKeys.add(key);

    if (key === 'v') {
      this.cycleCameraMode();
    } else if (key === 'f') {
      this.toggleFlight();
    } else if (key === ' ' && this.cameraMode === 'fps' && !this.isFlying && this.fpsGrounded) {
      this.fpsVelY = 6.2;
      this.fpsGrounded = false;
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.key.toLowerCase());
  };

  private readonly handleWindowBlur = (): void => {
    this.pressedKeys.clear();
    this.mouseLooking = false;
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.pressedKeys.clear();
      this.mouseLooking = false;
    }
  };

  private readonly animate = (nowMs: number): void => {
    if (this.disposed || !this.renderer) return;
    this.rafId = null;

    const dt = Math.min(0.08, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.elapsedSec += dt;

    this.updateAtmosphere(dt);
    this.updateParticles(dt, this.currentWorldTime.weather);
    this.terrainMesh.update(
      dt,
      this.currentNightMix,
      ATMOSPHERE_BY_PHASE[this.currentWorldTime.phase].cloudTint,
      this.sunLight.color,
    );
    this.structureRenderer.update(dt, this.camera);
    this.agentRenderer.update(dt, this.camera);
    this.updateCamera(dt);
    this.updateCenterLookAt(dt);
    this.emitTelemetry(false, dt);

    if (this.softwareMode) {
      this.softwareFrameCounter += 1;
      if (this.softwareFrameCounter % 15 === 0) {
        this.renderer.shadowMap.needsUpdate = true;
      }
      this.renderer.render(this.scene, this.camera);
      this.softwareTimerId = window.setTimeout(() => {
        this.softwareTimerId = null;
        if (!this.disposed) {
          this.rafId = window.requestAnimationFrame(this.animate);
        }
      }, 360);
    } else if (this.composer) {
      this.composer.render();
      this.rafId = window.requestAnimationFrame(this.animate);
    } else {
      this.renderer.render(this.scene, this.camera);
      this.rafId = window.requestAnimationFrame(this.animate);
    }
  };

  private updateCamera(dt: number): void {
    if (this.cameraMode === 'overview') {
      if (this.controls) {
        const panSpeed = 24 * dt;
        this.camera.getWorldDirection(this.tmpForward);
        this.tmpForward.y = 0;
        if (this.tmpForward.lengthSq() > 1e-4) this.tmpForward.normalize();
        this.tmpRight.crossVectors(this.tmpForward, THREE.Object3D.DEFAULT_UP).normalize();
        this.tmpMove.set(0, 0, 0);
        if (this.pressedKeys.has('w') || this.pressedKeys.has('arrowup'))
          this.tmpMove.add(this.tmpForward);
        if (this.pressedKeys.has('s') || this.pressedKeys.has('arrowdown'))
          this.tmpMove.sub(this.tmpForward);
        if (this.pressedKeys.has('d') || this.pressedKeys.has('arrowright'))
          this.tmpMove.add(this.tmpRight);
        if (this.pressedKeys.has('a') || this.pressedKeys.has('arrowleft'))
          this.tmpMove.sub(this.tmpRight);
        if (this.tmpMove.lengthSq() > 0) {
          this.tmpMove.normalize().multiplyScalar(panSpeed);
          this.controls.target.add(this.tmpMove);
          this.camera.position.add(this.tmpMove);
        }
        this.controls.update();
      }
      return;
    }

    if (this.cameraMode === 'fps') {
      const sprint = this.pressedKeys.has('shift');
      const speed = this.isFlying ? (sprint ? 34 : 20) : sprint ? 13 : 6.8;

      // Forward direction from yaw (0 = -Z North)
      this.tmpForward.set(-Math.sin(this.fpsYaw), 0, -Math.cos(this.fpsYaw));
      this.tmpRight.set(Math.cos(this.fpsYaw), 0, -Math.sin(this.fpsYaw));
      this.tmpMove.set(0, 0, 0);

      if (this.pressedKeys.has('w') || this.pressedKeys.has('arrowup'))
        this.tmpMove.add(this.tmpForward);
      if (this.pressedKeys.has('s') || this.pressedKeys.has('arrowdown'))
        this.tmpMove.sub(this.tmpForward);
      if (this.pressedKeys.has('d') || this.pressedKeys.has('arrowright'))
        this.tmpMove.add(this.tmpRight);
      if (this.pressedKeys.has('a') || this.pressedKeys.has('arrowleft'))
        this.tmpMove.sub(this.tmpRight);

      const isMoving = this.tmpMove.lengthSq() > 0.0001;
      if (isMoving) {
        this.tmpMove.normalize().multiplyScalar(speed * dt);
        this.fpsPos.x = Math.max(
          -WORLD_HALF_EXTENT + 2,
          Math.min(WORLD_HALF_EXTENT - 2, this.fpsPos.x + this.tmpMove.x),
        );
        this.fpsPos.z = Math.max(
          -WORLD_HALF_EXTENT + 2,
          Math.min(WORLD_HALF_EXTENT - 2, this.fpsPos.z + this.tmpMove.z),
        );
      }

      const groundY = Math.max(-0.15, this.terrainMesh.sampleHeight(this.fpsPos.x, this.fpsPos.z));
      if (this.isFlying) {
        // 3D Xianxia Sword-Flight (`御剑飞行`)
        if (this.pressedKeys.has(' ')) this.fpsPos.y += speed * 0.72 * dt;
        if (this.pressedKeys.has('c') || this.pressedKeys.has('q'))
          this.fpsPos.y -= speed * 0.72 * dt;
        this.fpsPos.y = Math.max(groundY + EYE_HEIGHT, Math.min(72, this.fpsPos.y));
        this.fpsGrounded = false;
      } else {
        this.fpsVelY -= 18 * dt;
        this.fpsPos.y += this.fpsVelY * dt;
        const floorEye = groundY + EYE_HEIGHT;
        if (this.fpsPos.y <= floorEye) {
          this.fpsPos.y = floorEye;
          this.fpsVelY = 0;
          this.fpsGrounded = true;
        }
      }

      // Subtle footsteps head-bob when walking on ground
      let bobY = 0;
      if (!this.isFlying && this.fpsGrounded && isMoving) {
        this.headBobPhase += dt * (sprint ? 12.5 : 8.5);
        bobY = Math.sin(this.headBobPhase) * 0.045;
      }

      this.camera.position.set(this.fpsPos.x, this.fpsPos.y + bobY, this.fpsPos.z);
      this.tmpEuler.set(this.fpsPitch, this.fpsYaw, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(this.tmpEuler);
      return;
    }

    // Spectate modes: PUBG Over-the-Shoulder (`spectate_tps`) or 1st-Person Eyes (`spectate_fps`)
    if (this.followAgentId) {
      const pose = this.agentRenderer.getAgentPose(this.followAgentId);
      if (!pose) {
        this.setCameraMode('fps', null);
        this.callbacks.onFollowStopped?.();
        return;
      }

      // Gently re-center manual orbit offset when idle
      if (!this.mouseLooking && !this.pointerLocked) {
        this.spectateYawOffset +=
          shortestAngleDelta(this.spectateYawOffset, 0) * Math.min(1, dt * 1.4);
      }

      const yaw = pose.facing + this.spectateYawOffset;
      const fwdX = Math.sin(yaw);
      const fwdZ = Math.cos(yaw);
      // True screen-right vector when camera sits behind character looking along fwd: cross(fwd, UP) = (-cos, 0, sin)
      const rightX = -Math.cos(yaw);
      const rightZ = Math.sin(yaw);

      if (this.cameraMode === 'spectate_tps') {
        // Heroic PUBG / Black Myth over-the-shoulder framing: character on left-center third (100% clear of right drawer!)
        const dist = 4.25;
        const shoulderRight = 0.85;
        const camX = pose.x - fwdX * dist + rightX * shoulderRight;
        const camZ = pose.z - fwdZ * dist + rightZ * shoulderRight;
        const camGround = this.terrainMesh.sampleHeight(camX, camZ);
        const camY = Math.max(camGround + 1.15, pose.y + 1.88 + Math.sin(this.spectatePitch) * 1.5);

        this.tmpDesiredCam.set(camX, camY, camZ);
        this.tmpDesiredLook.set(
          pose.x + fwdX * 4.6 + rightX * 0.62,
          pose.y + 1.24 - Math.sin(this.spectatePitch) * 0.75,
          pose.z + fwdZ * 4.6 + rightZ * 0.62,
        );
        const farJump = this.camera.position.distanceToSquared(this.tmpDesiredCam) > 100;
        if (this.snapSpectateNextFrame || farJump) {
          this.camera.position.copy(this.tmpDesiredCam);
          this.snapSpectateNextFrame = false;
        } else {
          const lerpT = Math.min(1, dt * 8.5);
          this.camera.position.lerp(this.tmpDesiredCam, lerpT);
        }
        this.camera.lookAt(this.tmpDesiredLook);
      } else {
        // True 1st-Person Cultivator Eye POV (`spectate_fps`)
        this.camera.position.set(pose.x + fwdX * 0.12, pose.y + 1.66, pose.z + fwdZ * 0.12);
        this.tmpDesiredLook.set(
          pose.x + fwdX * 14,
          pose.y + 1.66 - Math.sin(this.spectatePitch) * 6,
          pose.z + fwdZ * 14,
        );
        this.camera.lookAt(this.tmpDesiredLook);
      }
    }
  }

  private updateCenterLookAt(dt: number): void {
    if (this.cameraMode === 'overview') {
      this.lastLookAt = null;
      return;
    }
    this.lookAtCooldown -= dt;
    if (this.lookAtCooldown > 0) return;
    this.lookAtCooldown = 0.14;

    this.centerRaycaster.setFromCamera(this.centerNdc, this.camera);
    this.centerRaycaster.far = 48;
    const hits = this.centerRaycaster.intersectObjects(
      [
        this.agentRenderer.group,
        this.structureRenderer.structuresGroup,
        this.structureRenderer.caravansGroup,
        this.structureRenderer.lootGroup,
      ],
      true,
    );
    for (const hit of hits) {
      const entity = findTaggedEntity(hit.object);
      if (entity && !(this.cameraMode === 'spectate_fps' && entity.id === this.followAgentId)) {
        this.lastLookAt = { entity, distance: Math.round(hit.distance) };
        return;
      }
    }
    this.lastLookAt = null;
  }

  private emitTelemetry(force: boolean, dt = 0): void {
    if (!this.callbacks.onCameraTelemetry) return;
    if (!force) {
      this.telemetryCooldown -= dt;
      if (this.telemetryCooldown > 0) return;
    }
    this.telemetryCooldown = 0.08;

    this.camera.getWorldDirection(this.tmpForward);
    // Bearing: 0 deg = North (-Z), 90 = East (+X), 180 = South (+Z), 270 = West (-X)
    const rawRad = Math.atan2(this.tmpForward.x, -this.tmpForward.z);
    const yawDeg = Math.round(((rawRad * 180) / Math.PI + 360) % 360);
    const altitude = Math.max(0, Math.round(this.camera.position.y));
    const lookSig = this.lastLookAt
      ? `${this.lastLookAt.entity.kind}:${this.lastLookAt.entity.id}:${this.lastLookAt.distance}`
      : 'none';
    const sig = `${this.cameraMode}|${this.isFlying ? 1 : 0}|${this.pointerLocked ? 1 : 0}|${yawDeg}|${altitude}|${lookSig}`;
    if (!force && sig === this.lastTelemetrySig) return;
    this.lastTelemetrySig = sig;

    this.callbacks.onCameraTelemetry({
      mode: this.cameraMode,
      isFlying: this.isFlying,
      pointerLocked: this.pointerLocked,
      yawDeg,
      altitude,
      lookAt: this.lastLookAt,
    });
  }

  private updateAtmosphere(dt: number): void {
    const preset = ATMOSPHERE_BY_PHASE[this.currentWorldTime.phase];
    const weather = this.currentWorldTime.weather;
    const lerpSpeed = Math.min(1, dt * 1.4);

    this.tmpTargetFog.copy(preset.fog);
    let targetFogDensity = preset.fogDensity;
    if (weather === 'blizzard') {
      this.tmpTargetFog.lerp(BLIZZARD_FOG_COLOR, 0.55);
      targetFogDensity = 0.011;
    } else if (weather === 'rain') {
      this.tmpTargetFog.lerp(RAIN_FOG_COLOR, 0.45);
      targetFogDensity = 0.0072;
    } else if (weather === 'cloudy') {
      targetFogDensity *= 1.18;
    }

    this.fog.color.lerp(this.tmpTargetFog, lerpSpeed);
    this.fog.density += (targetFogDensity - this.fog.density) * lerpSpeed;

    if (this.hasHdriBackground) {
      const targetVal = preset.hdriIntensity;
      this.tmpSkyTint.setRGB(targetVal, targetVal, targetVal);
      this.skySphereMat.color.lerp(this.tmpSkyTint, lerpSpeed);
      this.scene.environmentIntensity +=
        (preset.envIntensity - this.scene.environmentIntensity) * lerpSpeed;
    } else {
      this.fallbackSkyColor.lerp(preset.skyHorizon, lerpSpeed);
    }

    this.hemiLight.color.lerp(preset.hemiSky, lerpSpeed);
    this.hemiLight.groundColor.lerp(preset.hemiGround, lerpSpeed);
    this.hemiLight.intensity += (preset.hemiIntensity - this.hemiLight.intensity) * lerpSpeed;
    this.sunLight.color.lerp(preset.sunColor, lerpSpeed);

    const weatherSunScale =
      weather === 'blizzard' ? 0.76 : weather === 'rain' ? 0.78 : weather === 'cloudy' ? 0.88 : 1;
    this.sunLight.intensity +=
      (preset.sunIntensity * weatherSunScale - this.sunLight.intensity) * lerpSpeed;

    const hourAngle = ((this.currentWorldTime.hour - 6) / 24) * Math.PI * 2;
    const sunElev = Math.max(18, Math.sin(hourAngle) * 62 + 22);
    this.sunLight.position.set(Math.cos(hourAngle) * 78, sunElev, Math.sin(hourAngle) * 32 + 28);

    this.starMat.opacity += (preset.starOpacity - this.starMat.opacity) * lerpSpeed;
    this.currentNightMix += (preset.nightMix - this.currentNightMix) * lerpSpeed;
  }

  private updateParticles(dt: number, weather: WeatherType): void {
    // Gently float ambient Spirit-Qi golden-jade motes around the camera
    const spiritPos = this.spiritMotes.geometry.attributes['position'] as THREE.BufferAttribute;
    for (let i = 0; i < SPIRIT_MOTE_COUNT; i += 1) {
      let y = this.spiritPositions[i * 3 + 1]! + dt * 0.42;
      if (y > 16) y = 0.6;
      this.spiritPositions[i * 3 + 1] = y;
      this.spiritPositions[i * 3] =
        (this.spiritPositions[i * 3] ?? 0) + Math.sin(this.elapsedSec * 0.7 + i) * dt * 0.22;
    }
    spiritPos.needsUpdate = true;

    this.snowPoints.visible = weather === 'blizzard';
    if (this.snowPoints.visible) {
      const posAttr = this.snowPoints.geometry.attributes['position'] as THREE.BufferAttribute;
      for (let i = 0; i < SNOW_PARTICLE_COUNT; i += 1) {
        let x = this.snowPositions[i * 3]! + this.snowVelocities[i * 3]! * dt;
        let y = this.snowPositions[i * 3 + 1]! + this.snowVelocities[i * 3 + 1]! * dt;
        let z = this.snowPositions[i * 3 + 2]! + this.snowVelocities[i * 3 + 2]! * dt;
        if (y < 0) y = 44;
        if (x > 72) x -= 144;
        if (z > 72) z -= 144;
        this.snowPositions[i * 3] = x;
        this.snowPositions[i * 3 + 1] = y;
        this.snowPositions[i * 3 + 2] = z;
      }
      posAttr.needsUpdate = true;
    }

    this.rainLines.visible = weather === 'rain';
    if (this.rainLines.visible) {
      const posAttr = this.rainLines.geometry.attributes['position'] as THREE.BufferAttribute;
      for (let i = 0; i < RAIN_STREAK_COUNT; i += 1) {
        const drop = this.rainSpeeds[i]! * dt;
        let x = this.rainPositions[i * 6]! - drop * 0.12;
        let y = this.rainPositions[i * 6 + 1]! - drop;
        const z = this.rainPositions[i * 6 + 2]!;
        if (y < 0) {
          y = 40 + Math.random() * 6;
          x = (Math.random() - 0.5) * 140;
        }
        this.rainPositions[i * 6] = x;
        this.rainPositions[i * 6 + 1] = y;
        this.rainPositions[i * 6 + 3] = x - 0.22;
        this.rainPositions[i * 6 + 4] = y - 1.35;
        this.rainPositions[i * 6 + 5] = z - 0.12;
      }
      posAttr.needsUpdate = true;
    }
  }
}
