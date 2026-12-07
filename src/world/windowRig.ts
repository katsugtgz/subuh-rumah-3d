import * as THREE from 'three';
import { AtmosphereState } from './lightingModel';
import { batchGroupMeshes } from './furnitureBuilder';

export interface WindowAssembly {
  group: THREE.Group;
  skyMat: THREE.MeshStandardMaterial;
  slatPivotGroup: THREE.Group;
  slatMeshes: THREE.Mesh[];
  slatInstanced?: THREE.InstancedMesh;
  slatCount?: number;
  currentTilt?: number;
  slatSpacing?: number;
  slatKind?: 'venetian' | 'vertical';
  beamMat: THREE.MeshBasicMaterial;
  floorPatchMat: THREE.MeshBasicMaterial | null;
  bounceLight: THREE.PointLight;
  rainLines: THREE.LineSegments;
  rainMat: THREE.LineBasicMaterial;
  rainSeeds: Float32Array; // retained empty for API compatibility (rain animated on GPU)
  rainTimeUniform?: { value: number };
  rainDriftXUniform?: { value: number };
  rainIntensityUniform?: { value: number };
  rainWindLeanUniform?: { value: number };
  rainPhaseY?: number;
  rainPhaseX?: number;
  mistPoints: THREE.Points;
  mistMat: THREE.PointsMaterial;
  mistBasePositions: Float32Array;
  mistTimeUniform?: { value: number };
  width: number;
  height: number;
  sillY: number;
  kind: 'venetian' | 'vertical' | 'mullion';
  facing: 'east' | 'west' | 'north';
}

export interface WindowTextures {
  vistaTex?: THREE.CanvasTexture;
  beamTex: THREE.CanvasTexture;
  horizCookie: THREE.CanvasTexture;
  vertCookie: THREE.CanvasTexture;
  mullionCookie: THREE.CanvasTexture;
  mistPuffTex?: THREE.CanvasTexture;
}

// Scoped per WindowTextures bundle (WeakMap) so all windows of one scene share 1 texture
// without cross-instance disposal collisions across concurrent controllers / StrictMode mounts.
const mistTexByBundle = new WeakMap<WindowTextures, THREE.CanvasTexture>();
function getScopedMistTexture(bundle: WindowTextures): THREE.CanvasTexture {
  const existing = mistTexByBundle.get(bundle);
  if (existing) return existing;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, 'rgba(215, 228, 248, 0.55)');
  g.addColorStop(0.45, 'rgba(185, 206, 238, 0.24)');
  g.addColorStop(1, 'rgba(165, 190, 230, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  tex.addEventListener('dispose', () => {
    if (mistTexByBundle.get(bundle) === tex) {
      mistTexByBundle.delete(bundle);
    }
  });
  mistTexByBundle.set(bundle, tex);
  return tex;
}

function addBatchedChildren(target: THREE.Group, tempGroup: THREE.Group): void {
  batchGroupMeshes(tempGroup);
  while (tempGroup.children.length > 0) {
    target.add(tempGroup.children[0]);
  }
}

const _slatDummy = new THREE.Object3D();

function updateSlatInstanceMatrices(
  slatInstanced: THREE.InstancedMesh,
  slatCount: number,
  slatSpacing: number,
  slatKind: 'venetian' | 'vertical',
  width: number,
  height: number,
  sillY: number,
  tilt: number,
): void {
  if (slatKind === 'venetian') {
    for (let i = 0; i < slatCount; i++) {
      _slatDummy.position.set(0, sillY + 0.05 + i * slatSpacing, 0.025);
      _slatDummy.rotation.set(tilt, 0, 0);
      _slatDummy.updateMatrix();
      slatInstanced.setMatrixAt(i, _slatDummy.matrix);
    }
  } else {
    const t = THREE.MathUtils.clamp((tilt - 0.12) / (0.55 - 0.12), 0, 1);
    const rightTilt = THREE.MathUtils.lerp(0.12, 1.35, t);
    const centerY = sillY + height * 0.5;
    for (let i = 0; i < slatCount; i++) {
      _slatDummy.position.set(-width * 0.5 + 0.08 + i * slatSpacing, centerY, 0.035);
      _slatDummy.rotation.set(0, i > slatCount * 0.62 ? rightTilt : tilt, 0);
      _slatDummy.updateMatrix();
      slatInstanced.setMatrixAt(i, _slatDummy.matrix);
    }
  }
  slatInstanced.instanceMatrix.needsUpdate = true;
}

/**
 * Builds a complete interior window assembly placed in local space where:
 * - Origin (0, 0, 0) is at the room's floor level on the interior wall surface
 * - Local +Z points INWARD into the room, while z in [-0.24, -0.02] is the exterior weather box!
 */
export function buildWindowAssembly(params: {
  width: number;
  height: number;
  sillY: number;
  kind: 'venetian' | 'vertical' | 'mullion';
  facing: 'east' | 'west' | 'north';
  hasCurtains?: boolean;
  hasFloorPatch?: boolean;
  trimMat: THREE.MeshStandardMaterial;
  textures: WindowTextures;
}): WindowAssembly {
  const {
    width,
    height,
    sillY,
    kind,
    facing,
    hasCurtains,
    hasFloorPatch = true,
    trimMat,
    textures,
  } = params;
  const group = new THREE.Group();

  const centerY = sillY + height * 0.5;

  // 1. Subtle transparent architectural window glass pane (opens straight out to the true 3D outdoor yard & sky!)
  const skyMat = new THREE.MeshStandardMaterial({
    color: 0xa8c8f8,
    emissive: new THREE.Color(0x4a83e8),
    emissiveIntensity: 0.22,
    roughness: 0.16,
    metalness: 0.08,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
  });
  const glassPane = new THREE.Mesh(new THREE.PlaneGeometry(width, height), skyMat);
  glassPane.position.set(0, centerY, -0.025);
  glassPane.renderOrder = 1;
  group.add(glassPane);

  // Exterior window brick-mold & sill trim around the wall opening (z in [-0.14, 0]) so oblique views have full 3D wall thickness
  const trimGroup = new THREE.Group();
  for (const side of [-1, 1]) {
    const extJamb = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, height + 0.12, 0.16),
      trimMat,
    );
    extJamb.position.set(side * (width * 0.5 + 0.025), centerY, -0.07);
    trimGroup.add(extJamb);
  }
  const extHeader = new THREE.Mesh(new THREE.BoxGeometry(width + 0.14, 0.06, 0.16), trimMat);
  extHeader.position.set(0, sillY + height + 0.025, -0.07);
  trimGroup.add(extHeader);

  const extSill = new THREE.Mesh(new THREE.BoxGeometry(width + 0.18, 0.05, 0.2), trimMat);
  extSill.position.set(0, sillY - 0.022, -0.09);
  trimGroup.add(extSill);

  // 1B. Close-up Rain Streaks outside window glass (3D depth z = [-0.65, -0.08], GPU vertex shader fall!)
  const dropCount = Math.max(36, Math.round(width * height * 16));
  const rainPositions = new Float32Array(dropCount * 6); // 2 vertices * 3 floats per drop
  const rainSeedAttrs = new Float32Array(dropCount * 8); // [xNorm, yNorm, speed, streakLen] per vertex
  const rainTailAttrs = new Float32Array(dropCount * 2); // 0 = top, 1 = tail
  let rSeed = Math.round((width * 131 + sillY * 97 + height * 53) * 100) + 19;
  const nextRand = () => {
    rSeed = (rSeed * 16807) % 2147483647;
    return (rSeed - 1) / 2147483646;
  };
  for (let i = 0; i < dropCount; i++) {
    const xNorm = nextRand() - 0.5;
    const yNorm = nextRand();
    const speed = 1.85 + nextRand() * 1.25;
    const streakLen = 0.17 + nextRand() * 0.16;

    const x = xNorm * (width + 0.24);
    const y = sillY + yNorm * height;
    const z = -0.09 - (i % 7) * 0.08;
    rainPositions[i * 6] = x;
    rainPositions[i * 6 + 1] = y;
    rainPositions[i * 6 + 2] = z;
    rainPositions[i * 6 + 3] = x - 0.02;
    rainPositions[i * 6 + 4] = y - streakLen;
    rainPositions[i * 6 + 5] = z;

    const sOff = i * 8;
    rainSeedAttrs[sOff] = xNorm;
    rainSeedAttrs[sOff + 1] = yNorm;
    rainSeedAttrs[sOff + 2] = speed;
    rainSeedAttrs[sOff + 3] = streakLen;
    rainSeedAttrs[sOff + 4] = xNorm;
    rainSeedAttrs[sOff + 5] = yNorm;
    rainSeedAttrs[sOff + 6] = speed;
    rainSeedAttrs[sOff + 7] = streakLen;

    rainTailAttrs[i * 2] = 0;
    rainTailAttrs[i * 2 + 1] = 1;
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
  rainGeo.setAttribute('aRainSeed', new THREE.BufferAttribute(rainSeedAttrs, 4));
  rainGeo.setAttribute('aRainTail', new THREE.BufferAttribute(rainTailAttrs, 1));
  rainGeo.computeBoundingSphere();
  if (rainGeo.boundingSphere) {
    rainGeo.boundingSphere.radius += 0.65;
  }
  const rainTimeUniform = { value: 0 };
  const rainDriftXUniform = { value: 0 };
  const rainIntensityUniform = { value: 0 };
  const rainWindLeanUniform = { value: 0.12 };
  const rainWindowBoundsUniform = {
    value: new THREE.Vector3(width - 0.04, height + 0.12, sillY),
  };
  const rainMat = new THREE.LineBasicMaterial({
    color: 0xbcd6ff,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  rainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uElapsed = rainTimeUniform;
    shader.uniforms.uRainDriftX = rainDriftXUniform;
    shader.uniforms.uRainIntensity = rainIntensityUniform;
    shader.uniforms.uWindLean = rainWindLeanUniform;
    shader.uniforms.uWindowBounds = rainWindowBoundsUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 aRainSeed;\nattribute float aRainTail;\nuniform float uElapsed;\nuniform float uRainDriftX;\nuniform float uRainIntensity;\nuniform float uWindLean;\nuniform vec3 uWindowBounds;',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float invSpanW = 1.0 / max(0.8, uWindowBounds.x);
        float invSpanH = 1.0 / max(0.8, uWindowBounds.y);
        float yNorm = mod(aRainSeed.y - aRainSeed.z * uElapsed * invSpanH + 0.05, 1.08) - 0.05;
        float xNorm = mod(aRainSeed.x - aRainSeed.z * uRainDriftX * 0.35 * invSpanW + 0.5, 1.0) - 0.5;
        float streakLen = aRainSeed.w * (0.85 + uRainIntensity * 0.45);
        float dxLean = sin(uWindLean);
        transformed.x = xNorm * uWindowBounds.x - aRainTail * dxLean * streakLen;
        transformed.y = uWindowBounds.z + yNorm * uWindowBounds.y - aRainTail * streakLen;`,
      );
  };
  rainMat.customProgramCacheKey = () => 'window-rain-fall-v1';
  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.visible = false;
  rainLines.renderOrder = 2;
  group.add(rainLines);

  // 1C. Exterior + Window-Sill Mist Wisps (soft radial Points driven by GPU shader uniform)
  const mistCount = 22;
  const mistPositions = new Float32Array(mistCount * 3);
  const mistIndices = new Float32Array(mistCount);
  for (let i = 0; i < mistCount; i++) {
    const isInteriorSill = i >= 16;
    const mx = (nextRand() - 0.5) * (width * (isInteriorSill ? 0.95 : 1.05));
    const my = sillY + (isInteriorSill ? 0.05 + nextRand() * 0.55 : nextRand() * height * 0.85);
    const mz = isInteriorSill ? 0.18 + nextRand() * 0.65 : -0.16 + nextRand() * 0.11;
    mistPositions[i * 3] = mx;
    mistPositions[i * 3 + 1] = my;
    mistPositions[i * 3 + 2] = mz;
    mistIndices[i] = i;
  }
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute('position', new THREE.BufferAttribute(mistPositions, 3));
  mistGeo.setAttribute('aMistIndex', new THREE.BufferAttribute(mistIndices, 1));
  mistGeo.computeBoundingSphere();
  if (mistGeo.boundingSphere) {
    mistGeo.boundingSphere.radius += 0.65;
  }
  const mistTimeUniform = { value: 0 };
  const mistMat = new THREE.PointsMaterial({
    color: 0xc8dbf7,
    map: textures.mistPuffTex ?? getScopedMistTexture(textures),
    size: 0.68,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  mistMat.onBeforeCompile = (shader) => {
    shader.uniforms.uElapsed = mistTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aMistIndex;\nuniform float uElapsed;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\ntransformed.x += sin(uElapsed * 0.38 + aMistIndex * 1.9) * 0.18;\ntransformed.y += cos(uElapsed * 0.29 + aMistIndex * 1.3) * 0.09;',
      );
  };
  mistMat.customProgramCacheKey = () => 'window-mist-drift-v1';
  const mistPoints = new THREE.Points(mistGeo, mistMat);
  mistPoints.visible = false;
  mistPoints.renderOrder = 2;
  group.add(mistPoints);

  // 2. White architectural window casing / sill / jambs
  const frameThick = 0.09;
  const frameDepth = 0.14;
  const topCasing = new THREE.Mesh(
    new THREE.BoxGeometry(width + frameThick * 2, frameThick, frameDepth),
    trimMat,
  );
  topCasing.position.set(0, sillY + height + frameThick * 0.4, 0.02);
  trimGroup.add(topCasing);

  const sillMesh = new THREE.Mesh(
    new THREE.BoxGeometry(width + frameThick * 2.4, 0.055, frameDepth + 0.06),
    trimMat,
  );
  sillMesh.position.set(0, sillY - 0.02, 0.04);
  trimGroup.add(sillMesh);

  for (const side of [-1, 1]) {
    const jamb = new THREE.Mesh(
      new THREE.BoxGeometry(frameThick, height + frameThick, frameDepth),
      trimMat,
    );
    jamb.position.set(side * (width * 0.5 + frameThick * 0.45), centerY, 0.02);
    trimGroup.add(jamb);
  }

  // Center sash mullion bar
  if (kind === 'venetian') {
    const midH = new THREE.Mesh(new THREE.BoxGeometry(width, 0.035, 0.04), trimMat);
    midH.position.set(0, centerY, -0.01);
    trimGroup.add(midH);
    const midV = new THREE.Mesh(new THREE.BoxGeometry(0.035, height, 0.04), trimMat);
    midV.position.set(0, centerY, -0.01);
    trimGroup.add(midV);
  } else if (kind === 'vertical') {
    const divider = new THREE.Mesh(new THREE.BoxGeometry(0.06, height, 0.06), trimMat);
    divider.position.set(0.12, centerY, 0.01);
    trimGroup.add(divider);
  } else {
    for (const mx of [-width / 6, width / 6]) {
      const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.032, height, 0.045), trimMat);
      vBar.position.set(mx, centerY, 0.0);
      trimGroup.add(vBar);
    }
    for (let r = 1; r <= 3; r++) {
      const my = sillY + (height * r) / 4;
      const hBar = new THREE.Mesh(new THREE.BoxGeometry(width, 0.03, 0.045), trimMat);
      hBar.position.set(0, my, 0.0);
      trimGroup.add(hBar);
    }
  }

  // 3. Blind slats (Instanced Venetian horizontal or Patio vertical)
  const slatPivotGroup = new THREE.Group();
  const slatMeshes: THREE.Mesh[] = [];
  let slatInstanced: THREE.InstancedMesh | undefined;
  let slatCount: number | undefined;
  let currentTilt: number | undefined;
  let slatSpacing: number | undefined;
  let slatKind: 'venetian' | 'vertical' | undefined;

  const slatMat = new THREE.MeshStandardMaterial({
    color: 0xd9dde6,
    roughness: 0.65,
    metalness: 0.05,
    side: THREE.FrontSide,
  });

  if (kind === 'venetian') {
    slatCount = 24;
    slatSpacing = (height - 0.08) / slatCount;
    slatKind = 'venetian';
    currentTilt = 0.42;
    const slatGeo = new THREE.BoxGeometry(width - 0.08, 0.008, 0.042);
    slatInstanced = new THREE.InstancedMesh(slatGeo, slatMat, slatCount);
    updateSlatInstanceMatrices(
      slatInstanced,
      slatCount,
      slatSpacing,
      slatKind,
      width,
      height,
      sillY,
      currentTilt,
    );
    slatInstanced.computeBoundingSphere();
    slatPivotGroup.add(slatInstanced);

    for (const cx of [-width * 0.34, width * 0.34]) {
      const cord = new THREE.Mesh(
        new THREE.CylinderGeometry(0.003, 0.003, height - 0.06, 4),
        trimMat,
      );
      cord.position.set(cx, centerY, 0.03);
      trimGroup.add(cord);
    }
  } else if (kind === 'vertical') {
    slatCount = 22;
    slatSpacing = (width - 0.1) / slatCount;
    slatKind = 'vertical';
    currentTilt = 0.48;
    const slatGeo = new THREE.BoxGeometry(0.075, height - 0.08, 0.008);
    slatInstanced = new THREE.InstancedMesh(slatGeo, slatMat, slatCount);
    updateSlatInstanceMatrices(
      slatInstanced,
      slatCount,
      slatSpacing,
      slatKind,
      width,
      height,
      sillY,
      currentTilt,
    );
    slatInstanced.computeBoundingSphere();
    slatPivotGroup.add(slatInstanced);
  } else {
    slatMat.dispose();
  }
  addBatchedChildren(group, trimGroup);
  group.add(slatPivotGroup);

  if (hasCurtains) {
    const curtainMat = new THREE.MeshStandardMaterial({
      color: 0x262933,
      roughness: 0.9,
      metalness: 0.01,
    });
    const curtainGroup = new THREE.Group();
    for (const side of [-1, 1]) {
      const drape = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, height + 0.35, 0.1),
        curtainMat,
      );
      drape.position.set(side * (width * 0.5 + 0.18), centerY - 0.08, 0.07);
      curtainGroup.add(drape);
    }
    addBatchedChildren(group, curtainGroup);
  }

  // 4. Volumetric God-Ray Shafts angling inward (+Z) and downward (-Y)
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x578ff0,
    map: textures.beamTex,
    transparent: true,
    opacity: 0.25,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const beamGroup = new THREE.Group();
  const shaftLength = kind === 'mullion' ? 5.2 : 3.9;
  const numPlanes: number = kind === 'mullion' ? 4 : 3;
  for (let b = 0; b < numPlanes; b++) {
    const offset = numPlanes <= 1 ? 0 : (b / (numPlanes - 1) - 0.5) * (width * 0.62);
    const shaftGeo = new THREE.PlaneGeometry(width * 0.56, shaftLength);
    shaftGeo.translate(0, -shaftLength * 0.5, 0);
    const shaft = new THREE.Mesh(shaftGeo, beamMat);
    shaft.position.set(offset, centerY + height * 0.24 - b * 0.08, 0.05);
    shaft.rotation.x = -1.06;
    shaft.rotation.y = (b - (numPlanes - 1) * 0.5) * 0.08;
    shaft.renderOrder = 4;
    beamGroup.add(shaft);
  }
  addBatchedChildren(group, beamGroup);

  // 5. Slatted Floor Light Patch projected onto interior floor (+Z)
  let floorPatchMat: THREE.MeshBasicMaterial | null = null;
  if (hasFloorPatch) {
    const cookie =
      kind === 'venetian'
        ? textures.horizCookie
        : kind === 'vertical'
          ? textures.vertCookie
          : textures.mullionCookie;

    floorPatchMat = new THREE.MeshBasicMaterial({
      color: 0x4a83e8,
      map: cookie,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const patchDepth = kind === 'mullion' ? 4.1 : 3.1;
    const floorPatch = new THREE.Mesh(
      new THREE.PlaneGeometry(width * 1.18, patchDepth),
      floorPatchMat,
    );
    floorPatch.rotation.x = -Math.PI / 2;
    floorPatch.position.set(0, 0.025, patchDepth * 0.52 + 0.18);
    floorPatch.renderOrder = 3;
    group.add(floorPatch);
  }

  // 6. Localized Window Bounce PointLight
  const bounceLight = new THREE.PointLight(0x4a83e8, 1.8, 13.5, 1.45);
  bounceLight.position.set(0, centerY, 0.75);
  group.add(bounceLight);

  return {
    group,
    skyMat,
    slatPivotGroup,
    slatMeshes,
    slatInstanced,
    slatCount,
    currentTilt,
    slatSpacing,
    slatKind,
    beamMat,
    floorPatchMat,
    bounceLight,
    rainLines,
    rainMat,
    rainSeeds: new Float32Array(0),
    rainTimeUniform,
    rainDriftXUniform,
    rainIntensityUniform,
    rainWindLeanUniform,
    rainPhaseY: 0,
    rainPhaseX: 0,
    mistPoints,
    mistMat,
    mistBasePositions: new Float32Array(0),
    mistTimeUniform,
    width,
    height,
    sillY,
    kind,
    facing,
  };
}

const _skyColor = new THREE.Color();
const _beamColor = new THREE.Color();
const _mistTint = new THREE.Color(0xdce8fa);

export function updateWindowAssembly(
  win: WindowAssembly,
  atmo: AtmosphereState,
  blindsOpen: boolean,
  dt: number,
  rainIntensity = 0,
  mistIntensity = 0,
  windLeanRad = 0.12,
  elapsedSec = 0,
  lightningBoost = 0,
): void {
  _skyColor.set(atmo.windowGlowHex);
  _beamColor.set(atmo.sunBeamHex);

  let directionalBoost = 1.0;
  if (atmo.presetMatch === 'pagi') {
    directionalBoost = win.facing === 'east' ? 1.32 : win.facing === 'north' ? 0.95 : 0.82;
  } else if (atmo.presetMatch === 'sore') {
    directionalBoost = win.facing === 'west' ? 1.32 : win.facing === 'east' ? 0.92 : 0.88;
  }

  const blindFactor = win.kind === 'mullion' ? 1.0 : blindsOpen ? 1.0 : 0.42;

  win.skyMat.color.copy(_skyColor);
  win.skyMat.emissive.copy(_skyColor);
  win.skyMat.emissiveIntensity =
    0.16 * atmo.windowGlowIntensity * directionalBoost + lightningBoost * 0.65;

  if (win.slatInstanced && win.slatCount && win.slatSpacing !== undefined && win.slatKind) {
    const targetTilt =
      win.slatKind === 'venetian'
        ? blindsOpen
          ? 0.34
          : 1.36
        : blindsOpen
          ? 0.55
          : 0.12;
    const prevTilt = win.currentTilt ?? targetTilt;
    if (Math.abs(prevTilt - targetTilt) > 0.0008) {
      let nextTilt = THREE.MathUtils.damp(prevTilt, targetTilt, 8, dt);
      if (Math.abs(nextTilt - targetTilt) <= 0.0008) {
        nextTilt = targetTilt;
      }
      win.currentTilt = nextTilt;
      updateSlatInstanceMatrices(
        win.slatInstanced,
        win.slatCount,
        win.slatSpacing,
        win.slatKind,
        win.width,
        win.height,
        win.sillY,
        nextTilt,
      );
    }
  }

  const shaftFactor = win.kind === 'mullion' ? 1.15 : 0.85;
  win.beamMat.color.copy(_beamColor);
  win.beamMat.opacity = Math.min(
    0.72,
    atmo.sunBeamOpacity * directionalBoost * blindFactor * shaftFactor * 0.72,
  );

  if (win.floorPatchMat) {
    win.floorPatchMat.color.copy(_beamColor);
    win.floorPatchMat.opacity = Math.min(
      0.78,
      (0.22 + atmo.sunBeamOpacity * 0.78) * directionalBoost * blindFactor,
    );
  }

  win.bounceLight.color.copy(_skyColor);
  win.bounceLight.intensity =
    (atmo.windowGlowIntensity * directionalBoost + lightningBoost * 1.8) *
    (0.55 + blindFactor * 0.65);

  // Animate exterior rain streaks when raining (zero CPU loop / zero buffer upload via shader uniforms)
  if (rainIntensity > 0.02) {
    win.rainLines.visible = true;
    win.rainMat.opacity = Math.min(0.75, rainIntensity * 0.68);
    const speedMul = 0.75 + rainIntensity * 0.55;
    const dxLean = Math.sin(windLeanRad);
    const nextPhaseY = dt > 0 ? (win.rainPhaseY ?? 0) + dt * speedMul : elapsedSec * speedMul;
    const nextPhaseX =
      dt > 0 ? (win.rainPhaseX ?? 0) + dt * speedMul * dxLean : nextPhaseY * dxLean;
    win.rainPhaseY = nextPhaseY;
    win.rainPhaseX = nextPhaseX;
    if (win.rainTimeUniform) win.rainTimeUniform.value = nextPhaseY;
    if (win.rainDriftXUniform) win.rainDriftXUniform.value = nextPhaseX;
    if (win.rainIntensityUniform) win.rainIntensityUniform.value = rainIntensity;
    if (win.rainWindLeanUniform) win.rainWindLeanUniform.value = windLeanRad;
  } else {
    win.rainLines.visible = false;
  }

  // Animate drifting mist wisps outside window & near sill (zero CPU loop via shader uniform)
  if (mistIntensity > 0.04) {
    win.mistPoints.visible = true;
    win.mistMat.opacity = Math.min(0.56, mistIntensity * 0.48);
    win.mistMat.color.copy(_skyColor).lerp(_mistTint, 0.55);
    if (win.mistTimeUniform) {
      win.mistTimeUniform.value = elapsedSec;
    }
  } else {
    win.mistPoints.visible = false;
  }
}
