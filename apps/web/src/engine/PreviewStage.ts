import * as THREE from 'three';
import { type AgentAppearance } from '@world/shared';
import { disposeMaterial, disposeObject3D } from './dispose.js';

/**
 * Independent Three.js 3D medieval figurine turntable for CreateAgentModal (ZERO React imports).
 * Renders a sculpted medieval citizen standing on a carved sandstone & brass heraldry plinth
 * under sunlit courtyard lighting with click-drag 360-degree rotation.
 */
export class PreviewStage {
  private readonly container: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly characterPivot = new THREE.Group();
  private readonly characterRoot = new THREE.Group();
  private readonly pedestal = new THREE.Group();
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;

  private readonly matSkin = new THREE.MeshStandardMaterial({ roughness: 0.72 });
  private readonly matHair = new THREE.MeshStandardMaterial({ roughness: 0.84 });
  private readonly matOutfit = new THREE.MeshStandardMaterial({ roughness: 0.82 });
  private readonly matCloak = new THREE.MeshStandardMaterial({
    roughness: 0.86,
    side: THREE.DoubleSide,
  });
  private readonly matGold = new THREE.MeshStandardMaterial({
    color: 0xdba948,
    metalness: 0.84,
    roughness: 0.24,
  });
  private readonly matLeather = new THREE.MeshStandardMaterial({
    color: 0x3b2a1d,
    roughness: 0.88,
  });
  private readonly matEye = new THREE.MeshBasicMaterial({ color: 0x221710 });

  private accentGroup: THREE.Group | null = null;
  private rafId: number | null = null;
  private lastMs = 0;
  private elapsed = 0;
  private yaw = 0.38;
  private dragging = false;
  private lastPointerX = 0;
  private disposed = false;

  constructor(container: HTMLElement, initialAppearance: AgentAppearance) {
    this.container = container;
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(32, width / height, 0.2, 40);
    this.camera.position.set(0, 1.5, 4.45);
    this.camera.lookAt(0, 1.04, 0);

    this.hemiLight = new THREE.HemisphereLight(0xfff4de, 0x453729, 1.05);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffe1ad, 2.15);
    this.keyLight.position.set(3.0, 4.6, 3.8);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0xaec8e8, 0.95);
    this.rimLight.position.set(-3.2, 2.8, -2.6);
    this.scene.add(this.rimLight);

    this.buildPedestal();
    this.buildCharacterMesh();
    this.characterPivot.add(this.characterRoot);
    this.scene.add(this.pedestal);
    this.scene.add(this.characterPivot);

    this.applyAppearance(initialAppearance);
    this.initRenderer();
  }

  private buildPedestal(): void {
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0x6f6456,
      roughness: 0.9,
    });
    const darkStoneMat = new THREE.MeshStandardMaterial({
      color: 0x4b4238,
      roughness: 0.92,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xc99642,
      metalness: 0.72,
      roughness: 0.3,
    });
    const lower = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.24, 0.16, 12), darkStoneMat);
    lower.position.y = -0.22;
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.94, 1.04, 0.16, 12), stoneMat);
    upper.position.y = -0.08;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.94, 0.032, 8, 32), brassMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.01;
    this.pedestal.add(lower, upper, ring);
  }

  private buildCharacterMesh(): void {
    const root = this.characterRoot;

    // Tapered boots & trousers
    for (const side of [-1, 1] as const) {
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.42, 6, 10), this.matLeather);
      leg.position.set(side * 0.15, 0.32, 0);
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.28), this.matLeather);
      boot.position.set(side * 0.15, 0.06, 0.04);
      root.add(leg, boot);
    }

    // Sculpted tapered medieval tunic + flared surcoat skirt + leather belt & brass buckle
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.23, 0.68, 12), this.matOutfit);
    torso.position.y = 1.04;
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.35, 0.42, 12), this.matOutfit);
    skirt.position.y = 0.62;
    const belt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.255, 0.255, 0.095, 12),
      this.matLeather,
    );
    belt.position.y = 0.78;
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.06), this.matGold);
    buckle.position.set(0, 0.78, 0.25);
    root.add(torso, skirt, belt, buckle);

    // Draped medieval shoulder cape
    const cape = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.44, 0.96, 12, 1, true, Math.PI * 0.65, Math.PI * 0.7),
      this.matCloak,
    );
    cape.position.set(0, 0.95, -0.06);
    cape.rotation.x = 0.08;
    root.add(cape);

    // Rounded shoulders, articulated arms & hands
    for (const side of [-1, 1] as const) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.46, 6, 10), this.matOutfit);
      arm.position.set(side * 0.38, 1.02, 0);
      arm.rotation.z = side * 0.14;
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), this.matSkin);
      hand.position.set(side * 0.43, 0.71, 0.02);
      root.add(arm, hand);
    }

    // Sculpted head + sculpted hair cap + subtle eyes
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 14), this.matSkin);
    head.position.y = 1.62;
    const hairCap = new THREE.Mesh(
      new THREE.SphereGeometry(0.278, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.56),
      this.matHair,
    );
    hairCap.position.set(0, 1.65, -0.02);
    hairCap.rotation.x = -0.2;

    const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), this.matEye);
    eyeL.position.set(-0.09, 1.63, 0.235);
    const eyeR = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), this.matEye);
    eyeR.position.set(0.09, 1.63, 0.235);

    root.add(head, hairCap, eyeL, eyeR);
  }

  applyAppearance(appearance: AgentAppearance): void {
    this.matSkin.color.set(appearance.skinColor);
    this.matHair.color.set(appearance.hairColor);
    this.matOutfit.color.set(appearance.outfitColor);
    this.matCloak.color.set(appearance.cloakColor);

    if (this.accentGroup) {
      this.characterRoot.remove(this.accentGroup);
      disposeObject3D(this.accentGroup, {
        skipSharedMaterials: new Set([this.matCloak, this.matGold]),
      });
      this.accentGroup = null;
    }

    const accent = new THREE.Group();
    if (appearance.accentStyle === 'scarf') {
      const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.075, 8, 16), this.matCloak);
      scarf.rotation.x = Math.PI / 2;
      scarf.position.y = 1.38;
      const clasp = new THREE.Mesh(new THREE.OctahedronGeometry(0.06, 0), this.matGold);
      clasp.position.set(0, 1.36, 0.28);
      accent.add(scarf, clasp);
    } else if (appearance.accentStyle === 'hood') {
      const hood = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.48, 10), this.matCloak);
      hood.position.set(0, 1.9, -0.05);
      hood.rotation.x = -0.2;
      accent.add(hood);
    } else if (appearance.accentStyle === 'crown') {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.22, 0.1, 12), this.matGold);
      band.position.y = 1.88;
      accent.add(band);
      for (let i = 0; i < 5; i += 1) {
        const ang = (i / 5) * Math.PI * 2;
        const spike = new THREE.Mesh(new THREE.ConeGeometry(0.048, 0.14, 5), this.matGold);
        spike.position.set(Math.cos(ang) * 0.22, 1.98, Math.sin(ang) * 0.22);
        accent.add(spike);
      }
    } else if (appearance.accentStyle === 'feather') {
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.05, 12), this.matCloak);
      brim.position.set(0, 1.82, 0);
      const plume = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.48, 6), this.matGold);
      plume.position.set(0.22, 2.02, -0.03);
      plume.rotation.z = -0.42;
      accent.add(brim, plume);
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
    webgl.toneMappingExposure = 1.15;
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
      this.yaw += dt * 0.38;
    }
    this.characterPivot.rotation.y = this.yaw;
    this.characterRoot.position.y = Math.sin(this.elapsed * 2.1) * 0.02;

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
    disposeObject3D(this.characterRoot, {
      skipSharedMaterials: new Set([
        this.matSkin,
        this.matHair,
        this.matOutfit,
        this.matCloak,
        this.matGold,
        this.matLeather,
        this.matEye,
      ]),
    });
    disposeMaterial(this.matSkin);
    disposeMaterial(this.matHair);
    disposeMaterial(this.matOutfit);
    disposeMaterial(this.matCloak);
    disposeMaterial(this.matGold);
    disposeMaterial(this.matLeather);
    disposeMaterial(this.matEye);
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
