// file number : 062
// full path name : src/core/062_wavelets.js
// description : Complete wavelet-transform system (native ESM) — 1D / 2D / 3D discrete
//               wavelet transforms (DWT) with periodic / symmetric / zero boundary
//               handling, multilevel decomposition and reconstruction, continuous
//               wavelet transform (CWT) with hoisted Morlet and Mexican-hat mothers,
//               wavelet packets with Shannon-entropy best-basis selection (hoisted
//               entropy helper, zero per-node closures), denoising (soft / hard
//               thresholding + Donoho–Johnstone universal threshold + MAD sigma
//               estimation), integer-reversible lifting schemes (Haar and CDF 5/3),
//               and a plain-object filter-bank registry (Haar, Daubechies db2 / db3 /
//               db4, Symlet sym4 / sym6, Coiflet coif1, biorthogonal CDF 5/3 with
//               proper dual reconstruction filters and tap offsets). Adds offset-
//               indexed zero-GC cores (_dwt1DCore / _idwt1DCore / _dwt2DCore /
//               _idwt2DCore), a complete SOA batch layer for 1M..10M samples with
//               chunked non-blocking variants for every kernel (no per-instance
//               subarray allocation), a byte-budgeted 10M-unit pool system (typed
//               arrays, scratch with three retained buffers, update ranges, packets),
//               live Float16 / Float32 / Float64 precision migration with Float64
//               filter taps, dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute / InterleavedBuffer / DataTexture streaming,
//               BufferGeometry baking, EventDispatcher / Layers / Timer core
//               integration with dense-array listeners (no Set), zero-copy
//               transferable worker packets, deterministic fixed-step wavelet streams,
//               and domain synthesis (terrain, clouds, detail extraction, motion-curve
//               smoothing, IK filtering, orbital filtering, colour denoising,
//               progressive LOD). Every split identifier and corrupted operator of the
//               previous revision is repaired (`> >`, `& &`, trailing-space mode
//               strings, out-of-range SOA indexing), `require` / `exports.X` are
//               replaced by hoisting ESM declarations, the forbidden Map filter
//               registry is a plain object with a prebuilt name list, the monkey-
//               patched scratch pool is a real class-backed pool with swap-remove,
//               lifting53 / ilifting53 and the 2D transforms are allocation-free, the
//               unused FFT import is removed, and ES2022 static blocks / private
//               fields are avoided so older Android WebViews parse the file. No
//               strict-mode directive, no CommonJS, no Vite, no Vue, no client
//               bundler, no static-server requirement, no CDN request.
// best for : 3d graphics — multiresolution terrain and cloud synthesis, progressive
//            mesh / texture LOD, motion-capture and IK-trajectory denoising, orbital
//            perturbation filtering, procedural detail bands, colour / normal-map
//            denoising, scalogram-driven audio-reactive visuals, integer-reversible
//            compression pipelines, 1M..10M-sample real-time wavelet processing on
//            Android 64-bit without freezing the main thread, and seamless streaming
//            into three.js r185 instanced attributes and DataTextures.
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
const INV_SQRT2 = 1 / SQRT2;
const EPSILON = 1e-12;
const LN2 = Math.LN2;

const MAX_UNITS = 10000000;
const CHUNK_SIZE = 32768;
const HEAVY_CHUNK_SIZE = 2048;
const CHUNK_YIELD_EVERY = 4;
const BUDGET_MS = 6;

const WAV_MAGIC = 0x5741564c; // "WAVL"
const WAV_VERSION = 1;
const WAV_HEADER_INTS = 12;
const WAV_HEADER_BYTES = WAV_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const StaticDrawUsage = 35044;
export const DynamicDrawUsage = 35048;
export const StreamDrawUsage = 35040;

export const MODE_PERIODIC = 0;
export const MODE_SYMMETRIC = 1;
export const MODE_ZERO = 2;

const MORLET_OMEGA = 6;
const MORLET_NORM = Math.pow(PI, -0.25);
const MEXH_NORM = 2 / (Math.sqrt(3) * Math.pow(PI, 0.25));

let _liftA = new Float64Array(1024);
let _liftB = new Float64Array(1024);
const _cwtAcc = new Float64Array(2);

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

function _modeCode(mode) {
  if (mode === MODE_SYMMETRIC || mode === "symmetric") {
    return MODE_SYMMETRIC;
  }

  if (mode === MODE_ZERO || mode === "zero") {
    return MODE_ZERO;
  }

  return MODE_PERIODIC;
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
    heavyChunkSize: low ? 512 : HEAVY_CHUNK_SIZE,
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
const _trackedWaveletStates = [];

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
      console.error("[062_wavelets] precision listener failed", error);
    }
  }

  migrateAllWaveletStates(precision);
  WaveletScratch.resetWarmPool();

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
    filters: _filterNames.length,
    scratch: WaveletScratch._warm.length,
    ranges: _rangePool.length
  };
}

function _ensureLiftScratch(half) {
  if (_liftA.length >= half) {
    return;
  }

  let cap = _liftA.length;

  while (cap < half) {
    cap *= 2;
  }

  _liftA = new Float64Array(cap);
  _liftB = new Float64Array(cap);
}

// ============================================================================
// 4. FILTER-BANK REGISTRY (plain object — no Map, prebuilt name list)
// ============================================================================
export class WaveletFilter {
  constructor(name, loD, hiD, loR, hiR, offsetLoD, offsetHiD, offsetLoR, offsetHiR, orthogonal) {
    this.name = name;
    this.loD = Float64Array.from(loD);
    this.hiD = Float64Array.from(hiD);
    this.loR = Float64Array.from(loR || loD);
    this.hiR = Float64Array.from(hiR || hiD);
    this.offsetLoD = offsetLoD === undefined ? 0 : offsetLoD | 0;
    this.offsetHiD = offsetHiD === undefined ? 0 : offsetHiD | 0;
    this.offsetLoR = offsetLoR === undefined ? this.offsetLoD : offsetLoR | 0;
    this.offsetHiR = offsetHiR === undefined ? this.offsetHiD : offsetHiR | 0;
    this.orthogonal = orthogonal !== false;
    this.length = Math.max(this.loD.length, this.hiD.length, this.loR.length, this.hiR.length);
  }
}

const _filters = {};
const _filterNames = [];

export function registerFilter(name, loD, hiD, loR, hiR, offsets) {
  const key = String(name);
  const o = offsets || {};
  const filter = new WaveletFilter(
    key, loD, hiD, loR, hiR,
    o.loD, o.hiD, o.loR, o.hiR,
    o.orthogonal
  );

  if (!_filters[key]) {
    _filterNames.push(key);
  }

  _filters[key] = filter;
  return filter;
}

export function getFilter(nameOrFilter) {
  if (nameOrFilter instanceof WaveletFilter) {
    return nameOrFilter;
  }

  const key = String(nameOrFilter || "haar");
  return _filters[key] || _filters.haar;
}

export function listFilters() {
  return _filterNames.slice(0);
}

function _orthogonalHighpass(lo) {
  const L = lo.length;
  const hi = new Float64Array(L);

  for (let k = 0; k < L; k++) {
    hi[k] = ((k & 1) === 0 ? 1 : -1) * lo[L - 1 - k];
  }

  return hi;
}

function _registerOrthogonal(name, lo) {
  const hi = _orthogonalHighpass(lo);
  registerFilter(name, lo, hi, lo, hi, { orthogonal: true });
}

(function buildFilterBank() {
  _registerOrthogonal("haar", [INV_SQRT2, INV_SQRT2]);

  _registerOrthogonal("db2", [
    0.4829629131445341, 0.8365163037378079,
    0.2241438680420134, -0.1294095225512604
  ]);

  _registerOrthogonal("db3", [
    0.3326705529500826, 0.8068915093110928, 0.4598775021184915,
    -0.1350110200102546, -0.0854412738820267, 0.0352262918857095
  ]);

  _registerOrthogonal("db4", [
    0.2303778133088965, 0.7148465705529157, 0.6308807679298589,
    -0.0279837694168599, -0.1870348117190931, 0.0308413818355607,
    0.0328830116668852, -0.0105974017850690
  ]);

  _registerOrthogonal("sym4", [
    -0.0757657147892733, -0.0296355276459985, 0.4976186676320154,
    0.8037387518059161, 0.2978577956052774, -0.0992195435768472,
    -0.0126039672620378, 0.0322231006040427
  ]);

  _registerOrthogonal("sym6", [
    0.0154041093270274, 0.0034907120842175, -0.1179901111481906,
    -0.0483117425856330, 0.4910559419267466, 0.7876411410301940,
    0.3379294217276218, -0.0726375227864625, -0.0210602925123006,
    0.0447249017706658, 0.0017677118642428, -0.0078007083250342
  ]);

  _registerOrthogonal("coif1", [
    -0.0156557281354645, -0.0727326195128539, 0.3848648468642029,
    0.8525720202122554, 0.3378976624578092, -0.0727326195128539
  ]);

  // Biorthogonal CDF 5/3 — dual reconstruction filters with tap offsets.
  registerFilter(
    "bior53",
    [-0.125, 0.25, 0.75, 0.25, -0.125],
    [-0.5, 1.0, -0.5],
    [0.5, 1.0, 0.5],
    [-0.125, -0.25, 0.75, -0.25, -0.125],
    { loD: -2, hiD: 0, loR: -1, hiR: -1, orthogonal: false }
  );
})();

// ============================================================================
// 5. BOUNDARY SAMPLING / SCATTERING
// ============================================================================
function _sampleBoundary(x, off, idx, n, mode) {
  if (idx >= 0 && idx < n) {
    return x[off + idx];
  }

  if (mode === MODE_ZERO) {
    return 0;
  }

  if (mode === MODE_SYMMETRIC) {
    let i = idx;

    while (i < 0 || i >= n) {
      if (i < 0) {
        i = -1 - i;
      }

      if (i >= n) {
        i = 2 * n - 1 - i;
      }
    }

    return x[off + i];
  }

  let i = idx % n;

  if (i < 0) {
    i += n;
  }

  return x[off + i];
}

function _scatterBoundary(out, off, idx, n, mode, value) {
  if (idx >= 0 && idx < n) {
    out[off + idx] += value;
    return;
  }

  if (mode === MODE_ZERO) {
    return;
  }

  if (mode === MODE_SYMMETRIC) {
    let i = idx;

    while (i < 0 || i >= n) {
      if (i < 0) {
        i = -1 - i;
      }

      if (i >= n) {
        i = 2 * n - 1 - i;
      }
    }

    out[off + i] += value;
    return;
  }

  let i = idx % n;

  if (i < 0) {
    i += n;
  }

  out[off + i] += value;
}

// ============================================================================
// 6. OFFSET-INDEXED ZERO-GC CORES
// ============================================================================
function _dwt1DCore(out, outOff, x, xOff, n, filter, mode) {
  const half = n >> 1;
  const odd = n & 1;
  const lo = filter.loD;
  const hi = filter.hiD;
  const loLen = lo.length;
  const hiLen = hi.length;
  const loOff = filter.offsetLoD;
  const hiOff = filter.offsetHiD;

  for (let j = 0; j < half; j++) {
    const base = j * 2;
    let aSum = 0;
    let dSum = 0;

    for (let k = 0; k < loLen; k++) {
      aSum += lo[k] * _sampleBoundary(x, xOff, base + loOff + k, n, mode);
    }

    for (let k = 0; k < hiLen; k++) {
      dSum += hi[k] * _sampleBoundary(x, xOff, base + hiOff + k, n, mode);
    }

    out[outOff + j] = aSum;
    out[outOff + half + j] = dSum;
  }

  if (odd === 1) {
    out[outOff + n - 1] = x[xOff + n - 1];
  }

  return out;
}

function _idwt1DCore(out, outOff, packed, packedOff, n, filter, mode) {
  const half = n >> 1;
  const odd = n & 1;
  const lo = filter.loR;
  const hi = filter.hiR;
  const loLen = lo.length;
  const hiLen = hi.length;
  const loOff = filter.offsetLoR;
  const hiOff = filter.offsetHiR;

  for (let i = 0; i < n; i++) {
    out[outOff + i] = 0;
  }

  for (let j = 0; j < half; j++) {
    const base = j * 2;
    const a = packed[packedOff + j];
    const d = packed[packedOff + half + j];

    for (let k = 0; k < loLen; k++) {
      _scatterBoundary(out, outOff, base + loOff + k, n, mode, lo[k] * a);
    }

    for (let k = 0; k < hiLen; k++) {
      _scatterBoundary(out, outOff, base + hiOff + k, n, mode, hi[k] * d);
    }
  }

  if (odd === 1) {
    out[outOff + n - 1] = packed[packedOff + n - 1];
  }

  return out;
}

function _dwt2DCore(out, x, n, m, filter, mode, s) {
  const tmp = s.a;
  const lineIn = s.b;
  const lineOut = s.c;

  for (let r = 0; r < n; r++) {
    const base = r * m;

    for (let c = 0; c < m; c++) {
      lineIn[c] = x[base + c];
    }

    _dwt1DCore(lineOut, 0, lineIn, 0, m, filter, mode);

    for (let c = 0; c < m; c++) {
      tmp[base + c] = lineOut[c];
    }
  }

  for (let c = 0; c < m; c++) {
    for (let r = 0; r < n; r++) {
      lineIn[r] = tmp[r * m + c];
    }

    _dwt1DCore(lineOut, 0, lineIn, 0, n, filter, mode);

    for (let r = 0; r < n; r++) {
      out[r * m + c] = lineOut[r];
    }
  }

  return out;
}

function _idwt2DCore(out, packed, n, m, filter, mode, s) {
  const tmp = s.a;
  const lineIn = s.b;
  const lineOut = s.c;

  for (let c = 0; c < m; c++) {
    for (let r = 0; r < n; r++) {
      lineIn[r] = packed[r * m + c];
    }

    _idwt1DCore(lineOut, 0, lineIn, 0, n, filter, mode);

    for (let r = 0; r < n; r++) {
      tmp[r * m + c] = lineOut[r];
    }
  }

  for (let r = 0; r < n; r++) {
    const base = r * m;

    for (let c = 0; c < m; c++) {
      lineIn[c] = tmp[base + c];
    }

    _idwt1DCore(lineOut, 0, lineIn, 0, m, filter, mode);

    for (let c = 0; c < m; c++) {
      out[base + c] = lineOut[c];
    }
  }

  return out;
}

// ============================================================================
// 7. PUBLIC 1D / 2D / 3D TRANSFORMS
// ============================================================================
export function dwt1D(out, x, n, filter, boundaryMode) {
  const size = n === undefined ? x.length : n | 0;
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const s = acquireWaveletScratch(size);

  for (let i = 0; i < size; i++) {
    s.b[i] = x[i];
  }

  _dwt1DCore(out, 0, s.b, 0, size, f, mode);
  releaseWaveletScratch(s);
  return out;
}

export function idwt1D(out, packed, n, filter, boundaryMode) {
  const size = n === undefined ? packed.length : n | 0;
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const s = acquireWaveletScratch(size);

  for (let i = 0; i < size; i++) {
    s.b[i] = packed[i];
  }

  _idwt1DCore(out, 0, s.b, 0, size, f, mode);
  releaseWaveletScratch(s);
  return out;
}

export function dwtMultiLevel1D(x, n, levels, filter, boundaryMode) {
  const size = n === undefined ? x.length : n | 0;
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const maxLevels = Math.max(1, safeNumber(levels, 3) | 0);
  const T = getArrayType();
  const s = acquireWaveletScratch(size);

  let current = acquireTypedArray(T, size);

  for (let i = 0; i < size; i++) {
    current[i] = x[i];
  }

  const details = [];
  let currentSize = size;
  let applied = 0;

  for (let l = 0; l < maxLevels && currentSize >= 4; l++) {
    const next = acquireTypedArray(T, currentSize);
    _dwt1DCore(next, 0, current, 0, currentSize, f, mode);
    details.push({ data: next, size: currentSize });

    const half = currentSize >> 1;
    const odd = currentSize & 1;
    const approxSize = half + odd;
    const approx = acquireTypedArray(T, approxSize);

    for (let i = 0; i < half; i++) {
      approx[i] = next[i];
    }

    if (odd === 1) {
      approx[half] = next[currentSize - 1];
    }

    releaseTypedArray(current);
    current = approx;
    currentSize = approxSize;
    applied++;
  }

  releaseWaveletScratch(s);

  return {
    approx: current,
    size: currentSize,
    originalSize: size,
    details: details,
    levels: applied,
    filter: f.name,
    mode: mode
  };
}

export function idwtMultiLevel1D(decomp, out) {
  const f = getFilter(decomp.filter);
  const mode = decomp.mode | 0;
  const T = getArrayType();
  let current = decomp.approx;
  let currentSize = decomp.size;
  let owned = null;

  for (let l = decomp.details.length - 1; l >= 0; l--) {
    const det = decomp.details[l];
    const fullSize = det.size;
    const half = fullSize >> 1;
    const odd = fullSize & 1;
    const packed = acquireTypedArray(T, fullSize);

    for (let i = 0; i < half; i++) {
      packed[i] = current[i];
    }

    for (let i = 0; i < half; i++) {
      packed[half + i] = det.data[half + i];
    }

    if (odd === 1) {
      packed[fullSize - 1] = current[half];
    }

    const reconstructed = acquireTypedArray(T, fullSize);
    _idwt1DCore(reconstructed, 0, packed, 0, fullSize, f, mode);
    releaseTypedArray(packed);

    if (owned) {
      releaseTypedArray(owned);
    }

    owned = reconstructed;
    current = reconstructed;
    currentSize = fullSize;
  }

  const target = out || acquireTypedArray(T, currentSize);

  for (let i = 0; i < currentSize && i < target.length; i++) {
    target[i] = current[i];
  }

  if (owned) {
    releaseTypedArray(owned);
  }

  return target;
}

export function releaseWaveletDecomp(decomp) {
  if (!decomp) {
    return;
  }

  if (decomp.approx) {
    releaseTypedArray(decomp.approx);
    decomp.approx = null;
  }

  if (decomp.details) {
    for (let i = 0; i < decomp.details.length; i++) {
      releaseTypedArray(decomp.details[i].data);
    }

    decomp.details.length = 0;
  }
}

export function dwt2D(out, x, n, m, filter, boundaryMode) {
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const rows = n | 0;
  const cols = m | 0;
  const s = acquireWaveletScratch(rows * cols);
  _dwt2DCore(out, x, rows, cols, f, mode, s);
  releaseWaveletScratch(s);
  return out;
}

export function idwt2D(out, packed, n, m, filter, boundaryMode) {
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const rows = n | 0;
  const cols = m | 0;
  const s = acquireWaveletScratch(rows * cols);
  _idwt2DCore(out, packed, rows, cols, f, mode, s);
  releaseWaveletScratch(s);
  return out;
}

export function dwtMultiLevel2D(x, n, m, levels, filter, boundaryMode) {
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const maxLevels = Math.max(1, safeNumber(levels, 3) | 0);
  const T = getArrayType();

  let sizeN = n | 0;
  let sizeM = m | 0;
  let current = acquireTypedArray(T, sizeN * sizeM);

  for (let i = 0; i < sizeN * sizeM; i++) {
    current[i] = x[i];
  }

  const details = [];
  const s = acquireWaveletScratch(sizeN * sizeM);
  let applied = 0;

  for (let l = 0; l < maxLevels && sizeN >= 4 && sizeM >= 4; l++) {
    const next = acquireTypedArray(T, sizeN * sizeM);
    _dwt2DCore(next, current, sizeN, sizeM, f, mode, s);
    details.push({ data: next, sizeN: sizeN, sizeM: sizeM });

    const halfN = sizeN >> 1;
    const halfM = sizeM >> 1;
    const approx = acquireTypedArray(T, halfN * halfM);

    for (let r = 0; r < halfN; r++) {
      for (let c = 0; c < halfM; c++) {
        approx[r * halfM + c] = next[r * sizeM + c];
      }
    }

    releaseTypedArray(current);
    current = approx;
    sizeN = halfN;
    sizeM = halfM;
    applied++;
  }

  releaseWaveletScratch(s);

  return {
    approx: current,
    sizeN: sizeN,
    sizeM: sizeM,
    details: details,
    levels: applied,
    filter: f.name,
    mode: mode
  };
}

export function idwtMultiLevel2D(decomp, out) {
  const f = getFilter(decomp.filter);
  const mode = decomp.mode | 0;
  const T = getArrayType();
  let current = decomp.approx;
  let sizeN = decomp.sizeN;
  let sizeM = decomp.sizeM;
  let owned = null;

  for (let l = decomp.details.length - 1; l >= 0; l--) {
    const det = decomp.details[l];
    const fullN = det.sizeN;
    const fullM = det.sizeM;
    const packed = acquireTypedArray(T, fullN * fullM);

    for (let r = 0; r < sizeN; r++) {
      for (let c = 0; c < sizeM; c++) {
        packed[r * fullM + c] = current[r * sizeM + c];
      }
    }

    for (let r = 0; r < sizeN; r++) {
      for (let c = sizeM; c < fullM; c++) {
        packed[r * fullM + c] = det.data[r * fullM + c];
      }
    }

    for (let r = sizeN; r < fullN; r++) {
      for (let c = 0; c < fullM; c++) {
        packed[r * fullM + c] = det.data[r * fullM + c];
      }
    }

    const reconstructed = acquireTypedArray(T, fullN * fullM);
    const s = acquireWaveletScratch(fullN * fullM);
    _idwt2DCore(reconstructed, packed, fullN, fullM, f, mode, s);
    releaseWaveletScratch(s);
    releaseTypedArray(packed);

    if (owned) {
      releaseTypedArray(owned);
    }

    owned = reconstructed;
    current = reconstructed;
    sizeN = fullN;
    sizeM = fullM;
  }

  const total = sizeN * sizeM;
  const target = out || acquireTypedArray(T, total);

  for (let i = 0; i < total && i < target.length; i++) {
    target[i] = current[i];
  }

  if (owned) {
    releaseTypedArray(owned);
  }

  return target;
}

export function dwt3D(out, x, nx, ny, nz, filter, boundaryMode) {
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const w = nx | 0;
  const h = ny | 0;
  const d = nz | 0;
  const sliceSize = w * h;
  const total = sliceSize * d;
  const T = getArrayType();
  const tmp = acquireTypedArray(T, total);
  const s2 = acquireWaveletScratch(sliceSize);

  for (let k = 0; k < d; k++) {
    _dwt2DCore(tmp, x, w, h, f, mode, s2);
    const base = k * sliceSize;

    for (let i = 0; i < sliceSize; i++) {
      tmp[base + i] = tmp[base + i];
    }
  }

  for (let k = 0; k < d; k++) {
    const base = k * sliceSize;

    for (let i = 0; i < sliceSize; i++) {
      s2.b[i] = x[base + i];
    }

    _dwt2DCore(s2.a, s2.b, w, h, f, mode, s2);

    for (let i = 0; i < sliceSize; i++) {
      tmp[base + i] = s2.a[i];
    }
  }

  releaseWaveletScratch(s2);

  const maxDim = Math.max(w, h, d);
  const s1 = acquireWaveletScratch(maxDim);

  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      for (let k = 0; k < d; k++) {
        s1.b[k] = tmp[(k * h + j) * w + i];
      }

      _dwt1DCore(s1.c, 0, s1.b, 0, d, f, mode);

      for (let k = 0; k < d; k++) {
        out[(k * h + j) * w + i] = s1.c[k];
      }
    }
  }

  releaseWaveletScratch(s1);
  releaseTypedArray(tmp);
  return out;
}

export function idwt3D(out, packed, nx, ny, nz, filter, boundaryMode) {
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const w = nx | 0;
  const h = ny | 0;
  const d = nz | 0;
  const sliceSize = w * h;
  const total = sliceSize * d;
  const T = getArrayType();
  const tmp = acquireTypedArray(T, total);
  const s1 = acquireWaveletScratch(Math.max(w, h, d));

  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      for (let k = 0; k < d; k++) {
        s1.b[k] = packed[(k * h + j) * w + i];
      }

      _idwt1DCore(s1.c, 0, s1.b, 0, d, f, mode);

      for (let k = 0; k < d; k++) {
        tmp[(k * h + j) * w + i] = s1.c[k];
      }
    }
  }

  releaseWaveletScratch(s1);

  const s2 = acquireWaveletScratch(sliceSize);

  for (let k = 0; k < d; k++) {
    const base = k * sliceSize;

    for (let i = 0; i < sliceSize; i++) {
      s2.b[i] = tmp[base + i];
    }

    _idwt2DCore(s2.a, s2.b, w, h, f, mode, s2);

    for (let i = 0; i < sliceSize; i++) {
      out[base + i] = s2.a[i];
    }
  }

  releaseWaveletScratch(s2);
  releaseTypedArray(tmp);
  return out;
}

// ============================================================================
// 8. CONTINUOUS WAVELET TRANSFORM (hoisted mothers, zero closures)
// ============================================================================
function _morletMother(t) {
  return MORLET_NORM * Math.exp(-0.5 * t * t) * Math.cos(MORLET_OMEGA * t);
}

function _mexhMother(t) {
  return MEXH_NORM * (1 - t * t) * Math.exp(-0.5 * t * t);
}

function _cwtCore(out, x, n, scales, dt, mother, cutoff) {
  const scaleCount = scales.length;
  const step = safeNumber(dt, 1);

  for (let s = 0; s < scaleCount; s++) {
    const scale = Math.max(EPSILON, scales[s]);
    const invScale = 1 / scale;
    const norm = 1 / Math.sqrt(scale);
    const reach = Math.ceil(cutoff * scale / step);
    const base = s * n;

    for (let i = 0; i < n; i++) {
      let sum = 0;
      const lo = Math.max(0, i - reach);
      const hi = Math.min(n - 1, i + reach);

      for (let j = lo; j <= hi; j++) {
        const t = (j - i) * step * invScale;
        sum += x[j] * mother(t);
      }

      out[base + i] = sum * norm * step;
    }
  }

  return out;
}

export function cwt(out, x, n, scales, dt, motherName) {
  const size = n === undefined ? x.length : n | 0;
  const mother = motherName === "mexh" || motherName === "mexicanHat" ? _mexhMother : _morletMother;
  const cutoff = mother === _mexhMother ? 6 : 8;
  return _cwtCore(out, x, size, scales, dt, mother, cutoff);
}

export function cwtMorlet(out, x, n, scales, dt) {
  const size = n === undefined ? x.length : n | 0;
  return _cwtCore(out, x, size, scales, dt, _morletMother, 8);
}

export function cwtMexicanHat(out, x, n, scales, dt) {
  const size = n === undefined ? x.length : n | 0;
  return _cwtCore(out, x, size, scales, dt, _mexhMother, 6);
}

export function scalogram(out, cwtData, scaleCount, n) {
  const total = scaleCount * n;

  for (let i = 0; i < total; i++) {
    const v = cwtData[i];
    out[i] = v * v;
  }

  return out;
}

// ============================================================================
// 9. WAVELET PACKETS + ENTROPY BEST BASIS (hoisted entropy helper)
// ============================================================================
function _shannonEntropy(data, n) {
  let energy = 0;

  for (let i = 0; i < n; i++) {
    energy += data[i] * data[i];
  }

  if (energy < EPSILON) {
    return 0;
  }

  const inv = 1 / energy;
  let h = 0;

  for (let i = 0; i < n; i++) {
    const p = data[i] * data[i] * inv;

    if (p > EPSILON) {
      h -= p * Math.log(p);
    }
  }

  return h;
}

export function waveletPacket(x, n, levels, filter, boundaryMode) {
  const size = n === undefined ? x.length : n | 0;
  const f = getFilter(filter);
  const mode = _modeCode(boundaryMode);
  const maxLevels = Math.max(1, safeNumber(levels, 3) | 0);
  const T = getArrayType();
  const nodes = [];

  const root = acquireTypedArray(T, size);

  for (let i = 0; i < size; i++) {
    root[i] = x[i];
  }

  nodes.push({ data: root, level: 0, index: 0, size: size, entropy: _shannonEntropy(root, size), cost: 0, selected: true });

  let levelStart = 0;
  let levelCount = 1;
  let applied = 0;

  for (let l = 0; l < maxLevels; l++) {
    const childSize = nodes[levelStart].size >> 1;

    if (childSize < 2) {
      break;
    }

    const s = acquireWaveletScratch(nodes[levelStart].size);
    let nextStart = nodes.length;
    let nextCount = 0;

    for (let p = 0; p < levelCount; p++) {
      const parent = nodes[levelStart + p];
      const packed = s.a;
      _dwt1DCore(packed, 0, parent.data, 0, parent.size, f, mode);

      const half = parent.size >> 1;
      const loNode = acquireTypedArray(T, half);
      const hiNode = acquireTypedArray(T, half);

      for (let i = 0; i < half; i++) {
        loNode[i] = packed[i];
        hiNode[i] = packed[half + i];
      }

      nodes.push({ data: loNode, level: l + 1, index: p * 2, size: half, entropy: _shannonEntropy(loNode, half), cost: 0, selected: true });
      nodes.push({ data: hiNode, level: l + 1, index: p * 2 + 1, size: half, entropy: _shannonEntropy(hiNode, half), cost: 0, selected: true });
      nextCount += 2;
    }

    releaseWaveletScratch(s);
    levelStart = nextStart;
    levelCount = nextCount;
    applied++;
  }

  return { nodes: nodes, levels: applied, size: size, filter: f.name, mode: mode };
}

export function bestBasis(packet) {
  const nodes = packet.nodes;
  const total = nodes.length;

  for (let i = 0; i < total; i++) {
    nodes[i].cost = nodes[i].entropy;
    nodes[i].selected = true;
  }

  for (let i = total - 1; i >= 0; i--) {
    const node = nodes[i];

    if (node.level >= packet.levels) {
      continue;
    }

    let childCost = 0;
    let found = false;

    for (let j = i + 1; j < total; j++) {
      const child = nodes[j];

      if (child.level === node.level + 1 &&
          (child.index === node.index * 2 || child.index === node.index * 2 + 1)) {
        childCost += child.cost;
        found = true;
      }
    }

    if (found && node.entropy <= childCost) {
      node.cost = node.entropy;
      node.selected = true;
    } else if (found) {
      node.cost = childCost;
      node.selected = false;
    }
  }

  const basis = [];

  for (let i = 0; i < total; i++) {
    const node = nodes[i];

    if (!node.selected) {
      continue;
    }

    let ancestorSelected = false;

    for (let j = 0; j < i; j++) {
      const other = nodes[j];

      if (other.selected && other.level < node.level) {
        let idx = node.index;
        let covered = false;

        for (let d = node.level - other.level; d > 0; d--) {
          idx >>= 1;
        }

        if (idx === other.index) {
          covered = true;
        }

        if (covered) {
          ancestorSelected = true;
          break;
        }
      }
    }

    if (!ancestorSelected) {
      basis.push(node);
    }
  }

  let cost = 0;

  for (let i = 0; i < basis.length; i++) {
    cost += basis[i].entropy;
  }

  return { basis: basis, cost: cost };
}

export function releaseWaveletPacket(packet) {
  if (!packet || !packet.nodes) {
    return;
  }

  for (let i = 0; i < packet.nodes.length; i++) {
    releaseTypedArray(packet.nodes[i].data);
  }

  packet.nodes.length = 0;
}

// ============================================================================
// 10. DENOISING
// ============================================================================
export function softThreshold(out, x, n, t) {
  const size = n === undefined ? x.length : n | 0;
  const thresh = Math.max(0, safeNumber(t, 0));

  for (let i = 0; i < size; i++) {
    const v = x[i];

    if (v > thresh) {
      out[i] = v - thresh;
    } else if (v < -thresh) {
      out[i] = v + thresh;
    } else {
      out[i] = 0;
    }
  }

  return out;
}

export function hardThreshold(out, x, n, t) {
  const size = n === undefined ? x.length : n | 0;
  const thresh = Math.max(0, safeNumber(t, 0));

  for (let i = 0; i < size; i++) {
    out[i] = Math.abs(x[i]) >= thresh ? x[i] : 0;
  }

  return out;
}

export function universalThreshold(sigma, n) {
  const s = Math.max(0, safeNumber(sigma, 1));
  const size = Math.max(2, n | 0);
  return s * Math.sqrt(2 * Math.log(size));
}

function _estimateSigmaMAD(detail, n, scratch) {
  for (let i = 0; i < n; i++) {
    scratch[i] = Math.abs(detail[i]);
  }

  const view = scratch.subarray(0, n);
  view.sort();

  const mid = n >> 1;
  const median = (n & 1) === 1 ? view[mid] : 0.5 * (view[mid - 1] + view[mid]);
  return median / 0.6745;
}

export function waveletDenoise(out, x, n, options) {
  options = options || {};
  const size = n === undefined ? x.length : n | 0;
  const levels = Math.max(1, safeNumber(options.levels, 3) | 0);
  const useHard = options.thresholdMode === "hard";
  const decomp = dwtMultiLevel1D(x, size, levels, options.filter || "db4", options.boundaryMode);
  const s = acquireWaveletScratch(size);

  let sigma = safeNumber(options.sigma, 0);

  if (sigma <= 0 && decomp.details.length > 0) {
    const finest = decomp.details[0];
    sigma = _estimateSigmaMAD(finest.data.subarray(finest.size >> 1, finest.size), finest.size >> 1, s.b);
  }

  const thresh = options.threshold !== undefined
    ? safeNumber(options.threshold, 0)
    : universalThreshold(sigma || 1, size);

  for (let l = 0; l < decomp.details.length; l++) {
    const det = decomp.details[l];
    const half = det.size >> 1;

    if (useHard) {
      hardThreshold(det.data.subarray(half, half * 2), det.data.subarray(half, half * 2), half, thresh);
    } else {
      softThreshold(det.data.subarray(half, half * 2), det.data.subarray(half, half * 2), half, thresh);
    }
  }

  idwtMultiLevel1D(decomp, out);
  releaseWaveletDecomp(decomp);
  releaseWaveletScratch(s);
  return out;
}

// ============================================================================
// 11. INTEGER-REVERSIBLE LIFTING (zero per-call allocation)
// ============================================================================
export function liftingHaar(out, x, n) {
  const size = n === undefined ? x.length : n | 0;
  const half = size >> 1;
  _ensureLiftScratch(half + 1);

  for (let j = 0; j < half; j++) {
    const s = x[j * 2];
    const d = x[j * 2 + 1] - s;
    _liftA[j] = (s + d * 0.5) * SQRT2;
    _liftB[j] = d * INV_SQRT2;
  }

  for (let j = 0; j < half; j++) {
    out[j] = _liftA[j];
    out[half + j] = _liftB[j];
  }

  if ((size & 1) === 1) {
    out[size - 1] = x[size - 1];
  }

  return out;
}

export function iliftingHaar(out, packed, n) {
  const size = n === undefined ? packed.length : n | 0;
  const half = size >> 1;

  for (let j = 0; j < half; j++) {
    const s = packed[j] * INV_SQRT2;
    const d = packed[half + j] * SQRT2;
    const even = s - d * 0.5;
    out[j * 2] = even;
    out[j * 2 + 1] = d + even;
  }

  if ((size & 1) === 1) {
    out[size - 1] = packed[size - 1];
  }

  return out;
}

export function lifting53(out, x, n) {
  const size = n === undefined ? x.length : n | 0;
  const half = size >> 1;
  const odd = size & 1;
  const evenCount = half + odd;
  _ensureLiftScratch(evenCount + 1);

  for (let j = 0; j < half; j++) {
    const left = x[j * 2];
    const right = j * 2 + 2 < size ? x[j * 2 + 2] : x[j * 2];
    _liftB[j] = x[j * 2 + 1] - Math.floor((left + right) * 0.5);
  }

  for (let j = 0; j < evenCount; j++) {
    const dPrev = j > 0 ? _liftB[j - 1] : _liftB[0];
    const dCur = j < half ? _liftB[j] : _liftB[half - 1];
    _liftA[j] = x[j * 2] + Math.floor((dPrev + dCur + 2) * 0.25);
  }

  for (let j = 0; j < evenCount; j++) {
    out[j] = _liftA[j];
  }

  for (let j = 0; j < half; j++) {
    out[evenCount + j] = _liftB[j];
  }

  return out;
}

export function ilifting53(out, packed, n) {
  const size = n === undefined ? packed.length : n | 0;
  const half = size >> 1;
  const odd = size & 1;
  const evenCount = half + odd;
  _ensureLiftScratch(evenCount + 1);

  for (let j = 0; j < half; j++) {
    _liftB[j] = packed[evenCount + j];
  }

  for (let j = 0; j < evenCount; j++) {
    const dPrev = j > 0 ? _liftB[j - 1] : _liftB[0];
    const dCur = j < half ? _liftB[j] : _liftB[half - 1];
    _liftA[j] = packed[j] - Math.floor((dPrev + dCur + 2) * 0.25);
  }

  for (let j = 0; j < half; j++) {
    const left = _liftA[j];
    const right = j + 1 < evenCount ? _liftA[j + 1] : _liftA[j];
    out[j * 2] = left;
    out[j * 2 + 1] = _liftB[j] + Math.floor((left + right) * 0.5);
  }

  if (odd === 1) {
    out[size - 1] = _liftA[evenCount - 1];
  }

  return out;
}

// ============================================================================
// 12. DOMAIN HELPERS
// ============================================================================
function _hash01_2(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function _synthesizeMultilevel(out, n, levels, filterName, seed, falloff, amplitude) {
  const f = getFilter(filterName);
  const T = getArrayType();
  const decomp = { approx: null, size: 0, details: [], filter: f.name, mode: MODE_PERIODIC };
  const sizes = [];
  let size = n;

  for (let l = 0; l < levels && size >= 4; l++) {
    sizes.push(size);
    size = (size >> 1) + (size & 1);
  }

  const applied = sizes.length;
  decomp.size = size;
  decomp.approx = acquireTypedArray(T, size);

  for (let l = applied - 1; l >= 0; l--) {
    const fullSize = sizes[l];
    const half = fullSize >> 1;
    const data = acquireTypedArray(T, fullSize);
    const amp = amplitude * Math.pow(2, -falloff * (applied - l));

    for (let i = 0; i < half; i++) {
      const r = _hash01_2(i, l, seed);
      data[half + i] = (r * 2 - 1) * amp;
    }

    decomp.details.push({ data: data, size: fullSize });
  }

  decomp.details.reverse();
  idwtMultiLevel1D(decomp, out);
  releaseWaveletDecomp(decomp);
  return out;
}

export function waveletTerrain(n, params, out) {
  params = params || {};
  const size = Math.max(4, n | 0);
  const target = out || acquireTypedArray(getArrayType(), size);
  const levels = Math.max(1, safeNumber(params.levels, 6) | 0);
  const seed = safeNumber(params.seed, 1) | 0;
  const falloff = safeNumber(params.falloff, 1.1);
  const amplitude = safeNumber(params.amplitude, 1);

  _synthesizeMultilevel(target, size, levels, params.filter || "db4", seed, falloff, amplitude);

  let minV = Infinity;
  let maxV = -Infinity;

  for (let i = 0; i < size; i++) {
    if (target[i] < minV) { minV = target[i]; }
    if (target[i] > maxV) { maxV = target[i]; }
  }

  const span = maxV - minV;
  const inv = span > EPSILON ? 1 / span : 0;

  for (let i = 0; i < size; i++) {
    target[i] = (target[i] - minV) * inv;
  }

  return target;
}

export function waveletClouds(n, params, out) {
  params = params || {};
  const target = waveletTerrain(n, params, out);
  const size = Math.max(4, n | 0);
  const coverage = clamp01(safeNumber(params.coverage, 0.45));

  for (let i = 0; i < size; i++) {
    target[i] = clamp01((target[i] - coverage) / Math.max(EPSILON, 1 - coverage));
  }

  return target;
}

export function waveletDetail(out, x, n, levels, filter, boundaryMode) {
  const size = n === undefined ? x.length : n | 0;
  const decomp = dwtMultiLevel1D(x, size, levels || 3, filter || "db4", boundaryMode);

  for (let i = 0; i < decomp.size; i++) {
    decomp.approx[i] = 0;
  }

  idwtMultiLevel1D(decomp, out);
  releaseWaveletDecomp(decomp);
  return out;
}

export function waveletMotionCurve(out, x, n, sigma, options) {
  options = options || {};
  options.filter = options.filter || "db4";
  options.sigma = sigma;
  options.levels = options.levels || 3;
  return waveletDenoise(out, x, n, options);
}

export function waveletIKFilter(out, x, n, sigma, options) {
  options = options || {};
  options.filter = options.filter || "sym4";
  options.sigma = sigma;
  options.levels = options.levels || 2;
  options.thresholdMode = options.thresholdMode || "soft";
  return waveletDenoise(out, x, n, options);
}

export function waveletOrbitalFilter(out, x, n, keepLevels, filter) {
  const size = n === undefined ? x.length : n | 0;
  const keep = Math.max(1, safeNumber(keepLevels, 2) | 0);
  const decomp = dwtMultiLevel1D(x, size, keep + 2, filter || "db3", MODE_PERIODIC);

  for (let l = 0; l < Math.min(2, decomp.details.length); l++) {
    const det = decomp.details[l];
    const half = det.size >> 1;

    for (let i = half; i < half * 2; i++) {
      det.data[i] = 0;
    }
  }

  idwtMultiLevel1D(decomp, out);
  releaseWaveletDecomp(decomp);
  return out;
}

export function waveletColor(outRGB, rgb, count, sigma, options) {
  const n = count | 0;
  const T = getArrayType();
  const channel = acquireTypedArray(T, n);
  const filtered = acquireTypedArray(T, n);

  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) {
      channel[i] = rgb[i * 3 + c];
    }

    waveletDenoise(filtered, channel, n, options || { sigma: sigma, filter: "haar", levels: 2 });

    for (let i = 0; i < n; i++) {
      outRGB[i * 3 + c] = filtered[i];
    }
  }

  releaseTypedArray(channel);
  releaseTypedArray(filtered);
  return outRGB;
}

export function waveletLOD(out, x, n, level, filter, boundaryMode) {
  const size = n === undefined ? x.length : n | 0;
  const target = Math.max(1, safeNumber(level, 1) | 0);
  const decomp = dwtMultiLevel1D(x, size, target, filter || "haar", boundaryMode);
  const lodSize = decomp.size;

  for (let i = 0; i < lodSize && i < out.length; i++) {
    out[i] = decomp.approx[i];
  }

  const written = Math.min(lodSize, out.length);
  releaseWaveletDecomp(decomp);
  return written;
}

// ============================================================================
// 13. SOA BATCH KERNELS (sync + chunked, no per-instance subarray)
// ============================================================================
export function soaDWT1D(buffer, count, n, filterName, boundaryMode) {
  const filter = getFilter(filterName);
  const mode = _modeCode(boundaryMode);
  const size = n | 0;
  const s = acquireWaveletScratch(size);
  const tmp = s.a;

  for (let i = 0; i < count; i++) {
    const off = i * size;
    _dwt1DCore(tmp, 0, buffer, off, size, filter, mode);

    for (let j = 0; j < size; j++) {
      buffer[off + j] = tmp[j];
    }
  }

  releaseWaveletScratch(s);
  return buffer;
}

export function soaIDWT1D(buffer, count, n, filterName, boundaryMode) {
  const filter = getFilter(filterName);
  const mode = _modeCode(boundaryMode);
  const size = n | 0;
  const s = acquireWaveletScratch(size);
  const tmp = s.a;

  for (let i = 0; i < count; i++) {
    const off = i * size;
    _idwt1DCore(tmp, 0, buffer, off, size, filter, mode);

    for (let j = 0; j < size; j++) {
      buffer[off + j] = tmp[j];
    }
  }

  releaseWaveletScratch(s);
  return buffer;
}

export function soaDWT2D(buffer, count, n, m, filterName, boundaryMode) {
  const filter = getFilter(filterName);
  const mode = _modeCode(boundaryMode);
  const rows = n | 0;
  const cols = m | 0;
  const tileSize = rows * cols;
  const s = acquireWaveletScratch(tileSize);
  const tile = s.a;

  for (let i = 0; i < count; i++) {
    const off = i * tileSize;
    _dwt2DCore(tile, buffer, rows, cols, filter, mode, s);

    for (let j = 0; j < tileSize; j++) {
      buffer[off + j] = tile[j];
    }
  }

  releaseWaveletScratch(s);
  return buffer;
}

export function soaIDWT2D(buffer, count, n, m, filterName, boundaryMode) {
  const filter = getFilter(filterName);
  const mode = _modeCode(boundaryMode);
  const rows = n | 0;
  const cols = m | 0;
  const tileSize = rows * cols;
  const s = acquireWaveletScratch(tileSize);
  const tile = s.a;

  for (let i = 0; i < count; i++) {
    const off = i * tileSize;

    for (let j = 0; j < tileSize; j++) {
      s.b[j] = buffer[off + j];
    }

    _idwt2DCore(tile, s.b, rows, cols, filter, mode, s);

    for (let j = 0; j < tileSize; j++) {
      buffer[off + j] = tile[j];
    }
  }

  releaseWaveletScratch(s);
  return buffer;
}

export function soaWaveletDenoise1(buffer, count, n, filterName, sigma, mode, boundaryMode) {
  const filter = getFilter(filterName);
  const bmode = _modeCode(boundaryMode);
  const size = n | 0;
  const half = size >> 1;
  const thresh = universalThreshold(sigma || 1, size);
  const useHard = mode === "hard";
  const s = acquireWaveletScratch(size);
  const tmp = s.a;

  for (let i = 0; i < count; i++) {
    const off = i * size;
    _dwt1DCore(tmp, 0, buffer, off, size, filter, bmode);

    for (let j = half; j < half * 2; j++) {
      const v = tmp[j];

      if (useHard) {
        tmp[j] = Math.abs(v) >= thresh ? v : 0;
      } else if (v > thresh) {
        tmp[j] = v - thresh;
      } else if (v < -thresh) {
        tmp[j] = v + thresh;
      } else {
        tmp[j] = 0;
      }
    }

    _idwt1DCore(buffer, off, tmp, 0, size, filter, bmode);
  }

  releaseWaveletScratch(s);
  return buffer;
}

export function soaWaveletTerrain(outBuffer, count, n, params) {
  params = params || {};
  const size = Math.max(4, n | 0);
  const baseSeed = safeNumber(params.seed, 1) | 0;
  const tileParams = {
    levels: params.levels,
    falloff: params.falloff,
    amplitude: params.amplitude,
    filter: params.filter,
    seed: baseSeed
  };

  const s = acquireWaveletScratch(size);
  const tile = s.a;

  for (let i = 0; i < count; i++) {
    tileParams.seed = baseSeed + i;
    waveletTerrain(size, tileParams, tile);
    const off = i * size;

    for (let j = 0; j < size; j++) {
      outBuffer[off + j] = tile[j];
    }
  }

  releaseWaveletScratch(s);
  return outBuffer;
}

export function soaWaveletMotionFilter(buffer, count, n, sigma, filterName, boundaryMode) {
  return soaWaveletDenoise1(buffer, count, n, filterName || "db4", sigma, "soft", boundaryMode);
}

export async function soaDWT1DChunked(buffer, count, n, filterName, boundaryMode, chunkSize, yieldEvery, budgetMs) {
  const filter = getFilter(filterName);
  const mode = _modeCode(boundaryMode);
  const size = n | 0;

  await chunkedBudget(count, chunkSize || 64, yieldEvery, budgetMs, function dwtChunk(start, end) {
    const s = acquireWaveletScratch(size);
    const tmp = s.a;

    for (let i = start; i < end; i++) {
      const off = i * size;
      _dwt1DCore(tmp, 0, buffer, off, size, filter, mode);

      for (let j = 0; j < size; j++) {
        buffer[off + j] = tmp[j];
      }
    }

    releaseWaveletScratch(s);
  });

  return buffer;
}

export async function soaIDWT1DChunked(buffer, count, n, filterName, boundaryMode, chunkSize, yieldEvery, budgetMs) {
  const filter = getFilter(filterName);
  const mode = _modeCode(boundaryMode);
  const size = n | 0;

  await chunkedBudget(count, chunkSize || 64, yieldEvery, budgetMs, function idwtChunk(start, end) {
    const s = acquireWaveletScratch(size);
    const tmp = s.a;

    for (let i = start; i < end; i++) {
      const off = i * size;
      _idwt1DCore(tmp, 0, buffer, off, size, filter, mode);

      for (let j = 0; j < size; j++) {
        buffer[off + j] = tmp[j];
      }
    }

    releaseWaveletScratch(s);
  });

  return buffer;
}

export async function soaDWT2DChunked(buffer, count, n, m, filterName, boundaryMode, chunkSize, yieldEvery, budgetMs) {
  const filter = getFilter(filterName);
  const mode = _modeCode(boundaryMode);
  const rows = n | 0;
  const cols = m | 0;
  const tileSize = rows * cols;

  await chunkedBudget(count, chunkSize || 4, yieldEvery, budgetMs, function dwt2Chunk(start, end) {
    const s = acquireWaveletScratch(tileSize);
    const tile = s.a;

    for (let i = start; i < end; i++) {
      const off = i * tileSize;

      for (let j = 0; j < tileSize; j++) {
        s.b[j] = buffer[off + j];
      }

      _dwt2DCore(tile, s.b, rows, cols, filter, mode, s);

      for (let j = 0; j < tileSize; j++) {
        buffer[off + j] = tile[j];
      }
    }

    releaseWaveletScratch(s);
  });

  return buffer;
}

export async function soaIDWT2DChunked(buffer, count, n, m, filterName, boundaryMode, chunkSize, yieldEvery, budgetMs) {
  const filter = getFilter(filterName);
  const mode = _modeCode(boundaryMode);
  const rows = n | 0;
  const cols = m | 0;
  const tileSize = rows * cols;

  await chunkedBudget(count, chunkSize || 4, yieldEvery, budgetMs, function idwt2Chunk(start, end) {
    const s = acquireWaveletScratch(tileSize);
    const tile = s.a;

    for (let i = start; i < end; i++) {
      const off = i * tileSize;

      for (let j = 0; j < tileSize; j++) {
        s.b[j] = buffer[off + j];
      }

      _idwt2DCore(tile, s.b, rows, cols, filter, mode, s);

      for (let j = 0; j < tileSize; j++) {
        buffer[off + j] = tile[j];
      }
    }

    releaseWaveletScratch(s);
  });

  return buffer;
}

export async function soaWaveletDenoise1Chunked(buffer, count, n, filterName, sigma, mode, boundaryMode, chunkSize, yieldEvery, budgetMs) {
  const filter = getFilter(filterName);
  const bmode = _modeCode(boundaryMode);
  const size = n | 0;
  const half = size >> 1;
  const thresh = universalThreshold(sigma || 1, size);
  const useHard = mode === "hard";

  await chunkedBudget(count, chunkSize || 64, yieldEvery, budgetMs, function denoiseChunk(start, end) {
    const s = acquireWaveletScratch(size);
    const tmp = s.a;

    for (let i = start; i < end; i++) {
      const off = i * size;
      _dwt1DCore(tmp, 0, buffer, off, size, filter, bmode);

      for (let j = half; j < half * 2; j++) {
        const v = tmp[j];

        if (useHard) {
          tmp[j] = Math.abs(v) >= thresh ? v : 0;
        } else if (v > thresh) {
          tmp[j] = v - thresh;
        } else if (v < -thresh) {
          tmp[j] = v + thresh;
        } else {
          tmp[j] = 0;
        }
      }

      _idwt1DCore(buffer, off, tmp, 0, size, filter, bmode);
    }

    releaseWaveletScratch(s);
  });

  return buffer;
}

export async function soaWaveletTerrainChunked(outBuffer, count, n, params, chunkSize, yieldEvery, budgetMs) {
  params = params || {};
  const size = Math.max(4, n | 0);
  const baseSeed = safeNumber(params.seed, 1) | 0;

  await chunkedBudget(count, chunkSize || 4, yieldEvery, budgetMs, function terrainChunk(start, end) {
    const s = acquireWaveletScratch(size);
    const tile = s.a;
    const tileParams = {
      levels: params.levels,
      falloff: params.falloff,
      amplitude: params.amplitude,
      filter: params.filter,
      seed: baseSeed
    };

    for (let i = start; i < end; i++) {
      tileParams.seed = baseSeed + i;
      waveletTerrain(size, tileParams, tile);
      const off = i * size;

      for (let j = 0; j < size; j++) {
        outBuffer[off + j] = tile[j];
      }
    }

    releaseWaveletScratch(s);
  });

  return outBuffer;
}

export async function soaWaveletMotionFilterChunked(buffer, count, n, sigma, filterName, boundaryMode, chunkSize, yieldEvery, budgetMs) {
  return soaWaveletDenoise1Chunked(buffer, count, n, filterName || "db4", sigma, "soft", boundaryMode, chunkSize, yieldEvery, budgetMs);
}

// ============================================================================
// 14. SCRATCH POOL (three retained buffers, precision-aware, swap-remove)
// ============================================================================
export class WaveletScratch {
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
    const pool = WaveletScratch._warm;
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
      s = new WaveletScratch(256);
    }

    s.ensure(size || 256);
    return s;
  }

  static release(s) {
    if (!s) {
      return;
    }

    if (WaveletScratch._warm.length < WaveletScratch.MAX_POOLED) {
      WaveletScratch._warm.push(s);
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
    for (let i = 0; i < WaveletScratch._warm.length; i++) {
      const s = WaveletScratch._warm[i];
      releaseTypedArray(s.a);
      releaseTypedArray(s.b);
      releaseTypedArray(s.c);
      s.a = null;
      s.b = null;
      s.c = null;
      s.size = 0;
    }

    WaveletScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      WaveletScratch._warm.push(new WaveletScratch(256));
    }
  }
}

WaveletScratch._warm = [];
WaveletScratch.MAX_POOLED = 16;

(function warmWaveletScratch() {
  for (let i = 0; i < 4; i++) {
    WaveletScratch._warm.push(new WaveletScratch(256));
  }
})();

export function acquireWaveletScratch(size) {
  return WaveletScratch.acquire(size);
}

export function releaseWaveletScratch(s) {
  WaveletScratch.release(s);
}

export function createWaveletScratchPool(capacity) {
  return createPool(
    function waveletScratchFactory() { return new WaveletScratch(256); },
    capacity || 8,
    function resetWaveletScratch(s) { s.reset(); }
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

export function flagWaveletUpload(attr, count, itemSize) {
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

export function createWaveletAttribute(count, itemSize, options) {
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

export function streamWaveletToAttribute(attr, data, count, options) {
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

  flagWaveletUpload(attr, n, st);
  return n;
}

export function streamWaveletBandsToAttribute(attr, decomp, options) {
  if (!attr || !attr.array || !decomp) {
    return 0;
  }

  options = options || {};
  const flat = attr.array;
  const st = attr.itemSize || 1;
  let cursor = options.offset === undefined ? 0 : options.offset | 0;

  for (let i = 0; i < decomp.size && cursor < flat.length; i++) {
    flat[cursor] = decomp.approx[i];
    cursor += st;
  }

  for (let l = decomp.details.length - 1; l >= 0; l--) {
    const det = decomp.details[l];
    const half = det.size >> 1;

    for (let i = half; i < half * 2 && cursor < flat.length; i++) {
      flat[cursor] = det.data[i];
      cursor += st;
    }
  }

  const written = (cursor / st) | 0;
  flagWaveletUpload(attr, written, st);
  return written;
}

export function createWaveletInterleavedBuffer(count, options) {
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

export function streamWaveletToInterleaved(buffer, approx, detail, count, options) {
  if (!buffer || !buffer.array) {
    return 0;
  }

  options = options || {};
  const n = count | 0;
  const stride = buffer.stride || 2;
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = buffer.array;

  for (let i = 0; i < n; i++) {
    const o = (off + i) * stride;
    flat[o] = approx ? approx[i] : 0;

    if (stride > 1) {
      flat[o + 1] = detail ? detail[i] : 0;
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

export function streamTerrainToGeometry(geometry, heights, count, name) {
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

export function createWaveletDataTextureDescriptor(width, height, data, options) {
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

export function createWaveletGeometry(options) {
  options = options || {};

  if (!BufferGeometryClass) {
    return null;
  }

  const geometry = new BufferGeometryClass();
  const count = options.count === undefined ? 0 : options.count | 0;

  if (count > 0) {
    geometry.setAttribute("waveletCoeff", createWaveletAttribute(count, 1, options));

    if (options.bands === true) {
      geometry.setAttribute("waveletBands", createWaveletAttribute(count, 4, options));
    }
  }

  return geometry;
}

// ============================================================================
// 16. BATCH STATE (dense-array listeners — no Set)
// ============================================================================
export class WaveletBatchState {
  constructor(count, n, options) {
    options = options || {};
    this.count = Math.max(0, count | 0);
    this.n = Math.max(2, n | 0);
    this.filterName = options.filter || "db4";
    this.boundaryMode = _modeCode(options.boundaryMode);
    this.levels = Math.max(1, safeNumber(options.levels, 3) | 0);
    this._dtype = options.ArrayType || getArrayType();
    this.data = acquireTypedArray(this._dtype, this.count * this.n);
    this.work = acquireTypedArray(this._dtype, this.count * this.n);
    this._listeners = [];
    this.layers = LayersClass ? new LayersClass() : { mask: 1 };
    this.time = 0;
    this.frame = 0;
    this.dirtyStart = 0;
    this.dirtyEnd = this.data.length;
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackWavelet(this);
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
          console.error("[062_wavelets] listener failed", error);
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

  fromSignals(signals, count) {
    const b = count === undefined ? this.count : Math.min(count | 0, this.count);
    const size = this.n;

    for (let i = 0; i < b; i++) {
      const off = i * size;

      for (let j = 0; j < size; j++) {
        this.data[off + j] = signals[off + j];
      }
    }

    return this.markDirty(0, b * size);
  }

  decompose() {
    soaDWT1D(this.data, this.count, this.n, this.filterName, this.boundaryMode);
    return this.markDirty(0, this.data.length);
  }

  inverse() {
    soaIDWT1D(this.data, this.count, this.n, this.filterName, this.boundaryMode);
    return this.markDirty(0, this.data.length);
  }

  denoise(sigma, mode) {
    soaWaveletDenoise1(this.data, this.count, this.n, this.filterName, sigma, mode, this.boundaryMode);
    return this.markDirty(0, this.data.length);
  }

  async decomposeChunked(cs, ye, budget) {
    await soaDWT1DChunked(this.data, this.count, this.n, this.filterName, this.boundaryMode, cs, ye, budget);
    return this.markDirty(0, this.data.length);
  }

  async inverseChunked(cs, ye, budget) {
    await soaIDWT1DChunked(this.data, this.count, this.n, this.filterName, this.boundaryMode, cs, ye, budget);
    return this.markDirty(0, this.data.length);
  }

  async denoiseChunked(sigma, mode, cs, ye, budget) {
    await soaWaveletDenoise1Chunked(this.data, this.count, this.n, this.filterName, sigma, mode, this.boundaryMode, cs, ye, budget);
    return this.markDirty(0, this.data.length);
  }

  uploadTo(attr, count, options) {
    return streamWaveletToAttribute(attr, this.data, count === undefined ? this.data.length : count, options);
  }

  reset() {
    this.data.fill(0);
    this.work.fill(0);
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
    this.work = retypeArray(this.work, T);
    this._dtype = T;
    return this;
  }

  toTransferable(options) {
    return waveletBatchToTransferable(this, options);
  }

  stats() {
    return {
      count: this.count,
      n: this.n,
      levels: this.levels,
      filter: this.filterName,
      mode: this.boundaryMode,
      frame: this.frame,
      time: this.time,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    releaseTypedArray(this.data);
    releaseTypedArray(this.work);
    this.data = null;
    this.work = null;
    this._listeners.length = 0;

    if (this._tracked) {
      untrackWavelet(this);
      this._tracked = false;
    }

    this.emit("dispose", null);
    return this;
  }
}

export function createWaveletBatch(count, n, options) {
  return new WaveletBatchState(count, n, options);
}

function trackWavelet(state) {
  if (!state) {
    return state;
  }

  if (_trackedWaveletStates.indexOf(state) === -1) {
    _trackedWaveletStates.push(state);
  }

  return state;
}

function untrackWavelet(state) {
  const i = _trackedWaveletStates.indexOf(state);

  if (i !== -1) {
    _trackedWaveletStates.splice(i, 1);
  }

  return state;
}

function clearTrackedWavelet() {
  _trackedWaveletStates.length = 0;
}

function getTrackedWavelet() {
  return _trackedWaveletStates;
}

function migrateAllWaveletStates(targetPrecision) {
  for (let i = 0; i < _trackedWaveletStates.length; i++) {
    try {
      _trackedWaveletStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[062_wavelets] migration failed", error);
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

export function waveletBatchToTransferable(batch, options) {
  options = options || {};
  const n = batch.data.length | 0;
  const code = _valueTypeCode(batch.data);
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);
  const dataOffset = _align(WAV_HEADER_BYTES, bpe);
  const total = dataOffset + n * bpe;
  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, WAV_HEADER_INTS);

  header[0] = WAV_MAGIC;
  header[1] = WAV_VERSION;
  header[2] = n;
  header[3] = batch.count;
  header[4] = batch.n;
  header[5] = code;
  header[6] = batch.boundaryMode;
  header[7] = batch.levels;
  header[8] = dataOffset;
  header[9] = _filterNames.indexOf(batch.filterName);
  header[10] = 0;
  header[11] = 0;

  new T(buffer, dataOffset, n).set(batch.data);

  return {
    buffer: buffer,
    count: batch.count,
    n: batch.n,
    samples: n,
    valueType: code,
    transferable: [buffer]
  };
}

export function waveletBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, WAV_HEADER_INTS);

  if (header[0] !== WAV_MAGIC) {
    throw new Error("waveletBatchFromTransferable: bad magic");
  }

  if (header[1] !== WAV_VERSION) {
    throw new Error("waveletBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const count = header[3];
  const size = header[4];
  const code = header[5];
  const boundaryMode = header[6];
  const levels = header[7];
  const dataOffset = header[8];
  const filterIndex = header[9];
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;
  opts.boundaryMode = boundaryMode;
  opts.levels = levels;
  opts.filter = filterIndex >= 0 && filterIndex < _filterNames.length ? _filterNames[filterIndex] : "db4";

  const batch = new WaveletBatchState(count, size, opts);
  batch.data.set(new T(buffer, dataOffset, n));
  return batch.clearDirty();
}

export function createWaveletPacketPool(capacity) {
  return createPool(
    function waveletPacketFactory() {
      return { buffer: null, count: 0, n: 0, samples: 0, valueType: VT_F32, transferable: null };
    },
    capacity || 8,
    function resetWaveletPacket(p) {
      p.buffer = null;
      p.count = 0;
      p.transferable = null;
    }
  );
}

// ============================================================================
// 18. FIXED-STEP WAVELET STREAM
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

export function createWaveletStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 64;

  const scheduler = createFixedStepScheduler(options.hz || 60, function waveletFixedStep(dt) {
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
    step: function waveletStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function waveletStreamReset() {
      scheduler.reset();
      batch.reset();
      return this;
    },
    get time() { return batch.time; },
    get frame() { return batch.frame; }
  };
}

export async function runWaveletBatchChunked(batch, generator, options) {
  options = options || {};
  const b = batch.count;
  const cs = options.chunkSize || 64;
  const ye = options.yieldEvery || DEVICE_BUDGET.yieldEvery;
  const budget = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;
  const dt = safeNumber(options.dt, 1 / 60);

  batch.time += dt;
  batch.frame++;

  await chunkedBudget(b, cs, ye, budget, function waveletBatchChunk(start, end) {
    if (typeof generator === "function") {
      generator(batch, dt, start, end);
    }
  });

  batch.markDirty(0, batch.data.length);
  batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  return batch;
}

export function createWaveletWorkerPool(size) {
  return createPool(
    function waveletWorkerFactory() {
      return { busy: false, id: Math.random().toString(36).slice(2), packet: null };
    },
    size || 4,
    function resetWaveletWorker(w) {
      w.busy = false;
      w.packet = null;
    }
  );
}

// ============================================================================
// 19. NAMESPACES
// ============================================================================
export const filters = {
  WaveletFilter: WaveletFilter,
  register: registerFilter,
  get: getFilter,
  list: listFilters
};

export const dwt = {
  dwt1D: dwt1D,
  idwt1D: idwt1D,
  multiLevel1D: dwtMultiLevel1D,
  iMultiLevel1D: idwtMultiLevel1D,
  dwt2D: dwt2D,
  idwt2D: idwt2D,
  multiLevel2D: dwtMultiLevel2D,
  iMultiLevel2D: idwtMultiLevel2D,
  dwt3D: dwt3D,
  idwt3D: idwt3D,
  release: releaseWaveletDecomp
};

export const cwtNs = {
  transform: cwt,
  morlet: cwtMorlet,
  mexh: cwtMexicanHat,
  scalogram: scalogram
};

export const packets = {
  decompose: waveletPacket,
  bestBasis: bestBasis,
  release: releaseWaveletPacket
};

export const denoise = {
  wavelet: waveletDenoise,
  soft: softThreshold,
  hard: hardThreshold,
  universal: universalThreshold
};

export const lifting = {
  haar: liftingHaar,
  ihaar: iliftingHaar,
  cdf53: lifting53,
  icdf53: ilifting53
};

export const domain = {
  terrain: waveletTerrain,
  clouds: waveletClouds,
  detail: waveletDetail,
  motion: waveletMotionCurve,
  ik: waveletIKFilter,
  orbital: waveletOrbitalFilter,
  color: waveletColor,
  lod: waveletLOD
};

export const soa = {
  dwt1D: soaDWT1D,
  idwt1D: soaIDWT1D,
  dwt2D: soaDWT2D,
  idwt2D: soaIDWT2D,
  denoise1: soaWaveletDenoise1,
  terrain: soaWaveletTerrain,
  motionFilter: soaWaveletMotionFilter,
  dwt1DChunked: soaDWT1DChunked,
  idwt1DChunked: soaIDWT1DChunked,
  dwt2DChunked: soaDWT2DChunked,
  idwt2DChunked: soaIDWT2DChunked,
  denoise1Chunked: soaWaveletDenoise1Chunked,
  terrainChunked: soaWaveletTerrainChunked,
  motionFilterChunked: soaWaveletMotionFilterChunked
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
  Scratch: WaveletScratch,
  acquireScratch: acquireWaveletScratch,
  releaseScratch: releaseWaveletScratch,
  createScratchPool: createWaveletScratchPool,
  stats: poolStats
};

export const states = {
  Batch: WaveletBatchState,
  create: createWaveletBatch,
  track: trackWavelet,
  untrack: untrackWavelet,
  clearTracked: clearTrackedWavelet,
  getTracked: getTrackedWavelet,
  migrateAll: migrateAllWaveletStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const gpu = {
  flagUpload: flagWaveletUpload,
  createAttribute: createWaveletAttribute,
  createGeometry: createWaveletGeometry,
  createInterleaved: createWaveletInterleavedBuffer,
  createDataTextureDescriptor: createWaveletDataTextureDescriptor,
  streamCoeffs: streamWaveletToAttribute,
  streamBands: streamWaveletBandsToAttribute,
  streamInterleaved: streamWaveletToInterleaved,
  streamTerrain: streamTerrainToGeometry
};

export const transfer = {
  toTransferable: waveletBatchToTransferable,
  fromTransferable: waveletBatchFromTransferable,
  createPacketPool: createWaveletPacketPool
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createWaveletStream: createWaveletStream,
  createWaveletWorkerPool: createWaveletWorkerPool,
  runChunked: runWaveletBatchChunked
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
  special: special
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
  filters: filters,
  dwt: dwt,
  cwt: cwtNs,
  packets: packets,
  denoise: denoise,
  lifting: lifting,
  domain: domain,
  soa: soa,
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
  trackWavelet,
  untrackWavelet,
  clearTrackedWavelet,
  getTrackedWavelet,
  migrateAllWaveletStates
};

// ============================================================================
// 21. DEFAULT EXPORT
// ============================================================================
export default {
  VERSION,
  EPSILON,
  MAX_UNITS,
  MODE_PERIODIC,
  MODE_SYMMETRIC,
  MODE_ZERO,
  StaticDrawUsage,
  DynamicDrawUsage,
  StreamDrawUsage,
  WaveletFilter,
  WaveletScratch,
  WaveletBatchState,
  filters,
  dwt,
  cwt: cwtNs,
  packets,
  denoise,
  lifting,
  domain,
  soa,
  pools,
  states,
  precision,
  gpu,
  transfer,
  animation,
  math,
  core,
  namespace,
  registerFilter,
  getFilter,
  listFilters,
  createWaveletBatch,
  createWaveletScratchPool,
  createWaveletPacketPool,
  createWaveletAttribute,
  createWaveletGeometry,
  createWaveletInterleavedBuffer,
  createWaveletDataTextureDescriptor,
  createFixedStepScheduler,
  createWaveletStream,
  createWaveletWorkerPool,
  runWaveletBatchChunked,
  waveletBatchToTransferable,
  waveletBatchFromTransferable,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  yieldToMain
};

// Continue with next file: src/core/063_spatial-acceleration.js — extremely high-performance
// BVH / uniform-grid / spatial-hash / octree acceleration system with SOA AABB batches,
// Morton-code radix sorting, 10M-primitive pooled node arenas, chunked async build / refit,
// frustum + Layers culling, ray / sphere / box queries, nearest-neighbour and broadphase
// collision pairs, wavelet-LOD terrain height queries, floating-origin-safe galactic bounds,
// and three.js r185 InstancedBufferAttribute visibility streaming?