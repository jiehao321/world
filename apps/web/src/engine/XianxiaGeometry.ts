import * as THREE from 'three';

/**
 * Generates an authentic Tang-Song concave sweeping hip-and-gable Xianxia roof (`歇山飞檐顶`)
 * with gracefully upturned corner eaves (`飞檐翘角`) and clean UVs for PBR slate roof tiles.
 * Centered at X=0, Z=0, base at Y=0, ridge peak at Y=height.
 */
export function createCurvedXianxiaRoofGeometry(
  width = 1,
  depth = 1,
  height = 0.55,
  eaveCurl = 0.14,
  ridgeRatio = 0.42,
): THREE.BufferGeometry {
  const seg = 12;
  const cols = seg + 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const halfRidge = halfW * ridgeRatio;

  for (let iz = 0; iz <= seg; iz += 1) {
    const vz = iz / seg;
    const nz = vz * 2 - 1; // -1..1
    for (let ix = 0; ix <= seg; ix += 1) {
      const vx = ix / seg;
      const nx = vx * 2 - 1; // -1..1

      const x = nx * halfW;
      const z = nz * halfD;

      // Distance from the central roof ridge segment [-halfRidge..halfRidge, z=0]
      const dxRidge = Math.max(0, Math.abs(x) - halfRidge) / Math.max(0.001, halfW - halfRidge);
      const dzRidge = Math.abs(nz);
      const dist = Math.min(1, Math.max(dxRidge, dzRidge));

      // Concave Tang-Song catenary roof profile (`举折`)
      let y = Math.pow(1 - dist, 1.52) * height;

      // Sweeping upturned flying-eave corner horns (`飞檐翘角`)
      const cornerFactor = Math.pow(Math.abs(nx) * Math.abs(nz), 1.85);
      const edgeRim = Math.pow(dist, 2.4);
      y += cornerFactor * edgeRim * eaveCurl;

      // Slight graceful flair outward near corners
      const flare = 1 + cornerFactor * 0.09;
      positions.push(x * flare, y, z * flare);
      uvs.push(vx * 3.0, vz * 3.0);
    }
  }

  for (let iz = 0; iz < seg; iz += 1) {
    for (let ix = 0; ix < seg; ix += 1) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = (iz + 1) * cols + ix;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  // Add subtle underside eave soffit skirt so looking upward in 1st-person never sees hollow roof backfaces
  const baseStart = positions.length / 3;
  positions.push(
    -halfW * 0.96,
    -0.02,
    -halfD * 0.96,
    halfW * 0.96,
    -0.02,
    -halfD * 0.96,
    halfW * 0.96,
    -0.02,
    halfD * 0.96,
    -halfW * 0.96,
    -0.02,
    halfD * 0.96,
  );
  uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
  indices.push(baseStart, baseStart + 1, baseStart + 2, baseStart, baseStart + 2, baseStart + 3);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates an 8-sided concave Xianxia Pagoda / Pavilion spire roof (`八角攒尖飞檐顶`)
 * with 8 sharply upturned corner tips (`飞檐`).
 */
export function createOctagonalPagodaRoofGeometry(
  radius = 1,
  height = 0.72,
  eaveCurl = 0.16,
  innerRadius = 0,
): THREE.BufferGeometry {
  const sides = 8;
  const rings = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r <= rings; r += 1) {
    const t = r / rings; // 0 = top spire, 1 = outer eave rim
    const rad = innerRadius + (radius - innerRadius) * t;
    const baseY = Math.pow(1 - t, 1.55) * height;

    for (let s = 0; s <= sides; s += 1) {
      const ang = (s / sides) * Math.PI * 2 + Math.PI / sides;
      // Emphasize the 8 ribs / upturned corners
      const cornerBump = Math.pow(t, 2.3) * eaveCurl;
      const ribFlare = 1 + Math.pow(t, 2.0) * 0.08;
      const x = Math.cos(ang) * rad * ribFlare;
      const z = Math.sin(ang) * rad * ribFlare;
      const y = baseY + cornerBump;
      positions.push(x, y, z);
      uvs.push((s / sides) * 4, t * 2.5);
    }
  }

  const stride = sides + 1;
  for (let r = 0; r < rings; r += 1) {
    for (let s = 0; s < sides; s += 1) {
      const a = r * stride + s;
      const b = a + 1;
      const c = (r + 1) * stride + s;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates an authentic Chinese gilded-gold on dark-lacquer architectural calligraphy plaque (`匾额`).
 */
export function createCalligraphyPlaqueTexture(
  title: string,
  accentColor = '#f4d078',
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Deep aged ebony lacquer background
    const grad = ctx.createLinearGradient(0, 0, 0, 192);
    grad.addColorStop(0, '#1e1612');
    grad.addColorStop(0.5, '#130e0b');
    grad.addColorStop(1, '#1d140f');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 192);

    // Ornate double gold filigree border
    ctx.strokeStyle = '#c89b44';
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, 492, 172);
    ctx.strokeStyle = 'rgba(244, 208, 120, 0.5)';
    ctx.lineWidth = 2;
    ctx.strokeRect(22, 22, 468, 148);

    // Corner cloud scroll accents
    ctx.fillStyle = '#d4a64a';
    for (const [cx, cy] of [
      [26, 26],
      [486, 26],
      [26, 166],
      [486, 166],
    ] as const) {
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Gilded Chinese brushwork title
    ctx.font = '700 84px "Noto Serif SC", "Songti SC", "SimSun", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(244, 198, 92, 0.55)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = accentColor;
    ctx.fillText(title, 256, 100);
    ctx.shadowBlur = 0;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
