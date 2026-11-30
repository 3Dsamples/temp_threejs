// file number : 059
// full path name : src/math/059_dual-numbers.js
// description : Complete forward-mode automatic differentiation via dual numbers —
//               scalar Dual (value + one ε), TriDual (value + full 3D gradient in ONE
//               pass: f(x,y,z) → f, ∂f/∂x, ∂f/∂y, ∂f/∂z simultaneously), HyperDual
//               (value + two first partials + mixed second partial → EXACT Hessians
//               in six evaluations for 3 variables), and MultiDual (bounded
//               N-dimensional gradient, capacity 16). Full operator sets for every
//               representation (+, −, ×, ÷, ⁿ, ^, negate, abs, min, max, reciprocal,
//               lerp, clamp) with analytic derivative propagation for sin, cos, tan,
//               asin, acos, atan, atan2, sinh, cosh, tanh, exp, exp2, log, log2, sqrt,
//               rsqrt, cbrt, pow, sigmoid, smoothstep and every remaining elementary.
//               Adds AD vector algebra (dot3Full, cross3, normalize3AD, length3AD,
//               distance3AD, reflect3AD), exact gradient / directional-derivative /
//               Jacobian / Hessian drivers, complete SOA batch layouts for 1M..10M
//               samples with chunked non-blocking variants for EVERY kernel,
//               MessageChannel / scheduler yielding, a 10M-unit byte-budgeted zero-GC
//               pool system (typed arrays, Dual / TriDual / HyperDual / MultiDual
//               objects, SOA channel sets, seed vectors), precision-aware
//               Float16 / Float32 / Float64 live migration, dirty-range three.js r185
//               BufferAttribute / InstancedBufferAttribute / BufferGeometry streaming,
//               zero-copy transferable worker packets, deterministic fixed-step AD
//               streams, and domain integrations: analytic procedural-noise gradients
//               (terrain normals from height fields with NO finite differences),
//               analytic SDF surface normals, IK Jacobian and correctly-derived
//               gradient-descent step, N-body potential gradient / acceleration /
//               acceleration Jacobian, and animation-curve velocity. All math is
//               dimensionless so the same primitive serves mm-scale UI easing and
//               Mpc-scale galaxy shading.
// best for : 3d graphics — exact terrain / heightfield normals without finite
//            differences, analytic SDF raymarching normals, IK Jacobians and
//            gradient-descent solvers, N-body acceleration and acceleration Jacobians
//            for implicit integrators, animation-curve velocity / tangents, PBR
//            roughness / anisotropy gradient fields, 1M..10M per-frame derivative
//            evaluation on Android 64-bit without freezing the main thread, and
//            seamless small-to-galactic-scale gradient streaming into three.js r185
//            instanced attributes.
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
import * as approx from "./math/054_approximation.js";
import * as special from "./math/055_special-functions.js";

import * as coreEvents from "./core/001_EventDispatcher.js";
import * as coreLayers from "./core/003_Layers.js";
import * as coreTimer from "./core/004_Timer.js";
import * as coreBufferAttribute from "./core/011_BufferAttribute.js";
import * as coreInstancedAttribute from "./core/012_InstancedBufferAttribute.js";
import * as coreGeometry from "./core/014_BufferGeometry.js";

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
// 0. CONSTANTS AND MODULE SCRATCH (init-time only)
// ============================================================================
const PI = Math.PI;
const TAU = PI * 2;
const HALF_PI = PI * 0.5;
const LN2 = Math.LN2;
const LOG2E = 1 / LN2;

const EPSILON = 1e-12;
const DEFAULT_FD_EPS = 1e-5;
const DEFAULT_FIELD_EPS = 1e-4;
const MULTI_DUAL_CAPACITY = 16;

const MAX_UNITS = 10000000;
const CHUNK_SIZE = 32768;
const HEAVY_CHUNK_SIZE = 4096;
const CHUNK_YIELD_EVERY = 4;
const BUDGET_MS = 6;

const AD_MAGIC = 0x4455414c; // "DUAL"
const AD_VERSION = 1;
const AD_HEADER_INTS = 12;
const AD_HEADER_BYTES = AD_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const StaticDrawUsage = 35044;
export const DynamicDrawUsage = 35048;
export const StreamDrawUsage = 35040;

export const AD_DUAL = 0;
export const AD_TRI_DUAL = 1;
export const AD_HYPER_DUAL = 2;
export const AD_MULTI_DUAL = 3;

// Shared numeric-difference scratch (single-threaded, never held across calls).
const _hA = new Float64Array(3);
const _hB = new Float64Array(3);
const _hC = new Float64Array(3);
const _hJ = new Float64Array(9);
const _hSeed = new Float64Array(MULTI_DUAL_CAPACITY);
const _hOut = new Float64Array(12);

// ============================================================================
// 1. FOUNDATION HELPERS
// ============================================================================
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

function signOf(v) {
  return v > 0 ? 1 : (v < 0 ? -1 : 0);
}

let _channel = null;
let _channelQueue = [];
let _channelPending = false;

function _flushChannel() {
  _channelPending = false;
  const q = _channelQueue;
  _channelQueue = [];

  for (let i = 0; i < q.length; i++) {
    q[i]();
  }
}

function _yieldFrame() {
  if (G.scheduler && typeof G.scheduler.yield === "function") {
    return G.scheduler.yield();
  }

  if (G.scheduler && typeof G.scheduler.postTask === "function") {
    return G.scheduler.postTask(function emptyTask() {}, { priority: "background" });
  }

  if (typeof G.MessageChannel === "function") {
    if (!_channel) {
      _channel = new G.MessageChannel();
      _channel.port1.onmessage = _flushChannel;
    }

    return new Promise(function channelYield(resolve) {
      _channelQueue.push(resolve);

      if (!_channelPending) {
        _channelPending = true;
        _channel.port2.postMessage(0);
      }
    });
  }

  return new Promise(function timeoutYield(resolve) {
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
    heavyChunkSize: low ? 1024 : HEAVY_CHUNK_SIZE,
    budgetMs: low ? 3 : BUDGET_MS,
    yieldEvery: CHUNK_YIELD_EVERY,
    poolByteBudget: low ? 128 * 1024 * 1024 : 512 * 1024 * 1024
  };
}

const DEVICE_BUDGET = detectBudget();

async function chunked(count, chunkSize, yieldEvery, perChunk) {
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

async function chunkedBudget(count, chunkSize, yieldEvery, budgetMs, perChunk) {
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

// ============================================================================
// 2. PRECISION MANAGEMENT
// ============================================================================
let _currentPrecision = "f32";
const _precisionListeners = [];
const _trackedADStates = [];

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
      console.error("[059_dual-numbers] precision listener failed", error);
    }
  }

  migrateAllADStates(precision);
  DualScratch.resetWarmPool();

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
// 3. 10M-UNIT ZERO-GC POOL SYSTEM
// ============================================================================
let _poolByteBudget = DEVICE_BUDGET.poolByteBudget;
let _poolBytes = 0;

const POOL_MAX_PER_KEY = 6;
const _typedPool = new Map();
const _dualPool = [];
const _triPool = [];
const _hyperPool = [];
const _multiPool = [];
const _seedPool = [];
const _rangePool = [];

const DUAL_POOL_MAX = 4096;
const TRI_POOL_MAX = 2048;
const HYPER_POOL_MAX = 1024;
const MULTI_POOL_MAX = 512;
const SEED_POOL_MAX = 256;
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

function acquireTypedArray(Ctor, length) {
  const n = Math.max(0, length | 0);

  if (n === 0) {
    return new Ctor(0);
  }

  const key = Ctor.name + "|" + n;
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

  const key = arr.constructor.name + "|" + arr.length;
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
    dual: _dualPool.length,
    tri: _triPool.length,
    hyper: _hyperPool.length,
    multi: _multiPool.length,
    seeds: _seedPool.length,
    ranges: _rangePool.length
  };
}

// ============================================================================
// 4. SCALAR DUAL (value + one ε, ε² = 0)
// ============================================================================
export class Dual {
  constructor(value, deriv) {
    this.v = safeNumber(value, 0);
    this.d = safeNumber(deriv, 0);
  }

  static constant(value) {
    return new Dual(value, 0);
  }

  static variable(value) {
    return new Dual(value, 1);
  }

  static zero() {
    return new Dual(0, 0);
  }

  static one() {
    return new Dual(1, 0);
  }

  static acquire(value, deriv) {
    if (_dualPool.length > 0) {
      const d = _dualPool.pop();
      d.v = safeNumber(value, 0);
      d.d = safeNumber(deriv, 0);
      return d;
    }

    return new Dual(value, deriv);
  }

  static release(d) {
    if (d && _dualPool.length < DUAL_POOL_MAX) {
      d.v = 0;
      d.d = 0;
      _dualPool.push(d);
    }
  }

  clone() {
    return new Dual(this.v, this.d);
  }

  copy(src) {
    this.v = src.v;
    this.d = src.d;
    return this;
  }

  set(value, deriv) {
    this.v = safeNumber(value, 0);
    this.d = safeNumber(deriv, 0);
    return this;
  }

  add(b) {
    return new Dual(this.v + b.v, this.d + b.d);
  }

  sub(b) {
    return new Dual(this.v - b.v, this.d - b.d);
  }

  mul(b) {
    return new Dual(this.v * b.v, this.v * b.d + this.d * b.v);
  }

  div(b) {
    const inv = 1 / b.v;
    return new Dual(this.v * inv, (this.d * b.v - this.v * b.d) * inv * inv);
  }

  scale(s) {
    return new Dual(this.v * s, this.d * s);
  }

  pow(n) {
    const e = safeNumber(n, 1);
    const v = Math.pow(this.v, e);
    return new Dual(v, e * Math.pow(this.v, e - 1) * this.d);
  }

  powDual(b) {
    const v = Math.pow(this.v, b.v);
    const d = v * (b.d * Math.log(Math.max(EPSILON, this.v)) + (b.v * this.d) / this.v);
    return new Dual(v, d);
  }

  addAssign(b) {
    this.v += b.v;
    this.d += b.d;
    return this;
  }

  subAssign(b) {
    this.v -= b.v;
    this.d -= b.d;
    return this;
  }

  mulAssign(b) {
    const v = this.v;
    this.d = v * b.d + this.d * b.v;
    this.v = v * b.v;
    return this;
  }

  divAssign(b) {
    const v = this.v;
    const inv = 1 / b.v;
    this.d = (this.d * b.v - v * b.d) * inv * inv;
    this.v = v * inv;
    return this;
  }

  scaleAssign(s) {
    this.v *= s;
    this.d *= s;
    return this;
  }

  powAssign(n) {
    const e = safeNumber(n, 1);
    const dv = e * Math.pow(this.v, e - 1) * this.d;
    this.v = Math.pow(this.v, e);
    this.d = dv;
    return this;
  }

  negate() {
    return new Dual(-this.v, -this.d);
  }

  reciprocal() {
    const inv = 1 / this.v;
    return new Dual(inv, -this.d * inv * inv);
  }

  abs() {
    return new Dual(Math.abs(this.v), signOf(this.v) * this.d);
  }

  min(b) {
    return this.v <= b.v ? this.clone() : b.clone();
  }

  max(b) {
    return this.v >= b.v ? this.clone() : b.clone();
  }

  sin() {
    return new Dual(Math.sin(this.v), Math.cos(this.v) * this.d);
  }

  cos() {
    return new Dual(Math.cos(this.v), -Math.sin(this.v) * this.d);
  }

  tan() {
    const t = Math.tan(this.v);
    return new Dual(t, (1 + t * t) * this.d);
  }

  asin() {
    return new Dual(Math.asin(clamp11(this.v)), this.d / Math.sqrt(Math.max(EPSILON, 1 - this.v * this.v)));
  }

  acos() {
    return new Dual(Math.acos(clamp11(this.v)), -this.d / Math.sqrt(Math.max(EPSILON, 1 - this.v * this.v)));
  }

  atan() {
    return new Dual(Math.atan(this.v), this.d / (1 + this.v * this.v));
  }

  exp() {
    const e = Math.exp(this.v);
    return new Dual(e, e * this.d);
  }

  log() {
    return new Dual(Math.log(this.v), this.d / this.v);
  }

  sqrt() {
    const s = Math.sqrt(Math.max(0, this.v));
    return new Dual(s, this.d / (2 * (s > EPSILON ? s : EPSILON)));
  }

  sinh() {
    return new Dual(Math.sinh(this.v), Math.cosh(this.v) * this.d);
  }

  cosh() {
    return new Dual(Math.cosh(this.v), Math.sinh(this.v) * this.d);
  }

  tanh() {
    const t = Math.tanh(this.v);
    return new Dual(t, (1 - t * t) * this.d);
  }

  toString() {
    return this.v + " + " + this.d + "ε";
  }

  valueOf() {
    return this.v;
  }
}

// ---- zero-GC scalar dual kernels (write into caller-owned Dual) -------------
export function dualSet(out, v, d) {
  out.v = v;
  out.d = d;
  return out;
}

export function dualAdd(out, a, b) {
  out.v = a.v + b.v;
  out.d = a.d + b.d;
  return out;
}

export function dualSub(out, a, b) {
  out.v = a.v - b.v;
  out.d = a.d - b.d;
  return out;
}

export function dualMul(out, a, b) {
  out.d = a.v * b.d + a.d * b.v;
  out.v = a.v * b.v;
  return out;
}

export function dualDiv(out, a, b) {
  const inv = 1 / b.v;
  const d = (a.d * b.v - a.v * b.d) * inv * inv;
  out.v = a.v * inv;
  out.d = d;
  return out;
}

export function dualScale(out, a, s) {
  out.v = a.v * s;
  out.d = a.d * s;
  return out;
}

export function dualPow(out, a, n) {
  const dv = n * Math.pow(a.v, n - 1) * a.d;
  out.v = Math.pow(a.v, n);
  out.d = dv;
  return out;
}

export function dualNegate(out, a) {
  out.v = -a.v;
  out.d = -a.d;
  return out;
}

export function dualAbs(out, a) {
  out.v = Math.abs(a.v);
  out.d = signOf(a.v) * a.d;
  return out;
}

export function dualReciprocal(out, a) {
  const inv = 1 / a.v;
  out.v = inv;
  out.d = -a.d * inv * inv;
  return out;
}

export function dualMin(out, a, b) {
  out.v = a.v <= b.v ? a.v : b.v;
  out.d = a.v <= b.v ? a.d : b.d;
  return out;
}

export function dualMax(out, a, b) {
  out.v = a.v >= b.v ? a.v : b.v;
  out.d = a.v >= b.v ? a.d : b.d;
  return out;
}

export function dualLerp(out, a, b, t) {
  out.v = a.v + (b.v - a.v) * t;
  out.d = a.d + (b.d - a.d) * t;
  return out;
}

export function dualSin(out, a) {
  const d = Math.cos(a.v) * a.d;
  out.v = Math.sin(a.v);
  out.d = d;
  return out;
}

export function dualCos(out, a) {
  const d = -Math.sin(a.v) * a.d;
  out.v = Math.cos(a.v);
  out.d = d;
  return out;
}

export function dualTan(out, a) {
  const t = Math.tan(a.v);
  out.v = t;
  out.d = (1 + t * t) * a.d;
  return out;
}

export function dualAsin(out, a) {
  const d = a.d / Math.sqrt(Math.max(EPSILON, 1 - a.v * a.v));
  out.v = Math.asin(clamp11(a.v));
  out.d = d;
  return out;
}

export function dualAcos(out, a) {
  const d = -a.d / Math.sqrt(Math.max(EPSILON, 1 - a.v * a.v));
  out.v = Math.acos(clamp11(a.v));
  out.d = d;
  return out;
}

export function dualAtan(out, a) {
  const d = a.d / (1 + a.v * a.v);
  out.v = Math.atan(a.v);
  out.d = d;
  return out;
}

export function dualAtan2(out, y, x) {
  const denom = x.v * x.v + y.v * y.v;
  const inv = denom > EPSILON ? 1 / denom : 0;
  out.v = Math.atan2(y.v, x.v);
  out.d = (x.v * y.d - y.v * x.d) * inv;
  return out;
}

export function dualExp(out, a) {
  const e = Math.exp(a.v);
  out.v = e;
  out.d = e * a.d;
  return out;
}

export function dualExp2(out, a) {
  const e = Math.pow(2, a.v);
  out.v = e;
  out.d = e * LN2 * a.d;
  return out;
}

export function dualLog(out, a) {
  const d = a.d / a.v;
  out.v = Math.log(a.v);
  out.d = d;
  return out;
}

export function dualLog2(out, a) {
  const d = (a.d / a.v) * LOG2E;
  out.v = Math.log(a.v) * LOG2E;
  out.d = d;
  return out;
}

export function dualSqrt(out, a) {
  const s = Math.sqrt(Math.max(0, a.v));
  out.v = s;
  out.d = a.d / (2 * (s > EPSILON ? s : EPSILON));
  return out;
}

export function dualRsqrt(out, a) {
  const s = Math.sqrt(Math.max(EPSILON, a.v));
  out.v = 1 / s;
  out.d = -0.5 * a.d / (s * s * s);
  return out;
}

export function dualCbrt(out, a) {
  const c = Math.cbrt(a.v);
  out.v = c;
  out.d = a.d / (3 * (c * c > EPSILON ? c * c : EPSILON));
  return out;
}

export function dualSinh(out, a) {
  const d = Math.cosh(a.v) * a.d;
  out.v = Math.sinh(a.v);
  out.d = d;
  return out;
}

export function dualCosh(out, a) {
  const d = Math.sinh(a.v) * a.d;
  out.v = Math.cosh(a.v);
  out.d = d;
  return out;
}

export function dualTanh(out, a) {
  const t = Math.tanh(a.v);
  out.v = t;
  out.d = (1 - t * t) * a.d;
  return out;
}

export function dualSigmoid(out, a) {
  const s = 1 / (1 + Math.exp(-a.v));
  out.v = s;
  out.d = s * (1 - s) * a.d;
  return out;
}

export function dualSmoothstep(out, a) {
  const t = clamp01(a.v);
  const inside = a.v > 0 && a.v < 1;
  out.v = t * t * (3 - 2 * t);
  out.d = inside ? 6 * t * (1 - t) * a.d : 0;
  return out;
}

export function dualClamp(out, a, lo, hi) {
  if (a.v < lo) {
    out.v = lo;
    out.d = 0;
  } else if (a.v > hi) {
    out.v = hi;
    out.d = 0;
  } else {
    out.v = a.v;
    out.d = a.d;
  }

  return out;
}

// ============================================================================
// 5. TRI-DUAL (value + full 3D gradient in ONE pass)
// ============================================================================
export class TriDual {
  constructor(v, dx, dy, dz) {
    this.v = safeNumber(v, 0);
    this.dx = safeNumber(dx, 0);
    this.dy = safeNumber(dy, 0);
    this.dz = safeNumber(dz, 0);
  }

  static constant(v) {
    return new TriDual(v, 0, 0, 0);
  }

  static seedX(v) {
    return new TriDual(v, 1, 0, 0);
  }

  static seedY(v) {
    return new TriDual(v, 0, 1, 0);
  }

  static seedZ(v) {
    return new TriDual(v, 0, 0, 1);
  }

  static acquire(v, dx, dy, dz) {
    if (_triPool.length > 0) {
      const t = _triPool.pop();
      t.v = safeNumber(v, 0);
      t.dx = safeNumber(dx, 0);
      t.dy = safeNumber(dy, 0);
      t.dz = safeNumber(dz, 0);
      return t;
    }

    return new TriDual(v, dx, dy, dz);
  }

  static release(t) {
    if (t && _triPool.length < TRI_POOL_MAX) {
      t.v = 0; t.dx = 0; t.dy = 0; t.dz = 0;
      _triPool.push(t);
    }
  }

  clone() {
    return new TriDual(this.v, this.dx, this.dy, this.dz);
  }

  copy(s) {
    this.v = s.v;
    this.dx = s.dx;
    this.dy = s.dy;
    this.dz = s.dz;
    return this;
  }

  set(v, dx, dy, dz) {
    this.v = safeNumber(v, 0);
    this.dx = safeNumber(dx, 0);
    this.dy = safeNumber(dy, 0);
    this.dz = safeNumber(dz, 0);
    return this;
  }

  gradient(out3) {
    out3[0] = this.dx;
    out3[1] = this.dy;
    out3[2] = this.dz;
    return out3;
  }

  add(b) {
    return new TriDual(this.v + b.v, this.dx + b.dx, this.dy + b.dy, this.dz + b.dz);
  }

  sub(b) {
    return new TriDual(this.v - b.v, this.dx - b.dx, this.dy - b.dy, this.dz - b.dz);
  }

  mul(b) {
    const a = this.v;
    const c = b.v;
    return new TriDual(a * c, a * b.dx + this.dx * c, a * b.dy + this.dy * c, a * b.dz + this.dz * c);
  }

  div(b) {
    const inv = 1 / b.v;
    const inv2 = inv * inv;
    return new TriDual(
      this.v * inv,
      (this.dx * b.v - this.v * b.dx) * inv2,
      (this.dy * b.v - this.v * b.dy) * inv2,
      (this.dz * b.v - this.v * b.dz) * inv2
    );
  }

  scale(s) {
    return new TriDual(this.v * s, this.dx * s, this.dy * s, this.dz * s);
  }

  pow(n) {
    const f = n * Math.pow(this.v, n - 1);
    return new TriDual(Math.pow(this.v, n), f * this.dx, f * this.dy, f * this.dz);
  }

  negate() {
    return new TriDual(-this.v, -this.dx, -this.dy, -this.dz);
  }

  abs() {
    const s = signOf(this.v);
    return new TriDual(Math.abs(this.v), s * this.dx, s * this.dy, s * this.dz);
  }

  sin() {
    const f = Math.cos(this.v);
    return new TriDual(Math.sin(this.v), f * this.dx, f * this.dy, f * this.dz);
  }

  cos() {
    const f = -Math.sin(this.v);
    return new TriDual(Math.cos(this.v), f * this.dx, f * this.dy, f * this.dz);
  }

  exp() {
    const e = Math.exp(this.v);
    return new TriDual(e, e * this.dx, e * this.dy, e * this.dz);
  }

  log() {
    const f = 1 / this.v;
    return new TriDual(Math.log(this.v), f * this.dx, f * this.dy, f * this.dz);
  }

  sqrt() {
    const s = Math.sqrt(Math.max(0, this.v));
    const f = 1 / (2 * (s > EPSILON ? s : EPSILON));
    return new TriDual(s, f * this.dx, f * this.dy, f * this.dz);
  }

  tanh() {
    const t = Math.tanh(this.v);
    const f = 1 - t * t;
    return new TriDual(t, f * this.dx, f * this.dy, f * this.dz);
  }

  toString() {
    return this.v + " + [" + this.dx + ", " + this.dy + ", " + this.dz + "]·ε";
  }

  valueOf() {
    return this.v;
  }
}

const _triA = new TriDual(0, 0, 0, 0);
const _triB = new TriDual(0, 0, 0, 0);
const _triC = new TriDual(0, 0, 0, 0);

export function triSet(out, v, dx, dy, dz) {
  out.v = v;
  out.dx = dx;
  out.dy = dy;
  out.dz = dz;
  return out;
}

export function triAdd(out, a, b) {
  out.v = a.v + b.v;
  out.dx = a.dx + b.dx;
  out.dy = a.dy + b.dy;
  out.dz = a.dz + b.dz;
  return out;
}

export function triSub(out, a, b) {
  out.v = a.v - b.v;
  out.dx = a.dx - b.dx;
  out.dy = a.dy - b.dy;
  out.dz = a.dz - b.dz;
  return out;
}

export function triMul(out, a, b) {
  const av = a.v;
  const bv = b.v;
  out.dx = av * b.dx + a.dx * bv;
  out.dy = av * b.dy + a.dy * bv;
  out.dz = av * b.dz + a.dz * bv;
  out.v = av * bv;
  return out;
}

export function triDiv(out, a, b) {
  const inv = 1 / b.v;
  const inv2 = inv * inv;
  const dx = (a.dx * b.v - a.v * b.dx) * inv2;
  const dy = (a.dy * b.v - a.v * b.dy) * inv2;
  const dz = (a.dz * b.v - a.v * b.dz) * inv2;
  out.v = a.v * inv;
  out.dx = dx;
  out.dy = dy;
  out.dz = dz;
  return out;
}

export function triScale(out, a, s) {
  out.v = a.v * s;
  out.dx = a.dx * s;
  out.dy = a.dy * s;
  out.dz = a.dz * s;
  return out;
}

export function triScaleAndAdd(out, a, s, b) {
  out.v = a.v * s + b.v;
  out.dx = a.dx * s + b.dx;
  out.dy = a.dy * s + b.dy;
  out.dz = a.dz * s + b.dz;
  return out;
}

export function triPow(out, a, n) {
  const f = n * Math.pow(a.v, n - 1);
  out.v = Math.pow(a.v, n);
  out.dx = f * a.dx;
  out.dy = f * a.dy;
  out.dz = f * a.dz;
  return out;
}

export function triNegate(out, a) {
  out.v = -a.v;
  out.dx = -a.dx;
  out.dy = -a.dy;
  out.dz = -a.dz;
  return out;
}

export function triAbs(out, a) {
  const s = signOf(a.v);
  out.v = Math.abs(a.v);
  out.dx = s * a.dx;
  out.dy = s * a.dy;
  out.dz = s * a.dz;
  return out;
}

export function triMin(out, a, b) {
  const takeA = a.v <= b.v;
  out.v = takeA ? a.v : b.v;
  out.dx = takeA ? a.dx : b.dx;
  out.dy = takeA ? a.dy : b.dy;
  out.dz = takeA ? a.dz : b.dz;
  return out;
}

export function triMax(out, a, b) {
  const takeA = a.v >= b.v;
  out.v = takeA ? a.v : b.v;
  out.dx = takeA ? a.dx : b.dx;
  out.dy = takeA ? a.dy : b.dy;
  out.dz = takeA ? a.dz : b.dz;
  return out;
}

export function triLerp(out, a, b, t) {
  out.v = a.v + (b.v - a.v) * t;
  out.dx = a.dx + (b.dx - a.dx) * t;
  out.dy = a.dy + (b.dy - a.dy) * t;
  out.dz = a.dz + (b.dz - a.dz) * t;
  return out;
}

function _triApply(out, a, value, fprime) {
  out.v = value;
  out.dx = fprime * a.dx;
  out.dy = fprime * a.dy;
  out.dz = fprime * a.dz;
  return out;
}

export function triSin(out, a) {
  return _triApply(out, a, Math.sin(a.v), Math.cos(a.v));
}

export function triCos(out, a) {
  return _triApply(out, a, Math.cos(a.v), -Math.sin(a.v));
}

export function triTan(out, a) {
  const t = Math.tan(a.v);
  return _triApply(out, a, t, 1 + t * t);
}

export function triAsin(out, a) {
  return _triApply(out, a, Math.asin(clamp11(a.v)), 1 / Math.sqrt(Math.max(EPSILON, 1 - a.v * a.v)));
}

export function triAcos(out, a) {
  return _triApply(out, a, Math.acos(clamp11(a.v)), -1 / Math.sqrt(Math.max(EPSILON, 1 - a.v * a.v)));
}

export function triAtan(out, a) {
  return _triApply(out, a, Math.atan(a.v), 1 / (1 + a.v * a.v));
}

export function triAtan2(out, y, x) {
  const denom = x.v * x.v + y.v * y.v;
  const inv = denom > EPSILON ? 1 / denom : 0;
  out.v = Math.atan2(y.v, x.v);
  out.dx = (x.v * y.dx - y.v * x.dx) * inv;
  out.dy = (x.v * y.dy - y.v * x.dy) * inv;
  out.dz = (x.v * y.dz - y.v * x.dz) * inv;
  return out;
}

export function triExp(out, a) {
  const e = Math.exp(a.v);
  return _triApply(out, a, e, e);
}

export function triLog(out, a) {
  return _triApply(out, a, Math.log(a.v), 1 / a.v);
}

export function triSqrt(out, a) {
  const s = Math.sqrt(Math.max(0, a.v));
  return _triApply(out, a, s, 1 / (2 * (s > EPSILON ? s : EPSILON)));
}

export function triRsqrt(out, a) {
  const s = Math.sqrt(Math.max(EPSILON, a.v));
  return _triApply(out, a, 1 / s, -0.5 / (s * s * s));
}

export function triSinh(out, a) {
  return _triApply(out, a, Math.sinh(a.v), Math.cosh(a.v));
}

export function triCosh(out, a) {
  return _triApply(out, a, Math.cosh(a.v), Math.sinh(a.v));
}

export function triTanh(out, a) {
  const t = Math.tanh(a.v);
  return _triApply(out, a, t, 1 - t * t);
}

export function triSigmoid(out, a) {
  const s = 1 / (1 + Math.exp(-a.v));
  return _triApply(out, a, s, s * (1 - s));
}

export function triSmoothstep(out, a) {
  const t = clamp01(a.v);
  const f = (a.v > 0 && a.v < 1) ? 6 * t * (1 - t) : 0;
  return _triApply(out, a, t * t * (3 - 2 * t), f);
}

// ============================================================================
// 6. AD VECTOR ALGEBRA (all three components always written)
// ============================================================================
export function dot3Full(out, ax, ay, az, bx, by, bz) {
  triMul(_triA, ax, bx);
  triMul(_triB, ay, by);
  triMul(_triC, az, bz);
  out.v = _triA.v + _triB.v + _triC.v;
  out.dx = _triA.dx + _triB.dx + _triC.dx;
  out.dy = _triA.dy + _triB.dy + _triC.dy;
  out.dz = _triA.dz + _triB.dz + _triC.dz;
  return out;
}

export function cross3(out3, ax, ay, az, bx, by, bz) {
  out3[0] = ay * bz - az * by;
  out3[1] = az * bx - ax * bz;
  out3[2] = ax * by - ay * bx;
  return out3;
}

export function cross3AD(out12, ax, ay, az, bx, by, bz) {
  triMul(_triA, ay, bz);
  triMul(_triB, az, by);
  triSub(_triC, _triA, _triB);
  out12[0] = _triC.v; out12[1] = _triC.dx; out12[2] = _triC.dy; out12[3] = _triC.dz;

  triMul(_triA, az, bx);
  triMul(_triB, ax, bz);
  triSub(_triC, _triA, _triB);
  out12[4] = _triC.v; out12[5] = _triC.dx; out12[6] = _triC.dy; out12[7] = _triC.dz;

  triMul(_triA, ax, by);
  triMul(_triB, ay, bx);
  triSub(_triC, _triA, _triB);
  out12[8] = _triC.v; out12[9] = _triC.dx; out12[10] = _triC.dy; out12[11] = _triC.dz;

  return out12;
}

export function length3AD(out, x, y, z) {
  const l = Math.sqrt(x * x + y * y + z * z);
  const inv = l > EPSILON ? 1 / l : 0;
  out.v = l;
  out.dx = x * inv;
  out.dy = y * inv;
  out.dz = z * inv;
  return out;
}

export function distance3AD(out, ax, ay, az, bx, by, bz) {
  return length3AD(out, bx - ax, by - ay, bz - az);
}

export function normalize3AD(out12, x, y, z) {
  const l2 = x * x + y * y + z * z;
  const l = Math.sqrt(l2);

  if (l < EPSILON) {
    out12[0] = 0; out12[1] = 0; out12[2] = 0; out12[3] = 0;
    out12[4] = 1; out12[5] = 0; out12[6] = 0; out12[7] = 0;
    out12[8] = 0; out12[9] = 0; out12[10] = 0; out12[11] = 0;
    return out12;
  }

  const inv = 1 / l;
  const nx = x * inv;
  const ny = y * inv;
  const nz = z * inv;

  out12[0] = nx;
  out12[1] = (1 - nx * nx) * inv;
  out12[2] = -nx * ny * inv;
  out12[3] = -nx * nz * inv;

  out12[4] = ny;
  out12[5] = -ny * nx * inv;
  out12[6] = (1 - ny * ny) * inv;
  out12[7] = -ny * nz * inv;

  out12[8] = nz;
  out12[9] = -nz * nx * inv;
  out12[10] = -nz * ny * inv;
  out12[11] = (1 - nz * nz) * inv;

  return out12;
}

export function reflect3AD(out12, ix, iy, iz, nx, ny, nz) {
  const d = 2 * (ix * nx + iy * ny + iz * nz);

  out12[0] = ix - d * nx;
  out12[1] = 1 - 2 * nx * nx;
  out12[2] = -2 * nx * ny;
  out12[3] = -2 * nx * nz;

  out12[4] = iy - d * ny;
  out12[5] = -2 * ny * nx;
  out12[6] = 1 - 2 * ny * ny;
  out12[7] = -2 * ny * nz;

  out12[8] = iz - d * nz;
  out12[9] = -2 * nz * nx;
  out12[10] = -2 * nz * ny;
  out12[11] = 1 - 2 * nz * nz;

  return out12;
}

// ============================================================================
// 7. HYPER-DUAL (value + ∂x + ∂y + ∂²xy — EXACT Hessians)
// ============================================================================
export class HyperDual {
  constructor(v, d1, d2, d12) {
    this.v = safeNumber(v, 0);
    this.d1 = safeNumber(d1, 0);
    this.d2 = safeNumber(d2, 0);
    this.d12 = safeNumber(d12, 0);
  }

  static constant(v) {
    return new HyperDual(v, 0, 0, 0);
  }

  static seed1(v) {
    return new HyperDual(v, 1, 0, 0);
  }

  static seed2(v) {
    return new HyperDual(v, 0, 1, 0);
  }

  static seedBoth(v) {
    return new HyperDual(v, 1, 1, 0);
  }

  static acquire(v, d1, d2, d12) {
    if (_hyperPool.length > 0) {
      const h = _hyperPool.pop();
      h.v = safeNumber(v, 0);
      h.d1 = safeNumber(d1, 0);
      h.d2 = safeNumber(d2, 0);
      h.d12 = safeNumber(d12, 0);
      return h;
    }

    return new HyperDual(v, d1, d2, d12);
  }

  static release(h) {
    if (h && _hyperPool.length < HYPER_POOL_MAX) {
      h.v = 0; h.d1 = 0; h.d2 = 0; h.d12 = 0;
      _hyperPool.push(h);
    }
  }

  clone() {
    return new HyperDual(this.v, this.d1, this.d2, this.d12);
  }

  copy(s) {
    this.v = s.v;
    this.d1 = s.d1;
    this.d2 = s.d2;
    this.d12 = s.d12;
    return this;
  }

  set(v, d1, d2, d12) {
    this.v = safeNumber(v, 0);
    this.d1 = safeNumber(d1, 0);
    this.d2 = safeNumber(d2, 0);
    this.d12 = safeNumber(d12, 0);
    return this;
  }

  add(b) {
    return new HyperDual(this.v + b.v, this.d1 + b.d1, this.d2 + b.d2, this.d12 + b.d12);
  }

  sub(b) {
    return new HyperDual(this.v - b.v, this.d1 - b.d1, this.d2 - b.d2, this.d12 - b.d12);
  }

  mul(b) {
    return new HyperDual(
      this.v * b.v,
      this.d1 * b.v + this.v * b.d1,
      this.d2 * b.v + this.v * b.d2,
      this.d12 * b.v + this.d1 * b.d2 + this.d2 * b.d1 + this.v * b.d12
    );
  }

  div(b) {
    const inv = 1 / b.v;
    const v = this.v * inv;
    const d1 = (this.d1 - v * b.d1) * inv;
    const d2 = (this.d2 - v * b.d2) * inv;
    const d12 = (this.d12 - d1 * b.d2 - d2 * b.d1 - v * b.d12) * inv;
    return new HyperDual(v, d1, d2, d12);
  }

  scale(s) {
    return new HyperDual(this.v * s, this.d1 * s, this.d2 * s, this.d12 * s);
  }

  pow(n) {
    const v = Math.pow(this.v, n);
    const f = n * Math.pow(this.v, n - 1);
    const ff = n * (n - 1) * Math.pow(this.v, n - 2);
    return new HyperDual(v, f * this.d1, f * this.d2, f * this.d12 + ff * this.d1 * this.d2);
  }

  negate() {
    return new HyperDual(-this.v, -this.d1, -this.d2, -this.d12);
  }

  sin() {
    const s = Math.sin(this.v);
    const c = Math.cos(this.v);
    return new HyperDual(s, c * this.d1, c * this.d2, c * this.d12 - s * this.d1 * this.d2);
  }

  cos() {
    const s = Math.sin(this.v);
    const c = Math.cos(this.v);
    return new HyperDual(c, -s * this.d1, -s * this.d2, -s * this.d12 - c * this.d1 * this.d2);
  }

  exp() {
    const e = Math.exp(this.v);
    return new HyperDual(e, e * this.d1, e * this.d2, e * (this.d12 + this.d1 * this.d2));
  }

  log() {
    const inv = 1 / this.v;
    return new HyperDual(Math.log(this.v), this.d1 * inv, this.d2 * inv, this.d12 * inv - this.d1 * this.d2 * inv * inv);
  }

  sqrt() {
    const s = Math.sqrt(Math.max(EPSILON, this.v));
    const f = 1 / (2 * s);
    const ff = -1 / (4 * s * s * s);
    return new HyperDual(s, f * this.d1, f * this.d2, f * this.d12 + ff * this.d1 * this.d2);
  }

  toString() {
    return this.v + " + " + this.d1 + "ε1 + " + this.d2 + "ε2 + " + this.d12 + "ε1ε2";
  }

  valueOf() {
    return this.v;
  }
}

const _hyperA = new HyperDual(0, 0, 0, 0);
const _hyperB = new HyperDual(0, 0, 0, 0);

export function hyperSet(out, v, d1, d2, d12) {
  out.v = v;
  out.d1 = d1;
  out.d2 = d2;
  out.d12 = d12;
  return out;
}

export function hyperAdd(out, a, b) {
  out.v = a.v + b.v;
  out.d1 = a.d1 + b.d1;
  out.d2 = a.d2 + b.d2;
  out.d12 = a.d12 + b.d12;
  return out;
}

export function hyperSub(out, a, b) {
  out.v = a.v - b.v;
  out.d1 = a.d1 - b.d1;
  out.d2 = a.d2 - b.d2;
  out.d12 = a.d12 - b.d12;
  return out;
}

export function hyperMul(out, a, b) {
  const av = a.v, bv = b.v;
  const d12 = a.d12 * bv + a.d1 * b.d2 + a.d2 * b.d1 + av * b.d12;
  const d1 = a.d1 * bv + av * b.d1;
  const d2 = a.d2 * bv + av * b.d2;
  out.v = av * bv;
  out.d1 = d1;
  out.d2 = d2;
  out.d12 = d12;
  return out;
}

export function hyperDiv(out, a, b) {
  const inv = 1 / b.v;
  const v = a.v * inv;
  const d1 = (a.d1 - v * b.d1) * inv;
  const d2 = (a.d2 - v * b.d2) * inv;
  const d12 = (a.d12 - d1 * b.d2 - d2 * b.d1 - v * b.d12) * inv;
  out.v = v;
  out.d1 = d1;
  out.d2 = d2;
  out.d12 = d12;
  return out;
}

export function hyperScale(out, a, s) {
  out.v = a.v * s;
  out.d1 = a.d1 * s;
  out.d2 = a.d2 * s;
  out.d12 = a.d12 * s;
  return out;
}

export function hyperPow(out, a, n) {
  const f = n * Math.pow(a.v, n - 1);
  const ff = n * (n - 1) * Math.pow(a.v, n - 2);
  out.v = Math.pow(a.v, n);
  out.d1 = f * a.d1;
  out.d2 = f * a.d2;
  out.d12 = f * a.d12 + ff * a.d1 * a.d2;
  return out;
}

export function hyperApply(out, a, value, fprime, fsecond) {
  out.v = value;
  out.d1 = fprime * a.d1;
  out.d2 = fprime * a.d2;
  out.d12 = fprime * a.d12 + fsecond * a.d1 * a.d2;
  return out;
}

export function hyperSin(out, a) {
  const s = Math.sin(a.v);
  return hyperApply(out, a, s, Math.cos(a.v), -s);
}

export function hyperCos(out, a) {
  const c = Math.cos(a.v);
  return hyperApply(out, a, c, -Math.sin(a.v), -c);
}

export function hyperTan(out, a) {
  const t = Math.tan(a.v);
  return hyperApply(out, a, t, 1 + t * t, 2 * t * (1 + t * t));
}

export function hyperExp(out, a) {
  const e = Math.exp(a.v);
  return hyperApply(out, a, e, e, e);
}

export function hyperLog(out, a) {
  const inv = 1 / a.v;
  return hyperApply(out, a, Math.log(a.v), inv, -inv * inv);
}

export function hyperSqrt(out, a) {
  const s = Math.sqrt(Math.max(EPSILON, a.v));
  return hyperApply(out, a, s, 1 / (2 * s), -1 / (4 * s * s * s));
}

export function hyperTanh(out, a) {
  const t = Math.tanh(a.v);
  const f = 1 - t * t;
  return hyperApply(out, a, t, f, -2 * t * f);
}

export function hyperSigmoid(out, a) {
  const s = 1 / (1 + Math.exp(-a.v));
  return hyperApply(out, a, s, s * (1 - s), s * (1 - s) * (1 - 2 * s));
}

// ============================================================================
// 8. MULTI-DUAL (bounded N-dimensional forward gradient)
// ============================================================================
export class MultiDual {
  constructor(dim, value) {
    this.dim = Math.max(1, Math.min(MULTI_DUAL_CAPACITY, dim | 0));
    this.v = safeNumber(value, 0);
    this.g = new Float64Array(this.dim);
  }

  static constant(dim, value) {
    return new MultiDual(dim, value);
  }

  static variable(dim, value, index) {
    const m = new MultiDual(dim, value);

    if (index >= 0 && index < m.dim) {
      m.g[index] = 1;
    }

    return m;
  }

  static acquire(dim, value) {
    const d = Math.max(1, Math.min(MULTI_DUAL_CAPACITY, dim | 0));

    if (_multiPool.length > 0) {
      const m = _multiPool.pop();

      if (m.dim !== d) {
        m.dim = d;
        m.g = new Float64Array(d);
      } else {
        m.g.fill(0);
      }

      m.v = safeNumber(value, 0);
      return m;
    }

    return new MultiDual(d, value);
  }

  static release(m) {
    if (m && _multiPool.length < MULTI_POOL_MAX) {
      m.v = 0;
      m.g.fill(0);
      _multiPool.push(m);
    }
  }

  clone() {
    const m = new MultiDual(this.dim, this.v);
    m.g.set(this.g);
    return m;
  }

  copy(s) {
    this.v = s.v;
    this.g.set(s.g);
    return this;
  }

  setConstant(value) {
    this.v = safeNumber(value, 0);
    this.g.fill(0);
    return this;
  }

  seed(index) {
    this.g.fill(0);

    if (index >= 0 && index < this.dim) {
      this.g[index] = 1;
    }

    return this;
  }

  add(b) {
    const m = new MultiDual(this.dim, this.v + b.v);

    for (let i = 0; i < this.dim; i++) {
      m.g[i] = this.g[i] + b.g[i];
    }

    return m;
  }

  sub(b) {
    const m = new MultiDual(this.dim, this.v - b.v);

    for (let i = 0; i < this.dim; i++) {
      m.g[i] = this.g[i] - b.g[i];
    }

    return m;
  }

  mul(b) {
    const m = new MultiDual(this.dim, this.v * b.v);

    for (let i = 0; i < this.dim; i++) {
      m.g[i] = this.v * b.g[i] + this.g[i] * b.v;
    }

    return m;
  }

  div(b) {
    const inv = 1 / b.v;
    const inv2 = inv * inv;
    const m = new MultiDual(this.dim, this.v * inv);

    for (let i = 0; i < this.dim; i++) {
      m.g[i] = (this.g[i] * b.v - this.v * b.g[i]) * inv2;
    }

    return m;
  }

  scale(s) {
    const m = new MultiDual(this.dim, this.v * s);

    for (let i = 0; i < this.dim; i++) {
      m.g[i] = this.g[i] * s;
    }

    return m;
  }

  pow(n) {
    const f = n * Math.pow(this.v, n - 1);
    const m = new MultiDual(this.dim, Math.pow(this.v, n));

    for (let i = 0; i < this.dim; i++) {
      m.g[i] = f * this.g[i];
    }

    return m;
  }

  negate() {
    const m = new MultiDual(this.dim, -this.v);

    for (let i = 0; i < this.dim; i++) {
      m.g[i] = -this.g[i];
    }

    return m;
  }

  sin() {
    return this._apply(Math.sin(this.v), Math.cos(this.v));
  }

  cos() {
    return this._apply(Math.cos(this.v), -Math.sin(this.v));
  }

  exp() {
    const e = Math.exp(this.v);
    return this._apply(e, e);
  }

  log() {
    return this._apply(Math.log(this.v), 1 / this.v);
  }

  sqrt() {
    const s = Math.sqrt(Math.max(0, this.v));
    return this._apply(s, 1 / (2 * (s > EPSILON ? s : EPSILON)));
  }

  tanh() {
    const t = Math.tanh(this.v);
    return this._apply(t, 1 - t * t);
  }

  _apply(value, fprime) {
    const m = new MultiDual(this.dim, value);

    for (let i = 0; i < this.dim; i++) {
      m.g[i] = fprime * this.g[i];
    }

    return m;
  }

  valueOf() {
    return this.v;
  }
}

export function multiSet(out, value) {
  out.v = value;
  out.g.fill(0);
  return out;
}

export function multiAdd(out, a, b) {
  const n = out.dim;

  for (let i = 0; i < n; i++) {
    out.g[i] = a.g[i] + b.g[i];
  }

  out.v = a.v + b.v;
  return out;
}

export function multiSub(out, a, b) {
  const n = out.dim;

  for (let i = 0; i < n; i++) {
    out.g[i] = a.g[i] - b.g[i];
  }

  out.v = a.v - b.v;
  return out;
}

export function multiMul(out, a, b) {
  const n = out.dim;
  const av = a.v;
  const bv = b.v;

  for (let i = 0; i < n; i++) {
    out.g[i] = av * b.g[i] + a.g[i] * bv;
  }

  out.v = av * bv;
  return out;
}

export function multiDiv(out, a, b) {
  const n = out.dim;
  const inv = 1 / b.v;
  const inv2 = inv * inv;
  const av = a.v;
  const bv = b.v;

  for (let i = 0; i < n; i++) {
    out.g[i] = (a.g[i] * bv - av * b.g[i]) * inv2;
  }

  out.v = av * inv;
  return out;
}

export function multiScale(out, a, s) {
  const n = out.dim;

  for (let i = 0; i < n; i++) {
    out.g[i] = a.g[i] * s;
  }

  out.v = a.v * s;
  return out;
}

export function multiPow(out, a, e) {
  const n = out.dim;
  const f = e * Math.pow(a.v, e - 1);

  for (let i = 0; i < n; i++) {
    out.g[i] = f * a.g[i];
  }

  out.v = Math.pow(a.v, e);
  return out;
}

export function multiApply(out, a, value, fprime) {
  const n = out.dim;

  for (let i = 0; i < n; i++) {
    out.g[i] = fprime * a.g[i];
  }

  out.v = value;
  return out;
}

export function multiSin(out, a) {
  return multiApply(out, a, Math.sin(a.v), Math.cos(a.v));
}

export function multiCos(out, a) {
  return multiApply(out, a, Math.cos(a.v), -Math.sin(a.v));
}

export function multiExp(out, a) {
  const e = Math.exp(a.v);
  return multiApply(out, a, e, e);
}

export function multiLog(out, a) {
  return multiApply(out, a, Math.log(a.v), 1 / a.v);
}

export function multiSqrt(out, a) {
  const s = Math.sqrt(Math.max(0, a.v));
  return multiApply(out, a, s, 1 / (2 * (s > EPSILON ? s : EPSILON)));
}

export function multiTanh(out, a) {
  const t = Math.tanh(a.v);
  return multiApply(out, a, t, 1 - t * t);
}

// ============================================================================
// 9. DERIVATIVE DRIVERS (gradient / directional / Jacobian / Hessian)
// ============================================================================
const _drvDual = new Dual(0, 0);
const _drvTri = new TriDual(0, 0, 0, 0);
const _drvHyper = new HyperDual(0, 0, 0, 0);

export function derivative(fn, x) {
  _drvDual.v = x;
  _drvDual.d = 1;
  const r = fn(_drvDual);
  return typeof r === "number" ? 0 : r.d;
}

export function derivativeValue(out2, fn, x) {
  _drvDual.v = x;
  _drvDual.d = 1;
  const r = fn(_drvDual);

  if (typeof r === "number") {
    out2[0] = r;
    out2[1] = 0;
  } else {
    out2[0] = r.v;
    out2[1] = r.d;
  }

  return out2;
}

export function gradient3(out3, fn, x, y, z) {
  const tx = TriDual.acquire(x, 1, 0, 0);
  const ty = TriDual.acquire(y, 0, 1, 0);
  const tz = TriDual.acquire(z, 0, 0, 1);

  const r = fn(tx, ty, tz);

  if (typeof r === "number") {
    out3[0] = 0;
    out3[1] = 0;
    out3[2] = 0;
  } else {
    out3[0] = r.dx;
    out3[1] = r.dy;
    out3[2] = r.dz;
  }

  TriDual.release(tx);
  TriDual.release(ty);
  TriDual.release(tz);

  return out3;
}

export function gradientValue3(out4, fn, x, y, z) {
  const tx = TriDual.acquire(x, 1, 0, 0);
  const ty = TriDual.acquire(y, 0, 1, 0);
  const tz = TriDual.acquire(z, 0, 0, 1);

  const r = fn(tx, ty, tz);

  if (typeof r === "number") {
    out4[0] = r;
    out4[1] = 0;
    out4[2] = 0;
    out4[3] = 0;
  } else {
    out4[0] = r.v;
    out4[1] = r.dx;
    out4[2] = r.dy;
    out4[3] = r.dz;
  }

  TriDual.release(tx);
  TriDual.release(ty);
  TriDual.release(tz);

  return out4;
}

export function directionalDerivative(fn, x, y, z, dx, dy, dz) {
  const tx = TriDual.acquire(x, dx, dy, dz);
  const ty = TriDual.acquire(y, 0, 0, 0);
  const tz = TriDual.acquire(z, 0, 0, 0);

  const r = fn(tx, ty, tz);
  const value = typeof r === "number" ? 0 : r.dx;

  TriDual.release(tx);
  TriDual.release(ty);
  TriDual.release(tz);

  return value;
}

export function gradientN(outN, fn, inputs, n) {
  const count = n === undefined ? inputs.length : n | 0;
  const seeds = [];

  for (let i = 0; i < count; i++) {
    const m = MultiDual.acquire(count, inputs[i]);
    m.g[i] = 1;
    seeds.push(m);
  }

  const r = fn(seeds);

  if (typeof r === "number") {
    for (let i = 0; i < count; i++) {
      outN[i] = 0;
    }
  } else {
    for (let i = 0; i < count; i++) {
      outN[i] = r.g[i];
    }
  }

  for (let i = 0; i < seeds.length; i++) {
    MultiDual.release(seeds[i]);
  }

  seeds.length = 0;
  return outN;
}

export function jacobian(fn, inputs, out, options) {
  options = options || {};
  const n = options.n === undefined ? inputs.length : options.n | 0;
  const m = options.m === undefined ? 1 : options.m | 0;

  const inSeeds = [];
  const outSeeds = [];

  for (let i = 0; i < n; i++) {
    const md = MultiDual.acquire(n, inputs[i]);
    md.g[i] = 1;
    inSeeds.push(md);
  }

  for (let i = 0; i < m; i++) {
    outSeeds.push(MultiDual.acquire(n, 0));
  }

  fn(inSeeds, outSeeds);

  for (let i = 0; i < m; i++) {
    const row = outSeeds[i];
    const base = i * n;

    for (let j = 0; j < n; j++) {
      out[base + j] = row.g[j];
    }
  }

  for (let i = 0; i < inSeeds.length; i++) {
    MultiDual.release(inSeeds[i]);
  }

  for (let i = 0; i < outSeeds.length; i++) {
    MultiDual.release(outSeeds[i]);
  }

  inSeeds.length = 0;
  outSeeds.length = 0;

  return out;
}

export function jacobianValues(outValues, fn, inputs, options) {
  options = options || {};
  const n = options.n === undefined ? inputs.length : options.n | 0;
  const m = options.m === undefined ? 1 : options.m | 0;

  const inSeeds = [];
  const outSeeds = [];

  for (let i = 0; i < n; i++) {
    const md = MultiDual.acquire(n, inputs[i]);
    md.g[i] = 1;
    inSeeds.push(md);
  }

  for (let i = 0; i < m; i++) {
    outSeeds.push(MultiDual.acquire(n, 0));
  }

  fn(inSeeds, outSeeds);

  for (let i = 0; i < m; i++) {
    outValues[i] = outSeeds[i].v;
  }

  for (let i = 0; i < inSeeds.length; i++) {
    MultiDual.release(inSeeds[i]);
  }

  for (let i = 0; i < outSeeds.length; i++) {
    MultiDual.release(outSeeds[i]);
  }

  inSeeds.length = 0;
  outSeeds.length = 0;

  return outValues;
}

export function hessian2(out4, fn, x, y) {
  let h = HyperDual.acquire(x, 1, 1, 0);
  let k = HyperDual.acquire(y, 0, 0, 0);
  let r = fn(h, k);
  out4[0] = typeof r === "number" ? 0 : r.d12;
  HyperDual.release(h);
  HyperDual.release(k);

  h = HyperDual.acquire(x, 0, 0, 0);
  k = HyperDual.acquire(y, 1, 1, 0);
  r = fn(h, k);
  out4[3] = typeof r === "number" ? 0 : r.d12;
  HyperDual.release(h);
  HyperDual.release(k);

  h = HyperDual.acquire(x, 1, 0, 0);
  k = HyperDual.acquire(y, 0, 1, 0);
  r = fn(h, k);
  const mixed = typeof r === "number" ? 0 : r.d12;
  out4[1] = mixed;
  out4[2] = mixed;
  HyperDual.release(h);
  HyperDual.release(k);

  return out4;
}

export function hessian3(out9, fn, x, y, z) {
  const seeds = [x, y, z];

  for (let a = 0; a < 3; a++) {
    const hx = HyperDual.acquire(x, 0, 0, 0);
    const hy = HyperDual.acquire(y, 0, 0, 0);
    const hz = HyperDual.acquire(z, 0, 0, 0);

    if (a === 0) { hx.d1 = 1; hx.d2 = 1; }
    else if (a === 1) { hy.d1 = 1; hy.d2 = 1; }
    else { hz.d1 = 1; hz.d2 = 1; }

    const r = fn(hx, hy, hz);
    out9[a * 3 + a] = typeof r === "number" ? 0 : r.d12;

    HyperDual.release(hx);
    HyperDual.release(hy);
    HyperDual.release(hz);
  }

  const pairs = [[0, 1], [0, 2], [1, 2]];

  for (let p = 0; p < 3; p++) {
    const i = pairs[p][0];
    const j = pairs[p][1];

    const hx = HyperDual.acquire(x, 0, 0, 0);
    const hy = HyperDual.acquire(y, 0, 0, 0);
    const hz = HyperDual.acquire(z, 0, 0, 0);

    if (i === 0) { hx.d1 = 1; } else if (i === 1) { hy.d1 = 1; } else { hz.d1 = 1; }
    if (j === 0) { hx.d2 = 1; } else if (j === 1) { hy.d2 = 1; } else { hz.d2 = 1; }

    const r = fn(hx, hy, hz);
    const mixed = typeof r === "number" ? 0 : r.d12;

    out9[i * 3 + j] = mixed;
    out9[j * 3 + i] = mixed;

    HyperDual.release(hx);
    HyperDual.release(hy);
    HyperDual.release(hz);
  }

  return out9;
}

export function centralDifference(fn, x, eps) {
  const h = safeNumber(eps, DEFAULT_FD_EPS);
  return (fn(x + h) - fn(x - h)) / (2 * h);
}

export function centralGradient3(out3, fn, x, y, z, eps) {
  const h = safeNumber(eps, DEFAULT_FIELD_EPS);
  const inv = 1 / (2 * h);

  out3[0] = (fn(x + h, y, z) - fn(x - h, y, z)) * inv;
  out3[1] = (fn(x, y + h, z) - fn(x, y - h, z)) * inv;
  out3[2] = (fn(x, y, z + h) - fn(x, y, z - h)) * inv;

  return out3;
}

export function gradientError(out3, fn, x, y, z, eps) {
  gradient3(_hA, fn, x, y, z);
  centralGradient3(_hB, fn, x, y, z, eps);

  out3[0] = _hA[0] - _hB[0];
  out3[1] = _hA[1] - _hB[1];
  out3[2] = _hA[2] - _hB[2];

  return out3;
}

// ============================================================================
// 10. ANALYTIC NOISE GRADIENT (NO finite differences)
// ============================================================================
function _hash01_3(x, y, z) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 2147483647);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function _fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function _fadeDeriv(t) {
  return 30 * t * t * (t - 1) * (t - 1);
}

export function valueNoise3AD(out4, x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;

  const u = _fade(xf), v = _fade(yf), w = _fade(zf);
  const du = _fadeDeriv(xf), dv = _fadeDeriv(yf), dw = _fadeDeriv(zf);

  const c000 = _hash01_3(xi, yi, zi);
  const c100 = _hash01_3(xi + 1, yi, zi);
  const c010 = _hash01_3(xi, yi + 1, zi);
  const c110 = _hash01_3(xi + 1, yi + 1, zi);
  const c001 = _hash01_3(xi, yi, zi + 1);
  const c101 = _hash01_3(xi + 1, yi, zi + 1);
  const c011 = _hash01_3(xi, yi + 1, zi + 1);
  const c111 = _hash01_3(xi + 1, yi + 1, zi + 1);

  const a = c100 - c000;
  const b = c010 - c000;
  const c = c001 - c000;
  const d = c110 - c100 - c010 + c000;
  const e = c101 - c100 - c001 + c000;
  const f = c011 - c010 - c001 + c000;
  const g = c111 - c110 - c101 - c011 + c100 + c010 + c001 - c000;

  const value = c000 + a * u + b * v + c * w + d * u * v + e * u * w + f * v * w + g * u * v * w;

  out4[0] = value * 2 - 1;
  out4[1] = 2 * du * (a + d * v + e * w + g * v * w);
  out4[2] = 2 * dv * (b + d * u + f * w + g * u * w);
  out4[3] = 2 * dw * (c + e * u + f * v + g * u * v);

  return out4;
}

export function fbm3AD(out4, x, y, z, octaves, lacunarity, gain) {
  const oct = Math.max(1, safeNumber(octaves, 4) | 0);
  const lac = safeNumber(lacunarity, 2);
  const gn = safeNumber(gain, 0.5);

  let sum = 0, gx = 0, gy = 0, gz = 0;
  let amp = 1, freq = 1, norm = 0;

  for (let i = 0; i < oct; i++) {
    valueNoise3AD(_hOut, x * freq, y * freq, z * freq);

    sum += amp * _hOut[0];
    gx += amp * freq * _hOut[1];
    gy += amp * freq * _hOut[2];
    gz += amp * freq * _hOut[3];

    norm += amp;
    freq *= lac;
    amp *= gn;
  }

  const inv = norm > EPSILON ? 1 / norm : 0;

  out4[0] = sum * inv;
  out4[1] = gx * inv;
  out4[2] = gy * inv;
  out4[3] = gz * inv;

  return out4;
}

export function terrainNormalAD(out3, x, z, options) {
  options = options || {};
  const scale = safeNumber(options.scale, 0.05);
  const height = safeNumber(options.height, 1);
  const y = safeNumber(options.y, 0);

  fbm3AD(_hOut, x * scale, y, z * scale, options.octaves, options.lacunarity, options.gain);

  const gx = _hOut[1] * scale * height;
  const gz = _hOut[3] * scale * height;

  const nx = -gx;
  const ny = 1;
  const nz = -gz;
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
  const inv = l > EPSILON ? 1 / l : 1;

  out3[0] = nx * inv;
  out3[1] = ny * inv;
  out3[2] = nz * inv;

  return out3;
}

export function noiseGradientAD(out3, x, y, z, options) {
  options = options || {};
  fbm3AD(_hOut, x, y, z, options.octaves, options.lacunarity, options.gain);
  out3[0] = _hOut[1];
  out3[1] = _hOut[2];
  out3[2] = _hOut[3];
  return out3;
}

export function sdfNormalAD(out3, sdfFn, x, y, z) {
  gradient3(_hA, sdfFn, x, y, z);

  const l = Math.sqrt(_hA[0] * _hA[0] + _hA[1] * _hA[1] + _hA[2] * _hA[2]);

  if (l < EPSILON) {
    out3[0] = 0;
    out3[1] = 1;
    out3[2] = 0;
    return out3;
  }

  const inv = 1 / l;
  out3[0] = _hA[0] * inv;
  out3[1] = _hA[1] * inv;
  out3[2] = _hA[2] * inv;

  return out3;
}

export function sdfCurvatureAD(sdfFn, x, y, z) {
  hessian3(_hJ, sdfFn, x, y, z);
  gradient3(_hA, sdfFn, x, y, z);

  const l = Math.sqrt(_hA[0] * _hA[0] + _hA[1] * _hA[1] + _hA[2] * _hA[2]);

  if (l < EPSILON) {
    return 0;
  }

  const inv = 1 / l;
  const nx = _hA[0] * inv, ny = _hA[1] * inv, nz = _hA[2] * inv;

  const trace = _hJ[0] + _hJ[4] + _hJ[8];
  const nHn =
    nx * (_hJ[0] * nx + _hJ[1] * ny + _hJ[2] * nz) +
    ny * (_hJ[3] * nx + _hJ[4] * ny + _hJ[5] * nz) +
    nz * (_hJ[6] * nx + _hJ[7] * ny + _hJ[8] * nz);

  return trace - nHn;
}

// ============================================================================
// 11. IK JACOBIAN AND GRADIENT-DESCENT STEP
// ============================================================================
export function ikForwardKinematics(out3, angles, lengths, count) {
  const n = count === undefined ? lengths.length : count | 0;
  let x = 0, y = 0, z = 0;
  let yaw = 0, pitch = 0;

  for (let i = 0; i < n; i++) {
    yaw += angles[i * 2];
    pitch += angles[i * 2 + 1];

    const cp = Math.cos(pitch);
    x += lengths[i] * Math.cos(yaw) * cp;
    y += lengths[i] * Math.sin(pitch);
    z += lengths[i] * Math.sin(yaw) * cp;
  }

  out3[0] = x;
  out3[1] = y;
  out3[2] = z;
  return out3;
}

export function ikJacobianAD(out, angles, lengths, count) {
  const n = count === undefined ? lengths.length : count | 0;
  const dim = Math.min(MULTI_DUAL_CAPACITY, n * 2);
  const seeds = [];

  for (let i = 0; i < dim; i++) {
    const md = MultiDual.acquire(dim, angles[i]);
    md.g[i] = 1;
    seeds.push(md);
  }

  const px = MultiDual.acquire(dim, 0);
  const py = MultiDual.acquire(dim, 0);
  const pz = MultiDual.acquire(dim, 0);
  const yaw = MultiDual.acquire(dim, 0);
  const pitch = MultiDual.acquire(dim, 0);
  const tmpA = MultiDual.acquire(dim, 0);
  const tmpB = MultiDual.acquire(dim, 0);
  const tmpC = MultiDual.acquire(dim, 0);

  for (let i = 0; i < n; i++) {
    if (i * 2 < dim) { multiAdd(yaw, yaw, seeds[i * 2]); }
    if (i * 2 + 1 < dim) { multiAdd(pitch, pitch, seeds[i * 2 + 1]); }

    multiCos(tmpA, pitch);
    multiCos(tmpB, yaw);
    multiSin(tmpC, yaw);

    multiMul(tmpB, tmpB, tmpA);
    multiScale(tmpB, tmpB, lengths[i]);
    multiAdd(px, px, tmpB);

    multiSin(tmpA, pitch);
    multiScale(tmpA, tmpA, lengths[i]);
    multiAdd(py, py, tmpA);

    multiSin(tmpB, yaw);
    multiCos(tmpC, pitch);
    multiMul(tmpB, tmpB, tmpC);
    multiScale(tmpB, tmpB, lengths[i]);
    multiAdd(pz, pz, tmpB);
  }

  for (let j = 0; j < dim; j++) {
    out[j] = px.g[j];
    out[dim + j] = py.g[j];
    out[dim * 2 + j] = pz.g[j];
  }

  _hA[0] = px.v;
  _hA[1] = py.v;
  _hA[2] = pz.v;

  MultiDual.release(px);
  MultiDual.release(py);
  MultiDual.release(pz);
  MultiDual.release(yaw);
  MultiDual.release(pitch);
  MultiDual.release(tmpA);
  MultiDual.release(tmpB);
  MultiDual.release(tmpC);

  for (let i = 0; i < seeds.length; i++) {
    MultiDual.release(seeds[i]);
  }

  seeds.length = 0;
  return out;
}

export function ikGradientDescentStep(angles, lengths, target, stepSize, count) {
  const n = count === undefined ? lengths.length : count | 0;
  const dim = Math.min(MULTI_DUAL_CAPACITY, n * 2);
  const jac = _ikJacobianScratch;

  ikJacobianAD(jac, angles, lengths, n);

  const ex = _hA[0] - target[0];
  const ey = _hA[1] - target[1];
  const ez = _hA[2] - target[2];

  const lr = safeNumber(stepSize, 0.1);

  for (let j = 0; j < dim; j++) {
    const g = 2 * (ex * jac[j] + ey * jac[dim + j] + ez * jac[dim * 2 + j]);
    angles[j] -= lr * g;
  }

  return ex * ex + ey * ey + ez * ez;
}

const _ikJacobianScratch = new Float64Array(MULTI_DUAL_CAPACITY * 3);

// ============================================================================
// 12. N-BODY POTENTIAL / ACCELERATION / ACCELERATION JACOBIAN
// ============================================================================
export function nbodyPairPotentialAD(out, ax, ay, az, bx, by, bz, massProduct, gravitational) {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const r2 = dx * dx + dy * dy + dz * dz;
  const r = Math.sqrt(Math.max(EPSILON, r2));
  const g = safeNumber(gravitational, 1);
  const k = -g * massProduct;

  out.v = k / r;
  const f = k / (r * r * r);
  out.dx = f * dx;
  out.dy = f * dy;
  out.dz = f * dz;

  return out;
}

export function nbodyAcceleration(outAccel, positions, masses, count, gravitational) {
  const n = count | 0;
  const g = safeNumber(gravitational, 1);

  for (let i = 0; i < n * 3; i++) {
    outAccel[i] = 0;
  }

  for (let i = 0; i < n; i++) {
    const io = i * 3;

    for (let j = i + 1; j < n; j++) {
      const jo = j * 3;
      const dx = positions[jo] - positions[io];
      const dy = positions[jo + 1] - positions[io + 1];
      const dz = positions[jo + 2] - positions[io + 2];
      const r2 = dx * dx + dy * dy + dz * dz + EPSILON;
      const r = Math.sqrt(r2);
      const invR3 = 1 / (r2 * r);
      const s = g * invR3;

      const fi = s * masses[j];
      const fj = s * masses[i];

      outAccel[io] += fi * dx;
      outAccel[io + 1] += fi * dy;
      outAccel[io + 2] += fi * dz;
      outAccel[jo] -= fj * dx;
      outAccel[jo + 1] -= fj * dy;
      outAccel[jo + 2] -= fj * dz;
    }
  }

  return outAccel;
}

export function nbodyAccelerationJacobian(outJac, positions, masses, count, gravitational) {
  const n = count | 0;
  const dim = n * 3;
  const g = safeNumber(gravitational, 1);

  for (let i = 0; i < dim * dim; i++) {
    outJac[i] = 0;
  }

  for (let i = 0; i < n; i++) {
    const io = i * 3;

    for (let j = 0; j < n; j++) {
      if (i === j) {
        continue;
      }

      const jo = j * 3;
      const dx = positions[jo] - positions[io];
      const dy = positions[jo + 1] - positions[io + 1];
      const dz = positions[jo + 2] - positions[io + 2];
      const r2 = dx * dx + dy * dy + dz * dz + EPSILON;
      const r = Math.sqrt(r2);
      const invR3 = 1 / (r2 * r);
      const invR5 = invR3 / r2;
      const gm = g * masses[j];

      const block = gm * invR3;
      const outer = -3 * gm * invR5;

      const k00 = block + outer * dx * dx;
      const k01 = outer * dx * dy;
      const k02 = outer * dx * dz;
      const k11 = block + outer * dy * dy;
      const k12 = outer * dy * dz;
      const k22 = block + outer * dz * dz;

      const base = io * dim + jo;
      outJac[base] = k00;
      outJac[base + 1] = k01;
      outJac[base + 2] = k02;
      outJac[base + dim] = k01;
      outJac[base + dim + 1] = k11;
      outJac[base + dim + 2] = k12;
      outJac[base + dim * 2] = k02;
      outJac[base + dim * 2 + 1] = k12;
      outJac[base + dim * 2 + 2] = k22;

      const diag = io * dim + io;
      outJac[diag] -= k00;
      outJac[diag + 1] -= k01;
      outJac[diag + 2] -= k02;
      outJac[diag + dim] -= k01;
      outJac[diag + dim + 1] -= k11;
      outJac[diag + dim + 2] -= k12;
      outJac[diag + dim * 2] -= k02;
      outJac[diag + dim * 2 + 1] -= k12;
      outJac[diag + dim * 2 + 2] -= k22;
    }
  }

  return outJac;
}

// ============================================================================
// 13. ANIMATION CURVE VELOCITY
// ============================================================================
export function curveVelocityAD(out2, fn, t) {
  return derivativeValue(out2, fn, t);
}

export function bezierVelocityAD(out2, p0, p1, p2, p3, t) {
  const d = Dual.acquire(t, 1);
  const one = Dual.acquire(1, 0);
  const u = Dual.acquire(0, 0);
  dualSub(u, one, d);

  const a = Dual.acquire(0, 0);
  const b = Dual.acquire(0, 0);
  const c = Dual.acquire(0, 0);
  const e = Dual.acquire(0, 0);
  const acc = Dual.acquire(0, 0);

  dualPow(a, u, 3);
  dualScale(a, a, p0);
  dualAdd(acc, acc, a);

  dualMul(b, u, u);
  dualMul(b, b, d);
  dualScale(b, b, 3 * p1);
  dualAdd(acc, acc, b);

  dualMul(c, u, d);
  dualMul(c, c, d);
  dualScale(c, c, 3 * p2);
  dualAdd(acc, acc, c);

  dualPow(e, d, 3);
  dualScale(e, e, p3);
  dualAdd(acc, acc, e);

  out2[0] = acc.v;
  out2[1] = acc.d;

  Dual.release(d);
  Dual.release(one);
  Dual.release(u);
  Dual.release(a);
  Dual.release(b);
  Dual.release(c);
  Dual.release(e);
  Dual.release(acc);

  return out2;
}

export function springVelocityAD(out2, stiffness, damping, x, v, target) {
  out2[0] = v;
  out2[1] = stiffness * (target - x) - damping * v;
  return out2;
}

// ============================================================================
// 14. SOA LAYOUTS
// ============================================================================
function _nextCapacity(current, needed) {
  let cap = current > 0 ? current : 1024;

  while (cap < needed) {
    cap *= 2;
  }

  return Math.min(cap, MAX_UNITS);
}

export function createDualSOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: AD_DUAL,
    count: n,
    capacity: n,
    _dtype: T,
    v: acquireTypedArray(T, n),
    d: acquireTypedArray(T, n)
  };

  soa.arrays = [soa.v, soa.d];
  return soa;
}

export function createTriDualSOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: AD_TRI_DUAL,
    count: n,
    capacity: n,
    _dtype: T,
    v: acquireTypedArray(T, n),
    dx: acquireTypedArray(T, n),
    dy: acquireTypedArray(T, n),
    dz: acquireTypedArray(T, n)
  };

  soa.arrays = [soa.v, soa.dx, soa.dy, soa.dz];
  return soa;
}

export function createHyperDualSOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: AD_HYPER_DUAL,
    count: n,
    capacity: n,
    _dtype: T,
    v: acquireTypedArray(T, n),
    d1: acquireTypedArray(T, n),
    d2: acquireTypedArray(T, n),
    d12: acquireTypedArray(T, n)
  };

  soa.arrays = [soa.v, soa.d1, soa.d2, soa.d12];
  return soa;
}

export function createMultiDualSOA(count, dim, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);
  const d = Math.max(1, Math.min(MULTI_DUAL_CAPACITY, dim | 0));

  const soa = {
    kind: AD_MULTI_DUAL,
    count: n,
    capacity: n,
    dim: d,
    _dtype: T,
    v: acquireTypedArray(T, n),
    g: []
  };

  for (let i = 0; i < d; i++) {
    soa.g.push(acquireTypedArray(T, n));
  }

  soa.arrays = [soa.v].concat(soa.g);
  return soa;
}

function _adChannelKeys(soa) {
  if (soa.kind === AD_DUAL) {
    return ["v", "d"];
  }

  if (soa.kind === AD_TRI_DUAL) {
    return ["v", "dx", "dy", "dz"];
  }

  if (soa.kind === AD_HYPER_DUAL) {
    return ["v", "d1", "d2", "d12"];
  }

  return null;
}

export function ensureADCapacity(soa, needed) {
  const need = Math.max(0, needed | 0);

  if (need <= soa.capacity) {
    soa.count = Math.max(soa.count, need);
    return soa;
  }

  const cap = _nextCapacity(soa.capacity, need);
  const T = soa._dtype;

  if (soa.kind === AD_MULTI_DUAL) {
    const oldV = soa.v;
    soa.v = acquireTypedArray(T, cap);
    soa.v.set(oldV.subarray(0, Math.min(oldV.length, cap)));
    releaseTypedArray(oldV);

    for (let i = 0; i < soa.dim; i++) {
      const oldG = soa.g[i];
      const next = acquireTypedArray(T, cap);
      next.set(oldG.subarray(0, Math.min(oldG.length, cap)));
      releaseTypedArray(oldG);
      soa.g[i] = next;
    }

    soa.arrays = [soa.v].concat(soa.g);
  } else {
    const keys = _adChannelKeys(soa);

    for (let i = 0; i < keys.length; i++) {
      const old = soa[keys[i]];
      const next = acquireTypedArray(T, cap);
      next.set(old.subarray(0, Math.min(old.length, cap)));
      releaseTypedArray(old);
      soa[keys[i]] = next;
    }

    soa.arrays = keys.map(function mapKey(k) { return soa[k]; });
  }

  soa.capacity = cap;
  soa.count = need;
  return soa;
}

export function releaseADSOA(soa) {
  if (!soa) {
    return;
  }

  for (let i = 0; i < soa.arrays.length; i++) {
    releaseTypedArray(soa.arrays[i]);
  }

  soa.arrays = [];
  soa.count = 0;
  soa.capacity = 0;
}

export function migrateADSOA(soa, targetPrecision) {
  if (!soa) {
    return soa;
  }

  const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

  if (T === soa._dtype) {
    return soa;
  }

  if (soa.kind === AD_MULTI_DUAL) {
    soa.v = retypeArray(soa.v, T);

    for (let i = 0; i < soa.dim; i++) {
      soa.g[i] = retypeArray(soa.g[i], T);
    }

    soa.arrays = [soa.v].concat(soa.g);
  } else {
    const keys = _adChannelKeys(soa);

    for (let i = 0; i < keys.length; i++) {
      soa[keys[i]] = retypeArray(soa[keys[i]], T);
    }

    soa.arrays = keys.map(function mapKey(k) { return soa[k]; });
  }

  soa._dtype = T;
  return soa;
}

// ============================================================================
// 15. SOA DUAL KERNELS
// ============================================================================
export function soaDualAdd(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] + b.v[i];
    out.d[i] = a.d[i] + b.d[i];
  }

  return out;
}

export function soaDualSub(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] - b.v[i];
    out.d[i] = a.d[i] - b.d[i];
  }

  return out;
}

export function soaDualMul(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const av = a.v[i];
    const bv = b.v[i];
    out.d[i] = av * b.d[i] + a.d[i] * bv;
    out.v[i] = av * bv;
  }

  return out;
}

export function soaDualDiv(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const av = a.v[i];
    const bv = b.v[i];
    const inv = 1 / bv;
    out.d[i] = (a.d[i] * bv - av * b.d[i]) * inv * inv;
    out.v[i] = av * inv;
  }

  return out;
}

export function soaDualScale(out, a, s, count) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(s) ? s : null;

  for (let i = 0; i < n; i++) {
    const k = arr ? s[i] : s;
    out.v[i] = a.v[i] * k;
    out.d[i] = a.d[i] * k;
  }

  return out;
}

export function soaDualPow(out, a, e, count) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(e) ? e : null;

  for (let i = 0; i < n; i++) {
    const p = arr ? e[i] : e;
    const av = a.v[i];
    out.d[i] = p * Math.pow(av, p - 1) * a.d[i];
    out.v[i] = Math.pow(av, p);
  }

  return out;
}

export function soaDualSin(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const av = a.v[i];
    out.d[i] = Math.cos(av) * a.d[i];
    out.v[i] = Math.sin(av);
  }

  return out;
}

export function soaDualCos(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const av = a.v[i];
    out.d[i] = -Math.sin(av) * a.d[i];
    out.v[i] = Math.cos(av);
  }

  return out;
}

export function soaDualExp(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const e = Math.exp(a.v[i]);
    out.v[i] = e;
    out.d[i] = e * a.d[i];
  }

  return out;
}

export function soaDualLog(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const av = a.v[i];
    out.d[i] = a.d[i] / av;
    out.v[i] = Math.log(av);
  }

  return out;
}

export function soaDualSqrt(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const s = Math.sqrt(Math.max(0, a.v[i]));
    out.v[i] = s;
    out.d[i] = a.d[i] / (2 * (s > EPSILON ? s : EPSILON));
  }

  return out;
}

export function soaDualTanh(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const t = Math.tanh(a.v[i]);
    out.v[i] = t;
    out.d[i] = (1 - t * t) * a.d[i];
  }

  return out;
}

export function soaDualLerp(out, a, b, t, count) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(t) ? t : null;

  for (let i = 0; i < n; i++) {
    const k = arr ? t[i] : t;
    out.v[i] = a.v[i] + (b.v[i] - a.v[i]) * k;
    out.d[i] = a.d[i] + (b.d[i] - a.d[i]) * k;
  }

  return out;
}

// ============================================================================
// 16. SOA TRI-DUAL KERNELS
// ============================================================================
export function soaTriAdd(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] + b.v[i];
    out.dx[i] = a.dx[i] + b.dx[i];
    out.dy[i] = a.dy[i] + b.dy[i];
    out.dz[i] = a.dz[i] + b.dz[i];
  }

  return out;
}

export function soaTriSub(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] - b.v[i];
    out.dx[i] = a.dx[i] - b.dx[i];
    out.dy[i] = a.dy[i] - b.dy[i];
    out.dz[i] = a.dz[i] - b.dz[i];
  }

  return out;
}

export function soaTriMul(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const av = a.v[i];
    const bv = b.v[i];
    out.dx[i] = av * b.dx[i] + a.dx[i] * bv;
    out.dy[i] = av * b.dy[i] + a.dy[i] * bv;
    out.dz[i] = av * b.dz[i] + a.dz[i] * bv;
    out.v[i] = av * bv;
  }

  return out;
}

export function soaTriDiv(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const av = a.v[i];
    const bv = b.v[i];
    const inv = 1 / bv;
    const inv2 = inv * inv;
    out.dx[i] = (a.dx[i] * bv - av * b.dx[i]) * inv2;
    out.dy[i] = (a.dy[i] * bv - av * b.dy[i]) * inv2;
    out.dz[i] = (a.dz[i] * bv - av * b.dz[i]) * inv2;
    out.v[i] = av * inv;
  }

  return out;
}

export function soaTriScale(out, a, s, count) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(s) ? s : null;

  for (let i = 0; i < n; i++) {
    const k = arr ? s[i] : s;
    out.v[i] = a.v[i] * k;
    out.dx[i] = a.dx[i] * k;
    out.dy[i] = a.dy[i] * k;
    out.dz[i] = a.dz[i] * k;
  }

  return out;
}

export function soaTriPow(out, a, e, count) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(e) ? e : null;

  for (let i = 0; i < n; i++) {
    const p = arr ? e[i] : e;
    const av = a.v[i];
    const f = p * Math.pow(av, p - 1);
    out.v[i] = Math.pow(av, p);
    out.dx[i] = f * a.dx[i];
    out.dy[i] = f * a.dy[i];
    out.dz[i] = f * a.dz[i];
  }

  return out;
}

function _soaTriApply(out, a, n, valueFn, primeFn) {
  for (let i = 0; i < n; i++) {
    const av = a.v[i];
    const f = primeFn(av);
    out.v[i] = valueFn(av);
    out.dx[i] = f * a.dx[i];
    out.dy[i] = f * a.dy[i];
    out.dz[i] = f * a.dz[i];
  }

  return out;
}

export function soaTriSin(out, a, count) {
  return _soaTriApply(out, a, count === undefined ? out.count : count | 0, Math.sin, Math.cos);
}

export function soaTriCos(out, a, count) {
  const n = count === undefined ? out.count : count | 0;
  return _soaTriApply(out, a, n, Math.cos, function negSin(v) { return -Math.sin(v); });
}

export function soaTriExp(out, a, count) {
  const n = count === undefined ? out.count : count | 0;
  return _soaTriApply(out, a, n, Math.exp, Math.exp);
}

export function soaTriLog(out, a, count) {
  const n = count === undefined ? out.count : count | 0;
  return _soaTriApply(out, a, n, Math.log, function recip(v) { return 1 / v; });
}

export function soaTriSqrt(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const s = Math.sqrt(Math.max(0, a.v[i]));
    const f = 1 / (2 * (s > EPSILON ? s : EPSILON));
    out.v[i] = s;
    out.dx[i] = f * a.dx[i];
    out.dy[i] = f * a.dy[i];
    out.dz[i] = f * a.dz[i];
  }

  return out;
}

export function soaTriTanh(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const t = Math.tanh(a.v[i]);
    const f = 1 - t * t;
    out.v[i] = t;
    out.dx[i] = f * a.dx[i];
    out.dy[i] = f * a.dy[i];
    out.dz[i] = f * a.dz[i];
  }

  return out;
}

export function soaTriGradientMagnitude(out, a, count) {
  const n = count === undefined ? out.length : count | 0;

  for (let i = 0; i < n; i++) {
    const x = a.dx[i], y = a.dy[i], z = a.dz[i];
    out[i] = Math.sqrt(x * x + y * y + z * z);
  }

  return out;
}

export function soaTriNormalFromGradient(out, a, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const nx = -a.dx[i];
    const ny = 1;
    const nz = -a.dz[i];
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const inv = l > EPSILON ? 1 / l : 1;
    out.x[i] = nx * inv;
    out.y[i] = ny * inv;
    out.z[i] = nz * inv;
  }

  return out;
}

// ============================================================================
// 17. SOA HYPER-DUAL AND MULTI-DUAL KERNELS
// ============================================================================
export function soaHyperAdd(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] + b.v[i];
    out.d1[i] = a.d1[i] + b.d1[i];
    out.d2[i] = a.d2[i] + b.d2[i];
    out.d12[i] = a.d12[i] + b.d12[i];
  }

  return out;
}

export function soaHyperSub(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] - b.v[i];
    out.d1[i] = a.d1[i] - b.d1[i];
    out.d2[i] = a.d2[i] - b.d2[i];
    out.d12[i] = a.d12[i] - b.d12[i];
  }

  return out;
}

export function soaHyperMul(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const av = a.v[i], bv = b.v[i];
    out.d12[i] = a.d12[i] * bv + a.d1[i] * b.d2[i] + a.d2[i] * b.d1[i] + av * b.d12[i];
    out.d1[i] = a.d1[i] * bv + av * b.d1[i];
    out.d2[i] = a.d2[i] * bv + av * b.d2[i];
    out.v[i] = av * bv;
  }

  return out;
}

export function soaHyperDiv(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;

  for (let i = 0; i < n; i++) {
    const inv = 1 / b.v[i];
    const v = a.v[i] * inv;
    const d1 = (a.d1[i] - v * b.d1[i]) * inv;
    const d2 = (a.d2[i] - v * b.d2[i]) * inv;
    out.d12[i] = (a.d12[i] - d1 * b.d2[i] - d2 * b.d1[i] - v * b.d12[i]) * inv;
    out.v[i] = v;
    out.d1[i] = d1;
    out.d2[i] = d2;
  }

  return out;
}

export function soaHyperScale(out, a, s, count) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(s) ? s : null;

  for (let i = 0; i < n; i++) {
    const k = arr ? s[i] : s;
    out.v[i] = a.v[i] * k;
    out.d1[i] = a.d1[i] * k;
    out.d2[i] = a.d2[i] * k;
    out.d12[i] = a.d12[i] * k;
  }

  return out;
}

export function soaMultiAdd(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;
  const dim = out.dim;

  for (let d = 0; d < dim; d++) {
    const og = out.g[d], ag = a.g[d], bg = b.g[d];

    for (let i = 0; i < n; i++) {
      og[i] = ag[i] + bg[i];
    }
  }

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] + b.v[i];
  }

  return out;
}

export function soaMultiSub(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;
  const dim = out.dim;

  for (let d = 0; d < dim; d++) {
    const og = out.g[d], ag = a.g[d], bg = b.g[d];

    for (let i = 0; i < n; i++) {
      og[i] = ag[i] - bg[i];
    }
  }

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] - b.v[i];
  }

  return out;
}

export function soaMultiMul(out, a, b, count) {
  const n = count === undefined ? out.count : count | 0;
  const dim = out.dim;

  for (let d = 0; d < dim; d++) {
    const og = out.g[d], ag = a.g[d], bg = b.g[d];

    for (let i = 0; i < n; i++) {
      og[i] = a.v[i] * bg[i] + ag[i] * b.v[i];
    }
  }

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] * b.v[i];
  }

  return out;
}

export function soaMultiScale(out, a, s, count) {
  const n = count === undefined ? out.count : count | 0;
  const dim = out.dim;
  const arr = _isArr(s) ? s : null;

  for (let d = 0; d < dim; d++) {
    const og = out.g[d], ag = a.g[d];

    for (let i = 0; i < n; i++) {
      og[i] = ag[i] * (arr ? s[i] : s);
    }
  }

  for (let i = 0; i < n; i++) {
    out.v[i] = a.v[i] * (arr ? s[i] : s);
  }

  return out;
}

export function soaMultiGradientMagnitude(out, a, count) {
  const n = count === undefined ? out.length : count | 0;
  const dim = a.dim;

  for (let i = 0; i < n; i++) {
    let s = 0;

    for (let d = 0; d < dim; d++) {
      const g = a.g[d][i];
      s += g * g;
    }

    out[i] = Math.sqrt(s);
  }

  return out;
}

// ============================================================================
// 18. CHUNKED VARIANTS FOR EVERY SOA KERNEL
// ============================================================================
export async function soaDualAddChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualAddChunk(s, e) {
    for (let i = s; i < e; i++) {
      out.v[i] = a.v[i] + b.v[i];
      out.d[i] = a.d[i] + b.d[i];
    }
  });
  return out;
}

export async function soaDualSubChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualSubChunk(s, e) {
    for (let i = s; i < e; i++) {
      out.v[i] = a.v[i] - b.v[i];
      out.d[i] = a.d[i] - b.d[i];
    }
  });
  return out;
}

export async function soaDualMulChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualMulChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i], bv = b.v[i];
      out.d[i] = av * b.d[i] + a.d[i] * bv;
      out.v[i] = av * bv;
    }
  });
  return out;
}

export async function soaDualDivChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualDivChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i], bv = b.v[i];
      const inv = 1 / bv;
      out.d[i] = (a.d[i] * bv - av * b.d[i]) * inv * inv;
      out.v[i] = av * inv;
    }
  });
  return out;
}

export async function soaDualScaleChunked(out, a, s, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(s) ? s : null;
  await chunkedBudget(n, cs, ye, budget, function dualScaleChunk(st, en) {
    for (let i = st; i < en; i++) {
      const k = arr ? s[i] : s;
      out.v[i] = a.v[i] * k;
      out.d[i] = a.d[i] * k;
    }
  });
  return out;
}

export async function soaDualPowChunked(out, a, e, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(e) ? e : null;
  await chunkedBudget(n, cs, ye, budget, function dualPowChunk(s, en) {
    for (let i = s; i < en; i++) {
      const p = arr ? e[i] : e;
      const av = a.v[i];
      out.d[i] = p * Math.pow(av, p - 1) * a.d[i];
      out.v[i] = Math.pow(av, p);
    }
  });
  return out;
}

export async function soaDualSinChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualSinChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i];
      out.d[i] = Math.cos(av) * a.d[i];
      out.v[i] = Math.sin(av);
    }
  });
  return out;
}

export async function soaDualCosChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualCosChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i];
      out.d[i] = -Math.sin(av) * a.d[i];
      out.v[i] = Math.cos(av);
    }
  });
  return out;
}

export async function soaDualExpChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualExpChunk(s, e) {
    for (let i = s; i < e; i++) {
      const ex = Math.exp(a.v[i]);
      out.v[i] = ex;
      out.d[i] = ex * a.d[i];
    }
  });
  return out;
}

export async function soaDualLogChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualLogChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i];
      out.d[i] = a.d[i] / av;
      out.v[i] = Math.log(av);
    }
  });
  return out;
}

export async function soaDualSqrtChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualSqrtChunk(s, e) {
    for (let i = s; i < e; i++) {
      const sq = Math.sqrt(Math.max(0, a.v[i]));
      out.v[i] = sq;
      out.d[i] = a.d[i] / (2 * (sq > EPSILON ? sq : EPSILON));
    }
  });
  return out;
}

export async function soaDualTanhChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function dualTanhChunk(s, e) {
    for (let i = s; i < e; i++) {
      const t = Math.tanh(a.v[i]);
      out.v[i] = t;
      out.d[i] = (1 - t * t) * a.d[i];
    }
  });
  return out;
}

export async function soaDualLerpChunked(out, a, b, t, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(t) ? t : null;
  await chunkedBudget(n, cs, ye, budget, function dualLerpChunk(s, e) {
    for (let i = s; i < e; i++) {
      const k = arr ? t[i] : t;
      out.v[i] = a.v[i] + (b.v[i] - a.v[i]) * k;
      out.d[i] = a.d[i] + (b.d[i] - a.d[i]) * k;
    }
  });
  return out;
}

export async function soaTriAddChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triAddChunk(s, e) {
    for (let i = s; i < e; i++) {
      out.v[i] = a.v[i] + b.v[i];
      out.dx[i] = a.dx[i] + b.dx[i];
      out.dy[i] = a.dy[i] + b.dy[i];
      out.dz[i] = a.dz[i] + b.dz[i];
    }
  });
  return out;
}

export async function soaTriSubChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triSubChunk(s, e) {
    for (let i = s; i < e; i++) {
      out.v[i] = a.v[i] - b.v[i];
      out.dx[i] = a.dx[i] - b.dx[i];
      out.dy[i] = a.dy[i] - b.dy[i];
      out.dz[i] = a.dz[i] - b.dz[i];
    }
  });
  return out;
}

export async function soaTriMulChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triMulChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i], bv = b.v[i];
      out.dx[i] = av * b.dx[i] + a.dx[i] * bv;
      out.dy[i] = av * b.dy[i] + a.dy[i] * bv;
      out.dz[i] = av * b.dz[i] + a.dz[i] * bv;
      out.v[i] = av * bv;
    }
  });
  return out;
}

export async function soaTriDivChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triDivChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i], bv = b.v[i];
      const inv = 1 / bv;
      const inv2 = inv * inv;
      out.dx[i] = (a.dx[i] * bv - av * b.dx[i]) * inv2;
      out.dy[i] = (a.dy[i] * bv - av * b.dy[i]) * inv2;
      out.dz[i] = (a.dz[i] * bv - av * b.dz[i]) * inv2;
      out.v[i] = av * inv;
    }
  });
  return out;
}

export async function soaTriScaleChunked(out, a, s, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(s) ? s : null;

  await chunkedBudget(n, cs, ye, budget, function triScaleChunk(start, end) {
    for (let i = start; i < end; i++) {
      const k = arr ? s[i] : s;
      out.v[i] = a.v[i] * k;
      out.dx[i] = a.dx[i] * k;
      out.dy[i] = a.dy[i] * k;
      out.dz[i] = a.dz[i] * k;
    }
  });

  return out;
}

export async function soaTriPowChunked(out, a, e, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(e) ? e : null;
  await chunkedBudget(n, cs, ye, budget, function triPowChunk(s, en) {
    for (let i = s; i < en; i++) {
      const p = arr ? e[i] : e;
      const av = a.v[i];
      const f = p * Math.pow(av, p - 1);
      out.v[i] = Math.pow(av, p);
      out.dx[i] = f * a.dx[i];
      out.dy[i] = f * a.dy[i];
      out.dz[i] = f * a.dz[i];
    }
  });
  return out;
}

export async function soaTriSinChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triSinChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i];
      const f = Math.cos(av);
      out.v[i] = Math.sin(av);
      out.dx[i] = f * a.dx[i];
      out.dy[i] = f * a.dy[i];
      out.dz[i] = f * a.dz[i];
    }
  });
  return out;
}

export async function soaTriCosChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triCosChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i];
      const f = -Math.sin(av);
      out.v[i] = Math.cos(av);
      out.dx[i] = f * a.dx[i];
      out.dy[i] = f * a.dy[i];
      out.dz[i] = f * a.dz[i];
    }
  });
  return out;
}

export async function soaTriExpChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triExpChunk(s, e) {
    for (let i = s; i < e; i++) {
      const ex = Math.exp(a.v[i]);
      out.v[i] = ex;
      out.dx[i] = ex * a.dx[i];
      out.dy[i] = ex * a.dy[i];
      out.dz[i] = ex * a.dz[i];
    }
  });
  return out;
}

export async function soaTriLogChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triLogChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i];
      const f = 1 / av;
      out.v[i] = Math.log(av);
      out.dx[i] = f * a.dx[i];
      out.dy[i] = f * a.dy[i];
      out.dz[i] = f * a.dz[i];
    }
  });
  return out;
}

export async function soaTriSqrtChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triSqrtChunk(s, e) {
    for (let i = s; i < e; i++) {
      const sq = Math.sqrt(Math.max(0, a.v[i]));
      const f = 1 / (2 * (sq > EPSILON ? sq : EPSILON));
      out.v[i] = sq;
      out.dx[i] = f * a.dx[i];
      out.dy[i] = f * a.dy[i];
      out.dz[i] = f * a.dz[i];
    }
  });
  return out;
}

export async function soaTriTanhChunked(out, a, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs, ye, budget, function triTanhChunk(s, e) {
    for (let i = s; i < e; i++) {
      const t = Math.tanh(a.v[i]);
      const f = 1 - t * t;
      out.v[i] = t;
      out.dx[i] = f * a.dx[i];
      out.dy[i] = f * a.dy[i];
      out.dz[i] = f * a.dz[i];
    }
  });
  return out;
}

export async function soaHyperMulChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  await chunkedBudget(n, cs || DEVICE_BUDGET.heavyChunkSize, ye, budget, function hyperMulChunk(s, e) {
    for (let i = s; i < e; i++) {
      const av = a.v[i], bv = b.v[i];
      out.d12[i] = a.d12[i] * bv + a.d1[i] * b.d2[i] + a.d2[i] * b.d1[i] + av * b.d12[i];
      out.d1[i] = a.d1[i] * bv + av * b.d1[i];
      out.d2[i] = a.d2[i] * bv + av * b.d2[i];
      out.v[i] = av * bv;
    }
  });
  return out;
}

export async function soaHyperScaleChunked(out, a, s, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  const arr = _isArr(s) ? s : null;
  await chunkedBudget(n, cs, ye, budget, function hyperScaleChunk(st, en) {
    for (let i = st; i < en; i++) {
      const k = arr ? s[i] : s;
      out.v[i] = a.v[i] * k;
      out.d1[i] = a.d1[i] * k;
      out.d2[i] = a.d2[i] * k;
      out.d12[i] = a.d12[i] * k;
    }
  });
  return out;
}

export async function soaMultiMulChunked(out, a, b, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  const dim = out.dim;
  await chunkedBudget(n, cs || DEVICE_BUDGET.heavyChunkSize, ye, budget, function multiMulChunk(s, e) {
    for (let d = 0; d < dim; d++) {
      const og = out.g[d], ag = a.g[d], bg = b.g[d];

      for (let i = s; i < e; i++) {
        og[i] = a.v[i] * bg[i] + ag[i] * b.v[i];
      }
    }

    for (let i = s; i < e; i++) {
      out.v[i] = a.v[i] * b.v[i];
    }
  });
  return out;
}

export async function soaMultiScaleChunked(out, a, s, count, cs, ye, budget) {
  const n = count === undefined ? out.count : count | 0;
  const dim = out.dim;
  const arr = _isArr(s) ? s : null;
  await chunkedBudget(n, cs, ye, budget, function multiScaleChunk(st, en) {
    for (let d = 0; d < dim; d++) {
      const og = out.g[d], ag = a.g[d];

      for (let i = st; i < en; i++) {
        og[i] = ag[i] * (arr ? s[i] : s);
      }
    }

    for (let i = st; i < en; i++) {
      out.v[i] = a.v[i] * (arr ? s[i] : s);
    }
  });
  return out;
}

// ============================================================================
// 19. BATCH DOMAIN SOA (noise gradient / terrain normal / curve derivative)
// ============================================================================
export function soaNoiseGradient(out4, xs, ys, zs, count, options) {
  options = options || {};
  const n = count === undefined ? xs.length : count | 0;
  const scale = safeNumber(options.scale, 1);

  for (let i = 0; i < n; i++) {
    fbm3AD(_hOut, xs[i] * scale, ys[i] * scale, zs[i] * scale, options.octaves, options.lacunarity, options.gain);
    const o = i * 4;
    out4[o] = _hOut[0];
    out4[o + 1] = _hOut[1] * scale;
    out4[o + 2] = _hOut[2] * scale;
    out4[o + 3] = _hOut[3] * scale;
  }

  return out4;
}

export async function soaNoiseGradientChunked(out4, xs, ys, zs, count, options, cs, ye, budget) {
  options = options || {};
  const n = count === undefined ? xs.length : count | 0;
  const scale = safeNumber(options.scale, 1);

  await chunkedBudget(n, cs || DEVICE_BUDGET.heavyChunkSize, ye, budget, function noiseGradChunk(s, e) {
    for (let i = s; i < e; i++) {
      fbm3AD(_hOut, xs[i] * scale, ys[i] * scale, zs[i] * scale, options.octaves, options.lacunarity, options.gain);
      const o = i * 4;
      out4[o] = _hOut[0];
      out4[o + 1] = _hOut[1] * scale;
      out4[o + 2] = _hOut[2] * scale;
      out4[o + 3] = _hOut[3] * scale;
    }
  });

  return out4;
}

export function soaTerrainNormal(out3, xs, zs, count, options) {
  options = options || {};
  const n = count === undefined ? xs.length : count | 0;

  for (let i = 0; i < n; i++) {
    terrainNormalAD(_hC, xs[i], zs[i], options);
    const o = i * 3;
    out3[o] = _hC[0];
    out3[o + 1] = _hC[1];
    out3[o + 2] = _hC[2];
  }

  return out3;
}

export async function soaTerrainNormalChunked(out3, xs, zs, count, options, cs, ye, budget) {
  options = options || {};
  const n = count === undefined ? xs.length : count | 0;

  await chunkedBudget(n, cs || DEVICE_BUDGET.heavyChunkSize, ye, budget, function terrainChunk(s, e) {
    for (let i = s; i < e; i++) {
      terrainNormalAD(_hC, xs[i], zs[i], options);
      const o = i * 3;
      out3[o] = _hC[0];
      out3[o + 1] = _hC[1];
      out3[o + 2] = _hC[2];
    }
  });

  return out3;
}

export function soaCurveDerivative(out, ts, count, fn) {
  const n = count === undefined ? ts.length : count | 0;

  for (let i = 0; i < n; i++) {
    derivativeValue(_hOut, fn, ts[i]);
    out[i * 2] = _hOut[0];
    out[i * 2 + 1] = _hOut[1];
  }

  return out;
}

export async function soaCurveDerivativeChunked(out, ts, count, fn, cs, ye, budget) {
  const n = count === undefined ? ts.length : count | 0;

  await chunkedBudget(n, cs, ye, budget, function curveChunk(s, e) {
    for (let i = s; i < e; i++) {
      derivativeValue(_hOut, fn, ts[i]);
      out[i * 2] = _hOut[0];
      out[i * 2 + 1] = _hOut[1];
    }
  });

  return out;
}

export function soaFieldGradient3(out, fn, xs, ys, zs, count) {
  const n = count === undefined ? xs.length : count | 0;

  for (let i = 0; i < n; i++) {
    gradientValue3(_hOut, fn, xs[i], ys[i], zs[i]);
    const o = i * 4;
    out[o] = _hOut[0];
    out[o + 1] = _hOut[1];
    out[o + 2] = _hOut[2];
    out[o + 3] = _hOut[3];
  }

  return out;
}

export async function soaFieldGradient3Chunked(out, fn, xs, ys, zs, count, cs, ye, budget) {
  const n = count === undefined ? xs.length : count | 0;

  await chunkedBudget(n, cs || DEVICE_BUDGET.heavyChunkSize, ye, budget, function fieldChunk(s, e) {
    for (let i = s; i < e; i++) {
      gradientValue3(_hOut, fn, xs[i], ys[i], zs[i]);
      const o = i * 4;
      out[o] = _hOut[0];
      out[o + 1] = _hOut[1];
      out[o + 2] = _hOut[2];
      out[o + 3] = _hOut[3];
    }
  });

  return out;
}

// ============================================================================
// 20. SCRATCH POOL
// ============================================================================
export class DualScratch {
  constructor(size) {
    this.size = 0;
    this._dtype = null;
    this.a = null;
    this.b = null;
    this.c = null;
    this.d = null;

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
    releaseTypedArray(this.d);

    this.a = acquireTypedArray(T, size);
    this.b = acquireTypedArray(T, size);
    this.c = acquireTypedArray(T, size);
    this.d = acquireTypedArray(T, size);
    this.size = size;
    this._dtype = T;

    return this;
  }

  reset() {
    if (this.a) { this.a.fill(0); }
    if (this.b) { this.b.fill(0); }
    if (this.c) { this.c.fill(0); }
    if (this.d) { this.d.fill(0); }
    return this;
  }

  static acquire(size) {
    const pool = DualScratch._warm;
    let s;

    if (pool.length > 0) {
      s = pool.pop();
    } else {
      s = new DualScratch(0);
    }

    s.ensure(size || 0);
    return s;
  }

  static release(s) {
    if (s && DualScratch._warm.length < DualScratch.MAX_POOLED) {
      DualScratch._warm.push(s);
    }
  }

  static resetWarmPool() {
    for (let i = 0; i < DualScratch._warm.length; i++) {
      const s = DualScratch._warm[i];
      releaseTypedArray(s.a);
      releaseTypedArray(s.b);
      releaseTypedArray(s.c);
      releaseTypedArray(s.d);
    }

    DualScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      DualScratch._warm.push(new DualScratch(256));
    }
  }
}

DualScratch._warm = [];
DualScratch.MAX_POOLED = 16;

(function warmDualScratch() {
  for (let i = 0; i < 4; i++) {
    DualScratch._warm.push(new DualScratch(256));
  }
})();

export function acquireDualScratch(size) {
  return DualScratch.acquire(size);
}

export function releaseDualScratch(s) {
  DualScratch.release(s);
}

export function acquireSeedVector(dim) {
  const n = Math.max(1, Math.min(MULTI_DUAL_CAPACITY, dim | 0));

  if (_seedPool.length > 0) {
    const s = _seedPool.pop();

    if (s.length === n) {
      s.fill(0);
      return s;
    }
  }

  return new Float64Array(n);
}

export function releaseSeedVector(s) {
  if (s && _seedPool.length < SEED_POOL_MAX) {
    s.fill(0);
    _seedPool.push(s);
  }
}

export function createDualPool(capacity) {
  return createPool(
    function dualFactory() { return new Dual(0, 0); },
    capacity || 256,
    function resetDual(d) { d.v = 0; d.d = 0; }
  );
}

export function createTriDualPool(capacity) {
  return createPool(
    function triFactory() { return new TriDual(0, 0, 0, 0); },
    capacity || 128,
    function resetTri(t) { t.v = 0; t.dx = 0; t.dy = 0; t.dz = 0; }
  );
}

export function createHyperDualPool(capacity) {
  return createPool(
    function hyperFactory() { return new HyperDual(0, 0, 0, 0); },
    capacity || 64,
    function resetHyper(h) { h.v = 0; h.d1 = 0; h.d2 = 0; h.d12 = 0; }
  );
}

export function createMultiDualPool(capacity, dim) {
  const d = Math.max(1, Math.min(MULTI_DUAL_CAPACITY, dim || MULTI_DUAL_CAPACITY));

  return createPool(
    function multiFactory() { return new MultiDual(d, 0); },
    capacity || 32,
    function resetMulti(m) { m.v = 0; m.g.fill(0); }
  );
}

export function createSeedPool(capacity, dim) {
  const d = Math.max(1, Math.min(MULTI_DUAL_CAPACITY, dim || MULTI_DUAL_CAPACITY));

  return createPool(
    function seedFactory() { return new Float64Array(d); },
    capacity || 64,
    function resetSeed(s) { s.fill(0); }
  );
}

export function createADScratchPool(capacity) {
  return createPool(
    function adScratchFactory() { return new DualScratch(0); },
    capacity || 16,
    function resetADScratch(s) { s.reset(); }
  );
}

export function createSOAPool(kind, capacity) {
  const k = kind === undefined ? AD_DUAL : kind | 0;

  return createPool(
    function soaFactory() {
      if (k === AD_TRI_DUAL) { return createTriDualSOA(0); }
      if (k === AD_HYPER_DUAL) { return createHyperDualSOA(0); }
      if (k === AD_MULTI_DUAL) { return createMultiDualSOA(0, MULTI_DUAL_CAPACITY); }
      return createDualSOA(0);
    },
    capacity || 8,
    function resetSOA(s) {
      for (let i = 0; i < s.arrays.length; i++) {
        s.arrays[i].fill(0);
      }
    }
  );
}

export function clearObjectPools() {
  _dualPool.length = 0;
  _triPool.length = 0;
  _hyperPool.length = 0;
  _multiPool.length = 0;
  _seedPool.length = 0;
  _rangePool.length = 0;
}

export function warmObjectPools(dualCount, triCount, hyperCount, multiCount) {
  const nd = dualCount === undefined ? 256 : dualCount | 0;
  const nt = triCount === undefined ? 128 : triCount | 0;
  const nh = hyperCount === undefined ? 64 : hyperCount | 0;
  const nm = multiCount === undefined ? 32 : multiCount | 0;

  for (let i = _dualPool.length; i < nd && i < DUAL_POOL_MAX; i++) {
    _dualPool.push(new Dual(0, 0));
  }

  for (let i = _triPool.length; i < nt && i < TRI_POOL_MAX; i++) {
    _triPool.push(new TriDual(0, 0, 0, 0));
  }

  for (let i = _hyperPool.length; i < nh && i < HYPER_POOL_MAX; i++) {
    _hyperPool.push(new HyperDual(0, 0, 0, 0));
  }

  for (let i = _multiPool.length; i < nm && i < MULTI_POOL_MAX; i++) {
    _multiPool.push(new MultiDual(MULTI_DUAL_CAPACITY, 0));
  }
}

// ============================================================================
// 21. GPU ATTRIBUTE BRIDGE (three.js r185)
// ============================================================================
const BufferAttributeClass = _pickClass(coreBufferAttribute, "BufferAttribute");
const InstancedBufferAttributeClass = _pickClass(coreInstancedAttribute, "InstancedBufferAttribute");
const BufferGeometryClass = _pickClass(coreGeometry, "BufferGeometry");
const EventDispatcherClass = _pickClass(coreEvents, "EventDispatcher");
const LayersClass = _pickClass(coreLayers, "Layers");
const TimerClass = _pickClass(coreTimer, "Timer");

export function flagADUpload(attr, count, itemSize) {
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

export function createADAttribute(count, itemSize, options) {
  options = options || {};
  const n = Math.max(0, count | 0);
  const st = Math.max(1, itemSize | 0);
  const array = acquireTypedArray(Float32Array, n * st);
  const instanced = options.instanced !== false;
  const Ctor = instanced && InstancedBufferAttributeClass
    ? InstancedBufferAttributeClass
    : BufferAttributeClass;

  if (Ctor) {
    const attr = Ctor === InstancedBufferAttributeClass
      ? new Ctor(array, st, false, 1)
      : new Ctor(array, st, false);

    if (typeof attr.setUsage === "function") {
      attr.setUsage(options.usage === undefined ? DynamicDrawUsage : options.usage);
    }

    return attr;
  }

  return {
    array: array,
    itemSize: st,
    count: n,
    normalized: false,
    usage: options.usage === undefined ? DynamicDrawUsage : options.usage,
    updateRanges: [],
    version: 0,
    needsUpdate: false,
    addUpdateRange: function addRange(s, c) { this.updateRanges.push(createRange(s, c)); },
    clearUpdateRanges: function clearRanges() { releaseRanges(this.updateRanges); },
    setUsage: function setUsage(u) { this.usage = u; return this; }
  };
}

export function streamDualSOA(valueAttr, derivAttr, soa, count, options) {
  options = options || {};
  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  let written = 0;

  if (valueAttr && valueAttr.array) {
    const flat = valueAttr.array;
    const st = valueAttr.itemSize || 1;
    const off = options.valueOffset === undefined ? 0 : options.valueOffset | 0;
    const scale = options.valueScale === undefined ? 1 : options.valueScale;

    for (let i = 0; i < n; i++) {
      flat[off + i * st] = soa.v[i] * scale;
    }

    flagADUpload(valueAttr, n, st);
    written = n;
  }

  if (derivAttr && derivAttr.array) {
    const flat = derivAttr.array;
    const st = derivAttr.itemSize || 1;
    const off = options.derivOffset === undefined ? 0 : options.derivOffset | 0;
    const scale = options.derivScale === undefined ? 1 : options.derivScale;

    for (let i = 0; i < n; i++) {
      flat[off + i * st] = soa.d[i] * scale;
    }

    flagADUpload(derivAttr, n, st);
    written = n;
  }

  return written;
}

export function streamTriGradientToAttribute(attr, soa, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 3);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = soa.dx[i] * scale;

    if (st > 1) {
      flat[o + 1] = soa.dy[i] * scale;
    }

    if (st > 2) {
      flat[o + 2] = soa.dz[i] * scale;
    }

    if (st > 3) {
      flat[o + 3] = 1;
    }
  }

  flagADUpload(attr, n, st);
  return n;
}

export function streamTriValueAndGradientToAttribute(attr, soa, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 4);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = soa.v[i];

    if (st > 1) {
      flat[o + 1] = soa.dx[i] * scale;
    }

    if (st > 2) {
      flat[o + 2] = soa.dy[i] * scale;
    }

    if (st > 3) {
      flat[o + 3] = soa.dz[i] * scale;
    }
  }

  flagADUpload(attr, n, st);
  return n;
}

export function streamHyperToAttribute(attr, soa, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 4);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = soa.v[i];

    if (st > 1) {
      flat[o + 1] = soa.d1[i];
    }

    if (st > 2) {
      flat[o + 2] = soa.d2[i];
    }

    if (st > 3) {
      flat[o + 3] = soa.d12[i];
    }
  }

  flagADUpload(attr, n, st);
  return n;
}

export function streamMultiGradientToAttribute(attr, soa, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const dim = options.dim === undefined ? soa.dim : Math.min(options.dim | 0, soa.dim);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || dim);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    for (let d = 0; d < dim && d < st; d++) {
      flat[o + d] = soa.g[d][i] * scale;
    }
  }

  flagADUpload(attr, n, st);
  return n;
}

export function streamNormalsToGeometry(geometry, normals, count, name) {
  if (!geometry || typeof geometry.setAttribute !== "function") {
    return 0;
  }

  const n = Math.max(0, count | 0);
  const array = acquireTypedArray(Float32Array, n * 3);

  for (let i = 0; i < n * 3 && i < normals.length; i++) {
    array[i] = normals[i];
  }

  if (BufferAttributeClass) {
    const attr = new BufferAttributeClass(array, 3, false);

    if (typeof attr.setUsage === "function") {
      attr.setUsage(DynamicDrawUsage);
    }

    geometry.setAttribute(name || "normal", attr);
  }

  return n;
}

export function streamHeightsToGeometry(geometry, soa, count, name) {
  if (!geometry || typeof geometry.setAttribute !== "function") {
    return 0;
  }

  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const array = acquireTypedArray(Float32Array, n);

  for (let i = 0; i < n; i++) {
    array[i] = soa.v[i];
  }

  if (BufferAttributeClass) {
    geometry.setAttribute(name || "height", new BufferAttributeClass(array, 1, false));
  }

  return n;
}

export function createADGeometry(options) {
  options = options || {};

  if (!BufferGeometryClass) {
    return null;
  }

  const geometry = new BufferGeometryClass();
  const count = options.count === undefined ? 0 : options.count | 0;

  if (count > 0) {
    if (options.gradient !== false) {
      geometry.setAttribute("adGradient", createADAttribute(count, 3, options));
    }

    if (options.value === true) {
      geometry.setAttribute("adValue", createADAttribute(count, 1, options));
    }

    if (options.secondOrder === true) {
      geometry.setAttribute("adHessian", createADAttribute(count, 4, options));
    }
  }

  return geometry;
}

// ============================================================================
// 22. BATCH STATE
// ============================================================================
export class DualBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = Math.max(0, count | 0);
    this.kind = options.kind === undefined ? AD_DUAL : options.kind | 0;
    this.dim = options.dim === undefined ? 3 : Math.max(1, Math.min(MULTI_DUAL_CAPACITY, options.dim | 0));
    this._dtype = options.ArrayType || getArrayType();
    this.events = EventDispatcherClass ? new EventDispatcherClass() : null;
    this.layers = LayersClass ? new LayersClass() : { mask: 1 };
    this.timer = null;
    this.time = 0;
    this.frame = 0;
    this.dirtyStart = 0;
    this.dirtyEnd = this.count;

    if (this.kind === AD_TRI_DUAL) {
      this.soa = createTriDualSOA(this.count, { ArrayType: this._dtype });
    } else if (this.kind === AD_HYPER_DUAL) {
      this.soa = createHyperDualSOA(this.count, { ArrayType: this._dtype });
    } else if (this.kind === AD_MULTI_DUAL) {
      this.soa = createMultiDualSOA(this.count, this.dim, { ArrayType: this._dtype });
    } else {
      this.soa = createDualSOA(this.count, { ArrayType: this._dtype });
    }

    this._tracked = options.track !== false;

    if (this._tracked) {
      trackAD(this);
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

  resize(needed) {
    ensureADCapacity(this.soa, needed);
    this.count = this.soa.count;
    return this;
  }

  seedScalar(values, derivs, count) {
    if (this.kind !== AD_DUAL) {
      return this;
    }

    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const dv = this.soa.v;
    const dd = this.soa.d;

    for (let i = 0; i < n; i++) {
      dv[i] = values[i];
      dd[i] = derivs ? derivs[i] : 1;
    }

    return this.markDirty(0, n);
  }

  seedConstant(values, count) {
    return this.seedScalar(values, null, count);
  }

  seedTri(values, axis, count) {
    if (this.kind !== AD_TRI_DUAL) {
      return this;
    }

    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const a = axis === undefined ? 0 : axis | 0;
    const s = this.soa;

    for (let i = 0; i < n; i++) {
      s.v[i] = values[i];
      s.dx[i] = a === 0 ? 1 : 0;
      s.dy[i] = a === 1 ? 1 : 0;
      s.dz[i] = a === 2 ? 1 : 0;
    }

    return this.markDirty(0, n);
  }

  seedTriPosition(xs, ys, zs, count) {
    if (this.kind !== AD_TRI_DUAL) {
      return this;
    }

    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const s = this.soa;

    for (let i = 0; i < n; i++) {
      s.v[i] = xs[i];
      s.dx[i] = ys ? ys[i] : 0;
      s.dy[i] = zs ? zs[i] : 0;
      s.dz[i] = 0;
    }

    return this.markDirty(0, n);
  }

  seedHyper(values, mode, count) {
    if (this.kind !== AD_HYPER_DUAL) {
      return this;
    }

    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const m = mode === undefined ? 0 : mode | 0;
    const s = this.soa;

    for (let i = 0; i < n; i++) {
      s.v[i] = values[i];
      s.d1[i] = (m === 0 || m === 2) ? 1 : 0;
      s.d2[i] = (m === 1 || m === 2) ? 1 : 0;
      s.d12[i] = 0;
    }

    return this.markDirty(0, n);
  }

  seedMulti(values, index, count) {
    if (this.kind !== AD_MULTI_DUAL) {
      return this;
    }

    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const idx = index === undefined ? 0 : index | 0;
    const s = this.soa;

    for (let d = 0; d < s.dim; d++) {
      const g = s.g[d];
      const fill = d === idx ? 1 : 0;

      for (let i = 0; i < n; i++) {
        g[i] = fill;
      }
    }

    for (let i = 0; i < n; i++) {
      s.v[i] = values[i];
    }

    return this.markDirty(0, n);
  }

  gradientMagnitude(out, count) {
    if (this.kind === AD_TRI_DUAL) {
      return soaTriGradientMagnitude(out, this.soa, count);
    }

    if (this.kind === AD_MULTI_DUAL) {
      return soaMultiGradientMagnitude(out, this.soa, count);
    }

    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      out[i] = Math.abs(this.soa.d[i]);
    }

    return out;
  }

  uploadTo(valueAttr, derivAttr, count, options) {
    if (this.kind === AD_DUAL) {
      return streamDualSOA(valueAttr, derivAttr, this.soa, count, options);
    }

    if (this.kind === AD_TRI_DUAL) {
      return streamTriGradientToAttribute(valueAttr, this.soa, count, options);
    }

    if (this.kind === AD_HYPER_DUAL) {
      return streamHyperToAttribute(valueAttr, this.soa, count, options);
    }

    return streamMultiGradientToAttribute(valueAttr, this.soa, count, options);
  }

  reset() {
    for (let i = 0; i < this.soa.arrays.length; i++) {
      this.soa.arrays[i].fill(0);
    }

    this.time = 0;
    this.frame = 0;
    return this.clearDirty();
  }

  migrate(targetPrecision) {
    migrateADSOA(this.soa, targetPrecision);
    this._dtype = this.soa._dtype;
    return this;
  }

  toTransferable(options) {
    return adBatchToTransferable(this, options);
  }

  stats() {
    return {
      count: this.count,
      kind: this.kind,
      dim: this.dim,
      frame: this.frame,
      time: this.time,
      channels: this.soa.arrays.length,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    releaseADSOA(this.soa);

    if (this._tracked) {
      untrackAD(this);
      this._tracked = false;
    }

    this.emit("dispose", null);
    return this;
  }
}

export function createDualBatch(count, options) {
  return new DualBatchState(count, options);
}

export function createTriDualBatch(count, options) {
  const opts = options || {};
  opts.kind = AD_TRI_DUAL;
  return new DualBatchState(count, opts);
}

export function createHyperDualBatch(count, options) {
  const opts = options || {};
  opts.kind = AD_HYPER_DUAL;
  return new DualBatchState(count, opts);
}

export function createMultiDualBatch(count, dim, options) {
  const opts = options || {};
  opts.kind = AD_MULTI_DUAL;
  opts.dim = dim;
  return new DualBatchState(count, opts);
}

function trackAD(state) {
  if (!state) {
    return state;
  }

  if (_trackedADStates.indexOf(state) === -1) {
    _trackedADStates.push(state);
  }

  return state;
}

function untrackAD(state) {
  const i = _trackedADStates.indexOf(state);

  if (i !== -1) {
    _trackedADStates.splice(i, 1);
  }

  return state;
}

function clearTrackedAD() {
  _trackedADStates.length = 0;
}

function getTrackedAD() {
  return _trackedADStates;
}

function migrateAllADStates(targetPrecision) {
  for (let i = 0; i < _trackedADStates.length; i++) {
    try {
      _trackedADStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[059_dual-numbers] migration failed", error);
    }
  }
}

// ============================================================================
// 23. ZERO-COPY TRANSFERABLE PACKETS
// ============================================================================
function _align(offset, alignment) {
  const rem = offset % alignment;
  return rem === 0 ? offset : offset + (alignment - rem);
}

export function adBatchToTransferable(batch, options) {
  options = options || {};
  const soa = batch.soa;
  const n = batch.count | 0;
  const code = _valueTypeCode(soa.v);
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);
  const channels = soa.arrays.length;

  const dataOffset = _align(AD_HEADER_BYTES, bpe);
  const total = dataOffset + n * channels * bpe;
  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, AD_HEADER_INTS);

  header[0] = AD_MAGIC;
  header[1] = AD_VERSION;
  header[2] = n;
  header[3] = batch.kind;
  header[4] = channels;
  header[5] = code;
  header[6] = batch.dim;
  header[7] = dataOffset;
  header[8] = 0;
  header[9] = 0;
  header[10] = 0;
  header[11] = 0;

  const view = new T(buffer, dataOffset, n * channels);

  for (let c = 0; c < channels; c++) {
    const src = soa.arrays[c];

    for (let i = 0; i < n; i++) {
      view[i * channels + c] = src[i];
    }
  }

  return {
    buffer: buffer,
    count: n,
    kind: batch.kind,
    dim: batch.dim,
    channels: channels,
    valueType: code,
    transferable: [buffer]
  };
}

export function adBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, AD_HEADER_INTS);

  if (header[0] !== AD_MAGIC) {
    throw new Error("adBatchFromTransferable: bad magic");
  }

  if (header[1] !== AD_VERSION) {
    throw new Error("adBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const kind = header[3];
  const channels = header[4];
  const code = header[5];
  const dim = header[6];
  const dataOffset = header[7];
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;
  opts.kind = kind;
  opts.dim = dim;

  const batch = new DualBatchState(n, opts);
  const view = new T(buffer, dataOffset, n * channels);
  const targetChannels = batch.soa.arrays.length;

  for (let c = 0; c < channels && c < targetChannels; c++) {
    const dst = batch.soa.arrays[c];

    for (let i = 0; i < n; i++) {
      dst[i] = view[i * channels + c];
    }
  }

  return batch.clearDirty();
}

export function createADPacketPool(capacity) {
  return createPool(
    function adPacketFactory() {
      return { buffer: null, count: 0, kind: AD_DUAL, dim: 3, channels: 2, valueType: VT_F32, transferable: null };
    },
    capacity || 8,
    function resetADPacket(p) {
      p.buffer = null;
      p.count = 0;
      p.transferable = null;
    }
  );
}

// ============================================================================
// 24. FIXED-STEP AD STREAM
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

export function createADStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 4096;

  const scheduler = createFixedStepScheduler(options.hz || 60, function adFixedStep(dt) {
    batch.time += dt;
    batch.frame++;

    if (typeof generator === "function") {
      generator(batch, dt, chunkSize);
    }

    batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  }, options.maxSteps || 8);

  return {
    batch: batch,
    scheduler: scheduler,
    step: function adStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function adStreamReset() {
      scheduler.reset();
      batch.reset();
      return this;
    },
    get time() { return batch.time; },
    get frame() { return batch.frame; }
  };
}

export async function runADBatchChunked(batch, generator, options) {
  options = options || {};
  const n = batch.count;
  const cs = options.chunkSize || DEVICE_BUDGET.chunkSize;
  const ye = options.yieldEvery || DEVICE_BUDGET.yieldEvery;
  const budget = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;
  const dt = safeNumber(options.dt, 1 / 60);

  batch.time += dt;
  batch.frame++;

  await chunkedBudget(n, cs, ye, budget, function adBatchChunk(start, end) {
    if (typeof generator === "function") {
      generator(batch, dt, start, end);
    }
  });

  batch.markDirty(0, n);
  batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  return batch;
}

export function createADWorkerPool(size) {
  return createPool(
    function adWorkerFactory() {
      return { busy: false, id: Math.random().toString(36).slice(2), packet: null };
    },
    size || 4,
    function resetADWorker(w) {
      w.busy = false;
      w.packet = null;
    }
  );
}

export function createGradientStream(count, fn, options) {
  options = options || {};
  const batch = createTriDualBatch(count, options);
  const xs = options.xs || acquireTypedArray(Float64Array, count);
  const ys = options.ys || acquireTypedArray(Float64Array, count);
  const zs = options.zs || acquireTypedArray(Float64Array, count);
  const out = options.out || acquireTypedArray(Float32Array, count * 4);
  let cursor = 0;

  const scheduler = createFixedStepScheduler(options.hz || 60, function gradientFixedStep() {
    if (cursor >= count) {
      return;
    }

    const end = Math.min(cursor + (options.chunkSize || DEVICE_BUDGET.heavyChunkSize), count);

    for (let i = cursor; i < end; i++) {
      gradientValue3(_hOut, fn, xs[i], ys[i], zs[i]);
      const o = i * 4;
      out[o] = _hOut[0];
      out[o + 1] = _hOut[1];
      out[o + 2] = _hOut[2];
      out[o + 3] = _hOut[3];
    }

    cursor = end;
  }, options.maxSteps || 8);

  return {
    batch: batch,
    out: out,
    scheduler: scheduler,
    step: function gradientStreamStep(dtMs) {
      scheduler.step(dtMs);
      return out;
    },
    isDone: function gradientStreamIsDone() {
      return cursor >= count;
    },
    reset: function gradientStreamReset() {
      cursor = 0;
      scheduler.reset();
      return this;
    }
  };
}

// ============================================================================
// 25. NAMESPACES
// ============================================================================
export const dual = {
  Dual: Dual,
  set: dualSet,
  add: dualAdd,
  sub: dualSub,
  mul: dualMul,
  div: dualDiv,
  scale: dualScale,
  pow: dualPow,
  negate: dualNegate,
  abs: dualAbs,
  reciprocal: dualReciprocal,
  min: dualMin,
  max: dualMax,
  lerp: dualLerp,
  clamp: dualClamp,
  sin: dualSin,
  cos: dualCos,
  tan: dualTan,
  asin: dualAsin,
  acos: dualAcos,
  atan: dualAtan,
  atan2: dualAtan2,
  exp: dualExp,
  exp2: dualExp2,
  log: dualLog,
  log2: dualLog2,
  sqrt: dualSqrt,
  rsqrt: dualRsqrt,
  cbrt: dualCbrt,
  sinh: dualSinh,
  cosh: dualCosh,
  tanh: dualTanh,
  sigmoid: dualSigmoid,
  smoothstep: dualSmoothstep
};

export const tri = {
  TriDual: TriDual,
  set: triSet,
  add: triAdd,
  sub: triSub,
  mul: triMul,
  div: triDiv,
  scale: triScale,
  scaleAndAdd: triScaleAndAdd,
  pow: triPow,
  negate: triNegate,
  abs: triAbs,
  min: triMin,
  max: triMax,
  lerp: triLerp,
  sin: triSin,
  cos: triCos,
  tan: triTan,
  asin: triAsin,
  acos: triAcos,
  atan: triAtan,
  atan2: triAtan2,
  exp: triExp,
  log: triLog,
  sqrt: triSqrt,
  rsqrt: triRsqrt,
  sinh: triSinh,
  cosh: triCosh,
  tanh: triTanh,
  sigmoid: triSigmoid,
  smoothstep: triSmoothstep
};

export const hyper = {
  HyperDual: HyperDual,
  set: hyperSet,
  add: hyperAdd,
  sub: hyperSub,
  mul: hyperMul,
  div: hyperDiv,
  scale: hyperScale,
  pow: hyperPow,
  apply: hyperApply,
  sin: hyperSin,
  cos: hyperCos,
  tan: hyperTan,
  exp: hyperExp,
  log: hyperLog,
  sqrt: hyperSqrt,
  tanh: hyperTanh,
  sigmoid: hyperSigmoid
};

export const multi = {
  MultiDual: MultiDual,
  CAPACITY: MULTI_DUAL_CAPACITY,
  set: multiSet,
  add: multiAdd,
  sub: multiSub,
  mul: multiMul,
  div: multiDiv,
  scale: multiScale,
  pow: multiPow,
  apply: multiApply,
  sin: multiSin,
  cos: multiCos,
  exp: multiExp,
  log: multiLog,
  sqrt: multiSqrt,
  tanh: multiTanh
};

export const vectorAD = {
  dot3Full: dot3Full,
  cross3: cross3,
  cross3AD: cross3AD,
  length3AD: length3AD,
  distance3AD: distance3AD,
  normalize3AD: normalize3AD,
  reflect3AD: reflect3AD
};

export const drivers = {
  derivative: derivative,
  derivativeValue: derivativeValue,
  gradient3: gradient3,
  gradientValue3: gradientValue3,
  gradientN: gradientN,
  directionalDerivative: directionalDerivative,
  jacobian: jacobian,
  jacobianValues: jacobianValues,
  hessian2: hessian2,
  hessian3: hessian3,
  centralDifference: centralDifference,
  centralGradient3: centralGradient3,
  gradientError: gradientError
};

export const fields = {
  valueNoise3AD: valueNoise3AD,
  fbm3AD: fbm3AD,
  noiseGradientAD: noiseGradientAD,
  terrainNormalAD: terrainNormalAD,
  sdfNormalAD: sdfNormalAD,
  sdfCurvatureAD: sdfCurvatureAD,
  soaNoiseGradient: soaNoiseGradient,
  soaNoiseGradientChunked: soaNoiseGradientChunked,
  soaTerrainNormal: soaTerrainNormal,
  soaTerrainNormalChunked: soaTerrainNormalChunked,
  soaFieldGradient3: soaFieldGradient3,
  soaFieldGradient3Chunked: soaFieldGradient3Chunked
};

export const physicsAD = {
  ikForwardKinematics: ikForwardKinematics,
  ikJacobianAD: ikJacobianAD,
  ikGradientDescentStep: ikGradientDescentStep,
  nbodyPairPotentialAD: nbodyPairPotentialAD,
  nbodyAcceleration: nbodyAcceleration,
  nbodyAccelerationJacobian: nbodyAccelerationJacobian,
  curveVelocityAD: curveVelocityAD,
  bezierVelocityAD: bezierVelocityAD,
  springVelocityAD: springVelocityAD,
  soaCurveDerivative: soaCurveDerivative,
  soaCurveDerivativeChunked: soaCurveDerivativeChunked
};

export const soa = {
  createDual: createDualSOA,
  createTri: createTriDualSOA,
  createHyper: createHyperDualSOA,
  createMulti: createMultiDualSOA,
  ensureCapacity: ensureADCapacity,
  release: releaseADSOA,
  migrate: migrateADSOA,
  dualAdd: soaDualAdd,
  dualSub: soaDualSub,
  dualMul: soaDualMul,
  dualDiv: soaDualDiv,
  dualScale: soaDualScale,
  dualPow: soaDualPow,
  dualSin: soaDualSin,
  dualCos: soaDualCos,
  dualExp: soaDualExp,
  dualLog: soaDualLog,
  dualSqrt: soaDualSqrt,
  dualTanh: soaDualTanh,
  dualLerp: soaDualLerp,
  triAdd: soaTriAdd,
  triSub: soaTriSub,
  triMul: soaTriMul,
  triDiv: soaTriDiv,
  triScale: soaTriScale,
  triPow: soaTriPow,
  triSin: soaTriSin,
  triCos: soaTriCos,
  triExp: soaTriExp,
  triLog: soaTriLog,
  triSqrt: soaTriSqrt,
  triTanh: soaTriTanh,
  triGradientMagnitude: soaTriGradientMagnitude,
  triNormalFromGradient: soaTriNormalFromGradient,
  hyperAdd: soaHyperAdd,
  hyperSub: soaHyperSub,
  hyperMul: soaHyperMul,
  hyperDiv: soaHyperDiv,
  hyperScale: soaHyperScale,
  multiAdd: soaMultiAdd,
  multiSub: soaMultiSub,
  multiMul: soaMultiMul,
  multiScale: soaMultiScale,
  multiGradientMagnitude: soaMultiGradientMagnitude
};

export const soaChunked = {
  dualAdd: soaDualAddChunked,
  dualSub: soaDualSubChunked,
  dualMul: soaDualMulChunked,
  dualDiv: soaDualDivChunked,
  dualScale: soaDualScaleChunked,
  dualPow: soaDualPowChunked,
  dualSin: soaDualSinChunked,
  dualCos: soaDualCosChunked,
  dualExp: soaDualExpChunked,
  dualLog: soaDualLogChunked,
  dualSqrt: soaDualSqrtChunked,
  dualTanh: soaDualTanhChunked,
  dualLerp: soaDualLerpChunked,
  triAdd: soaTriAddChunked,
  triSub: soaTriSubChunked,
  triMul: soaTriMulChunked,
  triDiv: soaTriDivChunked,
  triScale: soaTriScaleChunked,
  triPow: soaTriPowChunked,
  triSin: soaTriSinChunked,
  triCos: soaTriCosChunked,
  triExp: soaTriExpChunked,
  triLog: soaTriLogChunked,
  triSqrt: soaTriSqrtChunked,
  triTanh: soaTriTanhChunked,
  hyperMul: soaHyperMulChunked,
  hyperScale: soaHyperScaleChunked,
  multiMul: soaMultiMulChunked,
  multiScale: soaMultiScaleChunked
};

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
  Scratch: DualScratch,
  acquireScratch: acquireDualScratch,
  releaseScratch: releaseDualScratch,
  acquireSeed: acquireSeedVector,
  releaseSeed: releaseSeedVector,
  createDualPool: createDualPool,
  createTriDualPool: createTriDualPool,
  createHyperDualPool: createHyperDualPool,
  createMultiDualPool: createMultiDualPool,
  createSeedPool: createSeedPool,
  createScratchPool: createADScratchPool,
  createSOAPool: createSOAPool,
  clearObjectPools: clearObjectPools,
  warmObjectPools: warmObjectPools,
  stats: poolStats
};

export const states = {
  Batch: DualBatchState,
  create: createDualBatch,
  createTri: createTriDualBatch,
  createHyper: createHyperDualBatch,
  createMulti: createMultiDualBatch,
  track: trackAD,
  untrack: untrackAD,
  clearTracked: clearTrackedAD,
  getTracked: getTrackedAD,
  migrateAll: migrateAllADStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const gpu = {
  flagUpload: flagADUpload,
  createAttribute: createADAttribute,
  createGeometry: createADGeometry,
  streamDual: streamDualSOA,
  streamTriGradient: streamTriGradientToAttribute,
  streamTriValueAndGradient: streamTriValueAndGradientToAttribute,
  streamHyper: streamHyperToAttribute,
  streamMultiGradient: streamMultiGradientToAttribute,
  streamNormals: streamNormalsToGeometry,
  streamHeights: streamHeightsToGeometry
};

export const transfer = {
  toTransferable: adBatchToTransferable,
  fromTransferable: adBatchFromTransferable,
  createPacketPool: createADPacketPool
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createADStream: createADStream,
  createGradientStream: createGradientStream,
  createADWorkerPool: createADWorkerPool,
  runChunked: runADBatchChunked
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
  approximation: approx,
  special: special
};

export const core = {
  EventDispatcher: EventDispatcherClass,
  Layers: LayersClass,
  Timer: TimerClass,
  BufferAttribute: BufferAttributeClass,
  InstancedBufferAttribute: InstancedBufferAttributeClass,
  BufferGeometry: BufferGeometryClass
};

export const namespace = {
  dual: dual,
  tri: tri,
  hyper: hyper,
  multi: multi,
  vectorAD: vectorAD,
  drivers: drivers,
  fields: fields,
  physicsAD: physicsAD,
  soa: soa,
  soaChunked: soaChunked,
  pools: pools,
  states: states,
  precision: precision,
  gpu: gpu,
  transfer: transfer,
  animation: animation,
  math: math,
  core: core
};

// ============================================================================
// 26. FOUNDATION RE-EXPORTS
// ============================================================================
export {
  EPSILON,
  DEFAULT_FD_EPS,
  DEFAULT_FIELD_EPS,
  MULTI_DUAL_CAPACITY,
  MAX_UNITS,
  getPrecision,
  setPrecision,
  onPrecisionChange,
  getArrayType,
  yieldToMain,
  chunked,
  chunkedBudget,
  trackAD,
  untrackAD,
  clearTrackedAD,
  getTrackedAD,
  migrateAllADStates
};

// ============================================================================
// 27. DEFAULT EXPORT
// ============================================================================
export default {
  VERSION,
  EPSILON,
  DEFAULT_FD_EPS,
  DEFAULT_FIELD_EPS,
  MULTI_DUAL_CAPACITY,
  MAX_UNITS,
  AD_DUAL,
  AD_TRI_DUAL,
  AD_HYPER_DUAL,
  AD_MULTI_DUAL,
  StaticDrawUsage,
  DynamicDrawUsage,
  StreamDrawUsage,
  Dual,
  TriDual,
  HyperDual,
  MultiDual,
  DualScratch,
  DualBatchState,
  dual,
  tri,
  hyper,
  multi,
  vectorAD,
  drivers,
  fields,
  physicsAD,
  soa,
  soaChunked,
  pools,
  states,
  precision,
  gpu,
  transfer,
  animation,
  math,
  core,
  namespace,
  createDualBatch,
  createTriDualBatch,
  createHyperDualBatch,
  createMultiDualBatch,
  createDualSOA,
  createTriDualSOA,
  createHyperDualSOA,
  createMultiDualSOA,
  ensureADCapacity,
  releaseADSOA,
  migrateADSOA,
  createDualPool,
  createTriDualPool,
  createHyperDualPool,
  createMultiDualPool,
  createSeedPool,
  createADScratchPool,
  createSOAPool,
  createADPacketPool,
  createFixedStepScheduler,
  createADStream,
  createGradientStream,
  createADWorkerPool,
  runADBatchChunked,
  adBatchToTransferable,
  adBatchFromTransferable,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  yieldToMain
};

