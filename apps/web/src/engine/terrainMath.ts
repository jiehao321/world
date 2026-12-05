import { type TerrainSummary } from '@world/shared';

export interface TerrainHeightSampler {
  readonly gridSize: number;
  readonly tileSize: number;
  readonly halfExtent: number;
  readonly vertexHeights: Float32Array;
  readonly fordKeySet: ReadonlySet<string>;
}

export function fordTileKey(gx: number, gz: number): string {
  return `${gx},${gz}`;
}

/**
 * Builds a `(gridSize + 1) x (gridSize + 1)` vertex height grid from `TerrainSummary`.
 * River tiles stay carved beneath the water plane (`y = -0.22`) while fords sit cleanly above it (`+0.08`).
 */
export function buildTerrainHeightSampler(terrain: TerrainSummary): TerrainHeightSampler {
  const { gridSize, tileSize, heights, biomes, fords } = terrain;
  const stride = gridSize + 1;
  const vertexHeights = new Float32Array(stride * stride);
  const fordKeySet = new Set<string>(fords.map((f) => fordTileKey(f.gx, f.gz)));

  const tileElevation = (gx: number, gz: number): number => {
    const cx = Math.max(0, Math.min(gridSize - 1, gx));
    const cz = Math.max(0, Math.min(gridSize - 1, gz));
    const idx = cz * gridSize + cx;
    const h = heights[idx] ?? 0;
    const b = biomes[idx];
    if (b === 'river') {
      return -0.78;
    }
    if (fordKeySet.has(fordTileKey(cx, cz))) {
      return 0.08;
    }
    // Scale heights gently so highland peaks read dramatically without obscuring visibility
    return h * 0.85;
  };

  for (let vz = 0; vz <= gridSize; vz += 1) {
    for (let vx = 0; vx <= gridSize; vx += 1) {
      let sum = 0;
      let count = 0;
      let riverCount = 0;

      for (let dz = -1; dz <= 0; dz += 1) {
        for (let dx = -1; dx <= 0; dx += 1) {
          const tx = vx + dx;
          const tz = vz + dz;
          if (tx >= 0 && tx < gridSize && tz >= 0 && tz < gridSize) {
            const idx = tz * gridSize + tx;
            if (biomes[idx] === 'river') {
              riverCount += 1;
            }
            sum += tileElevation(tx, tz);
            count += 1;
          }
        }
      }

      let h = count > 0 ? sum / count : 0;
      if (riverCount === count && count > 0) {
        h = -0.78;
      }
      vertexHeights[vz * stride + vx] = h;
    }
  }

  return {
    gridSize,
    tileSize,
    halfExtent: (gridSize * tileSize) / 2,
    vertexHeights,
    fordKeySet,
  };
}

/**
 * Samples the exact faceted triangle-plane surface elevation matching `TerrainMesh` at world `(x, z)`.
 * Matches the quad diagonal split `(x0,z0)-(x0,z1)-(x1,z0)` (`tx + tz <= 1`) and
 * `(x1,z0)-(x0,z1)-(x1,z1)` (`tx + tz > 1`) with zero saddle-point error on steep slopes.
 */
export function sampleTerrainHeight(
  sampler: TerrainHeightSampler | null,
  x: number,
  z: number,
): number {
  if (!sampler) return 0;
  const { gridSize, tileSize, halfExtent, vertexHeights } = sampler;
  const stride = gridSize + 1;

  const fx = (x + halfExtent) / tileSize;
  const fz = (z + halfExtent) / tileSize;
  const gx = Math.max(0, Math.min(gridSize - 1, Math.floor(fx)));
  const gz = Math.max(0, Math.min(gridSize - 1, Math.floor(fz)));
  const tx = Math.max(0, Math.min(1, fx - gx));
  const tz = Math.max(0, Math.min(1, fz - gz));

  const h00 = vertexHeights[gz * stride + gx] ?? 0;
  const h10 = vertexHeights[gz * stride + (gx + 1)] ?? 0;
  const h01 = vertexHeights[(gz + 1) * stride + gx] ?? 0;
  const h11 = vertexHeights[(gz + 1) * stride + (gx + 1)] ?? 0;

  if (tx + tz <= 1) {
    return h00 + (h10 - h00) * tx + (h01 - h00) * tz;
  }
  return h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz);
}
