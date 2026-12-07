import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  AtmosphereState,
  evaluateAtmosphere,
} from './lightingModel';
import {
  BASE_CAMERA_FOV,
  DEFAULT_HOLD_ZOOM_MULT,
  HandycamZoomSnapshot,
  LiveWeatherReport,
  MAX_ZOOM_MULT,
  MIN_ZOOM_MULT,
  applyWeatherToAtmosphere,
  computeZoomSnapshot,
} from './weatherModel';
import {
  PLAYER_EYE_HEIGHT,
  ROOM_VANTAGES,
  RoomId,
  RoomVantage,
  SECOND_FLOOR_Y,
  detectRoomAt,
  resolvePlayerMovement3D,
} from './houseLayout';
import {
  createCarpetTextures,
  createSoftShadowDiscTexture,
  createTileTextures,
  createVolumetricBeamTexture,
  createWindowFloorLightTexture,
  createWoodPlankTextures,
} from './proceduralTextures';
import {
  InteractiveLampRig,
  buildBedroomFurnitureGroup,
  buildChandelierLamp,
  buildCoffeeTableGroup,
  buildDiningSetGroup,
  buildFoyerStairsGroup,
  buildHallwayDetailsGroup,
  buildInteractiveTableLamp,
  buildKitchenIslandGroup,
  buildPlushSofaGroup,
  buildSecondFloorFurnitureGroup,
  buildSideboardGroup,
  buildStudyClassroomGroup,
  buildTabletopLamp,
  createFurnitureMaterials,
} from './furnitureBuilder';
import {
  WindowAssembly,
  buildWindowAssembly,
  updateWindowAssembly,
} from './windowRig';
import {
  OutdoorWorldRig,
  buildOutdoorWorld,
  updateOutdoorWorld,
} from './outdoorBuilder';
import { AmbientHouseAudio } from '../audio/ambientAudio';

export interface SceneCallbacks {
  onRoomChange: (room: RoomVantage) => void;
  onLampStateChange: (activeCount: number, hoveredLampLabel: string | null) => void;
  onZoomChange: (snapshot: HandycamZoomSnapshot) => void;
}

export interface SceneDiagnostics {
  fps: number;
  avgFrameMs: number;
  p95FrameMs: number;
  p99FrameMs: number;
  totalFrames: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  programs: number;
  mode: 'title' | 'playing' | 'paused';
  uncapped: boolean;
  roomId: RoomId;
  playerPos: [number, number, number];
  playerFloorY: number;
  zoomMultiplier: number;
  activeLampsCount: number;
  blindsOpen: boolean;
  isSoftwareGl: boolean;
  isContextLost: boolean;
}

declare global {
  interface Window {
    __SUBUH_DIAG__?: () => SceneDiagnostics;
  }
}

const MATERIAL_TEXTURE_KEYS = [
  'map',
  'bumpMap',
  'emissiveMap',
  'alphaMap',
  'roughnessMap',
  'metalnessMap',
  'normalMap',
  'aoMap',
  'lightMap',
  'envMap',
] as const;

type StaticZoneId =
  | 'westLiving'
  | 'westHallway'
  | 'foyerStairs'
  | 'diningKitchen'
  | 'upstairsLoft'
  | 'eastStudy'
  | 'westBedroom';

const ZONE_COUNT = 7;
const ZONE_INDEX: Record<StaticZoneId, number> = {
  westLiving: 0,
  westHallway: 1,
  foyerStairs: 2,
  diningKitchen: 3,
  upstairsLoft: 4,
  eastStudy: 5,
  westBedroom: 6,
};

// Exact doorway & stairwell atrium openings connecting the static zones (small pad for near-plane)
const ZONE_PORTALS: ReadonlyArray<readonly [number, number, THREE.Box3]> = [
  [0, 1, new THREE.Box3(new THREE.Vector3(-5.70, -0.05, 1.38), new THREE.Vector3(-3.90, 2.34, 1.62))],   // Living <-> Hallway
  [1, 6, new THREE.Box3(new THREE.Vector3(-5.60, -0.05, -4.62), new THREE.Vector3(-4.00, 2.34, -4.38))], // Hallway <-> Bedroom
  [0, 2, new THREE.Box3(new THREE.Vector3(-2.32, -0.05, 3.35), new THREE.Vector3(-2.08, 2.48, 6.05))],   // Living <-> Foyer
  [2, 3, new THREE.Box3(new THREE.Vector3(-1.34, -0.05, 2.39), new THREE.Vector3(1.14, 2.44, 2.61))],    // Foyer <-> Dining
  [3, 5, new THREE.Box3(new THREE.Vector3(4.29, -0.05, -2.04), new THREE.Vector3(4.51, 2.40, 0.44))],    // Dining <-> Study
  [2, 4, new THREE.Box3(new THREE.Vector3(-2.22, 3.02, 4.32), new THREE.Vector3(2.22, 3.18, 7.52))],     // Foyer <-> Upstairs south atrium
  [2, 4, new THREE.Box3(new THREE.Vector3(0.92, 3.02, 2.48), new THREE.Vector3(2.22, 3.18, 4.38))],      // Foyer <-> Upstairs stair opening
];

// Slightly expanded room footprints so shared partition walls bordering the camera's own zone never cull
const ZONE_BOUNDS_EXPANDED: ReadonlyArray<THREE.Box3> = [
  new THREE.Box3(new THREE.Vector3(-8.45, -0.2, 1.25), new THREE.Vector3(-1.95, 3.2, 7.75)),   // westLiving
  new THREE.Box3(new THREE.Vector3(-6.25, -0.2, -4.75), new THREE.Vector3(-2.15, 3.2, 1.75)),  // westHallway
  new THREE.Box3(new THREE.Vector3(-2.45, -0.2, 2.25), new THREE.Vector3(2.45, 3.25, 7.75)),   // foyerStairs
  new THREE.Box3(new THREE.Vector3(-2.65, -0.2, -4.75), new THREE.Vector3(4.65, 3.2, 2.75)),   // diningKitchen
  new THREE.Box3(new THREE.Vector3(-2.75, 2.8, -4.85), new THREE.Vector3(4.75, 6.2, 7.85)),    // upstairsLoft
  new THREE.Box3(new THREE.Vector3(4.15, -0.2, -4.75), new THREE.Vector3(10.45, 3.2, 2.75)),   // eastStudy
  new THREE.Box3(new THREE.Vector3(-8.25, -0.2, -10.05), new THREE.Vector3(-2.15, 3.2, -4.25)), // westBedroom
];

const _BOX_FACES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 3, 2],
  [4, 6, 7, 5],
  [0, 4, 5, 1],
  [2, 3, 7, 6],
  [0, 2, 6, 4],
  [1, 5, 7, 3],
];
const _clipX = new Float64Array(8);
const _clipY = new Float64Array(8);
const _clipW = new Float64Array(8);
// Scratch polygons for zero-GC 5-plane Sutherland-Hodgman clip (4-vert quad + 5 planes <= 9 verts)
const _polyAX = new Float64Array(16);
const _polyAY = new Float64Array(16);
const _polyAW = new Float64Array(16);
const _polyBX = new Float64Array(16);
const _polyBY = new Float64Array(16);
const _polyBW = new Float64Array(16);
const MAX_RECTS_PER_ZONE = 4;
const _portalMvp = new THREE.Matrix4();
const _zoneRectCount = new Uint8Array(ZONE_COUNT);
const _zoneRects = new Float64Array(ZONE_COUNT * MAX_RECTS_PER_ZONE * 4);
const _bfsZone = new Int32Array(56);
const _bfsRect = new Float64Array(56 * 4);
const _activeWinIdx = new Int32Array(24);
const _activeWinRect = new Float64Array(24 * 4);
const _projOut = new Float64Array(4);
const _instMat = new THREE.Matrix4();
const _instBox = new THREE.Box3();

function evalFrustumPlane(
  planeIdx: number,
  x: number,
  y: number,
  w: number,
  near: number,
  cx0: number,
  cy0: number,
  cx1: number,
  cy1: number,
): number {
  switch (planeIdx) {
    case 0:
      return w - near;
    case 1:
      return x - cx0 * w;
    case 2:
      return cx1 * w - x;
    case 3:
      return y - cy0 * w;
    default:
      return cy1 * w - y;
  }
}

/**
 * Exact zero-GC 3D sub-frustum intersection & tight NDC projection for an axis-aligned Box3
 * against NDC clip rectangle [cx0, cy0, cx1, cy1]. Eliminates diagonal AABB false hits.
 */
function projectBoxIntoClipRect(
  box: THREE.Box3,
  camPos: THREE.Vector3,
  mvp: THREE.Matrix4,
  cx0: number,
  cy0: number,
  cx1: number,
  cy1: number,
  nearPad = 0.25,
  computeBounds = true,
): boolean {
  if (box.distanceToPoint(camPos) < nearPad) {
    if (computeBounds) {
      _projOut[0] = cx0;
      _projOut[1] = cy0;
      _projOut[2] = cx1;
      _projOut[3] = cy1;
    }
    return true;
  }
  const minX = box.min.x;
  const minY = box.min.y;
  const minZ = box.min.z;
  const maxX = box.max.x;
  const maxY = box.max.y;
  const maxZ = box.max.z;
  const e = mvp.elements;
  const near = 0.08;

  let outN = 0;
  let outL = 0;
  let outR = 0;
  let outB = 0;
  let outT = 0;
  let anyInsideAll = false;

  for (let i = 0; i < 8; i++) {
    const px = i & 1 ? maxX : minX;
    const py = i & 2 ? maxY : minY;
    const pz = i & 4 ? maxZ : minZ;
    const x = e[0] * px + e[4] * py + e[8] * pz + e[12];
    const y = e[1] * px + e[5] * py + e[9] * pz + e[13];
    const w = e[3] * px + e[7] * py + e[11] * pz + e[15];
    _clipX[i] = x;
    _clipY[i] = y;
    _clipW[i] = w;
    const iN = w <= near;
    const iL = x < cx0 * w;
    const iR = x > cx1 * w;
    const iB = y < cy0 * w;
    const iT = y > cy1 * w;
    if (iN) outN++;
    if (iL) outL++;
    if (iR) outR++;
    if (iB) outB++;
    if (iT) outT++;
    if (!iN && !iL && !iR && !iB && !iT) anyInsideAll = true;
  }
  if (outN === 8 || outL === 8 || outR === 8 || outB === 8 || outT === 8) {
    return false;
  }
  if (!computeBounds && anyInsideAll) {
    return true;
  }

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let anyHit = false;

  for (let f = 0; f < 6; f++) {
    const face = _BOX_FACES[f];
    let count = 4;
    for (let k = 0; k < 4; k++) {
      const idx = face[k];
      _polyAX[k] = _clipX[idx];
      _polyAY[k] = _clipY[idx];
      _polyAW[k] = _clipW[idx];
    }
    let srcX = _polyAX;
    let srcY = _polyAY;
    let srcW = _polyAW;
    let dstX = _polyBX;
    let dstY = _polyBY;
    let dstW = _polyBW;

    for (let p = 0; p < 5 && count > 0; p++) {
      let outCount = 0;
      let prevX = srcX[count - 1];
      let prevY = srcY[count - 1];
      let prevW = srcW[count - 1];
      let prevD = evalFrustumPlane(p, prevX, prevY, prevW, near, cx0, cy0, cx1, cy1);
      for (let k = 0; k < count; k++) {
        const curX = srcX[k];
        const curY = srcY[k];
        const curW = srcW[k];
        const curD = evalFrustumPlane(p, curX, curY, curW, near, cx0, cy0, cx1, cy1);
        if (curD >= 0) {
          if (prevD < 0) {
            const t = prevD / (prevD - curD);
            dstX[outCount] = prevX + t * (curX - prevX);
            dstY[outCount] = prevY + t * (curY - prevY);
            dstW[outCount] = prevW + t * (curW - prevW);
            outCount++;
          }
          dstX[outCount] = curX;
          dstY[outCount] = curY;
          dstW[outCount] = curW;
          outCount++;
        } else if (prevD >= 0) {
          const t = prevD / (prevD - curD);
          dstX[outCount] = prevX + t * (curX - prevX);
          dstY[outCount] = prevY + t * (curY - prevY);
          dstW[outCount] = prevW + t * (curW - prevW);
          outCount++;
        }
        prevX = curX;
        prevY = curY;
        prevW = curW;
        prevD = curD;
      }
      count = outCount;
      const tx = srcX;
      const ty = srcY;
      const tw = srcW;
      srcX = dstX;
      srcY = dstY;
      srcW = dstW;
      dstX = tx;
      dstY = ty;
      dstW = tw;
    }

    if (count > 0) {
      if (!computeBounds) return true;
      anyHit = true;
      for (let k = 0; k < count; k++) {
        const invW = 1 / srcW[k];
        const nx = srcX[k] * invW;
        const ny = srcY[k] * invW;
        if (nx < x0) x0 = nx;
        if (nx > x1) x1 = nx;
        if (ny < y0) y0 = ny;
        if (ny > y1) y1 = ny;
      }
    }
  }

  if (!anyHit) return false;
  const nx0 = cx0 > x0 ? cx0 : x0;
  const ny0 = cy0 > y0 ? cy0 : y0;
  const nx1 = cx1 < x1 ? cx1 : x1;
  const ny1 = cy1 < y1 ? cy1 : y1;
  if (nx0 >= nx1 || ny0 >= ny1) return false;
  _projOut[0] = nx0;
  _projOut[1] = ny0;
  _projOut[2] = nx1;
  _projOut[3] = ny1;
  return true;
}

interface PortalMeshEntry {
  zoneIdx: number;
  mesh: THREE.Object3D;
  worldBox: THREE.Box3;
  isWallBoundary: boolean;
  isConditionalFx: boolean;
}

interface WindowPortalEntry {
  zoneIdx: number;
  facing: 'east' | 'west' | 'north';
  planeCoord: number;
  worldBox: THREE.Box3;
}

interface OutdoorPortalEntry {
  mesh: THREE.Object3D;
  worldBox: THREE.Box3;
}

function addZoneClipRect(
  zoneIdx: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  const count = _zoneRectCount[zoneIdx];
  const zoneBase = zoneIdx * MAX_RECTS_PER_ZONE * 4;
  for (let i = 0; i < count; i++) {
    const b = zoneBase + i * 4;
    if (
      x0 >= _zoneRects[b] - 1e-4 &&
      y0 >= _zoneRects[b + 1] - 1e-4 &&
      x1 <= _zoneRects[b + 2] + 1e-4 &&
      y1 <= _zoneRects[b + 3] + 1e-4
    ) {
      return false; // Already covered by an existing clip rect
    }
    if (
      x0 <= _zoneRects[b] &&
      y0 <= _zoneRects[b + 1] &&
      x1 >= _zoneRects[b + 2] &&
      y1 >= _zoneRects[b + 3]
    ) {
      _zoneRects[b] = x0;
      _zoneRects[b + 1] = y0;
      _zoneRects[b + 2] = x1;
      _zoneRects[b + 3] = y1;
      return true; // Subsumes existing rect
    }
  }
  if (count < MAX_RECTS_PER_ZONE) {
    const b = zoneBase + count * 4;
    _zoneRects[b] = x0;
    _zoneRects[b + 1] = y0;
    _zoneRects[b + 2] = x1;
    _zoneRects[b + 3] = y1;
    _zoneRectCount[zoneIdx] = count + 1;
    return true;
  }
  // Overflow fallback: merge into slot 0 conservatively
  const mx0 = x0 < _zoneRects[zoneBase] ? x0 : _zoneRects[zoneBase];
  const my0 = y0 < _zoneRects[zoneBase + 1] ? y0 : _zoneRects[zoneBase + 1];
  const mx1 = x1 > _zoneRects[zoneBase + 2] ? x1 : _zoneRects[zoneBase + 2];
  const my1 = y1 > _zoneRects[zoneBase + 3] ? y1 : _zoneRects[zoneBase + 3];
  if (
    mx0 === _zoneRects[zoneBase] &&
    my0 === _zoneRects[zoneBase + 1] &&
    mx1 === _zoneRects[zoneBase + 2] &&
    my1 === _zoneRects[zoneBase + 3]
  ) {
    return false;
  }
  _zoneRects[zoneBase] = mx0;
  _zoneRects[zoneBase + 1] = my0;
  _zoneRects[zoneBase + 2] = mx1;
  _zoneRects[zoneBase + 3] = my1;
  return true;
}

function boxVisibleInZone(
  zoneIdx: number,
  worldBox: THREE.Box3,
  camPos: THREE.Vector3,
  mvp: THREE.Matrix4,
  nearPad: number,
): boolean {
  const count = _zoneRectCount[zoneIdx];
  const zoneBase = zoneIdx * MAX_RECTS_PER_ZONE * 4;
  for (let i = 0; i < count; i++) {
    const b = zoneBase + i * 4;
    if (
      projectBoxIntoClipRect(
        worldBox,
        camPos,
        mvp,
        _zoneRects[b],
        _zoneRects[b + 1],
        _zoneRects[b + 2],
        _zoneRects[b + 3],
        nearPad,
        false,
      )
    ) {
      return true;
    }
  }
  return false;
}

function classifyStaticZone(cx: number, cy: number, cz: number): StaticZoneId {
  if (cy >= 3.05) return 'upstairsLoft';
  if (cx > 4.35) return 'eastStudy';
  if (cx <= -2.15 && cz >= 1.45) return 'westLiving';
  if (cx < -2.45 || (cx <= -2.35 && cz < -4.5)) {
    return cz < -4.5 ? 'westBedroom' : 'westHallway';
  }
  if (cz >= 2.45) return 'foyerStairs';
  return 'diningKitchen';
}

function normalizeForMerge(
  mesh: THREE.Mesh,
  bakeColor?: THREE.Color,
  preserveIndex = false,
): THREE.BufferGeometry | null {
  const src = mesh.geometry;
  if (!src) return null;
  mesh.updateWorldMatrix(true, false);

  const geo = !preserveIndex && src.index ? src.toNonIndexed() : src.clone();
  const posAttr = geo.getAttribute('position');
  if (!posAttr) {
    geo.dispose();
    return null;
  }

  geo.applyMatrix4(mesh.matrixWorld);

  if (!geo.getAttribute('normal')) {
    geo.computeVertexNormals();
  }
  if (!geo.getAttribute('uv')) {
    geo.setAttribute(
      'uv',
      new THREE.BufferAttribute(new Float32Array(posAttr.count * 2), 2),
    );
  }

  const keepColor = Boolean(bakeColor) || Boolean(geo.getAttribute('color'));
  if (bakeColor && !geo.getAttribute('color')) {
    const colors = new Float32Array(posAttr.count * 3);
    const r = bakeColor.r;
    const g = bakeColor.g;
    const b = bakeColor.b;
    for (let i = 0; i < posAttr.count; i++) {
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }

  for (const attrName of Object.keys(geo.attributes)) {
    if (
      attrName !== 'position' &&
      attrName !== 'normal' &&
      attrName !== 'uv' &&
      !(keepColor && attrName === 'color')
    ) {
      geo.deleteAttribute(attrName);
    }
  }
  geo.morphAttributes = {};
  return geo;
}

function isMergeableUntexturedStandard(
  mat: THREE.Material,
): mat is THREE.MeshStandardMaterial {
  if (mat.constructor !== THREE.MeshStandardMaterial) return false;
  const std = mat as THREE.MeshStandardMaterial;
  const hasEmissive =
    std.emissiveIntensity > 0 &&
    (std.emissive.r > 0 || std.emissive.g > 0 || std.emissive.b > 0);
  if (
    std.transparent ||
    std.vertexColors ||
    hasEmissive ||
    std.polygonOffset ||
    std.flatShading ||
    std.alphaTest !== 0 ||
    std.blending !== THREE.NormalBlending ||
    !std.depthWrite ||
    !std.depthTest ||
    !std.colorWrite ||
    std.wireframe ||
    std.envMapIntensity !== 1 ||
    std.shadowSide !== null ||
    !std.fog ||
    !std.toneMapped
  ) {
    return false;
  }
  // Keep exact specular PBR on glossy/metallic materials (mGlass, glassArt, brass, steel, ceramic)
  if (std.roughness < 0.22 || std.metalness > 0.45) {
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

// Reusable module-scope math scratchpads (Zero-GC render loop)
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _pointerNdc = new THREE.Vector2();
const _sunColor = new THREE.Color();
const _hemiSky = new THREE.Color();
const _hemiGround = new THREE.Color();
const _fogColor = new THREE.Color();
const _tmpBox = new THREE.Box3();
const _tmpCenter = new THREE.Vector3();

export class HouseSceneController {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private isSoftwareGl: boolean;
  private callbacks: SceneCallbacks;
  private audio: AmbientHouseAudio;

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fog: THREE.FogExp2;

  private windows: WindowAssembly[] = [];
  private lamps: InteractiveLampRig[] = [];
  private lampHitProxies: THREE.Mesh[] = [];
  private portalEntries: PortalMeshEntry[] = [];
  private windowPortals: WindowPortalEntry[] = [];
  private outdoorPortalEntries: OutdoorPortalEntry[] = [];
  private outdoorRig!: OutdoorWorldRig;
  private dustPoints!: THREE.Points;
  private dustMat!: THREE.PointsMaterial;
  private dustElapsedUniform = { value: 0 };
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private extraMaterialsToDispose = new Set<THREE.Material>();
  private shadowDirty = true;
  private lastShadowSunPos = new THREE.Vector3(Number.NaN, Number.NaN, Number.NaN);

  private lastFrameMs = 0;
  private elapsedSec = 0;
  private rafId = 0;
  private timeoutId = 0;
  private loopToken = 0;
  private disposed = false;
  private isContextLost = false;
  private isLoopScheduled = false;
  private uncapped = false;
  private lowQuality = false;
  private maxSyncQueue = 2;
  private uncappedChannel: MessageChannel | null = null;
  private syncQueue: WebGLSync[] = [];
  private softwareSync: WebGLSync | null = null;
  private awaitingPrevSyncBeforeNextTick = false;
  private syncSpinCount = 0;

  // Zero-GC frame-time ring buffer for diagnostics
  private frameTimesMs = new Float64Array(240);
  private frameTimesScratch = new Float64Array(240);
  private frameTimesHead = 0;
  private frameTimesCount = 0;
  private totalFrames = 0;
  private diagProvider: () => SceneDiagnostics;

  // Time & Weather State
  private mode: 'title' | 'playing' | 'paused' = 'title';
  private targetTimeMinutes = 305; // 05:05 Subuh default
  private currentTimeMinutes = 305;
  private blindsOpen = true;
  private weatherReport: LiveWeatherReport | null = null;
  private currentRainIntensity = 0;
  private currentMistIntensity = 0.1;
  private lightningTimer = 6.5;
  private lightningFlash = 0;

  // Player / Camera 3D State
  private playerX = ROOM_VANTAGES[0].position[0];
  private playerPhysicsFloorY = ROOM_VANTAGES[0].floorY;
  private playerFloorY = ROOM_VANTAGES[0].floorY;
  private playerY = ROOM_VANTAGES[0].position[1];
  private playerZ = ROOM_VANTAGES[0].position[2];
  private yaw = ROOM_VANTAGES[0].yaw;
  private pitch = ROOM_VANTAGES[0].pitch;
  private targetYaw = ROOM_VANTAGES[0].yaw;
  private targetPitch = ROOM_VANTAGES[0].pitch;

  // OptiFine + Outlast Handycam Smooth Zoom State
  private currentZoomMult = MIN_ZOOM_MULT;
  private scrollZoomMult = MIN_ZOOM_MULT;
  private holdZoomMult = DEFAULT_HOLD_ZOOM_MULT;
  private isRightMouseZoomHeld = false;
  private lastNotifiedZoom = MIN_ZOOM_MULT;
  private lastZoomNotifyMs = 0;
  private latestZoomSnap: HandycamZoomSnapshot = computeZoomSnapshot(MIN_ZOOM_MULT);

  // Smooth teleport transition target
  private teleportTarget: {
    x: number;
    floorY: number;
    z: number;
    yaw: number;
    pitch: number;
  } | null = null;
  private walkBobPhase = 0;
  private stepDistAccum = 0;
  private currentRoomId: RoomId = 'living';
  private titleTourTime = 0;

  // Input state
  private keysHeld = new Set<string>();
  private isDraggingLook = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerDownPos = { x: 0, y: 0 };
  private pointerDownButton = 0;
  private raycaster = new THREE.Raycaster();
  private hoveredLampLabel: string | null = null;
  private lastHoverRaycastMs = 0;

  private resizeObserver: ResizeObserver;

  constructor(
    container: HTMLElement,
    callbacks: SceneCallbacks,
    audio: AmbientHouseAudio,
    initialMode: 'title' | 'playing',
  ) {
    this.container = container;
    this.callbacks = callbacks;
    this.audio = audio;
    this.mode = initialMode;
    const searchParams =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    this.uncapped = searchParams?.get('uncapped') === '1';
    this.lowQuality = searchParams?.get('quality') === 'low';
    this.maxSyncQueue = searchParams?.get('sync') === '1' ? 1 : 2;

    // 1. Detect software WebGL strictly from renderer string
    this.isSoftwareGl = (() => {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl && !this.lowQuality,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;
    this.renderer.setPixelRatio(this.computePixelRatio(width, height));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = !this.isSoftwareGl;

    container.appendChild(this.renderer.domElement);

    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0x070b16, 0.042);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color(0x050811);
    this.scene.environmentIntensity = 0.14;

    if (!this.lowQuality) {
      this.rebuildEnvironment();
    }

    this.camera = new THREE.PerspectiveCamera(BASE_CAMERA_FOV, width / height, 0.08, 130);
    this.camera.position.set(this.playerX, this.playerY, this.playerZ);
    _euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);

    // Core lighting rig (<= 1 shadow caster)
    this.hemiLight = new THREE.HemisphereLight(0x294e96, 0x0a0d16, 0.42);
    this.hemiLight.position.set(0, 9, 0);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0x5b92f0, 1.45);
    this.sunLight.position.set(14, 9, -6);
    this.sunLight.target.position.set(0, 1.2, -1);
    this.scene.add(this.sunLight.target);

    if (!this.isSoftwareGl) {
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(1024, 1024);
      const d = 14;
      this.sunLight.shadow.camera.left = -d;
      this.sunLight.shadow.camera.right = d;
      this.sunLight.shadow.camera.top = d;
      this.sunLight.shadow.camera.bottom = -d;
      this.sunLight.shadow.camera.near = 1;
      this.sunLight.shadow.camera.far = 38;
      this.sunLight.shadow.bias = -0.0005;
      this.sunLight.shadow.normalBias = 0.02;
    }
    this.scene.add(this.sunLight);

    // Build entire two-story house geometry, windows, furniture & particles
    this.buildHouseWorld();
    this.applyAtmosphereAndWeather(evaluateAtmosphere(this.currentTimeMinutes), 0.05);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
      this.shadowDirty = true;
    }

    this.bindInputListeners();

    this.diagProvider = () => this.getDiagnostics();
    if (typeof window !== 'undefined') {
      window.__SUBUH_DIAG__ = this.diagProvider;
    }

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.lastFrameMs = performance.now();
    this.tick();
  }

  private rebuildEnvironment(disposePrevious = true): void {
    const prevIntensity = this.scene.environmentIntensity;
    if (this.envRenderTarget) {
      if (disposePrevious) {
        this.envRenderTarget.dispose();
      }
      this.envRenderTarget = null;
    }
    this.scene.environment = null;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = prevIntensity;
    roomEnv.dispose();
    pmrem.dispose();
  }

  private computePixelRatio(width: number, height: number): number {
    if (this.isSoftwareGl) return 1;
    const dpr = window.devicePixelRatio || 1;
    const cap = width * height > 2_200_000 ? 1.35 : 1.5;
    return Math.min(dpr, cap);
  }

  private buildHouseWorld(): void {
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const carpetSet = createCarpetTextures(maxAniso);
    const tileSet = createTileTextures(maxAniso);
    const woodSet = createWoodPlankTextures(maxAniso);
    const shadowTex = createSoftShadowDiscTexture();

    this.outdoorRig = buildOutdoorWorld(maxAniso);
    this.outdoorRig.group.updateMatrixWorld(true);
    // Draw opaque outdoor depth (-15) after interior walls (-20) and before skyDome (-10)
    // so hardware Hi-Z rejects ~96% of occluded skyDome MSAA fragments with identical output.
    this.outdoorRig.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || obj.renderOrder !== 0) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (mat && !mat.transparent && mat.depthWrite) {
        obj.renderOrder = -15;
      }
    });
    for (const sectorName of [
      'outdoor-sector-north',
      'outdoor-sector-south',
      'outdoor-sector-east',
      'outdoor-sector-west',
    ]) {
      const sectorGroup = this.outdoorRig.group.getObjectByName(sectorName);
      if (!sectorGroup) continue;
      sectorGroup.traverse((obj) => {
        if (
          !obj.visible ||
          !(
            obj instanceof THREE.Mesh ||
            obj instanceof THREE.Points ||
            obj instanceof THREE.LineSegments
          )
        ) {
          return;
        }
        if (!obj.geometry.boundingBox) {
          obj.geometry.computeBoundingBox();
        }
        if (!obj.geometry.boundingBox) return;
        const worldBox = new THREE.Box3();
        if (obj instanceof THREE.InstancedMesh) {
          for (let i = 0; i < obj.count; i++) {
            obj.getMatrixAt(i, _instMat);
            _instBox.copy(obj.geometry.boundingBox).applyMatrix4(_instMat).applyMatrix4(obj.matrixWorld);
            worldBox.union(_instBox);
          }
          worldBox.expandByScalar(0.15);
        } else {
          worldBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
          // Conservative +1.0m pad covers peak storm tree wind-sway tip displacement
          worldBox.expandByScalar(1.0);
        }
        this.outdoorPortalEntries.push({ mesh: obj, worldBox });
      });
    }
    this.scene.add(this.outdoorRig.group);

    const mistCanvas = document.createElement('canvas');
    mistCanvas.width = 64;
    mistCanvas.height = 64;
    const mistCtx = mistCanvas.getContext('2d');
    if (mistCtx) {
      const mGrad = mistCtx.createRadialGradient(32, 32, 2, 32, 32, 32);
      mGrad.addColorStop(0, 'rgba(215, 228, 248, 0.55)');
      mGrad.addColorStop(0.45, 'rgba(185, 206, 238, 0.24)');
      mGrad.addColorStop(1, 'rgba(165, 190, 230, 0)');
      mistCtx.fillStyle = mGrad;
      mistCtx.fillRect(0, 0, 64, 64);
    }
    const mistPuffTex = new THREE.CanvasTexture(mistCanvas);
    mistPuffTex.colorSpace = THREE.SRGBColorSpace;

    const winTextures = {
      beamTex: createVolumetricBeamTexture(),
      horizCookie: createWindowFloorLightTexture('horizontal-blinds', maxAniso),
      vertCookie: createWindowFloorLightTexture('vertical-blinds', maxAniso),
      mullionCookie: createWindowFloorLightTexture('mullion-grid', maxAniso),
      mistPuffTex,
    };

    const furnMats = createFurnitureMaterials(woodSet.map, woodSet.bumpMap, shadowTex);

    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x5c554b,
      roughness: 0.88,
      metalness: 0.02,
    });
    const ceilingMat = new THREE.MeshStandardMaterial({
      color: 0x666159,
      roughness: 0.92,
      metalness: 0.01,
    });
    const carpetMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: carpetSet.map,
      bumpMap: carpetSet.bumpMap,
      bumpScale: 0.025,
      roughness: 0.92,
      metalness: 0.0,
    });
    const tileMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: tileSet.map,
      bumpMap: tileSet.bumpMap,
      bumpScale: 0.02,
      roughness: 0.34,
      metalness: 0.08,
    });
    const hardwoodMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: woodSet.map,
      bumpMap: woodSet.bumpMap,
      bumpScale: 0.02,
      roughness: 0.46,
      metalness: 0.06,
    });

    const archGroup = new THREE.Group();

    const addFloor = (
      x0: number,
      x1: number,
      z0: number,
      z1: number,
      mat: THREE.Material,
      y = 0,
    ) => {
      const w = x1 - x0;
      const d = z1 - z0;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set((x0 + x1) * 0.5, y, (z0 + z1) * 0.5);
      mesh.receiveShadow = true;
      archGroup.add(mesh);
    };

    const addCeilingPanel = (
      x0: number,
      x1: number,
      z0: number,
      z1: number,
      y = 3.0,
    ) => {
      const w = x1 - x0;
      const d = z1 - z0;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), ceilingMat);
      mesh.rotation.x = Math.PI / 2;
      mesh.position.set((x0 + x1) * 0.5, y, (z0 + z1) * 0.5);
      archGroup.add(mesh);
    };

    // --- GROUND FLOORS (y = 0) ---
    addFloor(-8.2, -2.2, 1.5, 7.5, carpetMat, 0);
    addFloor(-6.0, -3.6, -4.5, 1.5, carpetMat, 0.002);
    addFloor(-8.0, -2.4, -9.8, -4.5, carpetMat, 0);
    addFloor(-2.2, 2.2, 2.5, 7.5, tileMat, 0.004);
    addFloor(-2.4, 4.4, -4.5, 2.5, tileMat, 0.004);
    addFloor(4.4, 10.2, -4.5, 2.5, hardwoodMat, 0.002);

    // --- PARTITIONED GROUND CEILINGS (y = 3.0) LEAVING FOYER STAIRWELL & ATRIUM OPEN! ---
    addCeilingPanel(-8.2, -2.2, 1.5, 7.5, 3.0); // Living Room
    addCeilingPanel(-6.0, -3.6, -4.5, 1.5, 3.0); // Hallway
    addCeilingPanel(-8.0, -2.4, -9.8, -4.5, 3.0); // Bedroom
    addCeilingPanel(4.4, 10.2, -4.5, 2.5, 3.0); // Study Room
    addCeilingPanel(-2.4, 4.4, -4.5, 2.5, 3.0); // Dining & Kitchen (underneath Lantai 2)
    addCeilingPanel(-2.2, 0.96, 2.5, 4.35, 3.0); // Under Lantai 2 gallery overhang

    // --- SECOND FLOOR (LANTAI 2) OAK FLOORS (y = 3.12m) & UPPER CEILING (y = 5.95m) ---
    addFloor(-2.4, 4.4, -4.5, 2.52, hardwoodMat, SECOND_FLOOR_Y);
    addFloor(-2.2, 0.96, 2.52, 4.35, hardwoodMat, SECOND_FLOOR_Y + 0.002);
    addCeilingPanel(-2.5, 4.5, -4.6, 7.6, 5.95); // Second floor + stairwell atrium ceiling

    // White architectural slab fascia beams closing the 12cm slab edge around the stairwell & gallery
    const galleryFasciaFront = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 0.16, 0.08),
      furnMats.whiteTrim,
    );
    galleryFasciaFront.position.set(-0.62, 3.06, 4.34);
    archGroup.add(galleryFasciaFront);

    const galleryFasciaSide = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.16, 1.88),
      furnMats.whiteTrim,
    );
    galleryFasciaSide.position.set(0.95, 3.06, 3.42);
    archGroup.add(galleryFasciaSide);

    const stairTopFascia = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 0.16, 0.08),
      furnMats.whiteTrim,
    );
    stairTopFascia.position.set(1.56, 3.06, 2.5);
    archGroup.add(stairTopFascia);

    // Ceiling AC vent registers
    for (const [vx, vy, vz] of [
      [-5.2, 2.99, 4.5],
      [-5.1, 2.99, -7.2],
      [1.0, 2.99, -1.2],
      [0.8, 5.94, -1.0],
    ]) {
      const vent = new THREE.Mesh(
        new THREE.BoxGeometry(0.36, 0.02, 0.24),
        furnMats.whiteTrim,
      );
      vent.position.set(vx, vy, vz);
      archGroup.add(vent);
    }

    const wallH = 3.0;
    const wallT = 0.16;
    const addWallSegment = (
      x0: number,
      z0: number,
      x1: number,
      z1: number,
      yBottom = 0,
      h = wallH,
      baseboardY: number | null = yBottom === 0 ? 0 : null,
    ) => {
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 0.02) return;
      const cx = (x0 + x1) * 0.5;
      const cz = (z0 + z1) * 0.5;
      const ang = Math.atan2(dz, dx);

      const wall = new THREE.Mesh(new THREE.BoxGeometry(len, h, wallT), wallMat);
      wall.position.set(cx, yBottom + h * 0.5, cz);
      wall.rotation.y = -ang;
      wall.castShadow = true;
      wall.receiveShadow = true;
      archGroup.add(wall);

      if (baseboardY !== null) {
        const baseBoard = new THREE.Mesh(
          new THREE.BoxGeometry(len + 0.02, 0.11, wallT + 0.026),
          furnMats.whiteTrim,
        );
        baseBoard.position.set(cx, baseboardY + 0.055, cz);
        baseBoard.rotation.y = -ang;
        archGroup.add(baseBoard);
      }
    };

    const addWallWithDoorway = (
      x0: number,
      z0: number,
      x1: number,
      z1: number,
      doorStartFrac: number,
      doorEndFrac: number,
      doorH = 2.28,
    ) => {
      const dx = x1 - x0;
      const dz = z1 - z0;
      const d0x = x0 + dx * doorStartFrac;
      const d0z = z0 + dz * doorStartFrac;
      const d1x = x0 + dx * doorEndFrac;
      const d1z = z0 + dz * doorEndFrac;

      addWallSegment(x0, z0, d0x, d0z, 0, wallH);
      addWallSegment(d1x, d1z, x1, z1, 0, wallH);
      addWallSegment(d0x, d0z, d1x, d1z, doorH, wallH - doorH, null);

      const ang = Math.atan2(dz, dx);
      for (const [jx, jz] of [
        [d0x, d0z],
        [d1x, d1z],
      ]) {
        const jamb = new THREE.Mesh(
          new THREE.BoxGeometry(0.08, doorH, wallT + 0.045),
          furnMats.whiteTrim,
        );
        jamb.position.set(jx, doorH * 0.5, jz);
        jamb.rotation.y = -ang;
        archGroup.add(jamb);
      }
      const doorLen = Math.hypot(d1x - d0x, d1z - d0z);
      const lintel = new THREE.Mesh(
        new THREE.BoxGeometry(doorLen + 0.14, 0.08, wallT + 0.045),
        furnMats.whiteTrim,
      );
      lintel.position.set((d0x + d1x) * 0.5, doorH + 0.02, (d0z + d1z) * 0.5);
      lintel.rotation.y = -ang;
      archGroup.add(lintel);
    };

    const addWallWithWindowCutout = (
      x0: number,
      z0: number,
      x1: number,
      z1: number,
      winCenterFrac: number,
      winWidth: number,
      sillRelY: number,
      winH: number,
      yFloor = 0,
      totalH = wallH,
    ) => {
      const dx = x1 - x0;
      const dz = z1 - z0;
      const totalLen = Math.hypot(dx, dz);
      const halfSpan = (winWidth * 0.5) / totalLen;
      const f0 = Math.max(0.02, winCenterFrac - halfSpan);
      const f1 = Math.min(0.98, winCenterFrac + halfSpan);

      const wx0 = x0 + dx * f0;
      const wz0 = z0 + dz * f0;
      const wx1 = x0 + dx * f1;
      const wz1 = z0 + dz * f1;

      addWallSegment(x0, z0, wx0, wz0, yFloor, totalH, yFloor);
      addWallSegment(wx1, wz1, x1, z1, yFloor, totalH, yFloor);
      if (sillRelY > 0.02) {
        addWallSegment(wx0, wz0, wx1, wz1, yFloor, sillRelY, yFloor);
      }
      const topRelY = sillRelY + winH;
      if (topRelY < totalH - 0.02) {
        addWallSegment(wx0, wz0, wx1, wz1, yFloor + topRelY, totalH - topRelY, null);
      }
    };

    // --- GROUND FLOOR WALL NETWORK ---
    // Split south wall at Living/Foyer partition (x = -2.2) for tight per-zone frustum culling
    addWallSegment(-8.2, 7.5, -2.2, 7.5);
    addWallSegment(-2.2, 7.5, 2.2, 7.5);
    const frontDoor = new THREE.Mesh(
      new THREE.BoxGeometry(1.02, 2.15, 0.06),
      furnMats.whiteTrim,
    );
    frontDoor.position.set(-0.45, 1.08, 7.4);
    archGroup.add(frontDoor);

    // Living Room West Wall + Venetian Window
    addWallWithWindowCutout(-8.2, 1.5, -8.2, 7.5, (4.4 - 1.5) / 6.0, 2.45, 0.72, 1.85);
    const livingWin = buildWindowAssembly({
      width: 2.45,
      height: 1.85,
      sillY: 0.72,
      kind: 'venetian',
      facing: 'west',
      hasCurtains: true,
      trimMat: furnMats.whiteTrim,
      textures: winTextures,
    });
    livingWin.group.position.set(-8.12, 0, 4.4);
    livingWin.group.rotation.y = Math.PI / 2;
    this.scene.add(livingWin.group);
    this.windows.push(livingWin);

    addWallWithDoorway(-2.2, 1.5, -2.2, 7.5, (3.4 - 1.5) / 6.0, (6.0 - 1.5) / 6.0, 2.42);
    addWallSegment(2.2, 2.5, 2.2, 7.5);
    addWallWithDoorway(-8.2, 1.5, -2.2, 1.5, (-5.65 - -8.2) / 6.0, (-3.95 - -8.2) / 6.0, 2.28);

    // Hallway
    addWallSegment(-6.0, -4.5, -6.0, 1.5);
    addWallSegment(-3.6, -4.5, -2.4, -4.5);
    addWallSegment(-3.6, -4.5, -3.6, 1.5);

    // Bedroom walls + NW built-in closet return wall (x = -6.65, z: -9.8..-8.05)
    addWallWithDoorway(-8.0, -4.5, -2.4, -4.5, (-5.55 - -8.0) / 5.6, (-4.05 - -8.0) / 5.6, 2.28);
    addWallSegment(-8.0, -9.8, -8.0, -4.5);
    addWallSegment(-2.4, -9.8, -2.4, -4.5);
    addWallWithWindowCutout(-8.0, -9.8, -2.4, -9.8, (-4.25 - -8.0) / 5.6, 1.65, 0.78, 1.82);

    // Bedroom NW solid dresser alcove walls (shifted North to z = -8.32 with no cramped door behind nightstand!)
    addWallSegment(-6.65, -9.8, -6.65, -8.32);
    addWallSegment(-8.0, -8.32, -6.65, -8.32);

    const bedroomWin = buildWindowAssembly({
      width: 1.65,
      height: 1.82,
      sillY: 0.78,
      kind: 'venetian',
      facing: 'north',
      trimMat: furnMats.whiteTrim,
      textures: winTextures,
    });
    bedroomWin.group.position.set(-4.25, 0, -9.72);
    bedroomWin.group.rotation.y = 0;
    this.scene.add(bedroomWin.group);
    this.windows.push(bedroomWin);

    // Foyer <-> Dining Partition (z = 2.5)
    addWallWithDoorway(-2.4, 2.5, 4.4, 2.5, (-1.3 - -2.4) / 6.8, (1.1 - -2.4) / 6.8, 2.38);
    addWallSegment(-2.4, -4.5, -2.4, 2.5);

    // Dining / Kitchen North Wall + Patio Vertical Blinds
    addWallWithWindowCutout(-2.4, -4.5, 4.4, -4.5, (1.65 - -2.4) / 6.8, 2.85, 0.12, 2.25);
    const backDoor = new THREE.Mesh(
      new THREE.BoxGeometry(0.95, 2.15, 0.06),
      furnMats.whiteTrim,
    );
    backDoor.position.set(-1.15, 1.08, -4.4);
    archGroup.add(backDoor);
    const doorKnob = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), furnMats.brassMetal);
    doorKnob.position.set(-0.78, 1.0, -4.35);
    archGroup.add(doorKnob);

    const patioWin = buildWindowAssembly({
      width: 2.85,
      height: 2.25,
      sillY: 0.12,
      kind: 'vertical',
      facing: 'north',
      trimMat: furnMats.whiteTrim,
      textures: winTextures,
    });
    patioWin.group.position.set(1.65, 0, -4.42);
    patioWin.group.rotation.y = 0;
    this.scene.add(patioWin.group);
    this.windows.push(patioWin);

    // Dining <-> Study Partition & Study Room
    addWallWithDoorway(4.4, -4.5, 4.4, 2.5, (-2.0 - -4.5) / 7.0, (0.4 - -4.5) / 7.0, 2.34);
    addWallSegment(4.4, -4.5, 10.2, -4.5);
    addWallSegment(4.4, 2.5, 10.2, 2.5);

    addWallSegment(10.2, -4.5, 10.2, -3.45);
    addWallSegment(10.2, -1.25, 10.2, -0.72);
    addWallSegment(10.2, 1.45, 10.2, 2.5);
    addWallSegment(10.2, -3.45, 10.2, -1.25, 0, 0.78);
    addWallSegment(10.2, -3.45, 10.2, -1.25, 2.76, 0.24, null);
    addWallSegment(10.2, -0.72, 10.2, 1.45, 0, 0.78);
    addWallSegment(10.2, -0.72, 10.2, 1.45, 2.76, 0.24, null);

    for (const wz of [-2.35, 0.36]) {
      const studyWin = buildWindowAssembly({
        width: 2.15,
        height: 1.98,
        sillY: 0.78,
        kind: 'mullion',
        facing: 'east',
        trimMat: furnMats.whiteTrim,
        textures: winTextures,
      });
      studyWin.group.position.set(10.12, 0, wz);
      studyWin.group.rotation.y = -Math.PI / 2;
      this.scene.add(studyWin.group);
      this.windows.push(studyWin);
    }

    // --- SECOND FLOOR (LANTAI 2) & STAIRWELL ATRIUM UPPER WALLS (y = 3.0 .. 5.95) ---
    const upperFloorY = SECOND_FLOOR_Y; // 3.12m
    const upperH = 5.95 - upperFloorY; // 2.83m

    // Seal 3.0 -> 3.12 slab band along perimeter
    addWallSegment(-2.2, 7.5, 2.2, 7.5, 3.0, 2.95, null); // South atrium upper wall
    addWallSegment(-2.2, 4.35, -2.2, 7.5, 3.0, 2.95, null); // West atrium upper wall
    addWallSegment(-2.4, 4.35, -2.2, 4.35, 3.0, 2.95, upperFloorY); // Small corner return
    addWallSegment(-2.4, -4.5, -2.4, 4.35, 3.0, 2.95, upperFloorY); // Lantai 2 West wall
    addWallSegment(2.2, 2.5, 2.2, 7.5, 3.0, 2.95, null); // East stairwell upper wall
    addWallSegment(2.2, 2.5, 4.4, 2.5, 3.0, 2.95, upperFloorY); // South-East Lantai 2 wall

    // Lantai 2 North Wall (z = -4.5, x: -2.4..4.4) with Venetian Window at x = 1.45!
    addWallSegment(-2.4, -4.5, 4.4, -4.5, 3.0, 0.12, null);
    addWallWithWindowCutout(
      -2.4,
      -4.5,
      4.4,
      -4.5,
      (1.45 - -2.4) / 6.8,
      1.75,
      0.74,
      1.68,
      upperFloorY,
      upperH,
    );
    const upstairsNorthWin = buildWindowAssembly({
      width: 1.75,
      height: 1.68,
      sillY: 0.74,
      kind: 'venetian',
      facing: 'north',
      trimMat: furnMats.whiteTrim,
      textures: winTextures,
    });
    upstairsNorthWin.group.position.set(1.45, upperFloorY, -4.42);
    upstairsNorthWin.group.rotation.y = 0;
    this.scene.add(upstairsNorthWin.group);
    this.windows.push(upstairsNorthWin);

    // Lantai 2 East Wall (x = 4.4, z: -4.5..2.5) with Venetian Window at z = -0.85!
    addWallSegment(4.4, -4.5, 4.4, 2.5, 3.0, 0.12, null);
    addWallWithWindowCutout(
      4.4,
      -4.5,
      4.4,
      2.5,
      (-0.85 - -4.5) / 7.0,
      1.75,
      0.74,
      1.68,
      upperFloorY,
      upperH,
    );
    const upstairsEastWin = buildWindowAssembly({
      width: 1.75,
      height: 1.68,
      sillY: 0.74,
      kind: 'venetian',
      facing: 'east',
      trimMat: furnMats.whiteTrim,
      textures: winTextures,
    });
    upstairsEastWin.group.position.set(4.32, upperFloorY, -0.85);
    upstairsEastWin.group.rotation.y = -Math.PI / 2;
    this.scene.add(upstairsEastWin.group);
    this.windows.push(upstairsEastWin);

    // Framed wall art in Living Room & Stairwell wall
    const artCanvasMat = new THREE.MeshStandardMaterial({ color: 0x263247, roughness: 0.45 });
    for (const [fx, fy, fz, ry] of [
      [-6.8, 1.72, 1.59, 0],
      [-2.8, 1.65, 2.6, -Math.PI / 2],
      [2.1, 2.95, 4.6, -Math.PI / 2],
    ]) {
      const pic = new THREE.Group();
      const frame = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.44, 0.04), furnMats.darkWood);
      const canvas = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.34, 0.045),
        artCanvasMat,
      );
      pic.add(frame, canvas);
      pic.position.set(fx, fy, fz);
      pic.rotation.y = ry;
      archGroup.add(pic);
    }

    // --- PLACE STATIC INTERIOR FURNITURE INTO archGroup FOR UNIFIED MATERIAL BATCHING ---
    const sofa = buildPlushSofaGroup(furnMats);
    sofa.position.set(-6.55, 0, 4.55);
    sofa.rotation.y = Math.PI / 2;
    archGroup.add(sofa);

    const coffeeTable = buildCoffeeTableGroup(furnMats, this.isSoftwareGl);
    coffeeTable.position.set(-4.55, 0, 4.55);
    coffeeTable.rotation.y = Math.PI / 2;
    archGroup.add(coffeeTable);

    archGroup.add(buildHallwayDetailsGroup(furnMats));
    archGroup.add(buildBedroomFurnitureGroup(furnMats));

    const diningSet = buildDiningSetGroup(furnMats);
    diningSet.position.set(-0.25, 0, -1.65);
    diningSet.rotation.y = Math.PI / 2;
    archGroup.add(diningSet);

    const sideboard = buildSideboardGroup(furnMats);
    sideboard.position.set(-2.05, 0, -1.65);
    archGroup.add(sideboard);

    const island = buildKitchenIslandGroup(furnMats);
    island.position.set(2.75, 0, 1.05);
    archGroup.add(island);

    archGroup.add(buildFoyerStairsGroup(furnMats, wallMat));
    archGroup.add(buildSecondFloorFurnitureGroup(furnMats));
    archGroup.add(buildStudyClassroomGroup(furnMats));

    // --- PLACE INTERACTIVE LAMPS (kept separate for raycasting & emissive toggles) ---
    const livingLamp = buildInteractiveTableLamp(
      'lamp-living',
      'Lampu Meja Ruang Tamu',
      'Ruang Tamu',
      furnMats,
    );
    livingLamp.group.position.set(-6.55, 0, 2.95);
    this.scene.add(livingLamp.group);
    this.lamps.push(livingLamp);

    const bedroomLamp = buildTabletopLamp(
      'lamp-bedroom',
      'Lampu Meja Kamar Tidur',
      'Kamar Tidur',
      furnMats,
    );
    bedroomLamp.group.position.set(-6.34, 1.36, -9.05);
    this.scene.add(bedroomLamp.group);
    this.lamps.push(bedroomLamp);

    const chandelier = buildChandelierLamp(
      'lamp-dining',
      'Lampu Gantung Ruang Makan',
      'Ruang Makan',
      furnMats,
    );
    chandelier.group.position.set(-0.25, 0, -1.65);
    this.scene.add(chandelier.group);
    this.lamps.push(chandelier);

    const upstairsLamp = buildTabletopLamp(
      'lamp-upstairs',
      'Lampu Meja Lantai 2',
      'Lantai 2',
      furnMats,
    );
    upstairsLamp.group.position.set(-1.42, SECOND_FLOOR_Y + 0.76, -3.98);
    this.scene.add(upstairsLamp.group);
    this.lamps.push(upstairsLamp);

    this.lampHitProxies = this.lamps.map((l) => l.hitProxy);

    for (const lamp of this.lamps) {
      // Keep visible = true so NUM_POINT_LIGHTS stays constant (0 runtime shader recompiles)
      lamp.pointLight.visible = true;
      lamp.pointLight.intensity = lamp.isOn ? (lamp.id === 'lamp-dining' ? 2.6 : 1.95) : 0;
      lamp.group.updateMatrixWorld(true);
      const staticLampParts: THREE.Mesh[] = [];
      lamp.group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || obj instanceof THREE.InstancedMesh) return;
        if (obj === lamp.hitProxy) return;
        const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (mat && lamp.emissiveMaterials.includes(mat as THREE.MeshStandardMaterial)) {
          return;
        }
        staticLampParts.push(obj);
      });
      for (const part of staticLampParts) {
        part.matrixWorld.decompose(part.position, part.quaternion, part.scale);
        part.removeFromParent();
        archGroup.add(part);
      }
    }

    // Hoist static window trim meshes into archGroup across nested groups (skipping moving slats)
    for (const win of this.windows) {
      win.group.updateMatrixWorld(true);
      const staticWinTrims: THREE.Mesh[] = [];
      const scanWin = (node: THREE.Object3D): void => {
        if (node === win.slatPivotGroup) return;
        if (
          node instanceof THREE.Mesh &&
          !(node instanceof THREE.InstancedMesh) &&
          node.material === furnMats.whiteTrim
        ) {
          staticWinTrims.push(node);
          return;
        }
        for (let i = 0; i < node.children.length; i++) {
          scanWin(node.children[i]);
        }
      };
      scanWin(win.group);
      for (const trimMesh of staticWinTrims) {
        const parent = trimMesh.parent;
        trimMesh.matrixWorld.decompose(trimMesh.position, trimMesh.quaternion, trimMesh.scale);
        trimMesh.removeFromParent();
        if (parent && parent !== win.group && parent.children.length === 0) {
          parent.removeFromParent();
        }
        archGroup.add(trimMesh);
      }
    }

    // Batch static architectural + interior furniture meshes partitioned by 6 spatial zones
    // and exact (material.uuid, castShadow, receiveShadow) keys for frustum & shadow fidelity.
    archGroup.updateMatrixWorld(true);

    interface PendingEntry {
      mesh: THREE.Mesh;
      origMat: THREE.Material;
    }
    interface PendingBucket {
      zoneId: StaticZoneId;
      castShadow: boolean;
      receiveShadow: boolean;
      vcSpec: {
        vcKey: string;
        side: THREE.Side;
        rBucket: number;
        mBucket: number;
      } | null;
      distinctMats: Set<THREE.Material>;
      entries: PendingEntry[];
    }

    const pendingZoneBuckets = new Map<StaticZoneId, Map<string, PendingBucket>>();
    const passthroughStatic: THREE.Object3D[] = [];
    const sourceGeosToDispose = new Set<THREE.BufferGeometry>();

    const collectStatic = (obj: THREE.Object3D): void => {
      if (!obj.visible) return;
      if (
        obj instanceof THREE.InstancedMesh ||
        obj instanceof THREE.Points ||
        obj instanceof THREE.LineSegments ||
        obj instanceof THREE.Light
      ) {
        passthroughStatic.push(obj);
        return;
      }
      if (obj instanceof THREE.Mesh) {
        if (Array.isArray(obj.material) && obj.material.length > 1) {
          passthroughStatic.push(obj);
          return;
        }
        const origMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        const srcGeo = obj.geometry;
        if (origMat && srcGeo) {
          if (!srcGeo.boundingBox) {
            srcGeo.computeBoundingBox();
          }
          if (srcGeo.boundingBox) {
            _tmpBox.copy(srcGeo.boundingBox).applyMatrix4(obj.matrixWorld);
            _tmpBox.getCenter(_tmpCenter);
          } else {
            _tmpCenter.setFromMatrixPosition(obj.matrixWorld);
          }
          const zoneId = classifyStaticZone(_tmpCenter.x, _tmpCenter.y, _tmpCenter.z);
          const castBit = obj.castShadow ? 1 : 0;
          const recvBit = obj.receiveShadow ? 1 : 0;

          let vcSpec: PendingBucket['vcSpec'] = null;
          let pendingKey: string;
          if (isMergeableUntexturedStandard(origMat)) {
            // 0.10 roughness step only on matte dielectrics (keeps plushSofa 0.88->0.90 exact);
            // 0.05 fine step on satin materials; glossy/metallic skipped by guard above.
            const isMatteDielectric = origMat.roughness >= 0.45 && origMat.metalness <= 0.1;
            const rStep = isMatteDielectric ? 10 : 20;
            const mStep = isMatteDielectric ? 10 : 20;
            const rBucket = Math.round(origMat.roughness * rStep) / rStep;
            const mBucket = Math.round(origMat.metalness * mStep) / mStep;
            const vcKey = `${origMat.side}:${rBucket.toFixed(2)}:${mBucket.toFixed(2)}`;
            vcSpec = { vcKey, side: origMat.side, rBucket, mBucket };
            pendingKey = `vc:${vcKey}:${castBit}:${recvBit}`;
          } else {
            pendingKey = `mat:${origMat.uuid}:${castBit}:${recvBit}`;
          }

          let zoneMap = pendingZoneBuckets.get(zoneId);
          if (!zoneMap) {
            zoneMap = new Map<string, PendingBucket>();
            pendingZoneBuckets.set(zoneId, zoneMap);
          }
          let bucket = zoneMap.get(pendingKey);
          if (!bucket) {
            bucket = {
              zoneId,
              castShadow: obj.castShadow,
              receiveShadow: obj.receiveShadow,
              vcSpec,
              distinctMats: new Set<THREE.Material>(),
              entries: [],
            };
            zoneMap.set(pendingKey, bucket);
          }
          bucket.distinctMats.add(origMat);
          bucket.entries.push({ mesh: obj, origMat });
          sourceGeosToDispose.add(srcGeo);
        }
      }
      for (let i = 0; i < obj.children.length; i++) {
        collectStatic(obj.children[i]);
      }
    };
    collectStatic(archGroup);

    const vcMatCache = new Map<string, THREE.MeshStandardMaterial>();
    const replacedOrigMats = new Set<THREE.Material>();
    const retainedMats = new Set<THREE.Material>();
    const batchedArchGroup = new THREE.Group();
    batchedArchGroup.name = 'batchedArchZones';
    const westBedroomHallGroup = new THREE.Group();
    westBedroomHallGroup.name = 'westBedroomHall';

    for (const [zoneId, zonePending] of pendingZoneBuckets) {
      const zoneGroup = new THREE.Group();
      zoneGroup.name = zoneId;

      const archBuckets = new Map<
        string,
        {
          material: THREE.Material;
          castShadow: boolean;
          receiveShadow: boolean;
          renderOrder: number;
          containsWallOrTrim: boolean;
          geos: THREE.BufferGeometry[];
        }
      >();

      for (const pending of zonePending.values()) {
        // Only quantize & bake vertex colors when >= 2 distinct materials share this bucket
        const useVc = pending.vcSpec !== null && pending.distinctMats.size >= 2;
        let targetMat: THREE.Material;
        if (useVc && pending.vcSpec) {
          let vcMat = vcMatCache.get(pending.vcSpec.vcKey);
          if (!vcMat) {
            vcMat = new THREE.MeshStandardMaterial({
              color: 0xffffff,
              roughness: pending.vcSpec.rBucket,
              metalness: pending.vcSpec.mBucket,
              side: pending.vcSpec.side,
              vertexColors: true,
            });
            vcMatCache.set(pending.vcSpec.vcKey, vcMat);
          }
          targetMat = vcMat;
          for (const m of pending.distinctMats) {
            replacedOrigMats.add(m);
          }
        } else {
          targetMat = pending.entries[0].origMat;
        }

        const bucketKey = `${targetMat.uuid}:${pending.castShadow ? 1 : 0}:${pending.receiveShadow ? 1 : 0}`;
        let bucket = archBuckets.get(bucketKey);
        if (!bucket) {
          bucket = {
            material: targetMat,
            castShadow: pending.castShadow,
            receiveShadow: pending.receiveShadow,
            renderOrder: 0,
            containsWallOrTrim: false,
            geos: [],
          };
          archBuckets.set(bucketKey, bucket);
        }
        if (pending.distinctMats.has(wallMat) || pending.distinctMats.has(furnMats.whiteTrim)) {
          bucket.containsWallOrTrim = true;
        }

        const preserveIndex = pending.entries.length === 1 && !useVc;
        for (const entry of pending.entries) {
          const bakeColor = useVc
            ? (entry.origMat as THREE.MeshStandardMaterial).color
            : undefined;
          const normalized = normalizeForMerge(entry.mesh, bakeColor, preserveIndex);
          if (!normalized) continue;
          if (entry.mesh.renderOrder > bucket.renderOrder) {
            bucket.renderOrder = entry.mesh.renderOrder;
          }
          bucket.geos.push(normalized);
        }
      }

      for (const bucket of archBuckets.values()) {
        if (bucket.geos.length === 0) continue;
        const zoneIdx = ZONE_INDEX[zoneId];
        const isWallBoundary = bucket.containsWallOrTrim;
        const merged =
          bucket.geos.length === 1 ? bucket.geos[0] : mergeGeometries(bucket.geos, false);
        if (merged) {
          if (bucket.geos.length > 1) {
            for (const g of bucket.geos) {
              g.dispose();
            }
          }
          merged.computeBoundingBox();
          merged.computeBoundingSphere();
          const batchedMesh = new THREE.Mesh(merged, bucket.material);
          batchedMesh.castShadow = bucket.castShadow;
          batchedMesh.receiveShadow = bucket.receiveShadow;
          batchedMesh.renderOrder = !bucket.material.transparent ? -20 : bucket.renderOrder;
          zoneGroup.add(batchedMesh);
          retainedMats.add(bucket.material);
          if (merged.boundingBox) {
            this.portalEntries.push({
              zoneIdx,
              mesh: batchedMesh,
              worldBox: merged.boundingBox.clone(),
              isWallBoundary,
              isConditionalFx: false,
            });
          }
        } else {
          // Graceful fallback: never silently discard geometry or leak materials if merge fails
          for (const g of bucket.geos) {
            g.computeBoundingBox();
            g.computeBoundingSphere();
            const fallbackMesh = new THREE.Mesh(g, bucket.material);
            fallbackMesh.castShadow = bucket.castShadow;
            fallbackMesh.receiveShadow = bucket.receiveShadow;
            fallbackMesh.renderOrder = !bucket.material.transparent ? -20 : bucket.renderOrder;
            zoneGroup.add(fallbackMesh);
            if (g.boundingBox) {
              this.portalEntries.push({
                zoneIdx,
                mesh: fallbackMesh,
                worldBox: g.boundingBox.clone(),
                isWallBoundary,
                isConditionalFx: false,
              });
            }
          }
          retainedMats.add(bucket.material);
        }
      }

      if (zoneGroup.children.length > 0) {
        if (zoneId === 'westHallway' || zoneId === 'westBedroom') {
          westBedroomHallGroup.add(zoneGroup);
        } else {
          batchedArchGroup.add(zoneGroup);
        }
      }
    }
    if (westBedroomHallGroup.children.length > 0) {
      batchedArchGroup.add(westBedroomHallGroup);
    }

    for (const srcGeo of sourceGeosToDispose) {
      srcGeo.dispose();
    }
    for (const m of replacedOrigMats) {
      if (!retainedMats.has(m)) {
        this.extraMaterialsToDispose.add(m);
      }
    }
    for (const vcMat of vcMatCache.values()) {
      if (!retainedMats.has(vcMat)) {
        this.extraMaterialsToDispose.add(vcMat);
      }
    }
    for (const obj of passthroughStatic) {
      obj.matrixWorld.decompose(obj.position, obj.quaternion, obj.scale);
      obj.updateMatrix();
      batchedArchGroup.add(obj);
    }
    this.scene.add(batchedArchGroup);

    // Register window portals (for exact outdoor culling) & window/lamp visual meshes (never PointLights!)
    for (const win of this.windows) {
      win.group.updateMatrixWorld(true);
      const px = win.group.position.x;
      const py = win.group.position.y;
      const pz = win.group.position.z;
      const wz = ZONE_INDEX[classifyStaticZone(px, py + 0.5, pz)];
      const hw = win.width * 0.5 + 0.1;
      const yMin = py + win.sillY - 0.1;
      const yMax = py + win.sillY + win.height + 0.1;
      const apertureBox =
        win.facing === 'north'
          ? new THREE.Box3(
              new THREE.Vector3(px - hw, yMin, pz - 0.18),
              new THREE.Vector3(px + hw, yMax, pz + 0.18),
            )
          : new THREE.Box3(
              new THREE.Vector3(px - 0.18, yMin, pz - hw),
              new THREE.Vector3(px + 0.18, yMax, pz + hw),
            );
      this.windowPortals.push({
        zoneIdx: wz,
        facing: win.facing,
        planeCoord: win.facing === 'north' ? pz : px,
        worldBox: apertureBox,
      });
      win.group.traverse((obj) => {
        if (
          !(
            obj instanceof THREE.Mesh ||
            obj instanceof THREE.Points ||
            obj instanceof THREE.LineSegments
          )
        ) {
          return;
        }
        const worldBox = new THREE.Box3();
        if (obj instanceof THREE.InstancedMesh && obj.boundingSphere) {
          const r = obj.boundingSphere.radius + 0.15;
          const c = obj.boundingSphere.center;
          worldBox
            .set(new THREE.Vector3(c.x - r, c.y - r, c.z - r), new THREE.Vector3(c.x + r, c.y + r, c.z + r))
            .applyMatrix4(obj.matrixWorld);
        } else {
          if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
          if (obj.geometry.boundingBox) {
            worldBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
            if (obj === win.mistPoints || obj === win.rainLines) {
              worldBox.expandByScalar(0.65);
            }
          } else {
            return;
          }
        }
        this.portalEntries.push({
          zoneIdx: wz,
          mesh: obj,
          worldBox,
          isWallBoundary: false,
          isConditionalFx: obj === win.rainLines || obj === win.mistPoints,
        });
      });
    }
    for (const lamp of this.lamps) {
      lamp.group.updateMatrixWorld(true);
      const lz = ZONE_INDEX[
        classifyStaticZone(lamp.group.position.x, lamp.group.position.y + 0.2, lamp.group.position.z)
      ];
      lamp.group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || obj === lamp.hitProxy) return;
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        if (!obj.geometry.boundingBox) return;
        this.portalEntries.push({
          zoneIdx: lz,
          mesh: obj,
          worldBox: obj.geometry.boundingBox.clone().applyMatrix4(obj.matrixWorld),
          isWallBoundary: false,
          isConditionalFx: false,
        });
      });
    }

    // --- FLOATING DUST MOTES IN WINDOW SUNBEAMS (Ground + Second Floor) ---
    const moteCount = 220;
    const positions = new Float32Array(moteCount * 3);
    const phases = new Float32Array(moteCount);

    const beamCenters: Array<[number, number, number]> = [
      [-6.8, 0.35, 4.4],
      [-4.25, 0.35, -8.2],
      [1.65, 0.35, -2.8],
      [8.2, 0.35, -2.2],
      [8.2, 0.35, 0.3],
      [1.45, SECOND_FLOOR_Y + 0.35, -2.8],
      [2.85, SECOND_FLOOR_Y + 0.35, -0.85],
    ];
    let seed = 7717;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < moteCount; i++) {
      const c = beamCenters[i % beamCenters.length];
      positions[i * 3] = c[0] + (rand() - 0.5) * 3.1;
      positions[i * 3 + 1] = c[1] + rand() * 2.1;
      positions[i * 3 + 2] = c[2] + (rand() - 0.5) * 3.1;
      phases[i] = i * 1.7;
    }

    const moteCanvas = document.createElement('canvas');
    moteCanvas.width = 32;
    moteCanvas.height = 32;
    const mCtx = moteCanvas.getContext('2d')!;
    const mGrad = mCtx.createRadialGradient(16, 16, 1, 16, 16, 16);
    mGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    mGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.45)');
    mGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    mCtx.fillStyle = mGrad;
    mCtx.fillRect(0, 0, 32, 32);
    const moteTex = new THREE.CanvasTexture(moteCanvas);
    moteTex.colorSpace = THREE.SRGBColorSpace;

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    dustGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    this.dustMat = new THREE.PointsMaterial({
      color: 0xffe4ad,
      map: moteTex,
      size: 0.065,
      transparent: true,
      opacity: 0.4,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.dustMat.customProgramCacheKey = () => 'dust-motes-gpu-bob-v1';
    this.dustMat.onBeforeCompile = (shader) => {
      shader.uniforms.uElapsed = this.dustElapsedUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float aPhase;\nuniform float uElapsed;',
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\ntransformed.y += sin(uElapsed * 0.65 + aPhase) * 0.08;',
        );
    };
    this.dustPoints = new THREE.Points(dustGeo, this.dustMat);
    this.scene.add(this.dustPoints);
  }

  private applyAtmosphereAndWeather(baseAtmo: AtmosphereState, dt: number): void {
    const weatherFx = applyWeatherToAtmosphere(baseAtmo, this.weatherReport);
    const atmo = weatherFx.atmosphere;

    this.currentRainIntensity = THREE.MathUtils.damp(
      this.currentRainIntensity,
      weatherFx.rainIntensity,
      4.5,
      dt,
    );
    this.currentMistIntensity = THREE.MathUtils.damp(
      this.currentMistIntensity,
      weatherFx.mistIntensity,
      4.5,
      dt,
    );

    // Subtle distant storm lightning flash
    if (weatherFx.canLightningFlash) {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningFlash = 1.0;
        this.lightningTimer = 7.5 + ((Math.sin(this.elapsedSec * 13.7) + 1) * 3.5);
        this.audio.playThunderRumble();
      }
    }
    if (this.lightningFlash > 0.005) {
      this.lightningFlash = THREE.MathUtils.damp(this.lightningFlash, 0, 8.5, dt);
    } else {
      this.lightningFlash = 0;
    }

    _sunColor.set(atmo.directionalHex);
    _hemiSky.set(atmo.hemiSkyHex);
    _hemiGround.set(atmo.hemiGroundHex);
    _fogColor.set(atmo.fogHex);

    this.renderer.toneMappingExposure = atmo.exposure + this.lightningFlash * 0.14;
    this.scene.environmentIntensity = atmo.presetMatch === 'subuh' ? 0.06 : 0.17;
    this.fog.color.copy(_fogColor);
    // Calibrated fog density preserves moody interior falloff while letting 3D outdoor trees, fences & houses read clearly!
    this.fog.density = atmo.fogDensity * 0.44;
    (this.scene.background as THREE.Color).copy(_fogColor);

    this.hemiLight.color.copy(_hemiSky);
    this.hemiLight.groundColor.copy(_hemiGround);
    this.hemiLight.intensity = atmo.hemiIntensity + this.lightningFlash * 0.35;

    const r = 18;
    const cosEl = Math.cos(atmo.sunElevationRad);
    this.sunLight.position.set(
      Math.sin(atmo.sunAzimuthRad) * cosEl * r,
      Math.max(2.5, Math.sin(atmo.sunElevationRad) * r),
      -Math.cos(atmo.sunAzimuthRad) * cosEl * r,
    );
    this.sunLight.color.copy(_sunColor);
    this.sunLight.intensity = atmo.directionalIntensity + this.lightningFlash * 1.4;

    if (
      !this.isSoftwareGl &&
      (this.shadowDirty ||
        !Number.isFinite(this.lastShadowSunPos.x) ||
        this.lastShadowSunPos.distanceToSquared(this.sunLight.position) > 0.04)
    ) {
      this.lastShadowSunPos.copy(this.sunLight.position);
      this.shadowDirty = false;
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (this.outdoorRig) {
      updateOutdoorWorld(
        this.outdoorRig,
        atmo,
        this.currentRainIntensity,
        this.currentMistIntensity,
        this.lightningFlash,
        this.elapsedSec,
        dt,
      );
    }

    const camX = this.mode === 'title' ? this.camera.position.x : this.playerX;
    const camY = this.mode === 'title' ? 0 : this.playerPhysicsFloorY;
    const camZ = this.mode === 'title' ? this.camera.position.z : this.playerZ;

    for (const w of this.windows) {
      const wx = w.group.position.x;
      const wy = w.group.position.y;
      const wz = w.group.position.z;
      const dx = wx - camX;
      const dz = wz - camZ;
      const dist = Math.hypot(dx, dz);
      const sameFloor = Math.abs(wy - camY) < 2.2;
      const fadeStart = sameFloor ? 12.5 : 8.5;
      const fadeEnd = sameFloor ? 17.5 : 14.0;
      const weatherFade = 1 - THREE.MathUtils.smoothstep(dist, fadeStart, fadeEnd);
      updateWindowAssembly(
        w,
        atmo,
        this.blindsOpen,
        dt,
        this.currentRainIntensity * weatherFade,
        this.currentMistIntensity * weatherFade,
        weatherFx.windLeanRad,
        this.elapsedSec,
        this.lightningFlash,
      );
    }

    this.dustMat.color.copy(_sunColor);
    this.dustMat.opacity = atmo.dustOpacity * (this.blindsOpen ? 0.65 : 0.28);
  }

  private updateCameraZoom(dt: number): HandycamZoomSnapshot {
    const isHoldZoomActive =
      this.mode === 'playing' && (this.keysHeld.has('KeyC') || this.isRightMouseZoomHeld);
    const desiredZoom = isHoldZoomActive ? this.holdZoomMult : this.scrollZoomMult;

    if (Math.abs(desiredZoom - this.currentZoomMult) > 0.002) {
      const zoomingIn = desiredZoom > this.currentZoomMult;
      // Smooth OptiFine + Outlast camcorder optical servo curve
      this.currentZoomMult = THREE.MathUtils.damp(
        this.currentZoomMult,
        desiredZoom,
        zoomingIn ? 9.2 : 7.8,
        dt,
      );
    } else {
      this.currentZoomMult = desiredZoom;
    }

    const snap = computeZoomSnapshot(this.currentZoomMult);
    if (Math.abs(this.camera.fov - snap.fovDeg) > 0.02) {
      this.camera.fov = snap.fovDeg;
      this.camera.updateProjectionMatrix();
    }

    const now = performance.now();
    const settledChange =
      Math.abs(this.currentZoomMult - desiredZoom) < 0.01 &&
      Math.abs(this.currentZoomMult - this.lastNotifiedZoom) > 0.01;
    if (
      settledChange ||
      (Math.abs(this.currentZoomMult - this.lastNotifiedZoom) > 0.03 &&
        now - this.lastZoomNotifyMs >= 80)
    ) {
      this.lastNotifiedZoom = this.currentZoomMult;
      this.lastZoomNotifyMs = now;
      this.callbacks.onZoomChange(snap);
    }

    return snap;
  }

  private shouldRunLoop(): boolean {
    return (
      !this.disposed &&
      this.mode !== 'paused' &&
      !(typeof document !== 'undefined' && document.hidden) &&
      !this.isContextLost
    );
  }

  private deletePendingSync(): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext | null;
    const canDelete = Boolean(gl && typeof gl.deleteSync === 'function' && !gl.isContextLost());
    if (this.syncQueue.length > 0) {
      if (canDelete && gl) {
        for (let i = 0; i < this.syncQueue.length; i++) {
          gl.deleteSync(this.syncQueue[i]);
        }
      }
      this.syncQueue.length = 0;
    }
    if (this.softwareSync) {
      if (canDelete && gl) {
        gl.deleteSync(this.softwareSync);
      }
      this.softwareSync = null;
    }
  }

  private cancelPendingTick(): void {
    this.loopToken += 1;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.timeoutId !== 0) {
      clearTimeout(this.timeoutId);
      this.timeoutId = 0;
    }
    this.isLoopScheduled = false;
    this.awaitingPrevSyncBeforeNextTick = false;
    this.syncSpinCount = 0;
    this.deletePendingSync();
  }

  private ensureUncappedChannel(): MessageChannel | null {
    if (typeof MessageChannel === 'undefined') return null;
    if (!this.uncappedChannel) {
      this.uncappedChannel = new MessageChannel();
      this.uncappedChannel.port1.onmessage = this.onUncappedPortMessage;
    }
    return this.uncappedChannel;
  }

  private pollSyncReady(sync: WebGLSync | null): boolean {
    if (!sync) return true;
    const gl = this.renderer.getContext() as WebGL2RenderingContext | null;
    if (!gl || gl.isContextLost()) {
      return true;
    }
    const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
    return status !== gl.UNSIGNALED;
  }

  private retireCompletedSyncs(gl: WebGL2RenderingContext): void {
    while (this.syncQueue.length > 0 && this.pollSyncReady(this.syncQueue[0])) {
      const done = this.syncQueue.shift()!;
      gl.deleteSync(done);
    }
  }

  private pollUncappedSyncOrBackoff(): void {
    if (!this.shouldRunLoop() || !this.uncapped || this.isSoftwareGl) {
      this.isLoopScheduled = false;
      this.awaitingPrevSyncBeforeNextTick = false;
      this.syncSpinCount = 0;
      this.deletePendingSync();
      return;
    }
    const gl = this.renderer.getContext() as WebGL2RenderingContext | null;
    if (gl && !gl.isContextLost()) {
      this.retireCompletedSyncs(gl);
      if (this.syncQueue.length >= this.maxSyncQueue) {
        const token = this.loopToken;
        this.isLoopScheduled = true;
        // For strict 1-sync (?sync=1), allow a few brief MessageChannel yields before sleeping
        // so fast fences retire without paying Windows setTimeout(1) quantization.
        if (this.maxSyncQueue === 1 && this.syncSpinCount < 4 && this.uncappedChannel) {
          this.syncSpinCount += 1;
          this.uncappedChannel.port2.postMessage(token);
          return;
        }
        // Bounce back through MessageChannel after setTimeout(1) to reset Chromium's
        // nested-timer counter (avoids the HTML5 >=5 nesting 4ms clamp!).
        this.timeoutId = window.setTimeout(() => {
          this.timeoutId = 0;
          if (token !== this.loopToken) return;
          if (this.uncappedChannel) {
            this.uncappedChannel.port2.postMessage(token);
          } else {
            this.isLoopScheduled = false;
            this.pollUncappedSyncOrBackoff();
          }
        }, 1);
        return;
      }
    } else {
      this.deletePendingSync();
    }
    this.syncSpinCount = 0;
    this.awaitingPrevSyncBeforeNextTick = false;
    this.tick();
  }

  private onUncappedPortMessage = (event: MessageEvent<number>): void => {
    if (event.data !== this.loopToken) return;
    this.isLoopScheduled = false;
    if (!this.shouldRunLoop() || !this.uncapped || this.isSoftwareGl) {
      this.awaitingPrevSyncBeforeNextTick = false;
      this.deletePendingSync();
      return;
    }
    if (this.awaitingPrevSyncBeforeNextTick && this.syncQueue.length >= this.maxSyncQueue) {
      this.pollUncappedSyncOrBackoff();
      return;
    }
    this.tick();
  };

  private scheduleUncappedTick(): void {
    const channel = this.ensureUncappedChannel();
    if (!channel) {
      this.rafId = requestAnimationFrame(this.tick);
      return;
    }
    const gl = this.renderer.getContext() as WebGL2RenderingContext | null;
    if (gl && typeof gl.fenceSync === 'function' && !gl.isContextLost()) {
      this.retireCompletedSyncs(gl);
      const nextSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (nextSync) {
        this.syncQueue.push(nextSync);
      }
      gl.flush();
      if (this.syncQueue.length >= this.maxSyncQueue) {
        this.awaitingPrevSyncBeforeNextTick = true;
        this.syncSpinCount = 0;
      }
    }
    channel.port2.postMessage(this.loopToken);
  }

  private scheduleNextTick(): void {
    if (!this.shouldRunLoop() || this.isLoopScheduled) return;
    this.isLoopScheduled = true;
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else if (this.uncapped) {
      this.scheduleUncappedTick();
    } else {
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  private resumeLoopIfNeeded(): void {
    if (!this.shouldRunLoop() || this.isLoopScheduled) return;
    this.lastFrameMs = performance.now();
    this.scheduleNextTick();
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext | null;
    const token = this.loopToken;
    if (!gl || typeof gl.fenceSync !== 'function' || gl.isContextLost()) {
      this.timeoutId = window.setTimeout(() => {
        this.timeoutId = 0;
        if (token !== this.loopToken) return;
        cb();
      }, 80);
      return;
    }
    if (this.softwareSync) {
      gl.deleteSync(this.softwareSync);
      this.softwareSync = null;
    }
    this.softwareSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      this.timeoutId = 0;
      if (token !== this.loopToken || !this.shouldRunLoop()) {
        if (this.softwareSync && !gl.isContextLost()) {
          gl.deleteSync(this.softwareSync);
        }
        this.softwareSync = null;
        this.isLoopScheduled = false;
        return;
      }
      if (gl.isContextLost()) {
        this.softwareSync = null;
        this.isLoopScheduled = false;
        return;
      }
      const state = this.softwareSync && gl.getSyncParameter(this.softwareSync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.timeoutId = window.setTimeout(poll, 5);
      } else {
        if (this.softwareSync) {
          gl.deleteSync(this.softwareSync);
          this.softwareSync = null;
        }
        this.timeoutId = window.setTimeout(() => {
          this.timeoutId = 0;
          if (token !== this.loopToken) return;
          cb();
        }, 80);
      }
    };
    this.timeoutId = window.setTimeout(poll, 5);
  }

  private renderSceneWithPortalCulling(): void {
    const entries = this.portalEntries;
    const outEntries = this.outdoorPortalEntries;
    if (entries.length === 0) {
      this.renderer.render(this.scene, this.camera);
      return;
    }

    // Keep all shadow-casting interior & outdoor geometry visible on shadow-map bake frames
    if (!this.isSoftwareGl && this.renderer.shadowMap.needsUpdate) {
      for (let i = 0; i < entries.length; i++) {
        if (!entries[i].isConditionalFx) {
          entries[i].mesh.visible = true;
        }
      }
      for (let i = 0; i < outEntries.length; i++) {
        outEntries[i].mesh.visible = true;
      }
      this.renderer.render(this.scene, this.camera);
      return;
    }

    this.camera.updateMatrixWorld();
    _portalMvp.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const camPos = this.camera.position;
    const startZone = ZONE_INDEX[classifyStaticZone(camPos.x, camPos.y, camPos.z)];

    _zoneRectCount.fill(0);
    addZoneClipRect(startZone, -1, -1, 1, 1);

    let head = 0;
    let tail = 0;
    _bfsZone[tail] = startZone;
    _bfsRect[tail * 4] = -1;
    _bfsRect[tail * 4 + 1] = -1;
    _bfsRect[tail * 4 + 2] = 1;
    _bfsRect[tail * 4 + 3] = 1;
    tail++;

    while (head < tail) {
      const cur = _bfsZone[head];
      const cx0 = _bfsRect[head * 4];
      const cy0 = _bfsRect[head * 4 + 1];
      const cx1 = _bfsRect[head * 4 + 2];
      const cy1 = _bfsRect[head * 4 + 3];
      head++;

      for (let p = 0; p < ZONE_PORTALS.length; p++) {
        const portal = ZONE_PORTALS[p];
        const next = portal[0] === cur ? portal[1] : portal[1] === cur ? portal[0] : -1;
        if (next === -1) continue;
        if (!projectBoxIntoClipRect(portal[2], camPos, _portalMvp, cx0, cy0, cx1, cy1, 0.35)) {
          continue;
        }
        const rx0 = _projOut[0];
        const ry0 = _projOut[1];
        const rx1 = _projOut[2];
        const ry1 = _projOut[3];
        if (addZoneClipRect(next, rx0, ry0, rx1, ry1) && tail < _bfsZone.length) {
          _bfsZone[tail] = next;
          _bfsRect[tail * 4] = rx0;
          _bfsRect[tail * 4 + 1] = ry0;
          _bfsRect[tail * 4 + 2] = rx1;
          _bfsRect[tail * 4 + 3] = ry1;
          tail++;
        }
      }
    }

    const curBounds = ZONE_BOUNDS_EXPANDED[startZone];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const z = entry.zoneIdx;
      let vis = false;
      if (z === startZone) {
        vis = true;
      } else if (_zoneRectCount[z] > 0) {
        vis = boxVisibleInZone(z, entry.worldBox, camPos, _portalMvp, 0.2);
      }
      if (!vis && entry.isWallBoundary && entry.worldBox.intersectsBox(curBounds)) {
        vis = true;
      }
      if (entry.isConditionalFx) {
        if (!vis) entry.mesh.visible = false;
      } else {
        entry.mesh.visible = vis;
      }
    }

    // Project visible exterior window apertures (clipped by their owning zone's portal rects)
    // and cull outdoor sector meshes that lie outside every visible window aperture/half-space.
    let activeWinCount = 0;
    const winPortals = this.windowPortals;
    for (let w = 0; w < winPortals.length; w++) {
      const wp = winPortals[w];
      const rCount = _zoneRectCount[wp.zoneIdx];
      if (rCount === 0) continue;
      const zBase = wp.zoneIdx * MAX_RECTS_PER_ZONE * 4;
      for (let r = 0; r < rCount; r++) {
        const rb = zBase + r * 4;
        if (
          projectBoxIntoClipRect(
            wp.worldBox,
            camPos,
            _portalMvp,
            _zoneRects[rb],
            _zoneRects[rb + 1],
            _zoneRects[rb + 2],
            _zoneRects[rb + 3],
            0.35,
          ) &&
          activeWinCount < _activeWinIdx.length
        ) {
          _activeWinIdx[activeWinCount] = w;
          const ab = activeWinCount * 4;
          _activeWinRect[ab] = _projOut[0];
          _activeWinRect[ab + 1] = _projOut[1];
          _activeWinRect[ab + 2] = _projOut[2];
          _activeWinRect[ab + 3] = _projOut[3];
          activeWinCount++;
        }
      }
    }

    for (let i = 0; i < outEntries.length; i++) {
      const oe = outEntries[i];
      const box = oe.worldBox;
      let vis = false;
      for (let a = 0; a < activeWinCount; a++) {
        const wp = winPortals[_activeWinIdx[a]];
        const outsideOk =
          wp.facing === 'west'
            ? box.min.x <= wp.planeCoord + 0.25
            : wp.facing === 'east'
              ? box.max.x >= wp.planeCoord - 0.25
              : box.min.z <= wp.planeCoord + 0.25;
        if (!outsideOk) continue;
        const ab = a * 4;
        if (
          projectBoxIntoClipRect(
            box,
            camPos,
            _portalMvp,
            _activeWinRect[ab],
            _activeWinRect[ab + 1],
            _activeWinRect[ab + 2],
            _activeWinRect[ab + 3],
            0.25,
            false,
          )
        ) {
          vis = true;
          break;
        }
      }
      oe.mesh.visible = vis;
    }

    if (activeWinCount === 0 && this.outdoorRig) {
      this.outdoorRig.yardRain.visible = false;
      this.outdoorRig.yardMist.visible = false;
    }

    this.renderer.render(this.scene, this.camera);
  }

  private tick = (): void => {
    this.rafId = 0;
    this.isLoopScheduled = false;
    if (!this.shouldRunLoop()) return;

    const nowMs = performance.now();
    const frameMs = Math.max(0.001, nowMs - this.lastFrameMs);
    const rawDt = Math.max(0.0002, (nowMs - this.lastFrameMs) / 1000);
    this.lastFrameMs = nowMs;
    const dt = Math.min(rawDt, 0.05);
    this.elapsedSec += dt;
    const elapsed = this.elapsedSec;

    this.totalFrames++;
    if (this.totalFrames > 2) {
      this.frameTimesMs[this.frameTimesHead] = frameMs;
      this.frameTimesHead = (this.frameTimesHead + 1) % 240;
      if (this.frameTimesCount < 240) this.frameTimesCount++;
    }

    if (Math.abs(this.currentTimeMinutes - this.targetTimeMinutes) > 0.05) {
      this.currentTimeMinutes = THREE.MathUtils.damp(
        this.currentTimeMinutes,
        this.targetTimeMinutes,
        14.0,
        dt,
      );
    } else {
      this.currentTimeMinutes = this.targetTimeMinutes;
    }

    const baseAtmo = evaluateAtmosphere(this.currentTimeMinutes);
    this.applyAtmosphereAndWeather(baseAtmo, dt);
    const zoomSnap = this.updateCameraZoom(dt);
    this.latestZoomSnap = zoomSnap;

    // GPU-driven dust mote vertical drift via uElapsed uniform (zero CPU loop / uploads)
    this.dustElapsedUniform.value = elapsed;

    if (this.mode === 'title') {
      this.titleTourTime += dt;
      const t = this.titleTourTime;
      const tourX = -4.6 + Math.sin(t * 0.22) * 0.85;
      const tourZ = 4.6 + Math.cos(t * 0.18) * 1.1;
      this.camera.position.set(tourX, 1.56, tourZ);
      _euler.set(-0.02 + Math.sin(t * 0.3) * 0.02, 0.48 + Math.sin(t * 0.16) * 0.28, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(_euler);
    } else if (this.mode === 'playing') {
      this.updateFirstPersonMovement(dt, elapsed, zoomSnap);
    }

    this.renderSceneWithPortalCulling();

    this.scheduleNextTick();
  };

  private updateFirstPersonMovement(
    dt: number,
    elapsed: number,
    zoomSnap: HandycamZoomSnapshot,
  ): void {

    if (this.teleportTarget) {
      this.playerX = THREE.MathUtils.damp(this.playerX, this.teleportTarget.x, 9.5, dt);
      this.playerFloorY = THREE.MathUtils.damp(
        this.playerFloorY,
        this.teleportTarget.floorY,
        9.5,
        dt,
      );
      this.playerPhysicsFloorY = this.teleportTarget.floorY;
      this.playerZ = THREE.MathUtils.damp(this.playerZ, this.teleportTarget.z, 9.5, dt);
      this.yaw = THREE.MathUtils.damp(this.yaw, this.teleportTarget.yaw, 9.5, dt);
      this.pitch = THREE.MathUtils.damp(this.pitch, this.teleportTarget.pitch, 9.5, dt);
      this.targetYaw = this.yaw;
      this.targetPitch = this.pitch;

      const distSq =
        (this.playerX - this.teleportTarget.x) ** 2 +
        (this.playerFloorY - this.teleportTarget.floorY) ** 2 +
        (this.playerZ - this.teleportTarget.z) ** 2 +
        (this.yaw - this.teleportTarget.yaw) ** 2;
      if (distSq < 0.0008) {
        this.playerX = this.teleportTarget.x;
        this.playerPhysicsFloorY = this.teleportTarget.floorY;
        this.playerFloorY = this.teleportTarget.floorY;
        this.playerZ = this.teleportTarget.z;
        this.yaw = this.teleportTarget.yaw;
        this.pitch = this.teleportTarget.pitch;
        this.targetYaw = this.yaw;
        this.targetPitch = this.pitch;
        this.teleportTarget = null;
      }
    } else {
      // Smooth OptiFine cinematic camera look damping when zoomed in
      const lookLambda = zoomSnap.isZoomedIn ? 11.5 : 28.0;
      this.yaw = THREE.MathUtils.damp(this.yaw, this.targetYaw, lookLambda, dt);
      this.pitch = THREE.MathUtils.damp(this.pitch, this.targetPitch, lookLambda, dt);
    }

    // Keyboard camera turn support (scaled by zoom so fine aiming works cleanly)
    const turnSpeed = 1.55 * zoomSnap.lookSensitivityScale;
    if (this.keysHeld.has('ArrowLeft')) {
      this.teleportTarget = null;
      this.targetYaw += turnSpeed * dt;
    }
    if (this.keysHeld.has('ArrowRight')) {
      this.teleportTarget = null;
      this.targetYaw -= turnSpeed * dt;
    }

    let moveForward = 0;
    let moveStrafe = 0;
    if (this.keysHeld.has('KeyW') || this.keysHeld.has('ArrowUp')) moveForward += 1;
    if (this.keysHeld.has('KeyS') || this.keysHeld.has('ArrowDown')) moveForward -= 1;
    if (this.keysHeld.has('KeyD')) moveStrafe += 1;
    if (this.keysHeld.has('KeyA')) moveStrafe -= 1;

    if (moveForward !== 0 || moveStrafe !== 0) {
      this.teleportTarget = null;
      const len = Math.hypot(moveForward, moveStrafe);
      moveForward /= len;
      moveStrafe /= len;

      _forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

      const walkSpeed = this.keysHeld.has('ShiftLeft') ? 3.3 : 2.25;
      const nx =
        this.playerX + (_forward.x * moveForward + _right.x * moveStrafe) * walkSpeed * dt;
      const nz =
        this.playerZ + (_forward.z * moveForward + _right.z * moveStrafe) * walkSpeed * dt;

      const [rx, rz, rFloorY] = resolvePlayerMovement3D(
        this.playerX,
        this.playerZ,
        this.playerPhysicsFloorY,
        nx,
        nz,
      );
      const stepDelta = Math.hypot(rx - this.playerX, rz - this.playerZ);
      this.playerX = rx;
      this.playerZ = rz;
      this.playerPhysicsFloorY = rFloorY;

      this.walkBobPhase += stepDelta * 3.8;
      this.stepDistAccum += stepDelta;
      if (this.stepDistAccum >= 1.25) {
        this.stepDistAccum = 0;
        const surface =
          this.currentRoomId === 'study' || this.currentRoomId === 'upstairs'
            ? 'wood'
            : this.currentRoomId === 'foyer' || this.currentRoomId === 'dining'
              ? 'tile'
              : 'carpet';
        this.audio.playFootstep(surface);
      }
    } else {
      this.walkBobPhase = THREE.MathUtils.damp(
        this.walkBobPhase,
        Math.round(this.walkBobPhase / Math.PI) * Math.PI,
        8,
        dt,
      );
    }

    if (!this.teleportTarget) {
      if (Math.abs(this.playerFloorY - this.playerPhysicsFloorY) > 0.0005) {
        this.playerFloorY = THREE.MathUtils.damp(
          this.playerFloorY,
          this.playerPhysicsFloorY,
          15.0,
          dt,
        );
      } else {
        this.playerFloorY = this.playerPhysicsFloorY;
      }
    }

    this.playerY = this.playerFloorY + PLAYER_EYE_HEIGHT;
    const bobOffset = Math.sin(this.walkBobPhase) * 0.024;

    // Outlast Handycam organic handheld breathing & subtle micro-roll
    const swayAmp = zoomSnap.swayAmplitudeRad;
    const swayPitch =
      Math.sin(elapsed * 1.15) * swayAmp + Math.sin(elapsed * 2.45 + 1.1) * (swayAmp * 0.42);
    const swayYaw =
      Math.cos(elapsed * 0.86 + 0.4) * (swayAmp * 0.85) +
      Math.sin(elapsed * 1.92) * (swayAmp * 0.35);
    const swayRoll = zoomSnap.isZoomedIn
      ? Math.sin(elapsed * 0.94 + 0.7) * (swayAmp * 1.35)
      : 0;

    this.camera.position.set(this.playerX, this.playerY + bobOffset, this.playerZ);
    _euler.set(this.pitch + swayPitch, this.yaw + swayYaw, swayRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);

    // Room change check (multi-floor aware!)
    const room = detectRoomAt(this.playerX, this.playerZ, this.playerPhysicsFloorY);
    if (room.id !== this.currentRoomId) {
      this.currentRoomId = room.id;
      this.callbacks.onRoomChange(room);
    }
  }

  private bindInputListeners(): void {
    const canvas = this.renderer.domElement;

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('contextmenu', this.onContextMenu);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
  }

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.mode !== 'playing') return;
    e.preventDefault();
    this.audio.start();

    const step = e.deltaY < 0 ? 0.38 : -0.38;
    const isHoldZoomActive = this.keysHeld.has('KeyC') || this.isRightMouseZoomHeld;

    if (isHoldZoomActive) {
      const next = THREE.MathUtils.clamp(this.holdZoomMult + step, 1.35, MAX_ZOOM_MULT);
      if (Math.abs(next - this.holdZoomMult) > 0.01) {
        this.audio.playZoomServo(step > 0);
        this.holdZoomMult = next;
      }
    } else {
      const next = THREE.MathUtils.clamp(this.scrollZoomMult + step, MIN_ZOOM_MULT, MAX_ZOOM_MULT);
      if (Math.abs(next - this.scrollZoomMult) > 0.01) {
        this.audio.playZoomServo(step > 0);
        this.scrollZoomMult = next;
      }
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    ) {
      return;
    }
    const wasCHeld = this.keysHeld.has('KeyC');
    this.keysHeld.add(e.code);

    if (this.mode !== 'playing') return;

    if (!wasCHeld && e.code === 'KeyC') {
      this.audio.start();
      this.audio.playZoomServo(true);
    } else if (!e.repeat && e.code === 'KeyE') {
      this.toggleNearestLamp();
    } else if (e.code === 'Equal' || e.code === 'NumpadAdd') {
      this.stepZoom(0.45);
    } else if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
      this.stepZoom(-0.45);
    } else if (!e.repeat && e.code === 'Digit0') {
      this.resetZoom();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'KeyC' && this.keysHeld.has('KeyC') && this.mode === 'playing') {
      this.audio.playZoomServo(false);
    }
    this.keysHeld.delete(e.code);
  };

  private onWindowBlur = (): void => {
    this.keysHeld.clear();
    this.isDraggingLook = false;
    this.isRightMouseZoomHeld = false;
  };

  private onContextLost = (e: Event): void => {
    e.preventDefault();
    this.isContextLost = true;
    this.cancelPendingTick();
  };

  private onContextRestored = (): void => {
    this.isContextLost = false;
    // Skip .dispose() on pre-loss WebGLRenderTargets: their old WebGLTextures 'dispose'
    // listeners hold invalidated framebuffers from the lost context generation, which raises
    // GL_INVALID_OPERATION (1282) on gl.deleteFramebuffer() after restore.
    if (!this.lowQuality) {
      this.rebuildEnvironment(false);
    } else {
      this.envRenderTarget = null;
      this.scene.environment = null;
    }
    this.sunLight.shadow.map = null;
    this.shadowDirty = true;
    this.lastShadowSunPos.set(Number.NaN, Number.NaN, Number.NaN);
    this.renderer.shadowMap.needsUpdate = !this.isSoftwareGl;
    if (this.mode === 'paused' && !this.disposed) {
      this.renderSceneWithPortalCulling();
    } else {
      this.resumeLoopIfNeeded();
    }
  };

  private onVisibilityChange = (): void => {
    if (document.hidden) {
      this.keysHeld.clear();
      this.isDraggingLook = false;
      this.isRightMouseZoomHeld = false;
      this.cancelPendingTick();
    } else {
      this.resumeLoopIfNeeded();
    }
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.mode !== 'playing') return;
    this.audio.start();
    this.pointerDownButton = e.button;

    // Right mouse button = Outlast Handycam hold-to-zoom + smooth drag look!
    if (e.button === 2) {
      this.isRightMouseZoomHeld = true;
      this.audio.playZoomServo(true);
    }

    this.isDraggingLook = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.mode !== 'playing') return;

    if (this.isDraggingLook) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.teleportTarget = null;

      // OptiFine proportional zoom look scaling
      const sensScale = this.latestZoomSnap.lookSensitivityScale;
      this.targetYaw -= dx * 0.0042 * sensScale;
      this.targetPitch = THREE.MathUtils.clamp(
        this.targetPitch - dy * 0.0036 * sensScale,
        -0.82,
        0.82,
      );
      return;
    }

    const now = performance.now();
    if (now - this.lastHoverRaycastMs < 65) return;
    this.lastHoverRaycastMs = now;

    const hitLamp = this.raycastLampAt(e.clientX, e.clientY);
    const nextLabel = hitLamp ? hitLamp.label : null;
    if (nextLabel !== this.hoveredLampLabel) {
      this.hoveredLampLabel = nextLabel;
      this.renderer.domElement.style.cursor = nextLabel ? 'pointer' : 'grab';
      this.notifyLampState();
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.button === 2 && this.isRightMouseZoomHeld) {
      this.isRightMouseZoomHeld = false;
      this.audio.playZoomServo(false);
    }

    if (!this.isDraggingLook) return;
    this.isDraggingLook = false;

    const dragDist = Math.hypot(
      e.clientX - this.pointerDownPos.x,
      e.clientY - this.pointerDownPos.y,
    );
    if (this.pointerDownButton === 0 && dragDist < 6 && this.mode === 'playing') {
      const hitLamp = this.raycastLampAt(e.clientX, e.clientY);
      if (hitLamp) {
        this.setLampState(hitLamp, !hitLamp.isOn);
      }
    }
  };

  private raycastLampAt(clientX: number, clientY: number): InteractiveLampRig | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    _pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    _pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(_pointerNdc, this.camera);
    this.raycaster.far = 7.5;
    const hits = this.raycaster.intersectObjects(this.lampHitProxies, false);
    if (hits.length === 0) return null;
    const id = hits[0].object.userData?.interactLampId as string | undefined;
    return this.lamps.find((l) => l.id === id) ?? null;
  }

  private setLampState(lamp: InteractiveLampRig, on: boolean): void {
    lamp.isOn = on;
    lamp.pointLight.visible = true;
    lamp.pointLight.intensity = on ? (lamp.id === 'lamp-dining' ? 2.6 : 1.95) : 0;
    for (const mat of lamp.emissiveMaterials) {
      mat.emissive.setHex(on ? 0xffa84c : 0x000000);
      mat.emissiveIntensity = on ? 1.45 : 0;
    }
    this.audio.playSwitchClick(on);
    this.notifyLampState();
  }

  private notifyLampState(): void {
    const activeCount = this.lamps.filter((l) => l.isOn).length;
    this.callbacks.onLampStateChange(activeCount, this.hoveredLampLabel);
  }

  // --- PUBLIC IMPERATIVE API ---

  public setUncappedFps(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.uncapped === next) return;
    this.uncapped = next;
    this.cancelPendingTick();
    this.resumeLoopIfNeeded();
  }

  public setMode(mode: 'title' | 'playing' | 'paused'): void {
    const prev = this.mode;
    this.mode = mode;
    this.keysHeld.clear();
    this.isDraggingLook = false;
    this.isRightMouseZoomHeld = false;

    if (prev === 'title' && mode === 'playing') {
      const startRoom = ROOM_VANTAGES[0];
      this.playerX = startRoom.position[0];
      this.playerPhysicsFloorY = startRoom.floorY;
      this.playerFloorY = startRoom.floorY;
      this.playerY = startRoom.position[1];
      this.playerZ = startRoom.position[2];
      this.yaw = startRoom.yaw;
      this.pitch = startRoom.pitch;
      this.targetYaw = startRoom.yaw;
      this.targetPitch = startRoom.pitch;
      this.currentRoomId = startRoom.id;
      this.camera.position.set(this.playerX, this.playerY, this.playerZ);
      _euler.set(this.pitch, this.yaw, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(_euler);
      this.callbacks.onRoomChange(startRoom);
    }

    if (mode === 'paused') {
      this.cancelPendingTick();
      if (prev !== 'paused' && !this.disposed && !this.isContextLost) {
        this.renderSceneWithPortalCulling();
      }
    } else {
      this.resumeLoopIfNeeded();
    }
  }

  public setTimeMinutes(minutes: number, snap = false): void {
    if (snap || Math.abs(minutes - this.currentTimeMinutes) > 180) {
      this.currentTimeMinutes = minutes;
    }
    this.targetTimeMinutes = minutes;
  }

  public setWeatherReport(report: LiveWeatherReport | null): void {
    this.weatherReport = report;
    const fx = applyWeatherToAtmosphere(evaluateAtmosphere(this.currentTimeMinutes), report);
    this.audio.setWeather(report?.condition ?? 'clear', fx.rainIntensity);
  }

  public setBlindsOpen(open: boolean): void {
    this.blindsOpen = open;
    this.shadowDirty = true;
    this.audio.playSwitchClick(open);
  }

  public stepZoom(delta: number): void {
    this.audio.start();
    const next = THREE.MathUtils.clamp(this.scrollZoomMult + delta, MIN_ZOOM_MULT, MAX_ZOOM_MULT);
    if (Math.abs(next - this.scrollZoomMult) > 0.01) {
      this.audio.playZoomServo(delta > 0);
      this.scrollZoomMult = next;
    }
  }

  public setZoomTarget(mult: number): void {
    this.audio.start();
    const next = THREE.MathUtils.clamp(mult, MIN_ZOOM_MULT, MAX_ZOOM_MULT);
    if (Math.abs(next - this.scrollZoomMult) > 0.01) {
      this.audio.playZoomServo(next > this.scrollZoomMult);
      this.scrollZoomMult = next;
    }
  }

  public resetZoom(): void {
    if (this.scrollZoomMult > 1.02) {
      this.audio.playZoomServo(false);
    }
    this.scrollZoomMult = MIN_ZOOM_MULT;
  }

  public goToRoom(roomId: RoomId, instant = false): void {
    const target = ROOM_VANTAGES.find((r) => r.id === roomId);
    if (!target) return;

    this.playerPhysicsFloorY = target.floorY;
    this.playerFloorY = target.floorY;
    this.playerY = target.floorY + PLAYER_EYE_HEIGHT;

    if (instant) {
      this.teleportTarget = null;
      this.playerX = target.position[0];
      this.playerZ = target.position[2];
      this.yaw = target.yaw;
      this.pitch = target.pitch;
      this.targetYaw = target.yaw;
      this.targetPitch = target.pitch;
    } else {
      const backX = target.position[0] + Math.sin(target.yaw) * 0.22;
      const backZ = target.position[2] + Math.cos(target.yaw) * 0.22;
      const [safeStartX, safeStartZ, safeFloorY] = resolvePlayerMovement3D(
        target.position[0],
        target.position[2],
        target.floorY,
        backX,
        backZ,
      );
      this.playerX = safeStartX;
      this.playerZ = safeStartZ;
      this.playerPhysicsFloorY = safeFloorY;
      this.playerFloorY = safeFloorY;
      this.playerY = safeFloorY + PLAYER_EYE_HEIGHT;
      this.yaw = target.yaw + 0.04;
      this.pitch = target.pitch;
      this.targetYaw = target.yaw;
      this.targetPitch = target.pitch;
      this.teleportTarget = {
        x: target.position[0],
        floorY: target.floorY,
        z: target.position[2],
        yaw: target.yaw,
        pitch: target.pitch,
      };
    }

    // Immediately sync camera pose so the very next WebGL draw shows the new room!
    this.camera.position.set(this.playerX, this.playerY, this.playerZ);
    _euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);

    this.currentRoomId = target.id;
    this.callbacks.onRoomChange(target);
  }

  public toggleNearestLamp(): void {
    let nearest = this.lamps[0];
    let bestDist = Infinity;
    for (const lamp of this.lamps) {
      const dx = lamp.group.position.x - this.playerX;
      const dy = lamp.group.position.y - this.playerPhysicsFloorY;
      const dz = lamp.group.position.z - this.playerZ;
      let distSq = dx * dx + dy * dy + dz * dz;
      const lampFloorY = lamp.id === 'lamp-upstairs' ? SECOND_FLOOR_Y : 0;
      if (Math.abs(lampFloorY - this.playerPhysicsFloorY) > 1.4) {
        distSq += 10000;
      }
      if (distSq < bestDist) {
        bestDist = distSq;
        nearest = lamp;
      }
    }
    if (nearest) {
      this.setLampState(nearest, !nearest.isOn);
    }
  }

  public renderFreshCanvas(): HTMLCanvasElement {
    if (!this.disposed && !this.isContextLost) {
      this.renderSceneWithPortalCulling();
    }
    return this.renderer.domElement;
  }

  public getDiagnostics(): SceneDiagnostics {
    const n = this.frameTimesCount;
    let avgFrameMs = 0;
    let p95FrameMs = 0;
    let p99FrameMs = 0;
    let fps = 0;
    if (n > 0) {
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const v = this.frameTimesMs[i];
        this.frameTimesScratch[i] = v;
        sum += v;
      }
      avgFrameMs = sum / n;
      fps = avgFrameMs > 0 ? 1000 / avgFrameMs : 0;
      const view = this.frameTimesScratch.subarray(0, n);
      view.sort();
      p95FrameMs = view[Math.min(n - 1, Math.floor((n - 1) * 0.95))];
      p99FrameMs = view[Math.min(n - 1, Math.floor((n - 1) * 0.99))];
    }

    let activeLampsCount = 0;
    for (let i = 0; i < this.lamps.length; i++) {
      if (this.lamps[i].isOn) activeLampsCount++;
    }

    const info = this.renderer.info;
    return {
      fps,
      avgFrameMs,
      p95FrameMs,
      p99FrameMs,
      totalFrames: this.totalFrames,
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs ? info.programs.length : 0,
      mode: this.mode,
      uncapped: this.uncapped,
      roomId: this.currentRoomId,
      playerPos: [this.playerX, this.playerY, this.playerZ],
      playerFloorY: this.playerFloorY,
      zoomMultiplier: this.latestZoomSnap.zoomMultiplier,
      activeLampsCount,
      blindsOpen: this.blindsOpen,
      isSoftwareGl: this.isSoftwareGl,
      isContextLost: this.isContextLost,
    };
  }

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth || window.innerWidth);
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.computePixelRatio(w, h));
    this.renderer.setSize(w, h);
    if (this.mode === 'paused' && !this.isContextLost) {
      this.renderSceneWithPortalCulling();
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPendingTick();
    if (this.uncappedChannel) {
      this.uncappedChannel.port1.onmessage = null;
      this.uncappedChannel.port1.close();
      this.uncappedChannel.port2.close();
      this.uncappedChannel = null;
    }
    this.resizeObserver.disconnect();

    if (typeof window !== 'undefined' && window.__SUBUH_DIAG__ === this.diagProvider) {
      delete window.__SUBUH_DIAG__;
    }

    const canvas = this.renderer.domElement;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('contextmenu', this.onContextMenu);
    canvas.removeEventListener('wheel', this.onWheel);
    canvas.removeEventListener('webglcontextlost', this.onContextLost);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);

    const geometriesToDispose = new Set<THREE.BufferGeometry>();
    const instancedMeshesToDispose = new Set<THREE.InstancedMesh>();
    const materialsToDispose = new Set<THREE.Material>();
    const texturesToDispose = new Set<THREE.Texture>();
    const lightsToDispose = new Set<THREE.Light>();

    if (
      this.scene.environment instanceof THREE.Texture &&
      this.scene.environment !== this.envRenderTarget?.texture
    ) {
      texturesToDispose.add(this.scene.environment);
    }

    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Light) {
        lightsToDispose.add(obj);
      }
      if (obj instanceof THREE.InstancedMesh) {
        instancedMeshesToDispose.add(obj);
      }
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.Points ||
        obj instanceof THREE.LineSegments
      ) {
        if (obj.geometry) {
          geometriesToDispose.add(obj.geometry);
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m) continue;
          materialsToDispose.add(m);
          const rec = m as unknown as Record<string, unknown>;
          for (const key of MATERIAL_TEXTURE_KEYS) {
            const tex = rec[key];
            if (tex instanceof THREE.Texture) {
              texturesToDispose.add(tex);
            }
          }
        }
      }
    });

    for (const tex of texturesToDispose) {
      tex.dispose();
    }
    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    this.scene.environment = null;

    for (const inst of instancedMeshesToDispose) {
      inst.dispose();
    }
    for (const geo of geometriesToDispose) {
      geo.dispose();
    }
    for (const mat of materialsToDispose) {
      mat.dispose();
    }
    for (const mat of this.extraMaterialsToDispose) {
      if (!materialsToDispose.has(mat)) {
        mat.dispose();
      }
    }
    this.extraMaterialsToDispose.clear();
    for (const light of lightsToDispose) {
      light.dispose();
    }

    this.lamps.length = 0;
    this.lampHitProxies.length = 0;
    this.portalEntries.length = 0;
    this.windowPortals.length = 0;
    this.outdoorPortalEntries.length = 0;
    this.windows.length = 0;
    this.keysHeld.clear();
    this.scene.clear();
    this.renderer.dispose();
    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
