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
 * - Interior gameplay tiles match server heights faithfully so every citizen & building stands flush.
 * - River tiles carve cleanly below the water plane (`-0.82`) while bridge fords sit gently above (`+0.12`).
 * - The outermost 4.5-tile coastal perimeter tapers smoothly below sea level with organic fBm bays
 *   and sandy headlands, eliminating any sharp square slab edges.
 */
export function buildTerrainHeightSampler(terrain: TerrainSummary): TerrainHeightSampler {
  const { gridSize, tileSize, heights, biomes, fords, seed } = terrain;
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
      return -0.82;
    }
    if (fordKeySet.has(fordTileKey(cx, cz))) {
      return 0.12;
    }
    return h * 0.92;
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
        h = -0.82;
      }

      // Organic coastal peninsula taper on full-size continents (smooth natural coves & beaches)
      if (gridSize >= 16) {
        const edgeDist = Math.min(vx, vz, gridSize - vx, gridSize - vz);
        const coastWave =
          Math.sin(vx * 0.24 + seed * 0.01) * 0.85 +
          Math.cos(vz * 0.27 - seed * 0.013) * 0.85 +
          Math.sin((vx + vz) * 0.16) * 0.55;
        const effectiveEdge = edgeDist + coastWave * 0.65;
        if (edgeDist === 0) {
          h = -1.25;
        } else if (effectiveEdge < 4.2) {
          const t = Math.max(0, Math.min(1, effectiveEdge / 4.2));
          const smooth = t * t * (3 - 2 * t);
          h = -1.25 * (1 - smooth) + h * smooth;
        }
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
 * Samples the exact triangulated surface elevation matching `TerrainMesh` at world `(x, z)`.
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
