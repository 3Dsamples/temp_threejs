// file number : 058
// full path name : src/math/058_rigid-transform-fields.js
// description : Complete rigid-transform / pose-field system (native ESM) — TRS SOA
//               (translation + quaternion rotation + non-uniform scale), column-major
//               three.js r185 Matrix4 SOA, unit dual-quaternion SOA, Matrix3 normal-frame
//               SOA, double-single (hi/lo) world-position SOA with floating-origin
//               recentering, exact compose / decompose, rigid inverse, parent-child
//               hierarchy propagation with cached topological order, dual-quaternion
//               linear-blend skinning, procedural orbital (Kepler) / IK (FABRIK + CCD) /
//               vehicle (chassis + steering + spin + suspension) / character (crowd root
//               motion + limb swing + head bob) pose fields, noise-driven scatter pose
//               fields, 10M-unit bucketed zero-GC typed-array pool system with a byte
//               budget, pooled SOA / scratch / update-range recycling, chunked async
//               non-blocking kernels for every hot path, live Float16 / Float32 / Float64
//               precision migration, dirty-range BufferAttribute /
//               InstancedBufferAttribute / InterleavedBuffer / InstancedInterleavedBuffer
//               streaming, BufferGeometry baking, EventDispatcher / Layers / Timer core
//               integration, zero-copy transferable worker packets, and deterministic
//               fixed-step pose streams. No strict-mode directive, no CommonJS, no Vite,
//               no Vue, no client bundler, no static-server requirement, no CDN request.
// best for : 3d graphics — 1M..10M instanced rigid bodies, asteroids / debris / foliage /
//            crowd transforms, skeletal bone palettes and dual-quaternion skinning,
//            vehicle chassis / wheel rigs, orbital mechanics at galactic offsets,
//            floating-origin open worlds from millimetres to megaparsecs, Android 64-bit
//            real-time pose updates without freezing the main thread, and direct
//            three.js r185 instanceMatrix / InstancedBufferAttribute streaming.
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
import * as stability from "./math/036_numerical-stability.js";
import * as noiseFamily from "./math/044_noise-family.js";
import * as blueNoise from "./math/046_blue-noise.js";
import * as sampling from "./math/053_sampling.js";
import * as approx from "./math/054_approximation.js";
import * as rotation from "./math/057_rotation-representations.js";

import * as coreEvents from "./core/001_EventDispatcher.js";
import * as coreLayers from "./core/003_Layers.js";
import * as coreTimer from "./core/004_Timer.js";
import * as coreBufferAttribute from "./core/011_BufferAttribute.js";
import * as coreInstancedAttribute from "./core/012_InstancedBufferAttribute.js";
import * as coreInstancedInterleaved from "./core/013_InstancedInterleavedBuffer.js";
import * as coreGeometry from "./core/014_BufferGeometry.js";
import * as coreInterleavedAttribute from "./core/017_InterleavedBufferAttribute.js";
import * as coreInterleaved from "./core/019_InterleavedBuffer.js";

const G = typeof globalThis !== "undefined" ? globalThis : {};

const NOW =
  G.performance && typeof G.performance.now === "function"
    ? function nowPerf() { return G.performance.now(); }
    : function nowDate() { return Date.now(); };

const SET_TIMEOUT =
  typeof G.setTimeout === "function"
    ? G.setTimeout
    : function fallbackTimeout(fn) { fn(); };

export const VERSION = "1.1.0-esm";

// ============================================================================
// 0. SELF-CONTAINED FOUNDATION
// ============================================================================
const PI = Math.PI;
const TAU = PI * 2;
const HALF_PI = PI * 0.5;
const EPS = 1e-12;
const QUAT_EPS = 1e-12;
const SIN_EPS = 1e-8;
const DEG2RAD = PI / 180;

const MAX_UNITS = 10000000;
const CHUNK_SIZE = 32768;
const HEAVY_CHUNK_SIZE = 8192;
const CHUNK_YIELD_EVERY = 4;
const BUDGET_MS = 6;

const RT_MAGIC = 0x52544644; // "RTFD"
const RT_VERSION = 1;
const RT_HEADER_INTS = 12;
const RT_HEADER_BYTES = RT_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const StaticDrawUsage = 35044;
export const DynamicDrawUsage = 35048;
export const StreamDrawUsage = 35040;

export const POSE_ORBITAL = 0;
export const POSE_IK = 1;
export const POSE_VEHICLE = 2;
export const POSE_CHARACTER = 3;
export const POSE_SCATTER = 4;
export const POSE_PATH = 5;

function _isFiniteNumber(v) {
  return typeof v === "number" && v === v && v !== Infinity && v !== -Infinity;
}

function safeNumber(v, fallback) {
  return _isFiniteNumber(v) ? v : fallback;
}

function _isArr(t) {
  return t != null && t.length !== undefined;
}

function _pick(mod, name, fallback) {
  return mod && typeof mod[name] === "function" ? mod[name] : fallback;
}

function _pickClass(mod, name) {
  if (!mod) {
    return null;
  }

  if (typeof mod[name] === "function") {
    return mod[name];
  }

  if (typeof mod.default === "function") {
    return mod.default;
  }

  return null;
}

function clamp(v, a, b) {
  return v < a ? a : (v > b ? b : v);
}

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function clamp11(v) {
  return v < -1 ? -1 : (v > 1 ? 1 : v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mod1(v) {
  v = v % 1;
  return v < 0 ? v + 1 : v;
}

function smoothstep(e0, e1, x) {
  const d = e1 - e0;

  if (d === 0) {
    return x < e0 ? 0 : 1;
  }

  const t = clamp01((x - e0) / d);
  return t * t * (3 - 2 * t);
}

const utilClamp = _pick(utils, "clamp", clamp);
const utilLerp = _pick(utils, "lerp", lerp);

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

function yieldToMain() {
  return _yieldFrame();
}

function detectBudget() {
  let memory = 4;
  let cores = 4;

  if (G.navigator) {
    memory = safeNumber(G.navigator.deviceMemory, 4);
    cores = safeNumber(G.navigator.hardwareConcurrency, 4);
  }

  const low = memory <= 2 || cores <= 2;

  return {
    chunkSize: low ? 8192 : CHUNK_SIZE,
    heavyChunkSize: low ? 2048 : HEAVY_CHUNK_SIZE,
    budgetMs: low ? 3 : BUDGET_MS,
    yieldEvery: CHUNK_YIELD_EVERY,
    poolByteBudget: low ? 128 * 1024 * 1024 : 512 * 1024 * 1024
  };
}

const DEVICE_BUDGET = detectBudget();

// ============================================================================
// 1. PRECISION MANAGEMENT
// ============================================================================
let _currentPrecision = "f32";
const _precisionListeners = [];
const _trackedFields = [];

function getPrecision() {
  return _currentPrecision;
}

function getArrayType(precision) {
  const p = precision || _currentPrecision;

  if (p === "f64") {
    return Float64Array;
  }

  if (p === "f16" && typeof Float16Array !== "undefined") {
    return Float16Array;
  }

  return Float32Array;
}

function _valueTypeCode(arr) {
  if (arr instanceof Float64Array) {
    return VT_F64;
  }

  if (arr instanceof Float32Array) {
    return VT_F32;
  }

  return VT_F16;
}

function _ctorForCode(code) {
  if (code === VT_F64) {
    return Float64Array;
  }

  if (code === VT_F16 && typeof Float16Array !== "undefined") {
    return Float16Array;
  }

  return Float32Array;
}

function _bytesForCode(code) {
  return code === VT_F64 ? 8 : (code === VT_F16 ? 2 : 4);
}

function setPrecision(precision) {
  if (precision !== "f16" && precision !== "f32" && precision !== "f64") {
    return _currentPrecision;
  }

  if (precision === _currentPrecision) {
    return _currentPrecision;
  }

  _currentPrecision = precision;

  for (let i = 0; i < _precisionListeners.length; i++) {
    try {
      _precisionListeners[i](precision);
    } catch (error) {
      console.error("[058_rigid-transform-fields] precision listener failed", error);
    }
  }

  migrateAllFields(precision);
  RigidScratch.resetWarmPool();

  return _currentPrecision;
}

function onPrecisionChange(fn) {
  if (typeof fn !== "function") {
    return function noopUnsubscribe() {};
  }

  _precisionListeners.push(fn);

  return function unsubscribe() {
    const i = _precisionListeners.indexOf(fn);

    if (i !== -1) {
      _precisionListeners.splice(i, 1);
    }
  };
}

// ============================================================================
// 2. 10M-UNIT ZERO-GC POOL SYSTEM
// ============================================================================
let _poolByteBudget = DEVICE_BUDGET.poolByteBudget;
let _poolBytes = 0;

const POOL_MAX_PER_KEY = 6;
const _typedPool = new Map();
const _soaPool = [];
const _rangePool = [];
const SOA_POOL_MAX = 24;
const RANGE_POOL_MAX = 8192;

function setPoolByteBudget(bytes) {
  _poolByteBudget = Math.max(1024 * 1024, safeNumber(bytes, _poolByteBudget) | 0);
  trimTypedPool();
  return _poolByteBudget;
}

function getPoolByteBudget() {
  return _poolByteBudget;
}

function getPoolBytes() {
  return _poolBytes;
}

function _poolKey(Ctor, length) {
  return Ctor.name + "|" + length;
}

function acquireTypedArray(Ctor, length) {
  const n = Math.max(0, length | 0);

  if (n === 0) {
    return new Ctor(0);
  }

  const key = _poolKey(Ctor, n);
  const list = _typedPool.get(key);

  if (list && list.length > 0) {
    const arr = list.pop();
    _poolBytes -= arr.byteLength;

    if (list.length === 0) {
      _typedPool.delete(key);
    }

    arr.fill(0);
    return arr;
  }

  return new Ctor(n);
}

function releaseTypedArray(arr) {
  if (!arr || !arr.buffer || arr.length === 0) {
    return;
  }

  if (arr.byteOffset !== 0 || arr.byteLength !== arr.buffer.byteLength) {
    return;
  }

  const Ctor = arr.constructor;
  const key = _poolKey(Ctor, arr.length);
  let list = _typedPool.get(key);

  if (!list) {
    list = [];
    _typedPool.set(key, list);
  }

  if (list.length >= POOL_MAX_PER_KEY || _poolBytes + arr.byteLength > _poolByteBudget) {
    return;
  }

  list.push(arr);
  _poolBytes += arr.byteLength;
}

function trimTypedPool() {
  if (_poolBytes <= _poolByteBudget) {
    return;
  }

  const keys = Array.from(_typedPool.keys());

  for (let i = 0; i < keys.length && _poolBytes > _poolByteBudget; i++) {
    const list = _typedPool.get(keys[i]);

    while (list && list.length > 0 && _poolBytes > _poolByteBudget) {
      const arr = list.pop();
      _poolBytes -= arr.byteLength;
    }

    if (list && list.length === 0) {
      _typedPool.delete(keys[i]);
    }
  }
}

function clearTypedPool() {
  _typedPool.clear();
  _poolBytes = 0;
}

function retypeArray(oldArray, Ctor) {
  if (oldArray && oldArray.constructor === Ctor) {
    return oldArray;
  }

  const next = acquireTypedArray(Ctor, oldArray ? oldArray.length : 0);

  if (oldArray) {
    next.set(oldArray);
    releaseTypedArray(oldArray);
  }

  return next;
}

function createRange(start, count) {
  if (_rangePool.length > 0) {
    const r = _rangePool.pop();
    r.start = start;
    r.count = count;
    return r;
  }

  return { start: start, count: count };
}

function releaseRange(r) {
  if (r && _rangePool.length < RANGE_POOL_MAX) {
    _rangePool.push(r);
  }
}

function releaseRanges(list) {
  if (!list) {
    return;
  }

  for (let i = 0; i < list.length; i++) {
    releaseRange(list[i]);
  }

  list.length = 0;
}

function createPool(factory, capacity, reset) {
  capacity = capacity || 64;
  const items = [];

  for (let i = 0; i < capacity; i++) {
    items.push(factory());
  }

  return {
    acquire: function poolAcquire() {
      return items.length > 0 ? items.pop() : factory();
    },
    release: function poolRelease(v) {
      if (reset) {
        reset(v);
      }

      if (items.length < capacity) {
        items.push(v);
      }
    },
    size: function poolSize() {
      return items.length;
    },
    clear: function poolClear() {
      items.length = 0;
    }
  };
}

function poolStats() {
  let keys = 0;
  let arrays = 0;

  _typedPool.forEach(function eachBucket(list) {
    keys++;
    arrays += list.length;
  });

  return {
    keys: keys,
    arrays: arrays,
    bytes: _poolBytes,
    budget: _poolByteBudget,
    soa: _soaPool.length,
    ranges: _rangePool.length
  };
}

// ============================================================================
// 3. MODULE SCRATCH (never allocated in hot paths)
// ============================================================================
const _qA = new Float64Array(4);
const _qB = new Float64Array(4);
const _qC = new Float64Array(4);
const _qD = new Float64Array(4);
const _vA = new Float64Array(3);
const _vB = new Float64Array(3);
const _vC = new Float64Array(3);
const _m16 = new Float64Array(16);
const _m16b = new Float64Array(16);
const _m9 = new Float64Array(9);
const _ds2 = new Float64Array(2);
const _dsA = new Float64Array(2);
const _dsB = new Float64Array(2);
const _euler3 = new Float64Array(3);

// ============================================================================
// 4. DOUBLE-SINGLE PRIMITIVES (floating-origin bridge)
// ============================================================================
function twoSumInto(out2, a, b) {
  const s = a + b;
  const bb = s - a;
  out2[0] = s;
  out2[1] = (a - (s - bb)) + (b - bb);
  return out2;
}

function twoDiffInto(out2, a, b) {
  const s = a - b;
  const bv = a - s;
  out2[0] = s;
  out2[1] = (a - (s + bv)) + (bv - b);
  return out2;
}

function dsAdd22Into(out2, aHi, aLo, bHi, bLo) {
  twoSumInto(_dsA, aHi, bHi);
  twoSumInto(_dsB, aLo, bLo);
  const carry = _dsA[1] + _dsB[0];
  twoSumInto(out2, _dsA[0], carry + _dsB[1]);
  return out2;
}

function dsSub22Into(out2, aHi, aLo, bHi, bLo) {
  twoDiffInto(_dsA, aHi, bHi);
  twoSumInto(_dsB, aLo, -bLo);
  const carry = _dsA[1] + _dsB[0];
  twoSumInto(out2, _dsA[0], carry + _dsB[1]);
  return out2;
}

function dsSplitNumber(out2, x) {
  const hi = Math.fround(x);
  out2[0] = hi;
  out2[1] = x - hi;
  return out2;
}

function dsRelativeF32(aHi, aLo, bHi, bLo) {
  dsSub22Into(_ds2, aHi, aLo, bHi, bLo);
  return Math.fround(_ds2[0] + _ds2[1]);
}

// ============================================================================
// 5. QUATERNION KERNELS (XYZW, Hamilton)
// ============================================================================
function qIdentity(out) {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 1;
  return out;
}

function qNormalize(out, x, y, z, w) {
  const len = Math.sqrt(x * x + y * y + z * z + w * w);

  if (len < QUAT_EPS) {
    return qIdentity(out);
  }

  const inv = 1 / len;
  out[0] = x * inv;
  out[1] = y * inv;
  out[2] = z * inv;
  out[3] = w * inv;
  return out;
}

function qMul(out, ax, ay, az, aw, bx, by, bz, bw) {
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

function qFromAxisAngle(out, ax, ay, az, angle) {
  const len = Math.sqrt(ax * ax + ay * ay + az * az);

  if (len < EPS) {
    return qIdentity(out);
  }

  const inv = 1 / len;
  const h = angle * 0.5;
  const s = Math.sin(h);

  out[0] = ax * inv * s;
  out[1] = ay * inv * s;
  out[2] = az * inv * s;
  out[3] = Math.cos(h);
  return out;
}

function qFromEulerYXZ(out, yaw, pitch, roll) {
  const cy = Math.cos(yaw * 0.5), sy = Math.sin(yaw * 0.5);
  const cp = Math.cos(pitch * 0.5), sp = Math.sin(pitch * 0.5);
  const cr = Math.cos(roll * 0.5), sr = Math.sin(roll * 0.5);

  out[0] = cy * sp * cr + sy * cp * sr;
  out[1] = sy * cp * cr - cy * sp * sr;
  out[2] = cy * cp * sr - sy * sp * cr;
  out[3] = cy * cp * cr + sy * sp * sr;
  return qNormalize(out, out[0], out[1], out[2], out[3]);
}

function qFromUnitVectors(out, ax, ay, az, bx, by, bz) {
  let al = Math.sqrt(ax * ax + ay * ay + az * az);
  let bl = Math.sqrt(bx * bx + by * by + bz * bz);

  if (al < EPS || bl < EPS) {
    return qIdentity(out);
  }

  const ai = 1 / al;
  const bi = 1 / bl;
  ax *= ai; ay *= ai; az *= ai;
  bx *= bi; by *= bi; bz *= bi;

  const d = ax * bx + ay * by + az * bz;

  if (d > 1 - EPS) {
    return qIdentity(out);
  }

  if (d < -1 + EPS) {
    let ox = 1, oy = 0, oz = 0;

    if (Math.abs(ax) > 0.9) {
      ox = 0; oy = 1; oz = 0;
    }

    const cx = ay * oz - az * oy;
    const cy = az * ox - ax * oz;
    const cz = ax * oy - ay * ox;
    return qFromAxisAngle(out, cx, cy, cz, PI);
  }

  out[0] = ay * bz - az * by;
  out[1] = az * bx - ax * bz;
  out[2] = ax * by - ay * bx;
  out[3] = 1 + d;
  return qNormalize(out, out[0], out[1], out[2], out[3]);
}

function qSlerp(out, ax, ay, az, aw, bx, by, bz, bw, t) {
  let cos = ax * bx + ay * by + az * bz + aw * bw;

  if (cos < 0) {
    bx = -bx; by = -by; bz = -bz; bw = -bw;
    cos = -cos;
  }

  if (cos > 1 - 1e-9) {
    return qNormalize(out, ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, aw + (bw - aw) * t);
  }

  const theta = Math.acos(clamp11(cos));
  const sin = Math.sin(theta);

  if (sin < EPS) {
    return qNormalize(out, ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, aw + (bw - aw) * t);
  }

  const wa = Math.sin((1 - t) * theta) / sin;
  const wb = Math.sin(t * theta) / sin;

  return qNormalize(out, ax * wa + bx * wb, ay * wa + by * wb, az * wa + bz * wb, aw * wa + bw * wb);
}

function qFromBasis(out, m00, m01, m02, m10, m11, m12, m20, m21, m22) {
  const trace = m00 + m11 + m22;
  let x, y, z, w, s;

  if (trace > 0) {
    s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }

  return qNormalize(out, x, y, z, w);
}

function qRotateVec3(out, qx, qy, qz, qw, vx, vy, vz) {
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;

  out[0] = ix * qw + iw * -qx + iy * -qz - iz * -qy;
  out[1] = iy * qw + iw * -qy + iz * -qx - ix * -qz;
  out[2] = iz * qw + iw * -qz + ix * -qy - iy * -qx;
  return out;
}

// ============================================================================
// 6. MATRIX4 KERNELS (column-major, three.js r185 layout)
// ============================================================================
function m4Identity(out) {
  out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = 1; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = 1; out[11] = 0;
  out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
  return out;
}

function m4Compose(out, px, py, pz, qx, qy, qz, qw, sx, sy, sz) {
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;

  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[3] = 0;

  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[7] = 0;

  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;

  out[12] = px;
  out[13] = py;
  out[14] = pz;
  out[15] = 1;

  return out;
}

function m4Mul(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  for (let c = 0; c < 4; c++) {
    const o = c * 4;
    const b0 = b[o], b1 = b[o + 1], b2 = b[o + 2], b3 = b[o + 3];
    out[o] = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    out[o + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    out[o + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    out[o + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }

  return out;
}

function m4Decompose(outPos, outQuat, outScale, m) {
  let sx = Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
  const sy = Math.sqrt(m[4] * m[4] + m[5] * m[5] + m[6] * m[6]);
  const sz = Math.sqrt(m[8] * m[8] + m[9] * m[9] + m[10] * m[10]);

  const det =
    m[0] * (m[5] * m[10] - m[9] * m[6]) -
    m[4] * (m[1] * m[10] - m[9] * m[2]) +
    m[8] * (m[1] * m[6] - m[5] * m[2]);

  if (det < 0) {
    sx = -sx;
  }

  outPos[0] = m[12];
  outPos[1] = m[13];
  outPos[2] = m[14];

  outScale[0] = sx;
  outScale[1] = sy;
  outScale[2] = sz;

  const ix = sx !== 0 ? 1 / sx : 0;
  const iy = sy !== 0 ? 1 / sy : 0;
  const iz = sz !== 0 ? 1 / sz : 0;

  qFromBasis(
    outQuat,
    m[0] * ix, m[1] * ix, m[2] * ix,
    m[4] * iy, m[5] * iy, m[6] * iy,
    m[8] * iz, m[9] * iz, m[10] * iz
  );

  return outPos;
}

function m4RigidInverse(out, m) {
  const r00 = m[0], r01 = m[4], r02 = m[8];
  const r10 = m[1], r11 = m[5], r12 = m[9];
  const r20 = m[2], r21 = m[6], r22 = m[10];
  const tx = m[12], ty = m[13], tz = m[14];

  out[0] = r00; out[1] = r01; out[2] = r02; out[3] = 0;
  out[4] = r10; out[5] = r11; out[6] = r12; out[7] = 0;
  out[8] = r20; out[9] = r21; out[10] = r22; out[11] = 0;
  out[12] = -(r00 * tx + r10 * ty + r20 * tz);
  out[13] = -(r01 * tx + r11 * ty + r21 * tz);
  out[14] = -(r02 * tx + r12 * ty + r22 * tz);
  out[15] = 1;

  return out;
}

function m4TransformPoint(out, m, x, y, z) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  const inv = w !== 0 ? 1 / w : 1;
  out[0] = (m[0] * x + m[4] * y + m[8] * z + m[12]) * inv;
  out[1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) * inv;
  out[2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) * inv;
  return out;
}

function m4TransformDirection(out, m, x, y, z) {
  out[0] = m[0] * x + m[4] * y + m[8] * z;
  out[1] = m[1] * x + m[5] * y + m[9] * z;
  out[2] = m[2] * x + m[6] * y + m[10] * z;
  return out;
}

// ============================================================================
// 7. DUAL QUATERNION KERNELS
// ============================================================================
function dqFromTRS(out8, px, py, pz, qx, qy, qz, qw) {
  out8[0] = qx;
  out8[1] = qy;
  out8[2] = qz;
  out8[3] = qw;
  out8[4] = 0.5 * (px * qw + py * qz - pz * qy);
  out8[5] = 0.5 * (-px * qz + py * qw + pz * qx);
  out8[6] = 0.5 * (px * qy - py * qx + pz * qw);
  out8[7] = 0.5 * (-px * qx - py * qy - pz * qz);
  return out8;
}

function dqToTRS(outPos, outQuat, d) {
  qNormalize(outQuat, d[0], d[1], d[2], d[3]);

  const rx = outQuat[0], ry = outQuat[1], rz = outQuat[2], rw = outQuat[3];
  const dx = d[4], dy = d[5], dz = d[6], dw = d[7];

  outPos[0] = 2 * (-dw * rx + dx * rw - dy * rz + dz * ry);
  outPos[1] = 2 * (-dw * ry + dx * rz + dy * rw - dz * rx);
  outPos[2] = 2 * (-dw * rz - dx * ry + dy * rx + dz * rw);

  return outPos;
}

function dqNormalize(out8, d) {
  let len = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2] + d[3] * d[3]);

  if (len < QUAT_EPS) {
    out8[0] = 0; out8[1] = 0; out8[2] = 0; out8[3] = 1;
    out8[4] = 0; out8[5] = 0; out8[6] = 0; out8[7] = 0;
    return out8;
  }

  const inv = 1 / len;
  const rx = d[0] * inv, ry = d[1] * inv, rz = d[2] * inv, rw = d[3] * inv;
  const dx = d[4] * inv, dy = d[5] * inv, dz = d[6] * inv, dw = d[7] * inv;

  const dot = rx * dx + ry * dy + rz * dz + rw * dw;

  out8[0] = rx;
  out8[1] = ry;
  out8[2] = rz;
  out8[3] = rw;
  out8[4] = dx - rx * dot;
  out8[5] = dy - ry * dot;
  out8[6] = dz - rz * dot;
  out8[7] = dw - rw * dot;

  return out8;
}

function dqMul(out8, a, b) {
  qMul(_qA, a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3]);

  const rx = _qA[0], ry = _qA[1], rz = _qA[2], rw = _qA[3];

  qMul(_qB, a[0], a[1], a[2], a[3], b[4], b[5], b[6], b[7]);
  qMul(_qC, a[4], a[5], a[6], a[7], b[0], b[1], b[2], b[3]);

  out8[0] = rx;
  out8[1] = ry;
  out8[2] = rz;
  out8[3] = rw;
  out8[4] = _qB[0] + _qC[0];
  out8[5] = _qB[1] + _qC[1];
  out8[6] = _qB[2] + _qC[2];
  out8[7] = _qB[3] + _qC[3];

  return out8;
}

function dqTransformPoint(out, d, x, y, z) {
  dqToTRS(_vA, _qA, d);
  qRotateVec3(_vB, _qA[0], _qA[1], _qA[2], _qA[3], x, y, z);
  out[0] = _vB[0] + _vA[0];
  out[1] = _vB[1] + _vA[1];
  out[2] = _vB[2] + _vA[2];
  return out;
}

// ============================================================================
// 8. SOA CONSTRUCTORS
// ============================================================================
function _nextCapacity(current, needed) {
  let cap = current > 0 ? current : 1024;

  while (cap < needed) {
    cap *= 2;
  }

  return Math.min(cap, MAX_UNITS);
}

export function createTRSSOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: "trs",
    count: n,
    capacity: n,
    _dtype: T,
    px: acquireTypedArray(T, n),
    py: acquireTypedArray(T, n),
    pz: acquireTypedArray(T, n),
    qx: acquireTypedArray(T, n),
    qy: acquireTypedArray(T, n),
    qz: acquireTypedArray(T, n),
    qw: acquireTypedArray(T, n),
    sx: acquireTypedArray(T, n),
    sy: acquireTypedArray(T, n),
    sz: acquireTypedArray(T, n)
  };

  soa.arrays = [soa.px, soa.py, soa.pz, soa.qx, soa.qy, soa.qz, soa.qw, soa.sx, soa.sy, soa.sz];

  for (let i = 0; i < n; i++) {
    soa.qw[i] = 1;
    soa.sx[i] = 1;
    soa.sy[i] = 1;
    soa.sz[i] = 1;
  }

  return soa;
}

export function createMatrix4SOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: "mat4",
    count: n,
    capacity: n,
    _dtype: T,
    arrays: []
  };

  for (let k = 0; k < 16; k++) {
    const a = acquireTypedArray(T, n);
    soa["m" + k] = a;
    soa.arrays.push(a);
  }

  for (let i = 0; i < n; i++) {
    soa.m0[i] = 1;
    soa.m5[i] = 1;
    soa.m10[i] = 1;
    soa.m15[i] = 1;
  }

  return soa;
}

export function createDualQuatSOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: "dualQuat",
    count: n,
    capacity: n,
    _dtype: T,
    rx: acquireTypedArray(T, n),
    ry: acquireTypedArray(T, n),
    rz: acquireTypedArray(T, n),
    rw: acquireTypedArray(T, n),
    dx: acquireTypedArray(T, n),
    dy: acquireTypedArray(T, n),
    dz: acquireTypedArray(T, n),
    dw: acquireTypedArray(T, n)
  };

  soa.arrays = [soa.rx, soa.ry, soa.rz, soa.rw, soa.dx, soa.dy, soa.dz, soa.dw];

  for (let i = 0; i < n; i++) {
    soa.rw[i] = 1;
  }

  return soa;
}

export function createMatrix3SOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: "mat3",
    count: n,
    capacity: n,
    _dtype: T,
    arrays: []
  };

  for (let k = 0; k < 9; k++) {
    const a = acquireTypedArray(T, n);
    soa["n" + k] = a;
    soa.arrays.push(a);
  }

  for (let i = 0; i < n; i++) {
    soa.n0[i] = 1;
    soa.n4[i] = 1;
    soa.n8[i] = 1;
  }

  return soa;
}

export function createWorldPositionSOA(count) {
  const n = Math.max(0, count | 0);

  const soa = {
    kind: "worldDS",
    count: n,
    capacity: n,
    _dtype: Float64Array,
    hx: acquireTypedArray(Float64Array, n),
    lx: acquireTypedArray(Float64Array, n),
    hy: acquireTypedArray(Float64Array, n),
    ly: acquireTypedArray(Float64Array, n),
    hz: acquireTypedArray(Float64Array, n),
    lz: acquireTypedArray(Float64Array, n)
  };

  soa.arrays = [soa.hx, soa.lx, soa.hy, soa.ly, soa.hz, soa.lz];
  return soa;
}

export function ensureSOACapacity(soa, needed) {
  const need = Math.max(0, needed | 0);

  if (need <= soa.capacity) {
    soa.count = Math.max(soa.count, need);
    return soa;
  }

  const cap = _nextCapacity(soa.capacity, need);
  const T = soa._dtype;
  const keys = _soaChannelKeys(soa);

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const old = soa[key];
    const next = acquireTypedArray(T, cap);

    if (old) {
      next.set(old.subarray(0, Math.min(old.length, cap)));
      releaseTypedArray(old);
    }

    soa[key] = next;
  }

  soa.arrays = keys.map(function mapKey(k) { return soa[k]; });

  const oldCount = soa.count;
  soa.capacity = cap;
  soa.count = need;

  if (soa.kind === "trs") {
    for (let i = oldCount; i < need; i++) {
      soa.qw[i] = 1;
      soa.sx[i] = 1;
      soa.sy[i] = 1;
      soa.sz[i] = 1;
    }
  } else if (soa.kind === "mat4") {
    for (let i = oldCount; i < need; i++) {
      soa.m0[i] = 1; soa.m5[i] = 1; soa.m10[i] = 1; soa.m15[i] = 1;
    }
  } else if (soa.kind === "dualQuat") {
    for (let i = oldCount; i < need; i++) {
      soa.rw[i] = 1;
    }
  } else if (soa.kind === "mat3") {
    for (let i = oldCount; i < need; i++) {
      soa.n0[i] = 1; soa.n4[i] = 1; soa.n8[i] = 1;
    }
  }

  return soa;
}

function _soaChannelKeys(soa) {
  if (soa.kind === "trs") {
    return ["px", "py", "pz", "qx", "qy", "qz", "qw", "sx", "sy", "sz"];
  }

  if (soa.kind === "dualQuat") {
    return ["rx", "ry", "rz", "rw", "dx", "dy", "dz", "dw"];
  }

  if (soa.kind === "worldDS") {
    return ["hx", "lx", "hy", "ly", "hz", "lz"];
  }

  if (soa.kind === "mat4") {
    return ["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11", "m12", "m13", "m14", "m15"];
  }

  return ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"];
}

export function releaseSOA(soa) {
  if (!soa) {
    return;
  }

  const keys = _soaChannelKeys(soa);

  for (let i = 0; i < keys.length; i++) {
    releaseTypedArray(soa[keys[i]]);
    soa[keys[i]] = null;
  }

  soa.arrays = [];
  soa.count = 0;
  soa.capacity = 0;
}

export function migrateSOA(soa, targetPrecision) {
  if (!soa || soa.kind === "worldDS") {
    return soa;
  }

  const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

  if (T === soa._dtype) {
    return soa;
  }

  const keys = _soaChannelKeys(soa);

  for (let i = 0; i < keys.length; i++) {
    soa[keys[i]] = retypeArray(soa[keys[i]], T);
  }

  soa.arrays = keys.map(function mapKey(k) { return soa[k]; });
  soa._dtype = T;
  return soa;
}

// ============================================================================
// 9. TRS IDENTITY / COPY / SET
// ============================================================================
export function trsIdentityRange(soa, start, end) {
  const s = Math.max(0, start === undefined ? 0 : start | 0);
  const e = Math.min(soa.count, end === undefined ? soa.count : end | 0);

  for (let i = s; i < e; i++) {
    soa.px[i] = 0; soa.py[i] = 0; soa.pz[i] = 0;
    soa.qx[i] = 0; soa.qy[i] = 0; soa.qz[i] = 0; soa.qw[i] = 1;
    soa.sx[i] = 1; soa.sy[i] = 1; soa.sz[i] = 1;
  }

  return soa;
}

export function trsSet(soa, i, px, py, pz, qx, qy, qz, qw, sx, sy, sz) {
  soa.px[i] = px;
  soa.py[i] = py;
  soa.pz[i] = pz;
  qNormalize(_qA, qx, qy, qz, qw);
  soa.qx[i] = _qA[0];
  soa.qy[i] = _qA[1];
  soa.qz[i] = _qA[2];
  soa.qw[i] = _qA[3];
  soa.sx[i] = safeNumber(sx, 1);
  soa.sy[i] = safeNumber(sy, 1);
  soa.sz[i] = safeNumber(sz, 1);
  return soa;
}

export function trsCopyRange(dst, dstStart, src, srcStart, count) {
  const n = Math.min(count | 0, dst.count - dstStart, src.count - srcStart);
  const keys = ["px", "py", "pz", "qx", "qy", "qz", "qw", "sx", "sy", "sz"];

  for (let k = 0; k < keys.length; k++) {
    const key = keys[k];
    dst[key].set(src[key].subarray(srcStart, srcStart + n), dstStart);
  }

  return dst;
}

// ============================================================================
// 10. COMPOSE / DECOMPOSE SOA
// ============================================================================
export function soaComposeToMatrix4(outMat4, trs, count) {
  const n = count === undefined ? trs.count : Math.min(count | 0, trs.count);
  ensureSOACapacity(outMat4, n);
  outMat4.count = n;

  const px = trs.px, py = trs.py, pz = trs.pz;
  const qx = trs.qx, qy = trs.qy, qz = trs.qz, qw = trs.qw;
  const sx = trs.sx, sy = trs.sy, sz = trs.sz;

  const m0 = outMat4.m0, m1 = outMat4.m1, m2 = outMat4.m2, m3 = outMat4.m3;
  const m4c = outMat4.m4, m5 = outMat4.m5, m6 = outMat4.m6, m7 = outMat4.m7;
  const m8 = outMat4.m8, m9 = outMat4.m9, m10 = outMat4.m10, m11 = outMat4.m11;
  const m12 = outMat4.m12, m13 = outMat4.m13, m14 = outMat4.m14, m15 = outMat4.m15;

  for (let i = 0; i < n; i++) {
    const x = qx[i], y = qy[i], z = qz[i], w = qw[i];
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const a = sx[i], b = sy[i], c = sz[i];

    m0[i] = (1 - (yy + zz)) * a;
    m1[i] = (xy + wz) * a;
    m2[i] = (xz - wy) * a;
    m3[i] = 0;

    m4c[i] = (xy - wz) * b;
    m5[i] = (1 - (xx + zz)) * b;
    m6[i] = (yz + wx) * b;
    m7[i] = 0;

    m8[i] = (xz + wy) * c;
    m9[i] = (yz - wx) * c;
    m10[i] = (1 - (xx + yy)) * c;
    m11[i] = 0;

    m12[i] = px[i];
    m13[i] = py[i];
    m14[i] = pz[i];
    m15[i] = 1;
  }

  return outMat4;
}

export function soaDecomposeMatrix4ToTRS(outTRS, mat, count) {
  const n = count === undefined ? mat.count : Math.min(count | 0, mat.count);
  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  for (let i = 0; i < n; i++) {
    _m16[0] = mat.m0[i]; _m16[1] = mat.m1[i]; _m16[2] = mat.m2[i]; _m16[3] = mat.m3[i];
    _m16[4] = mat.m4[i]; _m16[5] = mat.m5[i]; _m16[6] = mat.m6[i]; _m16[7] = mat.m7[i];
    _m16[8] = mat.m8[i]; _m16[9] = mat.m9[i]; _m16[10] = mat.m10[i]; _m16[11] = mat.m11[i];
    _m16[12] = mat.m12[i]; _m16[13] = mat.m13[i]; _m16[14] = mat.m14[i]; _m16[15] = mat.m15[i];

    m4Decompose(_vA, _qA, _vB, _m16);

    outTRS.px[i] = _vA[0];
    outTRS.py[i] = _vA[1];
    outTRS.pz[i] = _vA[2];
    outTRS.qx[i] = _qA[0];
    outTRS.qy[i] = _qA[1];
    outTRS.qz[i] = _qA[2];
    outTRS.qw[i] = _qA[3];
    outTRS.sx[i] = _vB[0];
    outTRS.sy[i] = _vB[1];
    outTRS.sz[i] = _vB[2];
  }

  return outTRS;
}

export function soaComposeToDualQuat(outDQ, trs, count) {
  const n = count === undefined ? trs.count : Math.min(count | 0, trs.count);
  ensureSOACapacity(outDQ, n);
  outDQ.count = n;

  for (let i = 0; i < n; i++) {
    qNormalize(_qA, trs.qx[i], trs.qy[i], trs.qz[i], trs.qw[i]);

    const px = trs.px[i], py = trs.py[i], pz = trs.pz[i];
    const qx = _qA[0], qy = _qA[1], qz = _qA[2], qw = _qA[3];

    outDQ.rx[i] = qx;
    outDQ.ry[i] = qy;
    outDQ.rz[i] = qz;
    outDQ.rw[i] = qw;
    outDQ.dx[i] = 0.5 * (px * qw + py * qz - pz * qy);
    outDQ.dy[i] = 0.5 * (-px * qz + py * qw + pz * qx);
    outDQ.dz[i] = 0.5 * (px * qy - py * qx + pz * qw);
    outDQ.dw[i] = 0.5 * (-px * qx - py * qy - pz * qz);
  }

  return outDQ;
}

export function soaDecomposeDualQuatToTRS(outTRS, dq, count, preserveScale) {
  const n = count === undefined ? dq.count : Math.min(count | 0, dq.count);
  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  const d = new Float64Array(8);

  for (let i = 0; i < n; i++) {
    d[0] = dq.rx[i]; d[1] = dq.ry[i]; d[2] = dq.rz[i]; d[3] = dq.rw[i];
    d[4] = dq.dx[i]; d[5] = dq.dy[i]; d[6] = dq.dz[i]; d[7] = dq.dw[i];

    dqNormalize(d, d);
    dqToTRS(_vA, _qA, d);

    outTRS.px[i] = _vA[0];
    outTRS.py[i] = _vA[1];
    outTRS.pz[i] = _vA[2];
    outTRS.qx[i] = _qA[0];
    outTRS.qy[i] = _qA[1];
    outTRS.qz[i] = _qA[2];
    outTRS.qw[i] = _qA[3];

    if (!preserveScale) {
      outTRS.sx[i] = 1;
      outTRS.sy[i] = 1;
      outTRS.sz[i] = 1;
    }
  }

  return outTRS;
}

export function soaMatrix4ToDualQuat(outDQ, mat, count) {
  const n = count === undefined ? mat.count : Math.min(count | 0, mat.count);
  ensureSOACapacity(outDQ, n);
  outDQ.count = n;

  for (let i = 0; i < n; i++) {
    _m16[0] = mat.m0[i]; _m16[1] = mat.m1[i]; _m16[2] = mat.m2[i]; _m16[3] = 0;
    _m16[4] = mat.m4[i]; _m16[5] = mat.m5[i]; _m16[6] = mat.m6[i]; _m16[7] = 0;
    _m16[8] = mat.m8[i]; _m16[9] = mat.m9[i]; _m16[10] = mat.m10[i]; _m16[11] = 0;
    _m16[12] = mat.m12[i]; _m16[13] = mat.m13[i]; _m16[14] = mat.m14[i]; _m16[15] = 1;

    m4Decompose(_vA, _qA, _vB, _m16);
    dqFromTRS(_dsA.length >= 8 ? _dsA : new Float64Array(8), _vA[0], _vA[1], _vA[2], _qA[0], _qA[1], _qA[2], _qA[3]);

    const d = _dqScratch;
    dqFromTRS(d, _vA[0], _vA[1], _vA[2], _qA[0], _qA[1], _qA[2], _qA[3]);

    outDQ.rx[i] = d[0];
    outDQ.ry[i] = d[1];
    outDQ.rz[i] = d[2];
    outDQ.rw[i] = d[3];
    outDQ.dx[i] = d[4];
    outDQ.dy[i] = d[5];
    outDQ.dz[i] = d[6];
    outDQ.dw[i] = d[7];
  }

  return outDQ;
}

const _dqScratch = new Float64Array(8);
const _dqScratchB = new Float64Array(8);
const _dqAccum = new Float64Array(8);

export function soaDualQuatToMatrix4(outMat4, dq, scales, count) {
  const n = count === undefined ? dq.count : Math.min(count | 0, dq.count);
  ensureSOACapacity(outMat4, n);
  outMat4.count = n;

  for (let i = 0; i < n; i++) {
    _dqScratch[0] = dq.rx[i]; _dqScratch[1] = dq.ry[i]; _dqScratch[2] = dq.rz[i]; _dqScratch[3] = dq.rw[i];
    _dqScratch[4] = dq.dx[i]; _dqScratch[5] = dq.dy[i]; _dqScratch[6] = dq.dz[i]; _dqScratch[7] = dq.dw[i];

    dqNormalize(_dqScratch, _dqScratch);
    dqToTRS(_vA, _qA, _dqScratch);

    const sx = scales ? scales.sx[i] : 1;
    const sy = scales ? scales.sy[i] : 1;
    const sz = scales ? scales.sz[i] : 1;

    m4Compose(_m16, _vA[0], _vA[1], _vA[2], _qA[0], _qA[1], _qA[2], _qA[3], sx, sy, sz);

    for (let k = 0; k < 16; k++) {
      outMat4["m" + k][i] = _m16[k];
    }
  }

  return outMat4;
}

// ============================================================================
// 11. TRS BLEND / MULTIPLY / INVERSE
// ============================================================================
export function soaTRSLerp(out, a, b, t, count) {
  const n = count === undefined ? out.count : Math.min(count | 0, out.count);
  const tt = clamp01(safeNumber(t, 0));

  for (let i = 0; i < n; i++) {
    out.px[i] = a.px[i] + (b.px[i] - a.px[i]) * tt;
    out.py[i] = a.py[i] + (b.py[i] - a.py[i]) * tt;
    out.pz[i] = a.pz[i] + (b.pz[i] - a.pz[i]) * tt;

    qSlerp(_qA, a.qx[i], a.qy[i], a.qz[i], a.qw[i], b.qx[i], b.qy[i], b.qz[i], b.qw[i], tt);

    out.qx[i] = _qA[0];
    out.qy[i] = _qA[1];
    out.qz[i] = _qA[2];
    out.qw[i] = _qA[3];

    out.sx[i] = a.sx[i] + (b.sx[i] - a.sx[i]) * tt;
    out.sy[i] = a.sy[i] + (b.sy[i] - a.sy[i]) * tt;
    out.sz[i] = a.sz[i] + (b.sz[i] - a.sz[i]) * tt;
  }

  return out;
}

export function soaTRSMultiply(out, parent, child, count) {
  const n = count === undefined ? out.count : Math.min(count | 0, out.count);

  for (let i = 0; i < n; i++) {
    const cqx = child.qx[i], cqy = child.qy[i], cqz = child.qz[i], cqw = child.qw[i];
    const csx = child.sx[i], csy = child.sy[i], csz = child.sz[i];

    qRotateVec3(_vA, parent.qx[i], parent.qy[i], parent.qz[i], parent.qw[i], child.px[i] * parent.sx[i], child.py[i] * parent.sy[i], child.pz[i] * parent.sz[i]);

    out.px[i] = parent.px[i] + _vA[0];
    out.py[i] = parent.py[i] + _vA[1];
    out.pz[i] = parent.pz[i] + _vA[2];

    qMul(_qA, parent.qx[i], parent.qy[i], parent.qz[i], parent.qw[i], cqx, cqy, cqz, cqw);
    qNormalize(_qA, _qA[0], _qA[1], _qA[2], _qA[3]);

    out.qx[i] = _qA[0];
    out.qy[i] = _qA[1];
    out.qz[i] = _qA[2];
    out.qw[i] = _qA[3];

    out.sx[i] = parent.sx[i] * csx;
    out.sy[i] = parent.sy[i] * csy;
    out.sz[i] = parent.sz[i] * csz;
  }

  return out;
}

export function soaTRSInverse(out, src, count) {
  const n = count === undefined ? out.count : Math.min(count | 0, out.count);

  for (let i = 0; i < n; i++) {
    const ix = src.sx[i] !== 0 ? 1 / src.sx[i] : 0;
    const iy = src.sy[i] !== 0 ? 1 / src.sy[i] : 0;
    const iz = src.sz[i] !== 0 ? 1 / src.sz[i] : 0;

    const qx = -src.qx[i], qy = -src.qy[i], qz = -src.qz[i], qw = src.qw[i];

    qRotateVec3(_vA, qx, qy, qz, qw, -src.px[i], -src.py[i], -src.pz[i]);

    out.px[i] = _vA[0] * ix;
    out.py[i] = _vA[1] * iy;
    out.pz[i] = _vA[2] * iz;
    out.qx[i] = qx;
    out.qy[i] = qy;
    out.qz[i] = qz;
    out.qw[i] = qw;
    out.sx[i] = ix;
    out.sy[i] = iy;
    out.sz[i] = iz;
  }

  return out;
}

export function soaTransformPoints(outPositions, trs, localPositions, count) {
  const n = count === undefined ? trs.count : Math.min(count | 0, trs.count);

  for (let i = 0; i < n; i++) {
    const o = i * 3;
    qRotateVec3(
      _vA,
      trs.qx[i], trs.qy[i], trs.qz[i], trs.qw[i],
      localPositions[o] * trs.sx[i],
      localPositions[o + 1] * trs.sy[i],
      localPositions[o + 2] * trs.sz[i]
    );

    outPositions[o] = trs.px[i] + _vA[0];
    outPositions[o + 1] = trs.py[i] + _vA[1];
    outPositions[o + 2] = trs.pz[i] + _vA[2];
  }

  return outPositions;
}

// ============================================================================
// 12. MATRIX4 SOA OPERATIONS
// ============================================================================
export function soaMatrix4Multiply(out, a, b, count) {
  const n = count === undefined ? out.count : Math.min(count | 0, out.count);

  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 16; k++) {
      _m16[k] = a["m" + k][i];
      _m16b[k] = b["m" + k][i];
    }

    m4Mul(_m9.length >= 16 ? _m16 : _m16, _m16, _m16b);

    for (let k = 0; k < 16; k++) {
      out["m" + k][i] = _m16[k];
    }
  }

  return out;
}

export function soaMatrix4RigidInverse(out, src, count) {
  const n = count === undefined ? out.count : Math.min(count | 0, out.count);

  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 16; k++) {
      _m16[k] = src["m" + k][i];
    }

    m4RigidInverse(_m16b, _m16);

    for (let k = 0; k < 16; k++) {
      out["m" + k][i] = _m16b[k];
    }
  }

  return out;
}

export function soaMatrix4ToNormalMatrix(outMat3, mat, count) {
  const n = count === undefined ? mat.count : Math.min(count | 0, mat.count);
  ensureSOACapacity(outMat3, n);
  outMat3.count = n;

  for (let i = 0; i < n; i++) {
    const a00 = mat.m0[i], a01 = mat.m1[i], a02 = mat.m2[i];
    const a10 = mat.m4[i], a11 = mat.m5[i], a12 = mat.m6[i];
    const a20 = mat.m8[i], a21 = mat.m9[i], a22 = mat.m10[i];

    const b01 = a22 * a11 - a12 * a21;
    const b11 = -a22 * a10 + a12 * a20;
    const b21 = a21 * a10 - a11 * a20;

    let det = a00 * b01 + a01 * b11 + a02 * b21;

    if (det === 0) {
      outMat3.n0[i] = 1; outMat3.n1[i] = 0; outMat3.n2[i] = 0;
      outMat3.n3[i] = 0; outMat3.n4[i] = 1; outMat3.n5[i] = 0;
      outMat3.n6[i] = 0; outMat3.n7[i] = 0; outMat3.n8[i] = 1;
      continue;
    }

    det = 1 / det;

    outMat3.n0[i] = b01 * det;
    outMat3.n1[i] = (-a22 * a01 + a02 * a21) * det;
    outMat3.n2[i] = (a12 * a01 - a02 * a11) * det;
    outMat3.n3[i] = b11 * det;
    outMat3.n4[i] = (a22 * a00 - a02 * a20) * det;
    outMat3.n5[i] = (-a12 * a00 + a02 * a10) * det;
    outMat3.n6[i] = b21 * det;
    outMat3.n7[i] = (-a21 * a00 + a01 * a20) * det;
    outMat3.n8[i] = (a11 * a00 - a01 * a10) * det;
  }

  return outMat3;
}

// ============================================================================
// 13. DUAL-QUATERNION LINEAR BLEND SKINNING
// ============================================================================
export function soaDualQuatBlend(outDQ, sources, weights, jointCount, count) {
  const n = count === undefined ? outDQ.count : Math.min(count | 0, outDQ.count);
  ensureSOACapacity(outDQ, n);
  outDQ.count = n;

  for (let i = 0; i < n; i++) {
    _dqAccum[0] = 0; _dqAccum[1] = 0; _dqAccum[2] = 0; _dqAccum[3] = 0;
    _dqAccum[4] = 0; _dqAccum[5] = 0; _dqAccum[6] = 0; _dqAccum[7] = 0;

    let refX = 0, refY = 0, refZ = 0, refW = 0;
    let haveRef = false;
    const base = i * jointCount;

    for (let j = 0; j < jointCount; j++) {
      const w = weights[base + j];

      if (w === 0) {
        continue;
      }

      const src = sources[j];
      let sx = src.rx[i], sy = src.ry[i], sz = src.rz[i], sw = src.rw[i];
      let dx = src.dx[i], dy = src.dy[i], dz = src.dz[i], dw = src.dw[i];

      if (!haveRef) {
        refX = sx; refY = sy; refZ = sz; refW = sw;
        haveRef = true;
      } else if (sx * refX + sy * refY + sz * refZ + sw * refW < 0) {
        sx = -sx; sy = -sy; sz = -sz; sw = -sw;
        dx = -dx; dy = -dy; dz = -dz; dw = -dw;
      }

      _dqAccum[0] += sx * w;
      _dqAccum[1] += sy * w;
      _dqAccum[2] += sz * w;
      _dqAccum[3] += sw * w;
      _dqAccum[4] += dx * w;
      _dqAccum[5] += dy * w;
      _dqAccum[6] += dz * w;
      _dqAccum[7] += dw * w;
    }

    dqNormalize(_dqAccum, _dqAccum);

    outDQ.rx[i] = _dqAccum[0];
    outDQ.ry[i] = _dqAccum[1];
    outDQ.rz[i] = _dqAccum[2];
    outDQ.rw[i] = _dqAccum[3];
    outDQ.dx[i] = _dqAccum[4];
    outDQ.dy[i] = _dqAccum[5];
    outDQ.dz[i] = _dqAccum[6];
    outDQ.dw[i] = _dqAccum[7];
  }

  return outDQ;
}

export function soaDualQuatSkinPoints(outPositions, dq, localPositions, count) {
  const n = count === undefined ? dq.count : Math.min(count | 0, dq.count);

  for (let i = 0; i < n; i++) {
    _dqScratch[0] = dq.rx[i]; _dqScratch[1] = dq.ry[i]; _dqScratch[2] = dq.rz[i]; _dqScratch[3] = dq.rw[i];
    _dqScratch[4] = dq.dx[i]; _dqScratch[5] = dq.dy[i]; _dqScratch[6] = dq.dz[i]; _dqScratch[7] = dq.dw[i];

    const o = i * 3;
    dqTransformPoint(_vA, _dqScratch, localPositions[o], localPositions[o + 1], localPositions[o + 2]);

    outPositions[o] = _vA[0];
    outPositions[o + 1] = _vA[1];
    outPositions[o + 2] = _vA[2];
  }

  return outPositions;
}

// ============================================================================
// 14. FLOATING-ORIGIN BRIDGE
// ============================================================================
export function createFloatingOrigin(options) {
  options = options || {};

  const origin = {
    hi: new Float64Array(3),
    lo: new Float64Array(3),
    threshold: safeNumber(options.threshold, 4096),
    rebases: 0
  };

  if (options.position) {
    setOrigin(origin, options.position[0], options.position[1], options.position[2]);
  }

  return origin;
}

export function setOrigin(origin, x, y, z) {
  dsSplitNumber(_dsA, safeNumber(x, 0));
  origin.hi[0] = _dsA[0];
  origin.lo[0] = _dsA[1];

  dsSplitNumber(_dsA, safeNumber(y, 0));
  origin.hi[1] = _dsA[0];
  origin.lo[1] = _dsA[1];

  dsSplitNumber(_dsA, safeNumber(z, 0));
  origin.hi[2] = _dsA[0];
  origin.lo[2] = _dsA[1];

  return origin;
}

export function setWorldPosition(world, i, x, y, z) {
  dsSplitNumber(_dsA, safeNumber(x, 0));
  world.hx[i] = _dsA[0];
  world.lx[i] = _dsA[1];

  dsSplitNumber(_dsA, safeNumber(y, 0));
  world.hy[i] = _dsA[0];
  world.ly[i] = _dsA[1];

  dsSplitNumber(_dsA, safeNumber(z, 0));
  world.hz[i] = _dsA[0];
  world.lz[i] = _dsA[1];

  return world;
}

export function getWorldPosition(out3, world, i) {
  out3[0] = world.hx[i] + world.lx[i];
  out3[1] = world.hy[i] + world.ly[i];
  out3[2] = world.hz[i] + world.lz[i];
  return out3;
}

export function soaWorldToRelativeTRS(outTRS, world, trs, origin, count) {
  const n = count === undefined ? world.count : Math.min(count | 0, world.count);
  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  const ohx = origin.hi[0], ohy = origin.hi[1], ohz = origin.hi[2];
  const olx = origin.lo[0], oly = origin.lo[1], olz = origin.lo[2];

  for (let i = 0; i < n; i++) {
    outTRS.px[i] = dsRelativeF32(world.hx[i], world.lx[i], ohx, olx);
    outTRS.py[i] = dsRelativeF32(world.hy[i], world.ly[i], ohy, oly);
    outTRS.pz[i] = dsRelativeF32(world.hz[i], world.lz[i], ohz, olz);

    if (trs) {
      outTRS.qx[i] = trs.qx[i];
      outTRS.qy[i] = trs.qy[i];
      outTRS.qz[i] = trs.qz[i];
      outTRS.qw[i] = trs.qw[i];
      outTRS.sx[i] = trs.sx[i];
      outTRS.sy[i] = trs.sy[i];
      outTRS.sz[i] = trs.sz[i];
    }
  }

  return outTRS;
}

export function soaRelativeTRSToWorld(world, trs, origin, count) {
  const n = count === undefined ? trs.count : Math.min(count | 0, trs.count);
  ensureSOACapacity(world, n);
  world.count = n;

  for (let i = 0; i < n; i++) {
    dsAdd22Into(_dsA, origin.hi[0], origin.lo[0], trs.px[i], 0);
    world.hx[i] = _dsA[0];
    world.lx[i] = _dsA[1];

    dsAdd22Into(_dsA, origin.hi[1], origin.lo[1], trs.py[i], 0);
    world.hy[i] = _dsA[0];
    world.ly[i] = _dsA[1];

    dsAdd22Into(_dsA, origin.hi[2], origin.lo[2], trs.pz[i], 0);
    world.hz[i] = _dsA[0];
    world.lz[i] = _dsA[1];
  }

  return world;
}

export function recenterOrigin(origin, world, trs, newCenter, count) {
  const n = count === undefined ? world.count : Math.min(count | 0, world.count);

  setOrigin(origin, newCenter[0], newCenter[1], newCenter[2]);
  soaWorldToRelativeTRS(trs, world, trs, origin, n);
  origin.rebases++;

  return origin;
}

export function shouldRecenter(origin, x, y, z) {
  const dx = x - (origin.hi[0] + origin.lo[0]);
  const dy = y - (origin.hi[1] + origin.lo[1]);
  const dz = z - (origin.hi[2] + origin.lo[2]);
  const t = origin.threshold;
  return dx * dx + dy * dy + dz * dz > t * t;
}

// ============================================================================
// 15. HIERARCHY PROPAGATION (cached topological order)
// ============================================================================
export function createHierarchy(count, parents) {
  const n = Math.max(0, count | 0);
  const p = new Int32Array(n);

  if (parents) {
    for (let i = 0; i < n; i++) {
      p[i] = parents[i] === undefined ? -1 : parents[i] | 0;
    }
  } else {
    p.fill(-1);
  }

  return {
    count: n,
    parents: p,
    order: null,
    depth: null,
    maxDepth: 0,
    dirty: true
  };
}

export function buildHierarchyOrder(hierarchy) {
  const n = hierarchy.count;
  const parents = hierarchy.parents;
  const depth = new Int32Array(n);
  const order = new Int32Array(n);

  let maxDepth = 0;

  for (let i = 0; i < n; i++) {
    let d = 0;
    let p = parents[i];
    let guard = 0;

    while (p >= 0 && p < n && guard < n) {
      d++;
      p = parents[p];
      guard++;
    }

    if (guard >= n) {
      d = 0;
      parents[i] = -1;
    }

    depth[i] = d;

    if (d > maxDepth) {
      maxDepth = d;
    }
  }

  const buckets = new Int32Array(maxDepth + 2);

  for (let i = 0; i < n; i++) {
    buckets[depth[i] + 1]++;
  }

  for (let d = 0; d <= maxDepth; d++) {
    buckets[d + 1] += buckets[d];
  }

  const cursor = new Int32Array(maxDepth + 1);

  for (let i = 0; i < n; i++) {
    const d = depth[i];
    order[buckets[d] + cursor[d]] = i;
    cursor[d]++;
  }

  hierarchy.order = order;
  hierarchy.depth = depth;
  hierarchy.maxDepth = maxDepth;
  hierarchy.dirty = false;

  return hierarchy;
}

export function soaPropagateHierarchy(worldTRS, localTRS, hierarchy, count) {
  const n = count === undefined ? localTRS.count : Math.min(count | 0, localTRS.count);

  if (hierarchy.dirty || !hierarchy.order) {
    buildHierarchyOrder(hierarchy);
  }

  const order = hierarchy.order;
  const parents = hierarchy.parents;
  const limit = Math.min(n, order.length);

  ensureSOACapacity(worldTRS, n);
  worldTRS.count = n;

  for (let k = 0; k < limit; k++) {
    const i = order[k];

    if (i >= n) {
      continue;
    }

    const p = parents[i];

    if (p < 0 || p >= n) {
      worldTRS.px[i] = localTRS.px[i];
      worldTRS.py[i] = localTRS.py[i];
      worldTRS.pz[i] = localTRS.pz[i];
      worldTRS.qx[i] = localTRS.qx[i];
      worldTRS.qy[i] = localTRS.qy[i];
      worldTRS.qz[i] = localTRS.qz[i];
      worldTRS.qw[i] = localTRS.qw[i];
      worldTRS.sx[i] = localTRS.sx[i];
      worldTRS.sy[i] = localTRS.sy[i];
      worldTRS.sz[i] = localTRS.sz[i];
      continue;
    }

    qRotateVec3(
      _vA,
      worldTRS.qx[p], worldTRS.qy[p], worldTRS.qz[p], worldTRS.qw[p],
      localTRS.px[i] * worldTRS.sx[p],
      localTRS.py[i] * worldTRS.sy[p],
      localTRS.pz[i] * worldTRS.sz[p]
    );

    worldTRS.px[i] = worldTRS.px[p] + _vA[0];
    worldTRS.py[i] = worldTRS.py[p] + _vA[1];
    worldTRS.pz[i] = worldTRS.pz[p] + _vA[2];

    qMul(
      _qA,
      worldTRS.qx[p], worldTRS.qy[p], worldTRS.qz[p], worldTRS.qw[p],
      localTRS.qx[i], localTRS.qy[i], localTRS.qz[i], localTRS.qw[i]
    );
    qNormalize(_qA, _qA[0], _qA[1], _qA[2], _qA[3]);

    worldTRS.qx[i] = _qA[0];
    worldTRS.qy[i] = _qA[1];
    worldTRS.qz[i] = _qA[2];
    worldTRS.qw[i] = _qA[3];

    worldTRS.sx[i] = worldTRS.sx[p] * localTRS.sx[i];
    worldTRS.sy[i] = worldTRS.sy[p] * localTRS.sy[i];
    worldTRS.sz[i] = worldTRS.sz[p] * localTRS.sz[i];
  }

  return worldTRS;
}

// ============================================================================
// 16. PROCEDURAL POSE FIELDS — ORBITAL
// ============================================================================
function solveKepler(M, e) {
  let m = M % TAU;

  if (m < 0) {
    m += TAU;
  }

  if (m > PI) {
    m -= TAU;
  }

  let E = e < 0.8 ? m : PI;

  for (let k = 0; k < 12; k++) {
    const s = Math.sin(E);
    const c = Math.cos(E);
    const f = E - e * s - m;
    const fp = 1 - e * c;

    if (Math.abs(fp) < EPS) {
      break;
    }

    const d = f / fp;
    E -= d;

    if (Math.abs(d) < 1e-13) {
      break;
    }
  }

  return E;
}

export function createOrbitalElements(count, options) {
  options = options || {};
  const n = Math.max(0, count | 0);

  const el = {
    count: n,
    a: acquireTypedArray(Float64Array, n),
    e: acquireTypedArray(Float64Array, n),
    inc: acquireTypedArray(Float64Array, n),
    node: acquireTypedArray(Float64Array, n),
    peri: acquireTypedArray(Float64Array, n),
    M0: acquireTypedArray(Float64Array, n),
    n: acquireTypedArray(Float64Array, n),
    spin: acquireTypedArray(Float64Array, n),
    radius: acquireTypedArray(Float64Array, n)
  };

  el.arrays = [el.a, el.e, el.inc, el.node, el.peri, el.M0, el.n, el.spin, el.radius];

  const mu = safeNumber(options.mu, 1);

  for (let i = 0; i < n; i++) {
    el.a[i] = 1;
    el.radius[i] = 1;
    el.n[i] = Math.sqrt(mu);
  }

  return el;
}

export function soaOrbitalPose(outTRS, elements, time, options) {
  options = options || {};
  const n = elements.count;
  const t = safeNumber(time, 0);
  const yUp = options.yUp !== false;
  const alignVelocity = options.alignVelocity === true;

  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  for (let i = 0; i < n; i++) {
    const a = elements.a[i];
    const e = clamp(elements.e[i], 0, 0.999999);
    const inc = elements.inc[i];
    const node = elements.node[i];
    const peri = elements.peri[i];

    const M = elements.M0[i] + elements.n[i] * t;
    const E = solveKepler(M, e);

    const cosE = Math.cos(E);
    const sinE = Math.sin(E);
    const sqrt1me2 = Math.sqrt(Math.max(0, 1 - e * e));

    const xo = a * (cosE - e);
    const yo = a * sqrt1me2 * sinE;

    const cO = Math.cos(node), sO = Math.sin(node);
    const cI = Math.cos(inc), sI = Math.sin(inc);
    const cW = Math.cos(peri), sW = Math.sin(peri);

    const p00 = cO * cW - sO * sW * cI;
    const p01 = -cO * sW - sO * cW * cI;
    const p10 = sO * cW + cO * sW * cI;
    const p11 = -sO * sW + cO * cW * cI;
    const p20 = sW * sI;
    const p21 = cW * sI;

    const X = p00 * xo + p01 * yo;
    const Y = p10 * xo + p11 * yo;
    const Z = p20 * xo + p21 * yo;

    if (yUp) {
      outTRS.px[i] = X;
      outTRS.py[i] = Z;
      outTRS.pz[i] = Y;
    } else {
      outTRS.px[i] = X;
      outTRS.py[i] = Y;
      outTRS.pz[i] = Z;
    }

    if (alignVelocity) {
      const denom = 1 - e * cosE;
      const inv = denom !== 0 ? elements.n[i] * a / denom : 0;
      const vxo = -inv * sinE;
      const vyo = inv * sqrt1me2 * cosE;

      const vX = p00 * vxo + p01 * vyo;
      const vY = p10 * vxo + p11 * vyo;
      const vZ = p20 * vxo + p21 * vyo;

      if (yUp) {
        qFromUnitVectors(_qA, 0, 0, 1, vX, vZ, vY);
      } else {
        qFromUnitVectors(_qA, 0, 0, 1, vX, vY, vZ);
      }
    } else {
      qFromAxisAngle(_qA, 0, 1, 0, elements.spin[i] * t);
    }

    outTRS.qx[i] = _qA[0];
    outTRS.qy[i] = _qA[1];
    outTRS.qz[i] = _qA[2];
    outTRS.qw[i] = _qA[3];

    const r = elements.radius[i];
    outTRS.sx[i] = r;
    outTRS.sy[i] = r;
    outTRS.sz[i] = r;
  }

  return outTRS;
}

// ============================================================================
// 17. PROCEDURAL POSE FIELDS — IK CHAIN
// ============================================================================
export function createIKChain(jointCount, options) {
  options = options || {};
  const n = Math.max(2, jointCount | 0);

  const chain = {
    count: n,
    joints: acquireTypedArray(Float64Array, n * 3),
    lengths: acquireTypedArray(Float64Array, n - 1),
    totalLength: 0,
    rootFixed: options.rootFixed !== false
  };

  const step = safeNumber(options.boneLength, 1);

  for (let i = 0; i < n; i++) {
    chain.joints[i * 3] = 0;
    chain.joints[i * 3 + 1] = i * step;
    chain.joints[i * 3 + 2] = 0;
  }

  for (let i = 0; i < n - 1; i++) {
    chain.lengths[i] = step;
    chain.totalLength += step;
  }

  return chain;
}

export function solveFABRIK(chain, tx, ty, tz, iterations) {
  const j = chain.joints;
  const n = chain.count;
  const iter = Math.max(1, safeNumber(iterations, 8) | 0);

  const rootX = j[0], rootY = j[1], rootZ = j[2];

  for (let k = 0; k < iter; k++) {
    const last = (n - 1) * 3;
    j[last] = tx;
    j[last + 1] = ty;
    j[last + 2] = tz;

    for (let i = n - 2; i >= 0; i--) {
      const c = i * 3;
      const nx = c + 3;
      let dx = j[c] - j[nx];
      let dy = j[c + 1] - j[nx + 1];
      let dz = j[c + 2] - j[nx + 2];
      let d = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (d < EPS) {
        dx = 0; dy = 1; dz = 0; d = 1;
      }

      const s = chain.lengths[i] / d;
      j[c] = j[nx] + dx * s;
      j[c + 1] = j[nx + 1] + dy * s;
      j[c + 2] = j[nx + 2] + dz * s;
    }

    if (chain.rootFixed) {
      j[0] = rootX;
      j[1] = rootY;
      j[2] = rootZ;
    }

    for (let i = 1; i < n; i++) {
      const p = (i - 1) * 3;
      const c = i * 3;
      let dx = j[c] - j[p];
      let dy = j[c + 1] - j[p + 1];
      let dz = j[c + 2] - j[p + 2];
      let d = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (d < EPS) {
        dx = 0; dy = 1; dz = 0; d = 1;
      }

      const s = chain.lengths[i - 1] / d;
      j[c] = j[p] + dx * s;
      j[c + 1] = j[p + 1] + dy * s;
      j[c + 2] = j[p + 2] + dz * s;
    }
  }

  return chain;
}

export function soaIKChainPose(outTRS, chain, options) {
  options = options || {};
  const n = chain.count;
  const j = chain.joints;
  const thickness = safeNumber(options.thickness, 1);

  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  for (let i = 0; i < n; i++) {
    const o = i * 3;

    outTRS.px[i] = j[o];
    outTRS.py[i] = j[o + 1];
    outTRS.pz[i] = j[o + 2];

    if (i < n - 1) {
      qFromUnitVectors(_qA, 0, 1, 0, j[o + 3] - j[o], j[o + 4] - j[o + 1], j[o + 5] - j[o + 2]);
    }

    outTRS.qx[i] = _qA[0];
    outTRS.qy[i] = _qA[1];
    outTRS.qz[i] = _qA[2];
    outTRS.qw[i] = _qA[3];

    outTRS.sx[i] = thickness;
    outTRS.sy[i] = i < n - 1 ? chain.lengths[i] : thickness;
    outTRS.sz[i] = thickness;
  }

  return outTRS;
}

export function solveCCD(chain, tx, ty, tz, iterations) {
  const j = chain.joints;
  const n = chain.count;
  const iter = Math.max(1, safeNumber(iterations, 8) | 0);

  for (let k = 0; k < iter; k++) {
    for (let i = n - 2; i >= 0; i--) {
      const c = i * 3;
      const end = (n - 1) * 3;

      let ex = j[end] - j[c];
      let ey = j[end + 1] - j[c + 1];
      let ez = j[end + 2] - j[c + 2];
      const el = Math.sqrt(ex * ex + ey * ey + ez * ez);

      let dx = tx - j[c];
      let dy = ty - j[c + 1];
      let dz = tz - j[c + 2];
      const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (el < EPS || dl < EPS) {
        continue;
      }

      ex /= el; ey /= el; ez /= el;
      dx /= dl; dy /= dl; dz /= dl;

      qFromUnitVectors(_qA, ex, ey, ez, dx, dy, dz);

      for (let m = i + 1; m < n; m++) {
        const o = m * 3;
        qRotateVec3(_vA, _qA[0], _qA[1], _qA[2], _qA[3], j[o] - j[c], j[o + 1] - j[c + 1], j[o + 2] - j[c + 2]);
        j[o] = j[c] + _vA[0];
        j[o + 1] = j[c + 1] + _vA[1];
        j[o + 2] = j[c + 2] + _vA[2];
      }
    }
  }

  return chain;
}

// ============================================================================
// 18. PROCEDURAL POSE FIELDS — VEHICLE
// ============================================================================
export function createVehicleRig(wheelCount, options) {
  options = options || {};
  const w = Math.max(1, wheelCount | 0);

  const rig = {
    wheelCount: w,
    count: w + 1,
    offsetX: acquireTypedArray(Float64Array, w),
    offsetY: acquireTypedArray(Float64Array, w),
    offsetZ: acquireTypedArray(Float64Array, w),
    steer: acquireTypedArray(Float64Array, w),
    spin: acquireTypedArray(Float64Array, w),
    suspension: acquireTypedArray(Float64Array, w),
    wheelRadius: acquireTypedArray(Float64Array, w),
    restHeight: safeNumber(options.restHeight, 0.4),
    maxTravel: safeNumber(options.maxTravel, 0.3)
  };

  rig.arrays = [rig.offsetX, rig.offsetY, rig.offsetZ, rig.steer, rig.spin, rig.suspension, rig.wheelRadius];
  rig.wheelRadius.fill(safeNumber(options.wheelRadius, 0.35));

  return rig;
}

export function soaVehiclePose(outTRS, rig, chassis, options) {
  options = options || {};
  const w = rig.wheelCount;
  const n = w + 1;

  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  const px = safeNumber(chassis.x, 0);
  const py = safeNumber(chassis.y, 0);
  const pz = safeNumber(chassis.z, 0);
  const yaw = safeNumber(chassis.yaw, 0);
  const pitch = safeNumber(chassis.pitch, 0);
  const roll = safeNumber(chassis.roll, 0);

  qFromEulerYXZ(_qA, yaw, pitch, roll);

  outTRS.px[0] = px;
  outTRS.py[0] = py;
  outTRS.pz[0] = pz;
  outTRS.qx[0] = _qA[0];
  outTRS.qy[0] = _qA[1];
  outTRS.qz[0] = _qA[2];
  outTRS.qw[0] = _qA[3];
  outTRS.sx[0] = 1;
  outTRS.sy[0] = 1;
  outTRS.sz[0] = 1;

  for (let i = 0; i < w; i++) {
    const travel = clamp(rig.suspension[i], -rig.maxTravel, rig.maxTravel);
    const lx = rig.offsetX[i];
    const ly = rig.offsetY[i] - rig.restHeight + travel;
    const lz = rig.offsetZ[i];

    qRotateVec3(_vA, _qA[0], _qA[1], _qA[2], _qA[3], lx, ly, lz);

    const idx = i + 1;
    outTRS.px[idx] = px + _vA[0];
    outTRS.py[idx] = py + _vA[1];
    outTRS.pz[idx] = pz + _vA[2];

    qFromAxisAngle(_qB, 0, 1, 0, rig.steer[i]);
    qMul(_qC, _qA[0], _qA[1], _qA[2], _qA[3], _qB[0], _qB[1], _qB[2], _qB[3]);
    qFromAxisAngle(_qB, 1, 0, 0, rig.spin[i]);
    qMul(_qD, _qC[0], _qC[1], _qC[2], _qC[3], _qB[0], _qB[1], _qB[2], _qB[3]);
    qNormalize(_qD, _qD[0], _qD[1], _qD[2], _qD[3]);

    outTRS.qx[idx] = _qD[0];
    outTRS.qy[idx] = _qD[1];
    outTRS.qz[idx] = _qD[2];
    outTRS.qw[idx] = _qD[3];

    const r = rig.wheelRadius[i];
    outTRS.sx[idx] = r;
    outTRS.sy[idx] = r;
    outTRS.sz[idx] = r;
  }

  return outTRS;
}

// ============================================================================
// 19. PROCEDURAL POSE FIELDS — CHARACTER / CROWD
// ============================================================================
const _nfFbm3 = _pick(noiseFamily, "fbm3D", null);
const _spNoise3 = _pick(simplex, "noise3D", null);

function _noise3(x, y, z) {
  if (_nfFbm3) {
    return _nfFbm3(x, y, z, 3, 2, 0.5);
  }

  if (_spNoise3) {
    return _spNoise3(x, y, z);
  }

  const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

export function createCrowdField(count, options) {
  options = options || {};
  const n = Math.max(0, count | 0);

  const crowd = {
    count: n,
    phase: acquireTypedArray(Float64Array, n),
    speed: acquireTypedArray(Float64Array, n),
    heading: acquireTypedArray(Float64Array, n),
    stride: acquireTypedArray(Float64Array, n),
    height: acquireTypedArray(Float64Array, n),
    limbSwing: acquireTypedArray(Float64Array, n),
    seed: safeNumber(options.seed, 1)
  };

  crowd.arrays = [crowd.phase, crowd.speed, crowd.heading, crowd.stride, crowd.height, crowd.limbSwing];

  const rng = _pick(utils, "mulberry32", null);
  const rand = rng ? rng(crowd.seed) : Math.random;

  for (let i = 0; i < n; i++) {
    crowd.phase[i] = rand() * TAU;
    crowd.speed[i] = 0.8 + rand() * 0.8;
    crowd.heading[i] = rand() * TAU;
    crowd.stride[i] = 0.6 + rand() * 0.4;
    crowd.height[i] = 1.6 + rand() * 0.3;
    crowd.limbSwing[i] = 0.4 + rand() * 0.3;
  }

  return crowd;
}

export function soaCharacterPose(outTRS, crowd, time, options) {
  options = options || {};
  const n = crowd.count;
  const t = safeNumber(time, 0);
  const originX = safeNumber(options.originX, 0);
  const originZ = safeNumber(options.originZ, 0);
  const spread = safeNumber(options.spread, 32);
  const bob = safeNumber(options.bob, 0.05);

  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  for (let i = 0; i < n; i++) {
    const phase = crowd.phase[i];
    const speed = crowd.speed[i];
    const heading = crowd.heading[i] + _noise3(i * 0.017, t * 0.05, 0) * 0.4;
    const dist = speed * t;

    const cx = originX + Math.cos(phase) * spread + Math.cos(heading) * dist;
    const cz = originZ + Math.sin(phase) * spread + Math.sin(heading) * dist;
    const cycle = t * speed * 4 + phase;
    const cy = Math.abs(Math.sin(cycle)) * bob;

    outTRS.px[i] = cx;
    outTRS.py[i] = cy;
    outTRS.pz[i] = cz;

    qFromEulerYXZ(_qA, -heading + HALF_PI, 0, Math.sin(cycle) * crowd.limbSwing[i] * 0.12);

    outTRS.qx[i] = _qA[0];
    outTRS.qy[i] = _qA[1];
    outTRS.qz[i] = _qA[2];
    outTRS.qw[i] = _qA[3];

    const h = crowd.height[i];
    outTRS.sx[i] = h;
    outTRS.sy[i] = h;
    outTRS.sz[i] = h;
  }

  return outTRS;
}

// ============================================================================
// 20. PROCEDURAL POSE FIELDS — NOISE SCATTER / PATH
// ============================================================================
export function soaScatterPose(outTRS, positions, options) {
  options = options || {};
  const n = Math.min(outTRS.count, positions.count !== undefined ? positions.count : (positions.length / 3) | 0);
  const seed = safeNumber(options.seed, 1);
  const scale = safeNumber(options.scale, 1);
  const noiseScale = safeNumber(options.noiseScale, 0.05);
  const align = options.align === true;

  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  const soa = positions.count !== undefined;

  for (let i = 0; i < n; i++) {
    const x = soa ? positions.x[i] : positions[i * 3];
    const y = soa ? positions.y[i] : positions[i * 3 + 1];
    const z = soa ? positions.z[i] : positions[i * 3 + 2];

    outTRS.px[i] = x;
    outTRS.py[i] = y;
    outTRS.pz[i] = z;

    const nx = _noise3(x * noiseScale + seed, y * noiseScale, z * noiseScale);
    const ny = _noise3(y * noiseScale, z * noiseScale + seed, x * noiseScale);
    const nz = _noise3(z * noiseScale, x * noiseScale, y * noiseScale + seed);

    if (align) {
      qFromUnitVectors(_qA, 0, 1, 0, nx, 1 + ny * 0.3, nz);
    } else {
      qFromAxisAngle(_qA, nx, 1, nz, ny * PI);
    }

    outTRS.qx[i] = _qA[0];
    outTRS.qy[i] = _qA[1];
    outTRS.qz[i] = _qA[2];
    outTRS.qw[i] = _qA[3];

    const s = scale * (0.75 + 0.5 * (nx * 0.5 + 0.5));
    outTRS.sx[i] = s;
    outTRS.sy[i] = s;
    outTRS.sz[i] = s;
  }

  return outTRS;
}

export function soaPathPose(outTRS, pathPoints, pathCount, t, options) {
  options = options || {};
  const n = outTRS.count;
  const closed = options.closed === true;
  const spacing = safeNumber(options.spacing, 1);
  const segCount = closed ? pathCount : Math.max(1, pathCount - 1);

  for (let i = 0; i < n; i++) {
    let u = mod1(t + (i * spacing) / Math.max(1, segCount));
    const f = u * segCount;
    let i0 = Math.floor(f);
    const frac = f - i0;

    if (i0 >= segCount) {
      i0 = segCount - 1;
    }

    const i1 = closed ? (i0 + 1) % pathCount : Math.min(i0 + 1, pathCount - 1);
    const a = i0 * 3;
    const b = i1 * 3;

    const px = lerp(pathPoints[a], pathPoints[b], frac);
    const py = lerp(pathPoints[a + 1], pathPoints[b + 1], frac);
    const pz = lerp(pathPoints[a + 2], pathPoints[b + 2], frac);

    outTRS.px[i] = px;
    outTRS.py[i] = py;
    outTRS.pz[i] = pz;

    qFromUnitVectors(_qA, 0, 0, 1, pathPoints[b] - pathPoints[a], pathPoints[b + 1] - pathPoints[a + 1], pathPoints[b + 2] - pathPoints[a + 2]);

    outTRS.qx[i] = _qA[0];
    outTRS.qy[i] = _qA[1];
    outTRS.qz[i] = _qA[2];
    outTRS.qw[i] = _qA[3];
    outTRS.sx[i] = 1;
    outTRS.sy[i] = 1;
    outTRS.sz[i] = 1;
  }

  return outTRS;
}

// ============================================================================
// 21. CHUNKED ASYNC KERNELS
// ============================================================================
async function _chunked(count, chunkSize, yieldEvery, perChunk) {
  chunkSize = chunkSize || DEVICE_BUDGET.chunkSize;
  yieldEvery = yieldEvery || DEVICE_BUDGET.yieldEvery;

  let start = 0;
  let c = 0;

  while (start < count) {
    const end = Math.min(start + chunkSize, count);
    perChunk(start, end);
    start = end;

    if (start >= count) {
      break;
    }

    if (++c >= yieldEvery) {
      c = 0;
      await _yieldFrame();
    }
  }
}

async function _chunkedBudget(count, chunkSize, yieldEvery, budgetMs, perChunk) {
  chunkSize = chunkSize || DEVICE_BUDGET.chunkSize;
  yieldEvery = yieldEvery || DEVICE_BUDGET.yieldEvery;
  budgetMs = budgetMs === undefined ? DEVICE_BUDGET.budgetMs : budgetMs;

  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < count) {
    const end = Math.min(start + chunkSize, count);
    perChunk(start, end);
    start = end;

    if (start >= count) {
      break;
    }

    if ((++c >= yieldEvery) || (budgetMs > 0 && NOW() - t0 > budgetMs)) {
      c = 0;
      await _yieldFrame();
    }
  }
}

export async function soaComposeToMatrix4Chunked(outMat4, trs, count, cs, ye, budget) {
  const n = count === undefined ? trs.count : Math.min(count | 0, trs.count);
  ensureSOACapacity(outMat4, n);
  outMat4.count = n;

  await _chunkedBudget(n, cs, ye, budget, function composeChunk(s, e) {
    for (let i = s; i < e; i++) {
      const x = trs.qx[i], y = trs.qy[i], z = trs.qz[i], w = trs.qw[i];
      const x2 = x + x, y2 = y + y, z2 = z + z;
      const xx = x * x2, xy = x * y2, xz = x * z2;
      const yy = y * y2, yz = y * z2, zz = z * z2;
      const wx = w * x2, wy = w * y2, wz = w * z2;
      const a = trs.sx[i], b = trs.sy[i], c = trs.sz[i];

      outMat4.m0[i] = (1 - (yy + zz)) * a;
      outMat4.m1[i] = (xy + wz) * a;
      outMat4.m2[i] = (xz - wy) * a;
      outMat4.m3[i] = 0;
      outMat4.m4[i] = (xy - wz) * b;
      outMat4.m5[i] = (1 - (xx + zz)) * b;
      outMat4.m6[i] = (yz + wx) * b;
      outMat4.m7[i] = 0;
      outMat4.m8[i] = (xz + wy) * c;
      outMat4.m9[i] = (yz - wx) * c;
      outMat4.m10[i] = (1 - (xx + yy)) * c;
      outMat4.m11[i] = 0;
      outMat4.m12[i] = trs.px[i];
      outMat4.m13[i] = trs.py[i];
      outMat4.m14[i] = trs.pz[i];
      outMat4.m15[i] = 1;
    }
  });

  return outMat4;
}

export async function soaDecomposeMatrix4ToTRSChunked(outTRS, mat, count, cs, ye, budget) {
  const n = count === undefined ? mat.count : Math.min(count | 0, mat.count);
  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  await _chunkedBudget(n, cs, ye, budget, function decomposeChunk(s, e) {
    for (let i = s; i < e; i++) {
      _m16[0] = mat.m0[i]; _m16[1] = mat.m1[i]; _m16[2] = mat.m2[i]; _m16[3] = mat.m3[i];
      _m16[4] = mat.m4[i]; _m16[5] = mat.m5[i]; _m16[6] = mat.m6[i]; _m16[7] = mat.m7[i];
      _m16[8] = mat.m8[i]; _m16[9] = mat.m9[i]; _m16[10] = mat.m10[i]; _m16[11] = mat.m11[i];
      _m16[12] = mat.m12[i]; _m16[13] = mat.m13[i]; _m16[14] = mat.m14[i]; _m16[15] = mat.m15[i];

      m4Decompose(_vA, _qA, _vB, _m16);

      outTRS.px[i] = _vA[0];
      outTRS.py[i] = _vA[1];
      outTRS.pz[i] = _vA[2];
      outTRS.qx[i] = _qA[0];
      outTRS.qy[i] = _qA[1];
      outTRS.qz[i] = _qA[2];
      outTRS.qw[i] = _qA[3];
      outTRS.sx[i] = _vB[0];
      outTRS.sy[i] = _vB[1];
      outTRS.sz[i] = _vB[2];
    }
  });

  return outTRS;
}

export async function soaWorldToRelativeTRSChunked(outTRS, world, trs, origin, count, cs, ye, budget) {
  const n = count === undefined ? world.count : Math.min(count | 0, world.count);
  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  const ohx = origin.hi[0], ohy = origin.hi[1], ohz = origin.hi[2];
  const olx = origin.lo[0], oly = origin.lo[1], olz = origin.lo[2];

  await _chunkedBudget(n, cs, ye, budget, function relativeChunk(s, e) {
    for (let i = s; i < e; i++) {
      outTRS.px[i] = dsRelativeF32(world.hx[i], world.lx[i], ohx, olx);
      outTRS.py[i] = dsRelativeF32(world.hy[i], world.ly[i], ohy, oly);
      outTRS.pz[i] = dsRelativeF32(world.hz[i], world.lz[i], ohz, olz);

      if (trs) {
        outTRS.qx[i] = trs.qx[i];
        outTRS.qy[i] = trs.qy[i];
        outTRS.qz[i] = trs.qz[i];
        outTRS.qw[i] = trs.qw[i];
        outTRS.sx[i] = trs.sx[i];
        outTRS.sy[i] = trs.sy[i];
        outTRS.sz[i] = trs.sz[i];
      }
    }
  });

  return outTRS;
}

export async function soaOrbitalPoseChunked(outTRS, elements, time, options, cs, ye, budget) {
  options = options || {};
  const n = elements.count;
  ensureSOACapacity(outTRS, n);
  outTRS.count = n;

  const view = { count: 0 };
  const scratch = createTRSSOA(1);

  await _chunkedBudget(n, cs || DEVICE_BUDGET.heavyChunkSize, ye, budget, function orbitalChunk(s, e) {
    for (let i = s; i < e; i++) {
      const a = elements.a[i];
      const ecc = clamp(elements.e[i], 0, 0.999999);
      const M = elements.M0[i] + elements.n[i] * time;
      const E = solveKepler(M, ecc);
      const cosE = Math.cos(E);
      const sinE = Math.sin(E);
      const sq = Math.sqrt(Math.max(0, 1 - ecc * ecc));
      const xo = a * (cosE - ecc);
      const yo = a * sq * sinE;

      const cO = Math.cos(elements.node[i]), sO = Math.sin(elements.node[i]);
      const cI = Math.cos(elements.inc[i]), sI = Math.sin(elements.inc[i]);
      const cW = Math.cos(elements.peri[i]), sW = Math.sin(elements.peri[i]);

      const p00 = cO * cW - sO * sW * cI;
      const p01 = -cO * sW - sO * cW * cI;
      const p10 = sO * cW + cO * sW * cI;
      const p11 = -sO * sW + cO * cW * cI;
      const p20 = sW * sI;
      const p21 = cW * sI;

      const X = p00 * xo + p01 * yo;
      const Y = p10 * xo + p11 * yo;
      const Z = p20 * xo + p21 * yo;

      if (options.yUp !== false) {
        outTRS.px[i] = X;
        outTRS.py[i] = Z;
        outTRS.pz[i] = Y;
      } else {
        outTRS.px[i] = X;
        outTRS.py[i] = Y;
        outTRS.pz[i] = Z;
      }

      qFromAxisAngle(_qA, 0, 1, 0, elements.spin[i] * time);
      outTRS.qx[i] = _qA[0];
      outTRS.qy[i] = _qA[1];
      outTRS.qz[i] = _qA[2];
      outTRS.qw[i] = _qA[3];

      const r = elements.radius[i];
      outTRS.sx[i] = r;
      outTRS.sy[i] = r;
      outTRS.sz[i] = r;
    }
  });

  releaseSOA(scratch);
  view.count = n;

  return outTRS;
}

export async function soaPropagateHierarchyChunked(worldTRS, localTRS, hierarchy, count, cs, ye, budget) {
  const n = count === undefined ? localTRS.count : Math.min(count | 0, localTRS.count);

  if (hierarchy.dirty || !hierarchy.order) {
    buildHierarchyOrder(hierarchy);
  }

  const order = hierarchy.order;
  const limit = Math.min(n, order.length);

  ensureSOACapacity(worldTRS, n);
  worldTRS.count = n;

  let cursor = 0;

  while (cursor < limit) {
    const end = Math.min(cursor + (cs || DEVICE_BUDGET.chunkSize), limit);
    const t0 = NOW();

    for (let k = cursor; k < end; k++) {
      const i = order[k];

      if (i >= n) {
        continue;
      }

      const p = hierarchy.parents[i];

      if (p < 0 || p >= n) {
        worldTRS.px[i] = localTRS.px[i];
        worldTRS.py[i] = localTRS.py[i];
        worldTRS.pz[i] = localTRS.pz[i];
        worldTRS.qx[i] = localTRS.qx[i];
        worldTRS.qy[i] = localTRS.qy[i];
        worldTRS.qz[i] = localTRS.qz[i];
        worldTRS.qw[i] = localTRS.qw[i];
        worldTRS.sx[i] = localTRS.sx[i];
        worldTRS.sy[i] = localTRS.sy[i];
        worldTRS.sz[i] = localTRS.sz[i];
        continue;
      }

      qRotateVec3(
        _vA,
        worldTRS.qx[p], worldTRS.qy[p], worldTRS.qz[p], worldTRS.qw[p],
        localTRS.px[i] * worldTRS.sx[p],
        localTRS.py[i] * worldTRS.sy[p],
        localTRS.pz[i] * worldTRS.sz[p]
      );

      worldTRS.px[i] = worldTRS.px[p] + _vA[0];
      worldTRS.py[i] = worldTRS.py[p] + _vA[1];
      worldTRS.pz[i] = worldTRS.pz[p] + _vA[2];

      qMul(
        _qA,
        worldTRS.qx[p], worldTRS.qy[p], worldTRS.qz[p], worldTRS.qw[p],
        localTRS.qx[i], localTRS.qy[i], localTRS.qz[i], localTRS.qw[i]
      );
      qNormalize(_qA, _qA[0], _qA[1], _qA[2], _qA[3]);

      worldTRS.qx[i] = _qA[0];
      worldTRS.qy[i] = _qA[1];
      worldTRS.qz[i] = _qA[2];
      worldTRS.qw[i] = _qA[3];

      worldTRS.sx[i] = worldTRS.sx[p] * localTRS.sx[i];
      worldTRS.sy[i] = worldTRS.sy[p] * localTRS.sy[i];
      worldTRS.sz[i] = worldTRS.sz[p] * localTRS.sz[i];
    }

    cursor = end;

    if (cursor < limit && NOW() - t0 > DEVICE_BUDGET.budgetMs) {
      await _yieldFrame();
    }
  }

  return worldTRS;
}

export async function soaDualQuatBlendChunked(outDQ, sources, weights, jointCount, count, cs, ye, budget) {
  const n = count === undefined ? outDQ.count : Math.min(count | 0, outDQ.count);
  ensureSOACapacity(outDQ, n);
  outDQ.count = n;

  await _chunkedBudget(n, cs || DEVICE_BUDGET.heavyChunkSize, ye, budget, function blendChunk(s, e) {
    for (let i = s; i < e; i++) {
      _dqAccum[0] = 0; _dqAccum[1] = 0; _dqAccum[2] = 0; _dqAccum[3] = 0;
      _dqAccum[4] = 0; _dqAccum[5] = 0; _dqAccum[6] = 0; _dqAccum[7] = 0;

      let refX = 0, refY = 0, refZ = 0, refW = 0;
      let haveRef = false;
      const base = i * jointCount;

      for (let j = 0; j < jointCount; j++) {
        const w = weights[base + j];

        if (w === 0) {
          continue;
        }

        const src = sources[j];
        let sx = src.rx[i], sy = src.ry[i], sz = src.rz[i], sw = src.rw[i];
        let dx = src.dx[i], dy = src.dy[i], dz = src.dz[i], dw = src.dw[i];

        if (!haveRef) {
          refX = sx; refY = sy; refZ = sz; refW = sw;
          haveRef = true;
        } else if (sx * refX + sy * refY + sz * refZ + sw * refW < 0) {
          sx = -sx; sy = -sy; sz = -sz; sw = -sw;
          dx = -dx; dy = -dy; dz = -dz; dw = -dw;
        }

        _dqAccum[0] += sx * w;
        _dqAccum[1] += sy * w;
        _dqAccum[2] += sz * w;
        _dqAccum[3] += sw * w;
        _dqAccum[4] += dx * w;
        _dqAccum[5] += dy * w;
        _dqAccum[6] += dz * w;
        _dqAccum[7] += dw * w;
      }

      dqNormalize(_dqAccum, _dqAccum);

      outDQ.rx[i] = _dqAccum[0];
      outDQ.ry[i] = _dqAccum[1];
      outDQ.rz[i] = _dqAccum[2];
      outDQ.rw[i] = _dqAccum[3];
      outDQ.dx[i] = _dqAccum[4];
      outDQ.dy[i] = _dqAccum[5];
      outDQ.dz[i] = _dqAccum[6];
      outDQ.dw[i] = _dqAccum[7];
    }
  });

  return outDQ;
}

// ============================================================================
// 22. SCRATCH POOL
// ============================================================================
export class RigidScratch {
  constructor(size) {
    this.size = 0;
    this._dtype = null;
    this.a = null;
    this.b = null;
    this.c = null;

    if (size) {
      this.ensure(size);
    }
  }

  ensure(n) {
    const T = getArrayType();
    const size = Math.max(n | 0, this.size);

    if (size <= this.size && T === this._dtype) {
      return this;
    }

    releaseTypedArray(this.a);
    releaseTypedArray(this.b);
    releaseTypedArray(this.c);

    this.a = acquireTypedArray(T, size);
    this.b = acquireTypedArray(T, size);
    this.c = acquireTypedArray(T, size);
    this.size = size;
    this._dtype = T;

    return this;
  }

  reset() {
    if (this.a) { this.a.fill(0); }
    if (this.b) { this.b.fill(0); }
    if (this.c) { this.c.fill(0); }
    return this;
  }

  static acquire(size) {
    const pool = RigidScratch._warm;
    let s;

    if (pool.length > 0) {
      s = pool.pop();
    } else {
      s = new RigidScratch(0);
    }

    s.ensure(size || 0);
    return s;
  }

  static release(s) {
    if (s && RigidScratch._warm.length < RigidScratch.MAX_POOLED) {
      RigidScratch._warm.push(s);
    }
  }

  static resetWarmPool() {
    for (let i = 0; i < RigidScratch._warm.length; i++) {
      releaseTypedArray(RigidScratch._warm[i].a);
      releaseTypedArray(RigidScratch._warm[i].b);
      releaseTypedArray(RigidScratch._warm[i].c);
    }

    RigidScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      RigidScratch._warm.push(new RigidScratch(256));
    }
  }
}

RigidScratch._warm = [];
RigidScratch.MAX_POOLED = 16;

(function warmRigidScratch() {
  for (let i = 0; i < 4; i++) {
    RigidScratch._warm.push(new RigidScratch(256));
  }
})();

export function acquireRigidScratch(size) {
  return RigidScratch.acquire(size);
}

export function releaseRigidScratch(s) {
  RigidScratch.release(s);
}

// ============================================================================
// 23. GPU STREAMING (three.js r185 duck-typed + core classes)
// ============================================================================
const BufferAttributeClass = _pickClass(coreBufferAttribute, "BufferAttribute");
const InstancedBufferAttributeClass = _pickClass(coreInstancedAttribute, "InstancedBufferAttribute");
const InterleavedBufferClass = _pickClass(coreInterleaved, "InterleavedBuffer");
const InterleavedBufferAttributeClass = _pickClass(coreInterleavedAttribute, "InterleavedBufferAttribute");
const InstancedInterleavedBufferClass = _pickClass(coreInstancedInterleaved, "InstancedInterleavedBuffer");
const BufferGeometryClass = _pickClass(coreGeometry, "BufferGeometry");
const EventDispatcherClass = _pickClass(coreEvents, "EventDispatcher");
const LayersClass = _pickClass(coreLayers, "Layers");
const TimerClass = _pickClass(coreTimer, "Timer");

export function flagTransformUpload(attr, count, itemSize) {
  if (!attr) {
    return;
  }

  const st = itemSize || attr.itemSize || 1;

  if (typeof attr.clearUpdateRanges === "function") {
    attr.clearUpdateRanges();
  }

  if (typeof attr.addUpdateRange === "function") {
    attr.addUpdateRange(0, count * st);
  }

  attr.needsUpdate = true;
}

export function createMatrix4Attribute(count, options) {
  options = options || {};
  const array = acquireTypedArray(Float32Array, count * 16);

  if (InstancedBufferAttributeClass && options.instanced !== false) {
    const attr = new InstancedBufferAttributeClass(array, 16, false, 1);

    if (typeof attr.setUsage === "function") {
      attr.setUsage(DynamicDrawUsage);
    }

    return attr;
  }

  if (BufferAttributeClass) {
    const attr = new BufferAttributeClass(array, 16, false);

    if (typeof attr.setUsage === "function") {
      attr.setUsage(DynamicDrawUsage);
    }

    return attr;
  }

  return {
    array: array,
    itemSize: 16,
    count: count,
    normalized: false,
    usage: DynamicDrawUsage,
    updateRanges: [],
    version: 0,
    needsUpdate: false,
    addUpdateRange: function addRange(s, c) { this.updateRanges.push(createRange(s, c)); },
    clearUpdateRanges: function clearRanges() { releaseRanges(this.updateRanges); },
    setUsage: function setUsage(u) { this.usage = u; return this; }
  };
}

export function streamMatrix4SOA(attr, mat, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? mat.count : Math.min(count | 0, mat.count);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0; i < n; i++) {
    const o = (off + i) * 16;
    flat[o] = mat.m0[i];
    flat[o + 1] = mat.m1[i];
    flat[o + 2] = mat.m2[i];
    flat[o + 3] = mat.m3[i];
    flat[o + 4] = mat.m4[i];
    flat[o + 5] = mat.m5[i];
    flat[o + 6] = mat.m6[i];
    flat[o + 7] = mat.m7[i];
    flat[o + 8] = mat.m8[i];
    flat[o + 9] = mat.m9[i];
    flat[o + 10] = mat.m10[i];
    flat[o + 11] = mat.m11[i];
    flat[o + 12] = mat.m12[i];
    flat[o + 13] = mat.m13[i];
    flat[o + 14] = mat.m14[i];
    flat[o + 15] = mat.m15[i];
  }

  flagTransformUpload(attr, n, 16);
  return n;
}

export function streamTRSToInstanceMatrix(instancedMesh, trs, count, options) {
  if (!instancedMesh) {
    return 0;
  }

  const attr = instancedMesh.instanceMatrix;

  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? trs.count : Math.min(count | 0, trs.count);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0; i < n; i++) {
    const x = trs.qx[i], y = trs.qy[i], z = trs.qz[i], w = trs.qw[i];
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const a = trs.sx[i], b = trs.sy[i], c = trs.sz[i];
    const o = (off + i) * 16;

    flat[o] = (1 - (yy + zz)) * a;
    flat[o + 1] = (xy + wz) * a;
    flat[o + 2] = (xz - wy) * a;
    flat[o + 3] = 0;
    flat[o + 4] = (xy - wz) * b;
    flat[o + 5] = (1 - (xx + zz)) * b;
    flat[o + 6] = (yz + wx) * b;
    flat[o + 7] = 0;
    flat[o + 8] = (xz + wy) * c;
    flat[o + 9] = (yz - wx) * c;
    flat[o + 10] = (1 - (xx + yy)) * c;
    flat[o + 11] = 0;
    flat[o + 12] = trs.px[i];
    flat[o + 13] = trs.py[i];
    flat[o + 14] = trs.pz[i];
    flat[o + 15] = 1;
  }

  flagTransformUpload(attr, n, 16);

  if (options.updateCount !== false && instancedMesh.count !== undefined) {
    instancedMesh.count = Math.max(instancedMesh.count, off + n);
  }

  return n;
}

export function streamTRSChannels(geometry, trs, count, options) {
  if (!geometry || typeof geometry.setAttribute !== "function") {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? trs.count : Math.min(count | 0, trs.count);
  const names = options.names || { position: "instancePosition", rotation: "instanceRotation", scale: "instanceScale" };

  const pos = acquireTypedArray(Float32Array, n * 3);
  const rot = acquireTypedArray(Float32Array, n * 4);
  const scl = acquireTypedArray(Float32Array, n * 3);

  for (let i = 0; i < n; i++) {
    pos[i * 3] = trs.px[i];
    pos[i * 3 + 1] = trs.py[i];
    pos[i * 3 + 2] = trs.pz[i];
    rot[i * 4] = trs.qx[i];
    rot[i * 4 + 1] = trs.qy[i];
    rot[i * 4 + 2] = trs.qz[i];
    rot[i * 4 + 3] = trs.qw[i];
    scl[i * 3] = trs.sx[i];
    scl[i * 3 + 1] = trs.sy[i];
    scl[i * 3 + 2] = trs.sz[i];
  }

  const Ctor = InstancedBufferAttributeClass || BufferAttributeClass;

  if (Ctor) {
    geometry.setAttribute(names.position, new Ctor(pos, 3, false));
    geometry.setAttribute(names.rotation, new Ctor(rot, 4, false));
    geometry.setAttribute(names.scale, new Ctor(scl, 3, false));
  }

  return n;
}

export function createInterleavedTransformBuffer(count, options) {
  options = options || {};
  const stride = 16;
  const array = acquireTypedArray(Float32Array, count * stride);

  if (options.instanced !== false && InstancedInterleavedBufferClass) {
    const buf = new InstancedInterleavedBufferClass(array, stride, 1);

    if (typeof buf.setUsage === "function") {
      buf.setUsage(DynamicDrawUsage);
    }

    return buf;
  }

  if (InterleavedBufferClass) {
    const buf = new InterleavedBufferClass(array, stride);

    if (typeof buf.setUsage === "function") {
      buf.setUsage(DynamicDrawUsage);
    }

    return buf;
  }

  return {
    array: array,
    stride: stride,
    count: count,
    usage: DynamicDrawUsage,
    updateRanges: [],
    version: 0,
    needsUpdate: false,
    addUpdateRange: function addRange(s, c) { this.updateRanges.push(createRange(s, c)); },
    clearUpdateRanges: function clearRanges() { releaseRanges(this.updateRanges); },
    setUsage: function setUsage(u) { this.usage = u; return this; }
  };
}

export function streamMatrix4ToInterleaved(buffer, mat, count, options) {
  if (!buffer || !buffer.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? mat.count : Math.min(count | 0, mat.count);
  const stride = buffer.stride || 16;
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = buffer.array;

  for (let i = 0; i < n; i++) {
    const o = (off + i) * stride;
    flat[o] = mat.m0[i];
    flat[o + 1] = mat.m1[i];
    flat[o + 2] = mat.m2[i];
    flat[o + 3] = mat.m3[i];
    flat[o + 4] = mat.m4[i];
    flat[o + 5] = mat.m5[i];
    flat[o + 6] = mat.m6[i];
    flat[o + 7] = mat.m7[i];
    flat[o + 8] = mat.m8[i];
    flat[o + 9] = mat.m9[i];
    flat[o + 10] = mat.m10[i];
    flat[o + 11] = mat.m11[i];
    flat[o + 12] = mat.m12[i];
    flat[o + 13] = mat.m13[i];
    flat[o + 14] = mat.m14[i];
    flat[o + 15] = mat.m15[i];
  }

  if (typeof buffer.clearUpdateRanges === "function") {
    buffer.clearUpdateRanges();
  }

  if (typeof buffer.addUpdateRange === "function") {
    buffer.addUpdateRange(off * stride, n * stride);
  }

  buffer.needsUpdate = true;
  return n;
}

export function bakeTransformsIntoGeometry(geometry, trs, sourcePositions, count) {
  if (!geometry || !geometry.attributes || !geometry.attributes.position) {
    return 0;
  }

  const attr = geometry.attributes.position;
  const flat = attr.array;
  const n = count === undefined ? trs.count : Math.min(count | 0, trs.count);
  const src = sourcePositions || flat;

  for (let i = 0; i < n; i++) {
    const o = i * 3;
    qRotateVec3(
      _vA,
      trs.qx[i], trs.qy[i], trs.qz[i], trs.qw[i],
      src[o] * trs.sx[i], src[o + 1] * trs.sy[i], src[o + 2] * trs.sz[i]
    );

    flat[o] = trs.px[i] + _vA[0];
    flat[o + 1] = trs.py[i] + _vA[1];
    flat[o + 2] = trs.pz[i] + _vA[2];
  }

  flagTransformUpload(attr, n, 3);
  return n;
}

// ============================================================================
// 24. FIELD STATE
// ============================================================================
export class RigidTransformFieldState {
  constructor(count, options) {
    options = options || {};

    this.count = Math.max(0, count | 0);
    this._dtype = options.ArrayType || getArrayType();
    this.local = createTRSSOA(this.count, { ArrayType: this._dtype });
    this.world = createTRSSOA(this.count, { ArrayType: this._dtype });
    this.matrices = null;
    this.dualQuats = null;
    this.normals = null;
    this.worldPositions = null;
    this.origin = createFloatingOrigin(options.origin || {});
    this.hierarchy = null;
    this.layers = LayersClass ? new LayersClass() : { mask: 1 };
    this.events = EventDispatcherClass ? new EventDispatcherClass() : null;
    this.timer = null;
    this.dirtyStart = 0;
    this.dirtyEnd = this.count;
    this.time = 0;
    this.frame = 0;
    this._tracked = options.track !== false;

    if (options.hierarchy) {
      this.hierarchy = createHierarchy(this.count, options.hierarchy);
    }

    if (this._tracked) {
      trackField(this);
    }
  }

  on(type, listener) {
    if (this.events && typeof this.events.addEventListener === "function") {
      this.events.addEventListener(type, listener);
    }

    return this;
  }

  off(type, listener) {
    if (this.events && typeof this.events.removeEventListener === "function") {
      this.events.removeEventListener(type, listener);
    }

    return this;
  }

  emit(type, detail) {
    if (this.events && typeof this.events.dispatchEvent === "function") {
      this.events.dispatchEvent({ type: type, detail: detail, target: this });
    }

    return this;
  }

  markDirty(start, end) {
    const s = Math.max(0, start === undefined ? 0 : start | 0);
    const e = Math.min(this.count, end === undefined ? this.count : end | 0);

    this.dirtyStart = Math.min(this.dirtyStart, s);
    this.dirtyEnd = Math.max(this.dirtyEnd, e);
    return this;
  }

  clearDirty() {
    this.dirtyStart = this.count;
    this.dirtyEnd = 0;
    return this;
  }

  ensureMatrices() {
    if (!this.matrices) {
      this.matrices = createMatrix4SOA(this.count, { ArrayType: this._dtype });
    }

    return this.matrices;
  }

  ensureDualQuats() {
    if (!this.dualQuats) {
      this.dualQuats = createDualQuatSOA(this.count, { ArrayType: this._dtype });
    }

    return this.dualQuats;
  }

  ensureNormals() {
    if (!this.normals) {
      this.normals = createMatrix3SOA(this.count, { ArrayType: this._dtype });
    }

    return this.normals;
  }

  ensureWorldPositions() {
    if (!this.worldPositions) {
      this.worldPositions = createWorldPositionSOA(this.count);
    }

    return this.worldPositions;
  }

  setHierarchy(parents) {
    this.hierarchy = createHierarchy(this.count, parents);
    return this;
  }

  resize(needed) {
    const n = Math.max(0, needed | 0);

    ensureSOACapacity(this.local, n);
    ensureSOACapacity(this.world, n);

    if (this.matrices) { ensureSOACapacity(this.matrices, n); }
    if (this.dualQuats) { ensureSOACapacity(this.dualQuats, n); }
    if (this.normals) { ensureSOACapacity(this.normals, n); }
    if (this.worldPositions) { ensureSOACapacity(this.worldPositions, n); }

    this.count = n;
    return this;
  }

  compose() {
    soaComposeToMatrix4(this.ensureMatrices(), this.world, this.count);
    return this;
  }

  async composeChunked(cs, ye, budget) {
    await soaComposeToMatrix4Chunked(this.ensureMatrices(), this.world, this.count, cs, ye, budget);
    return this;
  }

  toDualQuats() {
    soaComposeToDualQuat(this.ensureDualQuats(), this.world, this.count);
    return this;
  }

  propagate() {
    if (!this.hierarchy) {
      trsCopyRange(this.world, 0, this.local, 0, this.count);
      return this;
    }

    soaPropagateHierarchy(this.world, this.local, this.hierarchy, this.count);
    return this;
  }

  async propagateChunked(cs, ye, budget) {
    if (!this.hierarchy) {
      trsCopyRange(this.world, 0, this.local, 0, this.count);
      return this;
    }

    await soaPropagateHierarchyChunked(this.world, this.local, this.hierarchy, this.count, cs, ye, budget);
    return this;
  }

  applyFloatingOrigin() {
    if (!this.worldPositions) {
      return this;
    }

    soaWorldToRelativeTRS(this.world, this.worldPositions, this.world, this.origin, this.count);
    return this;
  }

  async applyFloatingOriginChunked(cs, ye, budget) {
    if (!this.worldPositions) {
      return this;
    }

    await soaWorldToRelativeTRSChunked(this.world, this.worldPositions, this.world, this.origin, this.count, cs, ye, budget);
    return this;
  }

  uploadTo(attr, count, options) {
    return streamMatrix4SOA(attr, this.ensureMatrices(), count === undefined ? this.count : count, options);
  }

  uploadToInstancedMesh(mesh, count, options) {
    return streamTRSToInstanceMatrix(mesh, this.world, count === undefined ? this.count : count, options);
  }

  reset() {
    trsIdentityRange(this.local, 0, this.count);
    trsIdentityRange(this.world, 0, this.count);
    this.time = 0;
    this.frame = 0;
    this.clearDirty();
    return this;
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    migrateSOA(this.local, targetPrecision);
    migrateSOA(this.world, targetPrecision);

    if (this.matrices) { migrateSOA(this.matrices, targetPrecision); }
    if (this.dualQuats) { migrateSOA(this.dualQuats, targetPrecision); }
    if (this.normals) { migrateSOA(this.normals, targetPrecision); }

    this._dtype = T;
    return this;
  }

  toTransferable(options) {
    return fieldToTransferable(this, options);
  }

  stats() {
    return {
      count: this.count,
      hasMatrices: !!this.matrices,
      hasDualQuats: !!this.dualQuats,
      hasWorldPositions: !!this.worldPositions,
      hasHierarchy: !!this.hierarchy,
      rebases: this.origin.rebases,
      frame: this.frame,
      time: this.time,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    releaseSOA(this.local);
    releaseSOA(this.world);

    if (this.matrices) { releaseSOA(this.matrices); }
    if (this.dualQuats) { releaseSOA(this.dualQuats); }
    if (this.normals) { releaseSOA(this.normals); }
    if (this.worldPositions) { releaseSOA(this.worldPositions); }

    this.matrices = null;
    this.dualQuats = null;
    this.normals = null;
    this.worldPositions = null;

    if (this._tracked) {
      untrackField(this);
      this._tracked = false;
    }

    this.emit("dispose", null);
    return this;
  }
}

export function createRigidTransformField(count, options) {
  return new RigidTransformFieldState(count, options);
}

function trackField(state) {
  if (!state) {
    return state;
  }

  if (_trackedFields.indexOf(state) === -1) {
    _trackedFields.push(state);
  }

  return state;
}

function untrackField(state) {
  const i = _trackedFields.indexOf(state);

  if (i !== -1) {
    _trackedFields.splice(i, 1);
  }

  return state;
}

function clearTrackedFields() {
  _trackedFields.length = 0;
}

function getTrackedFields() {
  return _trackedFields;
}

function migrateAllFields(targetPrecision) {
  for (let i = 0; i < _trackedFields.length; i++) {
    try {
      _trackedFields[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[058_rigid-transform-fields] migration failed", error);
    }
  }
}

// ============================================================================
// 25. ZERO-COPY TRANSFERABLE PACKETS
// ============================================================================
function _align(offset, alignment) {
  const rem = offset % alignment;
  return rem === 0 ? offset : offset + (alignment - rem);
}

export function fieldToTransferable(field, options) {
  options = options || {};
  const includeWorld = options.includeWorld !== false;
  const includeMatrices = options.includeMatrices === true && !!field.matrices;
  const n = field.count | 0;
  const code = _valueTypeCode(field.local.px);
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);

  const blocks = [{ name: "local", soa: field.local, channels: 10 }];

  if (includeWorld) {
    blocks.push({ name: "world", soa: field.world, channels: 10 });
  }

  if (includeMatrices) {
    blocks.push({ name: "matrices", soa: field.matrices, channels: 16 });
  }

  let total = RT_HEADER_BYTES;
  const layout = [];

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const metaOffset = _align(total, 4);
    total = metaOffset + 8;
    const dataOffset = _align(total, bpe);
    total = dataOffset + n * b.channels * bpe;
    total = _align(total, 8);
    layout.push({ block: b, metaOffset: metaOffset, dataOffset: dataOffset });
  }

  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, RT_HEADER_INTS);

  header[0] = RT_MAGIC;
  header[1] = RT_VERSION;
  header[2] = n;
  header[3] = layout.length;
  header[4] = code;
  header[5] = field.hierarchy ? 1 : 0;
  header[6] = 0;
  header[7] = 0;
  header[8] = 0;
  header[9] = 0;
  header[10] = 0;
  header[11] = 0;

  for (let i = 0; i < layout.length; i++) {
    const l = layout[i];
    const meta = new Int32Array(buffer, l.metaOffset, 2);
    meta[0] = l.block.name === "local" ? 0 : (l.block.name === "world" ? 1 : 2);
    meta[1] = l.block.channels;

    const keys = _soaChannelKeys(l.block.soa);
    const view = new T(buffer, l.dataOffset, n * l.block.channels);

    for (let c = 0; c < keys.length; c++) {
      const src = l.block.soa[keys[c]];

      for (let j = 0; j < n; j++) {
        view[j * keys.length + c] = src[j];
      }
    }
  }

  return {
    buffer: buffer,
    count: n,
    valueType: code,
    blocks: layout.map(function mapName(l) { return l.block.name; }),
    transferable: [buffer]
  };
}

export function fieldFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, RT_HEADER_INTS);

  if (header[0] !== RT_MAGIC) {
    throw new Error("fieldFromTransferable: bad magic");
  }

  if (header[1] !== RT_VERSION) {
    throw new Error("fieldFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const blockCount = header[3];
  const code = header[4];
  const hasHierarchy = header[5] === 1;
  const T = _ctorForCode(code);
  const bpe = _bytesForCode(code);
  const opts = options || {};

  opts.ArrayType = T;

  const field = new RigidTransformFieldState(n, opts);
  let offset = RT_HEADER_BYTES;

  for (let i = 0; i < blockCount; i++) {
    offset = _align(offset, 4);

    const meta = new Int32Array(buffer, offset, 2);
    const kind = meta[0];
    const channels = meta[1];
    offset += 8;
    offset = _align(offset, bpe);

    const target = kind === 0
      ? field.local
      : (kind === 1 ? field.world : field.ensureMatrices());

    const keys = _soaChannelKeys(target);
    const view = new T(buffer, offset, n * channels);
    const stride = keys.length;

    for (let c = 0; c < stride; c++) {
      const dst = target[keys[c]];

      for (let j = 0; j < n; j++) {
        dst[j] = view[j * stride + c];
      }
    }

    offset += n * channels * bpe;
    offset = _align(offset, 8);
  }

  if (hasHierarchy && !field.hierarchy) {
    field.setHierarchy(null);
  }

  field.clearDirty();
  return field;
}

// ============================================================================
// 26. FIXED-STEP POSE STREAM / SCHEDULER / WORKER POOL
// ============================================================================
export function createFixedStepScheduler(hz, onStep, maxSteps) {
  const fixedDt = 1 / (hz > 0 ? hz : 60);
  const limit = maxSteps === undefined ? 8 : maxSteps;
  let acc = 0;
  let ticks = 0;

  return {
    fixedDt: fixedDt,
    step: function schedulerStep(dtMs) {
      let dt = safeNumber(dtMs, 0) * 0.001;

      if (!(dt > 0)) {
        return 0;
      }

      if (dt > fixedDt * limit) {
        dt = fixedDt * limit;
      }

      acc += dt;
      let steps = 0;

      while (acc >= fixedDt && steps < limit) {
        if (onStep) {
          onStep(fixedDt, ticks);
        }

        acc -= fixedDt;
        ticks++;
        steps++;
      }

      if (steps === limit) {
        acc = 0;
      }

      return steps;
    },
    reset: function schedulerReset() {
      acc = 0;
      ticks = 0;
    },
    get accumulator() { return acc; },
    get ticks() { return ticks; }
  };
}

export function createPoseStream(field, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 4096;
  const autoPropagate = options.autoPropagate === true;
  const autoCompose = options.autoCompose === true;

  const scheduler = createFixedStepScheduler(options.hz || 60, function poseFixedStep(dt) {
    field.time += dt;
    field.frame++;

    if (typeof generator === "function") {
      generator(field, dt, chunkSize);
    }

    if (autoPropagate) {
      field.propagate();
    }

    if (autoCompose) {
      field.compose();
    }

    field.emit("step", { dt: dt, time: field.time, frame: field.frame });
  }, options.maxSteps || 8);

  return {
    field: field,
    scheduler: scheduler,
    step: function poseStreamStep(dtMs) {
      scheduler.step(dtMs);
      return field;
    },
    reset: function poseStreamReset() {
      scheduler.reset();
      field.reset();
      return this;
    },
    get time() { return field.time; },
    get frame() { return field.frame; }
  };
}

export function createPoseWorkerPool(size) {
  return createPool(
    function poseWorkerFactory() {
      return { busy: false, id: Math.random().toString(36).slice(2), packet: null };
    },
    size || 4,
    function resetPoseWorker(w) {
      w.busy = false;
      w.packet = null;
    }
  );
}

export function createTransformPacketPool(capacity) {
  return createPool(
    function transformPacketFactory() {
      return { buffer: null, count: 0, valueType: VT_F32, blocks: null, transferable: null };
    },
    capacity || 8,
    function resetTransformPacket(p) {
      p.buffer = null;
      p.count = 0;
      p.blocks = null;
      p.transferable = null;
    }
  );
}

export async function runPoseFieldChunked(field, generator, options) {
  options = options || {};
  const n = field.count;
  const cs = options.chunkSize || DEVICE_BUDGET.chunkSize;
  const ye = options.yieldEvery || DEVICE_BUDGET.yieldEvery;
  const budget = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;
  const dt = safeNumber(options.dt, 1 / 60);

  field.time += dt;
  field.frame++;

  await _chunkedBudget(n, cs, ye, budget, function poseFieldChunk(start, end) {
    if (typeof generator === "function") {
      generator(field, dt, start, end);
    }
  });

  if (options.autoPropagate === true) {
    await field.propagateChunked(cs, ye, budget);
  }

  if (options.autoCompose === true) {
    await field.composeChunked(cs, ye, budget);
  }

  field.emit("step", { dt: dt, time: field.time, frame: field.frame });
  return field;
}

// ============================================================================
// 27. NAMESPACES
// ============================================================================
export const pools = {
  acquireTypedArray: acquireTypedArray,
  releaseTypedArray: releaseTypedArray,
  retypeArray: retypeArray,
  clearTypedPool: clearTypedPool,
  trimTypedPool: trimTypedPool,
  setByteBudget: setPoolByteBudget,
  getByteBudget: getPoolByteBudget,
  getBytes: getPoolBytes,
  createPool: createPool,
  createRange: createRange,
  releaseRange: releaseRange,
  releaseRanges: releaseRanges,
  Scratch: RigidScratch,
  acquireScratch: acquireRigidScratch,
  releaseScratch: releaseRigidScratch,
  stats: poolStats
};

export const soa = {
  createTRS: createTRSSOA,
  createMatrix4: createMatrix4SOA,
  createDualQuat: createDualQuatSOA,
  createMatrix3: createMatrix3SOA,
  createWorldPosition: createWorldPositionSOA,
  ensureCapacity: ensureSOACapacity,
  release: releaseSOA,
  migrate: migrateSOA,
  identityRange: trsIdentityRange,
  set: trsSet,
  copyRange: trsCopyRange
};

export const compose = {
  trsToMatrix4: soaComposeToMatrix4,
  matrix4ToTRS: soaDecomposeMatrix4ToTRS,
  trsToDualQuat: soaComposeToDualQuat,
  dualQuatToTRS: soaDecomposeDualQuatToTRS,
  matrix4ToDualQuat: soaMatrix4ToDualQuat,
  dualQuatToMatrix4: soaDualQuatToMatrix4,
  trsToMatrix4Chunked: soaComposeToMatrix4Chunked,
  matrix4ToTRSChunked: soaDecomposeMatrix4ToTRSChunked
};

export const operations = {
  trsLerp: soaTRSLerp,
  trsMultiply: soaTRSMultiply,
  trsInverse: soaTRSInverse,
  transformPoints: soaTransformPoints,
  matrix4Multiply: soaMatrix4Multiply,
  matrix4RigidInverse: soaMatrix4RigidInverse,
  normalMatrix: soaMatrix4ToNormalMatrix,
  dualQuatBlend: soaDualQuatBlend,
  dualQuatBlendChunked: soaDualQuatBlendChunked,
  skinPoints: soaDualQuatSkinPoints
};

export const hierarchy = {
  create: createHierarchy,
  buildOrder: buildHierarchyOrder,
  propagate: soaPropagateHierarchy,
  propagateChunked: soaPropagateHierarchyChunked
};

export const floatingOrigin = {
  create: createFloatingOrigin,
  set: setOrigin,
  setWorldPosition: setWorldPosition,
  getWorldPosition: getWorldPosition,
  toRelative: soaWorldToRelativeTRS,
  toWorld: soaRelativeTRSToWorld,
  recenter: recenterOrigin,
  shouldRecenter: shouldRecenter,
  toRelativeChunked: soaWorldToRelativeTRSChunked,
  dsRelativeF32: dsRelativeF32
};

export const procedural = {
  ORBITAL: POSE_ORBITAL,
  IK: POSE_IK,
  VEHICLE: POSE_VEHICLE,
  CHARACTER: POSE_CHARACTER,
  SCATTER: POSE_SCATTER,
  PATH: POSE_PATH,
  createOrbitalElements: createOrbitalElements,
  orbitalPose: soaOrbitalPose,
  orbitalPoseChunked: soaOrbitalPoseChunked,
  solveKepler: solveKepler,
  createIKChain: createIKChain,
  solveFABRIK: solveFABRIK,
  solveCCD: solveCCD,
  ikPose: soaIKChainPose,
  createVehicleRig: createVehicleRig,
  vehiclePose: soaVehiclePose,
  createCrowdField: createCrowdField,
  characterPose: soaCharacterPose,
  scatterPose: soaScatterPose,
  pathPose: soaPathPose
};

export const gpu = {
  flagUpload: flagTransformUpload,
  createMatrix4Attribute: createMatrix4Attribute,
  streamMatrix4: streamMatrix4SOA,
  streamInstanceMatrix: streamTRSToInstanceMatrix,
  streamTRSChannels: streamTRSChannels,
  createInterleaved: createInterleavedTransformBuffer,
  streamInterleaved: streamMatrix4ToInterleaved,
  bakeGeometry: bakeTransformsIntoGeometry
};

export const states = {
  Field: RigidTransformFieldState,
  create: createRigidTransformField,
  track: trackField,
  untrack: untrackField,
  clearTracked: clearTrackedFields,
  getTracked: getTrackedFields,
  migrateAll: migrateAllFields
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const transfer = {
  toTransferable: fieldToTransferable,
  fromTransferable: fieldFromTransferable,
  createPacketPool: createTransformPacketPool
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createPoseStream: createPoseStream,
  createPoseWorkerPool: createPoseWorkerPool,
  runChunked: runPoseFieldChunked
};

export const kernels = {
  qIdentity: qIdentity,
  qNormalize: qNormalize,
  qMul: qMul,
  qFromAxisAngle: qFromAxisAngle,
  qFromEulerYXZ: qFromEulerYXZ,
  qFromUnitVectors: qFromUnitVectors,
  qFromBasis: qFromBasis,
  qSlerp: qSlerp,
  qRotateVec3: qRotateVec3,
  m4Identity: m4Identity,
  m4Compose: m4Compose,
  m4Mul: m4Mul,
  m4Decompose: m4Decompose,
  m4RigidInverse: m4RigidInverse,
  m4TransformPoint: m4TransformPoint,
  m4TransformDirection: m4TransformDirection,
  dqFromTRS: dqFromTRS,
  dqToTRS: dqToTRS,
  dqNormalize: dqNormalize,
  dqMul: dqMul,
  dqTransformPoint: dqTransformPoint,
  twoSumInto: twoSumInto,
  twoDiffInto: twoDiffInto,
  dsAdd22Into: dsAdd22Into,
  dsSub22Into: dsSub22Into,
  dsSplitNumber: dsSplitNumber
};

export const math = {
  vec2: vec2,
  vec3: vec3,
  vec4: vec4,
  mat2: mat2,
  mat3: mat3,
  mat4: mat4,
  quat: quat,
  quat2: quat2,
  double: doubleMath,
  simplex: simplex,
  utils: utils,
  stability: stability,
  noiseFamily: noiseFamily,
  blueNoise: blueNoise,
  sampling: sampling,
  approximation: approx,
  rotation: rotation
};

export const core = {
  EventDispatcher: EventDispatcherClass,
  Layers: LayersClass,
  Timer: TimerClass,
  BufferAttribute: BufferAttributeClass,
  InstancedBufferAttribute: InstancedBufferAttributeClass,
  InterleavedBuffer: InterleavedBufferClass,
  InterleavedBufferAttribute: InterleavedBufferAttributeClass,
  InstancedInterleavedBuffer: InstancedInterleavedBufferClass,
  BufferGeometry: BufferGeometryClass
};

export const namespace = {
  pools: pools,
  soa: soa,
  compose: compose,
  operations: operations,
  hierarchy: hierarchy,
  floatingOrigin: floatingOrigin,
  procedural: procedural,
  gpu: gpu,
  states: states,
  precision: precision,
  transfer: transfer,
  animation: animation,
  kernels: kernels,
  math: math,
  core: core
};

// ============================================================================
// 28. FOUNDATION RE-EXPORTS
// ============================================================================
export {
  getPrecision,
  setPrecision,
  onPrecisionChange,
  getArrayType,
  yieldToMain,
  trackField,
  untrackField,
  clearTrackedFields,
  getTrackedFields,
  migrateAllFields
};

// ============================================================================
// 29. DEFAULT EXPORT
// ============================================================================
export default {
  VERSION,
  MAX_UNITS,
  StaticDrawUsage,
  DynamicDrawUsage,
  StreamDrawUsage,
  POSE_ORBITAL,
  POSE_IK,
  POSE_VEHICLE,
  POSE_CHARACTER,
  POSE_SCATTER,
  POSE_PATH,
  pools,
  soa,
  compose,
  operations,
  hierarchy,
  floatingOrigin,
  procedural,
  gpu,
  states,
  precision,
  transfer,
  animation,
  kernels,
  math,
  core,
  namespace,
  RigidScratch,
  RigidTransformFieldState,
  createRigidTransformField,
  createTRSSOA,
  createMatrix4SOA,
  createDualQuatSOA,
  createMatrix3SOA,
  createWorldPositionSOA,
  ensureSOACapacity,
  releaseSOA,
  migrateSOA,
  createFloatingOrigin,
  createHierarchy,
  createOrbitalElements,
  createIKChain,
  createVehicleRig,
  createCrowdField,
  createMatrix4Attribute,
  createInterleavedTransformBuffer,
  createFixedStepScheduler,
  createPoseStream,
  createPoseWorkerPool,
  createTransformPacketPool,
  runPoseFieldChunked,
  fieldToTransferable,
  fieldFromTransferable,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  yieldToMain
};

