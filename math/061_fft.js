// file number : 061
// full path name : src/core/061_fft.js
// description : Complete FFT / spectral system (native ESM) — radix-2 and radix-4
//               Cooley–Tukey for power-of-two sizes, Bluestein chirp-z for arbitrary
//               sizes, real-valued FFT (RFFT / IRFFT halving the work), 2D and 3D
//               transforms for procedural textures and volumetric data, DCT-I / II /
//               III / IV, DST-I / II, cached FFT plans (bit-reversal, base-4 digit
//               reversal, twiddle factors and Bluestein chirps computed ONCE per
//               size), windowing (Hann / Hamming / Blackman / Blackman-Harris /
//               Kaiser / Tukey / Flat-top / Welch), FFT convolution and correlation,
//               power / phase / magnitude spectra, spectral filtering, phase-vocoder
//               time-stretch and pitch-shift, FFT-shift and frequency bins, plus
//               domain synthesis (ocean, terrain, clouds, bloom, motion, orbital,
//               colour). Adds a complete SOA batch layer for 1M..10M samples with
//               chunked non-blocking variants, a byte-budgeted 10M-unit zero-GC pool
//               system (typed arrays, plans, scratch, spectra, update ranges),
//               live Float16 / Float32 / Float64 precision migration with Float64
//               internal kernels, dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute / InterleavedBuffer / DataTexture streaming,
//               BufferGeometry baking, EventDispatcher / Layers / Timer core
//               integration, zero-copy transferable worker packets, and deterministic
//               fixed-step spectral streams. Every split identifier of the previous
//               revision is repaired, `require` / `exports.X` are replaced by hoisting
//               ESM declarations, ES2022 static blocks and private static fields are
//               removed so older Android WebViews parse the file, the monkey-patched
//               `_fftScratchPool.acquire` is a real class-backed pool, and
//               `FFTScratch` warm-pool removal is swap-remove instead of splice.
//               No strict-mode directive, no CommonJS, no Vite, no Vue, no client
//               bundler, no static-server requirement, no CDN request.
// best for : 3d graphics — FFT ocean / water simulation, spectral terrain and cloud
//            synthesis, frequency-domain bloom / convolution / depth-of-field,
//            volumetric texture generation, procedural motion and orbital
//            perturbation spectra, spectral colour grading, audio-reactive visuals,
//            1M..10M-sample real-time spectral pipelines on Android 64-bit without
//            freezing the main thread, and seamless streaming into three.js r185
//            instanced attributes and DataTextures.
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
const HALF_PI = PI * 0.5;
const LN2 = Math.LN2;
const EPSILON = 1e-12;

const MAX_UNITS = 10000000;
const CHUNK_SIZE = 32768;
const HEAVY_CHUNK_SIZE = 4096;
const CHUNK_YIELD_EVERY = 4;
const BUDGET_MS = 6;

const PLAN_CACHE_MAX = 64;
const KERNEL_CACHE_MAX = 32;

const FFT_MAGIC = 0x46465431; // "FFT1"
const FFT_VERSION = 1;
const FFT_HEADER_INTS = 12;
const FFT_HEADER_BYTES = FFT_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const StaticDrawUsage = 35044;
export const DynamicDrawUsage = 35048;
export const StreamDrawUsage = 35040;

export const DCT_I = 1;
export const DCT_II = 2;
export const DCT_III = 3;
export const DCT_IV = 4;
export const DST_I = 1;
export const DST_II = 2;

const _wA = new Float64Array(2);
const _wB = new Float64Array(2);
const _sA = new Float64Array(4);
const _sB = new Float64Array(4);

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

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mod1(v) {
  v = v % 1;
  return v < 0 ? v + 1 : v;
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
const _trackedFFTStates = [];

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
      console.error("[061_fft] precision listener failed", error);
    }
  }

  migrateAllFFTStates(precision);
  FFTScratch.resetWarmPool();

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
    plans: _planCache.size,
    kernels: _kernelCache.size,
    scratch: FFTScratch._warm.length,
    ranges: _rangePool.length
  };
}

// ============================================================================
// 4. SIZE UTILITIES
// ============================================================================
export function isPowerOf2(n) {
  const v = n | 0;
  return v > 0 && (v & (v - 1)) === 0;
}

export function nextPowerOf2(n) {
  let v = Math.max(1, n | 0);

  if (isPowerOf2(v)) {
    return v;
  }

  v--;
  v |= v >> 1;
  v |= v >> 2;
  v |= v >> 4;
  v |= v >> 8;
  v |= v >> 16;
  v++;

  return v > 0 ? v : 1;
}

export function log2Int(n) {
  let v = n | 0;
  let k = 0;

  while (v > 1) {
    v >>= 1;
    k++;
  }

  return k;
}

function _bitReverseTable(n) {
  const rev = new Uint32Array(n);
  const bits = log2Int(n);

  for (let i = 0; i < n; i++) {
    let x = i;
    let r = 0;

    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }

    rev[i] = r >>> 0;
  }

  return rev;
}

function _digitReverseTable4(n) {
  const rev = new Uint32Array(n);
  const digits = log2Int(n) >> 1;

  for (let i = 0; i < n; i++) {
    let x = i;
    let r = 0;

    for (let d = 0; d < digits; d++) {
      r = (r << 2) | (x & 3);
      x >>= 2;
    }

    rev[i] = r >>> 0;
  }

  return rev;
}

// ============================================================================
// 5. FFT PLAN (twiddles + reversal + Bluestein, computed ONCE per size)
// ============================================================================
const _planCache = new Map();
const _kernelCache = new Map();

export class FFTPlan {
  constructor(n) {
    this.n = Math.max(1, n | 0);
    this.powerOf2 = isPowerOf2(this.n);
    this.log2 = this.powerOf2 ? log2Int(this.n) : 0;
    this.radix4 = this.powerOf2 && (this.log2 & 1) === 0 && this.log2 >= 2;

    if (this.powerOf2) {
      this.rev = this.radix4 ? _digitReverseTable4(this.n) : _bitReverseTable(this.n);
      this.cos = new Float64Array(this.n >> 1);
      this.sin = new Float64Array(this.n >> 1);

      for (let k = 0; k < (this.n >> 1); k++) {
        const a = TAU * k / this.n;
        this.cos[k] = Math.cos(a);
        this.sin[k] = -Math.sin(a);
      }

      this.bluestein = null;
    } else {
      this.rev = null;
      this.cos = null;
      this.sin = null;
      this.bluestein = this._buildBluestein();
    }

    this.bytes = this._byteSize();
  }

  _byteSize() {
    let b = 0;

    if (this.rev) { b += this.rev.byteLength; }
    if (this.cos) { b += this.cos.byteLength; }
    if (this.sin) { b += this.sin.byteLength; }

    if (this.bluestein) {
      b += this.bluestein.chirpRe.byteLength;
      b += this.bluestein.chirpIm.byteLength;
      b += this.bluestein.kernelRe.byteLength;
      b += this.bluestein.kernelIm.byteLength;
      b += this.bluestein.plan ? this.bluestein.plan.bytes : 0;
    }

    return b;
  }

  _buildBluestein() {
    const n = this.n;
    const m = nextPowerOf2(2 * n - 1);
    const chirpRe = new Float64Array(n);
    const chirpIm = new Float64Array(n);
    const twoN = 2 * n;

    for (let k = 0; k < n; k++) {
      const k2 = (k * k) % twoN;
      const a = PI * k2 / n;
      chirpRe[k] = Math.cos(a);
      chirpIm[k] = -Math.sin(a);
    }

    const bRe = new Float64Array(m);
    const bIm = new Float64Array(m);

    bRe[0] = chirpRe[0];
    bIm[0] = -chirpIm[0];

    for (let k = 1; k < n; k++) {
      bRe[k] = chirpRe[k];
      bIm[k] = -chirpIm[k];
      bRe[m - k] = chirpRe[k];
      bIm[m - k] = -chirpIm[k];
    }

    const inner = new FFTPlan(m);
    _fftInPlace(bRe, bIm, inner, false);

    return {
      m: m,
      plan: inner,
      chirpRe: chirpRe,
      chirpIm: chirpIm,
      kernelRe: bRe,
      kernelIm: bIm,
      aRe: new Float64Array(m),
      aIm: new Float64Array(m)
    };
  }

  dispose() {
    this.rev = null;
    this.cos = null;
    this.sin = null;
    this.bluestein = null;
    this.bytes = 0;
  }
}

export function getPlan(n) {
  const size = Math.max(1, n | 0);
  let plan = _planCache.get(size);

  if (plan) {
    return plan;
  }

  plan = new FFTPlan(size);

  if (_planCache.size >= PLAN_CACHE_MAX) {
    const firstKey = _planCache.keys().next().value;
    const old = _planCache.get(firstKey);

    if (old) {
      old.dispose();
    }

    _planCache.delete(firstKey);
  }

  _planCache.set(size, plan);
  return plan;
}

export function clearPlanCache() {
  _planCache.forEach(function disposePlan(plan) {
    plan.dispose();
  });

  _planCache.clear();
  _kernelCache.clear();
}

export function planCacheStats() {
  let bytes = 0;

  _planCache.forEach(function sumPlan(plan) {
    bytes += plan.bytes;
  });

  return { count: _planCache.size, bytes: bytes, kernels: _kernelCache.size };
}

// ============================================================================
// 6. CORE COMPLEX KERNELS (in-place, zero allocation)
// ============================================================================
function _fftRadix2(re, im, plan, inverse) {
  const n = plan.n;
  const rev = plan.rev;
  const cosT = plan.cos;
  const sinT = plan.sin;
  const sign = inverse ? -1 : 1;

  for (let i = 0; i < n; i++) {
    const j = rev[i];

    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;

    for (let i = 0; i < n; i += size) {
      for (let j = 0; j < half; j++) {
        const k = j * step;
        const wr = cosT[k];
        const wi = sign * sinT[k];
        const a = i + j;
        const b = a + half;

        const xr = re[b];
        const xi = im[b];
        const tr = xr * wr - xi * wi;
        const ti = xr * wi + xi * wr;

        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

function _fftRadix4(re, im, plan, inverse) {
  const n = plan.n;
  const rev = plan.rev;
  const cosT = plan.cos;
  const sinT = plan.sin;
  const sign = inverse ? -1 : 1;

  for (let i = 0; i < n; i++) {
    const j = rev[i];

    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }

  for (let size = 4; size <= n; size <<= 2) {
    const quarter = size >> 2;
    const step = n / size;

    for (let i = 0; i < n; i += size) {
      for (let j = 0; j < quarter; j++) {
        const k1 = j * step;
        const k2 = k1 * 2;
        const k3 = k1 * 3;

        const i0 = i + j;
        const i1 = i0 + quarter;
        const i2 = i1 + quarter;
        const i3 = i2 + quarter;

        const a0r = re[i0], a0i = im[i0];
        const a1r = re[i1], a1i = im[i1];
        const a2r = re[i2], a2i = im[i2];
        const a3r = re[i3], a3i = im[i3];

        const c1 = cosT[k1], s1 = sign * sinT[k1];
        const c2 = cosT[k2], s2 = sign * sinT[k2];
        const c3 = cosT[k3], s3 = sign * sinT[k3];

        const t1r = a1r * c1 - a1i * s1;
        const t1i = a1r * s1 + a1i * c1;
        const t2r = a2r * c2 - a2i * s2;
        const t2i = a2r * s2 + a2i * c2;
        const t3r = a3r * c3 - a3i * s3;
        const t3i = a3r * s3 + a3i * c3;

        const u0r = a0r + t2r, u0i = a0i + t2i;
        const u1r = a0r - t2r, u1i = a0i - t2i;
        const u2r = t1r + t3r, u2i = t1i + t3i;
        const u3r = t1r - t3r, u3i = t1i - t3i;

        re[i0] = u0r + u2r;
        im[i0] = u0i + u2i;
        re[i2] = u0r - u2r;
        im[i2] = u0i - u2i;

        if (!inverse) {
          re[i1] = u1r + u3i;
          im[i1] = u1i - u3r;
          re[i3] = u1r - u3i;
          im[i3] = u1i + u3r;
        } else {
          re[i1] = u1r - u3i;
          im[i1] = u1i + u3r;
          re[i3] = u1r + u3i;
          im[i3] = u1i - u3r;
        }
      }
    }
  }
}

function _fftBluestein(re, im, plan, inverse) {
  const n = plan.n;
  const bl = plan.bluestein;
  const m = bl.m;
  const aRe = bl.aRe;
  const aIm = bl.aIm;
  const sign = inverse ? -1 : 1;

  aRe.fill(0);
  aIm.fill(0);

  for (let k = 0; k < n; k++) {
    const cr = bl.chirpRe[k];
    const ci = sign * bl.chirpIm[k];
    const xr = re[k];
    const xi = im[k];
    aRe[k] = xr * cr - xi * ci;
    aIm[k] = xr * ci + xi * cr;
  }

  _fftInPlace(aRe, aIm, bl.plan, false);

  const kRe = bl.kernelRe;
  const kIm = bl.kernelIm;

  for (let k = 0; k < m; k++) {
    const ar = aRe[k], ai = aIm[k];
    const br = kRe[k], bi = sign * kIm[k];
    aRe[k] = ar * br - ai * bi;
    aIm[k] = ar * bi + ai * br;
  }

  _fftInPlace(aRe, aIm, bl.plan, true);

  const invM = 1 / m;

  for (let k = 0; k < n; k++) {
    const cr = bl.chirpRe[k];
    const ci = sign * bl.chirpIm[k];
    const xr = aRe[k] * invM;
    const xi = aIm[k] * invM;
    re[k] = xr * cr - xi * ci;
    im[k] = xr * ci + xi * cr;
  }
}

function _fftInPlace(re, im, plan, inverse) {
  const n = plan.n;

  if (n <= 1) {
    return;
  }

  if (!plan.powerOf2) {
    _fftBluestein(re, im, plan, inverse);
    return;
  }

  if (plan.radix4) {
    _fftRadix4(re, im, plan, inverse);
  } else {
    _fftRadix2(re, im, plan, inverse);
  }
}

// ============================================================================
// 7. PUBLIC 1D TRANSFORMS
// ============================================================================
export function fft1D(re, im, n, inverse) {
  const size = n === undefined ? re.length : n | 0;
  const plan = getPlan(size);
  _fftInPlace(re, im, plan, inverse === true);
  return re;
}

export function ifft1D(re, im, n, normalize) {
  const size = n === undefined ? re.length : n | 0;
  const plan = getPlan(size);
  _fftInPlace(re, im, plan, true);

  if (normalize !== false) {
    const inv = 1 / size;

    for (let i = 0; i < size; i++) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }

  return re;
}

export function fftInterleaved(data, n, inverse) {
  const size = n === undefined ? (data.length >> 1) : n | 0;
  const plan = getPlan(size);
  const scratch = acquireFFTScratch(size);
  const re = scratch.re;
  const im = scratch.im;

  for (let i = 0; i < size; i++) {
    re[i] = data[i * 2];
    im[i] = data[i * 2 + 1];
  }

  _fftInPlace(re, im, plan, inverse === true);

  if (inverse === true) {
    const inv = 1 / size;

    for (let i = 0; i < size; i++) {
      data[i * 2] = re[i] * inv;
      data[i * 2 + 1] = im[i] * inv;
    }
  } else {
    for (let i = 0; i < size; i++) {
      data[i * 2] = re[i];
      data[i * 2 + 1] = im[i];
    }
  }

  releaseFFTScratch(scratch);
  return data;
}

export function rfft1D(outRe, outIm, real, n) {
  const size = n === undefined ? real.length : n | 0;

  if (size < 2 || (size & 1) !== 0) {
    const plan = getPlan(size);
    const scratch = acquireFFTScratch(size);

    for (let i = 0; i < size; i++) {
      scratch.re[i] = real[i];
      scratch.im[i] = 0;
    }

    _fftInPlace(scratch.re, scratch.im, plan, false);

    const bins = (size >> 1) + 1;

    for (let k = 0; k < bins; k++) {
      outRe[k] = scratch.re[k];
      outIm[k] = scratch.im[k];
    }

    releaseFFTScratch(scratch);
    return outRe;
  }

  const half = size >> 1;
  const plan = getPlan(half);
  const scratch = acquireFFTScratch(half);
  const re = scratch.re;
  const im = scratch.im;

  for (let j = 0; j < half; j++) {
    re[j] = real[j * 2];
    im[j] = real[j * 2 + 1];
  }

  _fftInPlace(re, im, plan, false);

  const invN = 1 / size;

  for (let k = 0; k <= half; k++) {
    const kp = (half - k) % half;
    const zr = re[k], zi = im[k];
    const pr = re[kp], pi = -im[kp];

    const sr = 0.5 * (zr + pr);
    const si = 0.5 * (zi + pi);
    const dr = 0.5 * (zr - pr);
    const di = 0.5 * (zi - pi);

    const a = TAU * k * invN;
    const wr = Math.cos(a);
    const wi = -Math.sin(a);

    const tr = dr * wr - di * wi;
    const ti = dr * wi + di * wr;

    outRe[k] = sr + ti;
    outIm[k] = si - tr;
  }

  releaseFFTScratch(scratch);
  return outRe;
}

export function irfft1D(outReal, inRe, inIm, n) {
  const bins = inRe.length;
  const size = n === undefined ? (bins - 1) * 2 : n | 0;
  const half = size >> 1;
  const plan = getPlan(half);
  const scratch = acquireFFTScratch(half);
  const re = scratch.re;
  const im = scratch.im;
  const invN = 1 / size;

  for (let k = 0; k < half; k++) {
    const kp = (half - k) % half;
    const xr = inRe[k], xi = inIm[k];
    const pr = inRe[kp], pi = -inIm[kp];

    const sr = 0.5 * (xr + pr);
    const si = 0.5 * (xi + pi);
    const dr = 0.5 * (xr - pr);
    const di = 0.5 * (xi - pi);

    const a = TAU * k * invN;
    const wr = Math.cos(a);
    const wi = Math.sin(a);

    const tr = dr * wr - di * wi;
    const ti = dr * wi + di * wr;

    re[k] = sr - ti;
    im[k] = si + tr;
  }

  _fftInPlace(re, im, plan, true);

  const invHalf = 1 / half;

  for (let j = 0; j < half; j++) {
    outReal[j * 2] = re[j] * invHalf;
    outReal[j * 2 + 1] = im[j] * invHalf;
  }

  releaseFFTScratch(scratch);
  return outReal;
}

// ============================================================================
// 8. 2D / 3D TRANSFORMS
// ============================================================================
export function fft2D(re, im, width, height, inverse) {
  const w = width | 0;
  const h = height | 0;
  const planRow = getPlan(w);
  const planCol = getPlan(h);
  const scratch = acquireFFTScratch(Math.max(w, h));
  const tr = scratch.re;
  const ti = scratch.im;
  const inv = inverse === true;

  for (let y = 0; y < h; y++) {
    const base = y * w;

    for (let x = 0; x < w; x++) {
      tr[x] = re[base + x];
      ti[x] = im[base + x];
    }

    _fftInPlace(tr, ti, planRow, inv);

    for (let x = 0; x < w; x++) {
      re[base + x] = tr[x];
      im[base + x] = ti[x];
    }
  }

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      tr[y] = re[y * w + x];
      ti[y] = im[y * w + x];
    }

    _fftInPlace(tr, ti, planCol, inv);

    for (let y = 0; y < h; y++) {
      re[y * w + x] = tr[y];
      im[y * w + x] = ti[y];
    }
  }

  if (inv) {
    const scale = 1 / (w * h);

    for (let i = 0; i < w * h; i++) {
      re[i] *= scale;
      im[i] *= scale;
    }
  }

  releaseFFTScratch(scratch);
  return re;
}

export function ifft2D(re, im, width, height) {
  return fft2D(re, im, width, height, true);
}

export function rfft2D(outRe, outIm, real, width, height) {
  const w = width | 0;
  const h = height | 0;
  const re = acquireTypedArray(Float64Array, w * h);
  const im = acquireTypedArray(Float64Array, w * h);

  for (let i = 0; i < w * h; i++) {
    re[i] = real[i];
  }

  fft2D(re, im, w, h, false);

  const bins = (w >> 1) + 1;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < bins; x++) {
      const dst = y * bins + x;
      const src = y * w + x;
      outRe[dst] = re[src];
      outIm[dst] = im[src];
    }
  }

  releaseTypedArray(re);
  releaseTypedArray(im);
  return outRe;
}

export function fft3D(re, im, width, height, depth, inverse) {
  const w = width | 0;
  const h = height | 0;
  const d = depth | 0;
  const maxDim = Math.max(w, h, d);
  const planX = getPlan(w);
  const planY = getPlan(h);
  const planZ = getPlan(d);
  const scratch = acquireFFTScratch(maxDim);
  const tr = scratch.re;
  const ti = scratch.im;
  const inv = inverse === true;
  const plane = w * h;

  for (let z = 0; z < d; z++) {
    for (let y = 0; y < h; y++) {
      const base = z * plane + y * w;

      for (let x = 0; x < w; x++) {
        tr[x] = re[base + x];
        ti[x] = im[base + x];
      }

      _fftInPlace(tr, ti, planX, inv);

      for (let x = 0; x < w; x++) {
        re[base + x] = tr[x];
        im[base + x] = ti[x];
      }
    }
  }

  for (let z = 0; z < d; z++) {
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        const idx = z * plane + y * w + x;
        tr[y] = re[idx];
        ti[y] = im[idx];
      }

      _fftInPlace(tr, ti, planY, inv);

      for (let y = 0; y < h; y++) {
        const idx = z * plane + y * w + x;
        re[idx] = tr[y];
        im[idx] = ti[y];
      }
    }
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let z = 0; z < d; z++) {
        const idx = z * plane + y * w + x;
        tr[z] = re[idx];
        ti[z] = im[idx];
      }

      _fftInPlace(tr, ti, planZ, inv);

      for (let z = 0; z < d; z++) {
        const idx = z * plane + y * w + x;
        re[idx] = tr[z];
        im[idx] = ti[z];
      }
    }
  }

  if (inv) {
    const scale = 1 / (w * h * d);
    const total = plane * d;

    for (let i = 0; i < total; i++) {
      re[i] *= scale;
      im[i] *= scale;
    }
  }

  releaseFFTScratch(scratch);
  return re;
}

export function ifft3D(re, im, width, height, depth) {
  return fft3D(re, im, width, height, depth, true);
}

export async function fft2DChunked(re, im, width, height, inverse, cs, ye, budget) {
  const w = width | 0;
  const h = height | 0;
  const planRow = getPlan(w);
  const planCol = getPlan(h);
  const inv = inverse === true;

  await chunkedBudget(h, cs || 64, ye, budget, function rowChunk(s, e) {
    const scratch = acquireFFTScratch(w);

    for (let y = s; y < e; y++) {
      const base = y * w;

      for (let x = 0; x < w; x++) {
        scratch.re[x] = re[base + x];
        scratch.im[x] = im[base + x];
      }

      _fftInPlace(scratch.re, scratch.im, planRow, inv);

      for (let x = 0; x < w; x++) {
        re[base + x] = scratch.re[x];
        im[base + x] = scratch.im[x];
      }
    }

    releaseFFTScratch(scratch);
  });

  await chunkedBudget(w, cs || 64, ye, budget, function colChunk(s, e) {
    const scratch = acquireFFTScratch(h);

    for (let x = s; x < e; x++) {
      for (let y = 0; y < h; y++) {
        scratch.re[y] = re[y * w + x];
        scratch.im[y] = im[y * w + x];
      }

      _fftInPlace(scratch.re, scratch.im, planCol, inv);

      for (let y = 0; y < h; y++) {
        re[y * w + x] = scratch.re[y];
        im[y * w + x] = scratch.im[y];
      }
    }

    releaseFFTScratch(scratch);
  });

  if (inv) {
    const scale = 1 / (w * h);

    await chunkedBudget(w * h, cs, ye, budget, function normalizeChunk(s, e) {
      for (let i = s; i < e; i++) {
        re[i] *= scale;
        im[i] *= scale;
      }
    });
  }

  return re;
}

// ============================================================================
// 9. DCT / DST
// ============================================================================
function _dctKernel(type, n) {
  const key = type + "|" + n;
  let kernel = _kernelCache.get(key);

  if (kernel) {
    return kernel;
  }

  const table = new Float64Array(n * n);

  for (let k = 0; k < n; k++) {
    for (let j = 0; j < n; j++) {
      let v = 0;

      if (type === DCT_I) {
        v = n > 1 ? Math.cos(PI * j * k / (n - 1)) : 1;
      } else if (type === DCT_IV) {
        v = Math.cos(PI * (2 * j + 1) * (2 * k + 1) / (4 * n));
      } else if (type === 100 + DST_I) {
        v = n > 1 ? Math.sin(PI * (j + 1) * (k + 1) / (n + 1)) : 0;
      } else if (type === 100 + DST_II) {
        v = Math.sin(PI * (2 * j + 1) * (k + 1) / (2 * n));
      }

      table[k * n + j] = v;
    }
  }

  if (_kernelCache.size >= KERNEL_CACHE_MAX) {
    const firstKey = _kernelCache.keys().next().value;
    _kernelCache.delete(firstKey);
  }

  _kernelCache.set(key, table);
  return table;
}

function _applyKernel(out, input, n, table) {
  for (let k = 0; k < n; k++) {
    let sum = 0;
    const base = k * n;

    for (let j = 0; j < n; j++) {
      sum += table[base + j] * input[j];
    }

    out[k] = sum;
  }

  return out;
}

export function dct1D(out, input, n, type) {
  const size = n === undefined ? input.length : n | 0;
  const kind = type === undefined ? DCT_II : type | 0;

  if (kind === DCT_II) {
    const plan = getPlan(size);
    const scratch = acquireFFTScratch(size);
    const re = scratch.re;
    const im = scratch.im;
    const half = size >> 1;

    for (let j = 0; j < size; j++) {
      const src = (j & 1) === 0 ? (j >> 1) : (size - 1 - (j >> 1));
      re[j] = input[src];
      im[j] = 0;
    }

    _fftInPlace(re, im, plan, false);

    for (let k = 0; k < size; k++) {
      const a = PI * k / (2 * size);
      out[k] = re[k] * Math.cos(a) + im[k] * Math.sin(a);
    }

    releaseFFTScratch(scratch);
    return out;
  }

  if (kind === DCT_III) {
    const plan = getPlan(size);
    const scratch = acquireFFTScratch(size);
    const re = scratch.re;
    const im = scratch.im;

    for (let k = 0; k < size; k++) {
      const mirrored = k === 0 ? 0 : input[size - k];
      const a = PI * k / (2 * size);
      const c = Math.cos(a);
      const s = Math.sin(a);
      re[k] = input[k] * c - mirrored * s;
      im[k] = input[k] * s + mirrored * c;
    }

    _fftInPlace(re, im, plan, true);

    const inv = 1 / size;

    for (let j = 0; j < size; j++) {
      const v = re[j] * inv;
      const dst = (j & 1) === 0 ? (j >> 1) : (size - 1 - (j >> 1));
      out[dst] = v;
    }

    releaseFFTScratch(scratch);
    return out;
  }

  return _applyKernel(out, input, size, _dctKernel(kind, size));
}

export function idct1D(out, input, n, type) {
  const size = n === undefined ? input.length : n | 0;
  const kind = type === undefined ? DCT_II : type | 0;

  if (kind === DCT_II) {
    return dct1D(out, input, size, DCT_III);
  }

  if (kind === DCT_III) {
    return dct1D(out, input, size, DCT_II);
  }

  if (kind === DCT_IV) {
    dct1D(out, input, size, DCT_IV);
    const scale = 2 / size;

    for (let i = 0; i < size; i++) {
      out[i] *= scale;
    }

    return out;
  }

  _applyKernel(out, input, size, _dctKernel(DCT_I, size));
  const scale = size > 1 ? 1 / (2 * (size - 1)) : 1;

  for (let i = 0; i < size; i++) {
    out[i] *= scale;
  }

  return out;
}

export function dst1D(out, input, n, type) {
  const size = n === undefined ? input.length : n | 0;
  const kind = type === undefined ? DST_II : type | 0;
  return _applyKernel(out, input, size, _dctKernel(100 + kind, size));
}

export function idst1D(out, input, n, type) {
  const size = n === undefined ? input.length : n | 0;
  const kind = type === undefined ? DST_II : type | 0;
  dst1D(out, input, size, kind);

  const scale = kind === DST_I ? 2 / (size + 1) : 2 / size;

  for (let i = 0; i < size; i++) {
    out[i] *= scale;
  }

  return out;
}

export function dct2D(out, input, width, height, type) {
  const w = width | 0;
  const h = height | 0;
  const kind = type === undefined ? DCT_II : type | 0;
  const rowBuf = acquireTypedArray(Float64Array, Math.max(w, h));
  const colBuf = acquireTypedArray(Float64Array, Math.max(w, h));

  for (let y = 0; y < h; y++) {
    const base = y * w;

    for (let x = 0; x < w; x++) {
      rowBuf[x] = input[base + x];
    }

    dct1D(colBuf, rowBuf, w, kind);

    for (let x = 0; x < w; x++) {
      out[base + x] = colBuf[x];
    }
  }

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      rowBuf[y] = out[y * w + x];
    }

    dct1D(colBuf, rowBuf, h, kind);

    for (let y = 0; y < h; y++) {
      out[y * w + x] = colBuf[y];
    }
  }

  releaseTypedArray(rowBuf);
  releaseTypedArray(colBuf);
  return out;
}

export function idct2D(out, input, width, height, type) {
  const w = width | 0;
  const h = height | 0;
  const kind = type === undefined ? DCT_II : type | 0;
  const rowBuf = acquireTypedArray(Float64Array, Math.max(w, h));
  const colBuf = acquireTypedArray(Float64Array, Math.max(w, h));

  for (let y = 0; y < h; y++) {
    const base = y * w;

    for (let x = 0; x < w; x++) {
      rowBuf[x] = input[base + x];
    }

    idct1D(colBuf, rowBuf, w, kind);

    for (let x = 0; x < w; x++) {
      out[base + x] = colBuf[x];
    }
  }

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      rowBuf[y] = out[y * w + x];
    }

    idct1D(colBuf, rowBuf, h, kind);

    for (let y = 0; y < h; y++) {
      out[y * w + x] = colBuf[y];
    }
  }

  releaseTypedArray(rowBuf);
  releaseTypedArray(colBuf);
  return out;
}

export function dct3D(out, input, width, height, depth, type) {
  const w = width | 0;
  const h = height | 0;
  const d = depth | 0;
  const kind = type === undefined ? DCT_II : type | 0;
  const maxDim = Math.max(w, h, d);
  const lineA = acquireTypedArray(Float64Array, maxDim);
  const lineB = acquireTypedArray(Float64Array, maxDim);
  const plane = w * h;

  for (let i = 0; i < plane * d; i++) {
    out[i] = input[i];
  }

  for (let z = 0; z < d; z++) {
    for (let y = 0; y < h; y++) {
      const base = z * plane + y * w;

      for (let x = 0; x < w; x++) {
        lineA[x] = out[base + x];
      }

      dct1D(lineB, lineA, w, kind);

      for (let x = 0; x < w; x++) {
        out[base + x] = lineB[x];
      }
    }
  }

  for (let z = 0; z < d; z++) {
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        lineA[y] = out[z * plane + y * w + x];
      }

      dct1D(lineB, lineA, h, kind);

      for (let y = 0; y < h; y++) {
        out[z * plane + y * w + x] = lineB[y];
      }
    }
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let z = 0; z < d; z++) {
        lineA[z] = out[z * plane + y * w + x];
      }

      dct1D(lineB, lineA, d, kind);

      for (let z = 0; z < d; z++) {
        out[z * plane + y * w + x] = lineB[z];
      }
    }
  }

  releaseTypedArray(lineA);
  releaseTypedArray(lineB);
  return out;
}

// ============================================================================
// 10. WINDOW FUNCTIONS
// ============================================================================
function _besselI0(x) {
  let sum = 1;
  let term = 1;
  const half = x * 0.5;

  for (let k = 1; k < 64; k++) {
    term *= (half / k) * (half / k);
    sum += term;

    if (term < sum * 1e-16) {
      break;
    }
  }

  return sum;
}

export function hann(out, n) {
  const size = n === undefined ? out.length : n | 0;
  const inv = 1 / Math.max(1, size - 1);

  for (let i = 0; i < size; i++) {
    out[i] = 0.5 * (1 - Math.cos(TAU * i * inv));
  }

  return out;
}

export function hamming(out, n) {
  const size = n === undefined ? out.length : n | 0;
  const inv = 1 / Math.max(1, size - 1);

  for (let i = 0; i < size; i++) {
    out[i] = 0.54 - 0.46 * Math.cos(TAU * i * inv);
  }

  return out;
}

export function blackman(out, n) {
  const size = n === undefined ? out.length : n | 0;
  const inv = 1 / Math.max(1, size - 1);

  for (let i = 0; i < size; i++) {
    const t = TAU * i * inv;
    out[i] = 0.42 - 0.5 * Math.cos(t) + 0.08 * Math.cos(2 * t);
  }

  return out;
}

export function blackmanHarris(out, n) {
  const size = n === undefined ? out.length : n | 0;
  const inv = 1 / Math.max(1, size - 1);
  const a0 = 0.35875, a1 = 0.48829, a2 = 0.14128, a3 = 0.01168;

  for (let i = 0; i < size; i++) {
    const t = TAU * i * inv;
    out[i] = a0 - a1 * Math.cos(t) + a2 * Math.cos(2 * t) - a3 * Math.cos(3 * t);
  }

  return out;
}

export function kaiser(out, n, beta) {
  const size = n === undefined ? out.length : n | 0;
  const b = safeNumber(beta, 8.6);
  const denom = _besselI0(b);
  const half = (size - 1) * 0.5;
  const invHalf = half > 0 ? 1 / half : 0;

  for (let i = 0; i < size; i++) {
    const r = (i - half) * invHalf;
    out[i] = _besselI0(b * Math.sqrt(Math.max(0, 1 - r * r))) / denom;
  }

  return out;
}

export function tukey(out, n, alpha) {
  const size = n === undefined ? out.length : n | 0;
  const a = clamp01(safeNumber(alpha, 0.5));

  if (a <= 0) {
    out.fill(1, 0, size);
    return out;
  }

  if (a >= 1) {
    return hann(out, size);
  }

  const edge = a * (size - 1) * 0.5;

  for (let i = 0; i < size; i++) {
    if (i < edge) {
      out[i] = 0.5 * (1 + Math.cos(PI * (i / edge - 1)));
    } else if (i > size - 1 - edge) {
      out[i] = 0.5 * (1 + Math.cos(PI * ((i - (size - 1)) / edge + 1)));
    } else {
      out[i] = 1;
    }
  }

  return out;
}

export function flatTop(out, n) {
  const size = n === undefined ? out.length : n | 0;
  const inv = 1 / Math.max(1, size - 1);
  const a0 = 0.21557895, a1 = 0.41663158, a2 = 0.277263158, a3 = 0.083578947, a4 = 0.006947368;

  for (let i = 0; i < size; i++) {
    const t = TAU * i * inv;
    out[i] = a0 - a1 * Math.cos(t) + a2 * Math.cos(2 * t) - a3 * Math.cos(3 * t) + a4 * Math.cos(4 * t);
  }

  return out;
}

export function welch(out, n) {
  const size = n === undefined ? out.length : n | 0;
  const half = (size - 1) * 0.5;
  const invHalf = half > 0 ? 1 / half : 0;

  for (let i = 0; i < size; i++) {
    const r = (i - half) * invHalf;
    out[i] = Math.max(0, 1 - r * r);
  }

  return out;
}

export function applyWindow(data, window, n) {
  const size = n === undefined ? data.length : n | 0;

  for (let i = 0; i < size; i++) {
    data[i] *= window[i];
  }

  return data;
}

export function buildWindow(name, n, param) {
  const size = Math.max(1, n | 0);
  const out = acquireTypedArray(Float64Array, size);

  switch (String(name || "hann")) {
    case "hamming": hamming(out, size); break;
    case "blackman": blackman(out, size); break;
    case "blackmanHarris": blackmanHarris(out, size); break;
    case "kaiser": kaiser(out, size, param); break;
    case "tukey": tukey(out, size, param); break;
    case "flatTop": flatTop(out, size); break;
    case "welch": welch(out, size); break;
    case "rect": out.fill(1); break;
    default: hann(out, size); break;
  }

  return out;
}

// ============================================================================
// 11. SPECTRAL UTILITIES
// ============================================================================
export function fftShiftInPlace(data, n, stride) {
  const size = n === undefined ? data.length : n | 0;
  const st = stride === undefined ? 1 : stride | 0;
  const half = size >> 1;
  const scratch = acquireTypedArray(Float64Array, size * st);

  for (let i = 0; i < size; i++) {
    const src = ((i + half) % size) * st;
    const dst = i * st;

    for (let k = 0; k < st; k++) {
      scratch[dst + k] = data[src + k];
    }
  }

  for (let i = 0; i < size * st; i++) {
    data[i] = scratch[i];
  }

  releaseTypedArray(scratch);
  return data;
}

export function fftShift(out, data, n, stride) {
  const size = n === undefined ? data.length : n | 0;
  const st = stride === undefined ? 1 : stride | 0;
  const half = size >> 1;

  for (let i = 0; i < size; i++) {
    const src = ((i + half) % size) * st;
    const dst = i * st;

    for (let k = 0; k < st; k++) {
      out[dst + k] = data[src + k];
    }
  }

  return out;
}

export function fftFreq(out, n, sampleRate) {
  const size = n | 0;
  const fs = safeNumber(sampleRate, 1);
  const scale = fs / size;

  for (let k = 0; k < size; k++) {
    out[k] = (k <= (size >> 1) ? k : k - size) * scale;
  }

  return out;
}

export function powerSpectrum(out, re, im, n) {
  const size = n === undefined ? re.length : n | 0;

  for (let k = 0; k < size; k++) {
    const a = re[k], b = im[k];
    out[k] = a * a + b * b;
  }

  return out;
}

export function magnitude(out, re, im, n) {
  const size = n === undefined ? re.length : n | 0;

  for (let k = 0; k < size; k++) {
    out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
  }

  return out;
}

export function phaseSpectrum(out, re, im, n) {
  const size = n === undefined ? re.length : n | 0;

  for (let k = 0; k < size; k++) {
    out[k] = Math.atan2(im[k], re[k]);
  }

  return out;
}

export function convolve(out, a, b, nA, nB) {
  const la = nA === undefined ? a.length : nA | 0;
  const lb = nB === undefined ? b.length : nB | 0;
  const linear = la + lb - 1;
  const size = nextPowerOf2(linear);
  const scratch = acquireFFTScratch(size * 2);
  const aRe = scratch.re;
  const aIm = scratch.im;
  const bRe = acquireTypedArray(Float64Array, size);
  const bIm = acquireTypedArray(Float64Array, size);
  const plan = getPlan(size);

  for (let i = 0; i < la; i++) {
    aRe[i] = a[i];
  }

  for (let i = 0; i < lb; i++) {
    bRe[i] = b[i];
  }

  _fftInPlace(aRe, aIm, plan, false);
  _fftInPlace(bRe, bIm, plan, false);

  for (let k = 0; k < size; k++) {
    const ar = aRe[k], ai = aIm[k];
    const br = bRe[k], bi = bIm[k];
    aRe[k] = ar * br - ai * bi;
    aIm[k] = ar * bi + ai * br;
  }

  _fftInPlace(aRe, aIm, plan, true);

  const inv = 1 / size;

  for (let i = 0; i < linear && i < out.length; i++) {
    out[i] = aRe[i] * inv;
  }

  releaseTypedArray(bRe);
  releaseTypedArray(bIm);
  releaseFFTScratch(scratch);
  return out;
}

export function correlate(out, a, b, nA, nB) {
  const la = nA === undefined ? a.length : nA | 0;
  const lb = nB === undefined ? b.length : nB | 0;
  const linear = la + lb - 1;
  const size = nextPowerOf2(linear);
  const scratch = acquireFFTScratch(size * 2);
  const aRe = scratch.re;
  const aIm = scratch.im;
  const bRe = acquireTypedArray(Float64Array, size);
  const bIm = acquireTypedArray(Float64Array, size);
  const plan = getPlan(size);

  for (let i = 0; i < la; i++) {
    aRe[i] = a[i];
  }

  for (let i = 0; i < lb; i++) {
    bRe[i] = b[i];
  }

  _fftInPlace(aRe, aIm, plan, false);
  _fftInPlace(bRe, bIm, plan, false);

  for (let k = 0; k < size; k++) {
    const ar = aRe[k], ai = aIm[k];
    const br = bRe[k], bi = -bIm[k];
    aRe[k] = ar * br - ai * bi;
    aIm[k] = ar * bi + ai * br;
  }

  _fftInPlace(aRe, aIm, plan, true);

  const inv = 1 / size;

  for (let i = 0; i < linear && i < out.length; i++) {
    out[i] = aRe[i] * inv;
  }

  releaseTypedArray(bRe);
  releaseTypedArray(bIm);
  releaseFFTScratch(scratch);
  return out;
}

export function spectralFilter(re, im, n, filterFn) {
  const size = n === undefined ? re.length : n | 0;
  const plan = getPlan(size);

  _fftInPlace(re, im, plan, false);

  for (let k = 0; k < size; k++) {
    const freq = k <= (size >> 1) ? k / size : (k - size) / size;
    const gain = safeNumber(filterFn(freq, k, re[k], im[k]), 1);
    re[k] *= gain;
    im[k] *= gain;
  }

  _fftInPlace(re, im, plan, true);

  const inv = 1 / size;

  for (let k = 0; k < size; k++) {
    re[k] *= inv;
    im[k] *= inv;
  }

  return re;
}

export function gaussianBlur1D(data, n, sigma) {
  const size = n === undefined ? data.length : n | 0;
  const s = Math.max(EPSILON, safeNumber(sigma, 1));
  const plan = getPlan(size);
  const scratch = acquireFFTScratch(size);
  const re = scratch.re;
  const im = scratch.im;

  for (let i = 0; i < size; i++) {
    re[i] = data[i];
    im[i] = 0;
  }

  _fftInPlace(re, im, plan, false);

  for (let k = 0; k < size; k++) {
    const f = k <= (size >> 1) ? k : k - size;
    const g = Math.exp(-0.5 * (TAU * f * s / size) * (TAU * f * s / size));
    re[k] *= g;
    im[k] *= g;
  }

  _fftInPlace(re, im, plan, true);

  const inv = 1 / size;

  for (let i = 0; i < size; i++) {
    data[i] = re[i] * inv;
  }

  releaseFFTScratch(scratch);
  return data;
}

// ============================================================================
// 12. PHASE VOCODER
// ============================================================================
export function timeStretch(out, input, n, rate, options) {
  options = options || {};
  const size = n === undefined ? input.length : n | 0;
  const fftSize = nextPowerOf2(options.fftSize || 1024);
  const hop = options.hop || (fftSize >> 2);
  const stretch = Math.max(0.05, safeNumber(rate, 1));
  const synthHop = hop;
  const analysisHop = Math.max(1, Math.round(hop / stretch));
  const window = buildWindow(options.window || "hann", fftSize);
  const plan = getPlan(fftSize);
  const half = fftSize >> 1;

  const frameRe = acquireTypedArray(Float64Array, fftSize);
  const frameIm = acquireTypedArray(Float64Array, fftSize);
  const mag = acquireTypedArray(Float64Array, fftSize);
  const phase = acquireTypedArray(Float64Array, fftSize);
  const lastPhase = acquireTypedArray(Float64Array, fftSize);
  const sumPhase = acquireTypedArray(Float64Array, fftSize);
  const outLen = out.length;

  out.fill(0);

  const expected = TAU * analysisHop / fftSize;
  let readPos = 0;
  let writePos = 0;

  while (readPos + fftSize < size && writePos + fftSize < outLen) {
    for (let i = 0; i < fftSize; i++) {
      frameRe[i] = input[readPos + i] * window[i];
      frameIm[i] = 0;
    }

    _fftInPlace(frameRe, frameIm, plan, false);

    for (let k = 0; k <= half; k++) {
      const a = frameRe[k], b = frameIm[k];
      mag[k] = Math.sqrt(a * a + b * b);
      phase[k] = Math.atan2(b, a);

      let delta = phase[k] - lastPhase[k] - k * expected;
      delta = delta - TAU * Math.round(delta / TAU);
      const trueFreq = k * expected + delta;
      sumPhase[k] += synthHop * trueFreq / hop;
      lastPhase[k] = phase[k];

      frameRe[k] = mag[k] * Math.cos(sumPhase[k]);
      frameIm[k] = mag[k] * Math.sin(sumPhase[k]);

      if (k > 0 && k < half) {
        frameRe[fftSize - k] = frameRe[k];
        frameIm[fftSize - k] = -frameIm[k];
      }
    }

    _fftInPlace(frameRe, frameIm, plan, true);

    const inv = 1 / fftSize;

    for (let i = 0; i < fftSize; i++) {
      out[writePos + i] += frameRe[i] * inv * window[i];
    }

    readPos += analysisHop;
    writePos += synthHop;
  }

  releaseTypedArray(frameRe);
  releaseTypedArray(frameIm);
  releaseTypedArray(mag);
  releaseTypedArray(phase);
  releaseTypedArray(lastPhase);
  releaseTypedArray(sumPhase);
  releaseTypedArray(window);

  return out;
}

export function pitchShift(out, input, n, semitones, options) {
  options = options || {};
  const size = n === undefined ? input.length : n | 0;
  const ratio = Math.pow(2, safeNumber(semitones, 0) / 12);
  const stretchedLen = Math.max(1, Math.round(size * ratio));
  const stretched = acquireTypedArray(Float64Array, stretchedLen);

  timeStretch(stretched, input, size, ratio, options);

  const outLen = out.length;
  const invRatio = 1 / ratio;

  for (let i = 0; i < outLen; i++) {
    const src = i * invRatio;
    const i0 = Math.floor(src);
    const frac = src - i0;
    const a = i0 < stretchedLen ? stretched[i0] : 0;
    const b = i0 + 1 < stretchedLen ? stretched[i0 + 1] : 0;
    out[i] = a + (b - a) * frac;
  }

  releaseTypedArray(stretched);
  return out;
}

export function stft(outMag, outPhase, input, n, fftSize, hop, windowName) {
  const size = n === undefined ? input.length : n | 0;
  const N = nextPowerOf2(fftSize || 1024);
  const step = hop || (N >> 2);
  const window = buildWindow(windowName || "hann", N);
  const plan = getPlan(N);
  const bins = (N >> 1) + 1;
  const frames = Math.max(0, Math.floor((size - N) / step) + 1);
  const scratch = acquireFFTScratch(N);

  for (let f = 0; f < frames; f++) {
    const base = f * step;

    for (let i = 0; i < N; i++) {
      scratch.re[i] = input[base + i] * window[i];
      scratch.im[i] = 0;
    }

    _fftInPlace(scratch.re, scratch.im, plan, false);

    for (let k = 0; k < bins; k++) {
      const a = scratch.re[k], b = scratch.im[k];
      const o = f * bins + k;
      outMag[o] = Math.sqrt(a * a + b * b);
      outPhase[o] = Math.atan2(b, a);
    }
  }

  releaseFFTScratch(scratch);
  releaseTypedArray(window);
  return frames;
}

// ============================================================================
// 13. DOMAIN SYNTHESIS
// ============================================================================
function _hash01_2(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

export function fftOcean(outHeight, size, options) {
  options = options || {};
  const n = nextPowerOf2(size || 128);
  const total = n * n;
  const windSpeed = safeNumber(options.windSpeed, 12);
  const windDir = safeNumber(options.windDirection, 0);
  const amplitude = safeNumber(options.amplitude, 1);
  const gravity = safeNumber(options.gravity, 9.81);
  const patch = safeNumber(options.patchSize, 200);
  const seed = safeNumber(options.seed, 1) | 0;
  const time = safeNumber(options.time, 0);

  const re = acquireTypedArray(Float64Array, total);
  const im = acquireTypedArray(Float64Array, total);
  const cosDir = Math.cos(windDir);
  const sinDir = Math.sin(windDir);
  const L = windSpeed * windSpeed / gravity;
  const damp = 0.001;

  for (let y = 0; y < n; y++) {
    const ky = (y <= (n >> 1) ? y : y - n) * TAU / patch;

    for (let x = 0; x < n; x++) {
      const kx = (x <= (n >> 1) ? x : x - n) * TAU / patch;
      const k2 = kx * kx + ky * ky;
      const idx = y * n + x;

      if (k2 < 1e-10) {
        continue;
      }

      const k = Math.sqrt(k2);
      const kLen = kx * cosDir + ky * sinDir;
      const dir = kLen / k;
      const phillips = amplitude * Math.exp(-1 / (k2 * L * L)) / (k2 * k2) * dir * dir * Math.exp(-k2 * damp * damp);
      const mag = Math.sqrt(Math.max(0, phillips)) * 0.7071;

      const r0 = _hash01_2(x, y, seed);
      const r1 = _hash01_2(x, y, seed + 7919);
      const gauss = Math.sqrt(-2 * Math.log(Math.max(1e-9, r0))) * Math.cos(TAU * r1);
      const omega = Math.sqrt(gravity * k);
      const phase = omega * time;

      re[idx] = mag * gauss * Math.cos(phase);
      im[idx] = mag * gauss * Math.sin(phase);
    }
  }

  fft2D(re, im, n, n, true);

  for (let i = 0; i < total && i < outHeight.length; i++) {
    const sign = (((i / n) | 0) + (i % n)) & 1 ? -1 : 1;
    outHeight[i] = re[i] * sign;
  }

  releaseTypedArray(re);
  releaseTypedArray(im);
  return outHeight;
}

export function fftTerrain(outHeight, size, options) {
  options = options || {};
  const n = nextPowerOf2(size || 128);
  const total = n * n;
  const beta = safeNumber(options.beta, 2.4);
  const amplitude = safeNumber(options.amplitude, 1);
  const seed = safeNumber(options.seed, 1) | 0;
  const re = acquireTypedArray(Float64Array, total);
  const im = acquireTypedArray(Float64Array, total);

  for (let y = 0; y < n; y++) {
    const fy = y <= (n >> 1) ? y : y - n;

    for (let x = 0; x < n; x++) {
      const fx = x <= (n >> 1) ? x : x - n;
      const f2 = fx * fx + fy * fy;
      const idx = y * n + x;

      if (f2 === 0) {
        continue;
      }

      const mag = amplitude * Math.pow(f2, -beta * 0.5);
      const r0 = _hash01_2(x, y, seed);
      const r1 = _hash01_2(x, y, seed + 104729);
      const gauss = Math.sqrt(-2 * Math.log(Math.max(1e-9, r0))) * Math.cos(TAU * r1);
      const phase = TAU * _hash01_2(x, y, seed + 15485863);

      re[idx] = mag * gauss * Math.cos(phase);
      im[idx] = mag * gauss * Math.sin(phase);
    }
  }

  fft2D(re, im, n, n, true);

  let minV = Infinity;
  let maxV = -Infinity;

  for (let i = 0; i < total; i++) {
    if (re[i] < minV) { minV = re[i]; }
    if (re[i] > maxV) { maxV = re[i]; }
  }

  const span = maxV - minV;
  const inv = span > EPSILON ? 1 / span : 0;
  const signBase = n;

  for (let i = 0; i < total && i < outHeight.length; i++) {
    const sign = ((((i / signBase) | 0) + (i % signBase)) & 1) ? -1 : 1;
    outHeight[i] = (re[i] * sign - minV) * inv;
  }

  releaseTypedArray(re);
  releaseTypedArray(im);
  return outHeight;
}

export function fftClouds(outDensity, size, options) {
  options = options || {};
  const base = options.base === undefined ? 2 : options.base;
  const gain = safeNumber(options.gain, 0.55);
  const octaves = Math.max(1, safeNumber(options.octaves, 5) | 0);
  const terrainOpts = {
    beta: safeNumber(options.beta, 2.0),
    amplitude: 1,
    seed: safeNumber(options.seed, 1) | 0
  };

  fftTerrain(outDensity, size, terrainOpts);

  const total = Math.min(outDensity.length, nextPowerOf2(size || 128) * nextPowerOf2(size || 128));
  const threshold = clamp01(safeNumber(options.coverage, 0.45));

  for (let i = 0; i < total; i++) {
    const v = outDensity[i];
    outDensity[i] = clamp01((v - threshold) / Math.max(EPSILON, 1 - threshold));
  }

  return outDensity;
}

export function fftBloom(re, im, width, height, options) {
  options = options || {};
  const w = width | 0;
  const h = height | 0;
  const sigma = Math.max(EPSILON, safeNumber(options.sigma, 4));
  const threshold = safeNumber(options.threshold, 0);

  fft2D(re, im, w, h, false);

  for (let y = 0; y < h; y++) {
    const fy = y <= (h >> 1) ? y : y - h;

    for (let x = 0; x < w; x++) {
      const fx = x <= (w >> 1) ? x : x - w;
      const idx = y * w + x;
      const ax = TAU * fx * sigma / w;
      const ay = TAU * fy * sigma / h;
      let g = Math.exp(-0.5 * (ax * ax + ay * ay));

      if (threshold > 0 && x === 0 && y === 0) {
        g = 0;
      }

      re[idx] *= g;
      im[idx] *= g;
    }
  }

  fft2D(re, im, w, h, true);
  return re;
}

export function fftMotion(out, signal, n, options) {
  options = options || {};
  const size = n === undefined ? signal.length : n | 0;
  const lowCut = safeNumber(options.lowCut, 0);
  const highCut = safeNumber(options.highCut, 0.5);
  const smooth = Math.max(EPSILON, safeNumber(options.smooth, 0.02));
  const plan = getPlan(size);
  const scratch = acquireFFTScratch(size);

  for (let i = 0; i < size; i++) {
    scratch.re[i] = signal[i];
    scratch.im[i] = 0;
  }

  _fftInPlace(scratch.re, scratch.im, plan, false);

  for (let k = 0; k < size; k++) {
    const f = Math.abs(k <= (size >> 1) ? k / size : (k - size) / size);

    if (f < lowCut || f > highCut) {
      scratch.re[k] = 0;
      scratch.im[k] = 0;
      continue;
    }

    const edge = Math.min(smoothstep(lowCut, lowCut + smooth, f), 1 - smoothstep(highCut - smooth, highCut, f));
    scratch.re[k] *= edge;
    scratch.im[k] *= edge;
  }

  _fftInPlace(scratch.re, scratch.im, plan, true);

  const inv = 1 / size;

  for (let i = 0; i < size && i < out.length; i++) {
    out[i] = scratch.re[i] * inv;
  }

  releaseFFTScratch(scratch);
  return out;
}

function smoothstep(e0, e1, x) {
  const d = e1 - e0;

  if (d === 0) {
    return x < e0 ? 0 : 1;
  }

  const t = clamp01((x - e0) / d);
  return t * t * (3 - 2 * t);
}

export function fftOrbital(out, n, options) {
  options = options || {};
  const size = n | 0;
  const harmonics = Math.max(1, safeNumber(options.harmonics, 8) | 0);
  const eccentricity = clamp(safeNumber(options.eccentricity, 0.2), 0, 0.95);
  const amplitude = safeNumber(options.amplitude, 1);
  const seed = safeNumber(options.seed, 1) | 0;
  const re = acquireTypedArray(Float64Array, size);
  const im = acquireTypedArray(Float64Array, size);

  for (let h = 1; h <= harmonics && h < (size >> 1); h++) {
    const falloff = Math.pow(h, -1.5) * Math.pow(1 - eccentricity, h * 0.5);
    const phase = TAU * _hash01_2(h, seed, 31);
    re[h] = amplitude * falloff * Math.cos(phase);
    im[h] = amplitude * falloff * Math.sin(phase);
    re[size - h] = re[h];
    im[size - h] = -im[h];
  }

  ifft1D(re, im, size, true);

  for (let i = 0; i < size && i < out.length; i++) {
    out[i] = re[i];
  }

  releaseTypedArray(re);
  releaseTypedArray(im);
  return out;
}

export function fftColor(outRGB, rgb, count, options) {
  options = options || {};
  const n = count | 0;
  const size = nextPowerOf2(Math.max(2, n));
  const lowGain = safeNumber(options.lowGain, 1);
  const highGain = safeNumber(options.highGain, 1);
  const re = acquireTypedArray(Float64Array, size);
  const im = acquireTypedArray(Float64Array, size);
  const plan = getPlan(size);

  for (let c = 0; c < 3; c++) {
    re.fill(0);
    im.fill(0);

    for (let i = 0; i < n; i++) {
      re[i] = rgb[i * 3 + c];
    }

    _fftInPlace(re, im, plan, false);

    for (let k = 0; k < size; k++) {
      const f = Math.abs(k <= (size >> 1) ? k / size : (k - size) / size) * 2;
      const g = lerp(lowGain, highGain, clamp01(f));
      re[k] *= g;
      im[k] *= g;
    }

    _fftInPlace(re, im, plan, true);

    const inv = 1 / size;

    for (let i = 0; i < n; i++) {
      outRGB[i * 3 + c] = re[i] * inv;
    }
  }

  releaseTypedArray(re);
  releaseTypedArray(im);
  return outRGB;
}

// ============================================================================
// 14. SOA LAYOUTS AND BATCH KERNELS
// ============================================================================
export function createComplexSOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: "complex",
    count: n,
    capacity: n,
    _dtype: T,
    re: acquireTypedArray(T, n),
    im: acquireTypedArray(T, n)
  };

  soa.arrays = [soa.re, soa.im];
  return soa;
}

export function createSpectrumSOA(count, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const n = Math.max(0, count | 0);

  const soa = {
    kind: "spectrum",
    count: n,
    capacity: n,
    _dtype: T,
    re: acquireTypedArray(T, n),
    im: acquireTypedArray(T, n),
    mag: acquireTypedArray(T, n),
    phase: acquireTypedArray(T, n),
    power: acquireTypedArray(T, n)
  };

  soa.arrays = [soa.re, soa.im, soa.mag, soa.phase, soa.power];
  return soa;
}

export function createFFTBatchSOA(batchCount, n, options) {
  options = options || {};
  const T = options.ArrayType || getArrayType();
  const b = Math.max(0, batchCount | 0);
  const size = Math.max(1, n | 0);

  const soa = {
    kind: "fftBatch",
    batchCount: b,
    n: size,
    count: b * size,
    capacity: b * size,
    _dtype: T,
    re: acquireTypedArray(T, b * size),
    im: acquireTypedArray(T, b * size),
    work: acquireTypedArray(T, b * size)
  };

  soa.arrays = [soa.re, soa.im, soa.work];
  return soa;
}

function _soaKeys(soa) {
  if (soa.kind === "complex") {
    return ["re", "im"];
  }

  if (soa.kind === "spectrum") {
    return ["re", "im", "mag", "phase", "power"];
  }

  return ["re", "im", "work"];
}

export function ensureFFTCapacity(soa, needed) {
  const need = Math.max(0, needed | 0);

  if (need <= soa.capacity) {
    soa.count = Math.max(soa.count, need);
    return soa;
  }

  let cap = soa.capacity > 0 ? soa.capacity : 1024;

  while (cap < need) {
    cap *= 2;
  }

  cap = Math.min(cap, MAX_UNITS);

  const T = soa._dtype;
  const keys = _soaKeys(soa);

  for (let i = 0; i < keys.length; i++) {
    const old = soa[keys[i]];
    const next = acquireTypedArray(T, cap);
    next.set(old.subarray(0, Math.min(old.length, cap)));
    releaseTypedArray(old);
    soa[keys[i]] = next;
  }

  soa.arrays = keys.map(function mapKey(k) { return soa[k]; });
  soa.capacity = cap;
  soa.count = need;
  return soa;
}

export function releaseFFTSOA(soa) {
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

export function migrateFFTSOA(soa, targetPrecision) {
  if (!soa) {
    return soa;
  }

  const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

  if (T === soa._dtype) {
    return soa;
  }

  const keys = _soaKeys(soa);

  for (let i = 0; i < keys.length; i++) {
    soa[keys[i]] = retypeArray(soa[keys[i]], T);
  }

  soa.arrays = keys.map(function mapKey(k) { return soa[k]; });
  soa._dtype = T;
  return soa;
}

export function soaFFT1D(soa, batchCount, n, inverse) {
  const b = batchCount === undefined ? soa.batchCount : batchCount | 0;
  const size = n === undefined ? soa.n : n | 0;
  const plan = getPlan(size);
  const scratch = acquireFFTScratch(size);
  const inv = inverse === true;
  const scale = inv ? 1 / size : 1;

  for (let i = 0; i < b; i++) {
    const base = i * size;

    for (let k = 0; k < size; k++) {
      scratch.re[k] = soa.re[base + k];
      scratch.im[k] = soa.im[base + k];
    }

    _fftInPlace(scratch.re, scratch.im, plan, inv);

    for (let k = 0; k < size; k++) {
      soa.re[base + k] = scratch.re[k] * scale;
      soa.im[base + k] = scratch.im[k] * scale;
    }
  }

  releaseFFTScratch(scratch);
  return soa;
}

export function soaIFFT1D(soa, batchCount, n) {
  return soaFFT1D(soa, batchCount, n, true);
}

export async function soaFFT1DChunked(soa, batchCount, n, inverse, cs, ye, budget) {
  const b = batchCount === undefined ? soa.batchCount : batchCount | 0;
  const size = n === undefined ? soa.n : n | 0;
  const plan = getPlan(size);
  const inv = inverse === true;
  const scale = inv ? 1 / size : 1;

  await chunkedBudget(b, cs || 32, ye, budget, function fftBatchChunk(s, e) {
    const scratch = acquireFFTScratch(size);

    for (let i = s; i < e; i++) {
      const base = i * size;

      for (let k = 0; k < size; k++) {
        scratch.re[k] = soa.re[base + k];
        scratch.im[k] = soa.im[base + k];
      }

      _fftInPlace(scratch.re, scratch.im, plan, inv);

      for (let k = 0; k < size; k++) {
        soa.re[base + k] = scratch.re[k] * scale;
        soa.im[base + k] = scratch.im[k] * scale;
      }
    }

    releaseFFTScratch(scratch);
  });

  return soa;
}

export function soaRFFT1D(outSOA, realSOA, batchCount, n) {
  const b = batchCount === undefined ? realSOA.batchCount : batchCount | 0;
  const size = n === undefined ? realSOA.n : n | 0;
  const bins = (size >> 1) + 1;
  const scratch = acquireFFTScratch(size);

  for (let i = 0; i < b; i++) {
    const base = i * size;
    const dst = i * bins;

    rfft1D(scratch.re, scratch.im, realSOA.re.subarray(base, base + size), size);

    for (let k = 0; k < bins; k++) {
      outSOA.re[dst + k] = scratch.re[k];
      outSOA.im[dst + k] = scratch.im[k];
    }
  }

  releaseFFTScratch(scratch);
  return outSOA;
}

export function soaIRFFT1D(outSOA, specSOA, batchCount, n) {
  const size = n === undefined ? outSOA.n : n | 0;
  const bins = (size >> 1) + 1;
  const b = batchCount === undefined ? outSOA.batchCount : batchCount | 0;
  const scratch = acquireFFTScratch(size);

  for (let i = 0; i < b; i++) {
    const src = i * bins;
    const dst = i * size;

    irfft1D(
      scratch.re,
      specSOA.re.subarray(src, src + bins),
      specSOA.im.subarray(src, src + bins),
      size
    );

    for (let k = 0; k < size; k++) {
      outSOA.re[dst + k] = scratch.re[k];
    }
  }

  releaseFFTScratch(scratch);
  return outSOA;
}

export function soaFFT2D(soa, batchCount, width, height, inverse) {
  const b = batchCount | 0;
  const w = width | 0;
  const h = height | 0;
  const total = w * h;
  const scratch = acquireFFTScratch(total * 2);

  for (let i = 0; i < b; i++) {
    const base = i * total;

    for (let k = 0; k < total; k++) {
      scratch.re[k] = soa.re[base + k];
      scratch.im[k] = soa.im[base + k];
    }

    fft2D(scratch.re, scratch.im, w, h, inverse === true);

    for (let k = 0; k < total; k++) {
      soa.re[base + k] = scratch.re[k];
      soa.im[base + k] = scratch.im[k];
    }
  }

  releaseFFTScratch(scratch);
  return soa;
}

export async function soaFFT2DChunked(soa, batchCount, width, height, inverse, cs, ye, budget) {
  const b = batchCount | 0;
  const w = width | 0;
  const h = height | 0;
  const total = w * h;
  const inv = inverse === true;

  await chunkedBudget(b, cs || 4, ye, budget, function fft2DBatchChunk(s, e) {
    const scratch = acquireFFTScratch(total * 2);

    for (let i = s; i < e; i++) {
      const base = i * total;

      for (let k = 0; k < total; k++) {
        scratch.re[k] = soa.re[base + k];
        scratch.im[k] = soa.im[base + k];
      }

      fft2D(scratch.re, scratch.im, w, h, inv);

      for (let k = 0; k < total; k++) {
        soa.re[base + k] = scratch.re[k];
        soa.im[base + k] = scratch.im[k];
      }
    }

    releaseFFTScratch(scratch);
  });

  return soa;
}

export function soaSpectrum(outSOA, soa, batchCount, n) {
  const b = batchCount === undefined ? soa.batchCount : batchCount | 0;
  const size = n === undefined ? soa.n : n | 0;

  for (let i = 0; i < b; i++) {
    const base = i * size;

    for (let k = 0; k < size; k++) {
      const a = soa.re[base + k];
      const c = soa.im[base + k];
      const p = a * a + c * c;
      outSOA.re[base + k] = a;
      outSOA.im[base + k] = c;
      outSOA.power[base + k] = p;
      outSOA.mag[base + k] = Math.sqrt(p);
      outSOA.phase[base + k] = Math.atan2(c, a);
    }
  }

  return outSOA;
}

export function soaConvolve(outSOA, aSOA, bSOA, batchCount, n) {
  const b = batchCount | 0;
  const size = n | 0;
  const plan = getPlan(size);
  const scratch = acquireFFTScratch(size * 2);
  const bRe = acquireTypedArray(Float64Array, size);
  const bIm = acquireTypedArray(Float64Array, size);

  for (let i = 0; i < b; i++) {
    const base = i * size;

    for (let k = 0; k < size; k++) {
      scratch.re[k] = aSOA.re[base + k];
      scratch.im[k] = aSOA.im[base + k];
      bRe[k] = bSOA.re[base + k];
      bIm[k] = bSOA.im[base + k];
    }

    _fftInPlace(scratch.re, scratch.im, plan, false);
    _fftInPlace(bRe, bIm, plan, false);

    for (let k = 0; k < size; k++) {
      const ar = scratch.re[k], ai = scratch.im[k];
      const br = bRe[k], bi = bIm[k];
      scratch.re[k] = ar * br - ai * bi;
      scratch.im[k] = ar * bi + ai * br;
    }

    _fftInPlace(scratch.re, scratch.im, plan, true);

    const inv = 1 / size;

    for (let k = 0; k < size; k++) {
      outSOA.re[base + k] = scratch.re[k] * inv;
      outSOA.im[base + k] = scratch.im[k] * inv;
    }
  }

  releaseTypedArray(bRe);
  releaseTypedArray(bIm);
  releaseFFTScratch(scratch);
  return outSOA;
}

export function soaFFTOcean(outHeight, batchCount, size, options) {
  options = options || {};
  const b = batchCount | 0;
  const n = nextPowerOf2(size || 128);
  const total = n * n;
  const scratch = acquireTypedArray(Float64Array, total);

  for (let i = 0; i < b; i++) {
    const frameOptions = {
      windSpeed: options.windSpeed,
      windDirection: options.windDirection,
      amplitude: options.amplitude,
      gravity: options.gravity,
      patchSize: options.patchSize,
      seed: (safeNumber(options.seed, 1) + i * 7919) | 0,
      time: safeNumber(options.time, 0) + i * safeNumber(options.timeStep, 0)
    };

    fftOcean(scratch, n, frameOptions);

    const base = i * total;

    for (let k = 0; k < total; k++) {
      outHeight[base + k] = scratch[k];
    }
  }

  releaseTypedArray(scratch);
  return outHeight;
}

export async function soaFFTOceanChunked(outHeight, batchCount, size, options, cs, ye, budget) {
  options = options || {};
  const b = batchCount | 0;
  const n = nextPowerOf2(size || 128);
  const total = n * n;

  await chunkedBudget(b, cs || 1, ye, budget, function oceanChunk(s, e) {
    const scratch = acquireTypedArray(Float64Array, total);

    for (let i = s; i < e; i++) {
      const frameOptions = {
        windSpeed: options.windSpeed,
        windDirection: options.windDirection,
        amplitude: options.amplitude,
        gravity: options.gravity,
        patchSize: options.patchSize,
        seed: (safeNumber(options.seed, 1) + i * 7919) | 0,
        time: safeNumber(options.time, 0) + i * safeNumber(options.timeStep, 0)
      };

      fftOcean(scratch, n, frameOptions);

      const base = i * total;

      for (let k = 0; k < total; k++) {
        outHeight[base + k] = scratch[k];
      }
    }

    releaseTypedArray(scratch);
  });

  return outHeight;
}

export function soaWindow(soa, window, batchCount, n) {
  const b = batchCount === undefined ? soa.batchCount : batchCount | 0;
  const size = n === undefined ? soa.n : n | 0;

  for (let i = 0; i < b; i++) {
    const base = i * size;

    for (let k = 0; k < size; k++) {
      const w = window[k];
      soa.re[base + k] *= w;
      soa.im[base + k] *= w;
    }
  }

  return soa;
}

export function soaMagnitude(out, soa, batchCount, n) {
  const b = batchCount === undefined ? soa.batchCount : batchCount | 0;
  const size = n === undefined ? soa.n : n | 0;
  const total = b * size;

  for (let i = 0; i < total; i++) {
    const a = soa.re[i], c = soa.im[i];
    out[i] = Math.sqrt(a * a + c * c);
  }

  return out;
}

// ============================================================================
// 15. SCRATCH POOL
// ============================================================================
export class FFTScratch {
  constructor(size) {
    this.size = 0;
    this.re = null;
    this.im = null;
    this.work = null;

    if (size) {
      this.ensure(size);
    }
  }

  ensure(n) {
    const need = Math.max(1, n | 0);

    if (need <= this.size && this.re) {
      return this;
    }

    let cap = this.size > 0 ? this.size : 1024;

    while (cap < need) {
      cap *= 2;
    }

    releaseTypedArray(this.re);
    releaseTypedArray(this.im);
    releaseTypedArray(this.work);

    this.re = acquireTypedArray(Float64Array, cap);
    this.im = acquireTypedArray(Float64Array, cap);
    this.work = acquireTypedArray(Float64Array, cap);
    this.size = cap;

    return this;
  }

  reset() {
    if (this.re) { this.re.fill(0); }
    if (this.im) { this.im.fill(0); }
    if (this.work) { this.work.fill(0); }
    return this;
  }

  static acquire(size) {
    const pool = FFTScratch._warm;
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
      s = new FFTScratch(0);
    }

    s.ensure(size || 1024);
    return s;
  }

  static release(s) {
    if (!s) {
      return;
    }

    s.reset();

    if (FFTScratch._warm.length < FFTScratch.MAX_POOLED) {
      FFTScratch._warm.push(s);
    }
  }

  static resetWarmPool() {
    for (let i = 0; i < FFTScratch._warm.length; i++) {
      const s = FFTScratch._warm[i];
      releaseTypedArray(s.re);
      releaseTypedArray(s.im);
      releaseTypedArray(s.work);
      s.re = null;
      s.im = null;
      s.work = null;
      s.size = 0;
    }

    FFTScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      FFTScratch._warm.push(new FFTScratch(1024));
    }
  }
}

FFTScratch._warm = [];
FFTScratch.MAX_POOLED = 16;

(function warmFFTScratch() {
  for (let i = 0; i < 4; i++) {
    FFTScratch._warm.push(new FFTScratch(1024));
  }
})();

export function acquireFFTScratch(size) {
  return FFTScratch.acquire(size);
}

export function releaseFFTScratch(s) {
  FFTScratch.release(s);
}

export function createFFTScratchPool(capacity) {
  return createPool(
    function fftScratchFactory() { return new FFTScratch(0); },
    capacity || 8,
    function resetFFTScratch(s) { s.reset(); }
  );
}

export function createSpectrumPool(capacity, size) {
  const n = size || 1024;

  return createPool(
    function spectrumFactory() { return createSpectrumSOA(n); },
    capacity || 8,
    function resetSpectrum(s) {
      for (let i = 0; i < s.arrays.length; i++) {
        s.arrays[i].fill(0);
      }
    }
  );
}

// ============================================================================
// 16. GPU ATTRIBUTE BRIDGE (three.js r185)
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

export function flagFFTUpload(attr, count, itemSize) {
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

export function createFFTAttribute(count, itemSize, options) {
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

export function streamFFTToAttribute(attr, soa, channel, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const src = soa[channel || "re"];

  if (!src) {
    return 0;
  }

  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 1);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const bias = options.bias === undefined ? 0 : options.bias;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = src[i] * scale + bias;
  }

  flagFFTUpload(attr, n, st);
  return n;
}

export function streamComplexToAttribute(attr, soa, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 2);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = soa.re[i];

    if (st > 1) {
      flat[o + 1] = soa.im[i];
    }
  }

  flagFFTUpload(attr, n, st);
  return n;
}

export function streamSpectrumToAttribute(attr, soa, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 4);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = soa.mag[i];

    if (st > 1) {
      flat[o + 1] = soa.phase[i];
    }

    if (st > 2) {
      flat[o + 2] = soa.power[i];
    }

    if (st > 3) {
      flat[o + 3] = soa.re[i];
    }
  }

  flagFFTUpload(attr, n, st);
  return n;
}

export function createFFTInterleavedBuffer(count, options) {
  options = options || {};
  const stride = options.stride || 2;
  const array = acquireTypedArray(Float32Array, count * stride);
  const instanced = options.instanced !== false;

  if (instanced && InstancedInterleavedBufferClass) {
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

export function streamFFTToInterleaved(buffer, soa, count, options) {
  if (!buffer || !buffer.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const stride = buffer.stride || 2;
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = buffer.array;

  for (let i = 0; i < n; i++) {
    const o = (off + i) * stride;
    flat[o] = soa.re[i];

    if (stride > 1) {
      flat[o + 1] = soa.im[i];
    }

    if (stride > 2 && soa.mag) {
      flat[o + 2] = soa.mag[i];
    }

    if (stride > 3 && soa.phase) {
      flat[o + 3] = soa.phase[i];
    }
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

export function streamHeightsToGeometry(geometry, heights, count, name) {
  if (!geometry || typeof geometry.setAttribute !== "function") {
    return 0;
  }

  const n = Math.max(0, count | 0);
  const array = acquireTypedArray(Float32Array, n);

  for (let i = 0; i < n && i < heights.length; i++) {
    array[i] = heights[i];
  }

  if (BufferAttributeClass) {
    const attr = new BufferAttributeClass(array, 1, false);

    if (typeof attr.setUsage === "function") {
      attr.setUsage(DynamicDrawUsage);
    }

    geometry.setAttribute(name || "height", attr);
  }

  return n;
}

export function createFFTDataTextureDescriptor(width, height, data, options) {
  options = options || {};

  return {
    isDataTexture: true,
    image: { data: data, width: width | 0, height: height | 0 },
    format: options.format || "red",
    type: options.type || "float",
    magFilter: options.magFilter || "linear",
    minFilter: options.minFilter || "linear",
    wrapS: options.wrap || "repeat",
    wrapT: options.wrap || "repeat",
    generateMipmaps: false,
    needsUpdate: true
  };
}

export function createFFTGeometry(options) {
  options = options || {};

  if (!BufferGeometryClass) {
    return null;
  }

  const geometry = new BufferGeometryClass();
  const count = options.count === undefined ? 0 : options.count | 0;

  if (count > 0) {
    geometry.setAttribute("spectrum", createFFTAttribute(count, 4, options));

    if (options.complex !== false) {
      geometry.setAttribute("fftComplex", createFFTAttribute(count, 2, options));
    }
  }

  return geometry;
}

// ============================================================================
// 17. BATCH STATE
// ============================================================================
export class FFTBatchState {
  constructor(batchCount, n, options) {
    options = options || {};
    this.batchCount = Math.max(0, batchCount | 0);
    this.n = Math.max(1, n | 0);
    this._dtype = options.ArrayType || getArrayType();
    this.soa = createFFTBatchSOA(this.batchCount, this.n, { ArrayType: this._dtype });
    this.spectrum = null;
    this.window = null;
    this.events = EventDispatcherClass ? new EventDispatcherClass() : null;
    this.layers = LayersClass ? new LayersClass() : { mask: 1 };
    this.time = 0;
    this.frame = 0;
    this.dirtyStart = 0;
    this.dirtyEnd = this.soa.count;
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackFFT(this);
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
    const e = Math.min(this.soa.count, end === undefined ? this.soa.count : end | 0);
    this.dirtyStart = Math.min(this.dirtyStart, s);
    this.dirtyEnd = Math.max(this.dirtyEnd, e);
    return this;
  }

  clearDirty() {
    this.dirtyStart = this.soa.count;
    this.dirtyEnd = 0;
    return this;
  }

  ensureSpectrum() {
    if (!this.spectrum) {
      this.spectrum = createSpectrumSOA(this.soa.count, { ArrayType: this._dtype });
    }

    return this.spectrum;
  }

  setWindow(name, param) {
    if (this.window) {
      releaseTypedArray(this.window);
    }

    this.window = buildWindow(name, this.n, param);
    return this;
  }

  fromReal(realData, count) {
    const b = count === undefined ? this.batchCount : Math.min(count | 0, this.batchCount);
    const size = this.n;

    for (let i = 0; i < b; i++) {
      const base = i * size;

      for (let k = 0; k < size; k++) {
        this.soa.re[base + k] = realData[base + k];
        this.soa.im[base + k] = 0;
      }
    }

    return this.markDirty(0, b * size);
  }

  applyWindow() {
    if (!this.window) {
      this.setWindow("hann");
    }

    soaWindow(this.soa, this.window, this.batchCount, this.n);
    return this;
  }

  forward() {
    soaFFT1D(this.soa, this.batchCount, this.n, false);
    return this.markDirty(0, this.soa.count);
  }

  inverse() {
    soaFFT1D(this.soa, this.batchCount, this.n, true);
    return this.markDirty(0, this.soa.count);
  }

  async forwardChunked(cs, ye, budget) {
    await soaFFT1DChunked(this.soa, this.batchCount, this.n, false, cs, ye, budget);
    return this.markDirty(0, this.soa.count);
  }

  async inverseChunked(cs, ye, budget) {
    await soaFFT1DChunked(this.soa, this.batchCount, this.n, true, cs, ye, budget);
    return this.markDirty(0, this.soa.count);
  }

  computeSpectrum() {
    soaSpectrum(this.ensureSpectrum(), this.soa, this.batchCount, this.n);
    return this.spectrum;
  }

  uploadTo(attr, channel, count, options) {
    return streamFFTToAttribute(attr, this.soa, channel || "re", count, options);
  }

  uploadSpectrumTo(attr, count, options) {
    return streamSpectrumToAttribute(attr, this.ensureSpectrum(), count, options);
  }

  reset() {
    for (let i = 0; i < this.soa.arrays.length; i++) {
      this.soa.arrays[i].fill(0);
    }

    if (this.spectrum) {
      for (let i = 0; i < this.spectrum.arrays.length; i++) {
        this.spectrum.arrays[i].fill(0);
      }
    }

    this.time = 0;
    this.frame = 0;
    return this.clearDirty();
  }

  migrate(targetPrecision) {
    migrateFFTSOA(this.soa, targetPrecision);

    if (this.spectrum) {
      migrateFFTSOA(this.spectrum, targetPrecision);
    }

    this._dtype = this.soa._dtype;
    return this;
  }

  toTransferable(options) {
    return fftBatchToTransferable(this, options);
  }

  stats() {
    return {
      batchCount: this.batchCount,
      n: this.n,
      count: this.soa.count,
      frame: this.frame,
      time: this.time,
      hasSpectrum: !!this.spectrum,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    releaseFFTSOA(this.soa);

    if (this.spectrum) {
      releaseFFTSOA(this.spectrum);
      this.spectrum = null;
    }

    if (this.window) {
      releaseTypedArray(this.window);
      this.window = null;
    }

    if (this._tracked) {
      untrackFFT(this);
      this._tracked = false;
    }

    this.emit("dispose", null);
    return this;
  }
}

export function createFFTBatch(batchCount, n, options) {
  return new FFTBatchState(batchCount, n, options);
}

function trackFFT(state) {
  if (!state) {
    return state;
  }

  if (_trackedFFTStates.indexOf(state) === -1) {
    _trackedFFTStates.push(state);
  }

  return state;
}

function untrackFFT(state) {
  const i = _trackedFFTStates.indexOf(state);

  if (i !== -1) {
    _trackedFFTStates.splice(i, 1);
  }

  return state;
}

function clearTrackedFFT() {
  _trackedFFTStates.length = 0;
}

function getTrackedFFT() {
  return _trackedFFTStates;
}

function migrateAllFFTStates(targetPrecision) {
  for (let i = 0; i < _trackedFFTStates.length; i++) {
    try {
      _trackedFFTStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[061_fft] migration failed", error);
    }
  }
}

// ============================================================================
// 18. ZERO-COPY TRANSFERABLE PACKETS
// ============================================================================
function _align(offset, alignment) {
  const rem = offset % alignment;
  return rem === 0 ? offset : offset + (alignment - rem);
}

export function fftBatchToTransferable(batch, options) {
  options = options || {};
  const soa = batch.soa;
  const n = soa.count | 0;
  const code = _valueTypeCode(soa.re);
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);
  const includeSpectrum = options.includeSpectrum === true && !!batch.spectrum;
  const channels = includeSpectrum ? 7 : 2;

  const dataOffset = _align(FFT_HEADER_BYTES, bpe);
  const total = dataOffset + n * channels * bpe;
  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, FFT_HEADER_INTS);

  header[0] = FFT_MAGIC;
  header[1] = FFT_VERSION;
  header[2] = n;
  header[3] = batch.batchCount;
  header[4] = batch.n;
  header[5] = channels;
  header[6] = code;
  header[7] = dataOffset;
  header[8] = includeSpectrum ? 1 : 0;
  header[9] = 0;
  header[10] = 0;
  header[11] = 0;

  const view = new T(buffer, dataOffset, n * channels);
  const sources = includeSpectrum
    ? [soa.re, soa.im, batch.spectrum.mag, batch.spectrum.phase, batch.spectrum.power, batch.spectrum.re, batch.spectrum.im]
    : [soa.re, soa.im];

  for (let c = 0; c < channels; c++) {
    const src = sources[c];

    for (let i = 0; i < n; i++) {
      view[i * channels + c] = src[i];
    }
  }

  return {
    buffer: buffer,
    count: n,
    batchCount: batch.batchCount,
    n: batch.n,
    channels: channels,
    valueType: code,
    transferable: [buffer]
  };
}

export function fftBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, FFT_HEADER_INTS);

  if (header[0] !== FFT_MAGIC) {
    throw new Error("fftBatchFromTransferable: bad magic");
  }

  if (header[1] !== FFT_VERSION) {
    throw new Error("fftBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const batchCount = header[3];
  const size = header[4];
  const channels = header[5];
  const code = header[6];
  const dataOffset = header[7];
  const hasSpectrum = header[8] === 1;
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;

  const batch = new FFTBatchState(batchCount, size, opts);
  const view = new T(buffer, dataOffset, n * channels);

  for (let i = 0; i < n; i++) {
    batch.soa.re[i] = view[i * channels];
    batch.soa.im[i] = view[i * channels + 1];
  }

  if (hasSpectrum && channels >= 5) {
    const spec = batch.ensureSpectrum();

    for (let i = 0; i < n; i++) {
      const base = i * channels;
      spec.mag[i] = view[base + 2];
      spec.phase[i] = view[base + 3];
      spec.power[i] = view[base + 4];

      if (channels >= 7) {
        spec.re[i] = view[base + 5];
        spec.im[i] = view[base + 6];
      }
    }
  }

  return batch.clearDirty();
}

export function createFFTPacketPool(capacity) {
  return createPool(
    function fftPacketFactory() {
      return { buffer: null, count: 0, batchCount: 0, n: 0, channels: 2, valueType: VT_F32, transferable: null };
    },
    capacity || 8,
    function resetFFTPacket(p) {
      p.buffer = null;
      p.count = 0;
      p.transferable = null;
    }
  );
}

// ============================================================================
// 19. FIXED-STEP SPECTRAL STREAM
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

export function createFFTStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 8;

  const scheduler = createFixedStepScheduler(options.hz || 60, function fftFixedStep(dt) {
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
    step: function fftStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function fftStreamReset() {
      scheduler.reset();
      batch.reset();
      return this;
    },
    get time() { return batch.time; },
    get frame() { return batch.frame; }
  };
}

export function createOceanStream(size, options) {
  options = options || {};
  const n = nextPowerOf2(size || 128);
  const total = n * n;
  const heights = acquireTypedArray(Float32Array, total);
  let time = safeNumber(options.time, 0);

  const scheduler = createFixedStepScheduler(options.hz || 60, function oceanFixedStep(dt) {
    time += dt * safeNumber(options.timeScale, 1);

    fftOcean(heights, n, {
      windSpeed: options.windSpeed,
      windDirection: options.windDirection,
      amplitude: options.amplitude,
      gravity: options.gravity,
      patchSize: options.patchSize,
      seed: options.seed,
      time: time
    });
  }, options.maxSteps || 2);

  return {
    heights: heights,
    size: n,
    scheduler: scheduler,
    step: function oceanStreamStep(dtMs) {
      scheduler.step(dtMs);
      return heights;
    },
    reset: function oceanStreamReset() {
      time = 0;
      scheduler.reset();
      return this;
    },
    dispose: function oceanStreamDispose() {
      releaseTypedArray(heights);
      return this;
    },
    get time() { return time; }
  };
}

export async function runFFTBatchChunked(batch, generator, options) {
  options = options || {};
  const b = batch.batchCount;
  const cs = options.chunkSize || 8;
  const ye = options.yieldEvery || DEVICE_BUDGET.yieldEvery;
  const budget = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;
  const dt = safeNumber(options.dt, 1 / 60);

  batch.time += dt;
  batch.frame++;

  await chunkedBudget(b, cs, ye, budget, function fftBatchChunk(start, end) {
    if (typeof generator === "function") {
      generator(batch, dt, start, end);
    }
  });

  batch.markDirty(0, batch.soa.count);
  batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  return batch;
}

export function createFFTWorkerPool(size) {
  return createPool(
    function fftWorkerFactory() {
      return { busy: false, id: Math.random().toString(36).slice(2), packet: null };
    },
    size || 4,
    function resetFFTWorker(w) {
      w.busy = false;
      w.packet = null;
    }
  );
}

// ============================================================================
// 20. NAMESPACES
// ============================================================================
export const transforms = {
  fft1D: fft1D,
  ifft1D: ifft1D,
  fftInterleaved: fftInterleaved,
  rfft1D: rfft1D,
  irfft1D: irfft1D,
  fft2D: fft2D,
  ifft2D: ifft2D,
  rfft2D: rfft2D,
  fft2DChunked: fft2DChunked,
  fft3D: fft3D,
  ifft3D: ifft3D,
  dct1D: dct1D,
  idct1D: idct1D,
  dct2D: dct2D,
  idct2D: idct2D,
  dct3D: dct3D,
  dst1D: dst1D,
  idst1D: idst1D,
  DCT_I: DCT_I,
  DCT_II: DCT_II,
  DCT_III: DCT_III,
  DCT_IV: DCT_IV,
  DST_I: DST_I,
  DST_II: DST_II
};

export const utils_ns = {
  nextPowerOf2: nextPowerOf2,
  isPowerOf2: isPowerOf2,
  log2Int: log2Int,
  fftShift: fftShift,
  fftShiftInPlace: fftShiftInPlace,
  fftFreq: fftFreq,
  powerSpectrum: powerSpectrum,
  phaseSpectrum: phaseSpectrum,
  magnitude: magnitude,
  convolve: convolve,
  correlate: correlate,
  spectralFilter: spectralFilter,
  gaussianBlur1D: gaussianBlur1D
};

export const windows = {
  hann: hann,
  hamming: hamming,
  blackman: blackman,
  blackmanHarris: blackmanHarris,
  kaiser: kaiser,
  tukey: tukey,
  flatTop: flatTop,
  welch: welch,
  build: buildWindow,
  apply: applyWindow
};

export const vocoder = {
  timeStretch: timeStretch,
  pitchShift: pitchShift,
  stft: stft
};

export const domain = {
  ocean: fftOcean,
  terrain: fftTerrain,
  clouds: fftClouds,
  bloom: fftBloom,
  motion: fftMotion,
  orbital: fftOrbital,
  color: fftColor
};

export const soa = {
  createComplex: createComplexSOA,
  createSpectrum: createSpectrumSOA,
  createBatch: createFFTBatchSOA,
  ensureCapacity: ensureFFTCapacity,
  release: releaseFFTSOA,
  migrate: migrateFFTSOA,
  fft1D: soaFFT1D,
  ifft1D: soaIFFT1D,
  fft1DChunked: soaFFT1DChunked,
  rfft1D: soaRFFT1D,
  irfft1D: soaIRFFT1D,
  fft2D: soaFFT2D,
  fft2DChunked: soaFFT2DChunked,
  spectrum: soaSpectrum,
  convolve: soaConvolve,
  ocean: soaFFTOcean,
  oceanChunked: soaFFTOceanChunked,
  window: soaWindow,
  magnitude: soaMagnitude
};

export const plans = {
  Plan: FFTPlan,
  get: getPlan,
  clear: clearPlanCache,
  stats: planCacheStats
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
  Scratch: FFTScratch,
  acquireScratch: acquireFFTScratch,
  releaseScratch: releaseFFTScratch,
  createScratchPool: createFFTScratchPool,
  createSpectrumPool: createSpectrumPool,
  stats: poolStats
};

export const states = {
  Batch: FFTBatchState,
  create: createFFTBatch,
  track: trackFFT,
  untrack: untrackFFT,
  clearTracked: clearTrackedFFT,
  getTracked: getTrackedFFT,
  migrateAll: migrateAllFFTStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const gpu = {
  flagUpload: flagFFTUpload,
  createAttribute: createFFTAttribute,
  createGeometry: createFFTGeometry,
  createInterleaved: createFFTInterleavedBuffer,
  createDataTextureDescriptor: createFFTDataTextureDescriptor,
  streamChannel: streamFFTToAttribute,
  streamComplex: streamComplexToAttribute,
  streamSpectrum: streamSpectrumToAttribute,
  streamInterleaved: streamFFTToInterleaved,
  streamHeights: streamHeightsToGeometry
};

export const transfer = {
  toTransferable: fftBatchToTransferable,
  fromTransferable: fftBatchFromTransferable,
  createPacketPool: createFFTPacketPool
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createFFTStream: createFFTStream,
  createOceanStream: createOceanStream,
  createFFTWorkerPool: createFFTWorkerPool,
  runChunked: runFFTBatchChunked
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
  InterleavedBufferAttribute: InterleavedBufferAttributeClass,
  InstancedInterleavedBuffer: InstancedInterleavedBufferClass,
  BufferGeometry: BufferGeometryClass
};

export const namespace = {
  transforms: transforms,
  utils: utils_ns,
  windows: windows,
  vocoder: vocoder,
  domain: domain,
  soa: soa,
  plans: plans,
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
// 21. FOUNDATION RE-EXPORTS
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
  trackFFT,
  untrackFFT,
  clearTrackedFFT,
  getTrackedFFT,
  migrateAllFFTStates
};

// ============================================================================
// 22. DEFAULT EXPORT
// ============================================================================
export default {
  VERSION,
  EPSILON,
  MAX_UNITS,
  DCT_I,
  DCT_II,
  DCT_III,
  DCT_IV,
  DST_I,
  DST_II,
  StaticDrawUsage,
  DynamicDrawUsage,
  StreamDrawUsage,
  FFTPlan,
  FFTScratch,
  FFTBatchState,
  transforms,
  utils: utils_ns,
  windows,
  vocoder,
  domain,
  soa,
  plans,
  pools,
  states,
  precision,
  gpu,
  transfer,
  animation,
  math,
  core,
  namespace,
  getPlan,
  clearPlanCache,
  planCacheStats,
  createFFTBatch,
  createComplexSOA,
  createSpectrumSOA,
  createFFTBatchSOA,
  ensureFFTCapacity,
  releaseFFTSOA,
  migrateFFTSOA,
  createFFTScratchPool,
  createSpectrumPool,
  createFFTPacketPool,
  createFFTAttribute,
  createFFTGeometry,
  createFFTInterleavedBuffer,
  createFFTDataTextureDescriptor,
  createFixedStepScheduler,
  createFFTStream,
  createOceanStream,
  createFFTWorkerPool,
  runFFTBatchChunked,
  fftBatchToTransferable,
  fftBatchFromTransferable,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  yieldToMain
};

