import * as THREE from 'three';
import { type AgentAppearance } from '@world/shared';
import { disposeMaterial, disposeObject3D } from './dispose.js';

/**
 * Independent Three.js 3D Xianxia Cultivator Turntable for CreateAgentModal (ZERO React imports).
 * Renders a Daoist cultivator with flowing silk robes, topknot, jade hairpin, customizable
 * bamboo wanderer hat / crown, and a hovering luminous Flying Spirit Sword (`飞剑`) on a carved jade plinth.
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

  private readonly matSkin = new THREE.MeshStandardMaterial({ roughness: 0.68 });
  private readonly matHair = new THREE.MeshStandardMaterial({ roughness: 0.55 });
  private readonly matOutfit = new THREE.MeshStandardMaterial({
    roughness: 0.7,
    side: THREE.DoubleSide,
  });
  private readonly matCloak = new THREE.MeshStandardMaterial({
    roughness: 0.74,
    side: THREE.DoubleSide,
  });
  private readonly matGold = new THREE.MeshStandardMaterial({
    color: 0xe2b44e,
    metalness: 0.85,
    roughness: 0.22,
  });
  private readonly matJade = new THREE.MeshStandardMaterial({
    color: 0x5eead4,
    emissive: 0x14b8a6,
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });
  private readonly matBlade = new THREE.MeshStandardMaterial({
    color: 0xe0f8ff,
    emissive: 0x38bdf8,
    emissiveIntensity: 1.45,
    metalness: 0.85,
    roughness: 0.14,
  });
  private readonly matBamboo = new THREE.MeshStandardMaterial({
    color: 0xc2a168,
    roughness: 0.82,
    side: THREE.DoubleSide,
  });
  private readonly matBoot = new THREE.MeshStandardMaterial({ color: 0x1e262e, roughness: 0.85 });

  private accentGroup: THREE.Group | null = null;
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
    this.camera.position.set(0, 1.48, 4.4);
    this.camera.lookAt(0, 1.05, 0);

    this.hemiLight = new THREE.HemisphereLight(0xdff7ff, 0x26353a, 1.15);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffe5b8, 2.2);
    this.keyLight.position.set(3.2, 4.6, 3.8);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x67e8f9, 1.1);
    this.rimLight.position.set(-3.2, 2.8, -2.6);
    this.scene.add(this.rimLight);

    this.buildJadePedestal();
    this.buildCultivatorMesh();
    this.buildHoveringSword();
    this.characterPivot.add(this.characterRoot, this.flyingSword);
    this.scene.add(this.pedestal);
    this.scene.add(this.characterPivot);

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

  private buildCultivatorMesh(): void {
    const root = this.characterRoot;

    // Boots
    for (const side of [-1, 1] as const) {
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.42, 6, 10), this.matBoot);
      leg.position.set(side * 0.14, 0.3, 0);
      root.add(leg);
    }

    // Flowing Daoist silk robe & wide sleeves
    const robeSkirt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.21, 0.38, 0.84, 14, 1, true),
      this.matOutfit,
    );
    robeSkirt.position.y = 0.46;
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.21, 0.66, 12), this.matOutfit);
    torso.position.y = 1.12;
    const sash = new THREE.Mesh(new THREE.CylinderGeometry(0.235, 0.235, 0.095, 12), this.matGold);
    sash.position.y = 0.85;
    const pendant = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.16, 6), this.matJade);
    pendant.position.set(0.16, 0.72, 0.19);
    root.add(robeSkirt, torso, sash, pendant);

    // Draped back silk cloak
    const cape = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.44, 1.06, 12, 1, true, Math.PI * 0.65, Math.PI * 0.7),
      this.matCloak,
    );
    cape.position.set(0, 0.96, -0.06);
    cape.rotation.x = 0.08;
    root.add(cape);

    for (const side of [-1, 1] as const) {
      const sleeve = new THREE.Mesh(
        new THREE.CylinderGeometry(0.075, 0.145, 0.56, 10),
        this.matOutfit,
      );
      sleeve.position.set(side * 0.35, 1.06, 0);
      sleeve.rotation.z = side * 0.18;
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.072, 10, 8), this.matSkin);
      hand.position.set(side * 0.4, 0.76, 0.02);
      root.add(sleeve, hand);
    }

    // Sculpted head + Daoist topknot + jade hairpin + flowing back hair
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 16, 14), this.matSkin);
    head.position.y = 1.66;
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.224, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.58),
      this.matHair,
    );
    hair.position.set(0, 1.69, -0.015);
    hair.rotation.x = -0.18;
    const topknot = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), this.matHair);
    topknot.position.set(0, 1.91, -0.02);
    const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.34, 8), this.matJade);
    pin.rotation.z = Math.PI / 2;
    pin.position.set(0, 1.91, -0.02);
    const backHair = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.56, 8), this.matHair);
    backHair.rotation.x = Math.PI + 0.14;
    backHair.position.set(0, 1.46, -0.18);
    root.add(head, hair, topknot, pin, backHair);
  }

  private buildHoveringSword(): void {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.065, 1.08, 0.022), this.matBlade);
    blade.position.y = 0.25;
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.05, 0.05), this.matGold);
    guard.position.y = -0.28;
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.24, 8), this.matBoot);
    grip.position.y = -0.42;
    this.flyingSword.add(blade, guard, grip);
    this.flyingSword.position.set(0.62, 1.42, -0.35);
    this.flyingSword.rotation.set(0.28, 0.15, -0.34);
  }

  applyAppearance(appearance: AgentAppearance): void {
    this.matSkin.color.set(appearance.skinColor);
    this.matHair.color.set(appearance.hairColor);
    this.matOutfit.color.set(appearance.outfitColor);
    this.matCloak.color.set(appearance.cloakColor);

    if (this.accentGroup) {
      this.characterRoot.remove(this.accentGroup);
      disposeObject3D(this.accentGroup, {
        skipSharedMaterials: new Set([this.matCloak, this.matGold, this.matBamboo]),
      });
      this.accentGroup = null;
    }

    const accent = new THREE.Group();
    if (appearance.accentStyle === 'hood') {
      const hat = new THREE.Mesh(new THREE.ConeGeometry(0.56, 0.22, 16, 1, true), this.matBamboo);
      hat.position.set(0, 1.92, 0);
      accent.add(hat);
    } else if (appearance.accentStyle === 'crown') {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.14, 8), this.matGold);
      band.position.set(0, 1.93, -0.02);
      accent.add(band);
    } else if (appearance.accentStyle === 'scarf') {
      const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.06, 8, 16), this.matCloak);
      scarf.rotation.x = Math.PI / 2;
      scarf.position.y = 1.44;
      accent.add(scarf);
    } else if (appearance.accentStyle === 'feather') {
      const plume = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.42, 6), this.matGold);
      plume.position.set(0.14, 2.04, -0.04);
      plume.rotation.z = -0.38;
      accent.add(plume);
    }
    this.accentGroup = accent;
    this.characterRoot.add(accent);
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
    this.characterRoot.position.y = Math.sin(this.elapsed * 2.0) * 0.02;
    this.flyingSword.position.y = 1.42 + Math.sin(this.elapsed * 2.8) * 0.08;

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

    disposeObject3D(this.pedestal);
    disposeObject3D(this.flyingSword, {
      skipSharedMaterials: new Set([this.matBlade, this.matGold, this.matBoot]),
    });
    disposeObject3D(this.characterRoot, {
      skipSharedMaterials: new Set([
        this.matSkin,
        this.matHair,
        this.matOutfit,
        this.matCloak,
        this.matGold,
        this.matJade,
        this.matBamboo,
        this.matBoot,
      ]),
    });
    disposeMaterial(this.matSkin);
    disposeMaterial(this.matHair);
    disposeMaterial(this.matOutfit);
    disposeMaterial(this.matCloak);
    disposeMaterial(this.matGold);
    disposeMaterial(this.matJade);
    disposeMaterial(this.matBlade);
    disposeMaterial(this.matBamboo);
    disposeMaterial(this.matBoot);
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
