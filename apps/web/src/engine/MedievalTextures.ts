import * as THREE from 'three';
import { type BiomeType, type PublicStructureSummary, type TerrainSummary } from '@world/shared';
import { fordTileKey, type TerrainHeightSampler } from './terrainMath.js';

function hash2d(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2d(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const n00 = hash2d(ix, iy, seed);
  const n10 = hash2d(ix + 1, iy, seed);
  const n01 = hash2d(ix, iy + 1, seed);
  const n11 = hash2d(ix + 1, iy + 1, seed);
  return (n00 * (1 - u) + n10 * u) * (1 - v) + (n01 * (1 - u) + n11 * u) * v;
}

function fbm2d(x: number, y: number, seed: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o += 1) {
    sum += valueNoise2d(x * freq, y * freq, seed + o * 97) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.05;
  }
  return norm > 0 ? sum / norm : 0.5;
}

function makeCanvas(
  w: number,
  h: number,
): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D context for medieval procedural texture');
  }
  return { canvas, ctx };
}

function finalizeTileTexture(
  canvas: HTMLCanvasElement,
  repeatX: number,
  repeatY: number,
  isColor: boolean,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export interface MedievalTexturePack {
  readonly textures: THREE.Texture[];
  readonly stoneAshlarMap: THREE.CanvasTexture;
  readonly stoneAshlarBump: THREE.CanvasTexture;
  readonly stoneDarkMap: THREE.CanvasTexture;
  readonly halfTimberMap: THREE.CanvasTexture;
  readonly halfTimberBump: THREE.CanvasTexture;
  readonly terracottaRoofMap: THREE.CanvasTexture;
  readonly terracottaRoofBump: THREE.CanvasTexture;
  readonly slateRoofMap: THREE.CanvasTexture;
  readonly agedOakMap: THREE.CanvasTexture;
  readonly agedOakBump: THREE.CanvasTexture;
  readonly cobbleMap: THREE.CanvasTexture;
  readonly cobbleBump: THREE.CanvasTexture;
  readonly wheatMap: THREE.CanvasTexture;
  readonly windowLitMap: THREE.CanvasTexture;
  readonly awningStripedMap: THREE.CanvasTexture;
  readonly barkMap: THREE.CanvasTexture;
  readonly foliageOakMap: THREE.CanvasTexture;
  readonly foliagePineMap: THREE.CanvasTexture;
  dispose(): void;
}

function buildStoneAshlarPair(dark: boolean): {
  map: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bCtx } = makeCanvas(size, size);

  // Mortar background
  ctx.fillStyle = dark ? '#45403a' : '#736a5c';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#242424';
  bCtx.fillRect(0, 0, size, size);

  const rows = 8;
  const rowH = size / rows;
  for (let r = 0; r < rows; r += 1) {
    const cols = 4;
    const colW = size / cols;
    const offset = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c += 1) {
      const h = hash2d(c + 10, r + 20, dark ? 77 : 31);
      const x = c * colW + offset;
      const y = r * rowH;
      const shade = dark ? Math.round(92 + (h - 0.5) * 32) : Math.round(166 + (h - 0.5) * 34);
      const warm = Math.round((hash2d(c + 3, r + 9, 101) - 0.5) * 14);
      const rCol = Math.min(240, Math.max(40, shade + warm));
      const gCol = Math.min(235, Math.max(40, shade + Math.round(warm * 0.4) - 4));
      const bCol = Math.min(225, Math.max(38, shade - 12));

      ctx.fillStyle = `rgb(${rCol},${gCol},${bCol})`;
      ctx.fillRect(x + 2, y + 2, colW - 4, rowH - 4);

      // Subtle top bevel & lower shadow on each cut ashlar block
      ctx.fillStyle = 'rgba(255, 248, 232, 0.14)';
      ctx.fillRect(x + 2, y + 2, colW - 4, 3);
      ctx.fillStyle = 'rgba(25, 20, 16, 0.2)';
      ctx.fillRect(x + 2, y + rowH - 5, colW - 4, 3);

      // Subtle weathered patina speckle
      for (let s = 0; s < 10; s += 1) {
        const sx = x + 4 + hash2d(c * 13 + s, r * 7, 51) * (colW - 8);
        const sy = y + 4 + hash2d(c * 5, r * 17 + s, 63) * (rowH - 8);
        ctx.fillStyle = s % 3 === 0 ? 'rgba(65, 82, 52, 0.14)' : 'rgba(30, 26, 22, 0.12)';
        ctx.fillRect(sx, sy, 4, 3);
      }

      const bVal = Math.round(180 + (h - 0.5) * 40);
      bCtx.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
      bCtx.fillRect(x + 3, y + 3, colW - 6, rowH - 6);
    }
  }

  return {
    map: finalizeTileTexture(canvas, 1, 1, true),
    bump: finalizeTileTexture(bumpC, 1, 1, false),
  };
}

function buildHalfTimberPair(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bCtx } = makeCanvas(size, size);

  // Warm medieval limewash plaster base
  ctx.fillStyle = '#e8dcc3';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#a0a0a0';
  bCtx.fillRect(0, 0, size, size);

  // Hand-troweled limewash mottling
  for (let i = 0; i < 650; i += 1) {
    const px = hash2d(i, 1, 41) * size;
    const py = hash2d(i, 2, 41) * size;
    const r = 4 + hash2d(i, 3, 41) * 14;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(180, 158, 125, 0.08)' : 'rgba(255, 250, 238, 0.09)';
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Dark weathered oak Tudor Fachwerk timber beams
  const beamColor = '#4a3120';
  const beamHi = '#63432c';
  const drawBeam = (x: number, y: number, w: number, h: number): void => {
    ctx.fillStyle = beamColor;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = beamHi;
    ctx.fillRect(x + 2, y + 2, Math.max(1, w - 4), Math.max(1, Math.min(3, h - 4)));
    bCtx.fillStyle = '#ececec';
    bCtx.fillRect(x, y, w, h);
  };

  // Horizontal sills & mid-rail
  drawBeam(0, 0, size, 16);
  drawBeam(0, size * 0.48, size, 16);
  drawBeam(0, size - 16, size, 16);

  // Vertical posts
  drawBeam(0, 0, 16, size);
  drawBeam(size * 0.5 - 8, 0, 16, size);
  drawBeam(size - 16, 0, 16, size);

  // Diagonal braces (classic German / Manor Lords timber framing)
  const drawDiag = (x1: number, y1: number, x2: number, y2: number): void => {
    ctx.strokeStyle = beamColor;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    bCtx.strokeStyle = '#e5e5e5';
    bCtx.lineWidth = 11;
    bCtx.beginPath();
    bCtx.moveTo(x1, y1);
    bCtx.lineTo(x2, y2);
    bCtx.stroke();
  };
  drawDiag(14, size * 0.48, size * 0.5 - 6, 14);
  drawDiag(size - 14, size * 0.48, size * 0.5 + 6, 14);
  drawDiag(14, size - 14, size * 0.5 - 6, size * 0.54);
  drawDiag(size - 14, size - 14, size * 0.5 + 6, size * 0.54);

  return {
    map: finalizeTileTexture(canvas, 1, 1, true),
    bump: finalizeTileTexture(bumpC, 1, 1, false),
  };
}

function buildRoofTilesPair(slate: boolean): {
  map: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bCtx } = makeCanvas(size, size);

  ctx.fillStyle = slate ? '#2e3742' : '#7d3421';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#303030';
  bCtx.fillRect(0, 0, size, size);

  const rows = 10;
  const cols = 8;
  const rowH = size / rows;
  const colW = size / cols;

  for (let r = 0; r < rows; r += 1) {
    const xOff = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c += 1) {
      const h = hash2d(c + 5, r + 11, slate ? 123 : 89);
      const x = c * colW + xOff;
      const y = r * rowH;

      if (slate) {
        const base = Math.round(64 + (h - 0.5) * 26);
        ctx.fillStyle = `rgb(${base - 4}, ${base + 2}, ${base + 12})`;
      } else {
        const rr = Math.round(166 + (h - 0.5) * 44);
        const gg = Math.round(74 + (h - 0.5) * 26);
        const bb = Math.round(46 + (h - 0.5) * 16);
        ctx.fillStyle = `rgb(${rr}, ${gg}, ${bb})`;
      }

      // Rounded-bottom overlapping clay/slate shingle
      ctx.beginPath();
      ctx.moveTo(x + 1, y);
      ctx.lineTo(x + colW - 1, y);
      ctx.lineTo(x + colW - 1, y + rowH * 0.72);
      ctx.quadraticCurveTo(x + colW * 0.5, y + rowH * 1.15, x + 1, y + rowH * 0.72);
      ctx.closePath();
      ctx.fill();

      // Overlap shadow edge
      ctx.strokeStyle = 'rgba(20, 12, 10, 0.36)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Sunlit ridge highlight on clay tile
      if (!slate) {
        ctx.fillStyle = 'rgba(255, 224, 185, 0.16)';
        ctx.fillRect(x + colW * 0.25, y + 2, colW * 0.32, rowH * 0.55);
      }

      // Occasional subtle roof moss
      if (h > 0.88) {
        ctx.fillStyle = 'rgba(72, 96, 48, 0.35)';
        ctx.fillRect(x + 4, y + rowH * 0.4, colW * 0.45, rowH * 0.3);
      }

      const bShade = Math.round(160 + (h - 0.5) * 50);
      bCtx.fillStyle = `rgb(${bShade},${bShade},${bShade})`;
      bCtx.fillRect(x + 2, y + 2, colW - 4, rowH - 5);
    }
  }

  return {
    map: finalizeTileTexture(canvas, 2, 2, true),
    bump: finalizeTileTexture(bumpC, 2, 2, false),
  };
}

function buildAgedOakPair(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bCtx } = makeCanvas(size, size);

  ctx.fillStyle = '#5a3d27';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#666666';
  bCtx.fillRect(0, 0, size, size);

  const planks = 6;
  const pw = size / planks;
  for (let p = 0; p < planks; p += 1) {
    const h = hash2d(p, 7, 211);
    const x = p * pw;
    const rr = Math.round(104 + (h - 0.5) * 28);
    const gg = Math.round(70 + (h - 0.5) * 20);
    const bb = Math.round(44 + (h - 0.5) * 14);
    ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
    ctx.fillRect(x + 1, 0, pw - 2, size);

    // Wood grain streaks
    for (let g = 0; g < 18; g += 1) {
      const gx = x + 3 + hash2d(p * 19 + g, 3, 211) * (pw - 6);
      ctx.fillStyle = g % 2 === 0 ? 'rgba(34, 20, 10, 0.16)' : 'rgba(182, 138, 92, 0.12)';
      ctx.fillRect(gx, 0, 2, size);
    }
    ctx.fillStyle = 'rgba(20, 12, 8, 0.55)';
    ctx.fillRect(x, 0, 2, size);

    const bCol = Math.round(155 + (h - 0.5) * 45);
    bCtx.fillStyle = `rgb(${bCol},${bCol},${bCol})`;
    bCtx.fillRect(x + 2, 0, pw - 4, size);
  }

  return {
    map: finalizeTileTexture(canvas, 1, 1, true),
    bump: finalizeTileTexture(bumpC, 1, 1, false),
  };
}

function buildCobblePair(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bCtx } = makeCanvas(size, size);

  ctx.fillStyle = '#6c6252';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#202020';
  bCtx.fillRect(0, 0, size, size);

  const rows = 10;
  const cols = 10;
  const cw = size / cols;
  const ch = size / rows;
  for (let r = 0; r < rows; r += 1) {
    const off = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c += 1) {
      const h = hash2d(c + 4, r + 9, 313);
      const x = c * cw + off + 2;
      const y = r * ch + 2;
      const v = Math.round(138 + (h - 0.5) * 40);
      ctx.fillStyle = `rgb(${v + 8}, ${v + 2}, ${v - 10})`;
      ctx.beginPath();
      ctx.roundRect(x, y, cw - 4, ch - 4, 5);
      ctx.fill();
      const bv = Math.round(180 + (h - 0.5) * 50);
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.beginPath();
      bCtx.roundRect(x + 1, y + 1, cw - 6, ch - 6, 4);
      bCtx.fill();
    }
  }
  return {
    map: finalizeTileTexture(canvas, 2, 2, true),
    bump: finalizeTileTexture(bumpC, 2, 2, false),
  };
}

function buildWheatTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  ctx.fillStyle = '#5c4628';
  ctx.fillRect(0, 0, size, size);

  const furrows = 12;
  const fh = size / furrows;
  for (let r = 0; r < furrows; r += 1) {
    const y = r * fh;
    ctx.fillStyle = '#48351c';
    ctx.fillRect(0, y, size, fh * 0.35);
    ctx.fillStyle = '#c89b3b';
    ctx.fillRect(0, y + fh * 0.32, size, fh * 0.55);
    for (let k = 0; k < 28; k += 1) {
      const sx = hash2d(k, r, 409) * size;
      ctx.fillStyle = k % 3 === 0 ? '#edd074' : '#b28228';
      ctx.fillRect(sx, y + fh * 0.25, 4, fh * 0.65);
    }
  }
  return finalizeTileTexture(canvas, 1, 1, true);
}

function buildWindowLitTexture(): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  const grad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    8,
    size * 0.5,
    size * 0.5,
    size * 0.65,
  );
  grad.addColorStop(0, '#fff2ba');
  grad.addColorStop(0.55, '#f2b144');
  grad.addColorStop(1, '#9c5218');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Leaded diamond muntin lattice + timber frame
  ctx.strokeStyle = '#332216';
  ctx.lineWidth = 4;
  for (let i = -size; i < size * 2; i += 24) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i + size, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
  }
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, size - 10, size - 10);
  ctx.beginPath();
  ctx.moveTo(size * 0.5, 0);
  ctx.lineTo(size * 0.5, size);
  ctx.moveTo(0, size * 0.5);
  ctx.lineTo(size, size * 0.5);
  ctx.stroke();
  return finalizeTileTexture(canvas, 1, 1, true);
}

function buildAwningTexture(): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  const stripes = 8;
  const sw = size / stripes;
  for (let i = 0; i < stripes; i += 1) {
    ctx.fillStyle = i % 2 === 0 ? '#8c2822' : '#efe3c6';
    ctx.fillRect(i * sw, 0, sw, size);
    ctx.fillStyle = 'rgba(30, 18, 12, 0.12)';
    ctx.fillRect(i * sw, 0, 2, size);
  }
  // Subtle woven linen horizontal weave
  for (let y = 0; y < size; y += 6) {
    ctx.fillStyle = 'rgba(0,0,0,0.05)';
    ctx.fillRect(0, y, size, 1);
  }
  return finalizeTileTexture(canvas, 1, 1, true);
}

function buildFoliageTexture(pine: boolean): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  ctx.fillStyle = pine ? '#26452c' : '#4a6e32';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 360; i += 1) {
    const x = hash2d(i, 1, pine ? 501 : 601) * size;
    const y = hash2d(i, 2, pine ? 501 : 601) * size;
    const r = 3 + hash2d(i, 3, pine ? 501 : 601) * 9;
    const v = hash2d(i, 4, pine ? 501 : 601);
    if (pine) {
      ctx.fillStyle = v > 0.65 ? '#3b643f' : v > 0.3 ? '#2c5032' : '#1b3520';
    } else {
      ctx.fillStyle = v > 0.72 ? '#7da144' : v > 0.38 ? '#587f38' : '#385725';
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return finalizeTileTexture(canvas, 1, 1, true);
}

function buildBarkTexture(): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  ctx.fillStyle = '#4f3a28';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 90; i += 1) {
    const x = hash2d(i, 1, 701) * size;
    const w = 2 + hash2d(i, 2, 701) * 5;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(28, 18, 11, 0.45)' : 'rgba(118, 92, 66, 0.25)';
    ctx.fillRect(x, 0, w, size);
  }
  return finalizeTileTexture(canvas, 1, 2, true);
}

export function createMedievalTexturePack(anisotropy = 4): MedievalTexturePack {
  const ashlar = buildStoneAshlarPair(false);
  const darkStone = buildStoneAshlarPair(true);
  const halfTimber = buildHalfTimberPair();
  const terracotta = buildRoofTilesPair(false);
  const slate = buildRoofTilesPair(true);
  const oak = buildAgedOakPair();
  const cobble = buildCobblePair();
  const wheat = buildWheatTexture();
  const windowLit = buildWindowLitTexture();
  const awning = buildAwningTexture();
  const bark = buildBarkTexture();
  const foliageOak = buildFoliageTexture(false);
  const foliagePine = buildFoliageTexture(true);

  const textures: THREE.Texture[] = [
    ashlar.map,
    ashlar.bump,
    darkStone.map,
    darkStone.bump,
    halfTimber.map,
    halfTimber.bump,
    terracotta.map,
    terracotta.bump,
    slate.map,
    slate.bump,
    oak.map,
    oak.bump,
    cobble.map,
    cobble.bump,
    wheat,
    windowLit,
    awning,
    bark,
    foliageOak,
    foliagePine,
  ];
  for (const t of textures) {
    t.anisotropy = anisotropy;
  }

  return {
    textures,
    stoneAshlarMap: ashlar.map,
    stoneAshlarBump: ashlar.bump,
    stoneDarkMap: darkStone.map,
    halfTimberMap: halfTimber.map,
    halfTimberBump: halfTimber.bump,
    terracottaRoofMap: terracotta.map,
    terracottaRoofBump: terracotta.bump,
    slateRoofMap: slate.map,
    agedOakMap: oak.map,
    agedOakBump: oak.bump,
    cobbleMap: cobble.map,
    cobbleBump: cobble.bump,
    wheatMap: wheat,
    windowLitMap: windowLit,
    awningStripedMap: awning,
    barkMap: bark,
    foliageOakMap: foliageOak,
    foliagePineMap: foliagePine,
    dispose() {
      for (const tex of textures) {
        tex.dispose();
      }
    },
  };
}

/**
 * Generates a high-craft painterly medieval 1024x1024 world terrain texture (diffuse + bump)
 * featuring organic biome blending, grass/moss/cliff brushwork, sandy coves & riverbanks,
 * cobblestone town plazas around built structures, and winding medieval dirt/cobble trade roads.
 */
export function buildPaintedTerrainTextures(
  terrain: TerrainSummary,
  sampler: TerrainHeightSampler,
  structures: readonly PublicStructureSummary[],
): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const res = 512;
  const { canvas, ctx } = makeCanvas(res, res);
  const { canvas: bumpCanvas, ctx: bumpCtx } = makeCanvas(res, res);
  const img = ctx.createImageData(res, res);
  const bImg = bumpCtx.createImageData(res, res);
  const data = img.data;
  const bData = bImg.data;

  const { gridSize, biomes, seed, tileSize } = terrain;
  const half = sampler.halfExtent;
  const worldSize = gridSize * tileSize;

  // Painterly Manor Lords / Anno 1800 natural European earthy palette (not neon toy greens!)
  const PALETTE: Record<BiomeType, readonly [number, number, number]> = {
    meadow: [116, 140, 74],
    forest: [68, 96, 56],
    rockland: [122, 117, 106],
    river: [58, 86, 88],
    highland: [132, 134, 132],
  };

  const stride = gridSize + 1;
  const sampleH = (u: number, v: number): number => {
    const gx = Math.max(0, Math.min(gridSize - 0.001, u * gridSize));
    const gz = Math.max(0, Math.min(gridSize - 0.001, v * gridSize));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const tx = gx - ix;
    const tz = gz - iz;
    const h00 = sampler.vertexHeights[iz * stride + ix] ?? 0;
    const h10 = sampler.vertexHeights[iz * stride + (ix + 1)] ?? 0;
    const h01 = sampler.vertexHeights[(iz + 1) * stride + ix] ?? 0;
    const h11 = sampler.vertexHeights[(iz + 1) * stride + (ix + 1)] ?? 0;
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  };

  for (let py = 0; py < res; py += 1) {
    const v = (py + 0.5) / res;
    const fz = v * gridSize - 0.5;
    const gz0 = Math.max(0, Math.min(gridSize - 1, Math.floor(fz)));
    const gz1 = Math.max(0, Math.min(gridSize - 1, gz0 + 1));
    const tz = Math.max(0, Math.min(1, fz - gz0));

    for (let px = 0; px < res; px += 1) {
      const u = (px + 0.5) / res;
      const fx = u * gridSize - 0.5;
      const gx0 = Math.max(0, Math.min(gridSize - 1, Math.floor(fx)));
      const gx1 = Math.max(0, Math.min(gridSize - 1, gx0 + 1));
      const tx = Math.max(0, Math.min(1, fx - gx0));

      // Smooth bilinear biome color blend
      const b00 = biomes[gz0 * gridSize + gx0] ?? 'meadow';
      const b10 = biomes[gz0 * gridSize + gx1] ?? 'meadow';
      const b01 = biomes[gz1 * gridSize + gx0] ?? 'meadow';
      const b11 = biomes[gz1 * gridSize + gx1] ?? 'meadow';

      const c00 = PALETTE[b00];
      const c10 = PALETTE[b10];
      const c01 = PALETTE[b01];
      const c11 = PALETTE[b11];

      const w00 = (1 - tx) * (1 - tz);
      const w10 = tx * (1 - tz);
      const w01 = (1 - tx) * tz;
      const w11 = tx * tz;

      let r = c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11;
      let g = c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11;
      let b = c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11;

      // Multi-scale organic painterly terrain variation (meadow grass & autumn soil patches)
      const nMacro = fbm2d(u * 20, v * 20, seed ^ 0x1a2b, 3);
      const nMicro = valueNoise2d(u * 135, v * 135, seed ^ 0x5c3d);
      const nGrain = hash2d(px, py, seed ^ 0x7711);

      // Warm golden-ochre meadow sun-dapple & mossy dark streaks
      const meadowWeight =
        (b00 === 'meadow' ? w00 : 0) +
        (b10 === 'meadow' ? w10 : 0) +
        (b01 === 'meadow' ? w01 : 0) +
        (b11 === 'meadow' ? w11 : 0);
      if (meadowWeight > 0.1) {
        const sunPatch = Math.max(0, (nMacro - 0.45) * 1.9) * meadowWeight;
        r += sunPatch * 32;
        g += sunPatch * 18;
        b -= sunPatch * 10;
      }

      // Riverbank gravel / warm sandy beach shoreline transition
      const h = sampleH(u, v);
      const isRiverAdj = b00 === 'river' || b10 === 'river' || b01 === 'river' || b11 === 'river';
      if (h < 0.16 && h > -0.62) {
        const shoreFactor = 1 - Math.abs(h + 0.15) / 0.46;
        if (shoreFactor > 0) {
          const blend = Math.min(0.85, shoreFactor * (isRiverAdj ? 0.85 : 0.72));
          const sandR = 190 + (nMicro - 0.5) * 26;
          const sandG = 172 + (nMicro - 0.5) * 22;
          const sandB = 136 + (nMicro - 0.5) * 18;
          r = r * (1 - blend) + sandR * blend;
          g = g * (1 - blend) + sandG * blend;
          b = b * (1 - blend) + sandB * blend;
        }
      }

      // Stratified cliff stone & alpine snow dusting on highland peaks
      if (h > 0.95) {
        const rockMix = Math.min(0.75, (h - 0.95) * 0.55);
        const strata = Math.sin(h * 14 + nMacro * 4) * 14;
        const rr = 128 + strata;
        const rg = 124 + strata;
        const rb = 118 + strata;
        r = r * (1 - rockMix) + rr * rockMix;
        g = g * (1 - rockMix) + rg * rockMix;
        b = b * (1 - rockMix) + rb * rockMix;
      }
      if (h > 1.72) {
        const snowMix = Math.min(0.85, (h - 1.72) * 0.65 + (nMacro - 0.5) * 0.25);
        if (snowMix > 0) {
          r = r * (1 - snowMix) + 236 * snowMix;
          g = g * (1 - snowMix) + 240 * snowMix;
          b = b * (1 - snowMix) + 246 * snowMix;
        }
      }

      // Fine painterly brushstroke grain
      const microDelta = (nMicro - 0.5) * 24 + (nGrain - 0.5) * 10;
      const idx = (py * res + px) * 4;
      data[idx] = Math.min(255, Math.max(0, Math.round(r + microDelta)));
      data[idx + 1] = Math.min(255, Math.max(0, Math.round(g + microDelta)));
      data[idx + 2] = Math.min(255, Math.max(0, Math.round(b + microDelta * 0.8)));
      data[idx + 3] = 255;

      const bumpVal = Math.min(
        255,
        Math.max(0, Math.round(128 + (nMicro - 0.5) * 90 + (nGrain - 0.5) * 32)),
      );
      bData[idx] = bumpVal;
      bData[idx + 1] = bumpVal;
      bData[idx + 2] = bumpVal;
      bData[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);

  // Paint medieval cobblestone plazas & worn cart roads connecting buildings & stone bridges!
  const worldToPx = (wx: number, wz: number): [number, number] => [
    ((wx + half) / worldSize) * res,
    ((wz + half) / worldSize) * res,
  ];

  // 1. Dirt & stone trade lanes linking bridgehead & nearby structures
  const fordCenters = terrain.fords.map((f) => ({
    x: (f.gx + 0.5) * tileSize - half,
    z: (f.gz + 0.5) * tileSize - half,
  }));
  const hubPoints: Array<{ x: number; z: number }> = [];
  for (const s of structures) {
    if (s.blueprint !== 'farm_plot' && s.blueprint !== 'wall') {
      hubPoints.push({ x: s.x, z: s.z });
    }
  }

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  bumpCtx.save();
  bumpCtx.lineCap = 'round';

  // Connect hub structures to nearest neighbors & nearest river bridge
  for (let i = 0; i < hubPoints.length; i += 1) {
    const a = hubPoints[i]!;
    let bestTarget: { x: number; z: number } | null = null;
    let bestDist = 26;
    for (let j = i + 1; j < hubPoints.length; j += 1) {
      const bPt = hubPoints[j]!;
      const d = Math.hypot(bPt.x - a.x, bPt.z - a.z);
      if (d > 2 && d < bestDist) {
        bestDist = d;
        bestTarget = bPt;
      }
    }
    if (!bestTarget) {
      for (const f of fordCenters) {
        const d = Math.hypot(f.x - a.x, f.z - a.z);
        if (d < 28 && d < bestDist) {
          bestDist = d;
          bestTarget = f;
        }
      }
    }
    if (bestTarget) {
      const [ax, ay] = worldToPx(a.x, a.z);
      const [bx, by] = worldToPx(bestTarget.x, bestTarget.z);
      const mx = (ax + bx) * 0.5 + (hash2d(i, 1, seed) - 0.5) * 14;
      const my = (ay + by) * 0.5 + (hash2d(i, 2, seed) - 0.5) * 14;

      // Soft dusty road edge
      ctx.strokeStyle = 'rgba(154, 134, 98, 0.55)';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(mx, my, bx, by);
      ctx.stroke();

      // Packed ochre-cobble road core
      ctx.strokeStyle = 'rgba(182, 162, 126, 0.78)';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(mx, my, bx, by);
      ctx.stroke();

      bumpCtx.strokeStyle = 'rgba(175, 175, 175, 0.5)';
      bumpCtx.lineWidth = 5;
      bumpCtx.beginPath();
      bumpCtx.moveTo(ax, ay);
      bumpCtx.quadraticCurveTo(mx, my, bx, by);
      bumpCtx.stroke();
    }
  }

  // 2. Cobblestone town plazas under civic & market buildings
  for (const s of structures) {
    if (s.blueprint === 'farm_plot') continue;
    const [cx, cy] = worldToPx(s.x, s.z);
    const isMajor =
      s.blueprint === 'market_hall' ||
      s.blueprint === 'bank' ||
      s.blueprint === 'treasury' ||
      s.blueprint === 'law_stele';
    const radius = isMajor
      ? 16
      : s.blueprint === 'shelter' || s.blueprint === 'shop_stall'
        ? 11
        : 8;
    const grad = ctx.createRadialGradient(cx, cy, radius * 0.25, cx, cy, radius);
    grad.addColorStop(0, 'rgba(178, 166, 144, 0.92)');
    grad.addColorStop(0.68, 'rgba(162, 150, 128, 0.72)');
    grad.addColorStop(1, 'rgba(150, 138, 114, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();

    // Subtle cobblestone ring speckles on major plazas
    if (isMajor) {
      for (let k = 0; k < 32; k += 1) {
        const ang = (k / 32) * Math.PI * 2;
        const dist = 3 + (k % 3) * 3.5;
        ctx.fillStyle = k % 2 === 0 ? 'rgba(110, 100, 86, 0.45)' : 'rgba(218, 206, 184, 0.4)';
        ctx.fillRect(cx + Math.cos(ang) * dist - 1, cy + Math.sin(ang) * dist - 1, 2, 2);
      }
    }
  }

  // 3. Cobblestone approach ramps at each bridge ford
  for (const f of terrain.fords) {
    if (!sampler.fordKeySet.has(fordTileKey(f.gx, f.gz))) continue;
    const fx = (f.gx + 0.5) * tileSize - half;
    const fz = (f.gz + 0.5) * tileSize - half;
    const [cx, cy] = worldToPx(fx, fz);
    const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, 13);
    grad.addColorStop(0, 'rgba(176, 162, 136, 0.88)');
    grad.addColorStop(1, 'rgba(160, 144, 116, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, 13, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
  bumpCtx.restore();

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 1;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.wrapS = THREE.ClampToEdgeWrapping;
  bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}
