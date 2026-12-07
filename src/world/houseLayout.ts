export type RoomId =
  | 'foyer'
  | 'living'
  | 'hallway'
  | 'bedroom'
  | 'dining'
  | 'study'
  | 'upstairs';

export const SECOND_FLOOR_Y = 3.12;
export const PLAYER_EYE_HEIGHT = 1.58;

export interface RoomVantage {
  id: RoomId;
  name: string;
  subtitle: string;
  floorY: number;
  position: [number, number, number];
  yaw: number; // radians, 0 looks toward -Z
  pitch: number; // radians
  bounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
}

export interface WallAABB {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Connected 7-zone two-story suburban house floorplan inspired by the user's 8 reference images,
 * now including a walkable staircase and furnished Second Floor (Lantai 2) right next to the stairs:
 * - living: Plush dark sofa + coffee table + Venetian blinds + hallway sightline (Images 2, 7)
 * - hallway: Narrow carpeted corridor with white louvered closet doors looking into Bedroom (Image 5)
 * - bedroom: Grounded bed + East-facing cherry dresser + tabletop lamp + Venetian window (Image 3)
 * - dining: 6-chair walnut dining table + chandelier + kitchen island + vertical blind patio door (Images 4, 6)
 * - foyer: Tiled entryway + full 16-step carpeted staircase ascending through open ceiling to Lantai 2 (Image 8)
 * - upstairs: Walkable Second Floor lounge & gallery railing right beside the stairs
 * - study: Sunlit wooden study desks + chalkboard + tall mullioned god-ray windows (Image 1)
 */
export const ROOM_VANTAGES: RoomVantage[] = [
  {
    id: 'living',
    name: 'Ruang Tamu',
    subtitle: 'Sofa gelap, meja kopi & tirai jendela biru subuh',
    floorY: 0,
    position: [-3.3, PLAYER_EYE_HEIGHT, 5.7],
    yaw: 0.58,
    pitch: -0.03,
    bounds: { minX: -8.2, maxX: -2.2, minZ: 1.5, maxZ: 7.5 },
  },
  {
    id: 'hallway',
    name: 'Lorong Kamar',
    subtitle: 'Pintu lemari kisi putih menuju jendela kamar',
    floorY: 0,
    position: [-4.75, PLAYER_EYE_HEIGHT, -0.55],
    yaw: 0.02,
    pitch: -0.02,
    bounds: { minX: -6.0, maxX: -3.6, minZ: -4.5, maxZ: 1.5 },
  },
  {
    id: 'bedroom',
    name: 'Kamar Tidur',
    subtitle: 'Kasur selimut rapi, lemari laci ceri & bias biru tirai',
    floorY: 0,
    position: [-4.72, PLAYER_EYE_HEIGHT, -4.95],
    yaw: 0.14,
    pitch: -0.03,
    bounds: { minX: -8.0, maxX: -2.4, minZ: -9.8, maxZ: -4.5 },
  },
  {
    id: 'dining',
    name: 'Ruang Makan & Dapur',
    subtitle: 'Meja makan kayu, lampu gantung & pintu geser halaman',
    floorY: 0,
    position: [-0.8, PLAYER_EYE_HEIGHT, 1.7],
    yaw: -0.34,
    pitch: -0.03,
    bounds: { minX: -2.4, maxX: 4.4, minZ: -4.5, maxZ: 2.5 },
  },
  {
    id: 'foyer',
    name: 'Teras Dalam & Tangga',
    subtitle: 'Lantai keramik, tangga karpet menuju lantai 2 & jendela biru',
    floorY: 0,
    position: [-1.05, PLAYER_EYE_HEIGHT, 6.55],
    yaw: -0.24,
    pitch: 0.05,
    bounds: { minX: -2.2, maxX: 2.2, minZ: 2.5, maxZ: 7.5 },
  },
  {
    id: 'upstairs',
    name: 'Lantai 2 · Ruang Atas',
    subtitle: 'Balkon kayu di samping tangga, rak buku & sudut baca loteng',
    floorY: SECOND_FLOOR_Y,
    position: [-1.25, SECOND_FLOOR_Y + PLAYER_EYE_HEIGHT, 3.65],
    yaw: -0.44,
    pitch: -0.06,
    bounds: { minX: -2.4, maxX: 4.4, minZ: -4.5, maxZ: 4.35 },
  },
  {
    id: 'study',
    name: 'Ruang Belajar',
    subtitle: 'Deretan meja kayu & berkas sinar matahari (God-Rays)',
    floorY: 0,
    position: [5.2, PLAYER_EYE_HEIGHT, 1.3],
    yaw: -0.68,
    pitch: -0.04,
    bounds: { minX: 4.4, maxX: 10.2, minZ: -4.5, maxZ: 2.5 },
  },
];

// Staircase geometry constants (ascending South z=6.26 at y=0 to North z=2.50 at y=3.12)
export const STAIR_MIN_X = 1.04;
export const STAIR_MAX_X = 2.04;
export const STAIR_TOP_Z = 2.50;
export const STAIR_BOTTOM_Z = 6.26;

function clamp(v: number, min: number, max: number): number {
  if (Number.isNaN(v)) return min;
  if (v === Number.POSITIVE_INFINITY) return max;
  if (v === Number.NEGATIVE_INFINITY) return min;
  return Math.max(min, Math.min(max, v));
}

export function getStairRampElevation(z: number): number {
  if (Number.isNaN(z)) return 0;
  const t = clamp((STAIR_BOTTOM_Z - z) / (STAIR_BOTTOM_Z - STAIR_TOP_Z), 0, 1);
  return t * SECOND_FLOOR_Y;
}

// Ground-floor walkable rectangles (y = 0) inset cleanly from solid walls & doorway jambs
export const GROUND_WALKABLE_ZONES: WallAABB[] = [
  // Living room (East wall face x=-2.28 -> 0.16m clearance)
  { minX: -7.75, maxX: -2.44, minZ: 1.75, maxZ: 7.05 },
  // Doorway Living <-> Foyer (wide archway z: 3.4..6.0, jambs 3.44..5.96)
  { minX: -2.6, maxX: -1.8, minZ: 3.65, maxZ: 5.75 },
  // Foyer main hall (west of staircase; North wall face z=2.58 -> 0.12m clearance, West face x=-2.12 -> 0.16m)
  { minX: -1.96, maxX: 0.81, minZ: 2.70, maxZ: 7.05 },
  // Foyer south landing connecting cleanly across full stair width to bottom of staircase
  { minX: 0.75, maxX: STAIR_MAX_X, minZ: 6.18, maxZ: 7.05 },
  // Doorway Foyer <-> Dining (x: -1.3..1.1, jambs -1.26..1.06)
  { minX: -1.12, maxX: 0.81, minZ: 2.0, maxZ: 2.9 },
  // Doorway Living <-> Hallway (x: -5.65..-3.95, jambs -5.61..-3.99)
  { minX: -5.40, maxX: -4.20, minZ: 1.1, maxZ: 2.0 },
  // Hallway (inset inside Bedroom doorway jambs at x=-5.55..-4.05)
  { minX: -5.40, maxX: -4.20, minZ: -4.8, maxZ: 1.55 },
  // Bedroom full floor (South wall face z=-4.58 -> 0.14m clearance; obstacles carved out below)
  { minX: -7.65, maxX: -2.75, minZ: -9.4, maxZ: -4.72 },
  // Dining & Kitchen
  { minX: -1.95, maxX: 4.05, minZ: -4.0, maxZ: 2.25 },
  // Doorway Dining <-> Study (x: 4.4, z: -2.0..0.4, jambs -1.96..0.36 -> 0.14m clearance)
  { minX: 3.9, maxX: 4.9, minZ: -1.82, maxZ: 0.22 },
  // Study room
  { minX: 4.65, maxX: 9.65, minZ: -4.0, maxZ: 2.05 },
];

// Second-floor walkable rectangles (y = 3.12)
export const UPSTAIRS_WALKABLE_ZONES: WallAABB[] = [
  // Main upstairs lounge & reading loft (SE wall face z=2.42 -> 0.14m clearance, corner newel z=2.47 -> 0.19m)
  { minX: -2.05, maxX: 4.05, minZ: -4.05, maxZ: 2.28 },
  // Gallery mezzanine right next to the stairs (overlaps main lounge at z=2.20..2.28, safely inside railings)
  { minX: -2.05, maxX: 0.72, minZ: 2.20, maxZ: 4.08 },
  // Top-of-stairs landing pad (overlaps main lounge at z=2.10..2.28 & stair corridor at z=2.38..2.62)
  { minX: STAIR_MIN_X, maxX: STAIR_MAX_X, minZ: 2.1, maxZ: 2.62 },
];

// Ground-floor furniture obstacles (y = 0)
const STUDY_DESK_COLS = [6.35, 8.25];
const STUDY_DESK_ROWS = [-2.55, -0.95, 0.65];

export const GROUND_FURNITURE_OBSTACLES: WallAABB[] = [
  // Living room sofa + floor-standing end-table lamp (+0.08m north of lamp table z=2.65)
  { minX: -7.9, maxX: -5.4, minZ: 2.57, maxZ: 6.4 },
  { minX: -5.1, maxX: -3.9, minZ: 3.8, maxZ: 5.3 },
  // Dining table + 6 chairs (+0.08m N/S clearance past head chairs at z=-2.95..-0.35)
  { minX: -1.35, maxX: 0.85, minZ: -3.03, maxZ: -0.27 },
  // Dining sideboard along West wall (+0.08m N/S/E clearance past top & brass knobs at x=-1.744)
  { minX: -2.35, maxX: -1.66, minZ: -2.50, maxZ: -0.80 },
  // Kitchen island
  { minX: 1.85, maxX: 3.65, minZ: 0.25, maxZ: 1.85 },
  // Foyer bottom staircase newel post (+0.08m clearance around x=[0.933..1.028], z=[6.175..6.270])
  { minX: 0.85, maxX: 1.11, minZ: 6.09, maxZ: 6.35 },
  // Bedroom NW alcove solid wall (face z=-8.24 -> 0.14m clearance) + East-facing 5-drawer cherry dresser
  { minX: -8.0, maxX: -5.85, minZ: -9.8, maxZ: -8.10 },
  // Bedroom bed + nightstand along West wall (with generous clearance around doors!)
  { minX: -8.0, maxX: -5.48, minZ: -7.75, maxZ: -5.12 },
  // Bedroom East-wall cabinet + wastebasket (leaving z > -6.85 completely open for Bathroom Door!)
  { minX: -3.18, maxX: -2.4, minZ: -8.88, maxZ: -6.95 },
  // Study 6 classroom desks + chairs (+0.08m X past ±0.38; +0.06m N / +0.056m S past chair back +0.624 so row spacing 1.60m preserves exact >=0.60m cross-aisles)
  ...STUDY_DESK_COLS.flatMap((dx) =>
    STUDY_DESK_ROWS.map((dz) => ({
      minX: dx - 0.46,
      maxX: dx + 0.46,
      minZ: dz - 0.32,
      maxZ: dz + 0.68,
    })),
  ),
];

// Second-floor furniture obstacles (y = 3.12)
export const UPSTAIRS_FURNITURE_OBSTACLES: WallAABB[] = [
  // Tall oak/cherry bookshelf flush against West wall
  { minX: -2.4, maxX: -1.62, minZ: -2.25, maxZ: 0.25 },
  // Upstairs reading armchair + round side table (+0.08m west of side table edge x=1.92)
  { minX: 1.84, maxX: 3.75, minZ: -3.45, maxZ: -1.65 },
  // Upstairs console desk against North wall
  { minX: -1.85, maxX: -0.35, minZ: -4.5, maxZ: -3.58 },
];

function isInAnyRect(x: number, z: number, rects: WallAABB[]): boolean {
  for (const r of rects) {
    if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) {
      return true;
    }
  }
  return false;
}

function hitsAnyObstacle(x: number, z: number, obstacles: WallAABB[]): boolean {
  for (const obs of obstacles) {
    if (x >= obs.minX && x <= obs.maxX && z >= obs.minZ && z <= obs.maxZ) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluates whether (x, z) is walkable from `currentFloorY` and returns the target floor elevation
 * (`0` on ground floor, `0..3.12` on staircase treads, `3.12` on Lantai 2), or `null` if blocked.
 */
export function evaluateWalkableElevation(
  x: number,
  z: number,
  currentFloorY = 0,
): number | null {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(currentFloorY)) {
    return null;
  }

  // 1. Check staircase ramp corridor first (connects ground y=0 at z=6.26 to upstairs y=3.12 at z=2.50)
  if (
    x >= STAIR_MIN_X &&
    x <= STAIR_MAX_X &&
    z >= STAIR_TOP_Z - 0.12 &&
    z <= STAIR_BOTTOM_Z + 0.18
  ) {
    const rampY = getStairRampElevation(z);
    if (Math.abs(rampY - currentFloorY) <= 0.75) {
      return rampY;
    }
  }

  // 2. Check Second Floor (Lantai 2) when near upper elevation
  if (currentFloorY >= SECOND_FLOOR_Y - 0.65) {
    if (
      isInAnyRect(x, z, UPSTAIRS_WALKABLE_ZONES) &&
      !hitsAnyObstacle(x, z, UPSTAIRS_FURNITURE_OBSTACLES)
    ) {
      return SECOND_FLOOR_Y;
    }
  }

  // 3. Check Ground Floor when near ground elevation
  if (currentFloorY <= 0.65) {
    if (
      isInAnyRect(x, z, GROUND_WALKABLE_ZONES) &&
      !hitsAnyObstacle(x, z, GROUND_FURNITURE_OBSTACLES)
    ) {
      return 0;
    }
  }

  return null;
}

export function isPositionWalkable(x: number, z: number, currentFloorY = 0): boolean {
  return evaluateWalkableElevation(x, z, currentFloorY) !== null;
}

const MAX_MOVE_SUBSTEP = 0.12;
const MAX_MOVE_SUBSTEPS = 256;

/**
 * Slides movement smoothly along walls, railings, stairs, and furniture obstacles,
 * using movement sub-stepping (>0.12m) to prevent tunneling on lag spikes.
 * Returns `[resolvedX, resolvedZ, resolvedFloorY]`.
 */
export function resolvePlayerMovement3D(
  curX: number,
  curZ: number,
  curFloorY: number,
  nextX: number,
  nextZ: number,
): [number, number, number] {
  const safeCurX = Number.isFinite(curX) ? curX : ROOM_VANTAGES[0].position[0];
  const safeCurZ = Number.isFinite(curZ) ? curZ : ROOM_VANTAGES[0].position[2];
  const safeCurFloorY = Number.isFinite(curFloorY) ? curFloorY : ROOM_VANTAGES[0].floorY;
  if (!Number.isFinite(nextX) || !Number.isFinite(nextZ)) {
    return [safeCurX, safeCurZ, safeCurFloorY];
  }

  const totalDx = nextX - safeCurX;
  const totalDz = nextZ - safeCurZ;
  const totalDist = Math.hypot(totalDx, totalDz);
  if (!Number.isFinite(totalDist) || totalDist === 0) {
    const stayY = evaluateWalkableElevation(safeCurX, safeCurZ, safeCurFloorY);
    return [safeCurX, safeCurZ, stayY ?? safeCurFloorY];
  }

  const capped = totalDist > MAX_MOVE_SUBSTEPS * MAX_MOVE_SUBSTEP;
  const steps =
    totalDist > MAX_MOVE_SUBSTEP
      ? Math.min(MAX_MOVE_SUBSTEPS, Math.ceil(totalDist / MAX_MOVE_SUBSTEP))
      : 1;
  const stepDx = capped ? (totalDx / totalDist) * MAX_MOVE_SUBSTEP : totalDx / steps;
  const stepDz = capped ? (totalDz / totalDist) * MAX_MOVE_SUBSTEP : totalDz / steps;

  let x = safeCurX;
  let z = safeCurZ;
  let floorY = safeCurFloorY;
  let xBlocked = false;
  let zBlocked = false;

  for (let i = 1; i <= steps; i++) {
    const isLast = i === steps && !capped;
    const targetX = isLast && !xBlocked ? nextX : x + stepDx;
    const targetZ = isLast && !zBlocked ? nextZ : z + stepDz;

    const full = evaluateWalkableElevation(targetX, targetZ, floorY);
    if (full !== null) {
      x = targetX;
      z = targetZ;
      floorY = full;
      continue;
    }
    if (Math.abs(targetX - x) > 1e-6 && targetZ !== z) {
      const slideX = evaluateWalkableElevation(targetX, z, floorY);
      if (slideX !== null) {
        x = targetX;
        floorY = slideX;
        zBlocked = true;
        continue;
      }
    }
    if (Math.abs(targetZ - z) > 1e-6 && targetX !== x) {
      const slideZ = evaluateWalkableElevation(x, targetZ, floorY);
      if (slideZ !== null) {
        z = targetZ;
        floorY = slideZ;
        xBlocked = true;
        continue;
      }
    }
    break;
  }

  return [x, z, floorY];
}

export function resolvePlayerMovement(
  curX: number,
  curZ: number,
  nextX: number,
  nextZ: number,
  curFloorY = 0,
): [number, number] {
  const [rx, rz] = resolvePlayerMovement3D(curX, curZ, curFloorY, nextX, nextZ);
  return [rx, rz];
}

export function detectRoomAt(x: number, z: number, floorY = 0): RoomVantage {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(floorY)) {
    return ROOM_VANTAGES[0];
  }
  if (floorY >= SECOND_FLOOR_Y * 0.55) {
    const upstairs = ROOM_VANTAGES.find((r) => r.id === 'upstairs');
    if (upstairs) return upstairs;
  }

  for (const r of ROOM_VANTAGES) {
    if (r.id === 'upstairs') continue;
    const b = r.bounds;
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
      return r;
    }
  }

  let best = ROOM_VANTAGES[0];
  let bestDist = Infinity;
  for (const r of ROOM_VANTAGES) {
    if (r.id === 'upstairs') continue;
    const dx = x - r.position[0];
    const dz = z - r.position[2];
    const d = dx * dx + dz * dz;
    if (d < bestDist) {
      bestDist = d;
      best = r;
    }
  }
  return best;
}
