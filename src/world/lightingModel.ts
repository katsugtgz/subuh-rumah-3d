export type LightingPresetId = 'subuh' | 'pagi' | 'sore';

export interface AtmosphereState {
  timeMinutes: number; // Minutes from midnight, e.g., 305 = 05:05, 375 = 06:15, 1055 = 17:35
  formattedTime: string;
  phaseLabel: string;
  phaseSubtitle: string;
  presetMatch: LightingPresetId;
  skyTopHex: string;
  skyHorizonHex: string;
  windowGlowHex: string;
  windowGlowIntensity: number;
  sunBeamHex: string;
  sunBeamOpacity: number;
  sunElevationRad: number;
  sunAzimuthRad: number;
  directionalHex: string;
  directionalIntensity: number;
  hemiSkyHex: string;
  hemiGroundHex: string;
  hemiIntensity: number;
  fogHex: string;
  fogDensity: number;
  exposure: number;
  dustOpacity: number;
  recommendedVignette: number; // 0..1
  vignetteTintRgba: string;
}

export interface PresetDefinition {
  id: LightingPresetId;
  label: string;
  shortTime: string;
  timeMinutes: number;
  description: string;
  defaultVignette: number;
}

export const LIGHTING_PRESETS: PresetDefinition[] = [
  {
    id: 'subuh',
    label: 'Subuh Dingin',
    shortTime: '05:05',
    timeMinutes: 5 * 60 + 5, // 305
    description: 'Cahaya biru tua menembus tirai jendela saat baru bangun sekolah, sudut ruangan gelap pekat.',
    defaultVignette: 0.84,
  },
  {
    id: 'pagi',
    label: 'Pagi Banget',
    shortTime: '06:15',
    timeMinutes: 6 * 60 + 15, // 375
    description: 'Berkas sinar matahari terbit keemasan memanjang di lantai dan meja kayu yang hening.',
    defaultVignette: 0.66,
  },
  {
    id: 'sore',
    label: 'Senja Sore',
    shortTime: '17:35',
    timeMinutes: 17 * 60 + 35, // 1055
    description: 'Cahaya jingga tembaga sore hari dengan bayangan panjang dan kontras vignette hangat-gelap.',
    defaultVignette: 0.76,
  },
];

function clamp(v: number, min: number, max: number): number {
  if (Number.isNaN(v)) return min;
  if (v === Number.POSITIVE_INFINITY) return max;
  if (v === Number.NEGATIVE_INFINITY) return min;
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

type RgbTuple = readonly [number, number, number];

const HEX_COLOR_RE = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

function hexToRgb(hex: string): [number, number, number] {
  if (typeof hex !== 'string') return [0, 0, 0];
  const match = HEX_COLOR_RE.exec(hex.trim());
  if (!match) return [0, 0, 0];
  let clean = match[1];
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const cr = Math.round(clamp(r, 0, 255));
  const cg = Math.round(clamp(g, 0, 255));
  const cb = Math.round(clamp(b, 0, 255));
  return (
    '#' +
    ((1 << 24) | (cr << 16) | (cg << 8) | cb)
      .toString(16)
      .slice(1)
  );
}

function lerpRgbToHex(rgbA: RgbTuple, rgbB: RgbTuple, t: number): string {
  const u = clamp(t, 0, 1);
  return rgbToHex(
    lerp(rgbA[0], rgbB[0], u),
    lerp(rgbA[1], rgbB[1], u),
    lerp(rgbA[2], rgbB[2], u),
  );
}

export function lerpHexColor(hexA: string, hexB: string, t: number): string {
  const u = clamp(t, 0, 1);
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return rgbToHex(lerp(r1, r2, u), lerp(g1, g2, u), lerp(b1, b2, u));
}

export function formatMinutesToClock(timeMinutes: number): string {
  const safeMinutes = Number.isFinite(timeMinutes) ? timeMinutes : 0;
  const wrapped = ((Math.round(safeMinutes) % 1440) + 1440) % 1440;
  const hh = Math.floor(wrapped / 60);
  const mm = wrapped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

interface KeyframeRaw {
  minutes: number;
  presetMatch: LightingPresetId;
  phaseLabel: string;
  phaseSubtitle: string;
  skyTopHex: string;
  skyHorizonHex: string;
  windowGlowHex: string;
  windowGlowIntensity: number;
  sunBeamHex: string;
  sunBeamOpacity: number;
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  directionalHex: string;
  directionalIntensity: number;
  hemiSkyHex: string;
  hemiGroundHex: string;
  hemiIntensity: number;
  fogHex: string;
  fogDensity: number;
  exposure: number;
  dustOpacity: number;
  recommendedVignette: number;
  vignetteTintRgba: string;
}

interface Keyframe extends KeyframeRaw {
  skyTopRgb: RgbTuple;
  skyHorizonRgb: RgbTuple;
  windowGlowRgb: RgbTuple;
  sunBeamRgb: RgbTuple;
  directionalRgb: RgbTuple;
  hemiSkyRgb: RgbTuple;
  hemiGroundRgb: RgbTuple;
  fogRgb: RgbTuple;
}

const RAW_KEYFRAMES: KeyframeRaw[] = [
  {
    // 04:30 - Fajar awal gelap kebiruan
    minutes: 270,
    presetMatch: 'subuh',
    phaseLabel: 'Subuh Pekat',
    phaseSubtitle: 'Hening sebelum fajar · bias biru dingin dari balik tirai',
    skyTopHex: '#081533',
    skyHorizonHex: '#1d4696',
    windowGlowHex: '#2f67d8',
    windowGlowIntensity: 1.75,
    sunBeamHex: '#3973eb',
    sunBeamOpacity: 0.24,
    sunElevationDeg: 6,
    sunAzimuthDeg: 78,
    directionalHex: '#3b72e6',
    directionalIntensity: 0.72,
    hemiSkyHex: '#18336e',
    hemiGroundHex: '#04060b',
    hemiIntensity: 0.15,
    fogHex: '#040710',
    fogDensity: 0.052,
    exposure: 0.9,
    dustOpacity: 0.14,
    recommendedVignette: 0.88,
    vignetteTintRgba: 'rgba(2, 5, 13, 0.95)',
  },
  {
    // 05:05 - Subuh Bangun Sekolah (Core Reference Images 2-8)
    minutes: 305,
    presetMatch: 'subuh',
    phaseLabel: 'Subuh · Bangun Sekolah',
    phaseSubtitle: 'Cahaya biru pucat menembus kisi tirai ke karpet yang sunyi',
    skyTopHex: '#0f2557',
    skyHorizonHex: '#356ee0',
    windowGlowHex: '#427ff5',
    windowGlowIntensity: 2.05,
    sunBeamHex: '#4c88ff',
    sunBeamOpacity: 0.34,
    sunElevationDeg: 10,
    sunAzimuthDeg: 84,
    directionalHex: '#4d87f5',
    directionalIntensity: 0.92,
    hemiSkyHex: '#244891',
    hemiGroundHex: '#070a14',
    hemiIntensity: 0.28,
    fogHex: '#050914',
    fogDensity: 0.022,
    exposure: 0.98,
    dustOpacity: 0.2,
    recommendedVignette: 0.85,
    vignetteTintRgba: 'rgba(3, 6, 15, 0.94)',
  },
  {
    // 05:45 - Transisi Subuh ke Fajar Keemasan
    minutes: 345,
    presetMatch: 'pagi',
    phaseLabel: 'Ambang Fajar',
    phaseSubtitle: 'Langit biru mulai berpadu semburat emas pucat di ufuk timur',
    skyTopHex: '#244173',
    skyHorizonHex: '#c98e5b',
    windowGlowHex: '#d8a673',
    windowGlowIntensity: 1.95,
    sunBeamHex: '#f5be7d',
    sunBeamOpacity: 0.42,
    sunElevationDeg: 13,
    sunAzimuthDeg: 92,
    directionalHex: '#f5bd7a',
    directionalIntensity: 2.1,
    hemiSkyHex: '#4f6894',
    hemiGroundHex: '#181412',
    hemiIntensity: 0.54,
    fogHex: '#121218',
    fogDensity: 0.032,
    exposure: 1.04,
    dustOpacity: 0.45,
    recommendedVignette: 0.74,
    vignetteTintRgba: 'rgba(8, 7, 12, 0.86)',
  },
  {
    // 06:15 - Pagi Banget Golden God-Rays (Core Reference Image 1)
    minutes: 375,
    presetMatch: 'pagi',
    phaseLabel: 'Pagi Banget · Sinar Pertama',
    phaseSubtitle: 'Berkas cahaya keemasan pagi membelah ruangan & bayangan panjang',
    skyTopHex: '#4c739c',
    skyHorizonHex: '#ffd18c',
    windowGlowHex: '#ffe0a6',
    windowGlowIntensity: 2.35,
    sunBeamHex: '#ffd27d',
    sunBeamOpacity: 0.62,
    sunElevationDeg: 16,
    sunAzimuthDeg: 100,
    directionalHex: '#ffcf7d',
    directionalIntensity: 3.1,
    hemiSkyHex: '#829ab8',
    hemiGroundHex: '#2b2118',
    hemiIntensity: 0.68,
    fogHex: '#1c1712',
    fogDensity: 0.024,
    exposure: 1.1,
    dustOpacity: 0.75,
    recommendedVignette: 0.66,
    vignetteTintRgba: 'rgba(12, 9, 6, 0.80)',
  },
  {
    // 12:00 - Siang Teduh (apabila pengguna menggeser slider penuh)
    minutes: 720,
    presetMatch: 'pagi',
    phaseLabel: 'Siang Teduh',
    phaseSubtitle: 'Cahaya alami lembut dari jendela dengan sudut ruangan teduh',
    skyTopHex: '#5b88bd',
    skyHorizonHex: '#cfe2f7',
    windowGlowHex: '#e6effa',
    windowGlowIntensity: 1.75,
    sunBeamHex: '#fff3d6',
    sunBeamOpacity: 0.25,
    sunElevationDeg: 52,
    sunAzimuthDeg: 175,
    directionalHex: '#fff4de',
    directionalIntensity: 2.2,
    hemiSkyHex: '#9bb6d6',
    hemiGroundHex: '#2f2822',
    hemiIntensity: 0.78,
    fogHex: '#18181a',
    fogDensity: 0.018,
    exposure: 1.06,
    dustOpacity: 0.3,
    recommendedVignette: 0.56,
    vignetteTintRgba: 'rgba(10, 10, 12, 0.72)',
  },
  {
    // 16:45 - Sore Awal
    minutes: 1005,
    presetMatch: 'sore',
    phaseLabel: 'Sore Hangat',
    phaseSubtitle: 'Matahari condong ke barat · kilau kuning-keemasan lembut',
    skyTopHex: '#3c5680',
    skyHorizonHex: '#f5a456',
    windowGlowHex: '#ffb366',
    windowGlowIntensity: 2.15,
    sunBeamHex: '#ffae57',
    sunBeamOpacity: 0.54,
    sunElevationDeg: 19,
    sunAzimuthDeg: 252,
    directionalHex: '#ffab52',
    directionalIntensity: 2.85,
    hemiSkyHex: '#6e6a85',
    hemiGroundHex: '#291a12',
    hemiIntensity: 0.58,
    fogHex: '#1b120e',
    fogDensity: 0.028,
    exposure: 1.06,
    dustOpacity: 0.68,
    recommendedVignette: 0.72,
    vignetteTintRgba: 'rgba(14, 8, 5, 0.84)',
  },
  {
    // 17:35 - Senja Sore Keemasan (Core Sore Vibe)
    minutes: 1055,
    presetMatch: 'sore',
    phaseLabel: 'Senja Sore · Golden Dusk',
    phaseSubtitle: 'Sinar tembaga jingga rendah menyapu lantai dengan bayangan pekat',
    skyTopHex: '#21294a',
    skyHorizonHex: '#eb7834',
    windowGlowHex: '#ff8c42',
    windowGlowIntensity: 2.3,
    sunBeamHex: '#ff8838',
    sunBeamOpacity: 0.64,
    sunElevationDeg: 11,
    sunAzimuthDeg: 266,
    directionalHex: '#ff8433',
    directionalIntensity: 2.95,
    hemiSkyHex: '#4a3d63',
    hemiGroundHex: '#1c100c',
    hemiIntensity: 0.44,
    fogHex: '#140c0b',
    fogDensity: 0.036,
    exposure: 1.02,
    dustOpacity: 0.78,
    recommendedVignette: 0.76,
    vignetteTintRgba: 'rgba(12, 6, 6, 0.89)',
  },
  {
    // 18:20 - Maghrib / Petang Biru-Ungu
    minutes: 1100,
    presetMatch: 'sore',
    phaseLabel: 'Petang Temaram',
    phaseSubtitle: 'Sisa jingga ufuk barat meredup ke biru senja yang hening',
    skyTopHex: '#101833',
    skyHorizonHex: '#6e4563',
    windowGlowHex: '#7d5580',
    windowGlowIntensity: 1.4,
    sunBeamHex: '#9c6384',
    sunBeamOpacity: 0.22,
    sunElevationDeg: 5,
    sunAzimuthDeg: 276,
    directionalHex: '#8a587c',
    directionalIntensity: 1.1,
    hemiSkyHex: '#272447',
    hemiGroundHex: '#0a080d',
    hemiIntensity: 0.32,
    fogHex: '#09070f',
    fogDensity: 0.046,
    exposure: 0.92,
    dustOpacity: 0.24,
    recommendedVignette: 0.86,
    vignetteTintRgba: 'rgba(5, 4, 12, 0.93)',
  },
];

const KEYFRAMES: Keyframe[] = RAW_KEYFRAMES.map((kf) => ({
  ...kf,
  skyTopRgb: hexToRgb(kf.skyTopHex),
  skyHorizonRgb: hexToRgb(kf.skyHorizonHex),
  windowGlowRgb: hexToRgb(kf.windowGlowHex),
  sunBeamRgb: hexToRgb(kf.sunBeamHex),
  directionalRgb: hexToRgb(kf.directionalHex),
  hemiSkyRgb: hexToRgb(kf.hemiSkyHex),
  hemiGroundRgb: hexToRgb(kf.hemiGroundHex),
  fogRgb: hexToRgb(kf.fogHex),
}));

let _lastAtmosphereKey = Number.NaN;
let _lastAtmosphereState: Readonly<AtmosphereState> | null = null;

export function evaluateAtmosphere(rawMinutes: number): Readonly<AtmosphereState> {
  const safeMinutes = Number.isNaN(rawMinutes) ? 305 : rawMinutes;
  const clamped = clamp(safeMinutes, KEYFRAMES[0].minutes, KEYFRAMES[KEYFRAMES.length - 1].minutes);
  const cacheKey = Math.round(clamped * 1000);
  if (cacheKey === _lastAtmosphereKey && _lastAtmosphereState !== null) {
    return _lastAtmosphereState;
  }
  // Compute strictly from the quantized scalar so discrete thresholds have zero call-order hysteresis
  const m = cacheKey / 1000;

  let idx = 0;
  for (let i = 0; i < KEYFRAMES.length - 1; i++) {
    if (m >= KEYFRAMES[i].minutes && m <= KEYFRAMES[i + 1].minutes) {
      idx = i;
      break;
    }
  }

  const a = KEYFRAMES[idx];
  const b = KEYFRAMES[Math.min(idx + 1, KEYFRAMES.length - 1)];
  const span = Math.max(1, b.minutes - a.minutes);
  const t = clamp((m - a.minutes) / span, 0, 1);
  // Smoothstep for natural atmospheric transitions
  const s = t * t * (3 - 2 * t);

  const pickNearest = t < 0.5 ? a : b;
  const elevDeg = lerp(a.sunElevationDeg, b.sunElevationDeg, s);
  const azimDeg = lerp(a.sunAzimuthDeg, b.sunAzimuthDeg, s);

  const state: Readonly<AtmosphereState> = Object.freeze({
    timeMinutes: m,
    formattedTime: formatMinutesToClock(m),
    phaseLabel: pickNearest.phaseLabel,
    phaseSubtitle: pickNearest.phaseSubtitle,
    presetMatch: pickNearest.presetMatch,
    skyTopHex: lerpRgbToHex(a.skyTopRgb, b.skyTopRgb, s),
    skyHorizonHex: lerpRgbToHex(a.skyHorizonRgb, b.skyHorizonRgb, s),
    windowGlowHex: lerpRgbToHex(a.windowGlowRgb, b.windowGlowRgb, s),
    windowGlowIntensity: lerp(a.windowGlowIntensity, b.windowGlowIntensity, s),
    sunBeamHex: lerpRgbToHex(a.sunBeamRgb, b.sunBeamRgb, s),
    sunBeamOpacity: lerp(a.sunBeamOpacity, b.sunBeamOpacity, s),
    sunElevationRad: (elevDeg * Math.PI) / 180,
    sunAzimuthRad: (azimDeg * Math.PI) / 180,
    directionalHex: lerpRgbToHex(a.directionalRgb, b.directionalRgb, s),
    directionalIntensity: lerp(a.directionalIntensity, b.directionalIntensity, s),
    hemiSkyHex: lerpRgbToHex(a.hemiSkyRgb, b.hemiSkyRgb, s),
    hemiGroundHex: lerpRgbToHex(a.hemiGroundRgb, b.hemiGroundRgb, s),
    hemiIntensity: lerp(a.hemiIntensity, b.hemiIntensity, s),
    fogHex: lerpRgbToHex(a.fogRgb, b.fogRgb, s),
    fogDensity: lerp(a.fogDensity, b.fogDensity, s),
    exposure: lerp(a.exposure, b.exposure, s),
    dustOpacity: lerp(a.dustOpacity, b.dustOpacity, s),
    recommendedVignette: lerp(a.recommendedVignette, b.recommendedVignette, s),
    vignetteTintRgba: pickNearest.vignetteTintRgba,
  });

  _lastAtmosphereKey = cacheKey;
  _lastAtmosphereState = state;
  return state;
}

export function buildVignetteGradient(strength: number, tintRgba: string): string {
  const s = clamp(strength, 0, 1);
  const innerClear = Math.round(lerp(66, 26, s));
  const midStop = Math.round(lerp(86, 62, s));
  const midAlpha = (0.18 + s * 0.48).toFixed(2);
  const edgeAlpha = (0.35 + s * 0.63).toFixed(2);

  // Extract RGB from tintRgba if possible, otherwise fallback to deep obsidian blue-black
  const match = typeof tintRgba === 'string' ? tintRgba.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/) : null;
  const r = match ? String(clamp(Number(match[1]), 0, 255)) : '3';
  const g = match ? String(clamp(Number(match[2]), 0, 255)) : '6';
  const b = match ? String(clamp(Number(match[3]), 0, 255)) : '14';

  return `radial-gradient(ellipse at 50% 50%, rgba(${r}, ${g}, ${b}, 0) ${innerClear}%, rgba(${r}, ${g}, ${b}, ${midAlpha}) ${midStop}%, rgba(${r}, ${g}, ${b}, ${edgeAlpha}) 100%)`;
}

export function buildGenieWorldPrompt(
  preset: LightingPresetId,
  roomName: string,
  blindsOpen: boolean,
): string {
  const blindDesc = blindsOpen
    ? 'half-tilted Venetian window blinds letting crisp slatted light stripes through'
    : 'closed translucent Venetian blinds glowing softly from the sky outside';

  if (preset === 'subuh') {
    return (
      `Continuous smooth first-person walk forward inside a quiet suburban house ${roomName} at 5:05 AM pre-dawn blue hour before school. ` +
      `Deep dark vignette shadows wrap the walls and ceiling while cold cobalt-indigo twilight streams through ${blindDesc} onto the carpet and dark wood furniture. ` +
      `Natural subtle footsteps on soft carpet and quiet early-morning room air Foley, photorealistic cinematic exposure.`
    );
  }

  if (preset === 'pagi') {
    return (
      `Continuous smooth first-person walk forward inside a quiet sunlit house ${roomName} at 6:15 AM early morning sunrise. ` +
      `Warm pale-golden volumetric god-rays and floating dust motes stream low and diagonally through ${blindDesc}, casting long crisp window shadows across wooden desks and floors with cinematic dark edge vignette. ` +
      `Soft footsteps on wood floor and gentle morning breeze outside Foley, photorealistic lighting.`
    );
  }

  return (
    `Continuous smooth first-person walk forward inside a nostalgic house ${roomName} at 5:35 PM late afternoon golden dusk. ` +
    `Rich copper-amber sunset shafts slice low across the floor and dark wood furniture through ${blindDesc}, contrasting with deep moody indigo-brown corner shadows and heavy optical vignette. ` +
    `Quiet footsteps on hardwood and subtle evening breeze Foley, photorealistic filmic atmosphere.`
  );
}
