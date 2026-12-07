import * as THREE from 'three';

export interface SurfaceTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

function configureRepeat(
  tex: THREE.CanvasTexture,
  repeatX: number,
  repeatY: number,
  maxAnisotropy: number,
  isColor: boolean,
): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = maxAnisotropy;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createCarpetTextures(maxAnisotropy: number): SurfaceTextureSet {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const cData = cImg.data;
  const bData = bImg.data;

  // Deterministic pseudo-random plush carpet weave & vacuum tracks
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let y = 0; y < size; y += 2) {
    const vacuumWave = Math.sin((y / size) * Math.PI * 4) * 5;
    for (let x = 0; x < size; x += 2) {
      const n = (rand() - 0.5) * 20 + vacuumWave;
      const r = Math.max(95, Math.min(168, Math.round(136 + n)));
      const g = Math.max(88, Math.min(158, Math.round(128 + n * 0.95)));
      const b = Math.max(82, Math.min(150, Math.round(119 + n * 0.9)));
      const bv = Math.max(40, Math.min(220, Math.round(128 + n * 3.2)));
      for (let dy = 0; dy < 2; dy++) {
        const row = (y + dy) * size;
        for (let dx = 0; dx < 2; dx++) {
          const o = (row + x + dx) * 4;
          cData[o] = r;
          cData[o + 1] = g;
          cData[o + 2] = b;
          cData[o + 3] = 255;
          bData[o] = bv;
          bData[o + 1] = bv;
          bData[o + 2] = bv;
          bData[o + 3] = 255;
        }
      }
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  return {
    map: configureRepeat(new THREE.CanvasTexture(colorCanvas), 7, 7, maxAnisotropy, true),
    bumpMap: configureRepeat(new THREE.CanvasTexture(bumpCanvas), 7, 7, maxAnisotropy, false),
  };
}

export function createTileTextures(maxAnisotropy: number): SurfaceTextureSet {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  cCtx.fillStyle = '#99948c';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#d8d8d8';
  bCtx.fillRect(0, 0, size, size);

  const cells = 2;
  const cellSize = size / cells;

  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const x0 = cx * cellSize;
      const y0 = cy * cellSize;
      const grad = cCtx.createLinearGradient(x0, y0, x0 + cellSize, y0 + cellSize);
      const tone = 144 + Math.round((rand() - 0.5) * 14);
      grad.addColorStop(0, `rgb(${tone + 6}, ${tone + 2}, ${tone - 3})`);
      grad.addColorStop(1, `rgb(${tone - 8}, ${tone - 10}, ${tone - 14})`);
      cCtx.fillStyle = grad;
      cCtx.fillRect(x0 + 3, y0 + 3, cellSize - 6, cellSize - 6);
    }
  }

  // Grout lines
  cCtx.fillStyle = '#4e4b47';
  bCtx.fillStyle = '#303030';
  for (let i = 0; i <= cells; i++) {
    const pos = Math.min(size - 3, i * cellSize);
    cCtx.fillRect(pos, 0, 4, size);
    cCtx.fillRect(0, pos, size, 4);
    bCtx.fillRect(pos, 0, 4, size);
    bCtx.fillRect(0, pos, size, 4);
  }

  return {
    map: configureRepeat(new THREE.CanvasTexture(colorCanvas), 5, 5, maxAnisotropy, true),
    bumpMap: configureRepeat(new THREE.CanvasTexture(bumpCanvas), 5, 5, maxAnisotropy, false),
  };
}

export function createWoodPlankTextures(maxAnisotropy: number): SurfaceTextureSet {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const planks = 4;
  const plankH = size / planks;

  let seed = 9001;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let p = 0; p < planks; p++) {
    const y0 = p * plankH;
    const baseR = 136 + Math.round((rand() - 0.5) * 20);
    const baseG = 94 + Math.round((rand() - 0.5) * 14);
    const baseB = 58 + Math.round((rand() - 0.5) * 12);
    cCtx.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
    cCtx.fillRect(0, y0, size, plankH);

    bCtx.fillStyle = '#9a9a9a';
    bCtx.fillRect(0, y0, size, plankH);

    // Wood grain streaks
    for (let s = 0; s < 18; s++) {
      const sy = y0 + rand() * (plankH - 3);
      cCtx.fillStyle = `rgba(52, 32, 16, ${(0.08 + rand() * 0.12).toFixed(2)})`;
      cCtx.fillRect(0, sy, size, 1.5);
      bCtx.fillStyle = 'rgba(70, 70, 70, 0.35)';
      bCtx.fillRect(0, sy, size, 1.5);
    }

    // Plank seam
    cCtx.fillStyle = '#382312';
    cCtx.fillRect(0, y0, size, 2);
    const jointX = Math.round(((p * 0.37 + 0.2) % 1) * size);
    cCtx.fillRect(jointX, y0, 2, plankH);

    bCtx.fillStyle = '#282828';
    bCtx.fillRect(0, y0, size, 2);
    bCtx.fillRect(jointX, y0, 2, plankH);
  }

  return {
    map: configureRepeat(new THREE.CanvasTexture(colorCanvas), 4, 4, maxAnisotropy, true),
    bumpMap: configureRepeat(new THREE.CanvasTexture(bumpCanvas), 4, 4, maxAnisotropy, false),
  };
}

/**
 * Generates a projected slatted light cookie texture for floor/furniture blind stripes or mullion grids.
 */
export function createWindowFloorLightTexture(
  mode: 'horizontal-blinds' | 'vertical-blinds' | 'mullion-grid',
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  if (mode === 'horizontal-blinds') {
    const slats = 16;
    const step = size / slats;
    for (let i = 1; i < slats - 1; i++) {
      const y = i * step;
      const fadeX = ctx.createLinearGradient(0, 0, size, 0);
      fadeX.addColorStop(0, 'rgba(255,255,255,0)');
      fadeX.addColorStop(0.14, 'rgba(255,255,255,0.88)');
      fadeX.addColorStop(0.75, 'rgba(255,255,255,0.45)');
      fadeX.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = fadeX;
      ctx.fillRect(10, y + 2, size - 20, step * 0.56);
    }
  } else if (mode === 'vertical-blinds') {
    const slats = 18;
    const step = size / slats;
    for (let i = 1; i < slats - 1; i++) {
      const x = i * step;
      const fadeY = ctx.createLinearGradient(0, 0, 0, size);
      fadeY.addColorStop(0, 'rgba(255,255,255,0.92)');
      fadeY.addColorStop(0.68, 'rgba(255,255,255,0.42)');
      fadeY.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = fadeY;
      ctx.fillRect(x + 2, 6, step * 0.58, size - 14);
    }
  } else {
    // Classroom/study tall window 3x4 pane mullion grid (Image 1!)
    const cols = 3;
    const rows = 4;
    const pad = 16;
    const cellW = (size - pad * 2) / cols;
    const cellH = (size - pad * 2) / rows;
    for (let r = 0; r < rows; r++) {
      const rowFade = 1 - (r / rows) * 0.52;
      for (let c = 0; c < cols; c++) {
        const x = pad + c * cellW + 4;
        const y = pad + r * cellH + 4;
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.88 * rowFade).toFixed(2)})`;
        ctx.fillRect(x, y, cellW - 8, cellH - 8);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function createVolumetricBeamTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const gradY = ctx.createLinearGradient(0, 0, 0, h);
  gradY.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
  gradY.addColorStop(0.35, 'rgba(255, 255, 255, 0.42)');
  gradY.addColorStop(0.8, 'rgba(255, 255, 255, 0.10)');
  gradY.addColorStop(1, 'rgba(255, 255, 255, 0)');

  ctx.fillStyle = gradY;
  ctx.fillRect(0, 0, w, h);

  // Soft horizontal edge feathering + subtle sunbeam streaks
  ctx.globalCompositeOperation = 'destination-in';
  const gradX = ctx.createLinearGradient(0, 0, w, 0);
  gradX.addColorStop(0, 'rgba(255,255,255,0)');
  gradX.addColorStop(0.18, 'rgba(255,255,255,0.95)');
  gradX.addColorStop(0.5, 'rgba(255,255,255,1)');
  gradX.addColorStop(0.82, 'rgba(255,255,255,0.95)');
  gradX.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradX;
  ctx.fillRect(0, 0, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createSoftShadowDiscTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const r = size / 2;
  const grad = ctx.createRadialGradient(r, r, r * 0.12, r, r, r);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.32)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
