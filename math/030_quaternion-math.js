// file number : 030
// full path name : math/030_quaternion-math.js
// description : Ultra-high-performance quaternion mathematics module with SOA batch layout, zero-GC pooling, chunked non-blocking updates, async yielding, spring-damped orientation, angular velocity integration, Euler / matrix / axis-angle conversions, rotation-between / look-rotation / twist-swing / squad, procedural orientation fields, dual-quat interop, floating-origin-safe vector rotation, shader-ready attribute streaming, and duck-typed three.js r185 Object3D / BufferAttribute integration without Vite, Vue, client bundlers, static-server requirements, or CDN blocking requests.
// best for : 3d graphics with 1M+ instanced particles, meshes, bones, debris, flocking agents, orbital bodies, procedural vegetation, living dynamic worlds, PBR / anime / semi-realistic shader parameter channels, Android 64-bit real-time simulation, and seamless millimetre-to-galactic orientation motion using the provided SOA math stack as the default vector, matrix, and quaternion layer.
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
const HALF_PI = PI * 0.5;
const EPS = 1e-12;
const DEG2RAD = PI / 180;
const RAD2DEG = 180 / PI;

const FLAGS = Object.freeze({
  ALIVE: 1,
  ENABLED: 2,
  PAUSED: 4,
  ANGULAR_VELOCITY: 8,
  SPRING: 16,
  USE_TARGET: 32,
  DIRTY: 64,
  PROCEDURAL: 128
});

const ROTATION_ORDER = Object.freeze({
  XYZ: "XYZ",
  XZY: "XZY",
  YXZ: "YXZ",
  YZX: "YZX",
  ZXY: "ZXY",
  ZYX: "ZYX"
});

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

function wrapTau(angle) {
  if (!_isFiniteNumber(angle)) {
    return 0;
  }

  return modulo(angle, TAU);
}

function wrapPi(angle) {
  if (!_isFiniteNumber(angle)) {
    return 0;
  }

  const a = modulo(angle + PI, TAU) - PI;
  return a <= -PI ? PI : a;
}

function shortestAngleDelta(from, to) {
  return wrapPi(to - from);
}

function _isTypedArray(v) {
  return v && typeof v === "object" && v.BYTES_PER_ELEMENT > 0;
}

function _inputArray(v) {
  if (!v) {
    return null;
  }

  if (_isTypedArray(v)) {
    return v;
  }

  if (v.elements && _isTypedArray(v.elements)) {
    return v.elements;
  }

  if (Array.isArray(v)) {
    return v;
  }

  return null;
}

function _outputArray(v, length, ArrayType) {
  if (!v) {
    return new (ArrayType || Float32Array)(length);
  }

  if (_isTypedArray(v)) {
    return v;
  }

  if (v.elements && _isTypedArray(v.elements)) {
    return v.elements;
  }

  if (Array.isArray(v)) {
    return v;
  }

  return new (ArrayType || Float32Array)(length);
}

function _numAt(source, index, fallback) {
  if (_isTypedArray(source) || Array.isArray(source)) {
    return safeNumber(source[index], fallback);
  }

  return safeNumber(source, fallback);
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

function fallbackFbm3D(x, y, z, octaves, lacunarity, gain) {
  octaves = safeNumber(octaves, 4) | 0;
  lacunarity = safeNumber(lacunarity, 2);
  gain = safeNumber(gain, 0.5);

  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;

  for (let i = 0; i < octaves; ++i) {
    sum += fallbackValueNoise3D(x * freq, y * freq, z * freq) * amp;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }

  return norm > 0 ? sum / norm : 0;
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

  if (vec3) {
    if (typeof vec3.gradientNoise3D === "function") {
      return function vec3GradientNoise(x, y, z) {
        return vec3.gradientNoise3D(x, y, z);
      };
    }

    if (typeof vec3.valueNoise3D === "function") {
      return function vec3ValueNoise(x, y, z) {
        return vec3.valueNoise3D(x, y, z);
      };
    }

    if (typeof vec3.fbm3D === "function") {
      return function vec3FbmNoise(x, y, z) {
        return vec3.fbm3D(x, y, z, 3, 2, 0.5);
      };
    }
  }

  if (vec2 && typeof vec2.gradientNoise2D === "function") {
    return function vec2DerivedNoise(x, y, z) {
      return vec2.gradientNoise2D(x + z * 0.37, y - z * 0.21);
    };
  }

  return fallbackValueNoise3D;
}

class FastTrigLUT {
  constructor(samples, precision) {
    let size = 64;
    samples = Math.max(64, safeNumber(samples, 4096) | 0);

    while (size < samples) {
      size <<= 1;
    }

    this.precision = precision === "high" ? "high" : "fast";
    this.ArrayType = this.precision === "high" ? Float64Array : Float32Array;
    this.samples = size;
    this.mask = size - 1;
    this.quarter = size >> 2;
    this.scale = size / TAU;
    this.table = new this.ArrayType(size + 1);

    for (let i = 0; i < size; ++i) {
      this.table[i] = Math.sin((i * TAU) / size);
    }

    this.table[size] = this.table[0];
  }

  _interp(index, fraction) {
    const table = this.table;
    const i = index & this.mask;
    const j = (i + 1) & this.mask;
    const a = table[i];
    const b = table[j];
    return a + (b - a) * fraction;
  }

  sin(angle) {
    if (!_isFiniteNumber(angle)) {
      return 0;
    }

    const a = modulo(angle, TAU);
    const x = a * this.scale;
    const i = x | 0;
    const f = x - i;
    return this._interp(i, f);
  }

  cos(angle) {
    if (!_isFiniteNumber(angle)) {
      return 1;
    }

    const a = modulo(angle, TAU);
    const x = a * this.scale;
    const i = x | 0;
    const f = x - i;
    return this._interp(i + this.quarter, f);
  }

  writeSincos(angle, sinOut, sinIndex, cosOut, cosIndex) {
    if (!_isFiniteNumber(angle)) {
      sinOut[sinIndex] = 0;
      cosOut[cosIndex] = 1;
      return;
    }

    const a = modulo(angle, TAU);
    const x = a * this.scale;
    const i = x | 0;
    const f = x - i;

    sinOut[sinIndex] = this._interp(i, f);
    cosOut[cosIndex] = this._interp(i + this.quarter, f);
  }
}

const FAST_LUT = new FastTrigLUT(4096, "fast");

let HIGH_LUT = null;

function getHighLUT() {
  if (!HIGH_LUT) {
    HIGH_LUT = new FastTrigLUT(16384, "high");
  }

  return HIGH_LUT;
}

function getLUT(precision) {
  return precision === "high" ? getHighLUT() : FAST_LUT;
}

function sinFast(angle, lut) {
  return (lut || FAST_LUT).sin(angle);
}

function cosFast(angle, lut) {
  return (lut || FAST_LUT).cos(angle);
}

function sincosFast(angle, sinOut, sinIndex, cosOut, cosIndex, lut) {
  (lut || FAST_LUT).writeSincos(angle, sinOut, sinIndex, cosOut, cosIndex);
}

const _qTmp4 = new Float64Array(4);
const _qTmp8 = new Float64Array(8);
const _eulerTmp = new Float64Array(3);
const _mat3Tmp = new Float64Array(9);
const _mat4Tmp = new Float64Array(16);
const _squadA = new Float64Array(4);
const _squadB = new Float64Array(4);
const _squadC = new Float64Array(4);
const _squadD = new Float64Array(4);

function qIdentityInto(arr, off) {
  arr[off] = 0;
  arr[off + 1] = 0;
  arr[off + 2] = 0;
  arr[off + 3] = 1;
}

function qSetInto(arr, off, x, y, z, w) {
  arr[off] = safeNumber(x, 0);
  arr[off + 1] = safeNumber(y, 0);
  arr[off + 2] = safeNumber(z, 0);
  arr[off + 3] = safeNumber(w, 1);
  qNormalizeInto(arr, off);
}

function qCopyInto(dst, doff, src, soff) {
  dst[doff] = src[soff];
  dst[doff + 1] = src[soff + 1];
  dst[doff + 2] = src[soff + 2];
  dst[doff + 3] = src[soff + 3];
}

function qDot(a, ao, b, bo) {
  return a[ao] * b[bo] + a[ao + 1] * b[bo + 1] + a[ao + 2] * b[bo + 2] + a[ao + 3] * b[bo + 3];
}

function qLength(a, ao) {
  const x = a[ao];
  const y = a[ao + 1];
  const z = a[ao + 2];
  const w = a[ao + 3];
  return Math.sqrt(x * x + y * y + z * z + w * w);
}

function qSquaredLength(a, ao) {
  const x = a[ao];
  const y = a[ao + 1];
  const z = a[ao + 2];
  const w = a[ao + 3];
  return x * x + y * y + z * z + w * w;
}

function qNormalizeInto(arr, off) {
  const x = arr[off];
  const y = arr[off + 1];
  const z = arr[off + 2];
  const w = arr[off + 3];
  const len = Math.sqrt(x * x + y * y + z * z + w * w);

  if (len > EPS) {
    const inv = 1 / len;
    arr[off] = x * inv;
    arr[off + 1] = y * inv;
    arr[off + 2] = z * inv;
    arr[off + 3] = w * inv;
  } else {
    qIdentityInto(arr, off);
  }
}

function qConjugateInto(dst, doff, src, soff) {
  dst[doff] = -src[soff];
  dst[doff + 1] = -src[soff + 1];
  dst[doff + 2] = -src[soff + 2];
  dst[doff + 3] = src[soff + 3];
}

function qInvertInto(dst, doff, src, soff) {
  qConjugateInto(dst, doff, src, soff);
  qNormalizeInto(dst, doff);
}

function qMulInto(dst, doff, a, ao, b, bo) {
  const ax = a[ao];
  const ay = a[ao + 1];
  const az = a[ao + 2];
  const aw = a[ao + 3];

  const bx = b[bo];
  const by = b[bo + 1];
  const bz = b[bo + 2];
  const bw = b[bo + 3];

  dst[doff] = aw * bx + ax * bw + ay * bz - az * by;
  dst[doff + 1] = aw * by - ax * bz + ay * bw + az * bx;
  dst[doff + 2] = aw * bz + ax * by - ay * bx + az * bw;
  dst[doff + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

function qAddInto(dst, doff, a, ao, b, bo) {
  dst[doff] = a[ao] + b[bo];
  dst[doff + 1] = a[ao + 1] + b[bo + 1];
  dst[doff + 2] = a[ao + 2] + b[bo + 2];
  dst[doff + 3] = a[ao + 3] + b[bo + 3];
}

function qSubInto(dst, doff, a, ao, b, bo) {
  dst[doff] = a[ao] - b[bo];
  dst[doff + 1] = a[ao + 1] - b[bo + 1];
  dst[doff + 2] = a[ao + 2] - b[bo + 2];
  dst[doff + 3] = a[ao + 3] - b[bo + 3];
}

function qScaleInto(dst, doff, a, ao, s) {
  const v = safeNumber(s, 1);
  dst[doff] = a[ao] * v;
  dst[doff + 1] = a[ao + 1] * v;
  dst[doff + 2] = a[ao + 2] * v;
  dst[doff + 3] = a[ao + 3] * v;
}

function qLerpInto(dst, doff, a, ao, b, bo, t) {
  const f = clamp(safeNumber(t, 0), 0, 1);

  let ax = a[ao];
  let ay = a[ao + 1];
  let az = a[ao + 2];
  let aw = a[ao + 3];

  let bx = b[bo];
  let by = b[bo + 1];
  let bz = b[bo + 2];
  let bw = b[bo + 3];

  if (ax * bx + ay * by + az * bz + aw * bw < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }

  dst[doff] = ax + (bx - ax) * f;
  dst[doff + 1] = ay + (by - ay) * f;
  dst[doff + 2] = az + (bz - az) * f;
  dst[doff + 3] = aw + (bw - aw) * f;

  qNormalizeInto(dst, doff);
}

function qSlerpInto(dst, doff, a, ao, b, bo, t) {
  const f = clamp(safeNumber(t, 0), 0, 1);

  let x0 = a[ao];
  let y0 = a[ao + 1];
  let z0 = a[ao + 2];
  let w0 = a[ao + 3];

  let x1 = b[bo];
  let y1 = b[bo + 1];
  let z1 = b[bo + 2];
  let w1 = b[bo + 3];

  let dot = x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1;

  if (dot < 0) {
    dot = -dot;
    x1 = -x1;
    y1 = -y1;
    z1 = -z1;
    w1 = -w1;
  }

  if (dot > 0.9995) {
    dst[doff] = x0 + (x1 - x0) * f;
    dst[doff + 1] = y0 + (y1 - y0) * f;
    dst[doff + 2] = z0 + (z1 - z0) * f;
    dst[doff + 3] = w0 + (w1 - w0) * f;
    qNormalizeInto(dst, doff);
    return;
  }

  const theta = Math.acos(dot);
  const sinTheta = Math.sin(theta);

  if (sinTheta < EPS) {
    dst[doff] = x0 + (x1 - x0) * f;
    dst[doff + 1] = y0 + (y1 - y0) * f;
    dst[doff + 2] = z0 + (z1 - z0) * f;
    dst[doff + 3] = w0 + (w1 - w0) * f;
    qNormalizeInto(dst, doff);
    return;
  }

  const scale0 = Math.sin((1 - f) * theta) / sinTheta;
  const scale1 = Math.sin(f * theta) / sinTheta;

  dst[doff] = scale0 * x0 + scale1 * x1;
  dst[doff + 1] = scale0 * y0 + scale1 * y1;
  dst[doff + 2] = scale0 * z0 + scale1 * z1;
  dst[doff + 3] = scale0 * w0 + scale1 * w1;

  qNormalizeInto(dst, doff);
}

function qExpInto(dst, doff, src, soff) {
  const x = src[soff];
  const y = src[soff + 1];
  const z = src[soff + 2];
  const len = Math.sqrt(x * x + y * y + z * z);

  if (len < EPS) {
    qIdentityInto(dst, doff);
    return;
  }

  const s = Math.sin(len) / len;
  const c = Math.cos(len);

  dst[doff] = x * s;
  dst[doff + 1] = y * s;
  dst[doff + 2] = z * s;
  dst[doff + 3] = c;

  qNormalizeInto(dst, doff);
}

function qLogInto(dst, doff, src, soff) {
  let x = src[soff];
  let y = src[soff + 1];
  let z = src[soff + 2];
  let w = src[soff + 3];

  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }

  const len = Math.sqrt(x * x + y * y + z * z);

  if (len < EPS) {
    dst[doff] = x;
    dst[doff + 1] = y;
    dst[doff + 2] = z;
    dst[doff + 3] = 0;
    return;
  }

  const theta = Math.acos(clamp(w, -1, 1));
  const factor = theta / len;

  dst[doff] = x * factor;
  dst[doff + 1] = y * factor;
  dst[doff + 2] = z * factor;
  dst[doff + 3] = 0;
}

function qPowInto(dst, doff, src, soff, exponent) {
  const e = safeNumber(exponent, 1);

  if (e === 0) {
    qIdentityInto(dst, doff);
    return;
  }

  if (e === 1) {
    qCopyInto(dst, doff, src, soff);
    qNormalizeInto(dst, doff);
    return;
  }

  let x = src[soff];
  let y = src[soff + 1];
  let z = src[soff + 2];
  let w = src[soff + 3];

  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }

  const len = Math.sqrt(x * x + y * y + z * z);
  let lx = x;
  let ly = y;
  let lz = z;

  if (len > EPS) {
    const theta = Math.acos(clamp(w, -1, 1));
    const factor = (theta / len) * e;
    lx = x * factor;
    ly = y * factor;
    lz = z * factor;
  } else {
    lx = x * e;
    ly = y * e;
    lz = z * e;
  }

  const slen = Math.sqrt(lx * lx + ly * ly + lz * lz);

  if (slen < EPS) {
    qIdentityInto(dst, doff);
    return;
  }

  const s = Math.sin(slen) / slen;
  const c = Math.cos(slen);

  dst[doff] = lx * s;
  dst[doff + 1] = ly * s;
  dst[doff + 2] = lz * s;
  dst[doff + 3] = c;

  qNormalizeInto(dst, doff);
}

function qFromAxisAngleInto(arr, off, axisX, axisY, axisZ, angle) {
  const ax = safeNumber(axisX, 0);
  const ay = safeNumber(axisY, 0);
  const az = safeNumber(axisZ, 0);
  const len = Math.sqrt(ax * ax + ay * ay + az * az);

  if (len < EPS) {
    qIdentityInto(arr, off);
    return;
  }

  const inv = 1 / len;
  const hx = ax * inv;
  const hy = ay * inv;
  const hz = az * inv;
  const half = safeNumber(angle, 0) * 0.5;
  const s = Math.sin(half);

  arr[off] = hx * s;
  arr[off + 1] = hy * s;
  arr[off + 2] = hz * s;
  arr[off + 3] = Math.cos(half);

  qNormalizeInto(arr, off);
}

function qFromAxisAngleFastInto(arr, off, axisX, axisY, axisZ, angle, lut) {
  const ax = safeNumber(axisX, 0);
  const ay = safeNumber(axisY, 0);
  const az = safeNumber(axisZ, 0);
  const len = Math.sqrt(ax * ax + ay * ay + az * az);

  if (len < EPS) {
    qIdentityInto(arr, off);
    return;
  }

  const table = lut || FAST_LUT;
  const inv = 1 / len;
  const hx = ax * inv;
  const hy = ay * inv;
  const hz = az * inv;
  const half = safeNumber(angle, 0) * 0.5;
  const s = table.sin(half);
  const c = table.cos(half);

  arr[off] = hx * s;
  arr[off + 1] = hy * s;
  arr[off + 2] = hz * s;
  arr[off + 3] = c;

  qNormalizeInto(arr, off);
}

function qToAxisAngleInto(q, qo, axisOut, axisOff, angleOut, angleOff) {
  let x = q[qo];
  let y = q[qo + 1];
  let z = q[qo + 2];
  let w = q[qo + 3];

  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }

  const angle = 2 * Math.acos(clamp(w, -1, 1));
  const len = Math.sqrt(x * x + y * y + z * z);

  angleOut[angleOff] = angle;

  if (angle < EPS || len < EPS) {
    axisOut[axisOff] = 0;
    axisOut[axisOff + 1] = 0;
    axisOut[axisOff + 2] = 1;
    return;
  }

  const inv = 1 / len;
  axisOut[axisOff] = x * inv;
  axisOut[axisOff + 1] = y * inv;
  axisOut[axisOff + 2] = z * inv;
}

function qFromEulerInto(arr, off, roll, pitch, yaw, order, lut) {
  const o = typeof order === "string" && order.length >= 3 ? order : "XYZ";
  const table = lut || null;

  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  for (let i = 0; i < 3; ++i) {
    const ch = o.charCodeAt(i);
    let angle = 0;

    if (ch === 88 || ch === 120) {
      angle = safeNumber(roll, 0);
    } else if (ch === 89 || ch === 121) {
      angle = safeNumber(pitch, 0);
    } else {
      angle = safeNumber(yaw, 0);
    }

    const half = angle * 0.5;
    const s = table ? table.sin(half) : Math.sin(half);
    const c = table ? table.cos(half) : Math.cos(half);

    let ax = 0;
    let ay = 0;
    let az = 0;

    if (ch === 88 || ch === 120) {
      ax = s;
    } else if (ch === 89 || ch === 121) {
      ay = s;
    } else {
      az = s;
    }

    const aw = c;

    const nx = aw * x + ax * w + ay * z - az * y;
    const ny = aw * y - ax * z + ay * w + az * x;
    const nz = aw * z + ax * y - ay * x + az * w;
    const nw = aw * w - ax * x - ay * y - az * z;

    x = nx;
    y = ny;
    z = nz;
    w = nw;
  }

  arr[off] = x;
  arr[off + 1] = y;
  arr[off + 2] = z;
  arr[off + 3] = w;

  qNormalizeInto(arr, off);
}

function qToEulerInto(out, q, qo, order) {
  const o = typeof order === "string" && order.length >= 3 ? order : "XYZ";

  const x = q[qo];
  const y = q[qo + 1];
  const z = q[qo + 2];
  const w = q[qo + 3];

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;

  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const m11 = 1 - (yy + zz);
  const m12 = xy - wz;
  const m13 = xz + wy;
  const m21 = xy + wz;
  const m22 = 1 - (xx + zz);
  const m23 = yz - wx;
  const m31 = xz - wy;
  const m32 = yz + wx;
  const m33 = 1 - (xx + yy);

  let ex = 0;
  let ey = 0;
  let ez = 0;

  const ch = o.charCodeAt(0);
  const ch2 = o.charCodeAt(1);
  const ch3 = o.charCodeAt(2);

  if (ch === 88 && ch2 === 89 && ch3 === 90) {
    ey = Math.asin(clamp(m13, -1, 1));

    if (Math.abs(m13) < 0.9999999) {
      ex = Math.atan2(-m23, m33);
      ez = Math.atan2(-m12, m11);
    } else {
      ex = Math.atan2(m32, m22);
      ez = 0;
    }
  } else if (ch === 89 && ch2 === 88 && ch3 === 90) {
    ex = Math.asin(-clamp(m23, -1, 1));

    if (Math.abs(m23) < 0.9999999) {
      ey = Math.atan2(m13, m33);
      ez = Math.atan2(m21, m22);
    } else {
      ey = Math.atan2(-m31, m11);
      ez = 0;
    }
  } else if (ch === 90 && ch2 === 88 && ch3 === 89) {
    ex = Math.asin(clamp(m32, -1, 1));

    if (Math.abs(m32) < 0.9999999) {
      ey = Math.atan2(-m31, m33);
      ez = Math.atan2(-m23, m22);
    } else {
      ey = 0;
      ez = Math.atan2(m12, m11);
    }
  } else if (ch === 90 && ch2 === 89 && ch3 === 88) {
    ey = Math.asin(-clamp(m31, -1, 1));

    if (Math.abs(m31) < 0.9999999) {
      ex = Math.atan2(m32, m33);
      ez = Math.atan2(m21, m11);
    } else {
      ex = 0;
      ez = Math.atan2(-m12, m22);
    }
  } else if (ch === 89 && ch2 === 90 && ch3 === 88) {
    ez = Math.asin(clamp(m21, -1, 1));

    if (Math.abs(m21) < 0.9999999) {
      ex = Math.atan2(-m23, m22);
      ey = Math.atan2(-m31, m11);
    } else {
      ex = 0;
      ey = Math.atan2(m13, m33);
    }
  } else if (ch === 88 && ch2 === 90 && ch3 === 89) {
    ez = Math.asin(-clamp(m12, -1, 1));

    if (Math.abs(m12) < 0.9999999) {
      ex = Math.atan2(m32, m11);
      ey = Math.atan2(m23, m22);
    } else {
      ex = Math.atan2(-m31, m33);
      ey = 0;
    }
  } else {
    ey = Math.asin(clamp(m13, -1, 1));

    if (Math.abs(m13) < 0.9999999) {
      ex = Math.atan2(-m23, m33);
      ez = Math.atan2(-m12, m11);
    } else {
      ex = Math.atan2(m32, m22);
      ez = 0;
    }
  }

  out[0] = ex;
  out[1] = ey;
  out[2] = ez;

  return out;
}

function qFromMat3Into(arr, off, m) {
  const a = _inputArray(m);

  if (!a || a.length < 9) {
    qIdentityInto(arr, off);
    return;
  }

  const m0 = a[0];
  const m1 = a[1];
  const m2 = a[2];
  const m3 = a[3];
  const m4 = a[4];
  const m5 = a[5];
  const m6 = a[6];
  const m7 = a[7];
  const m8 = a[8];

  const trace = m0 + m4 + m8;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m7 - m5) / s;
    y = (m2 - m6) / s;
    z = (m3 - m1) / s;
  } else if (m0 > m4 && m0 > m8) {
    const s = Math.sqrt(1 + m0 - m4 - m8) * 2;
    w = (m7 - m5) / s;
    x = 0.25 * s;
    y = (m1 + m3) / s;
    z = (m2 + m6) / s;
  } else if (m4 > m8) {
    const s = Math.sqrt(1 + m4 - m0 - m8) * 2;
    w = (m2 - m6) / s;
    x = (m1 + m3) / s;
    y = 0.25 * s;
    z = (m5 + m7) / s;
  } else {
    const s = Math.sqrt(1 + m8 - m0 - m4) * 2;
    w = (m3 - m1) / s;
    x = (m2 + m6) / s;
    y = (m5 + m7) / s;
    z = 0.25 * s;
  }

  arr[off] = x;
  arr[off + 1] = y;
  arr[off + 2] = z;
  arr[off + 3] = w;

  qNormalizeInto(arr, off);
}

function qToMat3Into(out, q, qo) {
  const a = _outputArray(out, 9, Float32Array);

  const x = q[qo];
  const y = q[qo + 1];
  const z = q[qo + 2];
  const w = q[qo + 3];

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;

  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  a[0] = 1 - (yy + zz);
  a[1] = xy + wz;
  a[2] = xz - wy;

  a[3] = xy - wz;
  a[4] = 1 - (xx + zz);
  a[5] = yz + wx;

  a[6] = xz + wy;
  a[7] = yz - wx;
  a[8] = 1 - (xx + yy);

  return a;
}

function qFromMat4Into(arr, off, m) {
  const a = _inputArray(m);

  if (!a || a.length < 16) {
    qIdentityInto(arr, off);
    return;
  }

  const m00 = a[0];
  const m01 = a[4];
  const m02 = a[8];
  const m10 = a[1];
  const m11 = a[5];
  const m12 = a[9];
  const m20 = a[2];
  const m21 = a[6];
  const m22 = a[10];

  const trace = m00 + m11 + m22;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }

  arr[off] = x;
  arr[off + 1] = y;
  arr[off + 2] = z;
  arr[off + 3] = w;

  qNormalizeInto(arr, off);
}

function qToMat4Into(out, q, qo) {
  const a = _outputArray(out, 16, Float32Array);

  const x = q[qo];
  const y = q[qo + 1];
  const z = q[qo + 2];
  const w = q[qo + 3];

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;

  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  a[0] = 1 - (yy + zz);
  a[1] = xy + wz;
  a[2] = xz - wy;
  a[3] = 0;

  a[4] = xy - wz;
  a[5] = 1 - (xx + zz);
  a[6] = yz + wx;
  a[7] = 0;

  a[8] = xz + wy;
  a[9] = yz - wx;
  a[10] = 1 - (xx + yy);
  a[11] = 0;

  a[12] = 0;
  a[13] = 0;
  a[14] = 0;
  a[15] = 1;

  return a;
}

function qFromRotationBetweenInto(dst, doff, from, fo, to, toff) {
  let fx = from[fo];
  let fy = from[fo + 1];
  let fz = from[fo + 2];

  let tx = to[toff];
  let ty = to[toff + 1];
  let tz = to[toff + 2];

  const flen = Math.sqrt(fx * fx + fy * fy + fz * fz);
  const tlen = Math.sqrt(tx * tx + ty * ty + tz * tz);

  if (flen < EPS || tlen < EPS) {
    qIdentityInto(dst, doff);
    return;
  }

  const finv = 1 / flen;
  const tinv = 1 / tlen;

  fx *= finv;
  fy *= finv;
  fz *= finv;

  tx *= tinv;
  ty *= tinv;
  tz *= tinv;

  const dot = fx * tx + fy * ty + fz * tz;

  if (dot > 1 - EPS) {
    qIdentityInto(dst, doff);
    return;
  }

  if (dot < -1 + EPS) {
    let ax = 0;
    let ay = 0;
    let az = 0;

    if (Math.abs(fx) > Math.abs(fz)) {
      ax = -fy;
      ay = fx;
      az = 0;
    } else {
      ax = 0;
      ay = -fz;
      az = fy;
    }

    const alen = Math.sqrt(ax * ax + ay * ay + az * az);

    if (alen < EPS) {
      qIdentityInto(dst, doff);
      return;
    }

    const ainv = 1 / alen;
    qFromAxisAngleInto(dst, doff, ax * ainv, ay * ainv, az * ainv, PI);
    return;
  }

  const cx = fy * tz - fz * ty;
  const cy = fz * tx - fx * tz;
  const cz = fx * ty - fy * tx;

  dst[doff] = cx;
  dst[doff + 1] = cy;
  dst[doff + 2] = cz;
  dst[doff + 3] = 1 + dot;

  qNormalizeInto(dst, doff);
}

function qLookRotationInto(dst, doff, forward, fo, up, uo) {
  let fx = forward[fo];
  let fy = forward[fo + 1];
  let fz = forward[fo + 2];

  const flen = Math.sqrt(fx * fx + fy * fy + fz * fz);

  if (flen < EPS) {
    qIdentityInto(dst, doff);
    return;
  }

  const finv = 1 / flen;
  fx *= finv;
  fy *= finv;
  fz *= finv;

  let ux = up ? up[uo] : 0;
  let uy = up ? up[uo + 1] : 1;
  let uz = up ? up[uo + 2] : 0;

  let ulen = Math.sqrt(ux * ux + uy * uy + uz * uz);

  if (ulen < EPS) {
    if (Math.abs(fy) < 0.999) {
      ux = 0;
      uy = 1;
      uz = 0;
    } else {
      ux = 1;
      uy = 0;
      uz = 0;
    }

    ulen = 1;
  } else {
    const uinv = 1 / ulen;
    ux *= uinv;
    uy *= uinv;
    uz *= uinv;
  }

  let rx = uy * fz - uz * fy;
  let ry = uz * fx - ux * fz;
  let rz = ux * fy - uy * fx;

  let rlen = Math.sqrt(rx * rx + ry * ry + rz * rz);

  if (rlen < EPS) {
    if (Math.abs(fx) < 0.999) {
      ux = 1;
      uy = 0;
      uz = 0;
    } else {
      ux = 0;
      uy = 0;
      uz = 1;
    }

    rx = uy * fz - uz * fy;
    ry = uz * fx - ux * fz;
    rz = ux * fy - uy * fx;
    rlen = Math.sqrt(rx * rx + ry * ry + rz * rz);
  }

  if (rlen < EPS) {
    qIdentityInto(dst, doff);
    return;
  }

  const rinv = 1 / rlen;
  rx *= rinv;
  ry *= rinv;
  rz *= rinv;

  const ux2 = fy * rz - fz * ry;
  const uy2 = fz * rx - fx * rz;
  const uz2 = fx * ry - fy * rx;

  const trace = rx + uy2 + fz;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (uz2 - fy) / s;
    y = (fx - rz) / s;
    z = (ry - ux2) / s;
  } else if (rx > uy2 && rx > fz) {
    const s = Math.sqrt(1 + rx - uy2 - fz) * 2;
    w = (uz2 - fy) / s;
    x = 0.25 * s;
    y = (ry + ux2) / s;
    z = (fx + rz) / s;
  } else if (uy2 > fz) {
    const s = Math.sqrt(1 + uy2 - rx - fz) * 2;
    w = (fx - rz) / s;
    x = (ry + ux2) / s;
    y = 0.25 * s;
    z = (uz2 + fy) / s;
  } else {
    const s = Math.sqrt(1 + fz - rx - uy2) * 2;
    w = (ry - ux2) / s;
    x = (fx + rz) / s;
    y = (uz2 + fy) / s;
    z = 0.25 * s;
  }

  dst[doff] = x;
  dst[doff + 1] = y;
  dst[doff + 2] = z;
  dst[doff + 3] = w;

  qNormalizeInto(dst, doff);
}

function qTwistSwingInto(twist, toff, swing, soff, q, qo, axis, ao) {
  const ax = axis[ao];
  const ay = axis[ao + 1];
  const az = axis[ao + 2];

  const alen = Math.sqrt(ax * ax + ay * ay + az * az);

  if (alen < EPS) {
    qIdentityInto(twist, toff);
    qCopyInto(swing, soff, q, qo);
    qNormalizeInto(swing, soff);
    return;
  }

  const inv = 1 / alen;
  const nx = ax * inv;
  const ny = ay * inv;
  const nz = az * inv;

  const qx = q[qo];
  const qy = q[qo + 1];
  const qz = q[qo + 2];
  const qw = q[qo + 3];

  const dot = qx * nx + qy * ny + qz * nz;

  let tx = nx * dot;
  let ty = ny * dot;
  let tz = nz * dot;
  let tw = qw;

  const tlen = Math.sqrt(tx * tx + ty * ty + tz * tz + tw * tw);

  if (tlen > EPS) {
    const tinv = 1 / tlen;
    tx *= tinv;
    ty *= tinv;
    tz *= tinv;
    tw *= tinv;
  } else {
    tx = 0;
    ty = 0;
    tz = 0;
    tw = 1;
  }

  twist[toff] = tx;
  twist[toff + 1] = ty;
  twist[toff + 2] = tz;
  twist[toff + 3] = tw;

  const cx = -tx;
  const cy = -ty;
  const cz = -tz;
  const cw = tw;

  swing[soff] = cw * qx + cx * qw + cy * qz - cz * qy;
  swing[soff + 1] = cw * qy - cx * qz + cy * qw + cz * qx;
  swing[soff + 2] = cw * qz + cx * qy - cy * qx + cz * qw;
  swing[soff + 3] = cw * qw - cx * qx - cy * qy - cz * qz;

  qNormalizeInto(swing, soff);
}

function qSquadInto(dst, doff, q0, o0, q1, o1, q2, o2, q3, o3, t, easeT, easeOut) {
  const tt = clamp(safeNumber(t, 0), 0, 1);
  const et = clamp(safeNumber(easeT, smoothstep(tt)), 0, 1);
  const eo = clamp(safeNumber(easeOut, smootherstep(tt)), 0, 1);

  qSlerpInto(_squadA, 0, q0, o0, q1, o1, tt);
  qSlerpInto(_squadB, 0, q2, o2, q3, o3, tt);
  qSlerpInto(_squadC, 0, _squadA, 0, _squadB, 0, et);
  qSlerpInto(_squadD, 0, q1, o1, q2, o2, tt);
  qSlerpInto(dst, doff, _squadD, 0, _squadC, 0, eo);
}

function qRotateVec3Into(dst, doff, q, qo, v, vo) {
  const qx = q[qo];
  const qy = q[qo + 1];
  const qz = q[qo + 2];
  const qw = q[qo + 3];

  const vx = v[vo];
  const vy = v[vo + 1];
  const vz = v[vo + 2];

  const uvx = qy * vz - qz * vy;
  const uvy = qz * vx - qx * vz;
  const uvz = qx * vy - qy * vx;

  const uuvx = qy * uvz - qz * uvy;
  const uuvy = qz * uvx - qx * uvz;
  const uuvz = qx * uvy - qy * uvx;

  dst[doff] = vx + 2 * (qw * uvx + uuvx);
  dst[doff + 1] = vy + 2 * (qw * uvy + uuvy);
  dst[doff + 2] = vz + 2 * (qw * uvz + uuvz);
}

function qIntegrateAngularVelocityInto(q, qo, omegaX, omegaY, omegaZ, dt) {
  const ox = safeNumber(omegaX, 0);
  const oy = safeNumber(omegaY, 0);
  const oz = safeNumber(omegaZ, 0);
  const step = safeNumber(dt, 0);

  const len = Math.sqrt(ox * ox + oy * oy + oz * oz);

  if (len < EPS || step <= EPS) {
    return;
  }

  const angle = len * step;

  if (angle < EPS) {
    return;
  }

  const inv = 1 / len;
  const ax = ox * inv;
  const ay = oy * inv;
  const az = oz * inv;

  const half = angle * 0.5;
  const s = Math.sin(half);
  const c = Math.cos(half);

  const dx = ax * s;
  const dy = ay * s;
  const dz = az * s;
  const dw = c;

  const qx = q[qo];
  const qy = q[qo + 1];
  const qz = q[qo + 2];
  const qw = q[qo + 3];

  const nx = dw * qx + dx * qw + dy * qz - dz * qy;
  const ny = dw * qy - dx * qz + dy * qw + dz * qx;
  const nz = dw * qz + dx * qy - dy * qx + dz * qw;
  const nw = dw * qw - dx * qx - dy * qy - dz * qz;

  q[qo] = nx;
  q[qo + 1] = ny;
  q[qo + 2] = nz;
  q[qo + 3] = nw;

  qNormalizeInto(q, qo);
}

function qNormalizeSoA(xArr, yArr, zArr, wArr, id) {
  const x = xArr[id];
  const y = yArr[id];
  const z = zArr[id];
  const w = wArr[id];
  const len = Math.sqrt(x * x + y * y + z * z + w * w);

  if (len > EPS) {
    const inv = 1 / len;
    xArr[id] = x * inv;
    yArr[id] = y * inv;
    zArr[id] = z * inv;
    wArr[id] = w * inv;
  } else {
    xArr[id] = 0;
    yArr[id] = 0;
    zArr[id] = 0;
    wArr[id] = 1;
  }
}

function qSetSoA(xArr, yArr, zArr, wArr, id, x, y, z, w) {
  xArr[id] = safeNumber(x, 0);
  yArr[id] = safeNumber(y, 0);
  zArr[id] = safeNumber(z, 0);
  wArr[id] = safeNumber(w, 1);
  qNormalizeSoA(xArr, yArr, zArr, wArr, id);
}

function qFromAxisAngleSoA(xArr, yArr, zArr, wArr, id, axisX, axisY, axisZ, angle, lut) {
  const ax = safeNumber(axisX, 0);
  const ay = safeNumber(axisY, 0);
  const az = safeNumber(axisZ, 0);
  const len = Math.sqrt(ax * ax + ay * ay + az * az);

  if (len < EPS) {
    xArr[id] = 0;
    yArr[id] = 0;
    zArr[id] = 0;
    wArr[id] = 1;
    return;
  }

  const table = lut || FAST_LUT;
  const inv = 1 / len;
  const hx = ax * inv;
  const hy = ay * inv;
  const hz = az * inv;
  const half = safeNumber(angle, 0) * 0.5;
  const s = table.sin(half);
  const c = table.cos(half);

  xArr[id] = hx * s;
  yArr[id] = hy * s;
  zArr[id] = hz * s;
  wArr[id] = c;

  qNormalizeSoA(xArr, yArr, zArr, wArr, id);
}

function qFromEulerSoA(xArr, yArr, zArr, wArr, id, roll, pitch, yaw, order, lut) {
  const o = typeof order === "string" && order.length >= 3 ? order : "XYZ";
  const table = lut || null;

  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  for (let i = 0; i < 3; ++i) {
    const ch = o.charCodeAt(i);
    let angle = 0;

    if (ch === 88 || ch === 120) {
      angle = safeNumber(roll, 0);
    } else if (ch === 89 || ch === 121) {
      angle = safeNumber(pitch, 0);
    } else {
      angle = safeNumber(yaw, 0);
    }

    const half = angle * 0.5;
    const s = table ? table.sin(half) : Math.sin(half);
    const c = table ? table.cos(half) : Math.cos(half);

    let ax = 0;
    let ay = 0;
    let az = 0;

    if (ch === 88 || ch === 120) {
      ax = s;
    } else if (ch === 89 || ch === 121) {
      ay = s;
    } else {
      az = s;
    }

    const aw = c;

    const nx = aw * x + ax * w + ay * z - az * y;
    const ny = aw * y - ax * z + ay * w + az * x;
    const nz = aw * z + ax * y - ay * x + az * w;
    const nw = aw * w - ax * x - ay * y - az * z;

    x = nx;
    y = ny;
    z = nz;
    w = nw;
  }

  xArr[id] = x;
  yArr[id] = y;
  zArr[id] = z;
  wArr[id] = w;

  qNormalizeSoA(xArr, yArr, zArr, wArr, id);
}

function qToEulerSoA(xArr, yArr, zArr, wArr, id, order, out) {
  const o = typeof order === "string" && order.length >= 3 ? order : "XYZ";

  const x = xArr[id];
  const y = yArr[id];
  const z = zArr[id];
  const w = wArr[id];

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;

  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const m11 = 1 - (yy + zz);
  const m12 = xy - wz;
  const m13 = xz + wy;
  const m21 = xy + wz;
  const m22 = 1 - (xx + zz);
  const m23 = yz - wx;
  const m31 = xz - wy;
  const m32 = yz + wx;
  const m33 = 1 - (xx + yy);

  let ex = 0;
  let ey = 0;
  let ez = 0;

  const ch = o.charCodeAt(0);
  const ch2 = o.charCodeAt(1);
  const ch3 = o.charCodeAt(2);

  if (ch === 88 && ch2 === 89 && ch3 === 90) {
    ey = Math.asin(clamp(m13, -1, 1));

    if (Math.abs(m13) < 0.9999999) {
      ex = Math.atan2(-m23, m33);
      ez = Math.atan2(-m12, m11);
    } else {
      ex = Math.atan2(m32, m22);
      ez = 0;
    }
  } else if (ch === 89 && ch2 === 88 && ch3 === 90) {
    ex = Math.asin(-clamp(m23, -1, 1));

    if (Math.abs(m23) < 0.9999999) {
      ey = Math.atan2(m13, m33);
      ez = Math.atan2(m21, m22);
    } else {
      ey = Math.atan2(-m31, m11);
      ez = 0;
    }
  } else if (ch === 90 && ch2 === 88 && ch3 === 89) {
    ex = Math.asin(clamp(m32, -1, 1));

    if (Math.abs(m32) < 0.9999999) {
      ey = Math.atan2(-m31, m33);
      ez = Math.atan2(-m23, m22);
    } else {
      ey = 0;
      ez = Math.atan2(m12, m11);
    }
  } else if (ch === 90 && ch2 === 89 && ch3 === 88) {
    ey = Math.asin(-clamp(m31, -1, 1));

    if (Math.abs(m31) < 0.9999999) {
      ex = Math.atan2(m32, m33);
      ez = Math.atan2(m21, m11);
    } else {
      ex = 0;
      ez = Math.atan2(-m12, m22);
    }
  } else if (ch === 89 && ch2 === 90 && ch3 === 88) {
    ez = Math.asin(clamp(m21, -1, 1));

    if (Math.abs(m21) < 0.9999999) {
      ex = Math.atan2(-m23, m22);
      ey = Math.atan2(-m31, m11);
    } else {
      ex = 0;
      ey = Math.atan2(m13, m33);
    }
  } else if (ch === 88 && ch2 === 90 && ch3 === 89) {
    ez = Math.asin(-clamp(m12, -1, 1));

    if (Math.abs(m12) < 0.9999999) {
      ex = Math.atan2(m32, m11);
      ey = Math.atan2(m23, m22);
    } else {
      ex = Math.atan2(-m31, m33);
      ey = 0;
    }
  } else {
    ey = Math.asin(clamp(m13, -1, 1));

    if (Math.abs(m13) < 0.9999999) {
      ex = Math.atan2(-m23, m33);
      ez = Math.atan2(-m12, m11);
    } else {
      ex = Math.atan2(m32, m22);
      ez = 0;
    }
  }

  if (out) {
    if (_isTypedArray(out) || Array.isArray(out)) {
      out[0] = ex;
      out[1] = ey;
      out[2] = ez;
      return out;
    }

    out.x = ex;
    out.y = ey;
    out.z = ez;
    return out;
  }

  if (vec3 && typeof vec3.fromValues === "function") {
    return vec3.fromValues(ex, ey, ez);
  }

  return { x: ex, y: ey, z: ez };
}

function qFromRotationBetweenSoA(xArr, yArr, zArr, wArr, id, from, fo, to, toff) {
  let fx = from[fo];
  let fy = from[fo + 1];
  let fz = from[fo + 2];

  let tx = to[toff];
  let ty = to[toff + 1];
  let tz = to[toff + 2];

  const flen = Math.sqrt(fx * fx + fy * fy + fz * fz);
  const tlen = Math.sqrt(tx * tx + ty * ty + tz * tz);

  if (flen < EPS || tlen < EPS) {
    xArr[id] = 0;
    yArr[id] = 0;
    zArr[id] = 0;
    wArr[id] = 1;
    return;
  }

  const finv = 1 / flen;
  const tinv = 1 / tlen;

  fx *= finv;
  fy *= finv;
  fz *= finv;

  tx *= tinv;
  ty *= tinv;
  tz *= tinv;

  const dot = fx * tx + fy * ty + fz * tz;

  if (dot > 1 - EPS) {
    xArr[id] = 0;
    yArr[id] = 0;
    zArr[id] = 0;
    wArr[id] = 1;
    return;
  }

  if (dot < -1 + EPS) {
    let ax = 0;
    let ay = 0;
    let az = 0;

    if (Math.abs(fx) > Math.abs(fz)) {
      ax = -fy;
      ay = fx;
      az = 0;
    } else {
      ax = 0;
      ay = -fz;
      az = fy;
    }

    const alen = Math.sqrt(ax * ax + ay * ay + az * az);

    if (alen < EPS) {
      xArr[id] = 0;
      yArr[id] = 0;
      zArr[id] = 0;
      wArr[id] = 1;
      return;
    }

    qFromAxisAngleSoA(xArr, yArr, zArr, wArr, id, ax / alen, ay / alen, az / alen, PI, FAST_LUT);
    return;
  }

  const cx = fy * tz - fz * ty;
  const cy = fz * tx - fx * tz;
  const cz = fx * ty - fy * tx;

  xArr[id] = cx;
  yArr[id] = cy;
  zArr[id] = cz;
  wArr[id] = 1 + dot;

  qNormalizeSoA(xArr, yArr, zArr, wArr, id);
}

function qLookRotationSoA(xArr, yArr, zArr, wArr, id, fx, fy, fz, ux, uy, uz) {
  const flen = Math.sqrt(fx * fx + fy * fy + fz * fz);

  if (flen < EPS) {
    xArr[id] = 0;
    yArr[id] = 0;
    zArr[id] = 0;
    wArr[id] = 1;
    return;
  }

  const finv = 1 / flen;
  fx *= finv;
  fy *= finv;
  fz *= finv;

  let ulen = Math.sqrt(ux * ux + uy * uy + uz * uz);

  if (ulen < EPS) {
    if (Math.abs(fy) < 0.999) {
      ux = 0;
      uy = 1;
      uz = 0;
    } else {
      ux = 1;
      uy = 0;
      uz = 0;
    }

    ulen = 1;
  } else {
    const uinv = 1 / ulen;
    ux *= uinv;
    uy *= uinv;
    uz *= uinv;
  }

  let rx = uy * fz - uz * fy;
  let ry = uz * fx - ux * fz;
  let rz = ux * fy - uy * fx;

  let rlen = Math.sqrt(rx * rx + ry * ry + rz * rz);

  if (rlen < EPS) {
    if (Math.abs(fx) < 0.999) {
      ux = 1;
      uy = 0;
      uz = 0;
    } else {
      ux = 0;
      uy = 0;
      uz = 1;
    }

    rx = uy * fz - uz * fy;
    ry = uz * fx - ux * fz;
    rz = ux * fy - uy * fx;
    rlen = Math.sqrt(rx * rx + ry * ry + rz * rz);
  }

  if (rlen < EPS) {
    xArr[id] = 0;
    yArr[id] = 0;
    zArr[id] = 0;
    wArr[id] = 1;
    return;
  }

  const rinv = 1 / rlen;
  rx *= rinv;
  ry *= rinv;
  rz *= rinv;

  const ux2 = fy * rz - fz * ry;
  const uy2 = fz * rx - fx * rz;
  const uz2 = fx * ry - fy * rx;

  const trace = rx + uy2 + fz;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (uz2 - fy) / s;
    y = (fx - rz) / s;
    z = (ry - ux2) / s;
  } else if (rx > uy2 && rx > fz) {
    const s = Math.sqrt(1 + rx - uy2 - fz) * 2;
    w = (uz2 - fy) / s;
    x = 0.25 * s;
    y = (ry + ux2) / s;
    z = (fx + rz) / s;
  } else if (uy2 > fz) {
    const s = Math.sqrt(1 + uy2 - rx - fz) * 2;
    w = (fx - rz) / s;
    x = (ry + ux2) / s;
    y = 0.25 * s;
    z = (uz2 + fy) / s;
  } else {
    const s = Math.sqrt(1 + fz - rx - uy2) * 2;
    w = (ry - ux2) / s;
    x = (fx + rz) / s;
    y = (uz2 + fy) / s;
    z = 0.25 * s;
  }

  xArr[id] = x;
  yArr[id] = y;
  zArr[id] = z;
  wArr[id] = w;

  qNormalizeSoA(xArr, yArr, zArr, wArr, id);
}

function qWriteMat3FromSoA(xArr, yArr, zArr, wArr, id, out, off) {
  const x = xArr[id];
  const y = yArr[id];
  const z = zArr[id];
  const w = wArr[id];

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;

  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  out[off] = 1 - (yy + zz);
  out[off + 1] = xy + wz;
  out[off + 2] = xz - wy;

  out[off + 3] = xy - wz;
  out[off + 4] = 1 - (xx + zz);
  out[off + 5] = yz + wx;

  out[off + 6] = xz + wy;
  out[off + 7] = yz - wx;
  out[off + 8] = 1 - (xx + yy);
}

function qWriteMat4FromSoA(xArr, yArr, zArr, wArr, id, out, off) {
  const x = xArr[id];
  const y = yArr[id];
  const z = zArr[id];
  const w = wArr[id];

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;

  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  out[off] = 1 - (yy + zz);
  out[off + 1] = xy + wz;
  out[off + 2] = xz - wy;
  out[off + 3] = 0;

  out[off + 4] = xy - wz;
  out[off + 5] = 1 - (xx + zz);
  out[off + 6] = yz + wx;
  out[off + 7] = 0;

  out[off + 8] = xz + wy;
  out[off + 9] = yz - wx;
  out[off + 10] = 1 - (xx + yy);
  out[off + 11] = 0;

  out[off + 12] = 0;
  out[off + 13] = 0;
  out[off + 14] = 0;
  out[off + 15] = 1;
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

class QuaternionSOA {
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
    this.pendingDt = 0;
    this.maxPendingDt = Math.max(0.0001, safeNumber(options.maxPendingDt, 0.1));

    this.chunkSize = Math.max(1024, safeNumber(options.chunkSize, budget.chunkSize) | 0);
    this.budgetMs = Math.max(1, safeNumber(options.budgetMs, budget.budgetMs));

    this.lut = new FastTrigLUT(
      safeNumber(options.lutSamples, this.precision === "high" ? 16384 : budget.lutSamples),
      this.precision
    );

    this.noise3D = resolveNoise3D(options.noise3D);
    this.scratch = new ScratchPool(this.ArrayType);

    this.flags = new Uint8Array(this.capacity);

    this.x = new this.ArrayType(this.capacity);
    this.y = new this.ArrayType(this.capacity);
    this.z = new this.ArrayType(this.capacity);
    this.w = new this.ArrayType(this.capacity);

    this.w.fill(1);

    this.free = new Int32Array(this.capacity);

    this.omegaX = null;
    this.omegaY = null;
    this.omegaZ = null;

    this.targetX = null;
    this.targetY = null;
    this.targetZ = null;
    this.targetW = null;

    this.springStiffness = null;
    this.springDamping = null;
    this.springMass = null;

    this.seed = null;

    this.onBeforeUpdate = typeof options.onBeforeUpdate === "function" ? options.onBeforeUpdate : null;
    this.onAfterUpdate = typeof options.onAfterUpdate === "function" ? options.onAfterUpdate : null;
    this.context = options.context || null;
  }

  _isAlive(id) {
    return id >= 0 && id < this.count && (this.flags[id] & FLAGS.ALIVE) !== 0;
  }

  _isActive(id) {
    const f = this.flags[id];
    return (f & FLAGS.ALIVE) !== 0 && (f & FLAGS.ENABLED) !== 0 && (f & FLAGS.PAUSED) === 0;
  }

  _ensureOmega() {
    if (this.omegaX) {
      return;
    }

    this.omegaX = new this.ArrayType(this.capacity);
    this.omegaY = new this.ArrayType(this.capacity);
    this.omegaZ = new this.ArrayType(this.capacity);
  }

  _ensureTarget() {
    if (this.targetX) {
      return;
    }

    this.targetX = new this.ArrayType(this.capacity);
    this.targetY = new this.ArrayType(this.capacity);
    this.targetZ = new this.ArrayType(this.capacity);
    this.targetW = new this.ArrayType(this.capacity);

    for (let i = 0; i < this.count; ++i) {
      this.targetX[i] = this.x[i];
      this.targetY[i] = this.y[i];
      this.targetZ[i] = this.z[i];
      this.targetW[i] = this.w[i];
    }

    for (let i = this.count; i < this.capacity; ++i) {
      this.targetX[i] = 0;
      this.targetY[i] = 0;
      this.targetZ[i] = 0;
      this.targetW[i] = 1;
    }
  }

  _ensureSpring() {
    if (this.springStiffness) {
      return;
    }

    this.springStiffness = new this.ArrayType(this.capacity);
    this.springDamping = new this.ArrayType(this.capacity);
    this.springMass = new this.ArrayType(this.capacity);

    this.springStiffness.fill(12);
    this.springDamping.fill(4);
    this.springMass.fill(1);
  }

  _ensureSeed() {
    if (this.seed) {
      return;
    }

    this.seed = new Uint32Array(this.capacity);
  }

  _resize(newCapacity) {
    const oldCapacity = this.capacity;
    newCapacity = Math.max(newCapacity, oldCapacity + 1, oldCapacity << 1);

    this.flags = _resizeUint8(this.flags, newCapacity);

    this.x = _resizeFloat(this.x, newCapacity, this.ArrayType);
    this.y = _resizeFloat(this.y, newCapacity, this.ArrayType);
    this.z = _resizeFloat(this.z, newCapacity, this.ArrayType);
    this.w = _resizeFloat(this.w, newCapacity, this.ArrayType);

    this.free = _resizeInt32(this.free, newCapacity, 0, oldCapacity);

    for (let i = oldCapacity; i < newCapacity; ++i) {
      this.x[i] = 0;
      this.y[i] = 0;
      this.z[i] = 0;
      this.w[i] = 1;
    }

    if (this.omegaX) {
      this.omegaX = _resizeFloat(this.omegaX, newCapacity, this.ArrayType);
      this.omegaY = _resizeFloat(this.omegaY, newCapacity, this.ArrayType);
      this.omegaZ = _resizeFloat(this.omegaZ, newCapacity, this.ArrayType);
    }

    if (this.targetX) {
      this.targetX = _resizeFloat(this.targetX, newCapacity, this.ArrayType);
      this.targetY = _resizeFloat(this.targetY, newCapacity, this.ArrayType);
      this.targetZ = _resizeFloat(this.targetZ, newCapacity, this.ArrayType);
      this.targetW = _resizeFloat(this.targetW, newCapacity, this.ArrayType);

      for (let i = oldCapacity; i < newCapacity; ++i) {
        this.targetX[i] = 0;
        this.targetY[i] = 0;
        this.targetZ[i] = 0;
        this.targetW[i] = 1;
      }
    }

    if (this.springStiffness) {
      this.springStiffness = _resizeFloat(this.springStiffness, newCapacity, this.ArrayType);
      this.springDamping = _resizeFloat(this.springDamping, newCapacity, this.ArrayType);
      this.springMass = _resizeFloat(this.springMass, newCapacity, this.ArrayType);

      for (let i = oldCapacity; i < newCapacity; ++i) {
        this.springStiffness[i] = 12;
        this.springDamping[i] = 4;
        this.springMass[i] = 1;
      }
    }

    if (this.seed) {
      this.seed = _resizeUint32(this.seed, newCapacity, oldCapacity);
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

    this.x[id] = 0;
    this.y[id] = 0;
    this.z[id] = 0;
    this.w[id] = 1;

    if (this.omegaX) {
      this.omegaX[id] = 0;
      this.omegaY[id] = 0;
      this.omegaZ[id] = 0;
    }

    if (this.targetX) {
      this.targetX[id] = 0;
      this.targetY[id] = 0;
      this.targetZ[id] = 0;
      this.targetW[id] = 1;
    }

    if (this.springStiffness) {
      this.springStiffness[id] = 12;
      this.springDamping[id] = 4;
      this.springMass[id] = 1;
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
    this.pendingDt = 0;

    this.flags.fill(0);
    this.x.fill(0);
    this.y.fill(0);
    this.z.fill(0);
    this.w.fill(1);

    if (this.omegaX) {
      this.omegaX.fill(0);
      this.omegaY.fill(0);
      this.omegaZ.fill(0);
    }

    if (this.targetX) {
      this.targetX.fill(0);
      this.targetY.fill(0);
      this.targetZ.fill(0);
      this.targetW.fill(1);
    }

    if (this.springStiffness) {
      this.springStiffness.fill(12);
      this.springDamping.fill(4);
      this.springMass.fill(1);
    }

    if (this.seed) {
      this.seed.fill(0);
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

  setQuaternion(id, x, y, z, w) {
    if (!this._isAlive(id)) {
      return this;
    }

    qSetSoA(this.x, this.y, this.z, this.w, id, x, y, z, w);
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setIdentity(id) {
    if (!this._isAlive(id)) {
      return this;
    }

    this.x[id] = 0;
    this.y[id] = 0;
    this.z[id] = 0;
    this.w[id] = 1;
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setFromAxisAngle(id, axisX, axisY, axisZ, angle) {
    if (!this._isAlive(id)) {
      return this;
    }

    qFromAxisAngleSoA(this.x, this.y, this.z, this.w, id, axisX, axisY, axisZ, angle, this.lut);
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setFromEuler(id, roll, pitch, yaw, order) {
    if (!this._isAlive(id)) {
      return this;
    }

    qFromEulerSoA(this.x, this.y, this.z, this.w, id, roll, pitch, yaw, order, this.lut);
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setFromMat3(id, m) {
    if (!this._isAlive(id)) {
      return this;
    }

    qFromMat3Into(_qTmp4, 0, m);
    qSetSoA(this.x, this.y, this.z, this.w, id, _qTmp4[0], _qTmp4[1], _qTmp4[2], _qTmp4[3]);
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setFromMat4(id, m) {
    if (!this._isAlive(id)) {
      return this;
    }

    qFromMat4Into(_qTmp4, 0, m);
    qSetSoA(this.x, this.y, this.z, this.w, id, _qTmp4[0], _qTmp4[1], _qTmp4[2], _qTmp4[3]);
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setFromRotationBetween(id, from, to) {
    if (!this._isAlive(id)) {
      return this;
    }

    const fa = _inputArray(from);
    const ta = _inputArray(to);

    if (!fa || !ta || fa.length < 3 || ta.length < 3) {
      this.setIdentity(id);
      return this;
    }

    qFromRotationBetweenSoA(this.x, this.y, this.z, this.w, id, fa, 0, ta, 0);
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setLookRotation(id, forward, up) {
    if (!this._isAlive(id)) {
      return this;
    }

    const fa = _inputArray(forward);

    if (!fa || fa.length < 3) {
      this.setIdentity(id);
      return this;
    }

    const ua = _inputArray(up);

    qLookRotationSoA(
      this.x,
      this.y,
      this.z,
      this.w,
      id,
      fa[0],
      fa[1],
      fa[2],
      ua && ua.length >= 3 ? ua[0] : 0,
      ua && ua.length >= 3 ? ua[1] : 1,
      ua && ua.length >= 3 ? ua[2] : 0
    );

    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setAngularVelocity(id, ox, oy, oz) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureOmega();

    this.omegaX[id] = safeNumber(ox, 0);
    this.omegaY[id] = safeNumber(oy, 0);
    this.omegaZ[id] = safeNumber(oz, 0);

    this.flags[id] |= FLAGS.ANGULAR_VELOCITY | FLAGS.DIRTY;
    return this;
  }

  setTargetQuaternion(id, x, y, z, w) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureTarget();

    qSetSoA(this.targetX, this.targetY, this.targetZ, this.targetW, id, x, y, z, w);
    this.flags[id] |= FLAGS.USE_TARGET | FLAGS.DIRTY;
    return this;
  }

  setSpring(id, targetX, targetY, targetZ, targetW, stiffness, damping, mass) {
    if (!this._isAlive(id)) {
      return this;
    }

    this._ensureTarget();
    this._ensureOmega();
    this._ensureSpring();

    qSetSoA(this.targetX, this.targetY, this.targetZ, this.targetW, id, targetX, targetY, targetZ, targetW);

    this.springStiffness[id] = Math.max(0, safeNumber(stiffness, 12));
    this.springDamping[id] = Math.max(0, safeNumber(damping, 4));
    this.springMass[id] = Math.max(EPS, safeNumber(mass, 1));

    this.omegaX[id] = 0;
    this.omegaY[id] = 0;
    this.omegaZ[id] = 0;

    this.flags[id] |= FLAGS.SPRING | FLAGS.USE_TARGET | FLAGS.ANGULAR_VELOCITY | FLAGS.DIRTY;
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

  setIdentityRange(start, end) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      this.x[id] = 0;
      this.y[id] = 0;
      this.z[id] = 0;
      this.w[id] = 1;
      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  setFromAxisAngleRange(start, end, axisX, axisY, axisZ, angle) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      qFromAxisAngleSoA(
        this.x,
        this.y,
        this.z,
        this.w,
        id,
        _numAt(axisX, id, 0),
        _numAt(axisY, id, 0),
        _numAt(axisZ, id, 0),
        _numAt(angle, id, 0),
        this.lut
      );

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  setFromEulerRange(start, end, roll, pitch, yaw, order) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      qFromEulerSoA(
        this.x,
        this.y,
        this.z,
        this.w,
        id,
        _numAt(roll, id, 0),
        _numAt(pitch, id, 0),
        _numAt(yaw, id, 0),
        order,
        this.lut
      );

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  normalizeRange(start, end) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      qNormalizeSoA(this.x, this.y, this.z, this.w, id);
    }

    return this;
  }

  slerpToTargetRange(start, end, t) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    if (!this.targetX) {
      return this;
    }

    const f = clamp(safeNumber(t, 1), 0, 1);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      _qTmp4[0] = this.x[id];
      _qTmp4[1] = this.y[id];
      _qTmp4[2] = this.z[id];
      _qTmp4[3] = this.w[id];

      _qTmp8[0] = this.targetX[id];
      _qTmp8[1] = this.targetY[id];
      _qTmp8[2] = this.targetZ[id];
      _qTmp8[3] = this.targetW[id];

      qSlerpInto(_qTmp4, 0, _qTmp4, 0, _qTmp8, 0, f);

      this.x[id] = _qTmp4[0];
      this.y[id] = _qTmp4[1];
      this.z[id] = _qTmp4[2];
      this.w[id] = _qTmp4[3];

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  nlerpToTargetRange(start, end, t) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    if (!this.targetX) {
      return this;
    }

    const f = clamp(safeNumber(t, 1), 0, 1);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      _qTmp4[0] = this.x[id];
      _qTmp4[1] = this.y[id];
      _qTmp4[2] = this.z[id];
      _qTmp4[3] = this.w[id];

      _qTmp8[0] = this.targetX[id];
      _qTmp8[1] = this.targetY[id];
      _qTmp8[2] = this.targetZ[id];
      _qTmp8[3] = this.targetW[id];

      qLerpInto(_qTmp4, 0, _qTmp4, 0, _qTmp8, 0, f);

      this.x[id] = _qTmp4[0];
      this.y[id] = _qTmp4[1];
      this.z[id] = _qTmp4[2];
      this.w[id] = _qTmp4[3];

      this.flags[id] |= FLAGS.DIRTY;
    }

    return this;
  }

  rotateVec3Range(start, end, srcX, srcY, srcZ, dstX, dstY, dstZ) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    if (!srcX || !srcY || !srcZ) {
      return this;
    }

    const outX = dstX || srcX;
    const outY = dstY || srcY;
    const outZ = dstZ || srcZ;

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      const qx = this.x[id];
      const qy = this.y[id];
      const qz = this.z[id];
      const qw = this.w[id];

      const vx = srcX[id];
      const vy = srcY[id];
      const vz = srcZ[id];

      const uvx = qy * vz - qz * vy;
      const uvy = qz * vx - qx * vz;
      const uvz = qx * vy - qy * vx;

      const uuvx = qy * uvz - qz * uvy;
      const uuvy = qz * uvx - qx * uvz;
      const uuvz = qx * uvy - qy * uvx;

      outX[id] = vx + 2 * (qw * uvx + uuvx);
      outY[id] = vy + 2 * (qw * uvy + uuvy);
      outZ[id] = vz + 2 * (qw * uvz + uuvz);
    }

    return this;
  }

  fillFromNoiseRange(start, end, positions, amplitude, frequency, time, seedOffset) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const amp = safeNumber(amplitude, 1);
    const freq = safeNumber(frequency, 0.05);
    const t = safeNumber(time, this.simTime);
    const off = safeNumber(seedOffset, 0);
    const noise = this.noise3D;
    const seedArr = this.seed;
    const pos = _inputArray(positions);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      let px = 0;
      let py = 0;
      let pz = 0;

      if (pos && pos.length >= (id + 1) * 3) {
        const po = id * 3;
        px = pos[po];
        py = pos[po + 1];
        pz = pos[po + 2];
      } else {
        px = (hash3i(id, 0, 0) - 0.5) * 100;
        py = (hash3i(id, 1, 0) - 0.5) * 100;
        pz = (hash3i(id, 2, 0) - 0.5) * 100;
      }

      const s = (seedArr ? seedArr[id] : hash3i(id, 7, 13) * 4294967296) * 0.0001 + off;

      const nx = noise(px * freq + t * 0.31 + s, py * freq - t * 0.17 + s, pz * freq + t * 0.23 + s);
      const ny = noise(py * freq + t * 0.29 + s, pz * freq + t * 0.17 + s, px * freq - t * 0.41 + s);
      const nz = noise(pz * freq + t * 0.23 + s, px * freq + t * 0.31 + s, py * freq - t * 0.19 + s);

      const angle = amp * nx * PI;

      qFromAxisAngleSoA(this.x, this.y, this.z, this.w, id, nx, ny, nz, angle, this.lut);
      this.flags[id] |= FLAGS.PROCEDURAL | FLAGS.DIRTY;
    }

    return this;
  }

  fillVortexRange(start, end, positions, centerX, centerY, centerZ, strength, falloff) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const cx = safeNumber(centerX, 0);
    const cy = safeNumber(centerY, 0);
    const cz = safeNumber(centerZ, 0);
    const str = safeNumber(strength, 1);
    const fall = Math.max(EPS, safeNumber(falloff, 1));
    const pos = _inputArray(positions);

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      let px = 0;
      let py = 0;
      let pz = 0;

      if (pos && pos.length >= (id + 1) * 3) {
        const po = id * 3;
        px = pos[po];
        py = pos[po + 1];
        pz = pos[po + 2];
      } else {
        px = (hash3i(id, 0, 0) - 0.5) * 100;
        py = (hash3i(id, 1, 0) - 0.5) * 100;
        pz = (hash3i(id, 2, 0) - 0.5) * 100;
      }

      const dx = px - cx;
      const dz = pz - cz;
      const rlen = Math.sqrt(dx * dx + dz * dz);

      if (rlen < EPS) {
        this.x[id] = 0;
        this.y[id] = 0;
        this.z[id] = 0;
        this.w[id] = 1;
        continue;
      }

      const inv = 1 / rlen;
      const tx = -dz * inv;
      const ty = 0;
      const tz = dx * inv;

      const factor = Math.exp(-rlen / fall);
      const angle = str * factor;

      qFromAxisAngleSoA(this.x, this.y, this.z, this.w, id, tx, ty, tz, angle, this.lut);
      this.flags[id] |= FLAGS.PROCEDURAL | FLAGS.DIRTY;
    }

    return this;
  }

  fillLookAtRange(start, end, positions, targets, ups) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const pos = _inputArray(positions);
    const tar = _inputArray(targets);
    const up = _inputArray(ups);

    if (!pos || !tar) {
      return this;
    }

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      const po = id * 3;
      const to = id * 3;

      const fx = tar[to] - pos[po];
      const fy = tar[to + 1] - pos[po + 1];
      const fz = tar[to + 2] - pos[po + 2];

      let ux = 0;
      let uy = 1;
      let uz = 0;

      if (up && up.length >= po + 3) {
        ux = up[po];
        uy = up[po + 1];
        uz = up[po + 2];
      }

      qLookRotationSoA(this.x, this.y, this.z, this.w, id, fx, fy, fz, ux, uy, uz);
      this.flags[id] |= FLAGS.PROCEDURAL | FLAGS.DIRTY;
    }

    return this;
  }

  fillOrbitalVelocityRange(start, end, positions, velocities, ups) {
    start = Math.max(0, start | 0);
    end = Math.min(this.count, end | 0);

    const pos = _inputArray(positions);
    const vel = _inputArray(velocities);
    const up = _inputArray(ups);

    if (!vel) {
      return this;
    }

    for (let id = start; id < end; ++id) {
      if (!this._isAlive(id)) {
        continue;
      }

      const vo = id * 3;

      const fx = vel[vo];
      const fy = vel[vo + 1];
      const fz = vel[vo + 2];

      let ux = 0;
      let uy = 1;
      let uz = 0;

      if (up && up.length >= vo + 3) {
        ux = up[vo];
        uy = up[vo + 1];
        uz = up[vo + 2];
      } else if (pos && pos.length >= vo + 3) {
        ux = pos[vo];
        uy = pos[vo + 1];
        uz = pos[vo + 2];
      }

      qLookRotationSoA(this.x, this.y, this.z, this.w, id, fx, fy, fz, ux, uy, uz);
      this.flags[id] |= FLAGS.PROCEDURAL | FLAGS.DIRTY;
    }

    return this;
  }

  _processRange(start, end, dt) {
    const flags = this.flags;
    const xArr = this.x;
    const yArr = this.y;
    const zArr = this.z;
    const wArr = this.w;

    const omegaX = this.omegaX;
    const omegaY = this.omegaY;
    const omegaZ = this.omegaZ;

    const targetX = this.targetX;
    const targetY = this.targetY;
    const targetZ = this.targetZ;
    const targetW = this.targetW;

    const stiffness = this.springStiffness;
    const damping = this.springDamping;
    const massArr = this.springMass;

    for (let id = start; id < end; ++id) {
      const f = flags[id];

      if ((f & FLAGS.ALIVE) === 0) {
        continue;
      }

      if ((f & FLAGS.ENABLED) === 0 || (f & FLAGS.PAUSED) !== 0) {
        continue;
      }

      if ((f & (FLAGS.ANGULAR_VELOCITY | FLAGS.SPRING)) === 0) {
        continue;
      }

      let qx = xArr[id];
      let qy = yArr[id];
      let qz = zArr[id];
      let qw = wArr[id];

      let ox = omegaX ? omegaX[id] : 0;
      let oy = omegaY ? omegaY[id] : 0;
      let oz = omegaZ ? omegaZ[id] : 0;

      if ((f & FLAGS.SPRING) !== 0 && targetX && omegaX && stiffness) {
        const tx = targetX[id];
        const ty = targetY[id];
        const tz = targetZ[id];
        const tw = targetW[id];

        let relx = -tw * qx + tx * qw - ty * qz + tz * qy;
        let rely = -tw * qy + tx * qz + ty * qw - tz * qx;
        let relz = -tw * qz - tx * qy + ty * qx + tz * qw;
        let relw = tw * qw + tx * qx + ty * qy + tz * qz;

        if (relw < 0) {
          relx = -relx;
          rely = -rely;
          relz = -relz;
          relw = -relw;
        }

        const ex = 2 * relx;
        const ey = 2 * rely;
        const ez = 2 * relz;

        const dist2 = ex * ex + ey * ey + ez * ez;
        const vel2 = ox * ox + oy * oy + oz * oz;

        if (dist2 < 1e-14 && vel2 < 1e-14) {
          qx = tx;
          qy = ty;
          qz = tz;
          qw = tw;
          ox = 0;
          oy = 0;
          oz = 0;
        } else {
          let mass = massArr[id];

          if (!(mass > EPS)) {
            mass = 1;
          }

          const invMass = 1 / mass;
          const k = Math.max(0, stiffness[id]);
          const c = Math.max(0, damping[id]);

          const ax = (ex * k - ox * c) * invMass;
          const ay = (ey * k - oy * c) * invMass;
          const az = (ez * k - oz * c) * invMass;

          ox += ax * dt;
          oy += ay * dt;
          oz += az * dt;
        }
      }

      if ((ox !== 0 || oy !== 0 || oz !== 0) && dt > EPS) {
        const len = Math.sqrt(ox * ox + oy * oy + oz * oz);

        if (len > EPS) {
          const angle = len * dt;

          if (angle > EPS) {
            const inv = 1 / len;
            const ax = ox * inv;
            const ay = oy * inv;
            const az = oz * inv;

            const half = angle * 0.5;
            const s = Math.sin(half);
            const c = Math.cos(half);

            const dx = ax * s;
            const dy = ay * s;
            const dz = az * s;
            const dw = c;

            const nx = dw * qx + dx * qw + dy * qz - dz * qy;
            const ny = dw * qy - dx * qz + dy * qw + dz * qx;
            const nz = dw * qz + dx * qy - dy * qx + dz * qw;
            const nw = dw * qw - dx * qx - dy * qy - dz * qz;

            qx = nx;
            qy = ny;
            qz = nz;
            qw = nw;
          }
        }
      }

      const qlen = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);

      if (qlen > EPS) {
        const inv = 1 / qlen;
        qx *= inv;
        qy *= inv;
        qz *= inv;
        qw *= inv;
      } else {
        qx = 0;
        qy = 0;
        qz = 0;
        qw = 1;
      }

      xArr[id] = qx;
      yArr[id] = qy;
      zArr[id] = qz;
      wArr[id] = qw;

      if (omegaX) {
        omegaX[id] = ox;
        omegaY[id] = oy;
        omegaZ[id] = oz;
      }

      flags[id] &= ~FLAGS.DIRTY;
    }
  }

  update(dt, budgetMs) {
    dt = safeNumber(dt, 0);

    if (dt > 0) {
      this.pendingDt += dt;

      if (this.pendingDt > this.maxPendingDt) {
        this.pendingDt = this.maxPendingDt;
      }
    }

    if (this.pendingDt <= 0) {
      return true;
    }

    if (this.onBeforeUpdate) {
      this.onBeforeUpdate(this, this.pendingDt, this.context);
    }

    const budget = budgetMs === undefined ? this.budgetMs : budgetMs;
    const startTime = NOW();
    const count = this.count;
    const stepDt = this.pendingDt;

    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processRange(i, end, stepDt);
      i = end;

      if (budget > 0 && NOW() - startTime > budget) {
        this.cursor = i;

        if (this.onAfterUpdate) {
          this.onAfterUpdate(this, stepDt, false, this.context);
        }

        return false;
      }
    }

    this.cursor = 0;
    this.simTime += stepDt;
    this.pendingDt = 0;

    if (this.onAfterUpdate) {
      this.onAfterUpdate(this, stepDt, true, this.context);
    }

    return true;
  }

  async updateAsync(dt, budgetMs) {
    dt = safeNumber(dt, 0);

    if (dt > 0) {
      this.pendingDt += dt;

      if (this.pendingDt > this.maxPendingDt) {
        this.pendingDt = this.maxPendingDt;
      }
    }

    if (this.pendingDt <= 0) {
      return true;
    }

    if (this.onBeforeUpdate) {
      this.onBeforeUpdate(this, this.pendingDt, this.context);
    }

    const budget = budgetMs === undefined ? this.budgetMs : budgetMs;
    const startTime = NOW();
    const count = this.count;
    const stepDt = this.pendingDt;

    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processRange(i, end, stepDt);
      i = end;

      if (budget > 0 && NOW() - startTime > budget) {
        this.cursor = i;
        await _yieldFrame();

        if (this.onAfterUpdate) {
          this.onAfterUpdate(this, stepDt, false, this.context);
        }

        return false;
      }
    }

    this.cursor = 0;
    this.simTime += stepDt;
    this.pendingDt = 0;

    if (this.onAfterUpdate) {
      this.onAfterUpdate(this, stepDt, true, this.context);
    }

    return true;
  }

  getQuaternion(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        if (_isTypedArray(out) || Array.isArray(out)) {
          out[0] = 0;
          out[1] = 0;
          out[2] = 0;
          out[3] = 1;
          return out;
        }

        out.x = 0;
        out.y = 0;
        out.z = 0;
        out.w = 1;
        return out;
      }

      if (vec4 && typeof vec4.fromValues === "function") {
        return vec4.fromValues(0, 0, 0, 1);
      }

      return { x: 0, y: 0, z: 0, w: 1 };
    }

    const x = this.x[id];
    const y = this.y[id];
    const z = this.z[id];
    const w = this.w[id];

    if (out) {
      if (_isTypedArray(out) || Array.isArray(out)) {
        out[0] = x;
        out[1] = y;
        out[2] = z;
        out[3] = w;
        return out;
      }

      out.x = x;
      out.y = y;
      out.z = z;
      out.w = w;
      return out;
    }

    if (vec4 && typeof vec4.fromValues === "function") {
      return vec4.fromValues(x, y, z, w);
    }

    return { x: x, y: y, z: z, w: w };
  }

  getAxisAngleInto(id, axisOut, axisOff, angleOut, angleOff) {
    if (!this._isAlive(id)) {
      axisOut[axisOff] = 0;
      axisOut[axisOff + 1] = 0;
      axisOut[axisOff + 2] = 1;
      angleOut[angleOff] = 0;
      return this;
    }

    _qTmp4[0] = this.x[id];
    _qTmp4[1] = this.y[id];
    _qTmp4[2] = this.z[id];
    _qTmp4[3] = this.w[id];

    qToAxisAngleInto(_qTmp4, 0, axisOut, axisOff, angleOut, angleOff);
    return this;
  }

  getAxisAngle(id) {
    if (!this._isAlive(id)) {
      return { axis: { x: 0, y: 0, z: 1 }, angle: 0 };
    }

    _qTmp4[0] = this.x[id];
    _qTmp4[1] = this.y[id];
    _qTmp4[2] = this.z[id];
    _qTmp4[3] = this.w[id];

    qToAxisAngleInto(_qTmp4, 0, _qTmp8, 0, _eulerTmp, 2);

    return {
      axis: { x: _qTmp8[0], y: _qTmp8[1], z: _qTmp8[2] },
      angle: _eulerTmp[2]
    };
  }

  getEuler(id, order, out) {
    if (!this._isAlive(id)) {
      if (out) {
        if (_isTypedArray(out) || Array.isArray(out)) {
          out[0] = 0;
          out[1] = 0;
          out[2] = 0;
          return out;
        }

        out.x = 0;
        out.y = 0;
        out.z = 0;
        return out;
      }

      if (vec3 && typeof vec3.fromValues === "function") {
        return vec3.fromValues(0, 0, 0);
      }

      return { x: 0, y: 0, z: 0 };
    }

    return qToEulerSoA(this.x, this.y, this.z, this.w, id, order, out);
  }

  getMat3(id, out) {
    const a = _outputArray(out, 9, this.ArrayType);

    if (!this._isAlive(id)) {
      a[0] = 1;
      a[1] = 0;
      a[2] = 0;
      a[3] = 0;
      a[4] = 1;
      a[5] = 0;
      a[6] = 0;
      a[7] = 0;
      a[8] = 1;
      return a;
    }

    qWriteMat3FromSoA(this.x, this.y, this.z, this.w, id, a, 0);
    return a;
  }

  getMat4(id, out) {
    const a = _outputArray(out, 16, this.ArrayType);

    if (!this._isAlive(id)) {
      a[0] = 1;
      a[1] = 0;
      a[2] = 0;
      a[3] = 0;
      a[4] = 0;
      a[5] = 1;
      a[6] = 0;
      a[7] = 0;
      a[8] = 0;
      a[9] = 0;
      a[10] = 1;
      a[11] = 0;
      a[12] = 0;
      a[13] = 0;
      a[14] = 0;
      a[15] = 1;
      return a;
    }

    qWriteMat4FromSoA(this.x, this.y, this.z, this.w, id, a, 0);
    return a;
  }

  getDualQuaternion(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        out.fill(0);
        out[3] = 1;
        out[7] = 1;
        return out;
      }

      if (quat2 && typeof quat2.fromValues === "function") {
        return quat2.fromValues(0, 0, 0, 1, 0, 0, 0, 1);
      }

      return {
        real: { x: 0, y: 0, z: 0, w: 1 },
        dual: { x: 0, y: 0, z: 0, w: 1 }
      };
    }

    const qx = this.x[id];
    const qy = this.y[id];
    const qz = this.z[id];
    const qw = this.w[id];

    let dx = 0;
    let dy = 0;
    let dz = 0;
    let dw = 0;

    if (out && _isTypedArray(out) && out.length >= 8) {
      out[0] = qx;
      out[1] = qy;
      out[2] = qz;
      out[3] = qw;
      out[4] = dx;
      out[5] = dy;
      out[6] = dz;
      out[7] = dw;
      return out;
    }

    if (quat2 && typeof quat2.fromValues === "function") {
      return quat2.fromValues(qx, qy, qz, qw, dx, dy, dz, dw);
    }

    return {
      real: { x: qx, y: qy, z: qz, w: qw },
      dual: { x: dx, y: dy, z: dz, w: dw }
    };
  }

  applyToObject3D(id, object) {
    if (!object || !this._isAlive(id)) {
      return this;
    }

    if (object.quaternion) {
      const x = this.x[id];
      const y = this.y[id];
      const z = this.z[id];
      const w = this.w[id];

      if (typeof object.quaternion.set === "function") {
        object.quaternion.set(x, y, z, w);
      } else {
        object.quaternion.x = x;
        object.quaternion.y = y;
        object.quaternion.z = z;
        object.quaternion.w = w;
      }
    }

    if (typeof object.updateMatrix === "function") {
      object.updateMatrix();
    }

    return this;
  }

  writeQuaternionAttribute(attribute, first, count) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 4;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(attribute.count, this.count)
      : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      if (!this._isAlive(i)) {
        continue;
      }

      const ao = i * itemSize;
      array[ao] = this.x[i];
      array[ao + 1] = this.y[i];
      array[ao + 2] = this.z[i];
      array[ao + 3] = this.w[i];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeAxisAngleAttributes(axisAttribute, angleAttribute, first, count) {
    if (!axisAttribute || !axisAttribute.array || !angleAttribute || !angleAttribute.array) {
      return this;
    }

    const axisArray = axisAttribute.array;
    const angleArray = angleAttribute.array;
    const axisItemSize = axisAttribute.itemSize || 3;
    const angleItemSize = angleAttribute.itemSize || 1;

    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(axisAttribute.count, angleAttribute.count, this.count)
      : Math.min(start + count, axisAttribute.count, angleAttribute.count, this.count);

    for (let i = start; i < end; ++i) {
      if (!this._isAlive(i)) {
        continue;
      }

      _qTmp4[0] = this.x[i];
      _qTmp4[1] = this.y[i];
      _qTmp4[2] = this.z[i];
      _qTmp4[3] = this.w[i];

      qToAxisAngleInto(_qTmp4, 0, axisArray, i * axisItemSize, angleArray, i * angleItemSize);
    }

    if (typeof axisAttribute.addUpdateRange === "function") {
      axisAttribute.addUpdateRange(start * axisItemSize, (end - start) * axisItemSize);
    }

    if (axisAttribute.needsUpdate !== undefined) {
      axisAttribute.needsUpdate = true;
    }

    if (typeof angleAttribute.addUpdateRange === "function") {
      angleAttribute.addUpdateRange(start * angleItemSize, (end - start) * angleItemSize);
    }

    if (angleAttribute.needsUpdate !== undefined) {
      angleAttribute.needsUpdate = true;
    }

    return this;
  }

  writeEulerAttribute(attribute, order, first, count) {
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
      if (!this._isAlive(i)) {
        continue;
      }

      qToEulerSoA(this.x, this.y, this.z, this.w, i, order, _eulerTmp);

      const ao = i * itemSize;
      array[ao] = _eulerTmp[0];
      array[ao + 1] = _eulerTmp[1];
      array[ao + 2] = _eulerTmp[2];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeMat3Attribute(attribute, first, count) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 9;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(attribute.count, this.count)
      : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      if (!this._isAlive(i)) {
        continue;
      }

      qWriteMat3FromSoA(this.x, this.y, this.z, this.w, i, array, i * itemSize);
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeMat4Attribute(attribute, first, count) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 16;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(attribute.count, this.count)
      : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      if (!this._isAlive(i)) {
        continue;
      }

      qWriteMat4FromSoA(this.x, this.y, this.z, this.w, i, array, i * itemSize);
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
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

    if (options.quaternion !== false && geometry.attributes.quaternion) {
      this.writeQuaternionAttribute(geometry.attributes.quaternion, first, count);
    }

    if (options.rotation !== false && geometry.attributes.rotation) {
      this.writeQuaternionAttribute(geometry.attributes.rotation, first, count);
    }

    if (options.axis !== false && geometry.attributes.axis && geometry.attributes.angle) {
      this.writeAxisAngleAttributes(geometry.attributes.axis, geometry.attributes.angle, first, count);
    }

    if (options.euler !== false && geometry.attributes.euler) {
      this.writeEulerAttribute(geometry.attributes.euler, options.order || "XYZ", first, count);
    }

    if (options.mat3 !== false && geometry.attributes.mat3) {
      this.writeMat3Attribute(geometry.attributes.mat3, first, count);
    }

    if (options.mat4 !== false && geometry.attributes.mat4) {
      this.writeMat4Attribute(geometry.attributes.mat4, first, count);
    }

    return this;
  }

  stats() {
    let alive = 0;
    let enabled = 0;
    let paused = 0;
    let angular = 0;
    let spring = 0;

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

        if ((f & FLAGS.ANGULAR_VELOCITY) !== 0) {
          ++angular;
        }

        if ((f & FLAGS.SPRING) !== 0) {
          ++spring;
        }
      }
    }

    return {
      capacity: this.capacity,
      count: this.count,
      alive: alive,
      enabled: enabled,
      paused: paused,
      angular: angular,
      spring: spring,
      free: this.freeCount,
      cursor: this.cursor,
      simTime: this.simTime,
      pendingDt: this.pendingDt,
      precision: this.precision,
      chunkSize: this.chunkSize,
      budgetMs: this.budgetMs,
      lutSamples: this.lut.samples
    };
  }
}

function createQuaternionSOA(options) {
  return new QuaternionSOA(options);
}

function soaQuatIdentity(xArr, yArr, zArr, wArr, start, end) {
  start = Math.max(0, start | 0);
  end = Math.max(start, end | 0);

  for (let i = start; i < end; ++i) {
    xArr[i] = 0;
    yArr[i] = 0;
    zArr[i] = 0;
    wArr[i] = 1;
  }
}

function soaQuatNormalize(xArr, yArr, zArr, wArr, start, end) {
  start = Math.max(0, start | 0);
  end = Math.max(start, end | 0);

  for (let i = start; i < end; ++i) {
    qNormalizeSoA(xArr, yArr, zArr, wArr, i);
  }
}

function soaQuatMul(dstX, dstY, dstZ, dstW, ax, ay, az, aw, bx, by, bz, bw, start, end) {
  start = Math.max(0, start | 0);
  end = Math.max(start, end | 0);

  for (let i = start; i < end; ++i) {
    const qax = ax[i];
    const qay = ay[i];
    const qaz = az[i];
    const qaw = aw[i];

    const qbx = bx[i];
    const qby = by[i];
    const qbz = bz[i];
    const qbw = bw[i];

    dstX[i] = qaw * qbx + qax * qbw + qay * qbz - qaz * qby;
    dstY[i] = qaw * qby - qax * qbz + qay * qbw + qaz * qbx;
    dstZ[i] = qaw * qbz + qax * qby - qay * qbx + qaz * qbw;
    dstW[i] = qaw * qbw - qax * qbx - qay * qby - qaz * qbz;
  }
}

function soaQuatSlerp(dstX, dstY, dstZ, dstW, ax, ay, az, aw, bx, by, bz, bw, t, start, end) {
  start = Math.max(0, start | 0);
  end = Math.max(start, end | 0);

  const f = clamp(safeNumber(t, 0), 0, 1);

  for (let i = start; i < end; ++i) {
    _qTmp4[0] = ax[i];
    _qTmp4[1] = ay[i];
    _qTmp4[2] = az[i];
    _qTmp4[3] = aw[i];

    _qTmp8[0] = bx[i];
    _qTmp8[1] = by[i];
    _qTmp8[2] = bz[i];
    _qTmp8[3] = bw[i];

    qSlerpInto(_qTmp4, 0, _qTmp4, 0, _qTmp8, 0, f);

    dstX[i] = _qTmp4[0];
    dstY[i] = _qTmp4[1];
    dstZ[i] = _qTmp4[2];
    dstW[i] = _qTmp4[3];
  }
}

function soaQuatNlerp(dstX, dstY, dstZ, dstW, ax, ay, az, aw, bx, by, bz, bw, t, start, end) {
  start = Math.max(0, start | 0);
  end = Math.max(start, end | 0);

  const f = clamp(safeNumber(t, 0), 0, 1);

  for (let i = start; i < end; ++i) {
    _qTmp4[0] = ax[i];
    _qTmp4[1] = ay[i];
    _qTmp4[2] = az[i];
    _qTmp4[3] = aw[i];

    _qTmp8[0] = bx[i];
    _qTmp8[1] = by[i];
    _qTmp8[2] = bz[i];
    _qTmp8[3] = bw[i];

    qLerpInto(_qTmp4, 0, _qTmp4, 0, _qTmp8, 0, f);

    dstX[i] = _qTmp4[0];
    dstY[i] = _qTmp4[1];
    dstZ[i] = _qTmp4[2];
    dstW[i] = _qTmp4[3];
  }
}

export {
  QuaternionSOA,
  createQuaternionSOA,
  FLAGS,
  ROTATION_ORDER,
  FastTrigLUT,
  FAST_LUT,
  getHighLUT,
  getLUT,
  sinFast,
  cosFast,
  sincosFast,
  ScratchPool,
  qIdentityInto,
  qSetInto,
  qCopyInto,
  qDot,
  qLength,
  qSquaredLength,
  qNormalizeInto,
  qConjugateInto,
  qInvertInto,
  qMulInto,
  qAddInto,
  qSubInto,
  qScaleInto,
  qLerpInto,
  qSlerpInto,
  qExpInto,
  qLogInto,
  qPowInto,
  qFromAxisAngleInto,
  qFromAxisAngleFastInto,
  qToAxisAngleInto,
  qFromEulerInto,
  qToEulerInto,
  qFromMat3Into,
  qToMat3Into,
  qFromMat4Into,
  qToMat4Into,
  qFromRotationBetweenInto,
  qLookRotationInto,
  qTwistSwingInto,
  qSquadInto,
  qRotateVec3Into,
  qIntegrateAngularVelocityInto,
  qNormalizeSoA,
  qSetSoA,
  qFromAxisAngleSoA,
  qFromEulerSoA,
  qToEulerSoA,
  qFromRotationBetweenSoA,
  qLookRotationSoA,
  qWriteMat3FromSoA,
  qWriteMat4FromSoA,
  soaQuatIdentity,
  soaQuatNormalize,
  soaQuatMul,
  soaQuatSlerp,
  soaQuatNlerp,
  resolveNoise3D,
  fallbackValueNoise3D,
  fallbackFbm3D,
  detectMobileBudget
};

export default QuaternionSOA;

// Continue with next file: 031_runtime-bridge.js — three.js r185 runtime bridge, pooled Object3D synchronization, instanced buffer streaming, chunked world update, context-aware pipeline hooks, shader/material parameter routing, quaternion/motion/trig integration, and zero-bundler live-scene startup.