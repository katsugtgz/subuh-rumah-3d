import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIGHTING_PRESETS,
  evaluateAtmosphere,
  formatMinutesToClock,
  lerpHexColor,
  buildVignetteGradient,
  buildGenieWorldPrompt,
} from './lightingModel';
import {
  GROUND_FURNITURE_OBSTACLES,
  GROUND_WALKABLE_ZONES,
  ROOM_VANTAGES,
  SECOND_FLOOR_Y,
  STAIR_BOTTOM_Z,
  STAIR_MAX_X,
  STAIR_TOP_Z,
  UPSTAIRS_FURNITURE_OBSTACLES,
  UPSTAIRS_WALKABLE_ZONES,
  getStairRampElevation,
  isPositionWalkable,
  resolvePlayerMovement,
  resolvePlayerMovement3D,
  evaluateWalkableElevation,
  detectRoomAt,
} from './houseLayout';
import {
  WeatherCondition,
  classifyWmoWeatherCode,
  buildSyntheticWeatherReport,
  applyWeatherToAtmosphere,
  computeZoomSnapshot,
  BASE_CAMERA_FOV,
  MIN_ZOOM_MULT,
  MAX_ZOOM_MULT,
} from './weatherModel';

test('formatMinutesToClock formats Subuh, Pagi Banget, and Sore accurately', () => {
  assert.equal(formatMinutesToClock(305), '05:05');
  assert.equal(formatMinutesToClock(375), '06:15');
  assert.equal(formatMinutesToClock(1055), '17:35');
});

test('evaluateAtmosphere produces distinct cold blue Subuh vs warm golden Pagi & Sore', () => {
  const subuh = evaluateAtmosphere(305);
  const pagi = evaluateAtmosphere(375);
  const sore = evaluateAtmosphere(1055);

  assert.equal(subuh.presetMatch, 'subuh');
  assert.equal(pagi.presetMatch, 'pagi');
  assert.equal(sore.presetMatch, 'sore');

  const subuhRgb = parseInt(subuh.windowGlowHex.slice(1), 16);
  assert.ok((subuhRgb & 0xff) > ((subuhRgb >> 16) & 0xff), 'Subuh glow must be blue-dominant');

  const pagiRgb = parseInt(pagi.sunBeamHex.slice(1), 16);
  assert.ok(((pagiRgb >> 16) & 0xff) > (pagiRgb & 0xff), 'Pagi sunbeam must be warm gold');

  const soreRgb = parseInt(sore.sunBeamHex.slice(1), 16);
  assert.ok(((soreRgb >> 16) & 0xff) > (soreRgb & 0xff), 'Sore sunbeam must be warm copper-amber');

  assert.ok(subuh.recommendedVignette > pagi.recommendedVignette);
});

test('lerpHexColor and buildVignetteGradient return valid CSS strings', () => {
  assert.equal(lerpHexColor('#000000', '#ffffff', 0.5), '#808080');
  const grad = buildVignetteGradient(0.84, 'rgba(3, 6, 15, 0.92)');
  assert.ok(grad.startsWith('radial-gradient('));
  assert.ok(grad.includes('100%)'));
});

test('all 7 room vantage spawn points (including Lantai 2) are walkable and map to their own RoomId', () => {
  assert.equal(ROOM_VANTAGES.length, 7);
  for (const room of ROOM_VANTAGES) {
    const [x, , z] = room.position;
    assert.equal(
      isPositionWalkable(x, z, room.floorY),
      true,
      `Spawn position for ${room.id} (${x}, ${z}, floorY=${room.floorY}) must be walkable`,
    );
    assert.equal(detectRoomAt(x, z, room.floorY).id, room.id);
  }
});

test('staircase connects Foyer ground floor seamlessly to Lantai 2 and blocks balustrade drop-offs', () => {
  let x = 1.54;
  let z = 6.35;
  let floorY = 0;

  assert.equal(evaluateWalkableElevation(x, z, floorY), 0);

  // Walk straight up the staircase in small steps from z=6.35 to z=2.35
  while (z > 2.35) {
    const nextZ = Number((z - 0.2).toFixed(2));
    const [rx, rz, ry] = resolvePlayerMovement3D(x, z, floorY, x, nextZ);
    assert.equal(rz, nextZ, `Should advance smoothly up stair step at z=${nextZ}`);
    assert.ok(ry >= floorY, 'Elevation must monotonically rise while ascending stairs');
    x = rx;
    z = rz;
    floorY = ry;
  }

  assert.equal(floorY, SECOND_FLOOR_Y);
  assert.equal(detectRoomAt(x, z, floorY).id, 'upstairs');

  // Step West onto Lantai 2 gallery next to stairs
  const [gx, gz, gy] = resolvePlayerMovement3D(0.2, 2.8, SECOND_FLOOR_Y, -0.4, 3.2);
  assert.equal(gx, -0.4);
  assert.equal(gz, 3.2);
  assert.equal(gy, SECOND_FLOOR_Y);

  // Attempt to walk South through the balustrade railing at z = 4.5 -> must be blocked!
  const [, blockedZ] = resolvePlayerMovement3D(-0.4, 4.0, SECOND_FLOOR_Y, -0.4, 4.5);
  assert.equal(blockedZ, 4.0);

  // Downstairs player in Dining Room near z = 2.2 must NOT snap up to Lantai 2
  assert.equal(evaluateWalkableElevation(1.54, 2.2, 0), 0);
});

test('resolvePlayerMovement slides cleanly along walls and updated Bedroom furniture obstacles', () => {
  const living = ROOM_VANTAGES.find((r) => r.id === 'living')!;
  const [sx, , sz] = living.position;
  const [rx, rz] = resolvePlayerMovement(sx, sz, sx - 0.2, 9.0, 0);
  assert.equal(isPositionWalkable(rx, rz, 0), true);
  assert.equal(rx, sx - 0.2);
  assert.ok(rz > sz && rz <= 7.05, `Sub-stepped move must stop at south wall <=7.05, got ${rz}`);

  // When flush against south wall (z=7.0), pushing south slides cleanly along X without moving Z
  const [wx, wz] = resolvePlayerMovement(sx, 7.0, sx - 0.2, 7.25, 0);
  assert.equal(wx, sx - 0.2);
  assert.equal(wz, 7.0);

  // Bedroom dresser & bed zones are solid obstacles while central carpet & bathroom door landing are open
  assert.equal(isPositionWalkable(-6.4, -8.8, 0), false, 'Bedroom dresser should block collision');
  assert.equal(isPositionWalkable(-6.6, -6.2, 0), false, 'Bedroom bed should block collision');
  assert.equal(isPositionWalkable(-4.6, -6.8, 0), true, 'Bedroom central floor must be walkable');
  assert.equal(
    isPositionWalkable(-2.95, -5.48, 0),
    true,
    'Floor in front of East-wall Bathroom Door must have generous unobstructed clearance',
  );
});

test('weather classification and atmospheric modulation adjust sunlight, fog, rain & mist particles', () => {
  assert.equal(classifyWmoWeatherCode(0, 0, 10, 60), 'clear');
  assert.equal(classifyWmoWeatherCode(3, 0, 85, 70), 'cloudy');
  assert.equal(classifyWmoWeatherCode(45, 0, 80, 94), 'mist');
  assert.equal(classifyWmoWeatherCode(61, 2.1, 95, 92), 'rain');
  assert.equal(classifyWmoWeatherCode(95, 8.0, 100, 96), 'storm');

  const pagiBase = evaluateAtmosphere(375);
  const rainReport = buildSyntheticWeatherReport('rain', null);
  const mistReport = buildSyntheticWeatherReport('mist', null);

  const rainFx = applyWeatherToAtmosphere(pagiBase, rainReport);
  assert.ok(rainFx.rainIntensity > 0.6, 'Rain weather must emit rain streak particles');
  assert.ok(
    rainFx.atmosphere.directionalIntensity < pagiBase.directionalIntensity * 0.5,
    'Rain weather must attenuate harsh sunlight intensity',
  );
  assert.ok(rainFx.atmosphere.fogDensity > pagiBase.fogDensity);

  const mistFx = applyWeatherToAtmosphere(pagiBase, mistReport);
  assert.equal(mistFx.rainIntensity, 0);
  assert.ok(mistFx.mistIntensity > 0.8, 'Mist weather must boost mist wisps');
});

test('computeZoomSnapshot calculates OptiFine FOV sensitivity scaling and Outlast focal length', () => {
  const base = computeZoomSnapshot(1.0);
  assert.equal(base.fovDeg, BASE_CAMERA_FOV);
  assert.equal(base.focalLengthMm, 24);
  assert.equal(base.lookSensitivityScale, 1.0);
  assert.equal(base.isZoomedIn, false);

  const zoomed = computeZoomSnapshot(3.0);
  assert.equal(zoomed.isZoomedIn, true);
  assert.equal(zoomed.focalLengthMm, 72);
  assert.ok(zoomed.fovDeg < 25 && zoomed.fovDeg > 18);
  assert.ok(zoomed.lookSensitivityScale < 0.42, 'OptiFine zoom must reduce mouse look sensitivity');
  assert.ok(zoomed.swayAmplitudeRad > base.swayAmplitudeRad, 'Outlast handheld sway scales with zoom');
  assert.ok(zoomed.extraVignette > 0);
});

test('buildGenieWorldPrompt embeds continuous first-person POV and Foley without music keywords', () => {
  for (const preset of LIGHTING_PRESETS) {
    const prompt = buildGenieWorldPrompt(preset.id, 'Living Room', true);
    assert.ok(prompt.includes('first-person'));
    assert.ok(prompt.includes('Foley'));
    assert.equal(/soundtrack|hum|drone/i.test(prompt), false);
  }
});

test('evaluateAtmosphere 1-slot memoization returns identical reference for steady and quantized frames', () => {
  const a1 = evaluateAtmosphere(305);
  const a2 = evaluateAtmosphere(305);
  const a3 = evaluateAtmosphere(305.0001);
  assert.equal(a1, a2, 'Exact steady frame must return cached AtmosphereState');
  assert.equal(a1, a3, 'Quantized steady frame (x1000) must return cached AtmosphereState');

  const b = evaluateAtmosphere(375);
  assert.notEqual(a1, b, 'Distinct timestamps must compute a fresh AtmosphereState');
});

test('evaluateAtmosphere produces finite valid hex colors across 0..1440 range', () => {
  for (let m = 0; m <= 1440; m += 30) {
    const atmo = evaluateAtmosphere(m);
    assert.match(atmo.skyTopHex, /^#[0-9a-f]{6}$/i);
    assert.match(atmo.skyHorizonHex, /^#[0-9a-f]{6}$/i);
    assert.match(atmo.windowGlowHex, /^#[0-9a-f]{6}$/i);
    assert.match(atmo.sunBeamHex, /^#[0-9a-f]{6}$/i);
    assert.match(atmo.directionalHex, /^#[0-9a-f]{6}$/i);
    assert.match(atmo.hemiSkyHex, /^#[0-9a-f]{6}$/i);
    assert.match(atmo.hemiGroundHex, /^#[0-9a-f]{6}$/i);
    assert.match(atmo.fogHex, /^#[0-9a-f]{6}$/i);
    assert.ok(Number.isFinite(atmo.exposure) && atmo.exposure > 0);
    assert.ok(Number.isFinite(atmo.sunElevationRad));
    assert.ok(Number.isFinite(atmo.sunAzimuthRad));
  }
});

test('lightingModel exported functions guard NaN, Infinity, and malformed inputs', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const atmo = evaluateAtmosphere(bad);
    assert.ok(Number.isFinite(atmo.timeMinutes));
    assert.match(atmo.windowGlowHex, /^#[0-9a-f]{6}$/i);

    const clock = formatMinutesToClock(bad);
    assert.match(clock, /^\d{2}:\d{2}$/);

    const hex = lerpHexColor('#112233', '#445566', bad);
    assert.match(hex, /^#[0-9a-f]{6}$/i);

    const grad = buildVignetteGradient(bad, 'rgba(3, 6, 15, 0.9)');
    assert.ok(grad.startsWith('radial-gradient('));
    assert.equal(grad.includes('NaN'), false);
  }
  assert.equal(evaluateAtmosphere(Number.NaN).timeMinutes, 305);
  assert.equal(evaluateAtmosphere(Number.NEGATIVE_INFINITY).timeMinutes, 270);
  assert.equal(evaluateAtmosphere(Number.POSITIVE_INFINITY).timeMinutes, 1100);
  assert.equal(lerpHexColor('#000000', '#ffffff', Number.POSITIVE_INFINITY), '#ffffff');
  assert.equal(lerpHexColor('#000000', '#ffffff', Number.NEGATIVE_INFINITY), '#000000');
  assert.equal(lerpHexColor('#000000', '#ffffff', Number.NaN), '#000000');
  assert.equal(lerpHexColor('#fff', '#000', 0), '#ffffff');
  assert.equal(lerpHexColor('##112233', '#ffffff', 0), '#000000');
  assert.equal(lerpHexColor('#12zzzz', '#ffffff', 0), '#000000');
  assert.equal(lerpHexColor('-1', '#ffffff', 0), '#000000');
  assert.equal(lerpHexColor('#11223344', '#ffffff', 0), '#000000');
  assert.match(lerpHexColor('bad-hex', '#ffffff', 0.5), /^#[0-9a-f]{6}$/i);
  assert.ok(buildVignetteGradient(0.5, 'not-an-rgba').includes('rgba(3, 6, 14'));
  assert.ok(buildVignetteGradient(Number.POSITIVE_INFINITY, 'rgba(999, 6, 14, 0.9)').includes('rgba(255, 6, 14'));
});

test('applyWeatherToAtmosphere memoizes steady frames with zero allocations and invalidates on change', () => {
  const base = evaluateAtmosphere(375);
  const rain = buildSyntheticWeatherReport('rain', null);

  const fx1 = applyWeatherToAtmosphere(base, rain);
  const fx2 = applyWeatherToAtmosphere(base, { ...rain });
  assert.equal(fx1, fx2, 'Identical base + weather fields must return cached WeatherSceneEffects');

  const null1 = applyWeatherToAtmosphere(base, null);
  const null2 = applyWeatherToAtmosphere(base, null);
  assert.equal(null1, null2, 'Identical null weather calls must return cached WeatherSceneEffects');

  const storm = buildSyntheticWeatherReport('storm', null);
  const fx3 = applyWeatherToAtmosphere(base, storm);
  assert.notEqual(fx1, fx3);
});

test('computeZoomSnapshot memoizes quantized zoom multipliers and clamps range', () => {
  const z1 = computeZoomSnapshot(2.5);
  const z2 = computeZoomSnapshot(2.50001);
  assert.equal(z1, z2, 'Quantized zoom (x10000) must return cached HandycamZoomSnapshot');

  const low = computeZoomSnapshot(-5);
  assert.equal(low.zoomMultiplier, MIN_ZOOM_MULT);
  const high = computeZoomSnapshot(99);
  assert.equal(high.zoomMultiplier, MAX_ZOOM_MULT);
});

test('weatherModel functions guard NaN and Infinity inputs cleanly', () => {
  assert.equal(classifyWmoWeatherCode(Number.NaN, Number.NaN, Number.NaN, Number.NaN), 'clear');
  assert.equal(
    classifyWmoWeatherCode(
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ),
    'clear',
  );
  assert.equal(classifyWmoWeatherCode(Number.POSITIVE_INFINITY, 0, 0, 0), 'storm');
  assert.equal(computeZoomSnapshot(Number.NaN).zoomMultiplier, MIN_ZOOM_MULT);
  assert.equal(computeZoomSnapshot(Number.NEGATIVE_INFINITY).zoomMultiplier, MIN_ZOOM_MULT);
  assert.equal(computeZoomSnapshot(Number.POSITIVE_INFINITY).zoomMultiplier, MAX_ZOOM_MULT);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const zSnap = computeZoomSnapshot(bad);
    assert.ok(Number.isFinite(zSnap.fovDeg));
    assert.ok(Number.isFinite(zSnap.lookSensitivityScale));

    const base = evaluateAtmosphere(305);
    const badReport = {
      ...buildSyntheticWeatherReport('rain', null),
      temperatureC: bad,
      precipitationMm: bad,
      windSpeedKmh: bad,
      humidity: bad,
      cloudCover: bad,
      wmoCode: bad,
    };
    const fx = applyWeatherToAtmosphere(base, badReport);
    assert.ok(Number.isFinite(fx.rainIntensity));
    assert.ok(Number.isFinite(fx.mistIntensity));
    assert.ok(Number.isFinite(fx.windLeanRad));
    assert.ok(Number.isFinite(fx.atmosphere.exposure));
    assert.equal(fx.atmosphere.phaseSubtitle.includes('NaN'), false);
    assert.equal(fx.atmosphere.phaseSubtitle.includes('Infinity'), false);
  }
});

test('Study 6 classroom desks block collision while preserving walkable >=0.60m aisles', () => {
  const cols = [6.35, 8.25];
  const rows = [-2.55, -0.95, 0.65];
  for (const dx of cols) {
    for (const dz of rows) {
      assert.equal(
        isPositionWalkable(dx, dz, 0),
        false,
        `Study desk center (${dx}, ${dz}) must block collision`,
      );
      assert.equal(
        isPositionWalkable(dx, dz + 0.45, 0),
        false,
        `Study desk chair (${dx}, ${dz + 0.45}) must block collision`,
      );
      assert.equal(
        isPositionWalkable(dx, dz + 0.67, 0),
        false,
        `Study desk chair back clearance (${dx}, ${dz + 0.67}) must block collision`,
      );
      assert.equal(
        isPositionWalkable(dx - 0.45, dz, 0),
        false,
        `Study desk west +0.08m margin (${dx - 0.45}, ${dz}) must block collision`,
      );
      assert.equal(
        isPositionWalkable(dx + 0.45, dz, 0),
        false,
        `Study desk east +0.08m margin (${dx + 0.45}, ${dz}) must block collision`,
      );
    }
  }

  // Center aisle (6.81..7.79 -> 0.98m) & cross-aisles between rows (0.60m)
  assert.equal(isPositionWalkable(7.3, -2.5, 0), true, 'Center aisle north must be walkable');
  assert.equal(isPositionWalkable(7.3, -0.95, 0), true, 'Center aisle mid must be walkable');
  assert.equal(isPositionWalkable(7.3, 0.65, 0), true, 'Center aisle south must be walkable');
  assert.equal(isPositionWalkable(6.35, -1.57, 0), true, 'Cross-aisle between rows 1 and 2 must be walkable');
  assert.equal(isPositionWalkable(8.25, 0.03, 0), true, 'Cross-aisle between rows 2 and 3 must be walkable');
  assert.equal(isPositionWalkable(9.1, -0.95, 0), true, 'East window aisle must be walkable');
});

test('Dining sideboard blocks collision while Dining walkways remain clear', () => {
  assert.equal(isPositionWalkable(-1.85, -1.65, 0), false, 'Dining sideboard must block collision');
  assert.equal(isPositionWalkable(-0.8, 1.7, 0), true, 'Dining spawn must remain clear');
  assert.equal(isPositionWalkable(1.25, -1.65, 0), true, 'East side of dining table must be clear');
});

test('resolvePlayerMovement3D sub-stepping prevents wall, railing, and furniture tunneling on lag spikes', () => {
  // Attempt a huge 2.15m step straight through Dining->Study wall (not through doorway z=-1.9..0.3)
  const [wx, wz] = resolvePlayerMovement3D(3.85, 1.5, 0, 6.0, 1.5);
  assert.ok(wx <= 4.1, `Player must not tunnel through solid Dining/Study wall, got x=${wx}`);
  assert.equal(isPositionWalkable(wx, wz, 0), true);

  // Attempt a giant 2m lag step South through Lantai 2 balustrade railing at z=4.08
  const [, gz, gy] = resolvePlayerMovement3D(-0.4, 3.5, SECOND_FLOOR_Y, -0.4, 5.5);
  assert.ok(gz <= 4.08, `Player must not tunnel through Lantai 2 railing, got z=${gz}`);
  assert.equal(gy, SECOND_FLOOR_Y);

  // Attempt a giant step straight through Study desk (6.35, -0.95)
  const [dx] = resolvePlayerMovement3D(5.5, -0.95, 0, 7.3, -0.95);
  assert.ok(dx <= 5.96, `Player must not tunnel through Study desk, got x=${dx}`);
});

test('houseLayout movement & elevation helpers guard NaN and Infinity safely', () => {
  assert.equal(getStairRampElevation(Number.NaN), 0);
  assert.equal(getStairRampElevation(Number.POSITIVE_INFINITY), 0);
  assert.equal(getStairRampElevation(Number.NEGATIVE_INFINITY), SECOND_FLOOR_Y);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(evaluateWalkableElevation(bad, 5.7, 0), null);
    assert.equal(evaluateWalkableElevation(-3.3, bad, 0), null);
    const [rx, rz, ry] = resolvePlayerMovement3D(-3.3, 5.7, 0, bad, 5.7);
    assert.equal(rx, -3.3);
    assert.equal(rz, 5.7);
    assert.equal(ry, 0);
    const [fx, fz, fy] = resolvePlayerMovement3D(bad, bad, bad, -3.3, 5.7);
    assert.ok(Number.isFinite(fx) && Number.isFinite(fz) && Number.isFinite(fy));
    assert.equal(detectRoomAt(bad, bad, bad).id, 'living');
  }
});

test('3D grid BFS reachability connects Living Room spawn to all 7 room spawns and Study desk aisles', () => {
  const start = ROOM_VANTAGES[0]; // living
  const STEP = 0.25;
  const dirs: Array<[number, number]> = [
    [STEP, 0],
    [-STEP, 0],
    [0, STEP],
    [0, -STEP],
  ];

  interface Node {
    x: number;
    z: number;
    y: number;
  }

  const keyOf = (x: number, z: number, y: number): string =>
    `${Math.round(x * 4)}:${Math.round(z * 4)}:${Math.round(y * 2)}`;

  const queue: Node[] = [{ x: start.position[0], z: start.position[2], y: start.floorY }];
  const visited = new Set<string>([keyOf(start.position[0], start.position[2], start.floorY)]);
  const reachedNodes: Node[] = [queue[0]];

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const [dx, dz] of dirs) {
      const [rx, rz, ry] = resolvePlayerMovement3D(cur.x, cur.z, cur.y, cur.x + dx, cur.z + dz);
      if (Math.hypot(rx - cur.x, rz - cur.z) < 0.05) continue;
      const k = keyOf(rx, rz, ry);
      if (!visited.has(k)) {
        visited.add(k);
        const node = { x: rx, z: rz, y: ry };
        queue.push(node);
        reachedNodes.push(node);
      }
    }
  }

  for (const room of ROOM_VANTAGES) {
    const [tx, , tz] = room.position;
    const near = reachedNodes.find(
      (n) => Math.hypot(n.x - tx, n.z - tz) <= 0.4 && Math.abs(n.y - room.floorY) <= 0.2,
    );
    assert.ok(near, `BFS from Living Room must reach ${room.id} spawn (${tx}, ${tz}, y=${room.floorY})`);
    const [fx, fz, fy] = resolvePlayerMovement3D(near.x, near.z, near.y, tx, tz);
    assert.ok(
      Math.hypot(fx - tx, fz - tz) < 0.05 && Math.abs(fy - room.floorY) < 0.05,
      `Must step cleanly onto exact ${room.id} spawn`,
    );
  }

  // Also verify Study desk aisles (far NE corner & between desks) are reachable via BFS
  const studyFarCorner = reachedNodes.find(
    (n) => Math.hypot(n.x - 9.0, n.z - -3.25) <= 0.5 && n.y === 0,
  );
  assert.ok(studyFarCorner, 'BFS must weave around Study desks to reach NE window corner');
});

test('10,000-step random sprint/lag movement fuzzing produces zero NaN or unwalkable states', () => {
  let seed = 133742;
  const nextRand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (const room of ROOM_VANTAGES) {
    let x = room.position[0];
    let z = room.position[2];
    let floorY = room.floorY;
    let yaw = room.yaw;

    const stepsPerRoom = Math.ceil(10000 / ROOM_VANTAGES.length);
    for (let i = 0; i < stepsPerRoom; i++) {
      yaw += (nextRand() - 0.5) * 1.1;
      const dt = 0.0005 + nextRand() * (0.25 - 0.0005);
      const speed = nextRand() > 0.3 ? 3.3 : 2.25;
      const nx = x - Math.sin(yaw) * speed * dt;
      const nz = z - Math.cos(yaw) * speed * dt;

      const [rx, rz, ry] = resolvePlayerMovement3D(x, z, floorY, nx, nz);
      assert.ok(Number.isFinite(rx) && Number.isFinite(rz) && Number.isFinite(ry));
      assert.equal(
        isPositionWalkable(rx, rz, ry),
        true,
        `Fuzz position (${rx}, ${rz}, ${ry}) must always remain walkable`,
      );
      x = rx;
      z = rz;
      floorY = ry;
    }
  }
});

test('evaluateAtmosphere and buildVignetteGradient fuzzing across extreme and non-finite inputs', () => {
  let seed = 9001;
  const nextRand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const specials = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1e9, 1e9, 0, 1440];
  for (let i = 0; i < 500; i++) {
    const val = i < specials.length ? specials[i] : (nextRand() - 0.2) * 2000;
    const atmo = evaluateAtmosphere(val);
    assert.ok(Number.isFinite(atmo.recommendedVignette));
    assert.ok(Number.isFinite(atmo.fogDensity));
    assert.match(atmo.skyTopHex, /^#[0-9a-f]{6}$/i);

    const grad = buildVignetteGradient(
      i % 7 === 0 ? Number.NaN : nextRand() * 2 - 0.5,
      atmo.vignetteTintRgba,
    );
    assert.ok(grad.startsWith('radial-gradient('));
    assert.equal(grad.includes('NaN'), false);
  }
});

test('applyWeatherToAtmosphere supports all 5 WeatherCondition variants with bounded outputs', () => {
  const base = evaluateAtmosphere(375);
  const conditions: WeatherCondition[] = ['clear', 'cloudy', 'mist', 'rain', 'storm'];
  for (const cond of conditions) {
    const report = buildSyntheticWeatherReport(cond, null);
    const fx = applyWeatherToAtmosphere(base, report);
    assert.ok(fx.atmosphere.exposure >= 0.75 && fx.atmosphere.exposure <= 1.2);
    assert.ok(fx.atmosphere.fogDensity >= 0.012 && fx.atmosphere.fogDensity <= 0.085);
    assert.ok(fx.atmosphere.recommendedVignette >= 0 && fx.atmosphere.recommendedVignette <= 0.96);
    assert.equal(fx.canLightningFlash, cond === 'storm');
  }
});

test('classifyWmoWeatherCode handles boundary codes for clear, cloudy, mist, rain, and storm', () => {
  assert.equal(classifyWmoWeatherCode(1, 0, 30, 55), 'clear');
  assert.equal(classifyWmoWeatherCode(2, 0, 40, 60), 'cloudy');
  assert.equal(classifyWmoWeatherCode(48, 0, 50, 70), 'mist');
  assert.equal(classifyWmoWeatherCode(51, 0.2, 80, 85), 'rain');
  assert.equal(classifyWmoWeatherCode(65, 2.0, 90, 90), 'storm');
  assert.equal(classifyWmoWeatherCode(82, 5.0, 95, 95), 'storm');
  for (const snowCode of [71, 73, 75, 77, 85, 86]) {
    assert.equal(
      classifyWmoWeatherCode(snowCode, 0.1, 50, 70),
      'mist',
      `Snow WMO code ${snowCode} with light precip must map to mist`,
    );
    assert.equal(
      classifyWmoWeatherCode(snowCode, 1.2, 80, 85),
      'rain',
      `Snow WMO code ${snowCode} with precip>=0.35 must map to rain`,
    );
  }
});

test('buildSyntheticWeatherReport preserves location and handles null/NaN base temperature', () => {
  const base = buildSyntheticWeatherReport('clear', null);
  base.locationName = 'Bandung';
  base.temperatureC = Number.NaN;
  const rain = buildSyntheticWeatherReport('rain', base);
  assert.equal(rain.locationName, 'Bandung');
  assert.ok(Number.isFinite(rain.temperatureC));
  assert.equal(rain.temperatureC, 22);
});

test('getStairRampElevation is monotonic between STAIR_TOP_Z and STAIR_BOTTOM_Z and clamps outside', () => {
  assert.equal(getStairRampElevation(STAIR_BOTTOM_Z + 1), 0);
  assert.equal(getStairRampElevation(STAIR_TOP_Z - 1), SECOND_FLOOR_Y);
  let prev = 0;
  for (let z = STAIR_BOTTOM_Z; z >= STAIR_TOP_Z; z -= 0.25) {
    const cur = getStairRampElevation(z);
    assert.ok(cur >= prev, `Stair elevation must not decrease while ascending at z=${z}`);
    prev = cur;
  }
});

test('detectRoomAt distinguishes ground-floor Dining/Foyer vs Lantai 2 Upstairs by floorY', () => {
  assert.equal(detectRoomAt(0.0, 0.0, 0).id, 'dining');
  assert.equal(detectRoomAt(0.0, 0.0, SECOND_FLOOR_Y).id, 'upstairs');
  assert.equal(detectRoomAt(-1.0, 3.5, 0).id, 'foyer');
  assert.equal(detectRoomAt(-1.0, 3.5, SECOND_FLOOR_Y).id, 'upstairs');
});

test('Foyer<->Dining solid wall blocks walking and lag spikes at x=-1.6 (west of doorway)', () => {
  for (const step of [0.036, 0.0528, 0.075, 0.165, 0.5]) {
    let x = -1.6;
    let z = 3.2;
    let y = 0;
    for (let i = 0; i < 60; i++) {
      [x, z, y] = resolvePlayerMovement3D(x, z, y, x, z - step);
    }
    assert.ok(
      z >= 2.7,
      `Walking north at x=-1.6 (step=${step}) must stop before Foyer<->Dining wall (>=2.70), got z=${z}`,
    );
  }
  const [, southToNorthZ] = resolvePlayerMovement3D(-1.6, 2.7, 0, -1.6, 2.0);
  assert.equal(southToNorthZ, 2.7);
  const [, northToSouthZ] = resolvePlayerMovement3D(-1.6, 2.25, 0, -1.6, 3.0);
  assert.equal(northToSouthZ, 2.25);
});

test('axis-aligned blocked wall slide breaks immediately in < 5 ops instead of spinning', () => {
  const origRect = GROUND_WALKABLE_ZONES[0];
  let rectChecks = 0;
  const countedRect = {
    get minX() {
      rectChecks += 1;
      return origRect.minX;
    },
    maxX: origRect.maxX,
    minZ: origRect.minZ,
    maxZ: origRect.maxZ,
  };
  GROUND_WALKABLE_ZONES[0] = countedRect;
  try {
    const cases: Array<[number, number, number, number]> = [
      [-3.3, 7.05, -3.3, 1e6],
      [-3.3, 1.75, -3.3, -1e6],
      [-2.44, 2.5, 1e6, 2.5],
      [-7.75, 2.5, -1e6, 2.5],
      [-2.64, 2.5, 1e6, 2.5],
    ];
    for (const [cx, cz, nx, nz] of cases) {
      rectChecks = 0;
      resolvePlayerMovement3D(cx, cz, 0, nx, nz);
      assert.ok(
        rectChecks < 5,
        `Axis-aligned blocked move (${cx},${cz})->(${nx},${nz}) took ${rectChecks} ops (expected < 5)`,
      );
    }
  } finally {
    GROUND_WALKABLE_ZONES[0] = origRect;
  }
});

test('wall, stair landing, and furniture AABBs preserve >=0.12m wall and padded furniture margins', () => {
  const living = GROUND_WALKABLE_ZONES[0];
  const foyer = GROUND_WALKABLE_ZONES[2];
  const foyerSouthLanding = GROUND_WALKABLE_ZONES[3];
  const foyerDiningDoor = GROUND_WALKABLE_ZONES[4];
  const bedroom = GROUND_WALKABLE_ZONES[7];
  const diningStudyDoor = GROUND_WALKABLE_ZONES[9];
  const upstairsMain = UPSTAIRS_WALKABLE_ZONES[0];
  const upstairsGallery = UPSTAIRS_WALKABLE_ZONES[1];

  // Full-height wall clearances >= 0.12m (wall half-thickness = 0.08m)
  assert.ok(-2.28 - living.maxX >= 0.12, 'Living E wall margin >= 0.12m');
  assert.ok(foyer.minX - -2.12 >= 0.12, 'Foyer W wall margin >= 0.12m');
  assert.ok(foyer.minZ - 2.58 >= 0.12 - 1e-9, 'Foyer N wall margin >= 0.12m');
  assert.ok(0.9325 - foyer.maxX >= 0.12, 'Foyer E stair newel margin >= 0.12m');
  assert.ok(foyerDiningDoor.minX - -1.26 >= 0.12, 'Foyer<->Dining west jamb margin >= 0.12m');
  assert.ok(-4.58 - bedroom.maxZ >= 0.12, 'Bedroom S wall margin >= 0.12m');
  assert.ok(diningStudyDoor.minZ - -1.96 >= 0.12, 'Dining<->Study north jamb margin >= 0.12m');
  assert.ok(0.36 - diningStudyDoor.maxZ >= 0.12, 'Dining<->Study south jamb margin >= 0.12m');
  assert.ok(2.42 - upstairsMain.maxZ >= 0.12, 'Upstairs SE wall margin >= 0.12m');
  assert.ok(upstairsGallery.minZ <= upstairsMain.maxZ, 'Upstairs gallery must overlap main lounge');
  assert.equal(foyerSouthLanding.maxX, STAIR_MAX_X, 'Bottom stair landing must match STAIR_MAX_X');

  // Verify no bottom stair east-edge snag at x=2.03
  const [, descendedZ] = resolvePlayerMovement3D(2.03, 6.4, 0, 2.03, 6.55);
  assert.equal(descendedZ, 6.55);

  // Verify previously penetrating wall points are blocked
  assert.equal(isPositionWalkable(-6.5, -4.4, 0), false, 'Bedroom south wall must block');
  assert.equal(isPositionWalkable(3.0, 2.52, SECOND_FLOOR_Y), false, 'Upstairs SE wall must block');
  assert.equal(isPositionWalkable(-7.0, -8.26, 0), false, 'Bedroom NW alcove wall must block');
  assert.equal(isPositionWalkable(-7.0, -8.12, 0), false, 'Bedroom NW alcove >=0.12m margin must block');

  // Verify padded furniture AABB margins
  const livingSofa = GROUND_FURNITURE_OBSTACLES[0];
  const diningTable = GROUND_FURNITURE_OBSTACLES[2];
  const diningSideboard = GROUND_FURNITURE_OBSTACLES[3];
  const bottomNewel = GROUND_FURNITURE_OBSTACLES[5];
  const bedroomAlcove = GROUND_FURNITURE_OBSTACLES[6];
  const upstairsChair = UPSTAIRS_FURNITURE_OBSTACLES[1];

  assert.ok(2.65 - livingSofa.minZ >= 0.08 - 1e-9, 'Living lamp end-table +0.08m N margin');
  assert.ok(-2.95 - diningTable.minZ >= 0.08 - 1e-9, 'Dining head chair +0.08m N margin');
  assert.ok(diningTable.maxZ - -0.35 >= 0.08 - 1e-9, 'Dining head chair +0.08m S margin');
  assert.ok(diningSideboard.maxX - -1.744 >= 0.08 - 1e-9, 'Dining sideboard +0.08m E knob margin');
  assert.ok(-2.42 - diningSideboard.minZ >= 0.08 - 1e-9, 'Dining sideboard +0.08m N margin');
  assert.ok(diningSideboard.maxZ - -0.88 >= 0.08 - 1e-9, 'Dining sideboard +0.08m S margin');
  assert.ok(bedroomAlcove.maxZ - -8.24 >= 0.14 - 1e-9, 'Bedroom NW alcove >=0.14m wall margin');
  assert.ok(1.92 - upstairsChair.minX >= 0.08 - 1e-9, 'Upstairs side table +0.08m W margin');
  assert.ok(bottomNewel.maxZ >= 6.35 && 7.05 - bottomNewel.maxZ >= 0.60, 'Bottom newel padded with >=0.60m pass');
  assert.equal(isPositionWalkable(0.98, 6.22, 0), false, 'Bottom stair newel center must block');
  assert.equal(isPositionWalkable(-1.9, -2.42, 0), false, 'Dining sideboard corner must block');
  assert.equal(isPositionWalkable(-1.74, -1.65, 0), false, 'Dining sideboard knob edge must block');
  assert.equal(isPositionWalkable(-0.25, -2.9, 0), false, 'Dining north head chair must block');
  assert.equal(isPositionWalkable(-6.55, 2.68, 0), false, 'Living lamp end-table north edge must block');
  assert.equal(isPositionWalkable(1.94, -2.95, SECOND_FLOOR_Y), false, 'Upstairs side table west edge must block');

  // Verify Study desk aisles >= 0.60m
  const studyDesks = GROUND_FURNITURE_OBSTACLES.slice(-6);
  assert.ok(studyDesks[1].minZ - studyDesks[0].maxZ >= 0.60 - 1e-9, 'Study row 1-2 cross-aisle >= 0.60m');
  assert.ok(studyDesks[2].minZ - studyDesks[1].maxZ >= 0.60 - 1e-9, 'Study row 2-3 cross-aisle >= 0.60m');
  assert.ok(studyDesks[3].minX - studyDesks[0].maxX >= 0.60 - 1e-9, 'Study center aisle >= 0.60m');
});

test('memoized returns are frozen and have zero quantization threshold hysteresis', () => {
  const atmo = evaluateAtmosphere(375);
  assert.equal(Object.isFrozen(atmo), true, 'AtmosphereState must be frozen');
  assert.throws(() => {
    (atmo as { exposure: number }).exposure = 99;
  }, TypeError);

  const clearFx = applyWeatherToAtmosphere(atmo, null);
  assert.equal(Object.isFrozen(clearFx), true, 'Clear WeatherSceneEffects must be frozen');
  assert.equal(Object.isFrozen(clearFx.atmosphere), true, 'Clear atmosphere must be frozen');

  const rain = buildSyntheticWeatherReport('rain', null);
  const rainFx = applyWeatherToAtmosphere(atmo, rain);
  assert.equal(Object.isFrozen(rainFx), true, 'Rain WeatherSceneEffects must be frozen');
  assert.equal(Object.isFrozen(rainFx.atmosphere), true, 'Modulated atmosphere must be frozen');

  const zoom = computeZoomSnapshot(2.5);
  assert.equal(Object.isFrozen(zoom), true, 'HandycamZoomSnapshot must be frozen');

  // Threshold monotonicity & call-order independence across all 7 keyframe midpoints
  const midpoints = [287.5, 325, 360, 547.5, 862.5, 1030, 1077.5];
  for (const mp of midpoints) {
    evaluateAtmosphere(500);
    const warmAfter = (evaluateAtmosphere(mp - 0.0002), evaluateAtmosphere(mp + 0.0002));
    evaluateAtmosphere(500);
    const coldAfter = evaluateAtmosphere(mp + 0.0002);
    assert.deepEqual(warmAfter, coldAfter, `Midpoint ${mp} must be order-independent`);
  }

  // Clock half-minute monotonicity
  evaluateAtmosphere(500);
  const cWarm = (evaluateAtmosphere(305.4998), evaluateAtmosphere(305.5002));
  evaluateAtmosphere(500);
  const cCold = evaluateAtmosphere(305.5002);
  assert.deepEqual(cWarm, cCold, 'Half-minute formattedTime must be order-independent');

  // Zoom threshold monotonicity & order-independence at 1.04
  computeZoomSnapshot(2.0);
  const zWarm = (computeZoomSnapshot(1.04), computeZoomSnapshot(1.04004));
  computeZoomSnapshot(2.0);
  const zCold = computeZoomSnapshot(1.04004);
  assert.deepEqual(zWarm, zCold, 'Zoom 1.04 threshold must be order-independent');
  assert.equal(computeZoomSnapshot(1.04006).isZoomedIn, true);
  let prevFov = Infinity;
  for (let z = 1.0; z <= 5.2; z += 0.05) {
    const snap = computeZoomSnapshot(z);
    assert.ok(snap.fovDeg <= prevFov, 'FOV must monotonically decrease as zoom increases');
    prevFov = snap.fovDeg;
  }
});

test('applyWeatherToAtmosphere invalidates on every LiveWeatherReport field and handles empty locationName', () => {
  const base = evaluateAtmosphere(375);
  const rain = buildSyntheticWeatherReport('rain', null);

  const variants = [
    { ...rain, humidity: rain.humidity - 10 },
    { ...rain, cloudCover: rain.cloudCover - 15 },
    { ...rain, wmoCode: 80 },
    { ...rain, isFallback: true },
    { ...rain, updatedAt: '2099-01-01T00:00:00.000Z' },
    { ...rain, labelId: 'Hujan Lebat' },
    { ...rain, locationName: 'Bandung' },
    { ...rain, temperatureC: rain.temperatureC + 1 },
    { ...rain, precipitationMm: rain.precipitationMm + 0.5 },
    { ...rain, windSpeedKmh: rain.windSpeedKmh + 2 },
  ];
  for (const variant of variants) {
    const freshRef = applyWeatherToAtmosphere(base, rain);
    const next = applyWeatherToAtmosphere(base, variant);
    assert.notEqual(
      next,
      freshRef,
      `Cache must invalidate when report field changes: ${JSON.stringify(variant)}`,
    );
  }

  const emptyLoc = applyWeatherToAtmosphere(base, { ...rain, locationName: '' });
  assert.ok(
    emptyLoc.atmosphere.phaseSubtitle.includes('Jakarta'),
    `Empty locationName must fall back to Jakarta, got: ${emptyLoc.atmosphere.phaseSubtitle}`,
  );
});
