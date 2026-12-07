import { AtmosphereState, lerpHexColor } from './lightingModel';

export type WeatherCondition = 'clear' | 'cloudy' | 'mist' | 'rain' | 'storm';

export type WeatherControlMode = 'live' | WeatherCondition;

export interface WeatherCityPreset {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

export const WEATHER_CITY_PRESETS: WeatherCityPreset[] = [
  { id: 'jakarta', name: 'Jakarta', lat: -6.2088, lon: 106.8456 },
  { id: 'bandung', name: 'Bandung', lat: -6.9175, lon: 107.6191 },
  { id: 'bogor', name: 'Bogor', lat: -6.5971, lon: 106.806 },
  { id: 'yogyakarta', name: 'Yogyakarta', lat: -7.7956, lon: 110.3695 },
  { id: 'tokyo', name: 'Tokyo', lat: 35.6762, lon: 139.6503 },
];

export interface LiveWeatherReport {
  condition: WeatherCondition;
  labelId: string;
  temperatureC: number;
  humidity: number;
  precipitationMm: number;
  cloudCover: number;
  windSpeedKmh: number;
  wmoCode: number;
  locationName: string;
  isFallback: boolean;
  updatedAt: string;
}

export interface WeatherSceneEffects {
  atmosphere: AtmosphereState;
  rainIntensity: number; // 0..1
  mistIntensity: number; // 0..1
  windLeanRad: number;
  canLightningFlash: boolean;
  conditionLabel: string;
}

function clamp(v: number, min: number, max: number): number {
  if (Number.isNaN(v)) return min;
  if (v === Number.POSITIVE_INFINITY) return max;
  if (v === Number.NEGATIVE_INFINITY) return min;
  return Math.max(min, Math.min(max, v));
}

export const WEATHER_LABELS_ID: Record<WeatherCondition, string> = {
  clear: 'Cerah',
  cloudy: 'Berawan Teduh',
  mist: 'Berkabut Lembap',
  rain: 'Hujan Rintik',
  storm: 'Hujan Badai',
};

/**
 * Maps WMO weather interpretation codes (Open-Meteo standard) + humidity/precipitation
 * to our 5 atmospheric scene weather conditions.
 */
export function classifyWmoWeatherCode(
  wmoCode: number,
  precipitationMm = 0,
  cloudCover = 0,
  humidity = 65,
): WeatherCondition {
  const code = Number.isNaN(wmoCode) ? 0 : wmoCode;
  const precip = Number.isNaN(precipitationMm) ? 0 : Math.max(0, precipitationMm);
  const clouds = Number.isNaN(cloudCover) ? 0 : clamp(cloudCover, 0, 100);
  const hum = Number.isNaN(humidity) ? 65 : clamp(humidity, 0, 100);

  if (code >= 95) return 'storm';
  if (
    (code >= 51 && code <= 67) ||
    (code >= 80 && code <= 82) ||
    precip >= 0.35
  ) {
    return precip >= 4.5 || code === 65 || code === 82 ? 'storm' : 'rain';
  }
  // Fog, rime fog, snowfall (71..77), and snow showers (85..86)
  if (
    code === 45 ||
    code === 48 ||
    (code >= 71 && code <= 77) ||
    code === 85 ||
    code === 86 ||
    (hum >= 91 && clouds >= 65)
  ) {
    return 'mist';
  }
  if (code === 2 || code === 3 || clouds >= 58) {
    return 'cloudy';
  }
  return 'clear';
}

/**
 * Deterministic preset weather synthesis when user previews a specific weather mood manually.
 */
export function buildSyntheticWeatherReport(
  condition: WeatherCondition,
  baseReport: LiveWeatherReport | null,
): LiveWeatherReport {
  const loc = baseReport?.locationName || 'Jakarta';
  const rawTemp = baseReport?.temperatureC;
  const baseTemp = typeof rawTemp === 'number' && Number.isFinite(rawTemp) ? rawTemp : 24;
  switch (condition) {
    case 'clear':
      return {
        condition: 'clear',
        labelId: WEATHER_LABELS_ID.clear,
        temperatureC: baseTemp,
        humidity: 64,
        precipitationMm: 0,
        cloudCover: 14,
        windSpeedKmh: 6,
        wmoCode: 0,
        locationName: loc,
        isFallback: false,
        updatedAt: new Date().toISOString(),
      };
    case 'cloudy':
      return {
        condition: 'cloudy',
        labelId: WEATHER_LABELS_ID.cloudy,
        temperatureC: baseTemp - 1,
        humidity: 76,
        precipitationMm: 0,
        cloudCover: 82,
        windSpeedKmh: 11,
        wmoCode: 3,
        locationName: loc,
        isFallback: false,
        updatedAt: new Date().toISOString(),
      };
    case 'mist':
      return {
        condition: 'mist',
        labelId: WEATHER_LABELS_ID.mist,
        temperatureC: Math.min(baseTemp - 2, 21),
        humidity: 95,
        precipitationMm: 0.1,
        cloudCover: 78,
        windSpeedKmh: 5,
        wmoCode: 45,
        locationName: loc,
        isFallback: false,
        updatedAt: new Date().toISOString(),
      };
    case 'rain':
      return {
        condition: 'rain',
        labelId: WEATHER_LABELS_ID.rain,
        temperatureC: Math.min(baseTemp - 2, 22),
        humidity: 92,
        precipitationMm: 2.4,
        cloudCover: 94,
        windSpeedKmh: 15,
        wmoCode: 61,
        locationName: loc,
        isFallback: false,
        updatedAt: new Date().toISOString(),
      };
    case 'storm':
      return {
        condition: 'storm',
        labelId: WEATHER_LABELS_ID.storm,
        temperatureC: Math.min(baseTemp - 3, 21),
        humidity: 96,
        precipitationMm: 7.5,
        cloudCover: 100,
        windSpeedKmh: 28,
        wmoCode: 95,
        locationName: loc,
        isFallback: false,
        updatedAt: new Date().toISOString(),
      };
  }
}

let _lastWeatherBase: Readonly<AtmosphereState> | null = null;
let _lastWeatherCond: WeatherCondition | null = null;
let _lastWeatherTemp = Number.NaN;
let _lastWeatherHumidity = Number.NaN;
let _lastWeatherPrecip = Number.NaN;
let _lastWeatherCloud = Number.NaN;
let _lastWeatherWind = Number.NaN;
let _lastWeatherWmo = Number.NaN;
let _lastWeatherLoc = '';
let _lastWeatherLabel = '';
let _lastWeatherFallback = false;
let _lastWeatherUpdatedAt = '';
let _lastWeatherFx: Readonly<WeatherSceneEffects> | null = null;

/**
 * Modulates the time-of-day AtmosphereState according to real-time or selected weather,
 * adjusting directional sunlight intensity, window sky tint, interior fog, and rain/mist particle budgets.
 */
export function applyWeatherToAtmosphere(
  base: Readonly<AtmosphereState>,
  report: LiveWeatherReport | null,
): Readonly<WeatherSceneEffects> {
  const cond: WeatherCondition | null = report ? report.condition : null;
  const tempC = report && Number.isFinite(report.temperatureC) ? report.temperatureC : 24;
  const humidity = report && !Number.isNaN(report.humidity) ? clamp(report.humidity, 0, 100) : 65;
  const precipMm =
    report && Number.isFinite(report.precipitationMm)
      ? Math.max(0, report.precipitationMm)
      : report?.precipitationMm === Number.POSITIVE_INFINITY
        ? 100
        : 0;
  const cloudCover =
    report && !Number.isNaN(report.cloudCover) ? clamp(report.cloudCover, 0, 100) : 0;
  const windKmh =
    report && Number.isFinite(report.windSpeedKmh)
      ? Math.max(0, report.windSpeedKmh)
      : report?.windSpeedKmh === Number.POSITIVE_INFINITY
        ? 35
        : 0;
  const wmoCode = report && !Number.isNaN(report.wmoCode) ? clamp(report.wmoCode, 0, 99) : 0;
  const locName = report?.locationName || 'Jakarta';
  const labelId = report ? report.labelId : WEATHER_LABELS_ID.clear;
  const isFallback = report ? Boolean(report.isFallback) : false;
  const updatedAt = report ? (report.updatedAt ?? '') : '';

  if (
    _lastWeatherFx !== null &&
    _lastWeatherBase === base &&
    _lastWeatherCond === cond &&
    _lastWeatherTemp === tempC &&
    _lastWeatherHumidity === humidity &&
    _lastWeatherPrecip === precipMm &&
    _lastWeatherCloud === cloudCover &&
    _lastWeatherWind === windKmh &&
    _lastWeatherWmo === wmoCode &&
    _lastWeatherLoc === locName &&
    _lastWeatherLabel === labelId &&
    _lastWeatherFallback === isFallback &&
    _lastWeatherUpdatedAt === updatedAt
  ) {
    return _lastWeatherFx;
  }

  let result: Readonly<WeatherSceneEffects>;

  if (!report || cond === 'clear') {
    const safeBase = Object.isFrozen(base) ? base : Object.freeze({ ...base });
    result = Object.freeze({
      atmosphere: safeBase,
      rainIntensity: 0,
      mistIntensity: safeBase.presetMatch === 'subuh' ? 0.12 : 0,
      windLeanRad: 0.08,
      canLightningFlash: false,
      conditionLabel: labelId,
    });
  } else {
    const windNorm = clamp(windKmh / 35, 0, 1);

    let sunMult = 1.0;
    let beamMult = 1.0;
    let glowMult = 1.0;
    let hemiMult = 1.0;
    let fogBoost = 0;
    let exposureDelta = 0;
    let coolTintMix = 0;
    let rainIntensity = 0;
    let mistIntensity = 0;
    let vignetteBoost = 0;

    if (cond === 'cloudy') {
      sunMult = 0.62;
      beamMult = 0.48;
      glowMult = 0.84;
      hemiMult = 0.92;
      fogBoost = 0.006;
      exposureDelta = -0.04;
      coolTintMix = 0.34;
      mistIntensity = 0.18;
      vignetteBoost = 0.04;
    } else if (cond === 'mist') {
      sunMult = 0.54;
      beamMult = 0.68; // Mist scatters window shafts softly
      glowMult = 0.88;
      hemiMult = 0.95;
      fogBoost = 0.022;
      exposureDelta = -0.03;
      coolTintMix = 0.48;
      mistIntensity = 0.86;
      rainIntensity = 0;
      vignetteBoost = 0.06;
    } else if (cond === 'rain') {
      sunMult = 0.38;
      beamMult = 0.32;
      glowMult = 0.76;
      hemiMult = 0.84;
      fogBoost = 0.016;
      exposureDelta = -0.07;
      coolTintMix = 0.62;
      rainIntensity = clamp(0.68 + precipMm * 0.06, 0.65, 0.92);
      mistIntensity = 0.45;
      vignetteBoost = 0.08;
    } else if (cond === 'storm') {
      sunMult = 0.24;
      beamMult = 0.22;
      glowMult = 0.64;
      hemiMult = 0.72;
      fogBoost = 0.024;
      exposureDelta = -0.11;
      coolTintMix = 0.76;
      rainIntensity = 1.0;
      mistIntensity = 0.62;
      vignetteBoost = 0.12;
    }

    const overcastTint = base.presetMatch === 'subuh' ? '#2c549e' : '#5e789c';
    const mistFogTint = base.presetMatch === 'subuh' ? '#081124' : '#161d29';

    const modulated: Readonly<AtmosphereState> = Object.freeze({
      ...base,
      phaseSubtitle: `${labelId} (${Math.round(tempC)}°C · ${locName}) · ${base.phaseSubtitle}`,
      windowGlowHex: lerpHexColor(base.windowGlowHex, overcastTint, coolTintMix),
      windowGlowIntensity: base.windowGlowIntensity * glowMult,
      sunBeamHex: lerpHexColor(base.sunBeamHex, overcastTint, coolTintMix * 0.85),
      sunBeamOpacity: base.sunBeamOpacity * beamMult,
      directionalHex: lerpHexColor(base.directionalHex, overcastTint, coolTintMix * 0.8),
      directionalIntensity: base.directionalIntensity * sunMult,
      hemiSkyHex: lerpHexColor(base.hemiSkyHex, overcastTint, coolTintMix * 0.65),
      hemiIntensity: base.hemiIntensity * hemiMult,
      fogHex: lerpHexColor(base.fogHex, mistFogTint, coolTintMix * 0.7),
      fogDensity: clamp(base.fogDensity + fogBoost, 0.012, 0.085),
      exposure: clamp(base.exposure + exposureDelta, 0.75, 1.2),
      dustOpacity: base.dustOpacity * (cond === 'mist' ? 0.9 : 0.45),
      recommendedVignette: clamp(base.recommendedVignette + vignetteBoost, 0, 0.96),
    });

    result = Object.freeze({
      atmosphere: modulated,
      rainIntensity,
      mistIntensity,
      windLeanRad: 0.09 + windNorm * 0.24,
      canLightningFlash: cond === 'storm',
      conditionLabel: labelId,
    });
  }

  _lastWeatherBase = base;
  _lastWeatherCond = cond;
  _lastWeatherTemp = tempC;
  _lastWeatherHumidity = humidity;
  _lastWeatherPrecip = precipMm;
  _lastWeatherCloud = cloudCover;
  _lastWeatherWind = windKmh;
  _lastWeatherWmo = wmoCode;
  _lastWeatherLoc = locName;
  _lastWeatherLabel = labelId;
  _lastWeatherFallback = isFallback;
  _lastWeatherUpdatedAt = updatedAt;
  _lastWeatherFx = result;
  return result;
}

// --- OPTIFINE + OUTLAST HANDYCAM SMOOTH ZOOM MODEL ---

export const BASE_CAMERA_FOV = 62;
export const MIN_ZOOM_MULT = 1.0;
export const MAX_ZOOM_MULT = 5.2;
export const DEFAULT_HOLD_ZOOM_MULT = 3.0;

export interface HandycamZoomSnapshot {
  zoomMultiplier: number; // 1.0 .. 5.2
  fovDeg: number; // 62 .. ~11.9
  focalLengthMm: number; // 24mm .. 125mm equivalent
  lookSensitivityScale: number; // proportional FOV sensitivity like OptiFine
  swayAmplitudeRad: number; // Outlast handheld organic breathing amplitude
  extraVignette: number; // subtle optical telephoto corner darkening
  isZoomedIn: boolean;
}

let _lastZoomKey = Number.NaN;
let _lastZoomSnapshot: Readonly<HandycamZoomSnapshot> | null = null;

/**
 * Pure calculation converting an optical zoom multiplier (1.0x - 5.2x) into
 * physically accurate rectilinear camera FOV, 35mm focal length equivalent,
 * OptiFine proportional mouse sensitivity, and Outlast handheld breathing sway.
 */
export function computeZoomSnapshot(rawZoomMultiplier: number): Readonly<HandycamZoomSnapshot> {
  const safeRaw = Number.isNaN(rawZoomMultiplier) ? MIN_ZOOM_MULT : rawZoomMultiplier;
  const clamped = clamp(safeRaw, MIN_ZOOM_MULT, MAX_ZOOM_MULT);
  const cacheKey = Math.round(clamped * 10000);
  if (cacheKey === _lastZoomKey && _lastZoomSnapshot !== null) {
    return _lastZoomSnapshot;
  }
  // Compute strictly from the quantized scalar so discrete thresholds have zero call-order hysteresis
  const z = cacheKey / 10000;

  // True optical zoom formula: tan(fov/2) = tan(baseFov/2) / zoom
  const baseHalfRad = (BASE_CAMERA_FOV * Math.PI) / 360;
  const zoomedHalfRad = Math.atan(Math.tan(baseHalfRad) / z);
  const fovDeg = (zoomedHalfRad * 360) / Math.PI;

  const focalLengthMm = Math.round(24 * z);
  const lookSensitivityScale = clamp(fovDeg / BASE_CAMERA_FOV, 0.14, 1.0);

  const zoomProgress = (z - MIN_ZOOM_MULT) / (MAX_ZOOM_MULT - MIN_ZOOM_MULT);
  // Outlast camcorder feel: subtle organic breathing at 1x, slightly amplified angularly in hand when telephoto
  const swayAmplitudeRad = 0.0014 + zoomProgress * 0.0038;
  const extraVignette = zoomProgress * 0.11;

  const snapshot: Readonly<HandycamZoomSnapshot> = Object.freeze({
    zoomMultiplier: Number(z.toFixed(2)),
    fovDeg,
    focalLengthMm,
    lookSensitivityScale,
    swayAmplitudeRad,
    extraVignette,
    isZoomedIn: z > 1.04,
  });

  _lastZoomKey = cacheKey;
  _lastZoomSnapshot = snapshot;
  return snapshot;
}
