import * as THREE from 'three';
import { AtmosphereState } from './lightingModel';
import {
  batchGroupMeshes,
  mergeAndDispose,
  normalizeForMerge,
  stampVertexColor,
} from './furnitureBuilder';

export interface OutdoorWorldRig {
  group: THREE.Group;
  skyDome: THREE.Mesh;
  skyGeo: THREE.BufferGeometry;
  skyBaseDirections: Float32Array;
  sunDisc: THREE.Mesh;
  sunGlowMat: THREE.MeshBasicMaterial;
  lawnMat: THREE.MeshStandardMaterial;
  patioMat: THREE.MeshStandardMaterial;
  swayingTrees: Array<{ group: THREE.Group; phase: number; amp: number }>;
  treeTimeUniform?: { value: number };
  treeWindUniform?: { value: number };
  neighborWindowMats: THREE.MeshStandardMaterial[];
  streetLampMat: THREE.MeshStandardMaterial;
  streetGlowPoolMat: THREE.MeshBasicMaterial;
  yardRain: THREE.LineSegments;
  yardRainMat: THREE.LineBasicMaterial;
  yardRainSeeds: Float32Array;
  yardRainTimeUniform?: { value: number };
  yardRainIntensityUniform?: { value: number };
  yardRainPhase?: number;
  yardMist: THREE.Points;
  yardMistMat: THREE.PointsMaterial;
  yardMistBase: Float32Array;
  yardMistTimeUniform?: { value: number };
  lastSkyPresetMatch?: AtmosphereState['presetMatch'];
  lastSkyWindowGlowHex?: string;
  lastSkyHemiSkyHex?: string;
  lastSkyFogHex?: string;
  lastSkyBeamHex?: string;
  lastSkySunElQ?: number;
  lastSkySunAzQ?: number;
  lastSkyRainQ?: number;
  lastSkyLightningQ?: number;
}

type CardinalSector = 'north' | 'south' | 'east' | 'west';
const CARDINAL_SECTORS: readonly CardinalSector[] = ['north', 'south', 'east', 'west'];

function classifyOutdoorSector(x: number, z: number): CardinalSector {
  const dx = x - 1.0;
  const dz = z + 1.15;
  if (Math.abs(dx) > Math.abs(dz)) {
    return dx < 0 ? 'west' : 'east';
  }
  return dz < 0 ? 'north' : 'south';
}

function isMergeableOutdoorMatte(mat: THREE.Material): mat is THREE.MeshStandardMaterial {
  if (mat.constructor !== THREE.MeshStandardMaterial) return false;
  const std = mat as THREE.MeshStandardMaterial;
  const hasEmissive =
    std.emissiveIntensity > 0 &&
    (std.emissive.r > 0 || std.emissive.g > 0 || std.emissive.b > 0);
  if (
    std.transparent ||
    std.vertexColors ||
    std.polygonOffset ||
    std.side !== THREE.FrontSide ||
    hasEmissive ||
    std.metalness > 0.15
  ) {
    return false;
  }
  return (
    !std.map &&
    !std.bumpMap &&
    !std.emissiveMap &&
    !std.alphaMap &&
    !std.roughnessMap &&
    !std.metalnessMap &&
    !std.normalMap &&
    !std.aoMap &&
    !std.lightMap &&
    !std.envMap
  );
}

const _zenithCol = new THREE.Color();
const _horizonCol = new THREE.Color();
const _nadirCol = new THREE.Color();
const _sunTint = new THREE.Color();
const _tmpCol = new THREE.Color();
const _sunDir = new THREE.Vector3();
const _lightningHorizon = new THREE.Color(0xdbe8ff);
const _lightningZenith = new THREE.Color(0x9cbcf5);
const _yardMistTint = new THREE.Color(0xdbe8fa);

function createSoftGlowCanvasTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  g.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  g.addColorStop(0.28, 'rgba(235, 244, 255, 0.48)');
  g.addColorStop(0.65, 'rgba(195, 218, 250, 0.14)');
  g.addColorStop(1, 'rgba(160, 190, 240, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createGrassBumpTexture(maxAnisotropy = 4): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#787878';
  ctx.fillRect(0, 0, 128, 128);
  let seed = 419;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 900; i++) {
    const x = rand() * 128;
    const y = rand() * 128;
    const v = Math.floor(95 + rand() * 75);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 2, 3);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(28, 28);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Builds a multi-part 3D suburban tree (tapered trunk, main limbs, angled sub-branches,
 * fine twigs, and sparse twilight leaf/twig clusters) so looking closely or zooming through
 * any window reveals authentic 3D depth & parallax instead of a flat 2D backdrop.
 */
function buildProcedural3DTree(
  seedInit: number,
  heightScale: number,
  barkMat: THREE.Material,
  canopyMat: THREE.Material,
  isEvergreen = false,
): THREE.Group {
  const g = new THREE.Group();
  let s = seedInit;
  const rand = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  if (isEvergreen) {
    const trunkH = 2.6 * heightScale;
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.09 * heightScale, 0.21 * heightScale, trunkH, 8),
      barkMat,
    );
    trunk.position.y = trunkH * 0.5;
    g.add(trunk);

    for (let tier = 0; tier < 4; tier++) {
      const r = (1.55 - tier * 0.28) * heightScale;
      const h = (1.65 - tier * 0.16) * heightScale;
      const cone = new THREE.Mesh(new THREE.ConeGeometry(r, h, 9), canopyMat);
      cone.position.y = (1.55 + tier * 0.95) * heightScale;
      cone.rotation.y = tier * 0.7;
      g.add(cone);
    }
    return g;
  }

  // Deciduous suburban tree: grounded root flare + tapered trunk + 4 primary boughs + sub-twigs + twilight leaf puffs
  const trunkH = 2.45 * heightScale;
  const rootFlare = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18 * heightScale, 0.3 * heightScale, 0.42 * heightScale, 8),
    barkMat,
  );
  rootFlare.position.y = 0.21 * heightScale;
  g.add(rootFlare);

  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.12 * heightScale, 0.21 * heightScale, trunkH, 8),
    barkMat,
  );
  trunk.position.y = trunkH * 0.5 + 0.15 * heightScale;
  trunk.rotation.z = (rand() - 0.5) * 0.08;
  g.add(trunk);

  const limbCount = 5;
  for (let b = 0; b < limbCount; b++) {
    const az = (b / limbCount) * Math.PI * 2 + rand() * 0.45;
    const tilt = 0.42 + rand() * 0.32;
    const limbLen = (1.9 + rand() * 0.75) * heightScale;

    const limbPivot = new THREE.Group();
    limbPivot.position.set(0, trunkH * (0.76 + rand() * 0.18), 0);
    limbPivot.rotation.y = az;
    limbPivot.rotation.z = tilt;

    const limb = new THREE.Mesh(
      new THREE.CylinderGeometry(0.038 * heightScale, 0.095 * heightScale, limbLen, 7),
      barkMat,
    );
    limb.position.y = limbLen * 0.5;
    limbPivot.add(limb);

    // 2 secondary forked branches per limb
    for (const forkSide of [-1, 1]) {
      const subLen = limbLen * (0.58 + rand() * 0.18);
      const subPivot = new THREE.Group();
      subPivot.position.set(0, limbLen * (0.62 + rand() * 0.2), 0);
      subPivot.rotation.z = forkSide * (0.38 + rand() * 0.22);
      subPivot.rotation.x = (rand() - 0.5) * 0.45;

      const sub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.016 * heightScale, 0.038 * heightScale, subLen, 6),
        barkMat,
      );
      sub.position.y = subLen * 0.5;
      subPivot.add(sub);

      // Twilight canopy foliage cluster at branch tip
      const puff = new THREE.Mesh(
        new THREE.DodecahedronGeometry((0.68 + rand() * 0.28) * heightScale, 1),
        canopyMat,
      );
      puff.scale.set(1.25, 0.72, 1.15);
      puff.position.y = subLen * 0.92;
      subPivot.add(puff);

      limbPivot.add(subPivot);
    }

    g.add(limbPivot);
  }

  return g;
}

/**
 * Builds a 3D neighboring suburban two-story/ranch house with pitched roof, eaves,
 * chimney, and warmly/coolly lit distant windows across the yard fence.
 */
function buildNeighborHouse3D(
  width: number,
  height: number,
  depth: number,
  sidingColor: number,
  roofMat: THREE.Material,
  trimMat: THREE.Material,
  winMat: THREE.Material,
  chimneyMat?: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();

  const sidingMat = new THREE.MeshStandardMaterial({
    color: sidingColor,
    roughness: 0.88,
    metalness: 0.02,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), sidingMat);
  body.position.y = height * 0.5;
  g.add(body);

  // Gabled pitched roof extruded cleanly along X
  const roofOverhang = 0.42;
  const roofPeak = 1.65;
  const halfD = depth * 0.5 + roofOverhang;
  const roofShape = new THREE.Shape();
  roofShape.moveTo(-halfD, 0);
  roofShape.lineTo(halfD, 0);
  roofShape.lineTo(0, roofPeak);
  roofShape.closePath();

  const roofGeo = new THREE.ExtrudeGeometry(roofShape, {
    depth: width + roofOverhang * 2,
    bevelEnabled: false,
  });
  roofGeo.rotateY(Math.PI / 2);
  roofGeo.translate(-(width * 0.5 + roofOverhang), height - 0.04, 0);
  const roof = new THREE.Mesh(roofGeo, roofMat);
  g.add(roof);

  // Brick chimney
  const chimney = new THREE.Mesh(
    new THREE.BoxGeometry(0.68, roofPeak + 0.85, 0.68),
    chimneyMat ?? new THREE.MeshStandardMaterial({ color: 0x3b2a26, roughness: 0.9 }),
  );
  chimney.position.set(width * 0.26, height + roofPeak * 0.45, -depth * 0.15);
  g.add(chimney);

  // Distant framed windows on front & back facades
  for (const zSign of [-1, 1]) {
    for (const wx of [-width * 0.28, width * 0.24]) {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.18, 1.32, 0.08), trimMat);
      frame.position.set(wx, height * 0.54, zSign * (depth * 0.5 + 0.02));
      g.add(frame);

      const pane = new THREE.Mesh(new THREE.BoxGeometry(1.02, 1.16, 0.1), winMat);
      pane.position.set(wx, height * 0.54, zSign * (depth * 0.5 + 0.025));
      g.add(pane);
    }
  }

  return g;
}

export function buildOutdoorWorld(maxAnisotropy = 4): OutdoorWorldRig {
  const group = new THREE.Group();
  const glowTex = createSoftGlowCanvasTexture();
  const grassBump = createGrassBumpTexture(maxAnisotropy);

  // 1. True 3D Atmospheric Sky Dome (vertex-colored smooth vertical & solar-azimuth gradient)
  const skyGeo = new THREE.SphereGeometry(92, 32, 20);
  const posAttr = skyGeo.getAttribute('position') as THREE.BufferAttribute;
  const vCount = posAttr.count;
  const skyColors = new Float32Array(vCount * 3);
  const skyBaseDirections = new Float32Array(vCount * 3);
  const tmpV = new THREE.Vector3();
  for (let i = 0; i < vCount; i++) {
    tmpV.fromBufferAttribute(posAttr, i).normalize();
    skyBaseDirections[i * 3] = tmpV.x;
    skyBaseDirections[i * 3 + 1] = tmpV.y;
    skyBaseDirections[i * 3 + 2] = tmpV.z;
    skyColors[i * 3] = 0.08;
    skyColors[i * 3 + 1] = 0.15;
    skyColors[i * 3 + 2] = 0.32;
  }
  skyGeo.setAttribute('color', new THREE.BufferAttribute(skyColors, 3));

  const skyDomeMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyDomeMat);
  skyDome.renderOrder = -10;
  group.add(skyDome);

  // Soft volumetric sun / dawn horizon aura disc
  const sunGlowMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    color: 0x6ea6ff,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const sunDisc = new THREE.Mesh(new THREE.PlaneGeometry(36, 36), sunGlowMat);
  sunDisc.renderOrder = -9;
  group.add(sunDisc);

  // 2. Ground Lawn Terrain surrounding the house (carved/layered cleanly below y = -0.06 so indoor floors at y=0 never Z-fight)
  const lawnMat = new THREE.MeshStandardMaterial({
    color: 0x1d2b24,
    bumpMap: grassBump,
    bumpScale: 0.035,
    roughness: 0.94,
    metalness: 0.02,
  });
  const lawn = new THREE.Mesh(new THREE.CircleGeometry(88, 36), lawnMat);
  lawn.rotation.x = -Math.PI / 2;
  lawn.position.set(1, -0.09, -1);
  lawn.receiveShadow = true;
  group.add(lawn);

  // 4 cardinal sector containers for true 3D frustum culling (N/S/E/W around house center)
  const sectorGroups: Record<CardinalSector, THREE.Group> = {
    north: new THREE.Group(),
    south: new THREE.Group(),
    east: new THREE.Group(),
    west: new THREE.Group(),
  };
  const sectorStaticGroups: Record<CardinalSector, THREE.Group> = {
    north: new THREE.Group(),
    south: new THREE.Group(),
    east: new THREE.Group(),
    west: new THREE.Group(),
  };
  for (const sec of CARDINAL_SECTORS) {
    sectorGroups[sec].name = `outdoor-sector-${sec}`;
    group.add(sectorGroups[sec]);
  }

  // Concrete backyard patio slab outside Dining/Kitchen sliding door + front entry walkway
  const patioMat = new THREE.MeshStandardMaterial({
    color: 0x4d545e,
    roughness: 0.78,
    metalness: 0.06,
  });
  const backPatio = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.07, 3.8), patioMat);
  backPatio.position.set(1.1, -0.065, -6.45);
  backPatio.receiveShadow = true;
  sectorStaticGroups.north.add(backPatio);

  // Stepping stones leading from back patio into backyard garden
  for (let i = 0; i < 5; i++) {
    const stone = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.36, 0.05, 8), patioMat);
    stone.position.set(1.5 + Math.sin(i * 0.9) * 0.45, -0.055, -8.8 - i * 1.15);
    sectorStaticGroups.north.add(stone);
  }

  // Front walkway & neighborhood asphalt street at South z = +16.5
  const frontWalk = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.06, 7.5), patioMat);
  frontWalk.position.set(-0.45, -0.068, 11.3);
  sectorStaticGroups.south.add(frontWalk);

  const streetMat = new THREE.MeshStandardMaterial({
    color: 0x1c2028,
    roughness: 0.72,
    metalness: 0.08,
  });
  const street = new THREE.Mesh(new THREE.BoxGeometry(96, 0.06, 6.8), streetMat);
  street.position.set(0, -0.072, 18.6);
  sectorStaticGroups.south.add(street);

  // 3. Exterior Window Flowerbeds & Low Evergreen Shrubs right outside Bedroom, Living & Study windows!
  const mulchMat = new THREE.MeshStandardMaterial({ color: 0x241c17, roughness: 0.96 });
  const shrubMat = new THREE.MeshStandardMaterial({ color: 0x1e3328, roughness: 0.86 });
  const barkMat = new THREE.MeshStandardMaterial({ color: 0x2a211b, roughness: 0.92 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0x1c2c27, roughness: 0.88 });
  const pineMat = new THREE.MeshStandardMaterial({ color: 0x172822, roughness: 0.86 });

  // Bedroom exterior garden bed under North window (x: -6.8..-2.2, z: -10.65)
  const bedGarden = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.08, 1.35), mulchMat);
  bedGarden.position.set(-4.4, -0.05, -10.55);
  sectorStaticGroups.north.add(bedGarden);

  const shrubPlacements: Array<[number, number, number]> = [
    [-5.55, -10.55, 0.42],
    [-4.85, -10.72, 0.34],
    [-3.45, -10.62, 0.45],
    [-2.75, -10.48, 0.36],
    [-8.95, 3.25, 0.46],
    [-9.05, 5.55, 0.42],
    [11.05, -3.15, 0.44],
    [11.12, 1.25, 0.4],
    [4.65, -5.25, 0.42],
  ];
  for (const [sx, sz, sr] of shrubPlacements) {
    const bush = new THREE.Group();
    bush.position.set(sx, -0.04, sz);
    for (let k = 0; k < 3; k++) {
      const lobe = new THREE.Mesh(new THREE.DodecahedronGeometry(sr * (0.82 + k * 0.12), 1), shrubMat);
      lobe.scale.set(1.2, 0.72, 1.1);
      lobe.position.set((k - 1) * sr * 0.55, sr * 0.48, (k % 2) * 0.12);
      bush.add(lobe);
    }
    sectorStaticGroups[classifyOutdoorSector(sx, sz)].add(bush);
  }

  // 4. True 3D Wooden Privacy Fence (Per-sector Instanced vertical cedar pickets + horizontal rails + posts)
  const fenceWoodMat = new THREE.MeshStandardMaterial({
    color: 0x3b322a,
    roughness: 0.9,
    metalness: 0.02,
  });

  interface FenceSegmentSpec {
    sector: CardinalSector;
    x0: number;
    z0: number;
    x1: number;
    z1: number;
  }
  const fenceRuns: FenceSegmentSpec[] = [
    // North backyard fence visible directly outside Bedroom, Dining Patio & Lantai 2 North windows!
    { sector: 'north', x0: -14.8, z0: -16.2, x1: 16.8, z1: -16.2 },
    // West side yard fence visible outside Living Room Venetian window!
    { sector: 'west', x0: -14.8, z0: -16.2, x1: -14.8, z1: 8.5 },
    // East side yard fence visible outside Study god-ray windows & Lantai 2 East window!
    { sector: 'east', x0: 16.8, z0: -16.2, x1: 16.8, z1: 8.5 },
  ];

  const picketWidth = 0.135;
  const picketGap = 0.16;
  const fenceH = 1.88;
  const picketGeo = new THREE.BoxGeometry(picketWidth, fenceH, 0.024);
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();

  for (const run of fenceRuns) {
    const dx = run.x1 - run.x0;
    const dz = run.z1 - run.z0;
    const len = Math.hypot(dx, dz);
    const ang = Math.atan2(dz, dx);
    const cx = (run.x0 + run.x1) * 0.5;
    const cz = (run.z0 + run.z1) * 0.5;

    // 2 Horizontal structural rails (kept on fenceWoodMat for exact parity with pickets)
    for (const ry of [0.42, 1.44]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.07, 0.05), fenceWoodMat);
      rail.position.set(cx, ry - 0.06, cz);
      rail.rotation.y = -ang;
      sectorStaticGroups[run.sector].add(rail);
    }

    // 4x4 Fence posts every ~2.6m
    const postCount = Math.max(2, Math.round(len / 2.6));
    for (let k = 0; k <= postCount; k++) {
      const f = k / postCount;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.11, fenceH + 0.12, 0.11), fenceWoodMat);
      post.position.set(run.x0 + dx * f, fenceH * 0.5 - 0.03, run.z0 + dz * f);
      sectorStaticGroups[run.sector].add(post);
    }

    const count = Math.floor(len / picketGap);
    const picketInst = new THREE.InstancedMesh(picketGeo, fenceWoodMat, count);
    for (let i = 0; i < count; i++) {
      const f = (i + 0.5) / count;
      dummy.position.set(
        run.x0 + dx * f,
        fenceH * 0.5 - 0.06 + ((i * 7) % 3) * 0.008,
        run.z0 + dz * f,
      );
      dummy.rotation.set(0, -ang, 0);
      dummy.scale.set(1, 0.98 + ((i * 13) % 5) * 0.008, 1);
      dummy.updateMatrix();
      picketInst.setMatrixAt(i, dummy.matrix);

      const shade = 0.88 + ((i * 19) % 7) * 0.035;
      tint.setRGB(shade, shade * 0.97, shade * 0.94);
      picketInst.setColorAt(i, tint);
    }
    picketInst.instanceMatrix.needsUpdate = true;
    if (picketInst.instanceColor) picketInst.instanceColor.needsUpdate = true;
    picketInst.computeBoundingSphere();
    sectorGroups[run.sector].add(picketInst);
  }

  // 5. Multi-Part 3D Suburban Trees at Near, Mid & Far Depths (with gentle wind sway!)
  const swayingTrees: Array<{ group: THREE.Group; phase: number; amp: number }> = [];
  const treeSpecs: Array<{
    x: number;
    z: number;
    scale: number;
    evergreen: boolean;
    seed: number;
  }> = [
    // Outside Bedroom North Venetian window (x = -4.25, z = -9.8): near foreground, mid-left & mid-right!
    { x: -3.55, z: -12.1, scale: 1.16, evergreen: false, seed: 157 },
    { x: -5.65, z: -13.1, scale: 1.28, evergreen: false, seed: 101 },
    { x: -2.45, z: -14.4, scale: 1.08, evergreen: false, seed: 203 },
    { x: -8.8, z: -14.8, scale: 1.38, evergreen: true, seed: 307 },
    // Outside Dining Patio & Lantai 2 North window (x = 1.65, z = -4.5)
    { x: 0.35, z: -12.6, scale: 1.32, evergreen: false, seed: 409 },
    { x: 4.45, z: -13.8, scale: 1.42, evergreen: true, seed: 511 },
    { x: 8.6, z: -14.2, scale: 1.22, evergreen: false, seed: 613 },
    // Outside Living Room West Venetian window (x = -8.2, z = 4.4)
    { x: -12.4, z: 3.1, scale: 1.34, evergreen: false, seed: 719 },
    { x: -13.2, z: 6.8, scale: 1.18, evergreen: true, seed: 823 },
    { x: -12.8, z: -2.4, scale: 1.25, evergreen: false, seed: 929 },
    // Outside Study East Mullioned windows & Lantai 2 East window (x = 10.2 / 4.4)
    { x: 13.8, z: -2.8, scale: 1.36, evergreen: false, seed: 1031 },
    { x: 14.5, z: 1.4, scale: 1.24, evergreen: true, seed: 1137 },
    { x: 11.2, z: 6.2, scale: 1.15, evergreen: false, seed: 1249 },
    // Distant background grove beyond fences
    { x: -11.5, z: -22.5, scale: 1.65, evergreen: true, seed: 1361 },
    { x: 6.5, z: -24.0, scale: 1.72, evergreen: false, seed: 1471 },
    { x: 20.5, z: -9.5, scale: 1.6, evergreen: true, seed: 1583 },
  ];

  const swayTimeUniform = { value: 0 };
  const swayWindUniform = { value: 1 };

  const applyTreeSwayShader = (mat: THREE.MeshStandardMaterial, cacheKey: string) => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uElapsed = swayTimeUniform;
      shader.uniforms.uWindBoost = swayWindUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute vec3 aTreeRoot;\nattribute vec2 aTreeSway;\nuniform float uElapsed;\nuniform float uWindBoost;',
        )
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          float swayRz = sin(uElapsed * 0.85 + aTreeSway.x) * aTreeSway.y * uWindBoost;
          float swayRx = cos(uElapsed * 0.62 + aTreeSway.x * 0.7) * aTreeSway.y * 0.65 * uWindBoost;
          float swayCz = cos(swayRz); float swaySz = sin(swayRz);
          float swayCx = cos(swayRx); float swaySx = sin(swayRx);
          vec3 swayNormRx = vec3(objectNormal.x, objectNormal.y * swayCx - objectNormal.z * swaySx, objectNormal.y * swaySx + objectNormal.z * swayCx);
          objectNormal = vec3(swayNormRx.x * swayCz - swayNormRx.y * swaySz, swayNormRx.x * swaySz + swayNormRx.y * swayCz, swayNormRx.z);`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vec3 swayRel = transformed - aTreeRoot;
          vec3 swayRxp = vec3(swayRel.x, swayRel.y * swayCx - swayRel.z * swaySx, swayRel.y * swaySx + swayRel.z * swayCx);
          transformed = aTreeRoot + vec3(swayRxp.x * swayCz - swayRxp.y * swaySz, swayRxp.x * swaySz + swayRxp.y * swayCz, swayRxp.z);`,
        );
    };
    mat.customProgramCacheKey = () => cacheKey;
  };

  const treeBarkMat = new THREE.MeshStandardMaterial({ color: 0x2a211b, roughness: 0.92 });
  applyTreeSwayShader(treeBarkMat, 'tree-bark-sway-v2');
  const treeCanopyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.87,
  });
  applyTreeSwayShader(treeCanopyMat, 'tree-canopy-sway-v2');

  const sectorBarkGeos: Record<CardinalSector, THREE.BufferGeometry[]> = {
    north: [],
    south: [],
    east: [],
    west: [],
  };
  const sectorCanopyGeos: Record<CardinalSector, THREE.BufferGeometry[]> = {
    north: [],
    south: [],
    east: [],
    west: [],
  };
  const sectorBarkMaxPad: Record<CardinalSector, number> = { north: 0.85, south: 0.85, east: 0.85, west: 0.85 };
  const sectorCanopyMaxPad: Record<CardinalSector, number> = { north: 0.85, south: 0.85, east: 0.85, west: 0.85 };

  const stampTreeSwayAttrs = (
    geo: THREE.BufferGeometry,
    rx: number,
    ry: number,
    rz: number,
    phase: number,
    amp: number,
  ): number => {
    const pos = geo.getAttribute('position');
    const count = pos.count;
    const roots = new Float32Array(count * 3);
    const sways = new Float32Array(count * 2);
    let maxRelDistSq = 0;
    for (let k = 0; k < count; k++) {
      roots[k * 3] = rx;
      roots[k * 3 + 1] = ry;
      roots[k * 3 + 2] = rz;
      sways[k * 2] = phase;
      sways[k * 2 + 1] = amp;
      const dx = pos.getX(k) - rx;
      const dy = pos.getY(k) - ry;
      const dz = pos.getZ(k) - rz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq > maxRelDistSq) maxRelDistSq = dSq;
    }
    geo.setAttribute('aTreeRoot', new THREE.BufferAttribute(roots, 3));
    geo.setAttribute('aTreeSway', new THREE.BufferAttribute(sways, 2));
    // Conservative peak storm sway radius pad (windBoost=2.45 at rain=1.0, plus 0.25m margin)
    const maxStormAngle = amp * 2.45 * Math.hypot(1, 0.65);
    return Math.max(0.85, Math.sqrt(maxRelDistSq) * Math.sin(maxStormAngle) + 0.25);
  };

  for (let i = 0; i < treeSpecs.length; i++) {
    const sp = treeSpecs[i];
    const sec = classifyOutdoorSector(sp.x, sp.z);
    const tGroup = buildProcedural3DTree(
      sp.seed,
      sp.scale,
      barkMat,
      sp.evergreen ? pineMat : canopyMat,
      sp.evergreen,
    );
    tGroup.position.set(sp.x, -0.08, sp.z);
    tGroup.rotation.y = (sp.seed % 628) / 100;
    tGroup.updateMatrixWorld(true);

    const phase = i * 1.37;
    const amp = 0.012 + (i % 3) * 0.004;
    const canopyHex = sp.evergreen ? 0x172822 : 0x1c2c27;

    tGroup.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.material === barkMat) {
        // All bark cylinders are indexed; preserve indexing to halve bark vertex buffers
        const gBaked = normalizeForMerge(obj.geometry, { keepIndex: true });
        gBaked.applyMatrix4(obj.matrixWorld);
        const pad = stampTreeSwayAttrs(gBaked, sp.x, -0.08, sp.z, phase, amp);
        if (pad > sectorBarkMaxPad[sec]) sectorBarkMaxPad[sec] = pad;
        sectorBarkGeos[sec].push(gBaked);
      } else {
        // Canopy mixes indexed ConeGeometry + non-indexed DodecahedronGeometry
        const gBaked = normalizeForMerge(obj.geometry);
        gBaked.applyMatrix4(obj.matrixWorld);
        const pad = stampTreeSwayAttrs(gBaked, sp.x, -0.08, sp.z, phase, amp);
        if (pad > sectorCanopyMaxPad[sec]) sectorCanopyMaxPad[sec] = pad;
        stampVertexColor(gBaked, canopyHex);
        sectorCanopyGeos[sec].push(gBaked);
      }
    });
  }

  let barkUsed = false;
  let canopyUsed = false;
  for (const sec of CARDINAL_SECTORS) {
    if (sectorBarkGeos[sec].length > 0) {
      const mergedBarkGeo = mergeAndDispose(sectorBarkGeos[sec]);
      mergedBarkGeo.computeBoundingSphere();
      if (mergedBarkGeo.boundingSphere) {
        mergedBarkGeo.boundingSphere.radius += sectorBarkMaxPad[sec];
      }
      sectorGroups[sec].add(new THREE.Mesh(mergedBarkGeo, treeBarkMat));
      barkUsed = true;
    }
    if (sectorCanopyGeos[sec].length > 0) {
      const mergedCanopyGeo = mergeAndDispose(sectorCanopyGeos[sec]);
      mergedCanopyGeo.computeBoundingSphere();
      if (mergedCanopyGeo.boundingSphere) {
        mergedCanopyGeo.boundingSphere.radius += sectorCanopyMaxPad[sec];
      }
      sectorGroups[sec].add(new THREE.Mesh(mergedCanopyGeo, treeCanopyMat));
      canopyUsed = true;
    }
  }
  if (!barkUsed) treeBarkMat.dispose();
  if (!canopyUsed) treeCanopyMat.dispose();
  canopyMat.dispose();
  pineMat.dispose();

  // 6. Neighboring 3D Suburban Houses across North, West & East fences
  const neighborRoofMat = new THREE.MeshStandardMaterial({
    color: 0x1e222b,
    roughness: 0.85,
  });
  const extTrimMat = new THREE.MeshStandardMaterial({
    color: 0xb9c0cc,
    roughness: 0.65,
  });
  const warmWinMat = new THREE.MeshStandardMaterial({
    color: 0xffe2a8,
    emissive: new THREE.Color(0xffaa44),
    emissiveIntensity: 0.75,
    roughness: 0.3,
  });
  const dimWinMat = new THREE.MeshStandardMaterial({
    color: 0x25354f,
    emissive: new THREE.Color(0x3a629c),
    emissiveIntensity: 0.25,
    roughness: 0.25,
  });
  const neighborWindowMats = [warmWinMat, dimWinMat];

  // Lower-story 3D sloped shingle lean-to roofs over Ground-Floor Study & Bedroom wings (visible from Lantai 2 windows!)
  const chimneyMat = new THREE.MeshStandardMaterial({ color: 0x3b2a26, roughness: 0.9 });
  const studyRoofShape = new THREE.Shape();
  studyRoofShape.moveTo(0, 0);
  studyRoofShape.lineTo(6.15, 0);
  studyRoofShape.lineTo(6.15, 0.11);
  studyRoofShape.lineTo(0, 0.72);
  studyRoofShape.closePath();
  const studyRoofGeo = new THREE.ExtrudeGeometry(studyRoofShape, {
    depth: 7.6,
    bevelEnabled: false,
  });
  studyRoofGeo.translate(4.38, 3.01, -4.8);
  const studyWingRoof = new THREE.Mesh(studyRoofGeo, neighborRoofMat);
  sectorStaticGroups.east.add(studyWingRoof);

  const studyFascia = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 7.64), extTrimMat);
  studyFascia.position.set(10.53, 3.06, -1.0);
  sectorStaticGroups.east.add(studyFascia);

  const bedRoofShape = new THREE.Shape();
  bedRoofShape.moveTo(-6.05, 0);
  bedRoofShape.lineTo(0, 0);
  bedRoofShape.lineTo(0, 0.68);
  bedRoofShape.lineTo(-6.05, 0.11);
  bedRoofShape.closePath();
  const bedRoofGeo = new THREE.ExtrudeGeometry(bedRoofShape, {
    depth: 5.7,
    bevelEnabled: false,
  });
  bedRoofGeo.translate(-2.35, 3.01, -10.1);
  const bedWingRoof = new THREE.Mesh(bedRoofGeo, neighborRoofMat);
  sectorStaticGroups.north.add(bedWingRoof);

  // North neighbor house visible beyond backyard fence from Bedroom, Dining & Lantai 2!
  const northHouse1 = buildNeighborHouse3D(
    9.2,
    4.6,
    6.8,
    0x3a4252,
    neighborRoofMat,
    extTrimMat,
    warmWinMat,
    chimneyMat,
  );
  northHouse1.position.set(-2.2, -0.08, -23.5);
  sectorStaticGroups.north.add(northHouse1);

  const northHouse2 = buildNeighborHouse3D(
    8.4,
    3.8,
    6.2,
    0x453f3c,
    neighborRoofMat,
    extTrimMat,
    dimWinMat,
    chimneyMat,
  );
  northHouse2.position.set(10.8, -0.08, -24.8);
  northHouse2.rotation.y = -0.08;
  sectorStaticGroups.north.add(northHouse2);

  // West neighbor house visible beyond Living Room West fence
  const westHouse = buildNeighborHouse3D(
    8.8,
    4.4,
    6.6,
    0x3c434d,
    neighborRoofMat,
    extTrimMat,
    warmWinMat,
    chimneyMat,
  );
  westHouse.position.set(-23.5, -0.08, 3.2);
  westHouse.rotation.y = Math.PI / 2;
  sectorStaticGroups.west.add(westHouse);

  // East neighbor house visible beyond Study & Lantai 2 East fence
  const eastHouse = buildNeighborHouse3D(
    9.4,
    4.8,
    6.8,
    0x414854,
    neighborRoofMat,
    extTrimMat,
    dimWinMat,
    chimneyMat,
  );
  eastHouse.position.set(25.2, -0.08, -1.8);
  eastHouse.rotation.y = -Math.PI / 2;
  sectorStaticGroups.east.add(eastHouse);

  // 7. Distant Suburban Wooden Utility / Streetlamp Pole
  const poleGroup = new THREE.Group();
  poleGroup.position.set(-9.5, -0.08, -15.6);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.11, 5.6, 8), barkMat);
  pole.position.y = 2.8;
  poleGroup.add(pole);

  const armMat = new THREE.MeshStandardMaterial({ color: 0x3a404c, roughness: 0.5, metalness: 0.5 });
  const arm = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 0.06), armMat);
  arm.position.set(0.48, 5.38, 0);
  poleGroup.add(arm);

  const streetLampMat = new THREE.MeshStandardMaterial({
    color: 0xffe4b5,
    emissive: new THREE.Color(0xffb357),
    emissiveIntensity: 1.4,
    roughness: 0.25,
  });
  const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 10), streetLampMat);
  lantern.position.set(0.95, 5.28, 0);
  poleGroup.add(lantern);

  const streetGlowPoolMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    color: 0xffb866,
    transparent: true,
    opacity: 0.28,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const streetPool = new THREE.Mesh(new THREE.PlaneGeometry(6.5, 6.5), streetGlowPoolMat);
  streetPool.rotation.x = -Math.PI / 2;
  streetPool.position.set(0.95, 0.03, 0);
  poleGroup.add(streetPool);
  sectorStaticGroups.north.add(poleGroup);

  // Consolidate static matte non-textured meshes PER CARDINAL SECTOR into vertex-colored meshes
  // while preserving distinct PBR materials (metallic arm, fenceWood rails, semi-matte trim/asphalt,
  // dynamic/emissive/shadow-receiving materials).
  const keepMats = new Set<THREE.Material>([
    patioMat,
    warmWinMat,
    dimWinMat,
    streetLampMat,
    streetGlowPoolMat,
    fenceWoodMat,
    extTrimMat,
    streetMat,
    armMat,
  ]);
  const staticMatteMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.02,
  });
  const matteTempMats = new Set<THREE.Material>();
  let staticMatteUsed = false;

  for (const sec of CARDINAL_SECTORS) {
    const secStatic = sectorStaticGroups[sec];
    secStatic.updateMatrixWorld(true);
    const matteGeos: THREE.BufferGeometry[] = [];
    const matteMeshesToRemove: THREE.Mesh[] = [];
    const matteSourceGeos = new Set<THREE.BufferGeometry>();

    secStatic.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || obj instanceof THREE.InstancedMesh) return;
      if (Array.isArray(obj.material)) return;
      if (keepMats.has(obj.material)) return;
      if (!isMergeableOutdoorMatte(obj.material)) return;

      const stdMat = obj.material;
      matteSourceGeos.add(obj.geometry);
      if (stdMat !== barkMat) {
        matteTempMats.add(stdMat);
      }

      const baked = normalizeForMerge(
        obj.geometry.index !== null ? obj.geometry.toNonIndexed() : obj.geometry.clone(),
      );
      baked.applyMatrix4(obj.matrixWorld);
      stampVertexColor(baked, stdMat.color);
      matteGeos.push(baked);
      matteMeshesToRemove.push(obj);
    });

    for (const m of matteMeshesToRemove) {
      m.parent?.remove(m);
    }
    for (const g of matteSourceGeos) {
      g.dispose();
    }

    if (matteGeos.length > 0) {
      const mergedMatteGeo = mergeAndDispose(matteGeos);
      mergedMatteGeo.computeBoundingSphere();
      sectorGroups[sec].add(new THREE.Mesh(mergedMatteGeo, staticMatteMat));
      staticMatteUsed = true;
    }

    batchGroupMeshes(secStatic);
    while (secStatic.children.length > 0) {
      const child = secStatic.children[0];
      if (child instanceof THREE.Mesh && !child.geometry.boundingSphere) {
        child.geometry.computeBoundingSphere();
      }
      sectorGroups[sec].add(child);
    }
  }

  for (const m of matteTempMats) {
    m.dispose();
  }
  barkMat.dispose();
  if (!staticMatteUsed) {
    staticMatteMat.dispose();
  }

  // 8. True 3D Yard Rain Streaks (GPU vertex shader fall — zero CPU vertex uploads per frame!)
  const rainCount = 320;
  const rainPos = new Float32Array(rainCount * 6);
  const rainMeta = new Float32Array(rainCount * 4); // [speed, isTail] per vertex (2 verts/drop)
  let rSeed = 9187;
  const rNext = () => {
    rSeed = (rSeed * 16807) % 2147483647;
    return (rSeed - 1) / 2147483646;
  };
  for (let i = 0; i < rainCount; i++) {
    const rx = (rNext() - 0.5) * 34;
    const ry = rNext() * 9.5;
    const rz = -17 + rNext() * 27;
    // Keep rain outside interior house footprint (roughly x in [-8.2, 10.2], z in [-9.8, 7.5])
    let ox = rx;
    let oz = rz;
    if (ox > -8.5 && ox < 10.5 && oz > -10.1 && oz < 7.8) {
      oz = oz < -1 ? -10.6 - rNext() * 6.5 : 8.2 + rNext() * 6.0;
    }
    const spd = 7.5 + rNext() * 4.0;

    // Store base (ox, ry, oz) on both vertices; shader applies wrapped fall & tail offset
    rainPos[i * 6] = ox;
    rainPos[i * 6 + 1] = ry;
    rainPos[i * 6 + 2] = oz;
    rainPos[i * 6 + 3] = ox;
    rainPos[i * 6 + 4] = ry;
    rainPos[i * 6 + 5] = oz;

    rainMeta[i * 4] = spd;
    rainMeta[i * 4 + 1] = 0;
    rainMeta[i * 4 + 2] = spd;
    rainMeta[i * 4 + 3] = 1;
  }
  const yardRainGeo = new THREE.BufferGeometry();
  yardRainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  yardRainGeo.setAttribute('aRainMeta', new THREE.BufferAttribute(rainMeta, 2));
  const yardRainTimeUniform = { value: 0 };
  const yardRainIntensityUniform = { value: 0 };
  const yardRainMat = new THREE.LineBasicMaterial({
    color: 0xbdd6fc,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  yardRainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uElapsed = yardRainTimeUniform;
    shader.uniforms.uRainIntensity = yardRainIntensityUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec2 aRainMeta;\nuniform float uElapsed;\nuniform float uRainIntensity;',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float rainY = mod(position.y - aRainMeta.x * uElapsed + 0.2, 9.8) - 0.2;
        float streakLen = 0.52 + uRainIntensity * 0.38;
        transformed = vec3(
          position.x - aRainMeta.y * 0.11,
          rainY - aRainMeta.y * streakLen,
          position.z
        );`,
      );
  };
  yardRainMat.customProgramCacheKey = () => 'yard-rain-fall-v1';
  const yardRain = new THREE.LineSegments(yardRainGeo, yardRainMat);
  yardRain.visible = false;
  yardRain.frustumCulled = false;
  group.add(yardRain);

  // Outdoor ground mist layer drifting across the lawn & fence line (driven by GPU shader uniform)
  const mistCount = 64;
  const mistPos = new Float32Array(mistCount * 3);
  const yardMistIndices = new Float32Array(mistCount);
  for (let i = 0; i < mistCount; i++) {
    const angle = (i / mistCount) * Math.PI * 2 + rNext() * 0.25;
    const dist = 11.5 + rNext() * 11.0;
    const mx = Math.cos(angle) * dist;
    const my = 0.45 + rNext() * 2.1;
    const mz = -1.5 + Math.sin(angle) * dist;
    mistPos[i * 3] = mx;
    mistPos[i * 3 + 1] = my;
    mistPos[i * 3 + 2] = mz;
    yardMistIndices[i] = i;
  }
  const yardMistGeo = new THREE.BufferGeometry();
  yardMistGeo.setAttribute('position', new THREE.BufferAttribute(mistPos, 3));
  yardMistGeo.setAttribute('aYardMistIndex', new THREE.BufferAttribute(yardMistIndices, 1));
  const yardMistTimeUniform = { value: 0 };
  const yardMistMat = new THREE.PointsMaterial({
    map: glowTex,
    color: 0xc5daf7,
    size: 4.8,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  yardMistMat.onBeforeCompile = (shader) => {
    shader.uniforms.uElapsed = yardMistTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aYardMistIndex;\nuniform float uElapsed;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\ntransformed.x += sin(uElapsed * 0.24 + aYardMistIndex * 1.1) * 0.85;\ntransformed.z += cos(uElapsed * 0.19 + aYardMistIndex * 0.8) * 0.85;',
      );
  };
  yardMistMat.customProgramCacheKey = () => 'yard-mist-drift-v1';
  const yardMist = new THREE.Points(yardMistGeo, yardMistMat);
  yardMist.visible = false;
  yardMist.frustumCulled = false;
  group.add(yardMist);

  return {
    group,
    skyDome,
    skyGeo,
    skyBaseDirections,
    sunDisc,
    sunGlowMat,
    lawnMat,
    patioMat,
    swayingTrees,
    treeTimeUniform: swayTimeUniform,
    treeWindUniform: swayWindUniform,
    neighborWindowMats,
    streetLampMat,
    streetGlowPoolMat,
    yardRain,
    yardRainMat,
    yardRainSeeds: new Float32Array(0),
    yardRainTimeUniform,
    yardRainIntensityUniform,
    yardRainPhase: 0,
    yardMist,
    yardMistMat,
    yardMistBase: new Float32Array(0),
    yardMistTimeUniform,
  };
}

export function updateOutdoorWorld(
  rig: OutdoorWorldRig,
  atmo: AtmosphereState,
  rainIntensity: number,
  mistIntensity: number,
  lightningFlash: number,
  elapsedSec: number,
  dt: number,
): void {
  // 1. Update Sky Dome smooth vertical + solar-azimuth vertex colors (dirty-gated!)
  const effLightning = lightningFlash > 0.01 ? lightningFlash : 0;
  _horizonCol.set(atmo.windowGlowHex);
  if (effLightning > 0) {
    _horizonCol.lerp(_lightningHorizon, effLightning * 0.65);
  }

  const sunElQ = Math.round(atmo.sunElevationRad * 2000);
  const sunAzQ = Math.round(atmo.sunAzimuthRad * 2000);
  const rainQ = Math.round(rainIntensity * 500);
  const lightningQ = Math.round(effLightning * 500);

  if (
    rig.lastSkyPresetMatch !== atmo.presetMatch ||
    rig.lastSkyWindowGlowHex !== atmo.windowGlowHex ||
    rig.lastSkyHemiSkyHex !== atmo.hemiSkyHex ||
    rig.lastSkyFogHex !== atmo.fogHex ||
    rig.lastSkyBeamHex !== atmo.sunBeamHex ||
    rig.lastSkySunElQ !== sunElQ ||
    rig.lastSkySunAzQ !== sunAzQ ||
    rig.lastSkyRainQ !== rainQ ||
    rig.lastSkyLightningQ !== lightningQ
  ) {
    rig.lastSkyPresetMatch = atmo.presetMatch;
    rig.lastSkyWindowGlowHex = atmo.windowGlowHex;
    rig.lastSkyHemiSkyHex = atmo.hemiSkyHex;
    rig.lastSkyFogHex = atmo.fogHex;
    rig.lastSkyBeamHex = atmo.sunBeamHex;
    rig.lastSkySunElQ = sunElQ;
    rig.lastSkySunAzQ = sunAzQ;
    rig.lastSkyRainQ = rainQ;
    rig.lastSkyLightningQ = lightningQ;

    _zenithCol.set(atmo.hemiSkyHex).multiplyScalar(0.95);
    _nadirCol.set(atmo.fogHex);
    _sunTint.set(atmo.sunBeamHex);

    if (effLightning > 0) {
      _zenithCol.lerp(_lightningZenith, effLightning * 0.55);
    }

    const cosEl = Math.cos(atmo.sunElevationRad);
    _sunDir
      .set(
        Math.sin(atmo.sunAzimuthRad) * cosEl,
        Math.max(0.06, Math.sin(atmo.sunElevationRad)),
        -Math.cos(atmo.sunAzimuthRad) * cosEl,
      )
      .normalize();

    // Position distant sun/dawn glow disc on the sky dome
    rig.sunDisc.position.copy(_sunDir).multiplyScalar(82);
    rig.sunDisc.lookAt(0, 1.5, 0);
    rig.sunGlowMat.color.copy(_sunTint);
    rig.sunGlowMat.opacity =
      (atmo.presetMatch === 'subuh' ? 0.34 : 0.78) * (1 - rainIntensity * 0.62);

    const colAttr = rig.skyGeo.getAttribute('color') as THREE.BufferAttribute;
    const colArr = colAttr.array as Float32Array;
    const dirs = rig.skyBaseDirections;
    const vCount = colAttr.count;

    for (let i = 0; i < vCount; i++) {
      const dx = dirs[i * 3];
      const dy = dirs[i * 3 + 1];
      const dz = dirs[i * 3 + 2];

      if (dy >= 0) {
        const hBlend = Math.pow(Math.min(1, dy * 1.45), 0.68);
        _tmpCol.copy(_horizonCol).lerp(_zenithCol, hBlend);

        // Subtle solar azimuth horizon glow
        const sunDot = Math.max(0, dx * _sunDir.x + dy * _sunDir.y + dz * _sunDir.z);
        const glow = Math.pow(sunDot, 5) * (1 - rainIntensity * 0.7) * 0.48;
        if (glow > 0.002) {
          _tmpCol.lerp(_sunTint, glow);
        }
      } else {
        _tmpCol.copy(_horizonCol).lerp(_nadirCol, Math.min(1, -dy * 3.2));
      }

      colArr[i * 3] = _tmpCol.r;
      colArr[i * 3 + 1] = _tmpCol.g;
      colArr[i * 3 + 2] = _tmpCol.b;
    }
    colAttr.needsUpdate = true;
  }

  // 2. Wet ground & patio reflection response during rain
  rig.patioMat.roughness = 0.78 - rainIntensity * 0.52;
  rig.patioMat.metalness = 0.06 + rainIntensity * 0.18;
  rig.lawnMat.roughness = 0.94 - rainIntensity * 0.22;

  // 3. Distant neighbor window & streetlamp glow (warmest in Subuh & Sore twilight, dimmer in bright Pagi)
  const nightGlow = atmo.presetMatch === 'subuh' ? 1.0 : atmo.presetMatch === 'sore' ? 0.82 : 0.25;
  rig.neighborWindowMats[0].emissiveIntensity = 0.85 * nightGlow;
  rig.neighborWindowMats[1].emissiveIntensity = 0.3 * nightGlow;
  rig.streetLampMat.emissiveIntensity = 1.5 * nightGlow;
  rig.streetGlowPoolMat.opacity = 0.28 * nightGlow;

  // 4. Gentle natural wind sway on 3D outdoor trees (GPU shader uniforms + fallback for any group entries)
  const windBoost = 1 + rainIntensity * 1.45;
  if (rig.treeTimeUniform && rig.treeWindUniform) {
    rig.treeTimeUniform.value = elapsedSec;
    rig.treeWindUniform.value = windBoost;
  }
  for (const st of rig.swayingTrees) {
    st.group.rotation.z = Math.sin(elapsedSec * 0.85 + st.phase) * st.amp * windBoost;
    st.group.rotation.x = Math.cos(elapsedSec * 0.62 + st.phase * 0.7) * st.amp * 0.65 * windBoost;
  }

  // 5. Animate 3D Yard Rain Streaks (zero CPU loop / zero buffer upload via shader uniforms)
  if (rainIntensity > 0.03) {
    rig.yardRain.visible = true;
    rig.yardRainMat.opacity = Math.min(0.62, rainIntensity * 0.55);
    const speedMul = 0.8 + rainIntensity * 0.5;
    const nextPhase = dt > 0 ? (rig.yardRainPhase ?? 0) + dt * speedMul : elapsedSec * speedMul;
    rig.yardRainPhase = nextPhase;
    if (rig.yardRainTimeUniform) {
      rig.yardRainTimeUniform.value = nextPhase;
    }
    if (rig.yardRainIntensityUniform) {
      rig.yardRainIntensityUniform.value = rainIntensity;
    }
  } else {
    rig.yardRain.visible = false;
  }

  // 6. Animate 3D Outdoor Yard Mist (zero CPU loop via shader uniform)
  if (mistIntensity > 0.04) {
    rig.yardMist.visible = true;
    rig.yardMistMat.opacity = Math.min(0.36, mistIntensity * 0.32);
    rig.yardMistMat.color.copy(_horizonCol).lerp(_yardMistTint, 0.5);
    if (rig.yardMistTimeUniform) {
      rig.yardMistTimeUniform.value = elapsedSec;
    }
  } else {
    rig.yardMist.visible = false;
  }
}
