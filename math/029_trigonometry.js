// file number : 029
// full path name : math/029_trigonometry.js
// description : Ultra-high-performance trigonometry engine with cached LUTs, SOA batch sin/cos/tan/atan2, angle wrapping, spherical/cylindrical/cartesian conversions, procedural trig fields, pooled scratch memory, chunked non-blocking updates, async yielding, shader-ready per-entity channels, and duck-typed three.js r185 BufferAttribute / Object3D interop without Vite, Vue, client bundlers, static servers, or CDN requests.
// best for : 3d graphics with 1M+ particles, instanced meshes, orbital fields, wind/wave/ripple motion, procedural UV/normal/angular channels, PBR/anime/semi-realistic shader parameter streaming, living dynamic worlds, Android 64-bit real-time simulation, and seamless millimetre-to-galactic angular motion using the provided SOA math stack as the default vector, matrix, and quaternion layer.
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
  ANIMATE: 8,
  USE_SPHERICAL: 16,
  USE_CYLINDRICAL: 32,
  USE_CARTESIAN: 64,
  DIRTY: 128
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

const clamp = _pick(utils, "clamp", _clampRaw);
const lerp = _pick(utils, "lerp", _lerpRaw);
const smoothstep = _pick(utils, "smoothstep", _smoothstepRaw);
const smootherstep = _pick(utils, "smootherstep", _smootherstepRaw);

function modulo(v, m) {
  if (!(m > 0)) {
    return 0;
  }

  const r = v % m;
  return r < 0 ? r + m : r;
}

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

function lerpAngle(a, b, t) {
  return wrapTau(a + shortestAngleDelta(a, b) * safeNumber(t, 0));
}

function slerpAngle(a, b, t, easing) {
  const f = typeof easing === "function" ? easing(safeNumber(t, 0)) : safeNumber(t, 0);
  return wrapTau(a + shortestAngleDelta(a, b) * f);
}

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

class TrigLUT {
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
    this.sin = new this.ArrayType(size + 1);

    for (let i = 0; i < size; ++i) {
      this.sin[i] = Math.sin((i * TAU) / size);
    }

    this.sin[size] = this.sin[0];
  }

  _interp(index, fraction) {
    const table = this.sin;
    const i = index & this.mask;
    const j = i + 1;
    const a = table[i];
    const b = table[j <= this.samples ? j : 0];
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
    const i = (x | 0) + this.quarter;
    const f = x - (x | 0);
    return this._interp(i, f);
  }

  tan(angle) {
    const s = this.sin(angle);
    const c = this.cos(angle);

    if (c > EPS || c < -EPS) {
      return s / c;
    }

    return s >= 0 ? 1e7 : -1e7;
  }

  writeSincos(angle, sinOut, sinIndex, cosOut, cosIndex) {
    if (!_isFiniteNumber(angle)) {
      sinOut[sinIndex] = 0;
      cosOut[cosIndex] = 1;
      return;
    }

    const table = this.sin;
    const size = this.samples;
    const a = modulo(angle, TAU);
    const x = a * this.scale;
    let i = x | 0;
    const f = x - i;

    if (i >= size) {
      i -= size;
    }

    const j = i + 1;
    const s0 = table[i];
    const s1 = table[j <= size ? j : 0];
    const s = s0 + (s1 - s0) * f;

    let ci = i + this.quarter;

    if (ci >= size) {
      ci -= size;
    }

    const cj = ci + 1;
    const c0 = table[ci];
    const c1 = table[cj <= size ? cj : 0];
    const c = c0 + (c1 - c0) * f;

    sinOut[sinIndex] = s;
    cosOut[cosIndex] = c;
  }
}

const FAST_LUT = new TrigLUT(4096, "fast");

let HIGH_LUT = null;

function getHighLUT() {
  if (!HIGH_LUT) {
    HIGH_LUT = new TrigLUT(16384, "high");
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

function tanFast(angle, lut) {
  return (lut || FAST_LUT).tan(angle);
}

function sincosFast(angle, out, off, lut) {
  const table = lut || FAST_LUT;
  table.writeSincos(angle, out, off, out, off + 1);
  return out;
}

function quatIdentityInto(arr, off) {
  arr[off] = 0;
  arr[off + 1] = 0;
  arr[off + 2] = 0;
  arr[off + 3] = 1;
}

function quatNormalizeInto(arr, off) {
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
    quatIdentityInto(arr, off);
  }
}

function quatFromAxisAngle(axisX, axisY, axisZ, angle, out, off) {
  const len = Math.sqrt(axisX * axisX + axisY * axisY + axisZ * axisZ);

  if (len < EPS) {
    quatIdentityInto(out, off);
    return out;
  }

  const inv = 1 / len;
  const hx = axisX * inv;
  const hy = axisY * inv;
  const hz = axisZ * inv;
  const half = safeNumber(angle, 0) * 0.5;
  const s = Math.sin(half);

  out[off] = hx * s;
  out[off + 1] = hy * s;
  out[off + 2] = hz * s;
  out[off + 3] = Math.cos(half);

  quatNormalizeInto(out, off);
  return out;
}

function soaSin(dst, src, count, lut) {
  const table = lut || FAST_LUT;
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    dst[i] = table.sin(src[i]);
  }

  return dst;
}

function soaCos(dst, src, count, lut) {
  const table = lut || FAST_LUT;
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    dst[i] = table.cos(src[i]);
  }

  return dst;
}

function soaTan(dst, src, count, lut) {
  const table = lut || FAST_LUT;
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    dst[i] = table.tan(src[i]);
  }

  return dst;
}

function soaSincos(sinDst, cosDst, src, count, lut) {
  const table = lut || FAST_LUT;
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    table.writeSincos(src[i], sinDst, i, cosDst, i);
  }

  return sinDst;
}

function soaAtan2(dst, y, x, count) {
  count = Math.max(0, count | 0);

  const yIsArray = _isTypedArray(y);
  const xIsArray = _isTypedArray(x);
  const yScalar = yIsArray ? 0 : safeNumber(y, 0);
  const xScalar = xIsArray ? 0 : safeNumber(x, 0);

  for (let i = 0; i < count; ++i) {
    const yy = yIsArray ? y[i] : yScalar;
    const xx = xIsArray ? x[i] : xScalar;
    dst[i] = wrapTau(Math.atan2(yy, xx));
  }

  return dst;
}

function soaNormalizeAngles(dst, src, count) {
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    dst[i] = wrapTau(src[i]);
  }

  return dst;
}

function soaWrapPiAngles(dst, src, count) {
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    dst[i] = wrapPi(src[i]);
  }

  return dst;
}

function soaLerpAngles(dst, a, b, t, count) {
  count = Math.max(0, count | 0);

  const aIsArray = _isTypedArray(a);
  const bIsArray = _isTypedArray(b);
  const tIsArray = _isTypedArray(t);

  const aScalar = aIsArray ? 0 : safeNumber(a, 0);
  const bScalar = bIsArray ? 0 : safeNumber(b, 0);
  const tScalar = tIsArray ? 0 : safeNumber(t, 0);

  for (let i = 0; i < count; ++i) {
    const aa = aIsArray ? a[i] : aScalar;
    const bb = bIsArray ? b[i] : bScalar;
    const tt = tIsArray ? t[i] : tScalar;
    dst[i] = lerpAngle(aa, bb, tt);
  }

  return dst;
}

function soaSlerpAngles(dst, a, b, t, count, easing) {
  count = Math.max(0, count | 0);

  const aIsArray = _isTypedArray(a);
  const bIsArray = _isTypedArray(b);
  const tIsArray = _isTypedArray(t);

  const aScalar = aIsArray ? 0 : safeNumber(a, 0);
  const bScalar = bIsArray ? 0 : safeNumber(b, 0);
  const tScalar = tIsArray ? 0 : safeNumber(t, 0);

  for (let i = 0; i < count; ++i) {
    const aa = aIsArray ? a[i] : aScalar;
    const bb = bIsArray ? b[i] : bScalar;
    const tt = tIsArray ? t[i] : tScalar;
    dst[i] = slerpAngle(aa, bb, tt, easing);
  }

  return dst;
}

function soaSphericalToCartesian(dst, radius, theta, phi, count, lut) {
  const table = lut || FAST_LUT;
  count = Math.max(0, count | 0);

  const rIsArray = _isTypedArray(radius);
  const tIsArray = _isTypedArray(theta);
  const pIsArray = _isTypedArray(phi);

  const rScalar = rIsArray ? 0 : safeNumber(radius, 1);
  const tScalar = tIsArray ? 0 : safeNumber(theta, 0);
  const pScalar = pIsArray ? 0 : safeNumber(phi, HALF_PI);

  for (let i = 0; i < count; ++i) {
    const r = rIsArray ? radius[i] : rScalar;
    const th = tIsArray ? theta[i] : tScalar;
    const ph = pIsArray ? phi[i] : pScalar;

    const sinPhi = table.sin(ph);
    const cosPhi = table.cos(ph);
    const sinTheta = table.sin(th);
    const cosTheta = table.cos(th);

    const o = i * 3;
    dst[o] = r * sinPhi * cosTheta;
    dst[o + 1] = r * cosPhi;
    dst[o + 2] = r * sinPhi * sinTheta;
  }

  return dst;
}

function soaCartesianToSpherical(radius, theta, phi, src, count) {
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    const o = i * 3;
    const x = src[o];
    const y = src[o + 1];
    const z = src[o + 2];

    const r = Math.sqrt(x * x + y * y + z * z);
    radius[i] = r;

    if (r > EPS) {
      theta[i] = wrapTau(Math.atan2(z, x));
      phi[i] = Math.acos(clamp(y / r, -1, 1));
    } else {
      theta[i] = 0;
      phi[i] = HALF_PI;
    }
  }

  return radius;
}

function soaCylindricalToCartesian(dst, radius, theta, height, count, lut) {
  const table = lut || FAST_LUT;
  count = Math.max(0, count | 0);

  const rIsArray = _isTypedArray(radius);
  const tIsArray = _isTypedArray(theta);
  const hIsArray = _isTypedArray(height);

  const rScalar = rIsArray ? 0 : safeNumber(radius, 1);
  const tScalar = tIsArray ? 0 : safeNumber(theta, 0);
  const hScalar = hIsArray ? 0 : safeNumber(height, 0);

  for (let i = 0; i < count; ++i) {
    const r = rIsArray ? radius[i] : rScalar;
    const th = tIsArray ? theta[i] : tScalar;
    const h = hIsArray ? height[i] : hScalar;

    const cosTheta = table.cos(th);
    const sinTheta = table.sin(th);

    const o = i * 3;
    dst[o] = r * cosTheta;
    dst[o + 1] = h;
    dst[o + 2] = r * sinTheta;
  }

  return dst;
}

function soaRotate2D(dst, src, angle, count, lut) {
  const table = lut || FAST_LUT;
  count = Math.max(0, count | 0);

  const aIsArray = _isTypedArray(angle);
  const aScalar = aIsArray ? 0 : safeNumber(angle, 0);

  for (let i = 0; i < count; ++i) {
    const a = aIsArray ? angle[i] : aScalar;
    const c = table.cos(a);
    const s = table.sin(a);

    const o = i * 2;
    const x = src[o];
    const y = src[o + 1];

    dst[o] = x * c - y * s;
    dst[o + 1] = x * s + y * c;
  }

  return dst;
}

function soaRotateAxis(dst, src, axis, angle, count, lut) {
  const table = lut || FAST_LUT;
  count = Math.max(0, count | 0);

  const axisIsArray = _isTypedArray(axis);
  const angleIsArray = _isTypedArray(angle);

  let axScalar = 0;
  let ayScalar = 1;
  let azScalar = 0;

  if (!axisIsArray) {
    if (axis && typeof axis === "object") {
      axScalar = safeNumber(axis.x, 0);
      ayScalar = safeNumber(axis.y, 1);
      azScalar = safeNumber(axis.z, 0);
    } else if (_isTypedArray(axis)) {
      axScalar = safeNumber(axis[0], 0);
      ayScalar = safeNumber(axis[1], 1);
      azScalar = safeNumber(axis[2], 0);
    }

    const len = Math.sqrt(axScalar * axScalar + ayScalar * ayScalar + azScalar * azScalar);

    if (len > EPS) {
      const inv = 1 / len;
      axScalar *= inv;
      ayScalar *= inv;
      azScalar *= inv;
    } else {
      axScalar = 0;
      ayScalar = 1;
      azScalar = 0;
    }
  }

  const aScalar = angleIsArray ? 0 : safeNumber(angle, 0);

  for (let i = 0; i < count; ++i) {
    const o = i * 3;

    let ax = axScalar;
    let ay = ayScalar;
    let az = azScalar;

    if (axisIsArray) {
      const ao = i * 3;
      ax = axis[ao];
      ay = axis[ao + 1];
      az = axis[ao + 2];

      const len = Math.sqrt(ax * ax + ay * ay + az * az);

      if (len > EPS) {
        const inv = 1 / len;
        ax *= inv;
        ay *= inv;
        az *= inv;
      } else {
        ax = 0;
        ay = 1;
        az = 0;
      }
    }

    const a = angleIsArray ? angle[i] : aScalar;
    const c = table.cos(a);
    const s = table.sin(a);
    const t = 1 - c;

    const vx = src[o];
    const vy = src[o + 1];
    const vz = src[o + 2];

    const dot = ax * vx + ay * vy + az * vz;

    const cx = ay * vz - az * vy;
    const cy = az * vx - ax * vz;
    const cz = ax * vy - ay * vx;

    dst[o] = vx * c + cx * s + ax * dot * t;
    dst[o + 1] = vy * c + cy * s + ay * dot * t;
    dst[o + 2] = vz * c + cz * s + az * dot * t;
  }

  return dst;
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
        return simplex.createNoise3D();
      } catch (_error) {
        /* fall through */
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

  return fallbackValueNoise3D;
}

function soaFillAngularNoise(angles, positions, count, amplitude, frequency, time, seed, noiseFn) {
  const noise = noiseFn || resolveNoise3D();
  const amp = safeNumber(amplitude, 1);
  const freq = safeNumber(frequency, 0.05);
  const t = safeNumber(time, 0);
  const s = safeNumber(seed, 0) * 0.0001;
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    const o = i * 3;
    const x = positions[o] * freq + t * 0.31 + s;
    const y = positions[o + 1] * freq - t * 0.17 + s;
    const z = positions[o + 2] * freq + t * 0.23 + s;

    const n = noise(x, y, z);
    angles[i] = wrapTau(angles[i] + n * amp);
  }

  return angles;
}

function fillSineWave(out, count, amplitude, frequency, phase, offset, lut) {
  const table = lut || FAST_LUT;
  const amp = safeNumber(amplitude, 1);
  const freq = safeNumber(frequency, 1);
  const ph = safeNumber(phase, 0);
  const off = safeNumber(offset, 0);
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    out[i] = off + amp * table.sin(i * freq + ph);
  }

  return out;
}

function fillCosineWave(out, count, amplitude, frequency, phase, offset, lut) {
  const table = lut || FAST_LUT;
  const amp = safeNumber(amplitude, 1);
  const freq = safeNumber(frequency, 1);
  const ph = safeNumber(phase, 0);
  const off = safeNumber(offset, 0);
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    out[i] = off + amp * table.cos(i * freq + ph);
  }

  return out;
}

function fillRadialRipple(dst, positions, count, centerX, centerY, centerZ, amplitude, frequency, phase, lut) {
  const table = lut || FAST_LUT;
  const amp = safeNumber(amplitude, 1);
  const freq = safeNumber(frequency, 1);
  const ph = safeNumber(phase, 0);
  const cx = safeNumber(centerX, 0);
  const cy = safeNumber(centerY, 0);
  const cz = safeNumber(centerZ, 0);
  count = Math.max(0, count | 0);

  for (let i = 0; i < count; ++i) {
    const o = i * 3;
    const dx = positions[o] - cx;
    const dy = positions[o + 1] - cy;
    const dz = positions[o + 2] - cz;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

    dst[i] = amp * table.sin(dist * freq + ph);
  }

  return dst;
}

class TrigEngine {
  constructor(options) {
    options = options || {};

    this.precision = options.precision === "high" ? "high" : "fast";
    this.lut = new TrigLUT(safeNumber(options.lutSamples, this.precision === "high" ? 16384 : 4096), this.precision);
    this.ArrayType = this.lut.ArrayType;

    this.capacity = Math.max(64, safeNumber(options.capacity, 1024) | 0);
    this.count = 0;
    this.freeCount = 0;
    this.cursor = 0;
    this.simTime = 0;

    this.chunkSize = Math.max(1024, safeNumber(options.chunkSize, 16384) | 0);
    this.budgetMs = Math.max(1, safeNumber(options.budgetMs, 8));

    this.scratch = new ScratchPool(this.ArrayType);
    this.noise3D = resolveNoise3D(options.noise3D);

    this.flags = new Uint8Array(this.capacity);
    this.angles = new this.ArrayType(this.capacity);
    this.angularVelocity = new this.ArrayType(this.capacity);
    this.radii = new this.ArrayType(this.capacity);
    this.theta = new this.ArrayType(this.capacity);
    this.phi = new this.ArrayType(this.capacity);
    this.heights = new this.ArrayType(this.capacity);
    this.sin = new this.ArrayType(this.capacity);
    this.cos = new this.ArrayType(this.capacity);
    this.pos = new this.ArrayType(this.capacity * 3);

    this.radii.fill(1);
    this.phi.fill(HALF_PI);
    this.cos.fill(1);

    this.free = new Int32Array(this.capacity);

    this.tan = null;
    this.thetaVelocity = null;
    this.phiVelocity = null;

    this._tmpQuat = new this.ArrayType(4);
    quatIdentityInto(this._tmpQuat, 0);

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

  _ensureStream(name, initializer) {
    if (this[name]) {
      return this[name];
    }

    const arr = new this.ArrayType(this.capacity);

    if (typeof initializer === "function") {
      initializer(arr, this.count);
    }

    this[name] = arr;
    return arr;
  }

  _resize(newCapacity) {
    const oldCapacity = this.capacity;
    newCapacity = Math.max(newCapacity, oldCapacity + 1, oldCapacity << 1);

    this.flags = _resizeUint8(this.flags, newCapacity);
    this.angles = _resizeFloat(this.angles, newCapacity, this.ArrayType);
    this.angularVelocity = _resizeFloat(this.angularVelocity, newCapacity, this.ArrayType);
    this.radii = _resizeFloat(this.radii, newCapacity, this.ArrayType);
    this.theta = _resizeFloat(this.theta, newCapacity, this.ArrayType);
    this.phi = _resizeFloat(this.phi, newCapacity, this.ArrayType);
    this.heights = _resizeFloat(this.heights, newCapacity, this.ArrayType);
    this.sin = _resizeFloat(this.sin, newCapacity, this.ArrayType);
    this.cos = _resizeFloat(this.cos, newCapacity, this.ArrayType);
    this.pos = _resizeFloat(this.pos, newCapacity * 3, this.ArrayType);
    this.free = _resizeInt32(this.free, newCapacity, 0, oldCapacity);

    for (let i = oldCapacity; i < newCapacity; ++i) {
      this.radii[i] = 1;
      this.phi[i] = HALF_PI;
      this.cos[i] = 1;
    }

    if (this.tan) {
      this.tan = _resizeFloat(this.tan, newCapacity, this.ArrayType);
    }

    if (this.thetaVelocity) {
      this.thetaVelocity = _resizeFloat(this.thetaVelocity, newCapacity, this.ArrayType);
    }

    if (this.phiVelocity) {
      this.phiVelocity = _resizeFloat(this.phiVelocity, newCapacity, this.ArrayType);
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

  _resetId(id) {
    this.flags[id] = FLAGS.ALIVE | FLAGS.ENABLED;
    this.angles[id] = 0;
    this.angularVelocity[id] = 0;
    this.radii[id] = 1;
    this.theta[id] = 0;
    this.phi[id] = HALF_PI;
    this.heights[id] = 0;
    this.sin[id] = 0;
    this.cos[id] = 1;

    const o = id * 3;
    this.pos[o] = 0;
    this.pos[o + 1] = 0;
    this.pos[o + 2] = 0;

    if (this.tan) {
      this.tan[id] = 0;
    }

    if (this.thetaVelocity) {
      this.thetaVelocity[id] = 0;
    }

    if (this.phiVelocity) {
      this.phiVelocity[id] = 0;
    }

    quatIdentityInto(this._tmpQuat, 0);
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

    this._resetId(id);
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
    this.angles.fill(0);
    this.angularVelocity.fill(0);
    this.radii.fill(1);
    this.theta.fill(0);
    this.phi.fill(HALF_PI);
    this.heights.fill(0);
    this.sin.fill(0);
    this.cos.fill(1);
    this.pos.fill(0);

    if (this.tan) this.tan.fill(0);
    if (this.thetaVelocity) this.thetaVelocity.fill(0);
    if (this.phiVelocity) this.phiVelocity.fill(0);

    return this;
  }

  setEnabled(id, enabled) {
    if (!this._isAlive(id)) return this;

    if (enabled) {
      this.flags[id] |= FLAGS.ENABLED;
    } else {
      this.flags[id] &= ~FLAGS.ENABLED;
    }

    return this;
  }

  setPaused(id, paused) {
    if (!this._isAlive(id)) return this;

    if (paused) {
      this.flags[id] |= FLAGS.PAUSED;
    } else {
      this.flags[id] &= ~FLAGS.PAUSED;
    }

    return this;
  }

  setAngle(id, angle) {
    if (!this._isAlive(id)) return this;

    this.angles[id] = wrapTau(angle);
    this.flags[id] |= FLAGS.DIRTY;
    return this;
  }

  setAngularVelocity(id, velocity) {
    if (!this._isAlive(id)) return this;

    this.angularVelocity[id] = safeNumber(velocity, 0);
    this.flags[id] |= FLAGS.ANIMATE | FLAGS.DIRTY;
    return this;
  }

  setThetaVelocity(id, velocity) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("thetaVelocity");
    this.thetaVelocity[id] = safeNumber(velocity, 0);
    this.flags[id] |= FLAGS.ANIMATE | FLAGS.DIRTY;
    return this;
  }

  setPhiVelocity(id, velocity) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("phiVelocity");
    this.phiVelocity[id] = safeNumber(velocity, 0);
    this.flags[id] |= FLAGS.ANIMATE | FLAGS.DIRTY;
    return this;
  }

  setSpherical(id, radius, theta, phi) {
    if (!this._isAlive(id)) return this;

    this.radii[id] = safeNumber(radius, 1);
    this.theta[id] = wrapTau(theta);
    this.phi[id] = wrapTau(phi);
    this.flags[id] |= FLAGS.USE_SPHERICAL | FLAGS.DIRTY;
    this.flags[id] &= ~(FLAGS.USE_CYLINDRICAL | FLAGS.USE_CARTESIAN);
    return this;
  }

  setCylindrical(id, radius, theta, height) {
    if (!this._isAlive(id)) return this;

    this.radii[id] = safeNumber(radius, 1);
    this.theta[id] = wrapTau(theta);
    this.heights[id] = safeNumber(height, 0);
    this.flags[id] |= FLAGS.USE_CYLINDRICAL | FLAGS.DIRTY;
    this.flags[id] &= ~(FLAGS.USE_SPHERICAL | FLAGS.USE_CARTESIAN);
    return this;
  }

  setCartesian(id, x, y, z) {
    if (!this._isAlive(id)) return this;

    const o = id * 3;
    this.pos[o] = safeNumber(x, 0);
    this.pos[o + 1] = safeNumber(y, 0);
    this.pos[o + 2] = safeNumber(z, 0);
    this.flags[id] |= FLAGS.USE_CARTESIAN | FLAGS.DIRTY;
    this.flags[id] &= ~(FLAGS.USE_SPHERICAL | FLAGS.USE_CYLINDRICAL);
    return this;
  }

  enableTan(id) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("tan");
    this.tan[id] = 0;
    return this;
  }

  _processRange(start, end, dt) {
    const flags = this.flags;
    const angles = this.angles;
    const angularVelocity = this.angularVelocity;
    const radii = this.radii;
    const theta = this.theta;
    const phi = this.phi;
    const heights = this.heights;
    const sinArr = this.sin;
    const cosArr = this.cos;
    const pos = this.pos;
    const tanArr = this.tan;
    const thetaVelocity = this.thetaVelocity;
    const phiVelocity = this.phiVelocity;
    const lut = this.lut;

    for (let id = start; id < end; ++id) {
      if (!this._isActive(id)) {
        continue;
      }

      const f = flags[id];
      let a = angles[id];

      if ((f & FLAGS.ANIMATE) !== 0) {
        a += angularVelocity[id] * dt;
        a = wrapTau(a);
        angles[id] = a;
      }

      lut.writeSincos(a, sinArr, id, cosArr, id);

      if (tanArr) {
        const c = cosArr[id];
        tanArr[id] = (c > EPS || c < -EPS) ? sinArr[id] / c : (sinArr[id] >= 0 ? 1e7 : -1e7);
      }

      if (thetaVelocity) {
        theta[id] = wrapTau(theta[id] + thetaVelocity[id] * dt);
      }

      if (phiVelocity) {
        phi[id] = wrapTau(phi[id] + phiVelocity[id] * dt);
      }

      const o = id * 3;

      if ((f & FLAGS.USE_SPHERICAL) !== 0) {
        const r = radii[id];
        const th = theta[id];
        const ph = phi[id];

        const sinPhi = lut.sin(ph);
        const cosPhi = lut.cos(ph);
        const sinTheta = lut.sin(th);
        const cosTheta = lut.cos(th);

        pos[o] = r * sinPhi * cosTheta;
        pos[o + 1] = r * cosPhi;
        pos[o + 2] = r * sinPhi * sinTheta;
      } else if ((f & FLAGS.USE_CYLINDRICAL) !== 0) {
        const r = radii[id];
        const th = theta[id];
        const h = heights[id];

        const cosTheta = lut.cos(th);
        const sinTheta = lut.sin(th);

        pos[o] = r * cosTheta;
        pos[o + 1] = h;
        pos[o + 2] = r * sinTheta;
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
    const start = NOW();
    const count = this.count;

    this.simTime += dt;

    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processRange(i, end, dt);
      i = end;

      if (budget > 0 && NOW() - start > budget) {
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
    const start = NOW();
    const count = this.count;

    this.simTime += dt;

    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processRange(i, end, dt);
      i = end;

      if (budget > 0 && NOW() - start > budget) {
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

  getAngle(id) {
    return this._isAlive(id) ? this.angles[id] : 0;
  }

  getSin(id) {
    return this._isAlive(id) ? this.sin[id] : 0;
  }

  getCos(id) {
    return this._isAlive(id) ? this.cos[id] : 1;
  }

  getTan(id) {
    if (!this._isAlive(id)) {
      return 0;
    }

    if (this.tan) {
      return this.tan[id];
    }

    const c = this.cos[id];
    return (c > EPS || c < -EPS) ? this.sin[id] / c : (this.sin[id] >= 0 ? 1e7 : -1e7);
  }

  getPosition(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
      }

      return out;
    }

    const o = id * 3;

    if (out) {
      out[0] = this.pos[o];
      out[1] = this.pos[o + 1];
      out[2] = this.pos[o + 2];
      return out;
    }

    if (vec3 && typeof vec3.fromValues === "function") {
      return vec3.fromValues(this.pos[o], this.pos[o + 1], this.pos[o + 2]);
    }

    return { x: this.pos[o], y: this.pos[o + 1], z: this.pos[o + 2] };
  }

  getPositionVec2(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        out[0] = 0;
        out[1] = 0;
      }

      return out;
    }

    const o = id * 3;

    if (out) {
      out[0] = this.pos[o];
      out[1] = this.pos[o + 2];
      return out;
    }

    if (vec2 && typeof vec2.fromValues === "function") {
      return vec2.fromValues(this.pos[o], this.pos[o + 2]);
    }

    return { x: this.pos[o], y: this.pos[o + 2] };
  }

  getSpherical(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        out[0] = 0;
        out[1] = 0;
        out[2] = HALF_PI;
      }

      return out;
    }

    if (out) {
      out[0] = this.radii[id];
      out[1] = this.theta[id];
      out[2] = this.phi[id];
      return out;
    }

    return { radius: this.radii[id], theta: this.theta[id], phi: this.phi[id] };
  }

  getCylindrical(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
      }

      return out;
    }

    if (out) {
      out[0] = this.radii[id];
      out[1] = this.theta[id];
      out[2] = this.heights[id];
      return out;
    }

    return { radius: this.radii[id], theta: this.theta[id], height: this.heights[id] };
  }

  getQuaternion(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        quatIdentityInto(out, 0);
      }

      return out;
    }

    quatFromAxisAngle(0, 1, 0, this.angles[id], this._tmpQuat, 0);

    if (out) {
      out[0] = this._tmpQuat[0];
      out[1] = this._tmpQuat[1];
      out[2] = this._tmpQuat[2];
      out[3] = this._tmpQuat[3];
      return out;
    }

    if (quat && typeof quat.fromValues === "function") {
      return quat.fromValues(this._tmpQuat[0], this._tmpQuat[1], this._tmpQuat[2], this._tmpQuat[3]);
    }

    return {
      x: this._tmpQuat[0],
      y: this._tmpQuat[1],
      z: this._tmpQuat[2],
      w: this._tmpQuat[3]
    };
  }

  getDualQuaternion(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        out.fill(0);
        out[3] = 1;
        out[7] = 1;
      }

      return out;
    }

    quatFromAxisAngle(0, 1, 0, this.angles[id], this._tmpQuat, 0);

    const o = id * 3;
    const qx = this._tmpQuat[0];
    const qy = this._tmpQuat[1];
    const qz = this._tmpQuat[2];
    const qw = this._tmpQuat[3];

    const px = this.pos[o];
    const py = this.pos[o + 1];
    const pz = this.pos[o + 2];

    const dx = 0.5 * (qw * px + qy * pz - qz * py);
    const dy = 0.5 * (qw * py + qz * px - qx * pz);
    const dz = 0.5 * (qw * pz + qx * py - qy * px);
    const dw = -0.5 * (qx * px + qy * py + qz * pz);

    if (out) {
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

    const o = id * 3;

    if (object.position) {
      if (typeof object.position.set === "function") {
        object.position.set(this.pos[o], this.pos[o + 1], this.pos[o + 2]);
      } else {
        object.position.x = this.pos[o];
        object.position.y = this.pos[o + 1];
        object.position.z = this.pos[o + 2];
      }
    }

    if (object.quaternion) {
      quatFromAxisAngle(0, 1, 0, this.angles[id], this._tmpQuat, 0);

      if (typeof object.quaternion.set === "function") {
        object.quaternion.set(this._tmpQuat[0], this._tmpQuat[1], this._tmpQuat[2], this._tmpQuat[3]);
      } else {
        object.quaternion.x = this._tmpQuat[0];
        object.quaternion.y = this._tmpQuat[1];
        object.quaternion.z = this._tmpQuat[2];
        object.quaternion.w = this._tmpQuat[3];
      }
    }

    if (typeof object.updateMatrix === "function") {
      object.updateMatrix();
    }

    return this;
  }

  _writeScalarAttribute(attribute, source, first, count) {
    if (!attribute || !attribute.array || !source) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 1;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(attribute.count, this.count)
      : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      array[i * itemSize] = source[i];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeAngleAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.angles, first, count);
  }

  writeSinAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.sin, first, count);
  }

  writeCosAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.cos, first, count);
  }

  writeTanAttribute(attribute, first, count) {
    if (!this.tan) {
      this._ensureStream("tan");

      const start = first === undefined ? 0 : first | 0;
      const end = count === undefined
        ? Math.min(attribute && attribute.count ? attribute.count : this.count, this.count)
        : Math.min(start + count, this.count);

      for (let i = start; i < end; ++i) {
        const c = this.cos[i];
        this.tan[i] = (c > EPS || c < -EPS) ? this.sin[i] / c : (this.sin[i] >= 0 ? 1e7 : -1e7);
      }
    }

    return this._writeScalarAttribute(attribute, this.tan, first, count);
  }

  writePositionAttribute(attribute, first, count) {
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
      const so = i * 3;
      const ao = i * itemSize;

      array[ao] = this.pos[so];
      array[ao + 1] = this.pos[so + 1];
      array[ao + 2] = this.pos[so + 2];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeSphericalAttribute(attribute, first, count) {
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
      array[ao] = this.radii[i];
      array[ao + 1] = this.theta[i];
      array[ao + 2] = this.phi[i];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeCylindricalAttribute(attribute, first, count) {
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
      array[ao] = this.radii[i];
      array[ao + 1] = this.theta[i];
      array[ao + 2] = this.heights[i];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeDirectionAttribute(attribute, first, count) {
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
      const so = i * 3;
      const ao = i * itemSize;

      const x = this.pos[so];
      const y = this.pos[so + 1];
      const z = this.pos[so + 2];
      const len = Math.sqrt(x * x + y * y + z * z);

      if (len > EPS) {
        const inv = 1 / len;
        array[ao] = x * inv;
        array[ao + 1] = y * inv;
        array[ao + 2] = z * inv;
      } else {
        array[ao] = 0;
        array[ao + 1] = 1;
        array[ao + 2] = 0;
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

  writeUVAttribute(attribute, first, count) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 2;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? Math.min(attribute.count, this.count)
      : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      const ao = i * itemSize;
      array[ao] = wrapTau(this.theta[i]) / TAU;
      array[ao + 1] = clamp(this.phi[i] / PI, 0, 1);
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

    if (options.angle !== false && geometry.attributes.angle) {
      this.writeAngleAttribute(geometry.attributes.angle, first, count);
    }

    if (options.sin !== false && geometry.attributes.sin) {
      this.writeSinAttribute(geometry.attributes.sin, first, count);
    }

    if (options.cos !== false && geometry.attributes.cos) {
      this.writeCosAttribute(geometry.attributes.cos, first, count);
    }

    if (options.tan !== false && geometry.attributes.tan) {
      this.writeTanAttribute(geometry.attributes.tan, first, count);
    }

    if (options.position !== false && geometry.attributes.position) {
      this.writePositionAttribute(geometry.attributes.position, first, count);
    }

    if (options.spherical !== false && geometry.attributes.spherical) {
      this.writeSphericalAttribute(geometry.attributes.spherical, first, count);
    }

    if (options.cylindrical !== false && geometry.attributes.cylindrical) {
      this.writeCylindricalAttribute(geometry.attributes.cylindrical, first, count);
    }

    if (options.direction !== false && geometry.attributes.direction) {
      this.writeDirectionAttribute(geometry.attributes.direction, first, count);
    }

    if (options.uv !== false && geometry.attributes.uv) {
      this.writeUVAttribute(geometry.attributes.uv, first, count);
    }

    return this;
  }

  fillAngularNoise(first, count, amplitude, frequency, time, seed) {
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined
      ? this.count
      : Math.min(start + count, this.count);

    soaFillAngularNoise(
      this.angles.subarray(start, end),
      this.pos.subarray(start * 3, end * 3),
      end - start,
      amplitude,
      frequency,
      time,
      seed,
      this.noise3D
    );

    for (let i = start; i < end; ++i) {
      this.flags[i] |= FLAGS.DIRTY;
    }

    return this;
  }

  stats() {
    let alive = 0;
    let enabled = 0;
    let paused = 0;
    let animated = 0;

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

        if ((f & FLAGS.ANIMATE) !== 0) {
          ++animated;
        }
      }
    }

    return {
      capacity: this.capacity,
      count: this.count,
      alive: alive,
      enabled: enabled,
      paused: paused,
      animated: animated,
      free: this.freeCount,
      cursor: this.cursor,
      simTime: this.simTime,
      precision: this.precision,
      chunkSize: this.chunkSize,
      budgetMs: this.budgetMs,
      lutSamples: this.lut.samples
    };
  }
}

function createTrigEngine(options) {
  return new TrigEngine(options);
}

const Trigonometry = TrigEngine;

export {
  TrigLUT,
  TrigEngine,
  Trigonometry,
  createTrigEngine,
  FLAGS,
  FAST_LUT,
  getHighLUT,
  getLUT,
  sinFast,
  cosFast,
  tanFast,
  sincosFast,
  wrapTau,
  wrapPi,
  shortestAngleDelta,
  lerpAngle,
  slerpAngle,
  soaSin,
  soaCos,
  soaTan,
  soaSincos,
  soaAtan2,
  soaNormalizeAngles,
  soaWrapPiAngles,
  soaLerpAngles,
  soaSlerpAngles,
  soaSphericalToCartesian,
  soaCartesianToSpherical,
  soaCylindricalToCartesian,
  soaRotate2D,
  soaRotateAxis,
  soaFillAngularNoise,
  fillSineWave,
  fillCosineWave,
  fillRadialRipple,
  resolveNoise3D,
  fallbackValueNoise3D,
  quatIdentityInto,
  quatNormalizeInto,
  quatFromAxisAngle,
  ScratchPool
};

export default TrigEngine;

