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
  sky: THREE.Color;
  fog: THREE.Color;
  fogDensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  starOpacity: number;
}

const ATMOSPHERE_BY_PHASE: Record<DayPhase, AtmospherePreset> = {
  dawn: {
    sky: new THREE.Color(0x3a2d46),
    fog: new THREE.Color(0x70515e),
    fogDensity: 0.0055,
    hemiSky: new THREE.Color(0xffb88c),
    hemiGround: new THREE.Color(0x342c3b),
    hemiIntensity: 0.78,
    sunColor: new THREE.Color(0xffaa66),
    sunIntensity: 1.55,
    starOpacity: 0.22,
  },
  day: {
    sky: new THREE.Color(0x6ba5cc),
    fog: new THREE.Color(0x8bbad4),
    fogDensity: 0.0036,
    hemiSky: new THREE.Color(0xdaf0ff),
    hemiGround: new THREE.Color(0x4a5b44),
    hemiIntensity: 0.92,
    sunColor: new THREE.Color(0xfff4dd),
    sunIntensity: 1.95,
    starOpacity: 0,
  },
  dusk: {
    sky: new THREE.Color(0x31263c),
    fog: new THREE.Color(0x884f44),
    fogDensity: 0.0058,
    hemiSky: new THREE.Color(0xff9466),
    hemiGround: new THREE.Color(0x2d2431),
    hemiIntensity: 0.72,
    sunColor: new THREE.Color(0xff7a42),
    sunIntensity: 1.45,
    starOpacity: 0.35,
  },
  night: {
    sky: new THREE.Color(0x0c1424),
    fog: new THREE.Color(0x111b2e),
    fogDensity: 0.0068,
    hemiSky: new THREE.Color(0x496699),
    hemiGround: new THREE.Color(0x121926),
    hemiIntensity: 0.56,
    sunColor: new THREE.Color(0x9ec5ff),
    sunIntensity: 0.78,
    starOpacity: 0.9,
  },
};

const BLIZZARD_FOG_COLOR = new THREE.Color(0xaec4d9);
const RAIN_FOG_COLOR = new THREE.Color(0x3f5368);
const SNOW_PARTICLE_COUNT = 1400;
const RAIN_STREAK_COUNT = 700;
const STAR_COUNT = 360;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Independent 60fps Three.js wilderness renderer (ZERO React imports).
 * Manages WebGLRenderer, OrbitControls + WASD + fly-to + follow mode, dynamic Day/Night & Weather
 * particles, TerrainMesh, StructureRenderer, AgentRenderer, InputPicker, and strict `.dispose()`.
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

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;
  private readonly skyColor = new THREE.Color(0x6ba5cc);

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
    hour: 9,
    phase: 'day',
    weather: 'clear',
    ambientTemp: 18,
  };

  private readonly pressedKeys = new Set<string>();
  private flyAnim: FlyToAnimation | null = null;
  private followAgentId: string | null = null;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private disposed = false;

  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpPan = new THREE.Vector3();
  private readonly tmpFollowPos = new THREE.Vector3();
  private readonly tmpFollowTarget = new THREE.Vector3();
  private readonly tmpFollowDelta = new THREE.Vector3();
  private readonly tmpTargetSky = new THREE.Color();
  private readonly tmpTargetFog = new THREE.Color();

  constructor(container: HTMLElement, callbacks: WorldSceneCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = this.skyColor;
    this.fog = new THREE.FogExp2(0x8bbad4, 0.0036);
    this.scene.fog = this.fog;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(46, width / height, 0.5, 420);
    this.camera.position.set(-22, 34, 42);

    this.hemiLight = new THREE.HemisphereLight(0xdaf0ff, 0x4a5b44, 0.92);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff4dd, 1.9);
    this.sunLight.position.set(42, 65, 28);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 220;
    this.sunLight.shadow.camera.left = -74;
    this.sunLight.shadow.camera.right = 74;
    this.sunLight.shadow.camera.top = 74;
    this.sunLight.shadow.camera.bottom = -74;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    // Night starfield
    const starPositions = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i += 1) {
      const theta = (i * 2.3999632) % (Math.PI * 2);
      const phi = Math.acos(0.18 + ((i * 0.6180339) % 0.78));
      const r = 185;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi) + 12;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xe6f0ff,
      size: 1.5,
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
      this.snowPositions[i * 3] = (Math.random() - 0.5) * 140;
      this.snowPositions[i * 3 + 1] = Math.random() * 44;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 140;
      this.snowVelocities[i * 3] = 8 + Math.random() * 5;
      this.snowVelocities[i * 3 + 1] = -(7 + Math.random() * 4.5);
      this.snowVelocities[i * 3 + 2] = 3 + Math.random() * 4;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    this.snowMat = new THREE.PointsMaterial({
      color: 0xf1f7ff,
      size: 0.52,
      transparent: true,
      opacity: 0.88,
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
      const rx = (Math.random() - 0.5) * 135;
      const ry = Math.random() * 42;
      const rz = (Math.random() - 0.5) * 135;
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
      color: 0x93c5fd,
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
    webgl.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    webgl.setSize(width, height);
    webgl.shadowMap.enabled = true;
    webgl.shadowMap.type = THREE.PCFSoftShadowMap;
    webgl.toneMapping = THREE.ACESFilmicToneMapping;
    webgl.toneMappingExposure = 1.08;
    webgl.outputColorSpace = THREE.SRGBColorSpace;
    webgl.domElement.style.display = 'block';
    webgl.domElement.style.width = '100%';
    webgl.domElement.style.height = '100%';

    this.container.appendChild(webgl.domElement);
    this.renderer = webgl;

    const controls = new OrbitControls(this.camera, webgl.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minPolarAngle = 0.22;
    controls.maxPolarAngle = 1.38;
    controls.minDistance = 11;
    controls.maxDistance = 118;
    controls.target.set(-14, 0.5, 0);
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
    this.rafId = window.requestAnimationFrame(this.animate);
  }

  applyWorldInit(payload: WorldInitPayload, state: WorldState): void {
    this.currentWorldTime = { ...payload.worldTime };
    if (!this.renderer) return;
    this.terrainMesh.build(payload.terrain, state.resources.values());

    const samplerFn = (x: number, z: number): number => this.terrainMesh.sampleHeight(x, z);
    this.structureRenderer.setHeightSampler(samplerFn);
    this.agentRenderer.setHeightSampler(samplerFn);

    this.structureRenderer.syncStructures(state.structures, state.tribes);
    this.structureRenderer.syncLootBags(state.lootBags);
    this.structureRenderer.syncCaravans(state.caravans);
    this.agentRenderer.syncAgents(state.agents, state.tribes, state.speeches);
  }

  applyWorldTick(payload: WorldTickPayload, state: WorldState): void {
    this.currentWorldTime = { ...payload.worldTime };
    if (!this.renderer) return;

    if (payload.resourcesDelta.length > 0) {
      this.terrainMesh.updateResourceAmounts(payload.resourcesDelta);
    }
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

  flyTo(x: number, z: number, distance = 26): void {
    if (!this.controls) return;
    this.followAgentId = null;

    const clampedX = Math.max(-WORLD_HALF_EXTENT + 4, Math.min(WORLD_HALF_EXTENT - 4, x));
    const clampedZ = Math.max(-WORLD_HALF_EXTENT + 4, Math.min(WORLD_HALF_EXTENT - 4, z));
    const groundY = this.terrainMesh.sampleHeight(clampedX, clampedZ);
    const endTarget = new THREE.Vector3(clampedX, groundY + 0.6, clampedZ);

    const offset = this.camera.position.clone().sub(this.controls.target);
    if (offset.lengthSq() < 1) {
      offset.set(0, 22, 24);
    }
    offset.normalize().multiplyScalar(Math.max(14, Math.min(85, distance)));
    if (offset.y < 10) {
      offset.y = Math.max(12, distance * 0.58);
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
    this.flyAnim = {
      startTarget: this.controls.target.clone(),
      endTarget: new THREE.Vector3(-12, 0.5, 0),
      startPos: this.camera.position.clone(),
      endPos: new THREE.Vector3(-24, 36, 44),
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

    this.sunLight.dispose();
    this.hemiLight.dispose();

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
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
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
    this.rafId = window.requestAnimationFrame(this.animate);

    const dt = Math.min(0.08, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    this.updateAtmosphere(dt);
    this.updateWeatherParticles(dt, this.currentWorldTime.weather);
    this.terrainMesh.update(dt);
    this.structureRenderer.update(dt, this.camera);
    this.agentRenderer.update(dt, this.camera);
    this.updateCameraMotion(dt);

    this.controls?.update();
    this.renderer.render(this.scene, this.camera);
  };

  private updateCameraMotion(dt: number): void {
    if (!this.controls) return;

    // 1. Smooth fly-to interpolation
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

    // 2. Follow selected agent smooth third-person tracking (zero per-frame allocations)
    if (this.followAgentId) {
      const pos = this.agentRenderer.getAgentWorldPosition(this.followAgentId, this.tmpFollowPos);
      if (pos) {
        this.tmpFollowTarget.set(pos.x, pos.y + 1.0, pos.z);
        this.tmpFollowDelta.subVectors(this.tmpFollowTarget, this.controls.target);
        const step = Math.min(1, dt * 6.5);
        this.controls.target.addScaledVector(this.tmpFollowDelta, step);
        this.camera.position.addScaledVector(this.tmpFollowDelta, step);
      }
    }

    // 3. WASD / Arrow panning relative to camera yaw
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

    this.tmpTargetSky.copy(preset.sky);
    this.tmpTargetFog.copy(preset.fog);
    let targetFogDensity = preset.fogDensity;
    let targetSunIntensity = preset.sunIntensity;

    if (weather === 'blizzard') {
      this.tmpTargetSky.lerp(BLIZZARD_FOG_COLOR, 0.58);
      this.tmpTargetFog.lerp(BLIZZARD_FOG_COLOR, 0.7);
      targetFogDensity = 0.0115;
      targetSunIntensity *= 0.62;
    } else if (weather === 'rain') {
      this.tmpTargetSky.lerp(RAIN_FOG_COLOR, 0.5);
      this.tmpTargetFog.lerp(RAIN_FOG_COLOR, 0.55);
      targetFogDensity = Math.max(targetFogDensity, 0.0072);
      targetSunIntensity *= 0.72;
    } else if (weather === 'cloudy') {
      targetFogDensity *= 1.15;
      targetSunIntensity *= 0.85;
    }

    this.skyColor.lerp(this.tmpTargetSky, lerpSpeed);
    this.fog.color.lerp(this.tmpTargetFog, lerpSpeed);
    this.fog.density += (targetFogDensity - this.fog.density) * lerpSpeed;

    this.hemiLight.color.lerp(preset.hemiSky, lerpSpeed);
    this.hemiLight.groundColor.lerp(preset.hemiGround, lerpSpeed);
    this.hemiLight.intensity += (preset.hemiIntensity - this.hemiLight.intensity) * lerpSpeed;

    this.sunLight.color.lerp(preset.sunColor, lerpSpeed);
    this.sunLight.intensity += (targetSunIntensity - this.sunLight.intensity) * lerpSpeed;

    const targetStarOpacity = weather === 'blizzard' || weather === 'rain' ? 0 : preset.starOpacity;
    this.starMat.opacity += (targetStarOpacity - this.starMat.opacity) * lerpSpeed;
    this.starPoints.visible = this.starMat.opacity > 0.02;

    // Solar / lunar arc based on game hour [0..24)
    const hour = this.currentWorldTime.hour;
    const isNight = hour < 5.5 || hour >= 20.0;
    const angle = isNight
      ? ((hour >= 20 ? hour - 20 : hour + 4) / 9.5) * Math.PI
      : ((hour - 5.5) / 14.5) * Math.PI;
    const radius = 84;
    const sx = Math.cos(angle) * radius;
    const sy = Math.max(22, Math.sin(angle) * radius);
    const sz = isNight ? -32 : 28;
    this.sunLight.position.set(sx, sy, sz);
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
          if (y < -1) y = 42;
          if (x > 70) x -= 140;
          if (z > 70) z -= 140;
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
            y0 = 40 + Math.random() * 6;
            x0 = (Math.random() - 0.5) * 135;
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
