import * as THREE from 'three';
import {
  RESOURCE_KINDS,
  type BiomeType,
  type ResourceKind,
  type ResourceNode,
  type TerrainSummary,
} from '@world/shared';
import { disposeMaterial } from './dispose.js';
import {
  buildTerrainHeightSampler,
  fordTileKey,
  sampleTerrainHeight,
  type TerrainHeightSampler,
} from './terrainMath.js';

interface ResourcePartBatch {
  mesh: THREE.InstancedMesh;
  localOffsetY: number;
  baseScale: number;
  spinSpeed?: number;
}

interface ResourceKindGroup {
  kind: ResourceKind;
  ids: string[];
  idToIndex: Map<string, number>;
  nodes: ResourceNode[];
  batches: ResourcePartBatch[];
}

const BIOME_PALETTE: Record<BiomeType, readonly [number, number, number]> = {
  meadow: [0x6e9453, 0x7aa058, 0x64894c],
  forest: [0x3c6340, 0x446d46, 0x35583a],
  rockland: [0x6e7378, 0x7b7f82, 0x62676d],
  river: [0x2a4d5c, 0x244554, 0x2e5361],
  highland: [0x8b959e, 0x9ca6b0, 0x7d8892],
};

const FORD_COLOR = 0xb9a37b;
const WATER_LEVEL_Y = -0.22;

function deterministicHash(a: number, b: number, seed: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Renders the stylized Low-Poly faceted terrain, river water plane, continental rim skirt,
 * and `THREE.InstancedMesh` batches for all 8 wilderness resource kinds.
 */
export class TerrainMesh {
  readonly group = new THREE.Group();

  private sampler: TerrainHeightSampler | null = null;
  private terrainMesh: THREE.Mesh | null = null;
  private skirtMesh: THREE.Mesh | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private waterMaterial: THREE.MeshStandardMaterial | null = null;
  private resourceGroups = new Map<ResourceKind, ResourceKindGroup>();
  private resourceLookup = new Map<string, { kind: ResourceKind; index: number }>();

  private readonly dummy = new THREE.Object3D();
  private elapsed = 0;

  constructor() {
    this.group.name = 'TerrainRoot';
  }

  getSampler(): TerrainHeightSampler | null {
    return this.sampler;
  }

  sampleHeight(x: number, z: number): number {
    return sampleTerrainHeight(this.sampler, x, z);
  }

  build(terrain: TerrainSummary, resources: Iterable<ResourceNode>): void {
    this.clear();
    this.sampler = buildTerrainHeightSampler(terrain);
    this.buildTerrainSurface(terrain, this.sampler);
    this.buildContinentSkirt(terrain, this.sampler);
    this.buildWaterPlane(terrain);
    this.buildResources(resources);
  }

  updateResourceAmounts(deltas: ReadonlyArray<{ id: string; amount: number }>): void {
    for (const delta of deltas) {
      const ref = this.resourceLookup.get(delta.id);
      if (!ref) continue;
      const group = this.resourceGroups.get(ref.kind);
      if (!group) continue;
      const node = group.nodes[ref.index];
      if (!node) continue;
      node.amount = delta.amount;
      this.writeResourceInstanceMatrix(group, ref.index);
    }
  }

  update(dt: number): void {
    this.elapsed += dt;
    if (this.waterMesh && this.waterMaterial) {
      this.waterMesh.position.y = WATER_LEVEL_Y + Math.sin(this.elapsed * 1.4) * 0.025;
      this.waterMaterial.roughness = 0.16 + Math.sin(this.elapsed * 0.9) * 0.04;
    }

    // Gentle idle motion for wild_game herds and glistening precious veins
    const gameGroup = this.resourceGroups.get('wild_game');
    if (gameGroup) {
      for (let i = 0; i < gameGroup.nodes.length; i += 1) {
        const node = gameGroup.nodes[i];
        if (!node || node.amount <= 0) continue;
        this.writeResourceInstanceMatrix(gameGroup, i, this.elapsed);
      }
    }
  }

  dispose(): void {
    this.clear();
  }

  private clear(): void {
    if (this.terrainMesh) {
      this.terrainMesh.geometry.dispose();
      disposeMaterial(this.terrainMesh.material);
      this.group.remove(this.terrainMesh);
      this.terrainMesh = null;
    }
    if (this.skirtMesh) {
      this.skirtMesh.geometry.dispose();
      disposeMaterial(this.skirtMesh.material);
      this.group.remove(this.skirtMesh);
      this.skirtMesh = null;
    }
    if (this.waterMesh) {
      this.waterMesh.geometry.dispose();
      disposeMaterial(this.waterMesh.material);
      this.group.remove(this.waterMesh);
      this.waterMesh = null;
      this.waterMaterial = null;
    }
    for (const rGroup of this.resourceGroups.values()) {
      for (const batch of rGroup.batches) {
        batch.mesh.dispose();
        batch.mesh.geometry.dispose();
        disposeMaterial(batch.mesh.material);
        this.group.remove(batch.mesh);
      }
    }
    this.resourceGroups.clear();
    this.resourceLookup.clear();
    this.sampler = null;
  }

  private buildTerrainSurface(terrain: TerrainSummary, sampler: TerrainHeightSampler): void {
    const { gridSize, tileSize, biomes, seed } = terrain;
    const half = sampler.halfExtent;
    const stride = gridSize + 1;
    const tileCount = gridSize * gridSize;
    const positions = new Float32Array(tileCount * 6 * 3);
    const colors = new Float32Array(tileCount * 6 * 3);
    const color = new THREE.Color();

    let pOffset = 0;
    let cOffset = 0;

    for (let gz = 0; gz < gridSize; gz += 1) {
      for (let gx = 0; gx < gridSize; gx += 1) {
        const x0 = gx * tileSize - half;
        const x1 = (gx + 1) * tileSize - half;
        const z0 = gz * tileSize - half;
        const z1 = (gz + 1) * tileSize - half;

        const h00 = sampler.vertexHeights[gz * stride + gx] ?? 0;
        const h10 = sampler.vertexHeights[gz * stride + (gx + 1)] ?? 0;
        const h01 = sampler.vertexHeights[(gz + 1) * stride + gx] ?? 0;
        const h11 = sampler.vertexHeights[(gz + 1) * stride + (gx + 1)] ?? 0;

        const tileIdx = gz * gridSize + gx;
        const biome: BiomeType = biomes[tileIdx] ?? 'meadow';
        const isFord = sampler.fordKeySet.has(fordTileKey(gx, gz));

        const hRand = deterministicHash(gx, gz, seed);
        if (isFord) {
          color.setHex(FORD_COLOR);
        } else {
          const palette = BIOME_PALETTE[biome];
          const pickIdx = Math.min(palette.length - 1, Math.floor(hRand * palette.length));
          color.setHex(palette[pickIdx] ?? palette[0]!);
        }

        // Subtle altitude brightness & snow-dusted highland peaks
        const avgH = (h00 + h10 + h01 + h11) * 0.25;
        if (biome === 'highland' && avgH > 2.35) {
          color.lerp(new THREE.Color(0xcfd8e3), Math.min(0.65, (avgH - 2.35) * 0.55));
        } else {
          color.offsetHSL(0, 0, (hRand - 0.5) * 0.045);
        }

        // Two counter-clockwise triangles forming a crisp faceted quad
        // Tri 1: (x0, h00, z0), (x0, h01, z1), (x1, h10, z0)
        // Tri 2: (x1, h10, z0), (x0, h01, z1), (x1, h11, z1)
        const verts: readonly [number, number, number][] = [
          [x0, h00, z0],
          [x0, h01, z1],
          [x1, h10, z0],
          [x1, h10, z0],
          [x0, h01, z1],
          [x1, h11, z1],
        ];

        for (let v = 0; v < 6; v += 1) {
          const pt = verts[v]!;
          positions[pOffset++] = pt[0];
          positions[pOffset++] = pt[1];
          positions[pOffset++] = pt[2];

          // Micro-shade second triangle slightly for tactile low-poly origami facets
          const triTint = v >= 3 ? 0.975 : 1.0;
          colors[cOffset++] = Math.min(1, color.r * triTint);
          colors[cOffset++] = Math.min(1, color.g * triTint);
          colors[cOffset++] = Math.min(1, color.b * triTint);
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.9,
      metalness: 0.04,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.name = 'TerrainSurface';
    this.terrainMesh = mesh;
    this.group.add(mesh);
  }

  private buildContinentSkirt(terrain: TerrainSummary, sampler: TerrainHeightSampler): void {
    const size = terrain.gridSize * terrain.tileSize;
    const skirtGeo = new THREE.BoxGeometry(size + 0.6, 4.5, size + 0.6);
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x232d39,
      roughness: 0.95,
      metalness: 0.08,
      flatShading: true,
    });
    const skirt = new THREE.Mesh(skirtGeo, skirtMat);
    skirt.position.set(0, -3.1, 0);
    skirt.receiveShadow = true;
    skirt.name = 'ContinentSkirt';
    this.skirtMesh = skirt;
    this.group.add(skirt);
    void sampler;
  }

  private buildWaterPlane(terrain: TerrainSummary): void {
    const size = terrain.gridSize * terrain.tileSize - 0.1;
    const geo = new THREE.PlaneGeometry(size, size, 16, 16);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x2d7d96,
      emissive: 0x0a2530,
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.72,
      roughness: 0.18,
      metalness: 0.22,
      flatShading: true,
    });
    const water = new THREE.Mesh(geo, mat);
    water.position.y = WATER_LEVEL_Y;
    water.receiveShadow = true;
    water.name = 'RiverWater';
    this.waterMesh = water;
    this.waterMaterial = mat;
    this.group.add(water);
  }

  private buildResources(resources: Iterable<ResourceNode>): void {
    const byKind = new Map<ResourceKind, ResourceNode[]>();
    for (const kind of RESOURCE_KINDS) {
      byKind.set(kind, []);
    }
    for (const node of resources) {
      byKind.get(node.kind)?.push({ ...node });
    }

    for (const kind of RESOURCE_KINDS) {
      const nodes = byKind.get(kind) ?? [];
      if (nodes.length === 0) continue;

      const batches = this.createBatchesForKind(kind, nodes.length);
      const idToIndex = new Map<string, number>();
      const ids: string[] = [];

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        ids.push(node.id);
        idToIndex.set(node.id, i);
        this.resourceLookup.set(node.id, { kind, index: i });
      }

      const rGroup: ResourceKindGroup = { kind, ids, idToIndex, nodes, batches };
      this.resourceGroups.set(kind, rGroup);

      for (const batch of batches) {
        this.group.add(batch.mesh);
      }
      for (let i = 0; i < nodes.length; i += 1) {
        this.writeResourceInstanceMatrix(rGroup, i);
      }
    }
  }

  private createBatchesForKind(kind: ResourceKind, count: number): ResourcePartBatch[] {
    const makeMesh = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      castShadow = true,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.name = `Resource_${kind}`;
      return mesh;
    };

    switch (kind) {
      case 'pine_tree': {
        const trunk = makeMesh(
          new THREE.CylinderGeometry(0.14, 0.22, 1.1, 6),
          new THREE.MeshStandardMaterial({ color: 0x5c3d28, flatShading: true, roughness: 0.92 }),
        );
        const lowerCone = makeMesh(
          new THREE.ConeGeometry(0.82, 1.65, 6),
          new THREE.MeshStandardMaterial({ color: 0x265438, flatShading: true, roughness: 0.84 }),
        );
        const upperCone = makeMesh(
          new THREE.ConeGeometry(0.56, 1.25, 6),
          new THREE.MeshStandardMaterial({ color: 0x316b46, flatShading: true, roughness: 0.82 }),
        );
        return [
          { mesh: trunk, localOffsetY: 0.52, baseScale: 1 },
          { mesh: lowerCone, localOffsetY: 1.55, baseScale: 1 },
          { mesh: upperCone, localOffsetY: 2.38, baseScale: 1 },
        ];
      }
      case 'oak_tree': {
        const trunk = makeMesh(
          new THREE.CylinderGeometry(0.18, 0.28, 1.2, 6),
          new THREE.MeshStandardMaterial({ color: 0x6a492e, flatShading: true, roughness: 0.92 }),
        );
        const canopy = makeMesh(
          new THREE.IcosahedronGeometry(0.95, 0),
          new THREE.MeshStandardMaterial({ color: 0x4b7d3b, flatShading: true, roughness: 0.85 }),
        );
        return [
          { mesh: trunk, localOffsetY: 0.56, baseScale: 1 },
          { mesh: canopy, localOffsetY: 1.72, baseScale: 1 },
        ];
      }
      case 'berry_bush': {
        const bush = makeMesh(
          new THREE.DodecahedronGeometry(0.58, 0),
          new THREE.MeshStandardMaterial({ color: 0x3a7040, flatShading: true, roughness: 0.86 }),
        );
        const berries = makeMesh(
          new THREE.IcosahedronGeometry(0.24, 0),
          new THREE.MeshStandardMaterial({
            color: 0xc8324c,
            emissive: 0x3d0914,
            emissiveIntensity: 0.25,
            flatShading: true,
            roughness: 0.55,
          }),
          false,
        );
        return [
          { mesh: bush, localOffsetY: 0.42, baseScale: 1 },
          { mesh: berries, localOffsetY: 0.68, baseScale: 1 },
        ];
      }
      case 'stone_vein': {
        const boulder = makeMesh(
          new THREE.DodecahedronGeometry(0.75, 0),
          new THREE.MeshStandardMaterial({ color: 0x848b91, flatShading: true, roughness: 0.9 }),
        );
        return [{ mesh: boulder, localOffsetY: 0.4, baseScale: 1 }];
      }
      case 'iron_vein': {
        const rock = makeMesh(
          new THREE.DodecahedronGeometry(0.76, 0),
          new THREE.MeshStandardMaterial({ color: 0x4c545e, flatShading: true, roughness: 0.85 }),
        );
        const ore = makeMesh(
          new THREE.OctahedronGeometry(0.45, 0),
          new THREE.MeshStandardMaterial({
            color: 0x7b93ad,
            metalness: 0.65,
            roughness: 0.32,
            flatShading: true,
          }),
        );
        return [
          { mesh: rock, localOffsetY: 0.42, baseScale: 1 },
          { mesh: ore, localOffsetY: 0.72, baseScale: 1 },
        ];
      }
      case 'silver_vein': {
        const rock = makeMesh(
          new THREE.DodecahedronGeometry(0.74, 0),
          new THREE.MeshStandardMaterial({ color: 0x434a54, flatShading: true, roughness: 0.86 }),
        );
        const crystal = makeMesh(
          new THREE.OctahedronGeometry(0.52, 0),
          new THREE.MeshStandardMaterial({
            color: 0xdce7f5,
            emissive: 0x4b6a8a,
            emissiveIntensity: 0.45,
            metalness: 0.88,
            roughness: 0.16,
            flatShading: true,
          }),
        );
        return [
          { mesh: rock, localOffsetY: 0.4, baseScale: 1 },
          { mesh: crystal, localOffsetY: 0.78, baseScale: 1 },
        ];
      }
      case 'gold_vein': {
        const rock = makeMesh(
          new THREE.DodecahedronGeometry(0.76, 0),
          new THREE.MeshStandardMaterial({ color: 0x564c42, flatShading: true, roughness: 0.88 }),
        );
        const gold = makeMesh(
          new THREE.OctahedronGeometry(0.54, 0),
          new THREE.MeshStandardMaterial({
            color: 0xf4c430,
            emissive: 0x996515,
            emissiveIntensity: 0.55,
            metalness: 0.9,
            roughness: 0.18,
            flatShading: true,
          }),
        );
        return [
          { mesh: rock, localOffsetY: 0.4, baseScale: 1 },
          { mesh: gold, localOffsetY: 0.8, baseScale: 1 },
        ];
      }
      case 'wild_game': {
        const body = makeMesh(
          new THREE.BoxGeometry(0.5, 0.45, 0.9),
          new THREE.MeshStandardMaterial({ color: 0xa47148, flatShading: true, roughness: 0.88 }),
        );
        const head = makeMesh(
          new THREE.ConeGeometry(0.24, 0.55, 5),
          new THREE.MeshStandardMaterial({ color: 0xc99c6b, flatShading: true, roughness: 0.85 }),
        );
        return [
          { mesh: body, localOffsetY: 0.48, baseScale: 1 },
          { mesh: head, localOffsetY: 0.86, baseScale: 1 },
        ];
      }
    }
  }

  private writeResourceInstanceMatrix(rGroup: ResourceKindGroup, index: number, timeSec = 0): void {
    const node = rGroup.nodes[index];
    if (!node) return;
    const baseY = this.sampleHeight(node.x, node.z);
    const ratio = node.maxAmount > 0 ? Math.max(0, Math.min(1, node.amount / node.maxAmount)) : 0;
    const scale = node.amount <= 0 ? 0.0001 : 0.48 + ratio * 0.52;
    const rotY = deterministicHash(node.gx, node.gz, 42) * Math.PI * 2;
    const bob =
      rGroup.kind === 'wild_game' && node.amount > 0
        ? Math.sin(timeSec * 2.4 + index * 1.3) * 0.06
        : 0;

    for (const batch of rGroup.batches) {
      this.dummy.position.set(node.x, baseY + batch.localOffsetY * scale + bob, node.z);
      this.dummy.rotation.set(
        0,
        rotY + (rGroup.kind === 'wild_game' ? Math.sin(timeSec * 0.7 + index) * 0.35 : 0),
        0,
      );
      this.dummy.scale.setScalar(scale * batch.baseScale);
      this.dummy.updateMatrix();
      batch.mesh.setMatrixAt(index, this.dummy.matrix);
      batch.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
