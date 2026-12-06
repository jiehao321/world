import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { type AgentAppearance } from '@world/shared';
import { normalizeModelToHeight } from './AssetLibrary.js';
import { disposeMaterial, disposeObject3D } from './dispose.js';

/**
 * Independent Three.js 3D Cultivator Turntable for CreateAgentModal (ZERO React imports).
 * Loads our real sculpted clothed 3D character `.glb` + real sculpted 3D `Katana.glb` hovering
 * behind their right shoulder on a carved jade formation plinth.
 */
export class PreviewStage {
  private readonly container: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly characterPivot = new THREE.Group();
  private readonly characterRoot = new THREE.Group();
  private readonly pedestal = new THREE.Group();
  private readonly flyingSword = new THREE.Group();
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly loader = new GLTFLoader();

  private readonly matJade = new THREE.MeshStandardMaterial({
    color: 0x5eead4,
    emissive: 0x14b8a6,
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });

  private currentModelUrl = '';
  private rafId: number | null = null;
  private lastMs = 0;
  private elapsed = 0;
  private yaw = 0.36;
  private dragging = false;
  private lastPointerX = 0;
  private disposed = false;

  constructor(container: HTMLElement, initialAppearance: AgentAppearance) {
    this.container = container;
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(32, width / height, 0.2, 40);
    this.camera.position.set(0, 1.48, 4.35);
    this.camera.lookAt(0, 1.0, 0);

    this.hemiLight = new THREE.HemisphereLight(0xeefaff, 0x2c3e44, 1.35);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffe8c2, 2.3);
    this.keyLight.position.set(3.2, 4.6, 3.8);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x67e8f9, 1.15);
    this.rimLight.position.set(-3.2, 2.8, -2.6);
    this.scene.add(this.rimLight);

    this.buildJadePedestal();
    this.characterPivot.add(this.characterRoot, this.flyingSword);
    this.scene.add(this.pedestal);
    this.scene.add(this.characterPivot);

    this.loadFlyingSword();
    this.applyAppearance(initialAppearance);
    this.initRenderer();
  }

  private buildJadePedestal(): void {
    const slateMat = new THREE.MeshStandardMaterial({ color: 0x243138, roughness: 0.82 });
    const marbleMat = new THREE.MeshStandardMaterial({ color: 0x45585c, roughness: 0.74 });
    const lower = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.24, 0.16, 8), slateMat);
    lower.position.y = -0.22;
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.94, 1.04, 0.16, 8), marbleMat);
    upper.position.y = -0.08;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.94, 0.032, 8, 32), this.matJade);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.01;
    this.pedestal.add(lower, upper, ring);
  }

  private loadFlyingSword(): void {
    this.loader.load(
      '/assets/models/weapons/katana.glb',
      (gltf) => {
        if (this.disposed) {
          disposeObject3D(gltf.scene);
          return;
        }
        const sword = normalizeModelToHeight(gltf.scene, 1.32, false);
        sword.traverse((o) => {
          if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
            o.material.emissive.setHex(0x22d3ee);
            o.material.emissiveIntensity = 0.5;
          }
        });
        this.flyingSword.add(sword);
        this.flyingSword.position.set(0.58, 0.72, -0.32);
        this.flyingSword.rotation.set(0.24, 0.2, -0.32);
      },
      undefined,
      () => {},
    );
  }

  applyAppearance(appearance: AgentAppearance): void {
    const urlByAccent: Record<AgentAppearance['accentStyle'], string> = {
      none: '/assets/models/chars/adventurer_m.glb',
      hood: '/assets/models/chars/mystic_f.glb',
      crown: '/assets/models/chars/elder_king.glb',
      scarf: '/assets/models/chars/adventurer_f.glb',
      feather: '/assets/models/chars/wanderer_m.glb',
    };
    const nextUrl = urlByAccent[appearance.accentStyle] ?? '/assets/models/chars/adventurer_m.glb';
    if (nextUrl === this.currentModelUrl) return;
    this.currentModelUrl = nextUrl;

    this.loader.load(
      nextUrl,
      (gltf) => {
        if (this.disposed || nextUrl !== this.currentModelUrl) {
          disposeObject3D(gltf.scene);
          return;
        }
        while (this.characterRoot.children.length > 0) {
          const prev = this.characterRoot.children[0]!;
          this.characterRoot.remove(prev);
          disposeObject3D(prev);
        }
        const norm = normalizeModelToHeight(gltf.scene, 1.88, false);
        norm.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.frustumCulled = false;
          }
        });
        // Drop arms from T-pose into natural heroic standing stance
        const dropQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -1.16);
        for (const boneName of ['UpperArm.L', 'UpperArmL', 'UpperArm.R', 'UpperArmR']) {
          const b = norm.getObjectByName(boneName);
          if (b) b.quaternion.multiply(dropQ);
        }
        this.characterRoot.add(norm);
      },
      undefined,
      () => {},
    );
  }

  private initRenderer(): void {
    let webgl: THREE.WebGLRenderer;
    try {
      webgl = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      return;
    }
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    webgl.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    webgl.setSize(width, height);
    webgl.toneMapping = THREE.ACESFilmicToneMapping;
    webgl.toneMappingExposure = 1.18;
    webgl.outputColorSpace = THREE.SRGBColorSpace;
    webgl.domElement.style.display = 'block';
    webgl.domElement.style.width = '100%';
    webgl.domElement.style.height = '100%';
    webgl.domElement.style.cursor = 'grab';
    this.container.appendChild(webgl.domElement);
    this.renderer = webgl;

    webgl.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);

    this.lastMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.animate);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.dragging = true;
    this.lastPointerX = e.clientX;
    if (this.renderer) this.renderer.domElement.style.cursor = 'grabbing';
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastPointerX;
    this.lastPointerX = e.clientX;
    this.yaw += dx * 0.014;
  };

  private readonly onPointerUp = (): void => {
    this.dragging = false;
    if (this.renderer) this.renderer.domElement.style.cursor = 'grab';
  };

  private readonly animate = (nowMs: number): void => {
    if (this.disposed || !this.renderer) return;
    this.rafId = window.requestAnimationFrame(this.animate);
    const dt = Math.min(0.06, Math.max(0.001, (nowMs - this.lastMs) / 1000));
    this.lastMs = nowMs;
    this.elapsed += dt;

    if (!this.dragging) {
      this.yaw += dt * 0.36;
    }
    this.characterPivot.rotation.y = this.yaw;
    this.characterRoot.position.y = Math.sin(this.elapsed * 2.0) * 0.018;
    this.flyingSword.position.y = 0.72 + Math.sin(this.elapsed * 2.8) * 0.07;

    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    if (this.renderer) {
      this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    }

    disposeObject3D(this.pedestal, { skipSharedMaterials: new Set([this.matJade]) });
    disposeObject3D(this.characterRoot);
    disposeObject3D(this.flyingSword);
    disposeMaterial(this.matJade);
    this.hemiLight.dispose();
    this.keyLight.dispose();
    this.rimLight.dispose();

    if (this.renderer) {
      this.renderer.dispose();
      const canvas = this.renderer.domElement;
      if (canvas.parentElement === this.container) {
        this.container.removeChild(canvas);
      }
      this.renderer = null;
    }
  }
}
