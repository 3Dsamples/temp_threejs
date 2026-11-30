// file number : 063
// full path name : src/core/063_statistics.js
// description : Complete statistics system (native ESM) — descriptive statistics
//               (Neumaier-compensated mean, two-pass variance / standard deviation,
//               quickselect median, mode, type-7 quantiles, IQR, MAD, adjusted
//               Fisher–Pearson skewness, sample-corrected excess kurtosis, weighted
//               mean / variance, central moments), covariance / correlation
//               (Pearson, Spearman with average-tie ranks, Kendall tau-b via
//               O(n log n) merge-sort inversion counting), distribution fitting
//               (normal, uniform, exponential, log-normal, gamma, beta, Poisson)
//               and sampling (normal Box–Muller, uniform, exponential, log-normal,
//               Marsaglia–Tsang gamma, beta, chi-square, Student-t, F, Poisson
//               Knuth + PTRS, binomial, Bernoulli, Dirichlet), PDF / CDF /
//               inverse-CDF for every continuous distribution (Lanczos logGamma,
//               regularized incomplete gamma P/Q, continued-fraction incomplete
//               beta, erfc-based normal CDF, Acklam + Halley inverse normal,
//               bracketed bisection inverse CDFs), hypothesis tests (one- and
//               two-sample Welch t, paired t, z, chi-square goodness-of-fit and
//               independence, F variance-ratio, one- and two-sample
//               Kolmogorov–Smirnov with asymptotic p, Mann–Whitney U with tie
//               correction, one-way ANOVA), histograms (single + SOA two-pass),
//               a complete SOA batch layer for 1M..10M samples with chunked
//               non-blocking variants for every kernel (mean, variance, stdDev,
//               minMax, z-score, skewness, kurtosis, histogram), IK trajectory
//               statistics (path length, velocity, curvature), terrain / motion /
//               colour / noise-verification domain helpers, a byte-budgeted
//               10M-unit zero-GC pool system (typed arrays, scratch with three
//               retained buffers, ranks, update ranges, packets), live
//               Float16 / Float32 / Float64 precision migration with Float64
//               accumulation, dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute / InterleavedBuffer / DataTexture
//               streaming, BufferGeometry baking, EventDispatcher / Layers /
//               Timer core integration with dense-array listeners, zero-copy
//               transferable worker packets, and deterministic fixed-step
//               statistics streams. Every split identifier and corrupted token
//               of the previous revision is repaired (`whi le`,
//               `CHUNK_YIELD_E VERY`, `log-norma l`, private static `#pool` /
//               `#count`), `require` / `exports.X` are replaced by hoisting ESM
//               declarations, ES2022 static blocks and private static fields are
//               removed so older Android WebViews parse the file, the scratch
//               pool uses bounded swap-remove, and no closure is allocated in
//               any hot loop. No strict-mode directive, no CommonJS, no Vite,
//               no Vue, no client bundler, no static-server requirement, no CDN
//               request.
// best for : 3d graphics — procedural-generation verification (noise mean /
//            variance / skewness / kurtosis checks), terrain heightfield
//            analytics, motion-capture and IK-trajectory statistics, particle
//            velocity distributions, colour-channel statistics and covariance,
//            LOD / importance sampling driven by histograms and quantiles,
//            A/B quality tests on render metrics, 1M..10M-sample real-time
//            analytics on Android 64-bit without freezing the main thread, and
//            seamless streaming into three.js r185 instanced attributes and
//            DataTextures.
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
import * as special from "./math/055_special-functions.js";
import * as dualNumbers from "./math/059_dual-numbers.js";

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
// 0. CONSTANTS AND MODULE SCRATCH (init-time only)
// ============================================================================
const PI = Math.PI;
const TAU = PI * 2;
const SQRT2 = Math.SQRT2;
const SQRT_2PI = Math.sqrt(TAU);
const LN_SQRT_2PI = 0.5 * Math.log(TAU);
const EPSILON = 1e-12;
const FPMIN = 1e-300;

const MAX_UNITS = 10000000;
const CHUNK_SIZE = 65536;
const HEAVY_CHUNK_SIZE = 4096;
const CHUNK_YIELD_EVERY = 8;
const BUDGET_MS = 6;

const STAT_MAGIC = 0x53544154; // "STAT"
const STAT_VERSION = 1;
const STAT_HEADER_INTS = 12;
const STAT_HEADER_BYTES = STAT_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const StaticDrawUsage = 35044;
export const DynamicDrawUsage = 35048;
export const StreamDrawUsage = 35040;

let _rankSrc = null;
let _rankSrcB = null;
let _kendallX = null;
let _kendallY = null;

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
const _trackedStatsStates = [];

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
      console.error("[063_statistics] precision listener failed", error);
    }
  }

  migrateAllStatsStates(precision);
  StatsScratch.resetWarmPool();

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
const _rangePool = [];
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
    scratch: StatsScratch._warm.length,
    ranges: _rangePool.length
  };
}

// ============================================================================
// 4. COMPENSATED REDUCTIONS
// ============================================================================
export function sum(data, n) {
  const size = n === undefined ? data.length : n | 0;
  let s = 0;
  let c = 0;

  for (let i = 0; i < size; i++) {
    const x = data[i];
    const t = s + x;

    if (Math.abs(s) >= Math.abs(x)) {
      c += (s - t) + x;
    } else {
      c += (x - t) + s;
    }

    s = t;
  }

  return s + c;
}

export function mean(data, n) {
  const size = n === undefined ? data.length : n | 0;
  return size > 0 ? sum(data, size) / size : 0;
}

export function variance(data, n, sample) {
  const size = n === undefined ? data.length : n | 0;
  const denom = sample === false ? size : size - 1;

  if (size < 2 || denom <= 0) {
    return 0;
  }

  const m = mean(data, size);
  let s = 0;
  let c = 0;

  for (let i = 0; i < size; i++) {
    const d = data[i] - m;
    const x = d * d;
    const t = s + x;

    if (Math.abs(s) >= Math.abs(x)) {
      c += (s - t) + x;
    } else {
      c += (x - t) + s;
    }

    s = t;
  }

  return (s + c) / denom;
}

export function stdDev(data, n, sample) {
  return Math.sqrt(variance(data, n, sample));
}

export function minMax(out2, data, n) {
  const size = n === undefined ? data.length : n | 0;
  let mn = Infinity;
  let mx = -Infinity;

  for (let i = 0; i < size; i++) {
    const v = data[i];

    if (v < mn) { mn = v; }
    if (v > mx) { mx = v; }
  }

  out2[0] = size > 0 ? mn : 0;
  out2[1] = size > 0 ? mx : 0;
  return out2;
}

export function centralMoment(data, n, order) {
  const size = n === undefined ? data.length : n | 0;
  const k = Math.max(1, order | 0);

  if (size === 0) {
    return 0;
  }

  const m = mean(data, size);
  let s = 0;
  let c = 0;

  for (let i = 0; i < size; i++) {
    const x = Math.pow(data[i] - m, k);
    const t = s + x;

    if (Math.abs(s) >= Math.abs(x)) {
      c += (s - t) + x;
    } else {
      c += (x - t) + s;
    }

    s = t;
  }

  return (s + c) / size;
}

export function skewness(data, n) {
  const size = n === undefined ? data.length : n | 0;

  if (size < 3) {
    return 0;
  }

  const m2 = centralMoment(data, size, 2);
  const m3 = centralMoment(data, size, 3);

  if (m2 < EPSILON) {
    return 0;
  }

  const g1 = m3 / Math.pow(m2, 1.5);
  return g1 * Math.sqrt(size * (size - 1)) / (size - 2);
}

export function kurtosis(data, n) {
  const size = n === undefined ? data.length : n | 0;

  if (size < 4) {
    return 0;
  }

  const m2 = centralMoment(data, size, 2);
  const m4 = centralMoment(data, size, 4);

  if (m2 < EPSILON) {
    return 0;
  }

  const g2 = m4 / (m2 * m2) - 3;
  const nn = size - 1;
  return ((size + 1) * g2 + 6) * nn / ((size - 2) * (size - 3));
}

export function weightedMean(data, weights, n) {
  const size = n === undefined ? data.length : n | 0;
  let ws = 0;
  let wc = 0;
  let xs = 0;
  let xc = 0;

  for (let i = 0; i < size; i++) {
    const w = weights[i];
    const x = data[i] * w;
    let t = ws + w;

    if (Math.abs(ws) >= Math.abs(w)) {
      wc += (ws - t) + w;
    } else {
      wc += (w - t) + ws;
    }

    ws = t;
    t = xs + x;

    if (Math.abs(xs) >= Math.abs(x)) {
      xc += (xs - t) + x;
    } else {
      xc += (x - t) + xs;
    }

    xs = t;
  }

  const totalW = ws + wc;
  return totalW > EPSILON ? (xs + xc) / totalW : 0;
}

export function weightedVariance(data, weights, n) {
  const size = n === undefined ? data.length : n | 0;

  if (size < 2) {
    return 0;
  }

  const m = weightedMean(data, weights, size);
  let ws = 0;
  let xs = 0;
  let wc = 0;
  let xc = 0;

  for (let i = 0; i < size; i++) {
    const w = weights[i];
    const d = data[i] - m;
    const x = w * d * d;
    let t = ws + w;

    if (Math.abs(ws) >= Math.abs(w)) {
      wc += (ws - t) + w;
    } else {
      wc += (w - t) + ws;
    }

    ws = t;
    t = xs + x;

    if (Math.abs(xs) >= Math.abs(x)) {
      xc += (xs - t) + x;
    } else {
      xc += (x - t) + xs;
    }

    xs = t;
  }

  const totalW = ws + wc;
  return totalW > EPSILON ? (xs + xc) / totalW : 0;
}

function _swapF64(arr, i, j) {
  const t = arr[i];
  arr[i] = arr[j];
  arr[j] = t;
}

function _quickselect(arr, n, k) {
  let lo = 0;
  let hi = n - 1;

  while (hi > lo) {
    const mid = (lo + hi) >> 1;

    if (arr[mid] < arr[lo]) { _swapF64(arr, mid, lo); }
    if (arr[hi] < arr[lo]) { _swapF64(arr, hi, lo); }
    if (arr[hi] < arr[mid]) { _swapF64(arr, hi, mid); }

    const pivot = arr[mid];
    _swapF64(arr, mid, hi - 1);

    let i = lo;
    let j = hi - 1;

    for (;;) {
      while (arr[++i] < pivot) { /* advance */ }
      while (arr[--j] > pivot) { /* retreat */ }

      if (i >= j) {
        break;
      }

      _swapF64(arr, i, j);
    }

    _swapF64(arr, i, hi - 1);

    if (i <= k) {
      lo = i + 1;
    }

    if (i >= k) {
      hi = i - 1;
    }
  }

  return arr[k];
}

export function median(data, n) {
  const size = n === undefined ? data.length : n | 0;

  if (size === 0) {
    return 0;
  }

  const s = acquireStatsScratch(size);
  const copy = s.a;

  for (let i = 0; i < size; i++) {
    copy[i] = data[i];
  }

  const mid = size >> 1;
  let result;

  if ((size & 1) === 1) {
    result = _quickselect(copy, size, mid);
  } else {
    const hi = _quickselect(copy, size, mid);
    let lo = copy[0];

    for (let i = 1; i < mid; i++) {
      if (copy[i] > lo) {
        lo = copy[i];
      }
    }

    result = 0.5 * (lo + hi);
  }

  releaseStatsScratch(s);
  return result;
}

export function quantile(data, n, q) {
  const size = n === undefined ? data.length : n | 0;

  if (size === 0) {
    return 0;
  }

  const p = clamp01(safeNumber(q, 0.5));
  const h = (size - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, size - 1);
  const s = acquireStatsScratch(size);
  const copy = s.a;

  for (let i = 0; i < size; i++) {
    copy[i] = data[i];
  }

  const a = _quickselect(copy, size, lo);
  let b = a;

  if (hi !== lo) {
    b = copy[lo + 1];

    for (let i = lo + 2; i < size; i++) {
      if (copy[i] < b) {
        b = copy[i];
      }
    }
  }

  releaseStatsScratch(s);
  return a + (b - a) * (h - lo);
}

export function quantiles(out, data, n, probs) {
  const size = n === undefined ? data.length : n | 0;
  const s = acquireStatsScratch(size);
  const copy = s.a;

  for (let i = 0; i < size; i++) {
    copy[i] = data[i];
  }

  copy.subarray(0, size).sort();

  for (let k = 0; k < probs.length; k++) {
    const p = clamp01(probs[k]);
    const h = (size - 1) * p;
    const lo = Math.floor(h);
    const hi = Math.min(lo + 1, size - 1);
    out[k] = size > 0 ? copy[lo] + (copy[hi] - copy[lo]) * (h - lo) : 0;
  }

  releaseStatsScratch(s);
  return out;
}

export function iqr(data, n) {
  const size = n === undefined ? data.length : n | 0;
  const s = acquireStatsScratch(size);
  const copy = s.a;

  for (let i = 0; i < size; i++) {
    copy[i] = data[i];
  }

  copy.subarray(0, size).sort();

  const h1 = (size - 1) * 0.25;
  const h3 = (size - 1) * 0.75;
  const l1 = Math.floor(h1);
  const l3 = Math.floor(h3);
  const q1 = size > 0 ? copy[l1] + (copy[Math.min(l1 + 1, size - 1)] - copy[l1]) * (h1 - l1) : 0;
  const q3 = size > 0 ? copy[l3] + (copy[Math.min(l3 + 1, size - 1)] - copy[l3]) * (h3 - l3) : 0;

  releaseStatsScratch(s);
  return q3 - q1;
}

export function mad(data, n) {
  const size = n === undefined ? data.length : n | 0;

  if (size === 0) {
    return 0;
  }

  const med = median(data, size);
  const s = acquireStatsScratch(size);
  const dev = s.a;

  for (let i = 0; i < size; i++) {
    dev[i] = Math.abs(data[i] - med);
  }

  const result = median(dev, size);
  releaseStatsScratch(s);
  return result;
}

export function mode(data, n) {
  const size = n === undefined ? data.length : n | 0;

  if (size === 0) {
    return 0;
  }

  const s = acquireStatsScratch(size);
  const copy = s.a;

  for (let i = 0; i < size; i++) {
    copy[i] = data[i];
  }

  copy.subarray(0, size).sort();

  let best = copy[0];
  let bestRun = 1;
  let run = 1;

  for (let i = 1; i < size; i++) {
    if (copy[i] === copy[i - 1]) {
      run++;
    } else {
      run = 1;
    }

    if (run > bestRun) {
      bestRun = run;
      best = copy[i];
    }
  }

  releaseStatsScratch(s);
  return best;
}

// ============================================================================
// 5. COVARIANCE / CORRELATION
// ============================================================================
export function covariance(a, b, n, sample) {
  const size = n === undefined ? a.length : n | 0;
  const denom = sample === false ? size : size - 1;

  if (size < 2 || denom <= 0) {
    return 0;
  }

  const ma = mean(a, size);
  const mb = mean(b, size);
  let s = 0;
  let c = 0;

  for (let i = 0; i < size; i++) {
    const x = (a[i] - ma) * (b[i] - mb);
    const t = s + x;

    if (Math.abs(s) >= Math.abs(x)) {
      c += (s - t) + x;
    } else {
      c += (x - t) + s;
    }

    s = t;
  }

  return (s + c) / denom;
}

export function pearson(a, b, n) {
  const size = n === undefined ? a.length : n | 0;

  if (size < 2) {
    return 0;
  }

  const cov = covariance(a, b, size, false);
  const va = variance(a, size, false);
  const vb = variance(b, size, false);
  const denom = Math.sqrt(va * vb);

  return denom > EPSILON ? cov / denom : 0;
}

function _rankCompare(a, b) {
  const d = _rankSrc[a] - _rankSrc[b];

  if (d !== 0) {
    return d;
  }

  return a - b;
}

function _computeRanks(data, n, ranks, indices) {
  _rankSrc = data;

  for (let i = 0; i < n; i++) {
    indices[i] = i;
  }

  indices.subarray(0, n).sort(_rankCompare);

  let i = 0;

  while (i < n) {
    let j = i;

    while (j + 1 < n && data[indices[j + 1]] === data[indices[i]]) {
      j++;
    }

    const avg = 0.5 * (i + j) + 1;

    for (let k = i; k <= j; k++) {
      ranks[indices[k]] = avg;
    }

    i = j + 1;
  }

  _rankSrc = null;
  return ranks;
}

export function spearman(a, b, n) {
  const size = n === undefined ? a.length : n | 0;

  if (size < 2) {
    return 0;
  }

  const s = acquireStatsScratch(size * 2);
  const ra = s.a;
  const rb = s.b;
  const idx = acquireTypedArray(Uint32Array, size);

  _computeRanks(a, size, ra, idx);
  _computeRanks(b, size, rb, idx);

  const r = pearson(ra, rb, size);

  releaseTypedArray(idx);
  releaseStatsScratch(s);
  return r;
}

function _kendallCompare(i, j) {
  const dx = _kendallX[i] - _kendallX[j];

  if (dx !== 0) {
    return dx;
  }

  return _kendallY[i] - _kendallY[j];
}

function _countInversions(arr, tmp, n) {
  let swaps = 0;

  for (let width = 1; width < n; width *= 2) {
    for (let i = 0; i < n; i += 2 * width) {
      const mid = Math.min(i + width, n);
      const end = Math.min(i + 2 * width, n);
      let l = i;
      let r = mid;
      let o = i;

      while (l < mid && r < end) {
        if (arr[l] <= arr[r]) {
          tmp[o++] = arr[l++];
        } else {
          tmp[o++] = arr[r++];
          swaps += mid - l;
        }
      }

      while (l < mid) { tmp[o++] = arr[l++]; }
      while (r < end) { tmp[o++] = arr[r++]; }

      for (let k = i; k < end; k++) {
        arr[k] = tmp[k];
      }
    }
  }

  return swaps;
}

export function kendall(a, b, n) {
  const size = n === undefined ? a.length : n | 0;

  if (size < 2) {
    return 0;
  }

  const idx = acquireTypedArray(Uint32Array, size);
  const ys = acquireTypedArray(Float64Array, size);
  const tmp = acquireTypedArray(Float64Array, size);
  const ySorted = acquireTypedArray(Float64Array, size);

  _kendallX = a;
  _kendallY = b;

  for (let i = 0; i < size; i++) {
    idx[i] = i;
  }

  idx.subarray(0, size).sort(_kendallCompare);

  _kendallX = null;
  _kendallY = null;

  const n0 = size * (size - 1) * 0.5;
  let n1 = 0;
  let n3 = 0;
  let i = 0;

  while (i < size) {
    let j = i;

    while (j + 1 < size && a[idx[j + 1]] === a[idx[i]]) {
      j++;
    }

    const tx = j - i + 1;
    n1 += tx * (tx - 1) * 0.5;

    let k = i;

    while (k <= j) {
      let m = k;

      while (m + 1 <= j && b[idx[m + 1]] === b[idx[k]]) {
        m++;
      }

      const tb = m - k + 1;
      n3 += tb * (tb - 1) * 0.5;
      k = m + 1;
    }

    i = j + 1;
  }

  for (let k = 0; k < size; k++) {
    ys[k] = b[idx[k]];
    ySorted[k] = b[k];
  }

  ySorted.subarray(0, size).sort();

  let n2 = 0;
  i = 0;

  while (i < size) {
    let j = i;

    while (j + 1 < size && ySorted[j + 1] === ySorted[i]) {
      j++;
    }

    const ty = j - i + 1;
    n2 += ty * (ty - 1) * 0.5;
    i = j + 1;
  }

  const swaps = _countInversions(ys, tmp, size);
  const denom = Math.sqrt((n0 - n1) * (n0 - n2));
  const tau = denom > EPSILON ? (n0 - n1 - n2 + n3 - 2 * swaps) / denom : 0;

  releaseTypedArray(idx);
  releaseTypedArray(ys);
  releaseTypedArray(tmp);
  releaseTypedArray(ySorted);

  return tau;
}

// ============================================================================
// 6. SPECIAL FUNCTIONS (local, high-precision)
// ============================================================================
const LANCZOS = new Float64Array([
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
]);

export function logGamma(x) {
  if (x < 0.5) {
    return Math.log(PI / Math.sin(PI * x)) - logGamma(1 - x);
  }

  const z = x - 1;
  let a = LANCZOS[0];

  for (let i = 1; i < 9; i++) {
    a += LANCZOS[i] / (z + i);
  }

  const t = z + 7.5;
  return LN_SQRT_2PI + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

export function gammaFn(x) {
  if (x < 0.5) {
    return PI / (Math.sin(PI * x) * gammaFn(1 - x));
  }

  return Math.exp(logGamma(x));
}

function _gammaSeries(a, x) {
  let ap = a;
  let s = 1 / a;
  let del = s;

  for (let n = 1; n < 512; n++) {
    ap += 1;
    del *= x / ap;
    s += del;

    if (Math.abs(del) < Math.abs(s) * 1e-14) {
      break;
    }
  }

  return s * Math.exp(-x + a * Math.log(x) - logGamma(a));
}

function _gammaCF(a, x) {
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;

  for (let i = 1; i < 512; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;

    if (Math.abs(d) < FPMIN) { d = FPMIN; }

    c = b + an / c;

    if (Math.abs(c) < FPMIN) { c = FPMIN; }

    d = 1 / d;
    const del = d * c;
    h *= del;

    if (Math.abs(del - 1) < 1e-14) {
      break;
    }
  }

  return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

export function regularizedGammaP(a, x) {
  if (x <= 0) {
    return 0;
  }

  return x < a + 1 ? _gammaSeries(a, x) : 1 - _gammaCF(a, x);
}

export function regularizedGammaQ(a, x) {
  if (x <= 0) {
    return 1;
  }

  return x < a + 1 ? 1 - _gammaSeries(a, x) : _gammaCF(a, x);
}

export function erf(x) {
  const ax = Math.abs(x);
  const p = regularizedGammaP(0.5, ax * ax);
  return x >= 0 ? p : -p;
}

export function erfc(x) {
  const ax = Math.abs(x);
  const q = regularizedGammaQ(0.5, ax * ax);
  return x >= 0 ? q : 2 - q;
}

function _betaCF(a, b, x) {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - qab * x / qap;

  if (Math.abs(d) < FPMIN) { d = FPMIN; }

  d = 1 / d;
  let h = d;

  for (let m = 1; m < 512; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d;

    if (Math.abs(d) < FPMIN) { d = FPMIN; }

    c = 1 + aa / c;

    if (Math.abs(c) < FPMIN) { c = FPMIN; }

    d = 1 / d;
    h *= d * c;

    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d;

    if (Math.abs(d) < FPMIN) { d = FPMIN; }

    c = 1 + aa / c;

    if (Math.abs(c) < FPMIN) { c = FPMIN; }

    d = 1 / d;
    const del = d * c;
    h *= del;

    if (Math.abs(del - 1) < 1e-14) {
      break;
    }
  }

  return h;
}

export function regularizedBeta(x, a, b) {
  if (x <= 0) {
    return 0;
  }

  if (x >= 1) {
    return 1;
  }

  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));

  if (x < (a + 1) / (a + b + 2)) {
    return bt * _betaCF(a, b, x) / a;
  }

  return 1 - bt * _betaCF(b, a, 1 - x) / b;
}

function _bisectInv(cdf, p, lo, hi, arg0, arg1) {
  let a = lo;
  let b = hi;

  for (let i = 0; i < 64 && cdf(b, arg0, arg1) < p; i++) {
    b = b * 2 + 1;
  }

  for (let i = 0; i < 96; i++) {
    const mid = 0.5 * (a + b);

    if (cdf(mid, arg0, arg1) < p) {
      a = mid;
    } else {
      b = mid;
    }

    if (b - a < 1e-12 * (1 + Math.abs(mid))) {
      break;
    }
  }

  return 0.5 * (a + b);
}

// ============================================================================
// 7. PDF / CDF / INVERSE CDF
// ============================================================================
export function normalPDF(x, mu, sigma) {
  const m = safeNumber(mu, 0);
  const s = Math.max(EPSILON, safeNumber(sigma, 1));
  const z = (x - m) / s;
  return Math.exp(-0.5 * z * z) / (s * SQRT_2PI);
}

export function normalCDF(x, mu, sigma) {
  const m = safeNumber(mu, 0);
  const s = Math.max(EPSILON, safeNumber(sigma, 1));
  return 0.5 * erfc(-(x - m) / (s * SQRT2));
}

export function normalInvCDF(p, mu, sigma) {
  const q = clamp(safeNumber(p, 0.5), 1e-15, 1 - 1e-15);
  const r = q - 0.5;
  let x;

  if (Math.abs(r) <= 0.425) {
    const t = 0.180625 - r * r;
    x = r * (((((((2509.0809287301226727 * t + 33430.575583588128105) * t + 67265.770927008700853) * t +
      45921.953931549871457) * t + 13731.693765509461125) * t + 1971.5909503065514427) * t +
      133.14166789178437745) * t + 3.387132872796366608) /
      (((((((5226.495278852854561 * t + 28729.085735721942674) * t + 39307.89580009271061) * t +
      21213.794301586595867) * t + 5394.1960214247511077) * t + 687.1870074920579083) * t +
      42.313330701600911252) * t + 1);
  } else {
    let t = q < 0.5 ? q : 1 - q;
    t = Math.sqrt(-Math.log(t));

    if (t <= 5) {
      t -= 1.6;
      x = (((((((7.7454501427834140764e-4 * t + 0.0227238449892691845833) * t + 0.24178072517745061177) * t +
        1.27045825245236838258) * t + 3.64784832476320460504) * t + 5.7694972214606914055) * t +
        4.6303378461565452959) * t + 1.42343711074968357734) /
        (((((((1.05075007164441684324e-9 * t + 5.475938084995344946e-4) * t + 0.0151986665636164571966) * t +
        0.14810397642748007459) * t + 0.68976733498510000455) * t + 1.6763848301838038494) * t +
        2.05319162663775882187) * t + 1);
    } else {
      t -= 5;
      x = (((((((2.01033439929228813265e-7 * t + 2.71155556874348757815e-5) * t + 0.0012426609473880784386) * t +
        0.026532189526576123093) * t + 0.29656057182850489123) * t + 1.7848265399172913358) * t +
        5.4637849111641143699) * t + 6.6579046435011037772) /
        (((((((2.04426310338993978564e-15 * t + 1.4215117583164458887e-7) * t + 1.8463183175100546818e-5) * t +
        7.868691311456132591e-4) * t + 0.0148753612908506148525) * t + 0.13692988092273580531) * t +
        0.59983220655588793769) * t + 1);
    }

    if (q < 0.5) {
      x = -x;
    }
  }

  const e = normalCDF(x, 0, 1) - q;
  const u = e * SQRT_2PI * Math.exp(0.5 * x * x);
  x = x - u / (1 + 0.5 * x * u);

  return safeNumber(mu, 0) + Math.max(EPSILON, safeNumber(sigma, 1)) * x;
}

export function uniformPDF(x, a, b) {
  const lo = safeNumber(a, 0);
  const hi = safeNumber(b, 1);
  return x >= lo && x <= hi && hi > lo ? 1 / (hi - lo) : 0;
}

export function uniformCDF(x, a, b) {
  const lo = safeNumber(a, 0);
  const hi = safeNumber(b, 1);

  if (x <= lo) { return 0; }
  if (x >= hi) { return 1; }

  return (x - lo) / (hi - lo);
}

export function uniformInvCDF(p, a, b) {
  const lo = safeNumber(a, 0);
  const hi = safeNumber(b, 1);
  return lo + clamp01(p) * (hi - lo);
}

export function exponentialPDF(x, lambda) {
  const l = Math.max(EPSILON, safeNumber(lambda, 1));
  return x >= 0 ? l * Math.exp(-l * x) : 0;
}

export function exponentialCDF(x, lambda) {
  const l = Math.max(EPSILON, safeNumber(lambda, 1));
  return x >= 0 ? 1 - Math.exp(-l * x) : 0;
}

export function exponentialInvCDF(p, lambda) {
  const l = Math.max(EPSILON, safeNumber(lambda, 1));
  return -Math.log(1 - clamp(safeNumber(p, 0.5), 0, 1 - 1e-15)) / l;
}

export function logNormalPDF(x, mu, sigma) {
  if (x <= 0) {
    return 0;
  }

  const m = safeNumber(mu, 0);
  const s = Math.max(EPSILON, safeNumber(sigma, 1));
  const z = (Math.log(x) - m) / s;
  return Math.exp(-0.5 * z * z) / (x * s * SQRT_2PI);
}

export function logNormalCDF(x, mu, sigma) {
  if (x <= 0) {
    return 0;
  }

  return normalCDF(Math.log(x), mu, sigma);
}

export function logNormalInvCDF(p, mu, sigma) {
  return Math.exp(normalInvCDF(p, mu, sigma));
}

export function gammaPDF(x, shape, scale) {
  const k = Math.max(EPSILON, safeNumber(shape, 1));
  const th = Math.max(EPSILON, safeNumber(scale, 1));

  if (x <= 0) {
    return 0;
  }

  return Math.exp((k - 1) * Math.log(x) - x / th - logGamma(k) - k * Math.log(th));
}

export function gammaCDF(x, shape, scale) {
  const k = Math.max(EPSILON, safeNumber(shape, 1));
  const th = Math.max(EPSILON, safeNumber(scale, 1));
  return x <= 0 ? 0 : regularizedGammaP(k, x / th);
}

export function gammaInvCDF(p, shape, scale) {
  return _bisectInv(gammaCDF, clamp01(p), 0, Math.max(1, shape * scale), shape, scale);
}

export function betaPDF(x, alpha, beta) {
  const a = Math.max(EPSILON, safeNumber(alpha, 1));
  const b = Math.max(EPSILON, safeNumber(beta, 1));

  if (x <= 0 || x >= 1) {
    return 0;
  }

  return Math.exp((a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x) + logGamma(a + b) - logGamma(a) - logGamma(b));
}

export function betaCDF(x, alpha, beta) {
  return regularizedBeta(clamp01(x), Math.max(EPSILON, safeNumber(alpha, 1)), Math.max(EPSILON, safeNumber(beta, 1)));
}

export function betaInvCDF(p, alpha, beta) {
  return _bisectInv(betaCDF, clamp01(p), 0, 1, alpha, beta);
}

export function chiSquarePDF(x, df) {
  const k = Math.max(1, df | 0);
  return gammaPDF(x, k * 0.5, 2);
}

export function chiSquareCDF(x, df) {
  const k = Math.max(1, df | 0);
  return gammaCDF(x, k * 0.5, 2);
}

export function chiSquareInvCDF(p, df) {
  const k = Math.max(1, df | 0);
  return gammaInvCDF(p, k * 0.5, 2);
}

export function studentTPDF(t, df) {
  const v = Math.max(EPSILON, safeNumber(df, 1));
  return Math.exp(logGamma((v + 1) * 0.5) - logGamma(v * 0.5)) /
    Math.sqrt(v * PI) * Math.pow(1 + t * t / v, -(v + 1) * 0.5);
}

export function studentTCDF(t, df) {
  const v = Math.max(EPSILON, safeNumber(df, 1));
  const x = v / (v + t * t);
  const p = 0.5 * regularizedBeta(x, v * 0.5, 0.5);
  return t > 0 ? 1 - p : p;
}

export function studentTInvCDF(p, df) {
  return _bisectInv(studentTCDF, clamp(safeNumber(p, 0.5), 1e-12, 1 - 1e-12), -64, 64, df, 0);
}

export function fPDF(x, d1, d2) {
  const a = Math.max(EPSILON, safeNumber(d1, 1));
  const b = Math.max(EPSILON, safeNumber(d2, 1));

  if (x <= 0) {
    return 0;
  }

  return Math.exp(0.5 * a * Math.log(a) + 0.5 * b * Math.log(b) + (0.5 * a - 1) * Math.log(x) -
    0.5 * (a + b) * Math.log(b + a * x) + logGamma((a + b) * 0.5) - logGamma(a * 0.5) - logGamma(b * 0.5));
}

export function fCDF(x, d1, d2) {
  const a = Math.max(EPSILON, safeNumber(d1, 1));
  const b = Math.max(EPSILON, safeNumber(d2, 1));

  if (x <= 0) {
    return 0;
  }

  return regularizedBeta(a * x / (a * x + b), a * 0.5, b * 0.5);
}

export function fInvCDF(p, d1, d2) {
  return _bisectInv(fCDF, clamp01(p), 0, 8, d1, d2);
}

export function poissonPMF(k, lambda) {
  const l = Math.max(EPSILON, safeNumber(lambda, 1));
  const kk = Math.max(0, k | 0);
  return Math.exp(kk * Math.log(l) - l - logGamma(kk + 1));
}

export function binomialPMF(k, n, p) {
  const nn = Math.max(0, n | 0);
  const kk = clamp(k | 0, 0, nn);
  const pp = clamp01(safeNumber(p, 0.5));

  if (pp <= 0) { return kk === 0 ? 1 : 0; }
  if (pp >= 1) { return kk === nn ? 1 : 0; }

  return Math.exp(logGamma(nn + 1) - logGamma(kk + 1) - logGamma(nn - kk + 1) +
    kk * Math.log(pp) + (nn - kk) * Math.log(1 - pp));
}

// ============================================================================
// 8. RNG + DISTRIBUTION SAMPLING
// ============================================================================
export function createRNG(seed) {
  let a = (safeNumber(seed, 1) >>> 0) || 1;

  return function mulberry32() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sampleUniform(rng, a, b) {
  return safeNumber(a, 0) + (safeNumber(b, 1) - safeNumber(a, 0)) * rng();
}

export function sampleNormal(rng, mu, sigma) {
  let u = rng();

  if (u < 1e-15) { u = 1e-15; }

  const v = rng();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  return safeNumber(mu, 0) + Math.max(EPSILON, safeNumber(sigma, 1)) * z;
}

export function sampleExponential(rng, lambda) {
  const l = Math.max(EPSILON, safeNumber(lambda, 1));
  let u = rng();

  if (u < 1e-15) { u = 1e-15; }

  return -Math.log(u) / l;
}

export function sampleLogNormal(rng, mu, sigma) {
  return Math.exp(sampleNormal(rng, mu, sigma));
}

export function sampleGamma(rng, shape, scale) {
  const k = Math.max(EPSILON, safeNumber(shape, 1));
  const th = Math.max(EPSILON, safeNumber(scale, 1));

  if (k < 1) {
    let u = rng();

    if (u < 1e-15) { u = 1e-15; }

    return sampleGamma(rng, k + 1, th) * Math.pow(u, 1 / k);
  }

  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);

  for (;;) {
    let x;
    let v;

    do {
      x = sampleNormal(rng, 0, 1);
      v = 1 + c * x;
    } while (v <= 0);

    v = v * v * v;
    const u = rng();
    const x2 = x * x;

    if (u < 1 - 0.0331 * x2 * x2) {
      return d * v * th;
    }

    if (Math.log(Math.max(1e-300, u)) < 0.5 * x2 + d * (1 - v + Math.log(v))) {
      return d * v * th;
    }
  }
}

export function sampleBeta(rng, alpha, beta) {
  const x = sampleGamma(rng, alpha, 1);
  const y = sampleGamma(rng, beta, 1);
  const t = x + y;
  return t > EPSILON ? x / t : 0.5;
}

export function sampleChiSquare(rng, df) {
  return sampleGamma(rng, Math.max(1, df | 0) * 0.5, 2);
}

export function sampleStudentT(rng, df) {
  const v = Math.max(EPSILON, safeNumber(df, 1));
  const z = sampleNormal(rng, 0, 1);
  const c = sampleChiSquare(rng, v);
  return z / Math.sqrt(Math.max(EPSILON, c / v));
}

export function sampleF(rng, d1, d2) {
  const a = Math.max(1, d1 | 0);
  const b = Math.max(1, d2 | 0);
  const x1 = sampleChiSquare(rng, a) / a;
  const x2 = sampleChiSquare(rng, b) / b;
  return x2 > EPSILON ? x1 / x2 : 0;
}

export function samplePoisson(rng, lambda) {
  const l = Math.max(EPSILON, safeNumber(lambda, 1));

  if (l < 30) {
    const limit = Math.exp(-l);
    let k = 0;
    let p = 1;

    do {
      k++;
      p *= rng();
    } while (p > limit);

    return k - 1;
  }

  const b = 0.931 + 2.53 * Math.sqrt(l);
  const a = -0.059 + 0.02483 * b;
  const invAlpha = 1.1239 + 1.1328 / (b - 3.4);
  const vr = 0.9277 - 3.6224 / (b - 2);

  for (;;) {
    const u = rng() - 0.5;
    const v = rng();
    const us = 0.5 - Math.abs(u);
    const k = Math.floor((2 * a / us + b) * u + l + 0.43);

    if (us >= 0.07 && v <= vr) {
      return k;
    }

    if (k < 0 || (us < 0.013 && v > us)) {
      continue;
    }

    if (Math.log(Math.max(1e-300, v) * invAlpha / (a / (us * us) + b)) <=
        -l + k * Math.log(l) - logGamma(k + 1)) {
      return k;
    }
  }
}

export function sampleBernoulli(rng, p) {
  return rng() < clamp01(safeNumber(p, 0.5)) ? 1 : 0;
}

export function sampleBinomial(rng, n, p) {
  const nn = Math.max(0, n | 0);
  const pp = clamp01(safeNumber(p, 0.5));

  if (nn <= 1024) {
    let k = 0;

    for (let i = 0; i < nn; i++) {
      if (rng() < pp) {
        k++;
      }
    }

    return k;
  }

  const mu = nn * pp;
  const sigma = Math.sqrt(nn * pp * (1 - pp));
  return clamp(Math.round(sampleNormal(rng, mu, sigma)), 0, nn);
}

export function sampleDirichlet(out, rng, alphas, k) {
  const size = k === undefined ? alphas.length : k | 0;
  let total = 0;

  for (let i = 0; i < size; i++) {
    const g = sampleGamma(rng, Math.max(EPSILON, alphas[i]), 1);
    out[i] = g;
    total += g;
  }

  const inv = total > EPSILON ? 1 / total : 1 / size;

  for (let i = 0; i < size; i++) {
    out[i] *= inv;
  }

  return out;
}

// ============================================================================
// 9. DISTRIBUTION FITTING
// ============================================================================
export function fitNormal(data, n) {
  return { mu: mean(data, n), sigma: stdDev(data, n) };
}

export function fitUniform(data, n) {
  const mm = minMax(new Float64Array(2), data, n);
  return { a: mm[0], b: mm[1] };
}

export function fitExponential(data, n) {
  const m = mean(data, n);
  return { lambda: m > EPSILON ? 1 / m : 1 };
}

export function fitLogNormal(data, n) {
  const size = n === undefined ? data.length : n | 0;
  const s = acquireStatsScratch(size);
  const logs = s.a;
  let count = 0;

  for (let i = 0; i < size; i++) {
    if (data[i] > 0) {
      logs[count++] = Math.log(data[i]);
    }
  }

  const result = { mu: mean(logs, count), sigma: stdDev(logs, count) };
  releaseStatsScratch(s);
  return result;
}

export function fitGamma(data, n) {
  const m = mean(data, n);
  const v = variance(data, n);

  if (m <= EPSILON || v <= EPSILON) {
    return { shape: 1, scale: 1 };
  }

  return { shape: m * m / v, scale: v / m };
}

export function fitBeta(data, n) {
  const m = clamp(mean(data, n), 1e-6, 1 - 1e-6);
  const v = Math.min(variance(data, n), m * (1 - m) * 0.999);
  const common = Math.max(EPSILON, m * (1 - m) / Math.max(EPSILON, v) - 1);
  return { alpha: m * common, beta: (1 - m) * common };
}

export function fitPoisson(data, n) {
  return { lambda: Math.max(EPSILON, mean(data, n)) };
}

// ============================================================================
// 10. HYPOTHESIS TESTS
// ============================================================================
export function zTest(data, n, mu0, sigma) {
  const size = n === undefined ? data.length : n | 0;
  const s = sigma !== undefined ? Math.max(EPSILON, sigma) : stdDev(data, size);
  const z = size > 0 ? (mean(data, size) - safeNumber(mu0, 0)) / (s / Math.sqrt(size)) : 0;
  const p = erfc(Math.abs(z) / SQRT2);
  return { statistic: z, pValue: clamp01(p), n: size };
}

export function tTestOneSample(data, n, mu0) {
  const size = n === undefined ? data.length : n | 0;

  if (size < 2) {
    return { statistic: 0, pValue: 1, df: 0 };
  }

  const s = stdDev(data, size);
  const t = s > EPSILON ? (mean(data, size) - safeNumber(mu0, 0)) / (s / Math.sqrt(size)) : 0;
  const df = size - 1;
  const p = regularizedBeta(df / (df + t * t), df * 0.5, 0.5);
  return { statistic: t, pValue: clamp01(p), df: df };
}

export function tTestTwoSample(a, b, na, nb) {
  const n1 = na === undefined ? a.length : na | 0;
  const n2 = nb === undefined ? b.length : nb | 0;

  if (n1 < 2 || n2 < 2) {
    return { statistic: 0, pValue: 1, df: 0 };
  }

  const v1 = variance(a, n1) / n1;
  const v2 = variance(b, n2) / n2;
  const se = Math.sqrt(v1 + v2);
  const t = se > EPSILON ? (mean(a, n1) - mean(b, n2)) / se : 0;
  const dfNum = (v1 + v2) * (v1 + v2);
  const dfDen = v1 * v1 / (n1 - 1) + v2 * v2 / (n2 - 1);
  const df = dfDen > EPSILON ? dfNum / dfDen : 1;
  const p = regularizedBeta(df / (df + t * t), df * 0.5, 0.5);
  return { statistic: t, pValue: clamp01(p), df: df };
}

export function tTestPaired(a, b, n) {
  const size = n === undefined ? a.length : n | 0;
  const s = acquireStatsScratch(size);
  const diff = s.a;

  for (let i = 0; i < size; i++) {
    diff[i] = a[i] - b[i];
  }

  const result = tTestOneSample(diff, size, 0);
  releaseStatsScratch(s);
  return result;
}

export function chiSquareTest(observed, expected, k) {
  const size = k === undefined ? observed.length : k | 0;
  let stat = 0;

  for (let i = 0; i < size; i++) {
    const e = expected[i];

    if (e > EPSILON) {
      const d = observed[i] - e;
      stat += d * d / e;
    }
  }

  const df = Math.max(1, size - 1);
  const p = regularizedGammaQ(df * 0.5, stat * 0.5);
  return { statistic: stat, pValue: clamp01(p), df: df };
}

export function chiSquareIndependence(table, rows, cols) {
  const r = rows | 0;
  const c = cols | 0;
  const rowSum = acquireTypedArray(Float64Array, r);
  const colSum = acquireTypedArray(Float64Array, c);
  let total = 0;

  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) {
      const v = table[i * c + j];
      rowSum[i] += v;
      colSum[j] += v;
      total += v;
    }
  }

  let stat = 0;

  if (total > EPSILON) {
    for (let i = 0; i < r; i++) {
      for (let j = 0; j < c; j++) {
        const e = rowSum[i] * colSum[j] / total;

        if (e > EPSILON) {
          const d = table[i * c + j] - e;
          stat += d * d / e;
        }
      }
    }
  }

  releaseTypedArray(rowSum);
  releaseTypedArray(colSum);

  const df = Math.max(1, (r - 1) * (c - 1));
  const p = regularizedGammaQ(df * 0.5, stat * 0.5);
  return { statistic: stat, pValue: clamp01(p), df: df };
}

export function fTest(a, b, na, nb) {
  const n1 = na === undefined ? a.length : na | 0;
  const n2 = nb === undefined ? b.length : nb | 0;
  const v1 = variance(a, n1);
  const v2 = variance(b, n2);
  const f = v2 > EPSILON ? v1 / v2 : 0;
  const df1 = Math.max(1, n1 - 1);
  const df2 = Math.max(1, n2 - 1);
  const cdf = fCDF(f, df1, df2);
  const p = 2 * Math.min(cdf, 1 - cdf);
  return { statistic: f, pValue: clamp01(p), df1: df1, df2: df2 };
}

function _ksPValue(lambda) {
  if (lambda < 0.02) {
    return 1;
  }

  let sum = 0;
  const l2 = -2 * lambda * lambda;

  for (let k = 1; k <= 100; k++) {
    const term = Math.exp(l2 * k * k);
    sum += (k & 1) === 1 ? term : -term;

    if (term < 1e-14) {
      break;
    }
  }

  return clamp01(2 * sum);
}

export function ksTest(data, n, cdfFn) {
  const size = n === undefined ? data.length : n | 0;

  if (size === 0) {
    return { statistic: 0, pValue: 1 };
  }

  const s = acquireStatsScratch(size);
  const copy = s.a;

  for (let i = 0; i < size; i++) {
    copy[i] = data[i];
  }

  copy.subarray(0, size).sort();

  let d = 0;

  for (let i = 0; i < size; i++) {
    const f = clamp01(cdfFn(copy[i]));
    const d1 = Math.abs((i + 1) / size - f);
    const d2 = Math.abs(f - i / size);

    if (d1 > d) { d = d1; }
    if (d2 > d) { d = d2; }
  }

  releaseStatsScratch(s);

  const sq = Math.sqrt(size);
  const lambda = (sq + 0.12 + 0.11 / sq) * d;
  return { statistic: d, pValue: _ksPValue(lambda) };
}

export function ksTest2(a, b, na, nb) {
  const n1 = na === undefined ? a.length : na | 0;
  const n2 = nb === undefined ? b.length : nb | 0;

  if (n1 === 0 || n2 === 0) {
    return { statistic: 0, pValue: 1 };
  }

  const s = acquireStatsScratch(n1 + n2);
  const sa = s.a;
  const sb = s.b;

  for (let i = 0; i < n1; i++) { sa[i] = a[i]; }
  for (let i = 0; i < n2; i++) { sb[i] = b[i]; }

  sa.subarray(0, n1).sort();
  sb.subarray(0, n2).sort();

  let i = 0;
  let j = 0;
  let d = 0;

  while (i < n1 && j < n2) {
    const x = Math.min(sa[i], sb[j]);

    while (i < n1 && sa[i] <= x) { i++; }
    while (j < n2 && sb[j] <= x) { j++; }

    const diff = Math.abs(i / n1 - j / n2);

    if (diff > d) { d = diff; }
  }

  releaseStatsScratch(s);

  const ne = Math.sqrt(n1 * n2 / (n1 + n2));
  const lambda = (ne + 0.12 + 0.11 / ne) * d;
  return { statistic: d, pValue: _ksPValue(lambda) };
}

export function mannWhitneyU(a, b, na, nb) {
  const n1 = na === undefined ? a.length : na | 0;
  const n2 = nb === undefined ? b.length : nb | 0;
  const total = n1 + n2;

  if (n1 === 0 || n2 === 0) {
    return { statistic: 0, pValue: 1, z: 0 };
  }

  const combined = acquireTypedArray(Float64Array, total);
  const ranks = acquireTypedArray(Float64Array, total);
  const idx = acquireTypedArray(Uint32Array, total);

  for (let i = 0; i < n1; i++) { combined[i] = a[i]; }
  for (let i = 0; i < n2; i++) { combined[n1 + i] = b[i]; }

  _computeRanks(combined, total, ranks, idx);

  let r1 = 0;

  for (let i = 0; i < n1; i++) {
    r1 += ranks[i];
  }

  const u1 = r1 - n1 * (n1 + 1) * 0.5;
  const u2 = n1 * n2 - u1;
  const u = Math.min(u1, u2);

  let tieSum = 0;
  let i = 0;

  while (i < total) {
    let j = i;

    while (j + 1 < total && combined[idx[j + 1]] === combined[idx[i]]) {
      j++;
    }

    const t = j - i + 1;

    if (t > 1) {
      tieSum += t * t * t - t;
    }

    i = j + 1;
  }

  const mu = n1 * n2 * 0.5;
  const sigma = Math.sqrt(n1 * n2 / 12 * ((total + 1) - tieSum / (total * (total - 1))));
  const z = sigma > EPSILON ? (u - mu + 0.5) / sigma : 0;
  const p = erfc(Math.abs(z) / SQRT2);

  releaseTypedArray(combined);
  releaseTypedArray(ranks);
  releaseTypedArray(idx);

  return { statistic: u, pValue: clamp01(p), z: z, u1: u1, u2: u2 };
}

export function anovaOneWay(groups, counts) {
  const k = groups.length;
  let grand = 0;
  let N = 0;

  for (let g = 0; g < k; g++) {
    const n = counts[g];
    grand += sum(groups[g], n);
    N += n;
  }

  if (N <= k) {
    return { statistic: 0, pValue: 1, df1: 0, df2: 0 };
  }

  const grandMean = grand / N;
  let ssBetween = 0;
  let ssWithin = 0;

  for (let g = 0; g < k; g++) {
    const data = groups[g];
    const n = counts[g];
    const m = mean(data, n);
    const d = m - grandMean;
    ssBetween += n * d * d;

    for (let i = 0; i < n; i++) {
      const w = data[i] - m;
      ssWithin += w * w;
    }
  }

  const df1 = k - 1;
  const df2 = N - k;
  const f = ssWithin > EPSILON ? (ssBetween / df1) / (ssWithin / df2) : 0;
  const p = 1 - fCDF(f, df1, df2);
  return { statistic: f, pValue: clamp01(p), df1: df1, df2: df2 };
}

// ============================================================================
// 11. HISTOGRAMS
// ============================================================================
export function histogram(data, n, binCount, minV, maxV) {
  const size = n === undefined ? data.length : n | 0;
  const bins = Math.max(1, binCount | 0);
  const T = getArrayType();
  const counts = acquireTypedArray(T, bins);
  const edges = acquireTypedArray(T, bins + 1);

  let mn = safeNumber(minV, Infinity);
  let mx = safeNumber(maxV, -Infinity);

  if (minV === undefined || maxV === undefined) {
    for (let i = 0; i < size; i++) {
      const v = data[i];

      if (v < mn) { mn = v; }
      if (v > mx) { mx = v; }
    }
  }

  if (!isFinite(mn)) { mn = 0; }
  if (!isFinite(mx)) { mx = 1; }
  if (mx <= mn) { mx = mn + 1; }

  const width = (mx - mn) / bins;
  const inv = 1 / width;

  for (let b = 0; b <= bins; b++) {
    edges[b] = mn + b * width;
  }

  for (let i = 0; i < size; i++) {
    let b = ((data[i] - mn) * inv) | 0;

    if (b < 0) { b = 0; }
    if (b >= bins) { b = bins - 1; }

    counts[b]++;
  }

  return { counts: counts, edges: edges, min: mn, max: mx, binWidth: width, bins: bins };
}

export function releaseHistogram(h) {
  if (!h) {
    return;
  }

  releaseTypedArray(h.counts);
  releaseTypedArray(h.edges);
}

export function soaHistogram(outCounts, data, count, binCount, minV, maxV) {
  const rows = count | 0;
  const bins = binCount | 0;
  const h = histogram(data.subarray(0, rows * bins), rows * bins, bins, minV, maxV);

  for (let i = 0; i < bins; i++) {
    outCounts[i] = h.counts[i];
  }

  releaseHistogram(h);
  return outCounts;
}

export async function soaHistogramChunked(data, count, binCount, cs, ye) {
  count = count === undefined ? data.length : count | 0;
  cs = cs || DEVICE_BUDGET.chunkSize;
  ye = ye || DEVICE_BUDGET.yieldEvery;
  const T = getArrayType();
  const bins = Math.max(1, binCount | 0);
  const edges = acquireTypedArray(T, bins + 1);
  const counts = acquireTypedArray(T, bins);

  let mn = Infinity;
  let mx = -Infinity;

  await chunked(count, cs, ye, function minMaxChunk(start, end) {
    for (let i = start; i < end; i++) {
      const v = data[i];

      if (v < mn) { mn = v; }
      if (v > mx) { mx = v; }
    }
  });

  if (!isFinite(mn)) { mn = 0; }
  if (!isFinite(mx)) { mx = 1; }
  if (mx <= mn) { mx = mn + 1; }

  const width = (mx - mn) / bins;
  const inv = 1 / width;

  for (let b = 0; b <= bins; b++) {
    edges[b] = mn + b * width;
  }

  await chunked(count, cs, ye, function binChunk(start, end) {
    for (let i = start; i < end; i++) {
      let b = ((data[i] - mn) * inv) | 0;

      if (b < 0) { b = 0; }
      if (b >= bins) { b = bins - 1; }

      counts[b]++;
    }
  });

  return { counts: counts, edges: edges, min: mn, max: mx, binWidth: width, bins: bins };
}

// ============================================================================
// 12. SOA ROW KERNELS (sync + chunked)
// ============================================================================
export function soaMean(out, data, count, n) {
  const size = n | 0;

  for (let i = 0; i < count; i++) {
    const off = i * size;
    let s = 0;
    let c = 0;

    for (let j = 0; j < size; j++) {
      const x = data[off + j];
      const t = s + x;

      if (Math.abs(s) >= Math.abs(x)) {
        c += (s - t) + x;
      } else {
        c += (x - t) + s;
      }

      s = t;
    }

    out[i] = size > 0 ? (s + c) / size : 0;
  }

  return out;
}

export function soaVariance(out, data, count, n, sample) {
  const size = n | 0;
  const denom = sample === false ? size : size - 1;
  const s = acquireStatsScratch(size);
  const means = s.a;
  soaMean(means, data, count, size);

  for (let i = 0; i < count; i++) {
    const off = i * size;
    const m = means[i];
    let acc = 0;
    let c = 0;

    for (let j = 0; j < size; j++) {
      const d = data[off + j] - m;
      const x = d * d;
      const t = acc + x;

      if (Math.abs(acc) >= Math.abs(x)) {
        c += (acc - t) + x;
      } else {
        c += (x - t) + acc;
      }

      acc = t;
    }

    out[i] = denom > 0 ? (acc + c) / denom : 0;
  }

  releaseStatsScratch(s);
  return out;
}

export function soaStdDev(out, data, count, n, sample) {
  soaVariance(out, data, count, n, sample);

  for (let i = 0; i < count; i++) {
    out[i] = Math.sqrt(out[i]);
  }

  return out;
}

export function soaMinMax(outMin, outMax, data, count, n) {
  const size = n | 0;

  for (let i = 0; i < count; i++) {
    const off = i * size;
    let mn = Infinity;
    let mx = -Infinity;

    for (let j = 0; j < size; j++) {
      const v = data[off + j];

      if (v < mn) { mn = v; }
      if (v > mx) { mx = v; }
    }

    outMin[i] = size > 0 ? mn : 0;
    outMax[i] = size > 0 ? mx : 0;
  }

  return outMin;
}

export function soaZScore(buffer, count, n) {
  const size = n | 0;
  const s = acquireStatsScratch(size);
  const tmp = s.a;
  soaMean(tmp, buffer, count, size);

  for (let i = 0; i < count; i++) {
    const off = i * size;
    const m = tmp[i];
    let acc = 0;

    for (let j = 0; j < size; j++) {
      const d = buffer[off + j] - m;
      acc += d * d;
    }

    const sd = Math.sqrt(size > 1 ? acc / (size - 1) : 0);
    const inv = sd > EPSILON ? 1 / sd : 0;

    for (let j = 0; j < size; j++) {
      buffer[off + j] = (buffer[off + j] - m) * inv;
    }
  }

  releaseStatsScratch(s);
  return buffer;
}

export function soaSkewness(out, data, count, n) {
  const size = n | 0;
  const s = acquireStatsScratch(size);
  const means = s.a;
  soaMean(means, data, count, size);

  for (let i = 0; i < count; i++) {
    const off = i * size;
    const m = means[i];
    let m2 = 0;
    let m3 = 0;

    for (let j = 0; j < size; j++) {
      const d = data[off + j] - m;
      const d2 = d * d;
      m2 += d2;
      m3 += d2 * d;
    }

    m2 /= size;
    m3 /= size;

    if (size < 3 || m2 < EPSILON) {
      out[i] = 0;
    } else {
      out[i] = (m3 / Math.pow(m2, 1.5)) * Math.sqrt(size * (size - 1)) / (size - 2);
    }
  }

  releaseStatsScratch(s);
  return out;
}

export function soaKurtosis(out, data, count, n) {
  const size = n | 0;
  const s = acquireStatsScratch(size);
  const means = s.a;
  soaMean(means, data, count, size);

  for (let i = 0; i < count; i++) {
    const off = i * size;
    const m = means[i];
    let m2 = 0;
    let m4 = 0;

    for (let j = 0; j < size; j++) {
      const d = data[off + j] - m;
      const d2 = d * d;
      m2 += d2;
      m4 += d2 * d2;
    }

    m2 /= size;
    m4 /= size;

    if (size < 4 || m2 < EPSILON) {
      out[i] = 0;
    } else {
      const g2 = m4 / (m2 * m2) - 3;
      out[i] = ((size + 1) * g2 + 6) * (size - 1) / ((size - 2) * (size - 3));
    }
  }

  releaseStatsScratch(s);
  return out;
}

export async function soaMeanChunked(out, data, count, n, cs, ye, budget) {
  const size = n | 0;

  await chunkedBudget(count, cs || 256, ye, budget, function meanChunk(start, end) {
    for (let i = start; i < end; i++) {
      const off = i * size;
      let s = 0;
      let c = 0;

      for (let j = 0; j < size; j++) {
        const x = data[off + j];
        const t = s + x;

        if (Math.abs(s) >= Math.abs(x)) {
          c += (s - t) + x;
        } else {
          c += (x - t) + s;
        }

        s = t;
      }

      out[i] = size > 0 ? (s + c) / size : 0;
    }
  });

  return out;
}

export async function soaVarianceChunked(out, data, count, n, sample, cs, ye, budget) {
  const size = n | 0;
  const denom = sample === false ? size : size - 1;
  const means = acquireTypedArray(Float64Array, count);
  await soaMeanChunked(means, data, count, size, cs, ye, budget);

  await chunkedBudget(count, cs || 256, ye, budget, function varChunk(start, end) {
    for (let i = start; i < end; i++) {
      const off = i * size;
      const m = means[i];
      let acc = 0;
      let c = 0;

      for (let j = 0; j < size; j++) {
        const d = data[off + j] - m;
        const x = d * d;
        const t = acc + x;

        if (Math.abs(acc) >= Math.abs(x)) {
          c += (acc - t) + x;
        } else {
          c += (x - t) + acc;
        }

        acc = t;
      }

      out[i] = denom > 0 ? (acc + c) / denom : 0;
    }
  });

  releaseTypedArray(means);
  return out;
}

export async function soaStdDevChunked(out, data, count, n, sample, cs, ye, budget) {
  await soaVarianceChunked(out, data, count, n, sample, cs, ye, budget);

  await chunkedBudget(count, cs, ye, budget, function sqrtChunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = Math.sqrt(out[i]);
    }
  });

  return out;
}

export async function soaMinMaxChunked(outMin, outMax, data, count, n, cs, ye, budget) {
  const size = n | 0;

  await chunkedBudget(count, cs || 256, ye, budget, function minMaxChunk(start, end) {
    for (let i = start; i < end; i++) {
      const off = i * size;
      let mn = Infinity;
      let mx = -Infinity;

      for (let j = 0; j < size; j++) {
        const v = data[off + j];

        if (v < mn) { mn = v; }
        if (v > mx) { mx = v; }
      }

      outMin[i] = size > 0 ? mn : 0;
      outMax[i] = size > 0 ? mx : 0;
    }
  });

  return outMin;
}

export async function soaZScoreChunked(buffer, count, n, cs, ye, budget) {
  const size = n | 0;
  const means = acquireTypedArray(Float64Array, count);
  await soaMeanChunked(means, buffer, count, size, cs, ye, budget);

  await chunkedBudget(count, cs || 256, ye, budget, function zChunk(start, end) {
    for (let i = start; i < end; i++) {
      const off = i * size;
      const m = means[i];
      let acc = 0;

      for (let j = 0; j < size; j++) {
        const d = buffer[off + j] - m;
        acc += d * d;
      }

      const sd = Math.sqrt(size > 1 ? acc / (size - 1) : 0);
      const inv = sd > EPSILON ? 1 / sd : 0;

      for (let j = 0; j < size; j++) {
        buffer[off + j] = (buffer[off + j] - m) * inv;
      }
    }
  });

  releaseTypedArray(means);
  return buffer;
}

export async function soaSkewnessChunked(out, data, count, n, cs, ye, budget) {
  const size = n | 0;
  const means = acquireTypedArray(Float64Array, count);
  await soaMeanChunked(means, data, count, size, cs, ye, budget);

  await chunkedBudget(count, cs || 256, ye, budget, function skewChunk(start, end) {
    for (let i = start; i < end; i++) {
      const off = i * size;
      const m = means[i];
      let m2 = 0;
      let m3 = 0;

      for (let j = 0; j < size; j++) {
        const d = data[off + j] - m;
        const d2 = d * d;
        m2 += d2;
        m3 += d2 * d;
      }

      m2 /= size;
      m3 /= size;

      if (size < 3 || m2 < EPSILON) {
        out[i] = 0;
      } else {
        out[i] = (m3 / Math.pow(m2, 1.5)) * Math.sqrt(size * (size - 1)) / (size - 2);
      }
    }
  });

  releaseTypedArray(means);
  return out;
}

export async function soaKurtosisChunked(out, data, count, n, cs, ye, budget) {
  const size = n | 0;
  const means = acquireTypedArray(Float64Array, count);
  await soaMeanChunked(means, data, count, size, cs, ye, budget);

  await chunkedBudget(count, cs || 256, ye, budget, function kurtChunk(start, end) {
    for (let i = start; i < end; i++) {
      const off = i * size;
      const m = means[i];
      let m2 = 0;
      let m4 = 0;

      for (let j = 0; j < size; j++) {
        const d = data[off + j] - m;
        const d2 = d * d;
        m2 += d2;
        m4 += d2 * d2;
      }

      m2 /= size;
      m4 /= size;

      if (size < 4 || m2 < EPSILON) {
        out[i] = 0;
      } else {
        const g2 = m4 / (m2 * m2) - 3;
        out[i] = ((size + 1) * g2 + 6) * (size - 1) / ((size - 2) * (size - 3));
      }
    }
  });

  releaseTypedArray(means);
  return out;
}

// ============================================================================
// 13. DOMAIN HELPERS
// ============================================================================
export function ikStats(track, nSamples) {
  nSamples = nSamples === undefined ? (track.length / 3) | 0 : nSamples | 0;
  const nv = Math.max(0, nSamples - 1);
  const nc = Math.max(0, nSamples - 2);
  const s = acquireStatsScratch(Math.max(nv, nc, 1));
  const vel = s.a;
  const curvature = s.b;
  let pathLength = 0;

  for (let i = 1; i < nSamples; i++) {
    const dx = track[i * 3] - track[(i - 1) * 3];
    const dy = track[i * 3 + 1] - track[(i - 1) * 3 + 1];
    const dz = track[i * 3 + 2] - track[(i - 1) * 3 + 2];
    vel[i - 1] = Math.sqrt(dx * dx + dy * dy + dz * dz);
    pathLength += vel[i - 1];
  }

  for (let i = 2; i < nSamples; i++) {
    const a = vel[i - 2];
    const b = vel[i - 1];

    if (a < EPSILON || b < EPSILON) {
      curvature[i - 2] = 0;
      continue;
    }

    const ax = track[(i - 1) * 3] - track[(i - 2) * 3];
    const ay = track[(i - 1) * 3 + 1] - track[(i - 2) * 3 + 1];
    const az = track[(i - 1) * 3 + 2] - track[(i - 2) * 3 + 2];
    const bx = track[i * 3] - track[(i - 1) * 3];
    const by = track[i * 3 + 1] - track[(i - 1) * 3 + 1];
    const bz = track[i * 3 + 2] - track[(i - 1) * 3 + 2];

    const dot = clamp((ax * bx + ay * by + az * bz) / (a * b), -1, 1);
    const angle = Math.acos(dot);
    curvature[i - 2] = angle / (0.5 * (a + b));
  }

  const result = {
    pathLength: pathLength,
    meanVelocity: mean(vel, nv),
    varianceVelocity: variance(vel, nv),
    meanCurvature: mean(curvature, nc),
    varianceCurvature: variance(curvature, nc)
  };

  releaseStatsScratch(s);
  return result;
}

export function terrainStats(heights, n) {
  const size = n === undefined ? heights.length : n | 0;
  const mm = minMax(new Float64Array(2), heights, size);

  return {
    mean: mean(heights, size),
    variance: variance(heights, size),
    stdDev: Math.sqrt(variance(heights, size)),
    min: mm[0],
    max: mm[1],
    skewness: skewness(heights, size),
    kurtosis: kurtosis(heights, size),
    median: median(heights, size),
    iqr: iqr(heights, size)
  };
}

export function motionStats(velocities, n) {
  const size = n === undefined ? velocities.length : n | 0;
  return {
    meanSpeed: mean(velocities, size),
    varianceSpeed: variance(velocities, size),
    medianSpeed: median(velocities, size),
    maxSpeed: minMax(new Float64Array(2), velocities, size)[1],
    skewness: skewness(velocities, size)
  };
}

export function colorStats(rgb, count) {
  const n = count | 0;
  const s = acquireStatsScratch(n * 3);
  const r = s.a;
  const g = s.b;
  const b = s.c;

  for (let i = 0; i < n; i++) {
    r[i] = rgb[i * 3];
    g[i] = rgb[i * 3 + 1];
    b[i] = rgb[i * 3 + 2];
  }

  const result = {
    meanR: mean(r, n), meanG: mean(g, n), meanB: mean(b, n),
    stdR: stdDev(r, n), stdG: stdDev(g, n), stdB: stdDev(b, n),
    covRG: covariance(r, g, n), covRB: covariance(r, b, n), covGB: covariance(g, b, n),
    pearsonRG: pearson(r, g, n)
  };

  releaseStatsScratch(s);
  return result;
}

export function noiseStats(data, n, expectedMean, expectedVariance) {
  const size = n === undefined ? data.length : n | 0;
  const m = mean(data, size);
  const v = variance(data, size);
  const em = safeNumber(expectedMean, 0);
  const ev = safeNumber(expectedVariance, 1 / 3);

  return {
    mean: m,
    variance: v,
    skewness: skewness(data, size),
    kurtosis: kurtosis(data, size),
    meanError: Math.abs(m - em),
    varianceError: Math.abs(v - ev),
    passed: Math.abs(m - em) < 0.05 && Math.abs(v - ev) < 0.05 * Math.max(EPSILON, ev)
  };
}

// ============================================================================
// 14. SCRATCH POOL (ES2017-compatible, bounded swap-remove)
// ============================================================================
export class StatsScratch {
  constructor(size) {
    this.size = size || 256;
    this._dtype = getArrayType();
    this.a = acquireTypedArray(this._dtype, this.size);
    this.b = acquireTypedArray(this._dtype, this.size);
    this.c = acquireTypedArray(this._dtype, this.size);
  }

  ensure(n) {
    const need = Math.max(1, n | 0);
    const T = getArrayType();

    if (need <= this.size && T === this._dtype) {
      return this;
    }

    let cap = Math.max(this.size, need);

    if (cap > this.size) {
      let next = this.size > 0 ? this.size : 256;

      while (next < cap) {
        next *= 2;
      }

      cap = Math.min(next, MAX_UNITS);
    }

    const oldA = this.a;
    const oldB = this.b;
    const oldC = this.c;

    this.a = acquireTypedArray(T, cap);
    this.b = acquireTypedArray(T, cap);
    this.c = acquireTypedArray(T, cap);

    if (T === this._dtype && oldA) {
      this.a.set(oldA.subarray(0, Math.min(oldA.length, cap)));
    }

    releaseTypedArray(oldA);
    releaseTypedArray(oldB);
    releaseTypedArray(oldC);

    this.size = cap;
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
    const pool = StatsScratch._warm;
    let best = -1;

    for (let i = 0; i < pool.length; i++) {
      if (pool[i].size >= (size || 0)) {
        best = i;
        break;
      }
    }

    let s;

    if (best >= 0) {
      const last = pool.length - 1;
      s = pool[best];
      pool[best] = pool[last];
      pool[last] = undefined;
      pool.length = last;
    } else {
      s = new StatsScratch(256);
    }

    s.ensure(size || 256);
    return s;
  }

  static release(s) {
    if (!s) {
      return;
    }

    if (StatsScratch._warm.length < StatsScratch.MAX_POOLED) {
      StatsScratch._warm.push(s);
    } else {
      releaseTypedArray(s.a);
      releaseTypedArray(s.b);
      releaseTypedArray(s.c);
      s.a = null;
      s.b = null;
      s.c = null;
      s.size = 0;
    }
  }

  static resetWarmPool() {
    for (let i = 0; i < StatsScratch._warm.length; i++) {
      const s = StatsScratch._warm[i];
      releaseTypedArray(s.a);
      releaseTypedArray(s.b);
      releaseTypedArray(s.c);
      s.a = null;
      s.b = null;
      s.c = null;
      s.size = 0;
    }

    StatsScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      StatsScratch._warm.push(new StatsScratch(256));
    }
  }
}

StatsScratch._warm = [];
StatsScratch.MAX_POOLED = 32;

(function warmStatsScratch() {
  for (let i = 0; i < 4; i++) {
    StatsScratch._warm.push(new StatsScratch(256));
  }
})();

export function acquireStatsScratch(size) {
  return StatsScratch.acquire(size);
}

export function releaseStatsScratch(s) {
  StatsScratch.release(s);
}

export function createStatsScratchPool(capacity) {
  return createPool(
    function statsScratchFactory() { return new StatsScratch(256); },
    capacity || 8,
    function resetStatsScratch(s) { s.reset(); }
  );
}

// ============================================================================
// 15. GPU ATTRIBUTE BRIDGE (three.js r185)
// ============================================================================
const BufferAttributeClass = _pickClass(coreBufferAttribute, "BufferAttribute");
const InstancedBufferAttributeClass = _pickClass(coreInstancedAttribute, "InstancedBufferAttribute");
const InterleavedBufferClass = _pickClass(coreInterleaved, "InterleavedBuffer");
const InstancedInterleavedBufferClass = _pickClass(coreInstancedInterleaved, "InstancedInterleavedBuffer");
const BufferGeometryClass = _pickClass(coreGeometry, "BufferGeometry");
const EventDispatcherClass = _pickClass(coreEvents, "EventDispatcher");
const LayersClass = _pickClass(coreLayers, "Layers");
const TimerClass = _pickClass(coreTimer, "Timer");

export function flagStatsUpload(attr, count, itemSize) {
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

export function createStatsAttribute(count, itemSize, options) {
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

export function streamStatsToAttribute(attr, data, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? data.length : Math.min(count | 0, data.length);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 1);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const bias = options.bias === undefined ? 0 : options.bias;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = data[i] * scale + bias;
  }

  flagStatsUpload(attr, n, st);
  return n;
}

export function streamStatsResultsToAttribute(attr, batch, channel, count, options) {
  const src = batch.results[channel || "mean"];

  if (!src) {
    return 0;
  }

  return streamStatsToAttribute(attr, src, count === undefined ? batch.count : count, options);
}

export function streamHistogramToGeometry(geometry, hist, name) {
  if (!geometry || typeof geometry.setAttribute !== "function" || !hist) {
    return 0;
  }

  const bins = hist.bins | 0;
  const array = acquireTypedArray(Float32Array, bins);

  for (let i = 0; i < bins; i++) {
    array[i] = hist.counts[i];
  }

  if (BufferAttributeClass) {
    geometry.setAttribute(name || "histogram", new BufferAttributeClass(array, 1, false));
  }

  return bins;
}

export function createStatsDataTextureDescriptor(width, height, data, options) {
  options = options || {};

  return {
    isDataTexture: true,
    image: { data: data, width: width | 0, height: height | 0 },
    format: options.format || "red",
    type: options.type || "float",
    magFilter: options.magFilter || "nearest",
    minFilter: options.minFilter || "nearest",
    wrapS: options.wrap || "clamp",
    wrapT: options.wrap || "clamp",
    generateMipmaps: false,
    needsUpdate: true
  };
}

export function createStatsGeometry(options) {
  options = options || {};

  if (!BufferGeometryClass) {
    return null;
  }

  const geometry = new BufferGeometryClass();
  const count = options.count === undefined ? 0 : options.count | 0;

  if (count > 0) {
    geometry.setAttribute("statValue", createStatsAttribute(count, 1, options));

    if (options.summary === true) {
      geometry.setAttribute("statSummary", createStatsAttribute(count, 4, options));
    }
  }

  return geometry;
}

// ============================================================================
// 16. BATCH STATE (dense-array listeners)
// ============================================================================
export class StatsBatchState {
  constructor(count, n, options) {
    options = options || {};
    this.count = Math.max(0, count | 0);
    this.n = Math.max(1, n | 0);
    this._dtype = options.ArrayType || getArrayType();
    this.data = acquireTypedArray(this._dtype, this.count * this.n);
    this.results = {
      mean: acquireTypedArray(this._dtype, this.count),
      variance: acquireTypedArray(this._dtype, this.count),
      stdDev: acquireTypedArray(this._dtype, this.count),
      min: acquireTypedArray(this._dtype, this.count),
      max: acquireTypedArray(this._dtype, this.count),
      skewness: acquireTypedArray(this._dtype, this.count),
      kurtosis: acquireTypedArray(this._dtype, this.count)
    };
    this._listeners = [];
    this.layers = LayersClass ? new LayersClass() : { mask: 1 };
    this.time = 0;
    this.frame = 0;
    this.dirtyStart = 0;
    this.dirtyEnd = this.data.length;
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackStats(this);
    }
  }

  on(type, listener) {
    if (typeof listener === "function") {
      this._listeners.push({ type: type, fn: listener });
    }

    return this;
  }

  off(type, listener) {
    for (let i = this._listeners.length - 1; i >= 0; i--) {
      const l = this._listeners[i];

      if (l.type === type && (listener === undefined || l.fn === listener)) {
        const last = this._listeners.length - 1;
        this._listeners[i] = this._listeners[last];
        this._listeners.length = last;
      }
    }

    return this;
  }

  emit(type, detail) {
    for (let i = 0; i < this._listeners.length; i++) {
      const l = this._listeners[i];

      if (l.type === type) {
        try {
          l.fn({ type: type, detail: detail, target: this });
        } catch (error) {
          console.error("[063_statistics] listener failed", error);
        }
      }
    }

    return this;
  }

  markDirty(start, end) {
    const s = Math.max(0, start === undefined ? 0 : start | 0);
    const e = Math.min(this.data.length, end === undefined ? this.data.length : end | 0);
    this.dirtyStart = Math.min(this.dirtyStart, s);
    this.dirtyEnd = Math.max(this.dirtyEnd, e);
    return this;
  }

  clearDirty() {
    this.dirtyStart = this.data.length;
    this.dirtyEnd = 0;
    return this;
  }

  fromSamples(samples, count) {
    const b = count === undefined ? this.count : Math.min(count | 0, this.count);
    const size = this.n;

    for (let i = 0; i < b * size; i++) {
      this.data[i] = samples[i];
    }

    return this.markDirty(0, b * size);
  }

  compute() {
    soaMean(this.results.mean, this.data, this.count, this.n);
    soaVariance(this.results.variance, this.data, this.count, this.n);
    soaStdDev(this.results.stdDev, this.data, this.count, this.n);
    soaMinMax(this.results.min, this.results.max, this.data, this.count, this.n);
    soaSkewness(this.results.skewness, this.data, this.count, this.n);
    soaKurtosis(this.results.kurtosis, this.data, this.count, this.n);
    return this;
  }

  async computeChunked(cs, ye, budget) {
    await soaMeanChunked(this.results.mean, this.data, this.count, this.n, cs, ye, budget);
    await soaVarianceChunked(this.results.variance, this.data, this.count, this.n, true, cs, ye, budget);
    await soaStdDevChunked(this.results.stdDev, this.data, this.count, this.n, true, cs, ye, budget);
    await soaMinMaxChunked(this.results.min, this.results.max, this.data, this.count, this.n, cs, ye, budget);
    await soaSkewnessChunked(this.results.skewness, this.data, this.count, this.n, cs, ye, budget);
    await soaKurtosisChunked(this.results.kurtosis, this.data, this.count, this.n, cs, ye, budget);
    return this;
  }

  zScore() {
    soaZScore(this.data, this.count, this.n);
    return this.markDirty(0, this.data.length);
  }

  async zScoreChunked(cs, ye, budget) {
    await soaZScoreChunked(this.data, this.count, this.n, cs, ye, budget);
    return this.markDirty(0, this.data.length);
  }

  uploadTo(attr, channel, count, options) {
    if (channel === "data") {
      return streamStatsToAttribute(attr, this.data, count, options);
    }

    return streamStatsResultsToAttribute(attr, this, channel, count, options);
  }

  reset() {
    this.data.fill(0);

    const keys = Object.keys(this.results);

    for (let i = 0; i < keys.length; i++) {
      this.results[keys[i]].fill(0);
    }

    this.time = 0;
    this.frame = 0;
    return this.clearDirty();
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    this.data = retypeArray(this.data, T);

    const keys = Object.keys(this.results);

    for (let i = 0; i < keys.length; i++) {
      this.results[keys[i]] = retypeArray(this.results[keys[i]], T);
    }

    this._dtype = T;
    return this;
  }

  toTransferable(options) {
    return statsBatchToTransferable(this, options);
  }

  stats() {
    return {
      count: this.count,
      n: this.n,
      frame: this.frame,
      time: this.time,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    releaseTypedArray(this.data);
    this.data = null;

    const keys = Object.keys(this.results);

    for (let i = 0; i < keys.length; i++) {
      releaseTypedArray(this.results[keys[i]]);
    }

    this.results = {};
    this._listeners.length = 0;

    if (this._tracked) {
      untrackStats(this);
      this._tracked = false;
    }

    this.emit("dispose", null);
    return this;
  }
}

export function createStatsBatch(count, n, options) {
  return new StatsBatchState(count, n, options);
}

function trackStats(state) {
  if (!state) {
    return state;
  }

  if (_trackedStatsStates.indexOf(state) === -1) {
    _trackedStatsStates.push(state);
  }

  return state;
}

function untrackStats(state) {
  const i = _trackedStatsStates.indexOf(state);

  if (i !== -1) {
    _trackedStatsStates.splice(i, 1);
  }

  return state;
}

function clearTrackedStats() {
  _trackedStatsStates.length = 0;
}

function getTrackedStats() {
  return _trackedStatsStates;
}

function migrateAllStatsStates(targetPrecision) {
  for (let i = 0; i < _trackedStatsStates.length; i++) {
    try {
      _trackedStatsStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[063_statistics] migration failed", error);
    }
  }
}

// ============================================================================
// 17. ZERO-COPY TRANSFERABLE PACKETS
// ============================================================================
function _align(offset, alignment) {
  const rem = offset % alignment;
  return rem === 0 ? offset : offset + (alignment - rem);
}

export function statsBatchToTransferable(batch, options) {
  options = options || {};
  const samples = batch.data.length | 0;
  const rows = batch.count | 0;
  const code = _valueTypeCode(batch.data);
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);
  const includeResults = options.includeResults !== false;
  const resultChannels = includeResults ? 7 : 0;

  const dataOffset = _align(STAT_HEADER_BYTES, bpe);
  const resultsOffset = _align(dataOffset + samples * bpe, bpe);
  const total = resultsOffset + rows * resultChannels * bpe;
  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, STAT_HEADER_INTS);

  header[0] = STAT_MAGIC;
  header[1] = STAT_VERSION;
  header[2] = samples;
  header[3] = rows;
  header[4] = batch.n;
  header[5] = code;
  header[6] = resultChannels;
  header[7] = dataOffset;
  header[8] = resultsOffset;
  header[9] = 0;
  header[10] = 0;
  header[11] = 0;

  new T(buffer, dataOffset, samples).set(batch.data);

  if (includeResults) {
    const names = ["mean", "variance", "stdDev", "min", "max", "skewness", "kurtosis"];
    const view = new T(buffer, resultsOffset, rows * 7);

    for (let c = 0; c < 7; c++) {
      const src = batch.results[names[c]];

      for (let i = 0; i < rows; i++) {
        view[i * 7 + c] = src[i];
      }
    }
  }

  return {
    buffer: buffer,
    count: rows,
    n: batch.n,
    samples: samples,
    valueType: code,
    transferable: [buffer]
  };
}

export function statsBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, STAT_HEADER_INTS);

  if (header[0] !== STAT_MAGIC) {
    throw new Error("statsBatchFromTransferable: bad magic");
  }

  if (header[1] !== STAT_VERSION) {
    throw new Error("statsBatchFromTransferable: unsupported version " + header[1]);
  }

  const samples = header[2];
  const rows = header[3];
  const size = header[4];
  const code = header[5];
  const resultChannels = header[6];
  const dataOffset = header[7];
  const resultsOffset = header[8];
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;

  const batch = new StatsBatchState(rows, size, opts);
  batch.data.set(new T(buffer, dataOffset, samples));

  if (resultChannels >= 7) {
    const names = ["mean", "variance", "stdDev", "min", "max", "skewness", "kurtosis"];
    const view = new T(buffer, resultsOffset, rows * 7);

    for (let c = 0; c < 7; c++) {
      const dst = batch.results[names[c]];

      for (let i = 0; i < rows; i++) {
        dst[i] = view[i * 7 + c];
      }
    }
  }

  return batch.clearDirty();
}

export function createStatsPacketPool(capacity) {
  return createPool(
    function statsPacketFactory() {
      return { buffer: null, count: 0, n: 0, samples: 0, valueType: VT_F32, transferable: null };
    },
    capacity || 8,
    function resetStatsPacket(p) {
      p.buffer = null;
      p.count = 0;
      p.transferable = null;
    }
  );
}

// ============================================================================
// 18. FIXED-STEP STATISTICS STREAM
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

export function createStatsStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 256;

  const scheduler = createFixedStepScheduler(options.hz || 60, function statsFixedStep(dt) {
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
    step: function statsStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function statsStreamReset() {
      scheduler.reset();
      batch.reset();
      return this;
    },
    get time() { return batch.time; },
    get frame() { return batch.frame; }
  };
}

export async function runStatsBatchChunked(batch, generator, options) {
  options = options || {};
  const b = batch.count;
  const cs = options.chunkSize || 256;
  const ye = options.yieldEvery || DEVICE_BUDGET.yieldEvery;
  const budget = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;
  const dt = safeNumber(options.dt, 1 / 60);

  batch.time += dt;
  batch.frame++;

  await chunkedBudget(b, cs, ye, budget, function statsBatchChunk(start, end) {
    if (typeof generator === "function") {
      generator(batch, dt, start, end);
    }
  });

  batch.markDirty(0, batch.data.length);
  batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  return batch;
}

export function createStatsWorkerPool(size) {
  return createPool(
    function statsWorkerFactory() {
      return { busy: false, id: Math.random().toString(36).slice(2), packet: null };
    },
    size || 4,
    function resetStatsWorker(w) {
      w.busy = false;
      w.packet = null;
    }
  );
}

// ============================================================================
// 19. NAMESPACES
// ============================================================================
export const descriptive = {
  sum: sum,
  mean: mean,
  variance: variance,
  stdDev: stdDev,
  minMax: minMax,
  centralMoment: centralMoment,
  skewness: skewness,
  kurtosis: kurtosis,
  weightedMean: weightedMean,
  weightedVariance: weightedVariance,
  median: median,
  quantile: quantile,
  quantiles: quantiles,
  iqr: iqr,
  mad: mad,
  mode: mode
};

export const correlation = {
  covariance: covariance,
  pearson: pearson,
  spearman: spearman,
  kendall: kendall
};

export const distributions = {
  logGamma: logGamma,
  gammaFn: gammaFn,
  regularizedGammaP: regularizedGammaP,
  regularizedGammaQ: regularizedGammaQ,
  regularizedBeta: regularizedBeta,
  erf: erf,
  erfc: erfc,
  normalPDF: normalPDF,
  normalCDF: normalCDF,
  normalInvCDF: normalInvCDF,
  uniformPDF: uniformPDF,
  uniformCDF: uniformCDF,
  uniformInvCDF: uniformInvCDF,
  exponentialPDF: exponentialPDF,
  exponentialCDF: exponentialCDF,
  exponentialInvCDF: exponentialInvCDF,
  logNormalPDF: logNormalPDF,
  logNormalCDF: logNormalCDF,
  logNormalInvCDF: logNormalInvCDF,
  gammaPDF: gammaPDF,
  gammaCDF: gammaCDF,
  gammaInvCDF: gammaInvCDF,
  betaPDF: betaPDF,
  betaCDF: betaCDF,
  betaInvCDF: betaInvCDF,
  chiSquarePDF: chiSquarePDF,
  chiSquareCDF: chiSquareCDF,
  chiSquareInvCDF: chiSquareInvCDF,
  studentTPDF: studentTPDF,
  studentTCDF: studentTCDF,
  studentTInvCDF: studentTInvCDF,
  fPDF: fPDF,
  fCDF: fCDF,
  fInvCDF: fInvCDF,
  poissonPMF: poissonPMF,
  binomialPMF: binomialPMF
};

export const samplingNs = {
  createRNG: createRNG,
  uniform: sampleUniform,
  normal: sampleNormal,
  exponential: sampleExponential,
  logNormal: sampleLogNormal,
  gamma: sampleGamma,
  beta: sampleBeta,
  chiSquare: sampleChiSquare,
  studentT: sampleStudentT,
  f: sampleF,
  poisson: samplePoisson,
  bernoulli: sampleBernoulli,
  binomial: sampleBinomial,
  dirichlet: sampleDirichlet
};

export const fitting = {
  normal: fitNormal,
  uniform: fitUniform,
  exponential: fitExponential,
  logNormal: fitLogNormal,
  gamma: fitGamma,
  beta: fitBeta,
  poisson: fitPoisson
};

export const tests = {
  z: zTest,
  tOneSample: tTestOneSample,
  tTwoSample: tTestTwoSample,
  tPaired: tTestPaired,
  chiSquare: chiSquareTest,
  chiSquareIndependence: chiSquareIndependence,
  f: fTest,
  ks: ksTest,
  ks2: ksTest2,
  mannWhitneyU: mannWhitneyU,
  anovaOneWay: anovaOneWay
};

export const histograms = {
  build: histogram,
  release: releaseHistogram,
  soa: soaHistogram,
  soaChunked: soaHistogramChunked
};

export const soa = {
  mean: soaMean,
  variance: soaVariance,
  stdDev: soaStdDev,
  minMax: soaMinMax,
  zScore: soaZScore,
  skewness: soaSkewness,
  kurtosis: soaKurtosis,
  meanChunked: soaMeanChunked,
  varianceChunked: soaVarianceChunked,
  stdDevChunked: soaStdDevChunked,
  minMaxChunked: soaMinMaxChunked,
  zScoreChunked: soaZScoreChunked,
  skewnessChunked: soaSkewnessChunked,
  kurtosisChunked: soaKurtosisChunked
};

export const domain = {
  ik: ikStats,
  terrain: terrainStats,
  motion: motionStats,
  color: colorStats,
  noise: noiseStats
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
  Scratch: StatsScratch,
  acquireScratch: acquireStatsScratch,
  releaseScratch: releaseStatsScratch,
  createScratchPool: createStatsScratchPool,
  stats: poolStats
};

export const states = {
  Batch: StatsBatchState,
  create: createStatsBatch,
  track: trackStats,
  untrack: untrackStats,
  clearTracked: clearTrackedStats,
  getTracked: getTrackedStats,
  migrateAll: migrateAllStatsStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const gpu = {
  flagUpload: flagStatsUpload,
  createAttribute: createStatsAttribute,
  createGeometry: createStatsGeometry,
  createDataTextureDescriptor: createStatsDataTextureDescriptor,
  streamData: streamStatsToAttribute,
  streamResults: streamStatsResultsToAttribute,
  streamHistogram: streamHistogramToGeometry
};

export const transfer = {
  toTransferable: statsBatchToTransferable,
  fromTransferable: statsBatchFromTransferable,
  createPacketPool: createStatsPacketPool
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createStatsStream: createStatsStream,
  createStatsWorkerPool: createStatsWorkerPool,
  runChunked: runStatsBatchChunked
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
  special: special,
  dualNumbers: dualNumbers
};

export const core = {
  EventDispatcher: EventDispatcherClass,
  Layers: LayersClass,
  Timer: TimerClass,
  BufferAttribute: BufferAttributeClass,
  InstancedBufferAttribute: InstancedBufferAttributeClass,
  InterleavedBuffer: InterleavedBufferClass,
  InstancedInterleavedBuffer: InstancedInterleavedBufferClass,
  BufferGeometry: BufferGeometryClass
};

export const namespace = {
  descriptive: descriptive,
  correlation: correlation,
  distributions: distributions,
  sampling: samplingNs,
  fitting: fitting,
  tests: tests,
  histograms: histograms,
  soa: soa,
  domain: domain,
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
// 20. FOUNDATION RE-EXPORTS
// ============================================================================
export {
  EPSILON,
  MAX_UNITS,
  getPrecision,
  setPrecision,
  onPrecisionChange,
  getArrayType,
  yieldToMain,
  chunked,
  chunkedBudget,
  trackStats,
  untrackStats,
  clearTrackedStats,
  getTrackedStats,
  migrateAllStatsStates
};

// ============================================================================
// 21. DEFAULT EXPORT
// ============================================================================
export default {
  VERSION,
  EPSILON,
  MAX_UNITS,
  StaticDrawUsage,
  DynamicDrawUsage,
  StreamDrawUsage,
  StatsScratch,
  StatsBatchState,
  descriptive,
  correlation,
  distributions,
  sampling: samplingNs,
  fitting,
  tests,
  histograms,
  soa,
  domain,
  pools,
  states,
  precision,
  gpu,
  transfer,
  animation,
  math,
  core,
  namespace,
  createStatsBatch,
  createStatsScratchPool,
  createStatsPacketPool,
  createStatsAttribute,
  createStatsGeometry,
  createStatsDataTextureDescriptor,
  createFixedStepScheduler,
  createStatsStream,
  createStatsWorkerPool,
  runStatsBatchChunked,
  statsBatchToTransferable,
  statsBatchFromTransferable,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  yieldToMain
};

