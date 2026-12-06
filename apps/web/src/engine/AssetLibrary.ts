import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { disposeObject3D } from './dispose.js';

export type PbrSetKey = 'moss' | 'cliff' | 'flagstone' | 'wood' | 'roof' | 'plaster';

export interface PbrTextureSet {
  readonly map: THREE.Texture;
  readonly normalMap: THREE.Texture | null;
  readonly roughnessMap: THREE.Texture | null;
}

export interface LoadedGltfAsset {
  readonly scene: THREE.Group;
  readonly animations: readonly THREE.AnimationClip[];
}

export interface RockMeshTemplate {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
}

export interface XianxiaAssetCallbacks {
  onTexturesReady?: (sets: Record<PbrSetKey, PbrTextureSet>) => void;
  onHdriReady?: (envMap: THREE.Texture | null, backgroundTex: THREE.Texture) => void;
  onCultivatorRigReady?: (rig: LoadedGltfAsset) => void;
  onCraneModelReady?: (crane: LoadedGltfAsset) => void;
  onMossyRocksReady?: (rocks: readonly RockMeshTemplate[]) => void;
}

const PBR_KEYS: readonly PbrSetKey[] = ['moss', 'cliff', 'flagstone', 'wood', 'roof', 'plaster'];

const PBR_REPEAT: Record<PbrSetKey, [number, number]> = {
  moss: [18, 18],
  cliff: [12, 12],
  flagstone: [24, 24],
  wood: [2, 2],
  roof: [3, 3],
  plaster: [2, 2],
};

/**
 * Self-hosted CC0 PBR Asset Library for the Xianxia 3D Open World (ZERO React imports).
 * Loads real Poly Haven 1K HDRI, photographed PBR Albedo+Normal+Roughness maps,
 * Mixamo skeletal humanoid rig, animated white Immortal Crane, and photogrammetry mossy rocks.
 * Automatically scales texture sampling down cleanly on software WebGL (SwiftShader) while
 * delivering full hardware-GPU IBL, normal mapping, and anisotropic filtering.
 */
export class AssetLibrary {
  private readonly textureLoader = new THREE.TextureLoader();
  private readonly gltfLoader = new GLTFLoader();
  private readonly rgbeLoader = new RGBELoader();

  private readonly trackedTextures = new Set<THREE.Texture>();
  private readonly trackedRenderTargets = new Set<THREE.WebGLRenderTarget>();
  private readonly loadedScenes: THREE.Group[] = [];

  private pbrSets: Record<PbrSetKey, PbrTextureSet> | null = null;
  private envMap: THREE.Texture | null = null;
  private skyBackgroundTex: THREE.Texture | null = null;
  private cultivatorRig: LoadedGltfAsset | null = null;
  private craneModel: LoadedGltfAsset | null = null;
  private mossyRocks: RockMeshTemplate[] | null = null;

  private disposed = false;

  getPbrSets(): Record<PbrSetKey, PbrTextureSet> | null {
    return this.pbrSets;
  }

  getCultivatorRig(): LoadedGltfAsset | null {
    return this.cultivatorRig;
  }

  getCraneModel(): LoadedGltfAsset | null {
    return this.craneModel;
  }

  getMossyRocks(): readonly RockMeshTemplate[] | null {
    return this.mossyRocks;
  }

  getEnvMap(): THREE.Texture | null {
    return this.envMap;
  }

  getSkyBackgroundTex(): THREE.Texture | null {
    return this.skyBackgroundTex;
  }

  /**
   * Starts asynchronous non-blocking loads for all real PBR assets.
   * Each callback fires as soon as its asset category finishes loading.
   */
  loadAll(
    renderer: THREE.WebGLRenderer,
    softwareMode: boolean,
    callbacks: XianxiaAssetCallbacks,
  ): void {
    const anisotropy = softwareMode ? 1 : Math.min(4, renderer.capabilities.getMaxAnisotropy());

    // 1. Load 6 photographed CC0 PBR texture sets immediately (synchronous handle creation, async GPU upload)
    const sets = {} as Record<PbrSetKey, PbrTextureSet>;
    for (const key of PBR_KEYS) {
      const [repX, repY] = PBR_REPEAT[key];
      const map = this.loadRepeatingTexture(
        `/assets/textures/${key}/diff.jpg`,
        THREE.SRGBColorSpace,
        repX,
        repY,
        anisotropy,
      );
      const normalMap = softwareMode
        ? null
        : this.loadRepeatingTexture(
            `/assets/textures/${key}/nor.jpg`,
            THREE.NoColorSpace,
            repX,
            repY,
            anisotropy,
          );
      const roughnessMap = softwareMode
        ? null
        : this.loadRepeatingTexture(
            `/assets/textures/${key}/rough.jpg`,
            THREE.NoColorSpace,
            repX,
            repY,
            anisotropy,
          );
      sets[key] = { map, normalMap, roughnessMap };
    }
    this.pbrSets = sets;
    callbacks.onTexturesReady?.(sets);

    // 2. Load 1K Sky HDRI for genuine PMREM IBL reflections (hardware GPU) & realistic skybox
    this.rgbeLoader.load(
      '/assets/hdri/xianxia_sky_1k.hdr',
      (hdrTex) => {
        if (this.disposed) {
          hdrTex.dispose();
          return;
        }
        hdrTex.mapping = THREE.EquirectangularReflectionMapping;
        this.trackedTextures.add(hdrTex);
        this.skyBackgroundTex = hdrTex;

        if (softwareMode) {
          // Software WebGL (SwiftShader): keep real HDRI sky backdrop while skipping heavy CPU PMREM prefilter
          callbacks.onHdriReady?.(null, hdrTex);
          return;
        }

        const pmrem = new THREE.PMREMGenerator(renderer);
        pmrem.compileEquirectangularShader();
        const rt = pmrem.fromEquirectangular(hdrTex);
        pmrem.dispose();

        if (this.disposed) {
          rt.dispose();
          return;
        }
        this.trackedRenderTargets.add(rt);
        this.envMap = rt.texture;
        callbacks.onHdriReady?.(rt.texture, hdrTex);
      },
      undefined,
      () => {
        // Graceful silence if request cancelled during route/tab teardown
      },
    );

    // 3. Load 3D Models (on software WebGL, yield 500ms so HUD & initial terrain paint instantaneously)
    const startModelLoads = (): void => {
      if (this.disposed) return;

      // Mixamo skeletal humanoid rig (`cultivator_rig.glb`)
      this.loadGltf('/assets/models/cultivator_rig.glb', (gltf) => {
        const rig: LoadedGltfAsset = {
          scene: gltf.scene,
          animations: gltf.animations,
        };
        this.cultivatorRig = rig;
        callbacks.onCultivatorRigReady?.(rig);
      });

      // Animated white Immortal Crane (`immortal_crane.glb`)
      this.loadGltf('/assets/models/immortal_crane.glb', (gltf) => {
        const crane: LoadedGltfAsset = {
          scene: gltf.scene,
          animations: gltf.animations,
        };
        this.craneModel = crane;
        callbacks.onCraneModelReady?.(crane);
      });

      // Photogrammetry mossy rocks (`rock_moss_set_01.gltf`)
      this.loadGltf('/assets/models/mossy_rocks/rock_moss_set_01.gltf', (gltf) => {
        const rocks: RockMeshTemplate[] = [];
        gltf.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
            const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
            if (mat) {
              if (mat instanceof THREE.MeshStandardMaterial) {
                mat.roughness = Math.max(0.75, mat.roughness);
                if (softwareMode) {
                  mat.normalMap = null;
                  mat.roughnessMap = null;
                  mat.needsUpdate = true;
                }
              }
              rocks.push({ geometry: obj.geometry, material: mat });
            }
          }
        });
        if (rocks.length > 0) {
          this.mossyRocks = rocks;
          callbacks.onMossyRocksReady?.(rocks);
        }
      });
    };

    if (softwareMode) {
      window.setTimeout(startModelLoads, 1200);
    } else {
      startModelLoads();
    }
  }

  /**
   * Creates a freshly configured texture clone with custom UV repeat while sharing the GPU image.
   */
  cloneTextureWithRepeat(
    src: THREE.Texture | null,
    repeatX: number,
    repeatY: number,
  ): THREE.Texture | null {
    if (!src) return null;
    const cloned = src.clone();
    cloned.wrapS = THREE.RepeatWrapping;
    cloned.wrapT = THREE.RepeatWrapping;
    cloned.repeat.set(repeatX, repeatY);
    cloned.needsUpdate = true;
    this.trackedTextures.add(cloned);
    return cloned;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const scene of this.loadedScenes) {
      disposeObject3D(scene);
    }
    this.loadedScenes.length = 0;

    for (const rt of this.trackedRenderTargets) {
      rt.dispose();
    }
    this.trackedRenderTargets.clear();

    for (const tex of this.trackedTextures) {
      tex.dispose();
    }
    this.trackedTextures.clear();

    this.pbrSets = null;
    this.envMap = null;
    this.skyBackgroundTex = null;
    this.cultivatorRig = null;
    this.craneModel = null;
    this.mossyRocks = null;
  }

  private loadRepeatingTexture(
    url: string,
    colorSpace: THREE.ColorSpace,
    repeatX: number,
    repeatY: number,
    anisotropy: number,
  ): THREE.Texture {
    const tex = this.textureLoader.load(
      url,
      () => {
        if (this.disposed) {
          tex.dispose();
        }
      },
      undefined,
      () => {
        // Ignore transient network abort on dispose
      },
    );
    tex.colorSpace = colorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = anisotropy;
    this.trackedTextures.add(tex);
    return tex;
  }

  private loadGltf(url: string, onLoaded: (gltf: GLTF) => void): void {
    this.gltfLoader.load(
      url,
      (gltf) => {
        if (this.disposed) {
          disposeObject3D(gltf.scene);
          return;
        }
        this.loadedScenes.push(gltf.scene);
        onLoaded(gltf);
      },
      undefined,
      () => {
        // Graceful fallback if model cannot load
      },
    );
  }
}
