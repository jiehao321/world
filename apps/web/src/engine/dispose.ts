import * as THREE from 'three';

export function disposeMaterial(material: THREE.Material | THREE.Material[]): void {
  const list = Array.isArray(material) ? material : [material];
  for (const mat of list) {
    if ('map' in mat && mat.map instanceof THREE.Texture) {
      mat.map.dispose();
    }
    if ('alphaMap' in mat && mat.alphaMap instanceof THREE.Texture) {
      mat.alphaMap.dispose();
    }
    if ('emissiveMap' in mat && mat.emissiveMap instanceof THREE.Texture) {
      mat.emissiveMap.dispose();
    }
    mat.dispose();
  }
}

export function disableRaycast(obj: THREE.Object3D): void {
  obj.raycast = () => {};
}

export function disposeObject3D(
  root: THREE.Object3D,
  options: {
    skipSharedGeometries?: ReadonlySet<THREE.BufferGeometry>;
    skipSharedMaterials?: ReadonlySet<THREE.Material>;
  } = {},
): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Light) {
      obj.dispose();
      return;
    }

    // NOTE: THREE.Sprite shares a global internal unit-quad BufferGeometry across all sprites;
    // dispose only its material & texture, never sprite.geometry.
    if (obj instanceof THREE.Sprite) {
      if (obj.material && !options.skipSharedMaterials?.has(obj.material)) {
        disposeMaterial(obj.material);
      }
      return;
    }

    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.InstancedMesh ||
      obj instanceof THREE.Line ||
      obj instanceof THREE.Points
    ) {
      if (obj instanceof THREE.InstancedMesh) {
        obj.dispose();
      }
      if ('geometry' in obj && obj.geometry instanceof THREE.BufferGeometry) {
        if (!options.skipSharedGeometries?.has(obj.geometry)) {
          obj.geometry.dispose();
        }
      }
      if ('material' in obj && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!options.skipSharedMaterials?.has(mat)) {
            disposeMaterial(mat);
          }
        }
      }
    }
  });
}
