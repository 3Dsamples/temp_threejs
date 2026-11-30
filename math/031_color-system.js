// file number : 031
// full path name : math/031_color-system.js
// description : Ultra-high-performance SOA color system with linear/sRGB/P3/Rec2020/ACEScg/XYZ/OKLab/Lab/HSV/HSL conversions, pooled LUTs, palettes, gradients, 3D LUT grading, tone mapping, procedural color animation, PBR/anime/semi-realistic material parameter generation, shader-ready attribute streaming, chunked non-blocking updates, async yielding, zero-GC typed-array pipelines, and duck-typed three.js r185 interop without Vite, Vue, client bundlers, static-server requirements, or CDN blocking requests.
// best for : 3d graphics with 1M+ particles, instanced meshes, skinned meshes, volumetric materials, procedural worlds, living dynamic color layers, context-aware shader/material routing, Android 64-bit real-time simulation, seamless small-to-galactic color fidelity, and perfect blends between extremely realistic PBR shaders/materials, anime flat shading, semi-realistic shading, and full physical material parameter sets.
// license : MIT

import * as vec2 from "./math/002_vec2.js";
import * as vec3 from "./math/003_vec3.js";
import * as vec4 from "./math/004_vec4.js";
import * as mat2 from "./math/005_mat2.js";
import * as mat3 from "./math/006_mat3.js";
import * as mat4 from "./math/007_mat4.js";
import * as quat from "./math/008_quat.js";
import * as quat2 from "./math/009_quat2.js";
import * as doubleMath from "./math/012_double.js";
import * as simplex from "./math/013_simplex-noise.js";
import * as utils from "./math/014_utils.js";

const G = typeof globalThis !== "undefined" ? globalThis : {};

const NOW =
  G.performance && typeof G.performance.now === "function"
    ? function nowPerf() { return G.performance.now(); }
    : function nowDate() { return Date.now(); };

const SET_TIMEOUT =
  typeof G.setTimeout === "function"
    ? G.setTimeout
    : function fallbackTimeout(fn) { fn(); };

const PI = Math.PI;
const TAU = PI * 2;
const EPS = 1e-12;

const COLOR_SPACE = Object.freeze({
  WORKING: 0,
  LINEAR_SRGB: 0,
  SRGB: 1,
  REC709: 2,
  DISPLAY_P3: 3,
  REC2020: 4,
  ACESCG: 5,
  XYZ_D65: 6,
  OKLAB: 7,
  LAB_D65: 8,
  HSV: 9,
  HSL: 10
});

const MATERIAL_STYLE = Object.freeze({
  PBR_REALISTIC: 0,
  ANIME_FLAT: 1,
  SEMI_REALISTIC: 2,
  FULL_PBR: 3,
  CUSTOM: 4
});

const TONE_MAPPER = Object.freeze({
  NONE: 0,
  LINEAR: 1,
  REINHARD: 2,
  REINHARD_JUSTIFIED: 3,
  FILMIC: 4,
  ACES_FILMIC: 5,
  AGX: 6,
  NEUTRAL: 7,
  UNCHARTED2: 8
});

const INTERPOLATION = Object.freeze({
  STEP: 0,
  LINEAR: 1,
  SMOOTHSTEP: 2,
  SMOTHERSTEP: 3,
  CATMULL_ROM: 4
});

const BLEND_MODE = Object.freeze({
  NORMAL: 0,
  ADD: 1,
  MULTIPLY: 2,
  SCREEN: 3,
  OVERLAY: 4,
  DARKEN: 5,
  LIGHTEN: 6,
  COLOR_DODGE: 7,
  COLOR_BURN: 8,
  HARD_LIGHT: 9,
  SOFT_LIGHT: 10,
  DIFFERENCE: 11,
  EXCLUSION: 12
});

const FLAGS = Object.freeze({
  ALIVE: 1,
  ENABLED: 2,
  PAUSED: 4,
  ANIMATE_HUE: 8,
  PULSE: 16,
  RESOURCE: 32,
  NOISE: 64,
  DIRTY: 128
});

const ANIM_PHASE = 0;
const ANIM_SPEED = 1;
const ANIM_PULSE_AMPLITUDE = 2;
const ANIM_PULSE_FREQUENCY = 3;
const ANIM_RESOURCE_TIME = 4;
const ANIM_RESOURCE_SPEED = 5;
const ANIM_RESOURCE_ID = 6;
const ANIM_NOISE_SEED = 7;
const ANIM_NOISE_AMPLITUDE = 8;
const ANIM_NOISE_FREQUENCY = 9;
const ANIM_RESOURCE_TYPE = 10;
const ANIM_STRIDE = 11;

const RESOURCE_TYPE_GRADIENT = 0;
const RESOURCE_TYPE_PALETTE = 1;

function _isFiniteNumber(v) {
  return typeof v === "number" && v === v && v !== Infinity && v !== -Infinity;
}

function safeNumber(v, fallback) {
  return _isFiniteNumber(v) ? v : fallback;
}

function _pick(mod, name, fallback) {
  return mod && typeof mod[name] === "function" ? mod[name] : fallback;
}

function _clampRaw(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

function _lerpRaw(a, b, t) {
  return a + (b - a) * t;
}

function _smoothstepRaw(t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

function _smootherstepRaw(t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function _moduloRaw(v, m) {
  if (!(m > 0)) {
    return 0;
  }

  const r = v % m;
  return r < 0 ? r + m : r;
}

const clamp = _pick(utils, "clamp", _clampRaw);
const lerp = _pick(utils, "lerp", _lerpRaw);
const smoothstep = _pick(utils, "smoothstep", _smoothstepRaw);
const smootherstep = _pick(utils, "smootherstep", _smootherstepRaw);
const modulo = _pick(utils, "modulo", _moduloRaw);

function _isTypedArray(v) {
  return v && typeof v === "object" && v.BYTES_PER_ELEMENT > 0;
}

function _yieldFrame() {
  if (G.scheduler && typeof G.scheduler.yield === "function") {
    return G.scheduler.yield();
  }

  if (G.scheduler && typeof G.scheduler.postTask === "function") {
    return G.scheduler.postTask(function emptyTask() {}, { priority: "background" });
  }

  return new Promise(function resumeAfterYield(resolve) {
    SET_TIMEOUT(resolve, 0);
  });
}

function _resizeFloat(src, newLength, ArrayType) {
  const dst = new ArrayType(newLength);

  if (src) {
    dst.set(src);
  }

  return dst;
}

function _resizeUint8(src, newLength) {
  const dst = new Uint8Array(newLength);

  if (src) {
    dst.set(src);
  }

  return dst;
}

function _resizeInt32(src, newLength, fillValue, oldLength) {
  const dst = new Int32Array(newLength);

  if (src) {
    dst.set(src);
  }

  if (fillValue !== undefined && oldLength < newLength) {
    dst.fill(fillValue, oldLength);
  }

  return dst;
}

function _resizeUint32(src, newLength, oldLength) {
  const dst = new Uint32Array(newLength);

  if (src) {
    dst.set(src);
  }

  if (oldLength < newLength) {
    dst.fill(0, oldLength);
  }

  return dst;
}

function detectMobileBudget() {
  let deviceMemory = 4;
  let cores = 4;

  if (G.navigator) {
    deviceMemory = safeNumber(G.navigator.deviceMemory, 4);
    cores = safeNumber(G.navigator.hardwareConcurrency, 4);
  }

  const lowMemory = deviceMemory <= 2;
  const lowCores = cores <= 2;

  return {
    chunkSize: lowMemory || lowCores ? 4096 : 16384,
    budgetMs: lowMemory || lowCores ? 3 : 6,
    lutSamples: lowMemory || lowCores ? 2048 : 4096
  };
}

function makeSeededRandom(seed) {
  let s = (safeNumber(seed, 1) >>> 0) || 1;

  return function seededRandom() {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3i(x, y, z) {
  let h = Math.imul(x | 0, 0x27d4eb2d);
  h ^= Math.imul(y | 0, 0x165667b1);
  h ^= Math.imul(z | 0, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function fallbackValueNoise3D(x, y, z) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);

  const xf = x - xi;
  const yf = y - yi;
  const zf = z - zi;

  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);

  const c000 = hash3i(xi, yi, zi);
  const c100 = hash3i(xi + 1, yi, zi);
  const c010 = hash3i(xi, yi + 1, zi);
  const c110 = hash3i(xi + 1, yi + 1, zi);
  const c001 = hash3i(xi, yi, zi + 1);
  const c101 = hash3i(xi + 1, yi, zi + 1);
  const c011 = hash3i(xi, yi + 1, zi + 1);
  const c111 = hash3i(xi + 1, yi + 1, zi + 1);

  const x00 = c000 + (c100 - c000) * u;
  const x10 = c010 + (c110 - c010) * u;
  const x01 = c001 + (c101 - c001) * u;
  const x11 = c011 + (c111 - c011) * u;

  const y0 = x00 + (x10 - x00) * v;
  const y1 = x01 + (x11 - x01) * v;

  return (y0 + (y1 - y0) * w) * 2 - 1;
}

function resolveNoise3D(customNoise) {
  if (typeof customNoise === "function") {
    return customNoise;
  }

  if (simplex) {
    if (typeof simplex.createNoise3D === "function") {
      try {
        return simplex.createNoise3D(makeSeededRandom(1));
      } catch (_error) {
        try {
          return simplex.createNoise3D();
        } catch (_innerError) {
          /* fall through */
        }
      }
    }

    if (typeof simplex.noise3D === "function") {
      return simplex.noise3D;
    }
  }

  if (vec3 && typeof vec3.gradientNoise3D === "function") {
    return function vec3GradientNoise(x, y, z) {
      return vec3.gradientNoise3D(x, y, z);
    };
  }

  if (vec3 && typeof vec3.valueNoise3D === "function") {
    return function vec3ValueNoise(x, y, z) {
      return vec3.valueNoise3D(x, y, z);
    };
  }

  if (vec2 && typeof vec2.gradientNoise2D === "function") {
    return function vec2DerivedNoise(x, y, z) {
      return vec2.gradientNoise2D(x + z * 0.37, y - z * 0.21);
    };
  }

  return fallbackValueNoise3D;
}

const SRGB_LUT_SIZE = 4096;
const SRGB_TO_LINEAR_LUT = new Float32Array(SRGB_LUT_SIZE + 1);
const LINEAR_TO_SRGB_LUT = new Float32Array(SRGB_LUT_SIZE + 1);

function srgbToLinearExact(v) {
  v = safeNumber(v, 0);

  if (v <= 0) {
    return 0;
  }

  if (v <= 0.04045) {
    return v / 12.92;
  }

  return Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgbExact(v) {
  v = safeNumber(v, 0);

  if (v <= 0) {
    return 0;
  }

  if (v >= 1) {
    return 1;
  }

  if (v <= 0.0031308) {
    return v * 12.92;
  }

  return 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

(function buildSrgbLuts() {
  for (let i = 0; i <= SRGB_LUT_SIZE; ++i) {
    const x = i / SRGB_LUT_SIZE;
    SRGB_TO_LINEAR_LUT[i] = srgbToLinearExact(x);
    LINEAR_TO_SRGB_LUT[i] = linearToSrgbExact(x);
  }
})();

function _lutSample(lut, x) {
  if (!_isFiniteNumber(x) || x <= 0) {
    return lut[0];
  }

  if (x >= 1) {
    return lut[SRGB_LUT_SIZE];
  }

  const scaled = x * SRGB_LUT_SIZE;
  const i = scaled | 0;
  const f = scaled - i;
  const a = lut[i];
  const b = lut[i + 1];
  return a + (b - a) * f;
}

function srgbToLinearFast(v) {
  return _lutSample(SRGB_TO_LINEAR_LUT, safeNumber(v, 0));
}

function linearToSrgbFast(v) {
  return _lutSample(LINEAR_TO_SRGB_LUT, safeNumber(v, 0));
}

function mat3Invert(m, out) {
  const a = m[0];
  const b = m[1];
  const c = m[2];
  const d = m[3];
  const e = m[4];
  const f = m[5];
  const g = m[6];
  const h = m[7];
  const i = m[8];

  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;

  let det = a * A + b * B + c * C;

  if (det > -EPS && det < EPS) {
    out[0] = 1;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    out[4] = 1;
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
    out[8] = 1;
    return out;
  }

  det = 1 / det;

  out[0] = A * det;
  out[1] = (c * h - b * i) * det;
  out[2] = (b * f - c * e) * det;
  out[3] = B * det;
  out[4] = (a * i - c * g) * det;
  out[5] = (c * d - a * f) * det;
  out[6] = C * det;
  out[7] = (b * g - a * h) * det;
  out[8] = (a * e - b * d) * det;

  return out;
}

const XYZ_TO_SRGB = new Float64Array([
  3.2404542, -1.5371385, -0.4985314,
  -0.9692660, 1.8760108, 0.0415560,
  0.0556434, -0.2040259, 1.0572252
]);

const SRGB_TO_XYZ = new Float64Array(9);
mat3Invert(XYZ_TO_SRGB, SRGB_TO_XYZ);

const XYZ_TO_DISPLAY_P3 = new Float64Array([
  2.4934969, -0.9313836, -0.4027108,
  -0.8294890, 1.7626641, 0.0236247,
  0.0358458, -0.0761724, 0.9568845
]);

const DISPLAY_P3_TO_XYZ = new Float64Array(9);
mat3Invert(XYZ_TO_DISPLAY_P3, DISPLAY_P3_TO_XYZ);

const XYZ_TO_REC2020 = new Float64Array([
  1.7166512, -0.3556708, -0.2533663,
  -0.6666844, 1.6664554, -0.0171874,
  0.0176708, -0.0479849, 1.0587751
]);

const REC2020_TO_XYZ = new Float64Array(9);
mat3Invert(XYZ_TO_REC2020, REC2020_TO_XYZ);

const ACESCG_TO_XYZ = new Float64Array([
  0.6131315, 0.3395380, 0.0473305,
  0.3389370, 0.6392040, 0.0218590,
  0.0203920, 0.0545280, 0.9255800
]);

const XYZ_TO_ACESCG = new Float64Array(9);
mat3Invert(ACESCG_TO_XYZ, XYZ_TO_ACESCG);

const D65_WHITE = new Float64Array([0.95047, 1.0, 1.08883]);

function _labF(t) {
  return t > 0.008856451679035631 ? Math.cbrt(t) : 7.787037037037037 * t + 16 / 116;
}

function _labFInv(t) {
  const t3 = t * t * t;
  return t3 > 0.008856451679035631 ? t3 : (t - 16 / 116) / 7.787037037037037;
}

function linearSrgbToXyz(r, g, b, out, off) {
  out[off] = SRGB_TO_XYZ[0] * r + SRGB_TO_XYZ[1] * g + SRGB_TO_XYZ[2] * b;
  out[off + 1] = SRGB_TO_XYZ[3] * r + SRGB_TO_XYZ[4] * g + SRGB_TO_XYZ[5] * b;
  out[off + 2] = SRGB_TO_XYZ[6] * r + SRGB_TO_XYZ[7] * g + SRGB_TO_XYZ[8] * b;
}

function xyzToLinearSrgb(x, y, z, out, off) {
  out[off] = XYZ_TO_SRGB[0] * x + XYZ_TO_SRGB[1] * y + XYZ_TO_SRGB[2] * z;
  out[off + 1] = XYZ_TO_SRGB[3] * x + XYZ_TO_SRGB[4] * y + XYZ_TO_SRGB[5] * z;
  out[off + 2] = XYZ_TO_SRGB[6] * x + XYZ_TO_SRGB[7] * y + XYZ_TO_SRGB[8] * z;
}

function xyzToLab(x, y, z, out, off) {
  const fx = _labF(x / D65_WHITE[0]);
  const fy = _labF(y / D65_WHITE[1]);
  const fz = _labF(z / D65_WHITE[2]);

  out[off] = 116 * fy - 16;
  out[off + 1] = 500 * (fx - fy);
  out[off + 2] = 200 * (fy - fz);
}

function labToXyz(l, a, b, out, off) {
  const fy = (l + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  out[off] = D65_WHITE[0] * _labFInv(fx);
  out[off + 1] = D65_WHITE[1] * _labFInv(fy);
  out[off + 2] = D65_WHITE[2] * _labFInv(fz);
}

function linearSrgbToOklab(r, g, b, out, off) {
  const l = 0.4139137356051358 * r + 0.3810006593398961 * g + 0.1494038817314204 * b;
  const m = 0.4639565310868044 * r + 0.3641585364241376 * g + 0.1684595921306449 * b;
  const s = 0.0622082549492339 * r + 0.3341083325381992 * g + 0.4042825106559333 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  out[off] = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  out[off + 1] = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  out[off + 2] = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
}

function oklabToLinearSrgb(L, a, b, out, off) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  out[off] = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  out[off + 1] = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  out[off + 2] = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
}

function rgbToHsv(r, g, b, out, off) {
  const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
  const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
  const delta = max - min;

  let h = 0;

  if (delta > EPS) {
    if (max === r) {
      h = ((g - b) / delta) % 6;
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }

    h *= 60;

    if (h < 0) {
      h += 360;
    }
  }

  out[off] = h / 360;
  out[off + 1] = max <= EPS ? 0 : delta / max;
  out[off + 2] = max;
}

function hsvToRgb(h, s, v, out, off) {
  h = modulo(safeNumber(h, 0), 1) * 6;
  s = clamp(safeNumber(s, 0), 0, 1);
  v = clamp(safeNumber(v, 0), 1);

  const i = Math.floor(h);
  const f = h - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));

  switch (i % 6) {
    case 0:
      out[off] = v;
      out[off + 1] = t;
      out[off + 2] = p;
      break;
    case 1:
      out[off] = q;
      out[off + 1] = v;
      out[off + 2] = p;
      break;
    case 2:
      out[off] = p;
      out[off + 1] = v;
      out[off + 2] = t;
      break;
    case 3:
      out[off] = p;
      out[off + 1] = q;
      out[off + 2] = v;
      break;
    case 4:
      out[off] = t;
      out[off + 1] = p;
      out[off + 2] = v;
      break;
    default:
      out[off] = v;
      out[off + 1] = p;
      out[off + 2] = q;
      break;
  }
}

function rgbToHsl(r, g, b, out, off) {
  const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
  const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
  const delta = max - min;
  const l = (max + min) * 0.5;

  let h = 0;
  let s = 0;

  if (delta > EPS) {
    s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);

    if (max === r) {
      h = ((g - b) / delta + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
      h = ((b - r) / delta + 2) * 60;
    } else {
      h = ((r - g) / delta + 4) * 60;
    }
  }

  out[off] = h / 360;
  out[off + 1] = s;
  out[off + 2] = l;
}

function _hueToRgb(p, q, t) {
  if (t < 0) {
    t += 1;
  }

  if (t > 1) {
    t -= 1;
  }

  if (t < 1 / 6) {
    return p + (q - p) * 6 * t;
  }

  if (t < 1 / 2) {
    return q;
  }

  if (t < 2 / 3) {
    return p + (q - p) * (2 / 3 - t) * 6;
  }

  return p;
}

function hslToRgb(h, s, l, out, off) {
  h = modulo(safeNumber(h, 0), 1);
  s = clamp(safeNumber(s, 0), 0, 1);
  l = clamp(safeNumber(l, 0), 1);

  if (s <= EPS) {
    out[off] = l;
    out[off + 1] = l;
    out[off + 2] = l;
    return;
  }

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;

  out[off] = _hueToRgb(p, q, h + 1 / 3);
  out[off + 1] = _hueToRgb(p, q, h);
  out[off + 2] = _hueToRgb(p, q, h - 1 / 3);
}

function convertToWorkingLinear(space, r, g, b, out, off) {
  r = safeNumber(r, 0);
  g = safeNumber(g, 0);
  b = safeNumber(b, 0);

  switch (space | 0) {
    case COLOR_SPACE.SRGB:
    case COLOR_SPACE.REC709:
      out[off] = srgbToLinearFast(r);
      out[off + 1] = srgbToLinearFast(g);
      out[off + 2] = srgbToLinearFast(b);
      break;

    case COLOR_SPACE.DISPLAY_P3: {
      const x = DISPLAY_P3_TO_XYZ[0] * r + DISPLAY_P3_TO_XYZ[1] * g + DISPLAY_P3_TO_XYZ[2] * b;
      const y = DISPLAY_P3_TO_XYZ[3] * r + DISPLAY_P3_TO_XYZ[4] * g + DISPLAY_P3_TO_XYZ[5] * b;
      const z = DISPLAY_P3_TO_XYZ[6] * r + DISPLAY_P3_TO_XYZ[7] * g + DISPLAY_P3_TO_XYZ[8] * b;

      out[off] = XYZ_TO_SRGB[0] * x + XYZ_TO_SRGB[1] * y + XYZ_TO_SRGB[2] * z;
      out[off + 1] = XYZ_TO_SRGB[3] * x + XYZ_TO_SRGB[4] * y + XYZ_TO_SRGB[5] * z;
      out[off + 2] = XYZ_TO_SRGB[6] * x + XYZ_TO_SRGB[7] * y + XYZ_TO_SRGB[8] * z;
      break;
    }

    case COLOR_SPACE.REC2020: {
      const x = REC2020_TO_XYZ[0] * r + REC2020_TO_XYZ[1] * g + REC2020_TO_XYZ[2] * b;
      const y = REC2020_TO_XYZ[3] * r + REC2020_TO_XYZ[4] * g + REC2020_TO_XYZ[5] * b;
      const z = REC2020_TO_XYZ[6] * r + REC2020_TO_XYZ[7] * g + REC2020_TO_XYZ[8] * b;

      out[off] = XYZ_TO_SRGB[0] * x + XYZ_TO_SRGB[1] * y + XYZ_TO_SRGB[2] * z;
      out[off + 1] = XYZ_TO_SRGB[3] * x + XYZ_TO_SRGB[4] * y + XYZ_TO_SRGB[5] * z;
      out[off + 2] = XYZ_TO_SRGB[6] * x + XYZ_TO_SRGB[7] * y + XYZ_TO_SRGB[8] * z;
      break;
    }

    case COLOR_SPACE.ACESCG: {
      const x = ACESCG_TO_XYZ[0] * r + ACESCG_TO_XYZ[1] * g + ACESCG_TO_XYZ[2] * b;
      const y = ACESCG_TO_XYZ[3] * r + ACESCG_TO_XYZ[4] * g + ACESCG_TO_XYZ[5] * b;
      const z = ACESCG_TO_XYZ[6] * r + ACESCG_TO_XYZ[7] * g + ACESCG_TO_XYZ[8] * b;

      out[off] = XYZ_TO_SRGB[0] * x + XYZ_TO_SRGB[1] * y + XYZ_TO_SRGB[2] * z;
      out[off + 1] = XYZ_TO_SRGB[3] * x + XYZ_TO_SRGB[4] * y + XYZ_TO_SRGB[5] * z;
      out[off + 2] = XYZ_TO_SRGB[6] * x + XYZ_TO_SRGB[7] * y + XYZ_TO_SRGB[8] * z;
      break;
    }

    case COLOR_SPACE.XYZ_D65:
      out[off] = XYZ_TO_SRGB[0] * r + XYZ_TO_SRGB[1] * g + XYZ_TO_SRGB[2] * b;
      out[off + 1] = XYZ_TO_SRGB[3] * r + XYZ_TO_SRGB[4] * g + XYZ_TO_SRGB[5] * b;
      out[off + 2] = XYZ_TO_SRGB[6] * r + XYZ_TO_SRGB[7] * g + XYZ_TO_SRGB[8] * b;
      break;

    case COLOR_SPACE.OKLAB:
      oklabToLinearSrgb(r, g, b, out, off);
      break;

    case COLOR_SPACE.LAB_D65: {
      labToXyz(r, g, b, out, off);

      const x = out[off];
      const y = out[off + 1];
      const z = out[off + 2];

      out[off] = XYZ_TO_SRGB[0] * x + XYZ_TO_SRGB[1] * y + XYZ_TO_SRGB[2] * z;
      out[off + 1] = XYZ_TO_SRGB[3] * x + XYZ_TO_SRGB[4] * y + XYZ_TO_SRGB[5] * z;
      out[off + 2] = XYZ_TO_SRGB[6] * x + XYZ_TO_SRGB[7] * y + XYZ_TO_SRGB[8] * z;
      break;
    }

    case COLOR_SPACE.HSV: {
      hsvToRgb(r, g, b, out, off);
      out[off] = srgbToLinearFast(out[off]);
      out[off + 1] = srgbToLinearFast(out[off + 1]);
      out[off + 2] = srgbToLinearFast(out[off + 2]);
      break;
    }

    case COLOR_SPACE.HSL: {
      hslToRgb(r, g, b, out, off);
      out[off] = srgbToLinearFast(out[off]);
      out[off + 1] = srgbToLinearFast(out[off + 1]);
      out[off + 2] = srgbToLinearFast(out[off + 2]);
      break;
    }

    case COLOR_SPACE.LINEAR_SRGB:
    default:
      out[off] = r;
      out[off + 1] = g;
      out[off + 2] = b;
      break;
  }

  if (!_isFiniteNumber(out[off])) {
    out[off] = 0;
  }

  if (!_isFiniteNumber(out[off + 1])) {
    out[off + 1] = 0;
  }

  if (!_isFiniteNumber(out[off + 2])) {
    out[off + 2] = 0;
  }
}

function convertFromWorkingLinear(space, r, g, b, out, off) {
  r = safeNumber(r, 0);
  g = safeNumber(g, 0);
  b = safeNumber(b, 0);

  switch (space | 0) {
    case COLOR_SPACE.SRGB:
    case COLOR_SPACE.REC709:
      out[off] = linearToSrgbFast(r);
      out[off + 1] = linearToSrgbFast(g);
      out[off + 2] = linearToSrgbFast(b);
      break;

    case COLOR_SPACE.DISPLAY_P3: {
      linearSrgbToXyz(r, g, b, out, off);

      const x = out[off];
      const y = out[off + 1];
      const z = out[off + 2];

      out[off] = XYZ_TO_DISPLAY_P3[0] * x + XYZ_TO_DISPLAY_P3[1] * y + XYZ_TO_DISPLAY_P3[2] * z;
      out[off + 1] = XYZ_TO_DISPLAY_P3[3] * x + XYZ_TO_DISPLAY_P3[4] * y + XYZ_TO_DISPLAY_P3[5] * z;
      out[off + 2] = XYZ_TO_DISPLAY_P3[6] * x + XYZ_TO_DISPLAY_P3[7] * y + XYZ_TO_DISPLAY_P3[8] * z;
      break;
    }

    case COLOR_SPACE.REC2020: {
      linearSrgbToXyz(r, g, b, out, off);

      const x = out[off];
      const y = out[off + 1];
      const z = out[off + 2];

      out[off] = XYZ_TO_REC2020[0] * x + XYZ_TO_REC2020[1] * y + XYZ_TO_REC2020[2] * z;
      out[off + 1] = XYZ_TO_REC2020[3] * x + XYZ_TO_REC2020[4] * y + XYZ_TO_REC2020[5] * z;
      out[off + 2] = XYZ_TO_REC2020[6] * x + XYZ_TO_REC2020[7] * y + XYZ_TO_REC2020[8] * z;
      break;
    }

    case COLOR_SPACE.ACESCG: {
      linearSrgbToXyz(r, g, b, out, off);

      const x = out[off];
      const y = out[off + 1];
      const z = out[off + 2];

      out[off] = XYZ_TO_ACESCG[0] * x + XYZ_TO_ACESCG[1] * y + XYZ_TO_ACESCG[2] * z;
      out[off + 1] = XYZ_TO_ACESCG[3] * x + XYZ_TO_ACESCG[4] * y + XYZ_TO_ACESCG[5] * z;
      out[off + 2] = XYZ_TO_ACESCG[6] * x + XYZ_TO_ACESCG[7] * y + XYZ_TO_ACESCG[8] * z;
      break;
    }

    case COLOR_SPACE.XYZ_D65:
      linearSrgbToXyz(r, g, b, out, off);
      break;

    case COLOR_SPACE.OKLAB:
      linearSrgbToOklab(r, g, b, out, off);
      break;

    case COLOR_SPACE.LAB_D65: {
      linearSrgbToXyz(r, g, b, out, off);
      const x = out[off];
      const y = out[off + 1];
      const z = out[off + 2];
      xyzToLab(x, y, z, out, off);
      break;
    }

    case COLOR_SPACE.HSV: {
      const sr = linearToSrgbFast(r);
      const sg = linearToSrgbFast(g);
      const sb = linearToSrgbFast(b);
      rgbToHsv(sr, sg, sb, out, off);
      break;
    }

    case COLOR_SPACE.HSL: {
      const sr = linearToSrgbFast(r);
      const sg = linearToSrgbFast(g);
      const sb = linearToSrgbFast(b);
      rgbToHsl(sr, sg, sb, out, off);
      break;
    }

    case COLOR_SPACE.LINEAR_SRGB:
    default:
      out[off] = r;
      out[off + 1] = g;
      out[off + 2] = b;
      break;
  }
}

function _acesPolynomial(x) {
  if (x <= 0) {
    return 0;
  }

  const a = x * (x + 0.0245786) - 0.000090537;
  const b = x * (0.983729 * x + 0.432951) + 0.238081;
  return clamp(a / b, 0, 1);
}

function toneMapLinear(r, g, b, mapper, exposure, out, off) {
  const e = Math.max(0, safeNumber(exposure, 1));

  r = safeNumber(r, 0) * e;
  g = safeNumber(g, 0) * e;
  b = safeNumber(b, 0) * e;

  switch (mapper | 0) {
    case TONE_MAPPER.REINHARD:
      out[off] = r / (1 + r);
      out[off + 1] = g / (1 + g);
      out[off + 2] = b / (1 + b);
      break;

    case TONE_MAPPER.REINHARD_JUSTIFIED: {
      const white2 = 16 * 16;
      out[off] = (r * (1 + r / white2)) / (1 + r);
      out[off + 1] = (g * (1 + g / white2)) / (1 + g);
      out[off + 2] = (b * (1 + b / white2)) / (1 + b);
      break;
    }

    case TONE_MAPPER.FILMIC:
    case TONE_MAPPER.AGX: {
      out[off] = _acesPolynomial(r);
      out[off + 1] = _acesPolynomial(g);
      out[off + 2] = _acesPolynomial(b);
      break;
    }

    case TONE_MAPPER.ACES_FILMIC: {
      const ir = 0.59719 * r + 0.35458 * g + 0.04823 * b;
      const ig = 0.07600 * r + 0.90834 * g + 0.18719 * b;
      const ib = 0.02840 * r + 0.13383 * g + 0.89710 * b;

      const tr = _acesPolynomial(ir);
      const tg = _acesPolynomial(ig);
      const tb = _acesPolynomial(ib);

      out[off] = clamp(1.60475 * tr - 1.53108 * tg - 0.39129 * tb, 0, 1);
      out[off + 1] = clamp(-0.10208 * tr + 1.85860 * tg + 0.17457 * tb, 0, 1);
      out[off + 2] = clamp(-0.00327 * tr - 0.04860 * tg + 0.81733 * tb, 0, 1);
      break;
    }

    case TONE_MAPPER.NEUTRAL: {
      const startCompression = 0.76;
      const desaturation = 0.04;

      function neutralChannel(x) {
        x = Math.max(0, x);

        if (x < startCompression) {
          return x;
        }

        const offset = x - startCompression;
        const compressed = offset * (1 + offset * desaturation) / (1 + offset);
        return clamp(startCompression + compressed, 0, 1);
      }

      out[off] = neutralChannel(r);
      out[off + 1] = neutralChannel(g);
      out[off + 2] = neutralChannel(b);
      break;
    }

    case TONE_MAPPER.UNCHARTED2: {
      function uncharted(x) {
        x = Math.max(0, x);
        return (x * (x * 0.15 + 0.50) + 0.10) / (x * (x * 0.15 + 0.70) + 0.20) - 0.02;
      }

      const divisor = uncharted(11.2);
      out[off] = clamp(unchared(r) / divisor, 0, 1);
      out[off + 1] = clamp(unchared(g) / divisor, 0, 1);
      out[off + 2] = clamp(unchared(b) / divisor, 0, 1);
      break;
    }

    case TONE_MAPPER.LINEAR:
      out[off] = clamp(r, 0, 1);
      out[off + 1] = clamp(g, 0, 1);
      out[off + 2] = clamp(b, 0, 1);
      break;

    case TONE_MAPPER.NONE:
    default:
      out[off] = r;
      out[off + 1] = g;
      out[off + 2] = b;
      break;
  }
}

const NAMED_COLORS = Object.freeze({
  aliceblue: 0xf0f8ff,
  antiquewhite: 0xfaebd7,
  aqua: 0x00ffff,
  aquamarine: 0x7fffd4,
  azure: 0xf0ffff,
  beige: 0xf5f5dc,
  bisque: 0xffe4c4,
  black: 0x000000,
  blanchedalmond: 0xffebcd,
  blue: 0x0000ff,
  blueviolet: 0x8a2be2,
  brown: 0xa52a2a,
  burlywood: 0xdeb887,
  cadetblue: 0x5f9ea0,
  chartreuse: 0x7fff00,
  chocolate: 0xd2691e,
  coral: 0xff7f50,
  cornflowerblue: 0x6495ed,
  cornsilk: 0xfff8dc,
  crimson: 0xdc143c,
  cyan: 0x00ffff,
  darkblue: 0x00008b,
  darkcyan: 0x008b8b,
  darkgoldenrod: 0xb8860b,
  darkgray: 0xa9a9a9,
  darkgreen: 0x006400,
  darkgrey: 0xa9a9a9,
  darkkhaki: 0xbdb76b,
  darkmagenta: 0x8b008b,
  darkolivegreen: 0x556b2f,
  darkorange: 0xff8c00,
  darkorchid: 0x9932cc,
  darkred: 0x8b0000,
  darksalmon: 0xe9967a,
  darkseagreen: 0x8fbc8f,
  darkslateblue: 0x483d8b,
  darkslategray: 0x2f4f4f,
  darkslategrey: 0x2f4f4f,
  darkturquoise: 0x00ced1,
  darkviolet: 0x9400d3,
  deeppink: 0xff1493,
  deepskyblue: 0x00bfff,
  dimgray: 0x696969,
  dimgrey: 0x696969,
  dodgerblue: 0x1e90ff,
  firebrick: 0xb22222,
  floralwhite: 0xfffaf0,
  forestgreen: 0x228b22,
  fuchsia: 0xff00ff,
  gainsboro: 0xdcdcdc,
  ghostwhite: 0xf8f8ff,
  gold: 0xffd700,
  goldenrod: 0xdaa520,
  gray: 0x808080,
  green: 0x008000,
  greenyellow: 0xadff2f,
  grey: 0x808080,
  honeydew: 0xf0fff0,
  hotpink: 0xff69b4,
  indianred: 0xcd5c5c,
  indigo: 0x4b0082,
  ivory: 0xfffff0,
  khaki: 0xf0e68c,
  lavender: 0xe6e6fa,
  lavenderblush: 0xfff0f5,
  lawngreen: 0x7cfc00,
  lemonchiffon: 0xfffacd,
  lightblue: 0xadd8e6,
  lightcoral: 0xf08080,
  lightcyan: 0xe0ffff,
  lightgoldenrodyellow: 0xfafad2,
  lightgray: 0xd3d3d3,
  lightgreen: 0x90ee90,
  lightgrey: 0xd3d3d3,
  lightpink: 0xffb6c1,
  lightsalmon: 0xffa07a,
  lightseagreen: 0x20b2aa,
  lightskyblue: 0x87cefa,
  lightslategray: 0x778899,
  lightslategrey: 0x778899,
  lightsteelblue: 0xb0c4de,
  lightyellow: 0xffffe0,
  lime: 0x00ff00,
  limegreen: 0x32cd32,
  linen: 0xfaf0e6,
  magenta: 0xff00ff,
  maroon: 0x800000,
  mediumaquamarine: 0x66cdaa,
  mediumblue: 0x0000cd,
  mediumorchid: 0xba55d3,
  mediumpurple: 0x9370db,
  mediumseagreen: 0x3cb371,
  mediumslateblue: 0x7b68ee,
  mediumspringgreen: 0x00fa9a,
  mediumturquoise: 0x48d1cc,
  mediumvioletred: 0xc71585,
  midnightblue: 0x191970,
  mintcream: 0xf5fffa,
  mistyrose: 0xffe4e1,
  moccasin: 0xffe4b5,
  navajowhite: 0xffdead,
  navy: 0x000080,
  oldlace: 0xfdf5e6,
  olive: 0x808000,
  olivedrab: 0x6b8e23,
  orange: 0xffa500,
  orangered: 0xff4500,
  orchid: 0xda70d6,
  palegoldenrod: 0xeee8aa,
  palegreen: 0x98fb98,
  paleturquoise: 0xafeeee,
  palevioletred: 0xdb7093,
  papayawhip: 0xffefd5,
  peachpuff: 0xffdab9,
  peru: 0xcd853f,
  pink: 0xffc0cb,
  plum: 0xdda0dd,
  powderblue: 0xb0e0e6,
  purple: 0x800080,
  rebeccapurple: 0x663399,
  red: 0xff0000,
  rosybrown: 0xbc8f8f,
  royalblue: 0x4169e1,
  saddlebrown: 0x8b4513,
  salmon: 0xfa8072,
  sandybrown: 0xf4a460,
  seagreen: 0x2e8b57,
  seashell: 0xfff5ee,
  sienna: 0xa0522d,
  silver: 0xc0c0c0,
  skyblue: 0x87ceeb,
  slateblue: 0x6a5acd,
  slategray: 0x708090,
  slategrey: 0x708090,
  snow: 0xfffafa,
  springgreen: 0x00ff7f,
  steelblue: 0x4682b4,
  tan: 0xd2b48c,
  teal: 0x008080,
  thistle: 0xd8bfd8,
  tomato: 0xff6347,
  turquoise: 0x40e0d0,
  violet: 0xee82ee,
  wheat: 0xf5deb3,
  white: 0xffffff,
  whitesmoke: 0xf5f5f5,
  yellow: 0xffff00,
  yellowgreen: 0x9acd32
});

function _hexChar(c) {
  if (c >= 48 && c <= 57) {
    return c - 48;
  }

  if (c >= 65 && c <= 70) {
    return c - 55;
  }

  if (c >= 97 && c <= 102) {
    return c - 87;
  }

  return 0;
}

function _parseHexDigits(str, start, count) {
  let value = 0;

  for (let i = 0; i < count; ++i) {
    value = value * 16 + _hexChar(str.charCodeAt(start + i));
  }

  return value;
}

function _parseNumberToken(text, percentIsOne) {
  text = String(text).trim();

  if (text.length === 0) {
    return 0;
  }

  if (percentIsOne && text.charAt(text.length - 1) === "%") {
    return parseFloat(text.slice(0, -1)) / 100;
  }

  return parseFloat(text);
}

function _splitComponents(inner) {
  const parts = [];
  let current = "";

  for (let i = 0; i < inner.length; ++i) {
    const c = inner.charAt(i);

    if (c === "," || c === " " || c === "/" || c === "\t") {
      if (current.length > 0) {
        parts.push(current);
        current = "";
      }
    } else {
      current += c;
    }
  }

  if (current.length > 0) {
    parts.push(current);
  }

  return parts;
}

function parseColor(value, out, off, inputSpace) {
  off = off | 0;
  inputSpace = inputSpace === undefined ? COLOR_SPACE.SRGB : inputSpace | 0;

  let sr = 0;
  let sg = 0;
  let sb = 0;
  let sa = 1;
  let parsedSpace = inputSpace;

  if (_isFiniteNumber(value)) {
    const hex = value >>> 0;
    sr = ((hex >> 16) & 255) / 255;
    sg = ((hex >> 8) & 255) / 255;
    sb = (hex & 255) / 255;
  } else if (typeof value === "string") {
    const text = value.trim().toLowerCase();

    if (text.length === 0) {
      return false;
    }

    if (text.charAt(0) === "#") {
      const len = text.length - 1;

      if (len === 3) {
        const r = _parseHexDigits(text, 1, 1);
        const g = _parseHexDigits(text, 2, 1);
        const b = _parseHexDigits(text, 3, 1);
        sr = (r * 17) / 255;
        sg = (g * 17) / 255;
        sb = (b * 17) / 255;
      } else if (len === 6 || len === 8) {
        sr = _parseHexDigits(text, 1, 2) / 255;
        sg = _parseHexDigits(text, 3, 2) / 255;
        sb = _parseHexDigits(text, 5, 2) / 255;

        if (len === 8) {
          sa = _parseHexDigits(text, 7, 2) / 255;
        }
      } else {
        return false;
      }
    } else if (text.indexOf("rgb") === 0 || text.indexOf("rgba") === 0) {
      const open = text.indexOf("(");
      const close = text.lastIndexOf(")");

      if (open < 0 || close < open) {
        return false;
      }

      const parts = _splitComponents(text.slice(open + 1, close));

      if (parts.length < 3) {
        return false;
      }

      sr = _parseNumberToken(parts[0], true);
      sg = _parseNumberToken(parts[1], true);
      sb = _parseNumberToken(parts[2], true);

      if (parts.length > 3) {
        sa = _parseNumberToken(parts[3], false);
      }

      sr /= 255;
      sg /= 255;
      sb /= 255;
    } else if (text.indexOf("hsl") === 0 || text.indexOf("hsla") === 0) {
      const open = text.indexOf("(");
      const close = text.lastIndexOf(")");

      if (open < 0 || close < open) {
        return false;
      }

      const parts = _splitComponents(text.slice(open + 1, close));

      if (parts.length < 3) {
        return false;
      }

      const h = _parseNumberToken(parts[0], false) / 360;
      const s = _parseNumberToken(parts[1], true);
      const l = _parseNumberToken(parts[2], true);

      if (parts.length > 3) {
        sa = _parseNumberToken(parts[3], false);
      }

      hslToRgb(h, s, l, out, off);
      out[off + 3] = sa;
      convertToWorkingLinear(COLOR_SPACE.SRGB, out[off], out[off + 1], out[off + 2], out, off);
      return true;
    } else if (NAMED_COLORS[text] !== undefined) {
      const hex = NAMED_COLORS[text];
      sr = ((hex >> 16) & 255) / 255;
      sg = ((hex >> 8) & 255) / 255;
      sb = (hex & 255) / 255;
    } else {
      return false;
    }
  } else if (value && typeof value === "object") {
    if (_isTypedArray(value) || Array.isArray(value)) {
      sr = safeNumber(value[0], 0);
      sg = safeNumber(value[1], 0);
      sb = safeNumber(value[2], 0);
      sa = safeNumber(value[3], 1);
    } else {
      sr = safeNumber(value.r, safeNumber(value.red, 0));
      sg = safeNumber(value.g, safeNumber(value.green, 0));
      sb = safeNumber(value.b, safeNumber(value.blue, 0));
      sa = safeNumber(value.a, safeNumber(value.alpha, 1));

      if (value.space !== undefined) {
        parsedSpace = value.space | 0;
      }
    }
  } else {
    return false;
  }

  if (sr > 1 || sg > 1 || sb > 1) {
    sr /= 255;
    sg /= 255;
    sb /= 255;
  }

  convertToWorkingLinear(parsedSpace, sr, sg, sb, out, off);
  out[off + 3] = clamp(sa, 0, 1);
  return true;
}

class Palette {
  constructor(colors, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.alive = true;
    this.wrap = options.wrap === undefined ? true : !!options.wrap;
    this.interpolation = safeNumber(options.interpolation, INTERPOLATION.LINEAR) | 0;
    this.space = safeNumber(options.space, COLOR_SPACE.SRGB) | 0;

    const parsed = [];

    if (_isTypedArray(colors) || Array.isArray(colors)) {
      if (colors.length > 0 && typeof colors[0] === "number") {
        for (let i = 0; i + 3 < colors.length; i += 4) {
          parsed.push([colors[i], colors[i + 1], colors[i + 2], colors[i + 3]]);
        }
      } else {
        for (let i = 0; i < colors.length; ++i) {
          parsed.push(colors[i]);
        }
      }
    } else if (colors && typeof colors === "object") {
      if (colors.length !== undefined) {
        for (let i = 0; i < colors.length; ++i) {
          parsed.push(colors[i]);
        }
      }
    }

    this.count = parsed.length;
    this.data = new ArrayType(Math.max(1, this.count) * 4);
    const tmp = new Float64Array(4);

    for (let i = 0; i < this.count; ++i) {
      if (!parseColor(parsed[i], tmp, 0, this.space)) {
        tmp[0] = 0;
        tmp[1] = 0;
        tmp[2] = 0;
        tmp[3] = 1;
      }

      const o = i * 4;
      this.data[o] = tmp[0];
      this.data[o + 1] = tmp[1];
      this.data[o + 2] = tmp[2];
      this.data[o + 3] = tmp[3];
    }
  }

  sample(t, out, off) {
    if (this.count <= 0) {
      out[off] = 0;
      out[off + 1] = 0;
      out[off + 2] = 0;
      out[off + 3] = 1;
      return;
    }

    let local = safeNumber(t, 0);

    if (this.wrap) {
      local = modulo(local, 1);
    } else {
      local = clamp(local, 0, 1);
    }

    const segments = this.wrap ? this.count : Math.max(1, this.count - 1);
    const scaled = local * segments;
    let i = Math.floor(scaled);
    let f = scaled - i;

    if (i >= this.count) {
      i = this.count - 1;
      f = 0;
    }

    let j = i + 1;

    if (j >= this.count) {
      j = this.wrap ? 0 : this.count - 1;
    }

    if (this.interpolation === INTERPOLATION.SMOOTHSTEP) {
      f = smoothstep(f);
    } else if (this.interpolation === INTERPOLATION.SMOTHERSTEP) {
      f = smootherstep(f);
    } else if (this.interpolation === INTERPOLATION.STEP) {
      f = 0;
    }

    const io = i * 4;
    const jo = j * 4;
    const d = this.data;

    out[off] = lerp(d[io], d[jo], f);
    out[off + 1] = lerp(d[io + 1], d[jo + 1], f);
    out[off + 2] = lerp(d[io + 2], d[jo + 2], f);
    out[off + 3] = lerp(d[io + 3], d[jo + 3], f);
  }
}

class Gradient {
  constructor(stops, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.alive = true;
    this.wrap = options.wrap === undefined ? false : !!options.wrap;
    this.interpolation = safeNumber(options.interpolation, INTERPOLATION.LINEAR) | 0;
    this.space = safeNumber(options.space, COLOR_SPACE.SRGB) | 0;

    const parsed = [];

    if (Array.isArray(stops) || _isTypedArray(stops)) {
      if (stops.length > 0 && typeof stops[0] === "number") {
        for (let i = 0; i + 4 < stops.length; i += 5) {
          parsed.push({ t: stops[i], color: [stops[i + 1], stops[i + 2], stops[i + 3], stops[i + 4]] });
        }
      } else {
        for (let i = 0; i < stops.length; ++i) {
          parsed.push(stops[i]);
        }
      }
    }

    parsed.sort(function compareStops(a, b) {
      return safeNumber(a && a.t, 0) - safeNumber(b && b.t, 0);
    });

    this.count = parsed.length;
    this.times = new ArrayType(Math.max(1, this.count));
    this.data = new ArrayType(Math.max(1, this.count) * 4);
    const tmp = new Float64Array(4);

    for (let i = 0; i < this.count; ++i) {
      const stop = parsed[i];
      this.times[i] = safeNumber(stop && stop.t, i / Math.max(1, this.count - 1));

      if (!parseColor(stop && stop.color, tmp, 0, this.space)) {
        tmp[0] = 0;
        tmp[1] = 0;
        tmp[2] = 0;
        tmp[3] = 1;
      }

      const o = i * 4;
      this.data[o] = tmp[0];
      this.data[o + 1] = tmp[1];
      this.data[o + 2] = tmp[2];
      this.data[o + 3] = tmp[3];
    }
  }

  sample(t, out, off) {
    if (this.count <= 0) {
      out[off] = 0;
      out[off + 1] = 0;
      out[off + 2] = 0;
      out[off + 3] = 1;
      return;
    }

    if (this.count === 1) {
      const o = 0;
      out[off] = this.data[o];
      out[off + 1] = this.data[o + 1];
      out[off + 2] = this.data[o + 2];
      out[off + 3] = this.data[o + 3];
      return;
    }

    let local = safeNumber(t, 0);

    if (this.wrap) {
      local = modulo(local, 1);
    } else {
      local = clamp(local, 0, 1);
    }

    if (local <= this.times[0]) {
      const o = 0;
      out[off] = this.data[o];
      out[off + 1] = this.data[o + 1];
      out[off + 2] = this.data[o + 2];
      out[off + 3] = this.data[o + 3];
      return;
    }

    if (local >= this.times[this.count - 1]) {
      const o = (this.count - 1) * 4;
      out[off] = this.data[o];
      out[off + 1] = this.data[o + 1];
      out[off + 2] = this.data[o + 2];
      out[off + 3] = this.data[o + 3];
      return;
    }

    let low = 0;
    let high = this.count - 1;

    while (high - low > 1) {
      const mid = (low + high) >> 1;

      if (this.times[mid] <= local) {
        low = mid;
      } else {
        high = mid;
      }
    }

    const t0 = this.times[low];
    const t1 = this.times[high];
    const span = t1 - t0;
    let f = span > EPS ? (local - t0) / span : 0;

    if (this.interpolation === INTERPOLATION.SMOOTHSTEP) {
      f = smoothstep(f);
    } else if (this.interpolation === INTERPOLATION.SMOTHERSTEP) {
      f = smootherstep(f);
    } else if (this.interpolation === INTERPOLATION.STEP) {
      f = 0;
    }

    const io = low * 4;
    const jo = high * 4;
    const d = this.data;

    out[off] = lerp(d[io], d[jo], f);
    out[off + 1] = lerp(d[io + 1], d[jo + 1], f);
    out[off + 2] = lerp(d[io + 2], d[jo + 2], f);
    out[off + 3] = lerp(d[io + 3], d[jo + 3], f);
  }
}

class Lut3D {
  constructor(size, data, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.alive = true;
    this.size = Math.max(2, safeNumber(size, 17) | 0);
    this.space = safeNumber(options.space, COLOR_SPACE.LINEAR_SRGB) | 0;
    this.clamp = options.clamp === undefined ? true : !!options.clamp;

    const componentCount = this.size * this.size * this.size;
    const input = data && data.buffer ? data : null;
    const stride = input && input.length >= componentCount * 4 ? 4 : 3;

    this.stride = stride;
    this.data = new ArrayType(componentCount * stride);

    if (input) {
      this.data.set(input.subarray(0, Math.min(input.length, this.data.length)));
    }
  }

  _index(x, y, z) {
    return (z * this.size + y) * this.size + x;
  }

  sample(r, g, b, out, off) {
    const size = this.size;
    const maxIndex = size - 1;

    let x = clamp(safeNumber(r, 0), 0, 1) * maxIndex;
    let y = clamp(safeNumber(g, 0), 0, 1) * maxIndex;
    let z = clamp(safeNumber(b, 0), 0, 1) * maxIndex;

    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const z0 = Math.floor(z);

    const x1 = Math.min(x0 + 1, maxIndex);
    const y1 = Math.min(y0 + 1, maxIndex);
    const z1 = Math.min(z0 + 1, maxIndex);

    const fx = x - x0;
    const fy = y - y0;
    const fz = z - z0;

    const d = this.data;
    const stride = this.stride;

    function fetch(ix, iy, iz, channel) {
      return d[(iz * size + iy) * size * stride + (ix * size + channel) * 0 + ix * stride + channel];
    }

    const c000r = d[(z0 * size + y0) * size * stride + x0 * stride + 0];
    const c000g = d[(z0 * size + y0) * size * stride + x0 * stride + 1];
    const c000b = d[(z0 * size + y0) * size * stride + x0 * stride + 2];

    const c100r = d[(z0 * size + y0) * size * stride + x1 * stride + 0];
    const c100g = d[(z0 * size + y0) * size * stride + x1 * stride + 1];
    const c100b = d[(z0 * size + y0) * size * stride + x1 * stride + 2];

    const c010r = d[(z0 * size + y1) * size * stride + x0 * stride + 0];
    const c010g = d[(z0 * size + y1) * size * stride + x0 * stride + 1];
    const c010b = d[(z0 * size + y1) * size * stride + x0 * stride + 2];

    const c110r = d[(z0 * size + y1) * size * stride + x1 * stride + 0];
    const c110g = d[(z0 * size + y1) * size * stride + x1 * stride + 1];
    const c110b = d[(z0 * size + y1) * size * stride + x1 * stride + 2];

    const c001r = d[(z1 * size + y0) * size * stride + x0 * stride + 0];
    const c001g = d[(z1 * size + y0) * size * stride + x0 * stride + 1];
    const c001b = d[(z1 * size + y0) * size * stride + x0 * stride + 2];

    const c101r = d[(z1 * size + y0) * size * stride + x1 * stride + 0];
    const c101g = d[(z1 * size + y0) * size * stride + x1 * stride + 1];
    const c101b = d[(z1 * size + y0) * size * stride + x1 * stride + 2];

    const c011r = d[(z1 * size + y1) * size * stride + x0 * stride + 0];
    const c011g = d[(z1 * size + y1) * size * stride + x0 * stride + 1];
    const c011b = d[(z1 * size + y1) * size * stride + x0 * stride + 2];

    const c111r = d[(z1 * size + y1) * size * stride + x1 * stride + 0];
    const c111g = d[(z1 * size + y1) * size * stride + x1 * stride + 1];
    const c111b = d[(z1 * size + y1) * size * stride + x1 * stride + 2];

    const x00r = c000r + (c100r - c000r) * fx;
    const x00g = c000g + (c100g - c000g) * fx;
    const x00b = c000b + (c100b - c000b) * fx;

    const x10r = c010r + (c110r - c010r) * fx;
    const x10g = c010g + (c110g - c010g) * fx;
    const x10b = c010b + (c110b - c010b) * fx;

    const x01r = c001r + (c101r - c001r) * fx;
    const x01g = c001g + (c101g - c001g) * fx;
    const x01b = c001b + (c101b - c001b) * fx;

    const x11r = c011r + (c111r - c011r) * fx;
    const x11g = c011g + (c111g - c011g) * fx;
    const x11b = c011b + (c111b - c011b) * fx;

    const y0r = x00r + (x10r - x00r) * fy;
    const y0g = x00g + (x10g - x00g) * fy;
    const y0b = x00b + (x10b - x00b) * fy;

    const y1r = x01r + (x11r - x01r) * fy;
    const y1g = x01g + (x11g - x01g) * fy;
    const y1b = x01b + (x11b - x01b) * fy;

    out[off] = y0r + (y1r - y0r) * fz;
    out[off + 1] = y0g + (y1g - y0g) * fz;
    out[off + 2] = y0b + (y1b - y0b) * fz;
    out[off + 3] = 1;
  }
}

class ScratchPool {
  constructor(ArrayType) {
    this.ArrayType = ArrayType || Float32Array;
    this.pools = new Map();
    this.maxPerKey = 128;
  }

  acquire(length) {
    length = Math.max(1, length | 0);
    const list = this.pools.get(length);

    if (list && list.length > 0) {
      return list.pop();
    }

    return new this.ArrayType(length);
  }

  release(arr) {
    if (!arr || !arr.buffer) {
      return;
    }

    const length = arr.length;
    let list = this.pools.get(length);

    if (!list) {
      list = [];
      this.pools.set(length, list);
    }

    if (list.length < this.maxPerKey) {
      arr.fill(0);
      list.push(arr);
    }
  }

  clear() {
    this.pools.clear();
  }
}

const _tmpColor4 = new Float64Array(4);
const _tmpHsv3 = new Float64Array(3);
const _tmpOut4 = new Float64Array(4);

function _defaultScalar(name) {
  switch (name) {
    case "roughness":
      return 0.5;
    case "metalness":
      return 0;
    case "emissiveIntensity":
      return 0;
    case "clearcoat":
      return 0;
    case "clearcoatRoughness":
      return 0.1;
    case "sheen":
      return 0;
    case "sheenRoughness":
      return 0.5;
    case "transmission":
      return 0;
    case "thickness":
      return 0;
    case "ior":
      return 1.5;
    case "specularIntensity":
      return 1;
    case "anisotropy":
      return 0;
    case "anisotropyRotation":
      return 0;
    case "iridescence":
      return 0;
    case "iridescenceIOR":
      return 1.3;
    case "attenuationDistance":
      return Infinity;
    case "envMapIntensity":
      return 1;
    case "lightMapIntensity":
      return 1;
    case "aoMapIntensity":
      return 1;
    case "opacity":
      return 1;
    case "outlineWidth":
      return 0;
    case "toonSteps":
      return 3;
    default:
      return 0;
  }
}

function _defaultVec3(name, out, off) {
  if (name === "sheenColor" || name === "specularColor" || name === "attenuationColor" || name === "outlineColor") {
    out[off] = 1;
    out[off + 1] = 1;
    out[off + 2] = 1;
    return;
  }

  out[off] = 0;
  out[off + 1] = 0;
  out[off + 2] = 0;
}

class ColorSystem {
  constructor(options) {
    options = options || {};

    const budget = detectMobileBudget();

    this.precision = options.precision === "high" ? "high" : "fast";
    this.ArrayType = this.precision === "high" ? Float64Array : Float32Array;

    this.capacity = Math.max(64, safeNumber(options.capacity, 1024) | 0);
    this.count = 0;
    this.freeCount = 0;
    this.cursor = 0;
    this.simTime = 0;

    this.chunkSize = Math.max(1024, safeNumber(options.chunkSize, budget.chunkSize) | 0);
    this.budgetMs = Math.max(1, safeNumber(options.budgetMs, budget.budgetMs));

    this.defaultInputSpace = safeNumber(options.defaultInputSpace, COLOR_SPACE.SRGB) | 0;
    this.outputSpace = safeNumber(options.outputSpace, COLOR_SPACE.SRGB) | 0;
    this.toneMapper = safeNumber(options.toneMapper, TONE_MAPPER.ACES_FILMIC) | 0;
    this.exposure = Math.max(0, safeNumber(options.exposure, 1));
    this.materialStyle = safeNumber(options.materialStyle, MATERIAL_STYLE.FULL_PBR) | 0;

    this.noise3D = resolveNoise3D(options.noise3D);
    this.scratch = new ScratchPool(this.ArrayType);

    this.flags = new Uint8Array(this.capacity);
    this.r = new this.ArrayType(this.capacity);
    this.g = new this.ArrayType(this.capacity);
    this.b = new this.ArrayType(this.capacity);
    this.a = new this.ArrayType(this.capacity);
    this.free = new Int32Array(this.capacity);

    this.a.fill(1);

    this.hue = null;
    this.sat = null;
    this.val = null;

    this.anim = null;
    this.lod = null;
    this.seed = null;

    this.roughness = null;
    this.metalness = null;
    this.emissiveIntensity = null;
    this.clearcoat = null;
    this.clearcoatRoughness = null;
    this.sheen = null;
    this.sheenRoughness = null;
    this.transmission = null;
    this.thickness = null;
    this.ior = null;
    this.specularIntensity = null;
    this.anisotropy = null;
    this.anisotropyRotation = null;
    this.iridescence = null;
    this.iridescenceIOR = null;
    this.attenuationDistance = null;
    this.envMapIntensity = null;
    this.lightMapIntensity = null;
    this.aoMapIntensity = null;
    this.opacity = null;
    this.outlineWidth = null;
    this.toonSteps = null;

    this.emissive = null;
    this.sheenColor = null;
    this.specularColor = null;
    this.attenuationColor = null;
    this.outlineColor = null;

    this.palettes = [];
    this.paletteFree = [];

    this.gradients = [];
    this.gradientFree = [];

    this.luts = [];
    this.lutFree = [];

    this.onBeforeUpdate = typeof options.onBeforeUpdate === "function" ? options.onBeforeUpdate : null;
    this.onAfterUpdate = typeof options.onAfterUpdate === "function" ? options.onAfterUpdate : null;
    this.onColorDirty = typeof options.onColorDirty === "function" ? options.onColorDirty : null;
    this.context = options.context || null;
  }

  _isAlive(id) {
    return id >= 0 && id < this.count && (this.flags[id] & FLAGS.ALIVE) !== 0;
  }

  _isActive(id) {
    const f = this.flags[id];
    return (f & FLAGS.ALIVE) !== 0 && (f & FLAGS.ENABLED) !== 0 && (f & FLAGS.PAUSED) === 0;
  }

  _ensureHsv() {
    if (this.hue) {
      return;
    }

    this.hue = new this.ArrayType(this.capacity);
    this.sat = new this.ArrayType(this.capacity);
    this.val = new this.ArrayType(this.capacity);

    this.sat.fill(1);
    this.val.fill(1);

    for (let i = 0; i < this.count; ++i) {
      if (this._isAlive(i)) {
        this._syncHsvFromLinear(i);
      }
    }
  }

  _ensureAnim() {
    if (this.anim) {
      return;
    }

    this.anim = new this.ArrayType(this.capacity * ANIM_STRIDE);
  }

  _ensureLod() {
    if (this.lod) {
      return;
    }

    this.lod = new Uint8Array(this.capacity);
  }

  _ensureSeed() {
    if (this.seed) {
      return;
    }

    this.seed = new Uint32Array(this.capacity);
  }

  _ensureScalar(name) {
    if (this[name]) {
      return this[name];
    }

    const arr = new this.ArrayType(this.capacity);
    arr.fill(_defaultScalar(name));
    this[name] = arr;
    return arr;
  }

  _ensureVec3(name) {
    if (this[name]) {
      return this[name];
    }

    const arr = new this.ArrayType(this.capacity * 3);
    const tmp = new Float64Array(3);

    for (let i = 0; i < this.capacity; ++i) {
      _defaultVec3(name, tmp, 0);
      const o = i * 3;
      arr[o] = tmp[0];
      arr[o + 1] = tmp[1];
      arr[o + 2] = tmp[2];
    }

    this[name] = arr;
    return arr;
  }

  _resize(newCapacity) {
    const oldCapacity = this.capacity;
    newCapacity = Math.max(newCapacity, oldCapacity + 1, oldCapacity << 1);

    this.flags = _resizeUint8(this.flags, newCapacity);
    this.r = _resizeFloat(this.r, newCapacity, this.ArrayType);
    this.g = _resizeFloat(this.g, newCapacity, this.ArrayType);
    this.b = _resizeFloat(this.b, newCapacity, this.ArrayType);
    this.a = _resizeFloat(this.a, newCapacity, this.ArrayType);
    this.free = _resizeInt32(this.free, newCapacity, 0, oldCapacity);

    for (let i = oldCapacity; i < newCapacity; ++i) {
      this.a[i] = 1;
    }

    if (this.hue) {
      this.hue = _resizeFloat(this.hue, newCapacity, this.ArrayType);
      this.sat = _resizeFloat(this.sat, newCapacity, this.ArrayType);
      this.val = _resizeFloat(this.val, newCapacity, this.ArrayType);

      for (let i = oldCapacity; i < newCapacity; ++i) {
        this.hue[i] = 0;
        this.sat[i] = 1;
        this.val[i] = 1;
      }
    }

    if (this.anim) {
      this.anim = _resizeFloat(this.anim, newCapacity * ANIM_STRIDE, this.ArrayType);
    }

    if (this.lod) {
      this.lod = _resizeUint8(this.lod, newCapacity);
    }

    if (this.seed) {
      this.seed = _resizeUint32(this.seed, newCapacity, oldCapacity);
    }

    const scalarNames = [
      "roughness",
      "metalness",
      "emissiveIntensity",
      "clearcoat",
      "clearcoatRoughness",
      "sheen",
      "sheenRoughness",
      "transmission",
      "thickness",
      "ior",
      "specularIntensity",
      "anisotropy",
      "anisotropyRotation",
      "iridescence",
      "iridescenceIOR",
      "attenuationDistance",
      "envMapIntensity",
      "lightMapIntensity",
      "aoMapIntensity",
      "opacity",
      "outlineWidth",
      "toonSteps"
    ];

    for (let s = 0; s < scalarNames.length; ++s) {
      const name = scalarNames[s];

      if (this[name]) {
        this[name] = _resizeFloat(this[name], newCapacity, this.ArrayType);
        this[name].fill(_defaultScalar(name), oldCapacity);
      }
    }

    const vec3Names = [
      "emissive",
      "sheenColor",
      "specularColor",
      "attenuationColor",
      "outlineColor"
    ];

    const tmp = new Float64Array(3);

    for (let v = 0; v < vec3Names.length; ++v) {
      const name = vec3Names[v];

      if (this[name]) {
        this[name] = _resizeFloat(this[name], newCapacity * 3, this.ArrayType);

        for (let i = oldCapacity; i < newCapacity; ++i) {
          _defaultVec3(name, tmp, 0);
          const o = i * 3;
          this[name][o] = tmp[0];
          this[name][o + 1] = tmp[1];
          this[name][o + 2] = tmp[2];
        }
      }
    }

    this.capacity = newCapacity;
    return this;
  }

  reserve(needed) {
    needed = Math.max(1, safeNumber(needed, this.capacity) | 0);

    if (needed > this.capacity) {
      this._resize(needed);
    }

    return this;
  }

  create() {
    if (this.count + 1 > this.capacity) {
      this._resize(this.count + 1);
    }

    let id;

    if (this.freeCount > 0) {
      id = this.free[--this.freeCount];
    } else {
      id = this.count++;
    }

    this.flags[id] = FLAGS.ALIVE | FLAGS.ENABLED;
    this.r[id] = 0;
    this.g[id] = 0;
    this.b[id] = 0;
    this.a[id] = 1;

    if (this.hue) {
      this.hue[id] = 0;
      this.sat[id] = 0;
      this.val[id] = 0;
    }

    if (this.anim) {
      const o = id * ANIM_STRIDE;

      for (let k = 0; k < ANIM_STRIDE; ++k) {
        this.anim[o + k] = 0;
      }
    }

    if (this.lod) {
      this.lod[id] = 0;
    }

    if (this.seed) {
      this.seed[id] = 0;
    }

    return id;
  }

  destroy(id) {
    if (!this._isAlive(id)) {
      return false;
    }

    this.flags[id] = 0;

    if (this.freeCount < this.free.length) {
      this.free[this.freeCount++] = id;
    }

    return true;
  }

  clear() {
    this.count = 0;
    this.freeCount = 0;
    this.cursor = 0;
    this.simTime = 0;

    this.flags.fill(0);
    this.r.fill(0);
    this.g.fill(0);
    this.b.fill(0);
    this.a.fill(1);

    if (this.hue) {
      this.hue.fill(0);
      this.sat.fill(1);
      this.val.fill(1);
    }

    if (this.anim) {
      this.anim.fill(0);
    }

    if (this.lod) {
      this.lod.fill(0);
    }

    if (this.seed) {
      this.seed.fill(0);
    }

    const scalarNames = [
      "roughness",
      "metalness",
      "emissiveIntensity",
      "clearcoat",
      "clearcoatRoughness",
      "sheen",
      "sheenRoughness",
      "transmission",
      "thickness",
      "ior",
      "specularIntensity",
      "anisotropy",
      "anisotropyRotation",
      "iridescence",
      "iridescenceIOR",
      "attenuationDistance",
      "envMapIntensity",
      "lightMapIntensity",
      "aoMapIntensity",
      "opacity",
      "outlineWidth",
      "toonSteps"
    ];

    for (let s = 0; s < scalarNames.length; ++s) {
      const name = scalarNames[s];

      if (this[name]) {
        this[name].fill(_defaultScalar(name));
      }
    }

    const vec3Names = [
      "emissive",
      "sheenColor",
      "specularColor",
      "attenuationColor",
      "outlineColor"
    ];

    const tmp = new Float64Array(3);

    for (let v = 0; v < vec3Names.length; ++v) {
      const name = vec3Names[v];

      if (this[name]) {
        for (let i = 0; i < this.capacity; ++i) {
          _defaultVec3(name, tmp, 0);
          const o = i * 3;
          this[name][o] = tmp[0];
          this[name][o + 1] = tmp[1];
          this[name][o + 2] = tmp[2];
        }
      }
    }

    return this;
  }

  setEnabled(id, enabled) {
    if (!this._isAlive(id)) {
      return this;
    }

    if (enabled) {
      this.flags[id] |= FLAGS.ENABLED;
    } else {
      this.flags[id] &= ~FLAGS.ENABLED;
    }

    return this;
  }

  setPaused(id, paused) {
    if (!this._isAlive(id)) {
      return this;
    }

    if (paused) {
      this.flags[id] |= FLAGS.PAUSED;
    } else {
      this.flags[id] &= ~FLAGS.PAUSED;
    }

    return this;
  }

  setLOD(id, lod) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureLod();
    this.lod[id] = clamp(lod | 0, 0, 255);
    return this;
  }

  setSeed(id, seed) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureSeed();
    this.seed[id] = safeNumber(seed, 0) >>> 0;
    return this;
  }

  _syncHsvFromLinear(id) {
    if (!this.hue) {
      return;
    }

    convertFromWorkingLinear(COLOR_SPACE.HSV, this.r[id], this.g[id], this.b[id], _tmpHsv3, 0);
    this.hue[id] = _tmpHsv3[0];
    this.sat[id] = _tmpHsv3[1];
    this.val[id] = _tmpHsv3[2];
  }

  _reconstructLinearFromHsv(id) {
    if (!this.hue) {
      return;
    }

    hsvToRgb(this.hue[id], this.sat[id], this.val[id], _tmpColor4, 0);
    this.r[id] = srgbToLinearFast(_tmpColor4[0]);
    this.g[id] = srgbToLinearFast(_tmpColor4[1]);
    this.b[id] = srgbToLinearFast(_tmpColor4[2]);
    this.flags[id] |= FLAGS.DIRTY;
  }

  setColor(id, r, g, b, a, space) {
    if (!this._isAlive(id)) {
      return this;
    }

    space = space === undefined ? this.defaultInputSpace : space | 0;
    convertToWorkingLinear(space, r, g, b, _tmpColor4, 0);

    this.r[id] = _tmpColor4[0];
    this.g[id] = _tmpColor4[1];
    this.b[id] = _tmpColor4[2];
    this.a[id] = clamp(safeNumber(a, 1), 0, 1);

    if (this.hue) {
      this._syncHsvFromLinear(id);
    }

    this.flags[id] |= FLAGS.DIRTY;

    if (this.onColorDirty) {
      this.onColorDirty(id, this, this.context);
    }

    return this;
  }

  setLinearColor(id, r, g, b, a) {
    return this.setColor(id, r, g, b, a, COLOR_SPACE.LINEAR_SRGB);
  }

  setSRGBColor(id, r, g, b, a) {
    return this.setColor(id, r, g, b, a, COLOR_SPACE.SRGB);
  }

  setHSVColor(id, h, s, v, a) {
    return this.setColor(id, h, s, v, a, COLOR_SPACE.HSV);
  }

  setHSLColor(id, h, s, l, a) {
    return this.setColor(id, h, s, l, a, COLOR_SPACE.HSL);
  }

  setOKLabColor(id, L, a, b, alpha) {
    return this.setColor(id, L, a, b, alpha, COLOR_SPACE.OKLAB);
  }

  setLabColor(id, L, a, b, alpha) {
    return this.setColor(id, L, a, b, alpha, COLOR_SPACE.LAB_D65);
  }

  setXYZColor(id, x, y, z, alpha) {
    return this.setColor(id, x, y, z, alpha, COLOR_SPACE.XYZ_D65);
  }

  setHex(id, value, alpha) {
    if (!this._isAlive(id)) {
      return this;
    }

    if (!parseColor(value, _tmpColor4, 0, COLOR_SPACE.SRGB)) {
      return this;
    }

    this.r[id] = _tmpColor4[0];
    this.g[id] = _tmpColor4[1];
    this.b[id] = _tmpColor4[2];
    this.a[id] = clamp(safeNumber(alpha, _tmpColor4[3]), 0, 1);

    if (this.hue) {
      this._syncHsvFromLinear(id);
    }

    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setAlpha(id, alpha) {
    if (!this._isAlive(id)) {
      return this;
    }

    this.a[id] = clamp(safeNumber(alpha, 1), 0, 1);
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setScalar(id, name, value) {
    if (!this._isAlive(id)) {
      return this;
    }

    const arr = this._ensureScalar(name);
    arr[id] = safeNumber(value, _defaultScalar(name));
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setRoughness(id, value) {
    return this.setScalar(id, "roughness", value);
  }

  setMetalness(id, value) {
    return this.setScalar(id, "metalness", value);
  }

  setEmissiveIntensity(id, value) {
    return this.setScalar(id, "emissiveIntensity", value);
  }

  setClearcoat(id, value) {
    return this.setScalar(id, "clearcoat", value);
  }

  setClearcoatRoughness(id, value) {
    return this.setScalar(id, "clearcoatRoughness", value);
  }

  setSheen(id, value) {
    return this.setScalar(id, "sheen", value);
  }

  setSheenRoughness(id, value) {
    return this.setScalar(id, "sheenRoughness", value);
  }

  setTransmission(id, value) {
    return this.setScalar(id, "transmission", value);
  }

  setThickness(id, value) {
    return this.setScalar(id, "thickness", value);
  }

  setIor(id, value) {
    return this.setScalar(id, "ior", value);
  }

  setSpecularIntensity(id, value) {
    return this.setScalar(id, "specularIntensity", value);
  }

  setAnisotropy(id, value) {
    return this.setScalar(id, "anisotropy", value);
  }

  setAnisotropyRotation(id, value) {
    return this.setScalar(id, "anisotropyRotation", value);
  }

  setIridescence(id, value) {
    return this.setScalar(id, "iridescence", value);
  }

  setIridescenceIOR(id, value) {
    return this.setScalar(id, "iridescenceIOR", value);
  }

  setAttenuationDistance(id, value) {
    return this.setScalar(id, "attenuationDistance", value);
  }

  setEnvMapIntensity(id, value) {
    return this.setScalar(id, "envMapIntensity", value);
  }

  setOpacity(id, value) {
    return this.setScalar(id, "opacity", value);
  }

  setOutlineWidth(id, value) {
    return this.setScalar(id, "outlineWidth", value);
  }

  setToonSteps(id, value) {
    return this.setScalar(id, "toonSteps", value);
  }

  setEmissiveColor(id, r, g, b, space) {
    if (!this._isAlive(id)) {
      return this;
    }

    const arr = this._ensureVec3("emissive");
    space = space === undefined ? this.defaultInputSpace : space | 0;
    convertToWorkingLinear(space, r, g, b, _tmpColor4, 0);

    const o = id * 3;
    arr[o] = _tmpColor4[0];
    arr[o + 1] = _tmpColor4[1];
    arr[o + 2] = _tmpColor4[2];
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setSheenColor(id, r, g, b, space) {
    if (!this._isAlive(id)) {
      return this;
    }

    const arr = this._ensureVec3("sheenColor");
    space = space === undefined ? this.defaultInputSpace : space | 0;
    convertToWorkingLinear(space, r, g, b, _tmpColor4, 0);

    const o = id * 3;
    arr[o] = _tmpColor4[0];
    arr[o + 1] = _tmpColor4[1];
    arr[o + 2] = _tmpColor4[2];
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setSpecularColor(id, r, g, b, space) {
    if (!this._isAlive(id)) {
      return this;
    }

    const arr = this._ensureVec3("specularColor");
    space = space === undefined ? this.defaultInputSpace : space | 0;
    convertToWorkingLinear(space, r, g, b, _tmpColor4, 0);

    const o = id * 3;
    arr[o] = _tmpColor4[0];
    arr[o + 1] = _tmpColor4[1];
    arr[o + 2] = _tmpColor4[2];
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setAttenuationColor(id, r, g, b, space) {
    if (!this._isAlive(id)) {
      return this;
    }

    const arr = this._ensureVec3("attenuationColor");
    space = space === undefined ? this.defaultInputSpace : space | 0;
    convertToWorkingLinear(space, r, g, b, _tmpColor4, 0);

    const o = id * 3;
    arr[o] = _tmpColor4[0];
    arr[o + 1] = _tmpColor4[1];
    arr[o + 2] = _tmpColor4[2];
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setOutlineColor(id, r, g, b, space) {
    if (!this._isAlive(id)) {
      return this;
    }

    const arr = this._ensureVec3("outlineColor");
    space = space === undefined ? this.defaultInputSpace : space | 0;
    convertToWorkingLinear(space, r, g, b, _tmpColor4, 0);

    const o = id * 3;
    arr[o] = _tmpColor4[0];
    arr[o + 1] = _tmpColor4[1];
    arr[o + 2] = _tmpColor4[2];
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setHueAnimation(id, speed, phase) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureAnim();
    this._ensureHsv();

    const o = id * ANIM_STRIDE;
    this.anim[o + ANIM_SPEED] = safeNumber(speed, 0);
    this.anim[o + ANIM_PHASE] = safeNumber(phase, 0);
    this.flags[id] |= FLAGS.ANIMATE_HUE | FLAGS.DIRTY;
    return this;
  }

  setPulse(id, amplitude, frequency, phase) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureAnim();

    const o = id * ANIM_STRIDE;
    this.anim[o + ANIM_PULSE_AMPLITUDE] = safeNumber(amplitude, 0);
    this.anim[o + ANIM_PULSE_FREQUENCY] = safeNumber(frequency, 1);
    this.anim[o + ANIM_PHASE] = safeNumber(phase, this.anim[o + ANIM_PHASE]);
    this.flags[id] |= FLAGS.PULSE | FLAGS.DIRTY;
    return this;
  }

  setGradient(id, gradientId, time, speed) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureAnim();

    const o = id * ANIM_STRIDE;
    this.anim[o + ANIM_RESOURCE_ID] = safeNumber(gradientId, -1);
    this.anim[o + ANIM_RESOURCE_TYPE] = RESOURCE_TYPE_GRADIENT;
    this.anim[o + ANIM_RESOURCE_TIME] = safeNumber(time, 0);
    this.anim[o + ANIM_RESOURCE_SPEED] = safeNumber(speed, 1);
    this.flags[id] |= FLAGS.RESOURCE | FLAGS.DIRTY;
    return this;
  }

  setPalette(id, paletteId, time, speed) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureAnim();

    const o = id * ANIM_STRIDE;
    this.anim[o + ANIM_RESOURCE_ID] = safeNumber(paletteId, -1);
    this.anim[o + ANIM_RESOURCE_TYPE] = RESOURCE_TYPE_PALETTE;
    this.anim[o + ANIM_RESOURCE_TIME] = safeNumber(time, 0);
    this.anim[o + ANIM_RESOURCE_SPEED] = safeNumber(speed, 1);
    this.flags[id] |= FLAGS.RESOURCE | FLAGS.DIRTY;
    return this;
  }

  setNoiseTint(id, amplitude, frequency, seed) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureAnim();
    this._ensureSeed();

    const o = id * ANIM_STRIDE;
    this.anim[o + ANIM_NOISE_AMPLITUDE] = safeNumber(amplitude, 0);
    this.anim[o + ANIM_NOISE_FREQUENCY] = safeNumber(frequency, 0.05);
    this.anim[o + ANIM_NOISE_SEED] = safeNumber(seed, 0);
    this.seed[id] = safeNumber(seed, this.seed[id]) >>> 0;
    this.flags[id] |= FLAGS.NOISE | FLAGS.DIRTY;
    return this;
  }

  addPalette(colors, options) {
    const resource = new Palette(colors, options, this.ArrayType);
    let id;

    if (this.paletteFree.length > 0) {
      id = this.paletteFree.pop();
      this.palettes[id] = resource;
    } else {
      id = this.palettes.length;
      this.palettes.push(resource);
    }

    return id;
  }

  removePalette(id) {
    if (id < 0 || id >= this.palettes.length || !this.palettes[id]) {
      return false;
    }

    this.palettes[id].alive = false;
    this.paletteFree.push(id);
    return true;
  }

  addGradient(stops, options) {
    const resource = new Gradient(stops, options, this.ArrayType);
    let id;

    if (this.gradientFree.length > 0) {
      id = this.gradientFree.pop();
      this.gradients[id] = resource;
    } else {
      id = this.gradients.length;
      this.gradients.push(resource);
    }

    return id;
  }

  removeGradient(id) {
    if (id < 0 || id >= this.gradients.length || !this.gradients[id]) {
      return false;
    }

    this.gradients[id].alive = false;
    this.gradientFree.push(id);
    return true;
  }

  addLut(size, data, options) {
    const resource = new Lut3D(size, data, options, this.ArrayType);
    let id;

    if (this.lutFree.length > 0) {
      id = this.lutFree.pop();
      this.luts[id] = resource;
    } else {
      id = this.luts.length;
      this.luts.push(resource);
    }

    return id;
  }

  removeLut(id) {
    if (id < 0 || id >= this.luts.length || !this.luts[id]) {
      return false;
    }

    this.luts[id].alive = false;
    this.lutFree.push(id);
    return true;
  }

  _processRange(start, end, dt) {
    const flags = this.flags;
    const anim = this.anim;
    const lod = this.lod;
    const noise3D = this.noise3D;
    const gradients = this.gradients;
    const palettes = this.palettes;
    const time = this.simTime;

    for (let id = start; id < end; ++id) {
      if (!this._isActive(id)) {
        continue;
      }

      const f = flags[id];
      const level = lod ? lod[id] : 0;

      if ((f & FLAGS.RESOURCE) !== 0 && anim) {
        const o = id * ANIM_STRIDE;
        const rid = anim[o + ANIM_RESOURCE_ID] | 0;
        const type = anim[o + ANIM_RESOURCE_TYPE] | 0;

        anim[o + ANIM_RESOURCE_TIME] += anim[o + ANIM_RESOURCE_SPEED] * dt;
        const t = anim[o + ANIM_RESOURCE_TIME];

        if (type === RESOURCE_TYPE_GRADIENT) {
          if (rid >= 0 && gradients[rid] && gradients[rid].alive) {
            gradients[rid].sample(t, _tmpColor4, 0);
            this.r[id] = _tmpColor4[0];
            this.g[id] = _tmpColor4[1];
            this.b[id] = _tmpColor4[2];
            this.a[id] = _tmpColor4[3];

            if (this.hue) {
              this._syncHsvFromLinear(id);
            }
          }
        } else if (type === RESOURCE_TYPE_PALETTE) {
          if (rid >= 0 && palettes[rid] && palettes[rid].alive) {
            palettes[rid].sample(t, _tmpColor4, 0);
            this.r[id] = _tmpColor4[0];
            this.g[id] = _tmpColor4[1];
            this.b[id] = _tmpColor4[2];
            this.a[id] = _tmpColor4[3];

            if (this.hue) {
              this._syncHsvFromLinear(id);
            }
          }
        }
      }

      if ((f & FLAGS.ANIMATE_HUE) !== 0 && level < 2 && anim) {
        const o = id * ANIM_STRIDE;

        if (!this.hue) {
          this._ensureHsv();
        }

        this.hue[id] = modulo(this.hue[id] + anim[o + ANIM_SPEED] * dt, 1);
        this._reconstructLinearFromHsv(id);
      }

      if ((f & FLAGS.PULSE) !== 0 && level < 1 && anim) {
        const o = id * ANIM_STRIDE;
        const amp = anim[o + ANIM_PULSE_AMPLITUDE];
        const freq = anim[o + ANIM_PULSE_FREQUENCY];
        const phase = anim[o + ANIM_PHASE];
        const scale = 1 + amp * Math.sin(time * freq + phase);

        if (this.hue) {
          this.val[id] = clamp(this.val[id] * scale, 0, 1);
          this._reconstructLinearFromHsv(id);
        } else {
          this.r[id] = clamp(this.r[id] * scale, 0, 1);
          this.g[id] = clamp(this.g[id] * scale, 0, 1);
          this.b[id] = clamp(this.b[id] * scale, 0, 1);
        }
      }

      if ((f & FLAGS.NOISE) !== 0 && level < 1 && anim) {
        const o = id * ANIM_STRIDE;
        const amp = anim[o + ANIM_NOISE_AMPLITUDE];
        const freq = anim[o + ANIM_NOISE_FREQUENCY];
        const seed = anim[o + ANIM_NOISE_SEED] * 0.0001 + (this.seed ? this.seed[id] * 0.0001 : hash3i(id, 3, 7) * 0.0001);

        const n = noise3D(id * freq + time * 0.17 + seed, time * 0.31 + seed, id * 0.011 + seed);
        const scale = 1 + amp * n;

        if (this.hue) {
          this.val[id] = clamp(this.val[id] * scale, 0, 1);
          this._reconstructLinearFromHsv(id);
        } else {
          this.r[id] = clamp(this.r[id] * scale, 0, 1);
          this.g[id] = clamp(this.g[id] * scale, 0, 1);
          this.b[id] = clamp(this.b[id] * scale, 0, 1);
        }
      }

      flags[id] &= ~FLAGS.DIRTY;
    }
  }

  update(dt, budgetMs) {
    dt = safeNumber(dt, 0);

    if (dt <= 0) {
      return true;
    }

    if (this.onBeforeUpdate) {
      this.onBeforeUpdate(this, dt, this.context);
    }

    const budget = budgetMs === undefined ? this.budgetMs : budgetMs;
    const startTime = NOW();
    const count = this.count;

    this.simTime += dt;

    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processRange(i, end, dt);
      i = end;

      if (budget > 0 && NOW() - startTime > budget) {
        this.cursor = i;

        if (this.onAfterUpdate) {
          this.onAfterUpdate(this, dt, false, this.context);
        }

        return false;
      }
    }

    this.cursor = 0;

    if (this.onAfterUpdate) {
      this.onAfterUpdate(this, dt, true, this.context);
    }

    return true;
  }

  async updateAsync(dt, budgetMs) {
    dt = safeNumber(dt, 0);

    if (dt <= 0) {
      return true;
    }

    if (this.onBeforeUpdate) {
      this.onBeforeUpdate(this, dt, this.context);
    }

    const budget = budgetMs === undefined ? this.budgetMs : budgetMs;
    const startTime = NOW();
    const count = this.count;

    this.simTime += dt;

    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processRange(i, end, dt);
      i = end;

      if (budget > 0 && NOW() - startTime > budget) {
        this.cursor = i;
        await _yieldFrame();

        if (this.onAfterUpdate) {
          this.onAfterUpdate(this, dt, false, this.context);
        }

        return false;
      }
    }

    this.cursor = 0;

    if (this.onAfterUpdate) {
      this.onAfterUpdate(this, dt, true, this.context);
    }

    return true;
  }

  getColor(id, out, space) {
    space = space === undefined ? this.outputSpace : space | 0;

    if (!this._isAlive(id)) {
      if (out) {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
        out[3] = 1;
      }

      return out;
    }

    convertFromWorkingLinear(space, this.r[id], this.g[id], this.b[id], _tmpOut4, 0);

    if (out) {
      out[0] = _tmpOut4[0];
      out[1] = _tmpOut4[1];
      out[2] = _tmpOut4[2];

      if (out.length > 3) {
        out[3] = this.a[id];
      }

      return out;
    }

    if (vec4 && typeof vec4.fromValues === "function") {
      return vec4.fromValues(_tmpOut4[0], _tmpOut4[1], _tmpOut4[2], this.a[id]);
    }

    return {
      r: _tmpOut4[0],
      g: _tmpOut4[1],
      b: _tmpOut4[2],
      a: this.a[id]
    };
  }

  getLinearColor(id, out) {
    return this.getColor(id, out, COLOR_SPACE.LINEAR_SRGB);
  }

  getSRGBColor(id, out) {
    return this.getColor(id, out, COLOR_SPACE.SRGB);
  }

  getHex(id) {
    if (!this._isAlive(id)) {
      return 0;
    }

    convertFromWorkingLinear(COLOR_SPACE.SRGB, this.r[id], this.g[id], this.b[id], _tmpOut4, 0);

    const r = Math.round(clamp(_tmpOut4[0], 0, 1) * 255) & 255;
    const g = Math.round(clamp(_tmpOut4[1], 0, 1) * 255) & 255;
    const b = Math.round(clamp(_tmpOut4[2], 0, 1) * 255) & 255;

    return (r << 16) | (g << 8) | b;
  }

  getHSV(id, out) {
    return this.getColor(id, out, COLOR_SPACE.HSV);
  }

  getHSL(id, out) {
    return this.getColor(id, out, COLOR_SPACE.HSL);
  }

  getOKLab(id, out) {
    return this.getColor(id, out, COLOR_SPACE.OKLAB);
  }

  getLab(id, out) {
    return this.getColor(id, out, COLOR_SPACE.LAB_D65);
  }

  getXYZ(id, out) {
    return this.getColor(id, out, COLOR_SPACE.XYZ_D65);
  }

  getScalar(id, name) {
    if (!this._isAlive(id)) {
      return _defaultScalar(name);
    }

    const arr = this[name];
    return arr ? arr[id] : _defaultScalar(name);
  }

  getVec3(id, name, out) {
    if (!this._isAlive(id)) {
      if (out) {
        _defaultVec3(name, out, 0);
        return out;
      }

      const tmp = new Float64Array(3);
      _defaultVec3(name, tmp, 0);
      return { x: tmp[0], y: tmp[1], z: tmp[2] };
    }

    const arr = this[name];

    if (!arr) {
      if (out) {
        _defaultVec3(name, out, 0);
        return out;
      }

      const tmp = new Float64Array(3);
      _defaultVec3(name, tmp, 0);
      return { x: tmp[0], y: tmp[1], z: tmp[2] };
    }

    const o = id * 3;

    if (out) {
      out[0] = arr[o];
      out[1] = arr[o + 1];
      out[2] = arr[o + 2];
      return out;
    }

    if (vec3 && typeof vec3.fromValues === "function") {
      return vec3.fromValues(arr[o], arr[o + 1], arr[o + 2]);
    }

    return { x: arr[o], y: arr[o + 1], z: arr[o + 2] };
  }

  applyLut(id, lutId, out) {
    if (!this._isAlive(id)) {
      return this;
    }

    const lut = this.luts[lutId];

    if (!lut || !lut.alive) {
      return this;
    }

    lut.sample(this.r[id], this.g[id], this.b[id], _tmpColor4, 0);
    this.r[id] = _tmpColor4[0];
    this.g[id] = _tmpColor4[1];
    this.b[id] = _tmpColor4[2];

    if (this.hue) {
      this._syncHsvFromLinear(id);
    }

    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  toneMapRange(start, end, mapper, exposure) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const m = mapper === undefined ? this.toneMapper : mapper | 0;
    const e = exposure === undefined ? this.exposure : exposure;

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      toneMapLinear(this.r[id], this.g[id], this.b[id], m, e, _tmpColor4, 0);
      this.r[id] = _tmpColor4[0];
      this.g[id] = _tmpColor4[1];
      this.b[id] = _tmpColor4[2];

      if (this.hue) {
        this._syncHsvFromLinear(id);
      }

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  exposureRange(start, end, multiplier) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const m = Math.max(0, safeNumber(multiplier, 1));

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      this.r[id] *= m;
      this.g[id] *= m;
      this.b[id] *= m;

      if (this.hue) {
        this._syncHsvFromLinear(id);
      }

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  gammaRange(start, end, gamma) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const g = Math.max(EPS, safeNumber(gamma, 1));
    const inv = 1 / g;

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      this.r[id] = Math.pow(Math.max(0, this.r[id]), inv);
      this.g[id] = Math.pow(Math.max(0, this.g[id]), inv);
      this.b[id] = Math.pow(Math.max(0, this.b[id]), inv);

      if (this.hue) {
        this._syncHsvFromLinear(id);
      }

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  hueShiftRange(start, end, shift) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    this._ensureHsv();

    const s = safeNumber(shift, 0);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      this.hue[id] = modulo(this.hue[id] + s, 1);
      this._reconstructLinearFromHsv(id);
    }

    return this;
  }

  saturateRange(start, end, amount) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    this._ensureHsv();

    const a = Math.max(0, safeNumber(amount, 1));

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      this.sat[id] = clamp(this.sat[id] * a, 0, 1);
      this._reconstructLinearFromHsv(id);
    }

    return this;
  }

  valueRange(start, end, amount) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    this._ensureHsv();

    const a = Math.max(0, safeNumber(amount, 1));

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      this.val[id] = clamp(this.val[id] * a, 0, 1);
      this._reconstructLinearFromHsv(id);
    }

    return this;
  }

  lerpRange(start, end, r, g, b, a, t, space) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    space = space === undefined ? this.defaultInputSpace : space | 0;
    convertToWorkingLinear(space, r, g, b, _tmpColor4, 0);

    const f = clamp(safeNumber(t, 1), 0, 1);
    const alpha = clamp(safeNumber(a, 1), 0, 1);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      this.r[id] = lerp(this.r[id], _tmpColor4[0], f);
      this.g[id] = lerp(this.g[id], _tmpColor4[1], f);
      this.b[id] = lerp(this.b[id], _tmpColor4[2], f);
      this.a[id] = lerp(this.a[id], alpha, f);

      if (this.hue) {
        this._syncHsvFromLinear(id);
      }

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  mixRange(start, end, other, t) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const f = clamp(safeNumber(t, 0.5), 0, 1);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id) || !this._isAlive(other)) {
        continue;
      }

      this.r[id] = lerp(this.r[id], this.r[other], f);
      this.g[id] = lerp(this.g[id], this.g[other], f);
      this.b[id] = lerp(this.b[id], this.b[other], f);
      this.a[id] = lerp(this.a[id], this.a[other], f);

      if (this.hue) {
        this._syncHsvFromLinear(id);
      }

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  fillGradientRange(start, end, gradientId, startT, endT) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const gradient = this.gradients[gradientId];

    if (!gradient || !gradient.alive || end <= start) {
      return this;
    }

    const t0 = safeNumber(startT, 0);
    const t1 = safeNumber(endT, 1);
    const span = end - start;

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      const t = span > 1 ? t0 + (t1 - t0) * ((id - start) / (span - 1)) : t0;
      gradient.sample(t, _tmpColor4, 0);

      this.r[id] = _tmpColor4[0];
      this.g[id] = _tmpColor4[1];
      this.b[id] = _tmpColor4[2];
      this.a[id] = _tmpColor4[3];

      if (this.hue) {
        this._syncHsvFromLinear(id);
      }

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  fillPaletteRange(start, end, paletteId, startT, endT) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const palette = this.palettes[paletteId];

    if (!palette || !palette.alive || end <= start) {
      return this;
    }

    const t0 = safeNumber(startT, 0);
    const t1 = safeNumber(endT, 1);
    const span = end - start;

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      const t = span > 1 ? t0 + (t1 - t0) * ((id - start) / (span - 1)) : t0;
      palette.sample(t, _tmpColor4, 0);

      this.r[id] = _tmpColor4[0];
      this.g[id] = _tmpColor4[1];
      this.b[id] = _tmpColor4[2];
      this.a[id] = _tmpColor4[3];

      if (this.hue) {
        this._syncHsvFromLinear(id);
      }

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  convertRange(start, end, fromSpace, toSpace) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      convertFromWorkingLinear(fromSpace | 0, this.r[id], this.g[id], this.b[id], _tmpColor4, 0);
      convertToWorkingLinear(toSpace | 0, _tmpColor4[0], _tmpColor4[1], _tmpColor4[2], _tmpColor4, 0);

      this.r[id] = _tmpColor4[0];
      this.g[id] = _tmpColor4[1];
      this.b[id] = _tmpColor4[2];

      if (this.hue) {
        this._syncHsvFromLinear(id);
      }

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  getMaterialPreset(id, style, options) {
    options = options || {};
    style = safeNumber(style, this.materialStyle) | 0;

    const base = {
      color: this.getHex(id),
      colorLinear: this.getLinearColor(id),
      colorSRGB: this.getSRGBColor(id),
      emissive: this.getVec3(id, "emissive"),
      emissiveIntensity: this.getScalar(id, "emissiveIntensity"),
      roughness: this.getScalar(id, "roughness"),
      metalness: this.getScalar(id, "metalness"),
      clearcoat: this.getScalar(id, "clearcoat"),
      clearcoatRoughness: this.getScalar(id, "clearcoatRoughness"),
      sheen: this.getScalar(id, "sheen"),
      sheenColor: this.getVec3(id, "sheenColor"),
      sheenRoughness: this.getScalar(id, "sheenRoughness"),
      transmission: this.getScalar(id, "transmission"),
      thickness: this.getScalar(id, "thickness"),
      attenuationColor: this.getVec3(id, "attenuationColor"),
      attenuationDistance: this.getScalar(id, "attenuationDistance"),
      ior: this.getScalar(id, "ior"),
      specularIntensity: this.getScalar(id, "specularIntensity"),
      specularColor: this.getVec3(id, "specularColor"),
      anisotropy: this.getScalar(id, "anisotropy"),
      anisotropyRotation: this.getScalar(id, "anisotropyRotation"),
      iridescence: this.getScalar(id, "iridescence"),
      iridescenceIOR: this.getScalar(id, "iridescenceIOR"),
      envMapIntensity: this.getScalar(id, "envMapIntensity"),
      lightMapIntensity: this.getScalar(id, "lightMapIntensity"),
      aoMapIntensity: this.getScalar(id, "aoMapIntensity"),
      opacity: this.getScalar(id, "opacity"),
      transparent: this.getScalar(id, "opacity") < 1,
      depthWrite: this.getScalar(id, "opacity") >= 1,
      toneMapped: options.toneMapped === undefined ? true : !!options.toneMapped,
      flatShading: false,
      outlineWidth: this.getScalar(id, "outlineWidth"),
      outlineColor: this.getVec3(id, "outlineColor"),
      toonSteps: this.getScalar(id, "toonSteps"),
      shadingModel: "physical"
    };

    if (style === MATERIAL_STYLE.ANIME_FLAT) {
      base.flatShading = true;
      base.roughness = 1;
      base.metalness = 0;
      base.clearcoat = 0;
      base.sheen = 0;
      base.transmission = 0;
      base.iridescence = 0;
      base.anisotropy = 0;
      base.specularIntensity = 0;
      base.envMapIntensity = 0;
      base.shadingModel = "toon";
      base.toonSteps = Math.max(2, base.toonSteps | 0);
      base.outlineWidth = base.outlineWidth > 0 ? base.outlineWidth : 0.02;
    } else if (style === MATERIAL_STYLE.SEMI_REALISTIC) {
      const blend = clamp(safeNumber(options.semiBlend, 0.5), 0, 1);
      base.flatShading = blend < 0.35;
      base.roughness = lerp(1, base.roughness, blend);
      base.metalness = lerp(0, base.metalness, blend);
      base.clearcoat = lerp(0, base.clearcoat, blend);
      base.sheen = lerp(0, base.sheen, blend);
      base.transmission = lerp(0, base.transmission, blend);
      base.iridescence = lerp(0, base.iridescence, blend);
      base.anisotropy = lerp(0, base.anisotropy, blend);
      base.specularIntensity = lerp(0.2, base.specularIntensity, blend);
      base.envMapIntensity = lerp(0.2, base.envMapIntensity, blend);
      base.shadingModel = blend > 0.65 ? "physical" : "toon";
      base.toonSteps = Math.max(2, Math.round(lerp(3, 8, blend)));
      base.outlineWidth = lerp(0.02, base.outlineWidth, blend);
    } else if (style === MATERIAL_STYLE.PBR_REALISTIC) {
      base.shadingModel = "physical";
      base.flatShading = false;
      base.clearcoat = Math.max(base.clearcoat, 0.05);
      base.sheen = Math.max(base.sheen, 0.02);
      base.specularIntensity = Math.max(base.specularIntensity, 0.5);
      base.envMapIntensity = Math.max(base.envMapIntensity, 1);
    } else if (style === MATERIAL_STYLE.FULL_PBR) {
      base.shadingModel = "physical";
      base.flatShading = false;
      base.clearcoat = Math.max(base.clearcoat, 0.2);
      base.clearcoatRoughness = clamp(base.clearcoatRoughness, 0, 1);
      base.sheen = Math.max(base.sheen, 0.1);
      base.transmission = Math.max(base.transmission, 0.01);
      base.thickness = Math.max(base.thickness, 0.01);
      base.iridescence = Math.max(base.iridescence, 0.01);
      base.anisotropy = Math.max(base.anisotropy, 0.01);
      base.specularIntensity = Math.max(base.specularIntensity, 1);
      base.envMapIntensity = Math.max(base.envMapIntensity, 1);
    }

    if (options.overrides) {
      const keys = Object.keys(options.overrides);

      for (let i = 0; i < keys.length; ++i) {
        base[keys[i]] = options.overrides[keys[i]];
      }
    }

    return base;
  }

  blendMaterialPresets(a, b, t) {
    const f = clamp(safeNumber(t, 0.5), 0, 1);
    const out = {};

    const keys = Object.keys(a);

    for (let i = 0; i < keys.length; ++i) {
      const key = keys[i];
      const av = a[key];
      const bv = b ? b[key] : av;

      if (_isFiniteNumber(av) && _isFiniteNumber(bv)) {
        out[key] = lerp(av, bv, f);
      } else if (av && typeof av === "object" && bv && typeof bv === "object") {
        out[key] = {
          x: lerp(safeNumber(av.x, safeNumber(av[0], 0)), safeNumber(bv.x, safeNumber(bv[0], 0)), f),
          y: lerp(safeNumber(av.y, safeNumber(av[1], 0)), safeNumber(bv.y, safeNumber(bv[1], 0)), f),
          z: lerp(safeNumber(av.z, safeNumber(av[2], 0)), safeNumber(bv.z, safeNumber(bv[2], 0)), f)
        };
      } else {
        out[key] = f < 0.5 ? av : bv;
      }
    }

    return out;
  }

  applyToMaterial(id, material, options) {
    if (!material || !this._isAlive(id)) {
      return this;
    }

    options = options || {};

    const preset = this.getMaterialPreset(id, options.style, options);

    if (material.color) {
      if (typeof material.color.setRGB === "function") {
        material.color.setRGB(preset.colorLinear[0], preset.colorLinear[1], preset.colorLinear[2]);
      } else if (typeof material.color.setHex === "function") {
        material.color.setHex(preset.color);
      } else {
        material.color.r = preset.colorLinear[0];
        material.color.g = preset.colorLinear[1];
        material.color.b = preset.colorLinear[2];
      }
    }

    if (material.emissive) {
      if (typeof material.emissive.setRGB === "function") {
        material.emissive.setRGB(preset.emissive.x, preset.emissive.y, preset.emissive.z);
      } else {
        material.emissive.r = preset.emissive.x;
        material.emissive.g = preset.emissive.y;
        material.emissive.b = preset.emissive.z;
      }
    }

    const scalarKeys = [
      "emissiveIntensity",
      "roughness",
      "metalness",
      "clearcoat",
      "clearcoatRoughness",
      "sheen",
      "sheenRoughness",
      "transmission",
      "thickness",
      "ior",
      "specularIntensity",
      "anisotropy",
      "anisotropyRotation",
      "iridescence",
      "iridescenceIOR",
      "attenuationDistance",
      "envMapIntensity",
      "lightMapIntensity",
      "aoMapIntensity",
      "opacity",
      "transparent",
      "depthWrite",
      "toneMapped",
      "flatShading"
    ];

    for (let i = 0; i < scalarKeys.length; ++i) {
      const key = scalarKeys[i];

      if (material[key] !== undefined) {
        material[key] = preset[key];
      }
    }

    if (material.sheenColor) {
      if (typeof material.sheenColor.setRGB === "function") {
        material.sheenColor.setRGB(preset.sheenColor.x, preset.sheenColor.y, preset.sheenColor.z);
      } else {
        material.sheenColor.r = preset.sheenColor.x;
        material.sheenColor.g = preset.sheenColor.y;
        material.sheenColor.b = preset.sheenColor.z;
      }
    }

    if (material.specularColor) {
      if (typeof material.specularColor.setRGB === "function") {
        material.specularColor.setRGB(preset.specularColor.x, preset.specularColor.y, preset.specularColor.z);
      } else {
        material.specularColor.r = preset.specularColor.x;
        material.specularColor.g = preset.specularColor.y;
        material.specularColor.b = preset.specularColor.z;
      }
    }

    if (material.attenuationColor) {
      if (typeof material.attenuationColor.setRGB === "function") {
        material.attenuationColor.setRGB(preset.attenuationColor.x, preset.attenuationColor.y, preset.attenuationColor.z);
      } else {
        material.attenuationColor.r = preset.attenuationColor.x;
        material.attenuationColor.g = preset.attenuationColor.y;
        material.attenuationColor.b = preset.attenuationColor.z;
      }
    }

    if (material.uniforms) {
      const uniformMap = {
        color: preset.colorLinear,
        emissive: [preset.emissive.x, preset.emissive.y, preset.emissive.z],
        emissiveIntensity: preset.emissiveIntensity,
        roughness: preset.roughness,
        metalness: preset.metalness,
        clearcoat: preset.clearcoat,
        clearcoatRoughness: preset.clearcoatRoughness,
        sheen: preset.sheen,
        sheenRoughness: preset.sheenRoughness,
        transmission: preset.transmission,
        thickness: preset.thickness,
        ior: preset.ior,
        specularIntensity: preset.specularIntensity,
        anisotropy: preset.anisotropy,
        iridescence: preset.iridescence,
        envMapIntensity: preset.envMapIntensity,
        opacity: preset.opacity
      };

      const keys = Object.keys(uniformMap);

      for (let i = 0; i < keys.length; ++i) {
        const key = keys[i];
        const uniform = material.uniforms[key];

        if (!uniform) {
          continue;
        }

        const value = uniformMap[key];

        if (value && value.length >= 3 && uniform.value && typeof uniform.value.set === "function") {
          uniform.value.set(value[0], value[1], value[2]);
        } else if (typeof value === "number") {
          uniform.value = value;
        } else if (uniform.value && typeof uniform.value === "object") {
          uniform.value.x = value[0];
          uniform.value.y = value[1];
          uniform.value.z = value[2];
        } else {
          uniform.value = value;
        }
      }
    }

    if (typeof material.needsUpdate !== undefined) {
      material.needsUpdate = true;
    }

    return this;
  }

  _writeScalarAttribute(attribute, source, first, count, defaultValue) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 1;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(attribute.count, this.count)
      : Math.min(start + count, this.count);

    if (!source) {
      const def = safeNumber(defaultValue, 0);

      for (let i = start; i < end; ++i) {
        for (let k = 0; k < itemSize; ++k) {
          array[i * itemSize + k] = def;
        }
      }
    } else {
      for (let i = start; i < end; ++i) {
        array[i * itemSize] = source[i];
      }
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  _writeVec3Attribute(attribute, source, first, count, defaultX, defaultY, defaultZ) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 3;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(attribute.count, this.count)
      : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      const ao = i * itemSize;

      if (source) {
        const so = i * 3;
        array[ao] = source[so];
        array[ao + 1] = source[so + 1];
        array[ao + 2] = source[so + 2];
      } else {
        array[ao] = defaultX;
        array[ao + 1] = defaultY;
        array[ao + 2] = defaultZ;
      }
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeColorAttribute(attribute, first, count, space) {
    if (!attribute || !attribute.array) {
      return this;
    }

    space = space === undefined ? this.outputSpace : space | 0;

    const array = attribute.array;
    const itemSize = attribute.itemSize || 3;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(attribute.count, this.count)
      : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      convertFromWorkingLinear(space, this.r[i], this.g[i], this.b[i], _tmpOut4, 0);

      const ao = i * itemSize;
      array[ao] = _tmpOut4[0];
      array[ao + 1] = _tmpOut4[1];
      array[ao + 2] = _tmpOut4[2];

      if (itemSize > 3) {
        array[ao + 3] = this.a[i];
      }
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeEmissiveAttribute(attribute, first, count) {
    return this._writeVec3Attribute(attribute, this.emissive, first, count, 0, 0, 0);
  }

  writeRoughnessAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.roughness, first, count, 0.5);
  }

  writeMetalnessAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.metalness, first, count, 0);
  }

  writeEmissiveIntensityAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.emissiveIntensity, first, count, 0);
  }

  writeClearcoatAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.clearcoat, first, count, 0);
  }

  writeClearcoatRoughnessAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.clearcoatRoughness, first, count, 0.1);
  }

  writeSheenAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.sheen, first, count, 0);
  }

  writeSheenRoughnessAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.sheenRoughness, first, count, 0.5);
  }

  writeSheenColorAttribute(attribute, first, count) {
    return this._writeVec3Attribute(attribute, this.sheenColor, first, count, 1, 1, 1);
  }

  writeTransmissionAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.transmission, first, count, 0);
  }

  writeThicknessAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.thickness, first, count, 0);
  }

  writeIorAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.ior, first, count, 1.5);
  }

  writeSpecularIntensityAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.specularIntensity, first, count, 1);
  }

  writeSpecularColorAttribute(attribute, first, count) {
    return this._writeVec3Attribute(attribute, this.specularColor, first, count, 1, 1, 1);
  }

  writeAnisotropyAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.anisotropy, first, count, 0);
  }

  writeAnisotropyRotationAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.anisotropyRotation, first, count, 0);
  }

  writeIridescenceAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.iridescence, first, count, 0);
  }

  writeIridescenceIORAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.iridescenceIOR, first, count, 1.3);
  }

  writeAttenuationDistanceAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.attenuationDistance, first, count, Infinity);
  }

  writeAttenuationColorAttribute(attribute, first, count) {
    return this._writeVec3Attribute(attribute, this.attenuationColor, first, count, 1, 1, 1);
  }

  writeEnvMapIntensityAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.envMapIntensity, first, count, 1);
  }

  writeOpacityAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.opacity, first, count, 1);
  }

  writeOutlineWidthAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.outlineWidth, first, count, 0);
  }

  writeOutlineColorAttribute(attribute, first, count) {
    return this._writeVec3Attribute(attribute, this.outlineColor, first, count, 1, 1, 1);
  }

  writeToonStepsAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.toonSteps, first, count, 3);
  }

  writeLODAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.lod, first, count, 0);
  }

  writeHueAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.hue, first, count, 0);
  }

  writeSaturationAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.sat, first, count, 1);
  }

  writeValueAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.val, first, count, 1);
  }

  syncGeometry(geometry, options) {
    if (!geometry || !geometry.attributes) {
      return this;
    }

    options = options || {};

    const first = options.first === undefined ? 0 : options.first | 0;
    const count = options.count === undefined
      ? this.count
      : Math.min(options.count | 0, this.count);

    if (options.color !== false && geometry.attributes.color) {
      this.writeColorAttribute(geometry.attributes.color, first, count, options.colorSpace);
    }

    if (options.emissive !== false && geometry.attributes.emissive) {
      this.writeEmissiveAttribute(geometry.attributes.emissive, first, count);
    }

    if (options.roughness !== false && geometry.attributes.roughness) {
      this.writeRoughnessAttribute(geometry.attributes.roughness, first, count);
    }

    if (options.metalness !== false && geometry.attributes.metalness) {
      this.writeMetalnessAttribute(geometry.attributes.metalness, first, count);
    }

    if (options.emissiveIntensity !== false && geometry.attributes.emissiveIntensity) {
      this.writeEmissiveIntensityAttribute(geometry.attributes.emissiveIntensity, first, count);
    }

    if (options.clearcoat !== false && geometry.attributes.clearcoat) {
      this.writeClearcoatAttribute(geometry.attributes.clearcoat, first, count);
    }

    if (options.clearcoatRoughness !== false && geometry.attributes.clearcoatRoughness) {
      this.writeClearcoatRoughnessAttribute(geometry.attributes.clearcoatRoughness, first, count);
    }

    if (options.sheen !== false && geometry.attributes.sheen) {
      this.writeSheenAttribute(geometry.attributes.sheen, first, count);
    }

    if (options.sheenRoughness !== false && geometry.attributes.sheenRoughness) {
      this.writeSheenRoughnessAttribute(geometry.attributes.sheenRoughness, first, count);
    }

    if (options.sheenColor !== false && geometry.attributes.sheenColor) {
      this.writeSheenColorAttribute(geometry.attributes.sheenColor, first, count);
    }

    if (options.transmission !== false && geometry.attributes.transmission) {
      this.writeTransmissionAttribute(geometry.attributes.transmission, first, count);
    }

    if (options.thickness !== false && geometry.attributes.thickness) {
      this.writeThicknessAttribute(geometry.attributes.thickness, first, count);
    }

    if (options.ior !== false && geometry.attributes.ior) {
      this.writeIorAttribute(geometry.attributes.ior, first, count);
    }

    if (options.specularIntensity !== false && geometry.attributes.specularIntensity) {
      this.writeSpecularIntensityAttribute(geometry.attributes.specularIntensity, first, count);
    }

    if (options.specularColor !== false && geometry.attributes.specularColor) {
      this.writeSpecularColorAttribute(geometry.attributes.specularColor, first, count);
    }

    if (options.anisotropy !== false && geometry.attributes.anisotropy) {
      this.writeAnisotropyAttribute(geometry.attributes.anisotropy, first, count);
    }

    if (options.anisotropyRotation !== false && geometry.attributes.anisotropyRotation) {
      this.writeAnisotropyRotationAttribute(geometry.attributes.anisotropyRotation, first, count);
    }

    if (options.iridescence !== false && geometry.attributes.iridescence) {
      this.writeIridescenceAttribute(geometry.attributes.iridescence, first, count);
    }

    if (options.iridescenceIOR !== false && geometry.attributes.iridescenceIOR) {
      this.writeIridescenceIORAttribute(geometry.attributes.iridescenceIOR, first, count);
    }

    if (options.attenuationDistance !== false && geometry.attributes.attenuationDistance) {
      this.writeAttenuationDistanceAttribute(geometry.attributes.attenuationDistance, first, count);
    }

    if (options.attenuationColor !== false && geometry.attributes.attenuationColor) {
      this.writeAttenuationColorAttribute(geometry.attributes.attenuationColor, first, count);
    }

    if (options.envMapIntensity !== false && geometry.attributes.envMapIntensity) {
      this.writeEnvMapIntensityAttribute(geometry.attributes.envMapIntensity, first, count);
    }

    if (options.opacity !== false && geometry.attributes.opacity) {
      this.writeOpacityAttribute(geometry.attributes.opacity, first, count);
    }

    if (options.outlineWidth !== false && geometry.attributes.outlineWidth) {
      this.writeOutlineWidthAttribute(geometry.attributes.outlineWidth, first, count);
    }

    if (options.outlineColor !== false && geometry.attributes.outlineColor) {
      this.writeOutlineColorAttribute(geometry.attributes.outlineColor, first, count);
    }

    if (options.toonSteps !== false && geometry.attributes.toonSteps) {
      this.writeToonStepsAttribute(geometry.attributes.toonSteps, first, count);
    }

    if (options.lod !== false && geometry.attributes.lod) {
      this.writeLODAttribute(geometry.attributes.lod, first, count);
    }

    if (options.hue !== false && geometry.attributes.hue) {
      this.writeHueAttribute(geometry.attributes.hue, first, count);
    }

    if (options.saturation !== false && geometry.attributes.saturation) {
      this.writeSaturationAttribute(geometry.attributes.saturation, first, count);
    }

    if (options.value !== false && geometry.attributes.value) {
      this.writeValueAttribute(geometry.attributes.value, first, count);
    }

    return this;
  }

  stats() {
    let alive = 0;
    let enabled = 0;
    let paused = 0;
    let animated = 0;
    let dirty = 0;

    for (let i = 0; i < this.count; ++i) {
      const f = this.flags[i];

      if ((f & FLAGS.ALIVE) !== 0) {
        ++alive;

        if ((f & FLAGS.ENABLED) !== 0) {
          ++enabled;
        }

        if ((f & FLAGS.PAUSED) !== 0) {
          ++paused;
        }

        if ((f & (FLAGS.ANIMATE_HUE | FLAGS.PULSE | FLAGS.RESOURCE | FLAGS.NOISE)) !== 0) {
          ++animated;
        }

        if ((f & FLAGS.DIRTY) !== 0) {
          ++dirty;
        }
      }
    }

    let palettesAlive = 0;

    for (let i = 0; i < this.palettes.length; ++i) {
      if (this.palettes[i] && this.palettes[i].alive) {
        ++palettesAlive;
      }
    }

    let gradientsAlive = 0;

    for (let i = 0; i < this.gradients.length; ++i) {
      if (this.gradients[i] && this.gradients[i].alive) {
        ++gradientsAlive;
      }
    }

    let lutsAlive = 0;

    for (let i = 0; i < this.luts.length; ++i) {
      if (this.luts[i] && this.luts[i].alive) {
        ++lutsAlive;
      }
    }

    return {
      capacity: this.capacity,
      count: this.count,
      alive: alive,
      enabled: enabled,
      paused: paused,
      animated: animated,
      dirty: dirty,
      free: this.freeCount,
      palettes: palettesAlive,
      gradients: gradientsAlive,
      luts: lutsAlive,
      cursor: this.cursor,
      simTime: this.simTime,
      precision: this.precision,
      chunkSize: this.chunkSize,
      budgetMs: this.budgetMs,
      outputSpace: this.outputSpace,
      toneMapper: this.toneMapper,
      materialStyle: this.materialStyle
    };
  }
}

function createColorSystem(options) {
  return new ColorSystem(options);
}

export {
  ColorSystem,
  createColorSystem,
  Palette,
  Gradient,
  Lut3D,
  ScratchPool,
  COLOR_SPACE,
  MATERIAL_STYLE,
  TONE_MAPPER,
  INTERPOLATION,
  BLEND_MODE,
  FLAGS,
  NAMED_COLORS,
  parseColor,
  srgbToLinearExact,
  linearToSrgbExact,
  srgbToLinearFast,
  linearToSrgbFast,
  convertToWorkingLinear,
  convertFromWorkingLinear,
  linearSrgbToXyz,
  xyzToLinearSrgb,
  xyzToLab,
  labToXyz,
  linearSrgbToOklab,
  oklabToLinearSrgb,
  rgbToHsv,
  hsvToRgb,
  rgbToHsl,
  hslToRgb,
  toneMapLinear,
  resolveNoise3D,
  fallbackValueNoise3D,
  detectMobileBudget
};

export default ColorSystem;

