// file number : 066
// full path name : src/core/066_hash-functions.js
// description : Complete hash-function system (native ESM) — 32-bit integer hashes
//               (Wang, Murmur3 finalizer, xxHash32 with seed + full byte-stream
//               xxHash32, FNV-1a, Jenkins one-at-a-time, SipHash-lite), string hashes
//               (djb2, sdbm, FNV-1a string, Java string), seeded PRNG classes
//               (Mulberry32, SplitMix32, XorShift32, SFC32, full 64-bit PCG32 with
//               XSH-RR output), spatial integer hashes (2D / 3D / 4D), continuous
//               float hashes ([0,1) and [-1,1)), Perlin-style gradient hashes for
//               noise, Morton / Z-order encode + decode (2D / 3D / 4D), hash-combine
//               primitives, a zero-allocation StreamingHasher for composite object
//               IDs (shared module DataView), a 64-bit-style composite hash (hi/lo
//               pair) with an exact 53-bit float conversion, spatial bucket helpers
//               (hashBucketIndex, microSpatialCollectBucket), domain helpers
//               (terrain variation, tile seed, scatter density, motion phase, IK
//               jitter, HDR colour, orbital seed, grid slot, value noise), a complete
//               SOA batch layer for 1M..10M units with chunked non-blocking variants
//               for every kernel, a byte-budgeted 10M-unit zero-GC pool system
//               (typed arrays, scratch with buffer-preserving release, update ranges,
//               packets), live Float16 / Float32 / Float64 precision migration while
//               primary hashes stay in 32-bit integer arithmetic (Math.imul, >>> 0),
//               dirty-range three.js r185 BufferAttribute / InstancedBufferAttribute /
//               InterleavedBuffer / DataTexture streaming, BufferGeometry baking,
//               EventDispatcher / Layers / Timer core integration with dense-array
//               listeners, zero-copy transferable worker packets, and deterministic
//               fixed-step hash streams. Every split identifier and corrupted
//               operator of the previous revision is repaired (`> > >`, `& &`,
//               trailing-space string keys), `require` / `exports.X` are replaced by
//               hoisting ESM declarations, ES2022 static blocks and private static
//               fields are removed so older Android WebViews parse the file,
//               `StreamingHasher.writeFloat` uses one shared DataView instead of
//               allocating per call, `hash64ToFloat` splits into two scaled terms
//               instead of overflowing `hi * 2^32`, `soaJitterPositions` passes three
//               coordinates to `hash3i`, `soaColorHDR` writes into the caller buffer
//               instead of allocating an array literal per instance, `HashScratch`
//               uses a fixed-capacity swap-remove warm pool, the scratch pool is a
//               real class-backed pool with a shared hoisted `ensure`, and
//               `HashBatchState` uses a dense listener array instead of a Set. No
//               strict-mode directive, no CommonJS, no Vite, no Vue, no client
//               bundler, no static-server requirement, no CDN request.
// best for : 3d graphics — deterministic procedural placement of 1M..10M instances,
//            terrain / tile variation seeds, scatter density fields, motion phase
//            offsets, IK jitter, HDR colour variation, orbital seeding, Morton-coded
//            spatial buckets and micro-spatial culling, value / gradient noise
//            lattices, composite object IDs, GPU-friendly hash attributes and
//            DataTextures, and Android 64-bit real-time hashing without freezing the
//            main thread.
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
import * as statistics from "./core/063_statistics.js";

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
const TWO_PI = Math.PI * 2;
const INV_2_32 = 1 / 4294967296;
const INV_2_53 = 1 / 9007199254740992;
const TWO_26 = 67108864;
const EPSILON = 1e-12;

const FNV_OFFSET32 = 0x811c9dc5 | 0;
const FNV_PRIME32 = 0x01000193 | 0;

const XX_PRIME1 = 0x9e3779b1 | 0;
const XX_PRIME2 = 0x85ebca77 | 0;
const XX_PRIME3 = 0xc2b2ae3d | 0;
const XX_PRIME4 = 0x27d4eb2f | 0;
const XX_PRIME5 = 0x165667b1 | 0;

const MURMUR_C1 = 0x85ebca6b | 0;
const MURMUR_C2 = 0xc2b2ae35 | 0;
const WANG_C = 0x27d4eb2d | 0;
const GOLDEN32 = 0x9e3779b9 | 0;

const MAX_UNITS = 10000000;
const CHUNK_SIZE = 65536;
const HEAVY_CHUNK_SIZE = 8192;
const CHUNK_YIELD_EVERY = 8;
const BUDGET_MS = 6;

const HASH_MAGIC = 0x48415348; // "HASH"
const HASH_VERSION = 1;
const HASH_HEADER_INTS = 12;
const HASH_HEADER_BYTES = HASH_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const StaticDrawUsage = 35044;
export const DynamicDrawUsage = 35048;
export const StreamDrawUsage = 35040;

const _colorTmp = new Float64Array(4);
const _hash64Tmp = new Float64Array(2);
const _gradTmp = new Float64Array(3);
const _mortonTmp = new Uint32Array(4);

// Shared DataView for StreamingHasher.writeFloat (no per-call allocation).
const _hasherBuf = new ArrayBuffer(8);
const _hasherDV = new DataView(_hasherBuf);

// Perlin 12-edge gradient lattice (init-time only).
const GRAD3 = new Int8Array([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0,
  1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
  0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1
]);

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

function _rotl32(x, r) {
  return ((x << r) | (x >>> (32 - r))) >>> 0;
}

function _rotr32(x, r) {
  return ((x >>> r) | (x << (32 - r))) >>> 0;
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
    heavyChunkSize: low ? 2048 : HEAVY_CHUNK_SIZE,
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
const _trackedHashStates = [];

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
      console.error("[066_hash-functions] precision listener failed", error);
    }
  }

  migrateAllHashStates(precision);
  HashScratch.resetWarmPool();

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
    scratch: HashScratch._warm.length,
    ranges: _rangePool.length
  };
}

// ============================================================================
// 4. 32-BIT INTEGER HASHES
// ============================================================================
export function hashWang(key) {
  let h = key | 0;
  h = (h ^ 61) ^ (h >>> 16);
  h = (h + (h << 3)) | 0;
  h = h ^ (h >>> 4);
  h = Math.imul(h, WANG_C);
  h = h ^ (h >>> 15);
  return h >>> 0;
}

export function hashMurmur3(key) {
  let h = key | 0;
  h ^= h >>> 16;
  h = Math.imul(h, MURMUR_C1);
  h ^= h >>> 13;
  h = Math.imul(h, MURMUR_C2);
  h ^= h >>> 16;
  return h >>> 0;
}

export function hashXX32(x, seed) {
  let h = ((seed === undefined ? 0 : seed | 0) + XX_PRIME5 + 4) | 0;
  h = (h + Math.imul(x | 0, XX_PRIME3)) | 0;
  h = Math.imul(_rotl32(h, 17), XX_PRIME4);
  h ^= h >>> 15;
  h = Math.imul(h, XX_PRIME2);
  h ^= h >>> 13;
  h = Math.imul(h, XX_PRIME3);
  h ^= h >>> 16;
  return h >>> 0;
}

export function hashXX32Bytes(bytes, n, seed) {
  const len = n === undefined ? bytes.length : n | 0;
  const s = seed === undefined ? 0 : seed | 0;
  let h = 0;
  let i = 0;

  if (len >= 16) {
    let v1 = (s + XX_PRIME1 + XX_PRIME2) | 0;
    let v2 = (s + XX_PRIME2) | 0;
    let v3 = s | 0;
    let v4 = (s - XX_PRIME1) | 0;

    while (i + 16 <= len) {
      const l1 = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) | 0;
      const l2 = (bytes[i + 4] | (bytes[i + 5] << 8) | (bytes[i + 6] << 16) | (bytes[i + 7] << 24)) | 0;
      const l3 = (bytes[i + 8] | (bytes[i + 9] << 8) | (bytes[i + 10] << 16) | (bytes[i + 11] << 24)) | 0;
      const l4 = (bytes[i + 12] | (bytes[i + 13] << 8) | (bytes[i + 14] << 16) | (bytes[i + 15] << 24)) | 0;

      v1 = Math.imul(_rotl32((v1 + Math.imul(l1, XX_PRIME2)) | 0, 13), XX_PRIME1);
      v2 = Math.imul(_rotl32((v2 + Math.imul(l2, XX_PRIME2)) | 0, 13), XX_PRIME1);
      v3 = Math.imul(_rotl32((v3 + Math.imul(l3, XX_PRIME2)) | 0, 13), XX_PRIME1);
      v4 = Math.imul(_rotl32((v4 + Math.imul(l4, XX_PRIME2)) | 0, 13), XX_PRIME1);
      i += 16;
    }

    h = (_rotl32(v1, 1) + _rotl32(v2, 7) + _rotl32(v3, 12) + _rotl32(v4, 18)) | 0;
  } else {
    h = (s + XX_PRIME5) | 0;
  }

  h = (h + len) | 0;

  while (i + 4 <= len) {
    const lane = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) | 0;
    h = Math.imul(_rotl32((h + Math.imul(lane, XX_PRIME3)) | 0, 17), XX_PRIME4);
    i += 4;
  }

  while (i < len) {
    h = Math.imul(_rotl32((h + Math.imul(bytes[i] & 0xff, XX_PRIME5)) | 0, 11), XX_PRIME1);
    i++;
  }

  h ^= h >>> 15;
  h = Math.imul(h, XX_PRIME2);
  h ^= h >>> 13;
  h = Math.imul(h, XX_PRIME3);
  h ^= h >>> 16;

  return h >>> 0;
}

export function hashFNV1a(x) {
  const v = x | 0;
  let h = FNV_OFFSET32;
  h = Math.imul(h ^ (v & 0xff), FNV_PRIME32);
  h = Math.imul(h ^ ((v >>> 8) & 0xff), FNV_PRIME32);
  h = Math.imul(h ^ ((v >>> 16) & 0xff), FNV_PRIME32);
  h = Math.imul(h ^ ((v >>> 24) & 0xff), FNV_PRIME32);
  return h >>> 0;
}

export function hashJenkins(x) {
  const v = x | 0;
  let h = 0;

  for (let i = 0; i < 4; i++) {
    h = (h + ((v >>> (i * 8)) & 0xff)) | 0;
    h = (h + (h << 10)) | 0;
    h ^= h >>> 6;
  }

  h = (h + (h << 3)) | 0;
  h ^= h >>> 11;
  h = (h + (h << 15)) | 0;
  return h >>> 0;
}

export function hashSipLite(x, y, k0, k1) {
  const key0 = k0 === undefined ? 0x07060504 : k0 | 0;
  const key1 = k1 === undefined ? 0x0f0e0d0c : k1 | 0;

  let v0 = (key0 ^ 0x736f6d65) | 0;
  let v1 = (key1 ^ 0x646f7261) | 0;
  let v2 = (key0 ^ 0x6c796765) | 0;
  let v3 = ((x | 0) ^ 0x74656462) | 0;

  v3 ^= (y | 0);

  for (let r = 0; r < 2; r++) {
    v0 = (v0 + v1) | 0;
    v1 = _rotl32(v1, 5);
    v1 ^= v0;
    v0 = _rotl32(v0, 16);
    v2 = (v2 + v3) | 0;
    v3 = _rotl32(v3, 8);
    v3 ^= v2;
    v0 = (v0 + v3) | 0;
    v3 = _rotl32(v3, 7);
    v3 ^= v0;
    v2 = (v2 + v1) | 0;
    v1 = _rotl32(v1, 13);
    v1 ^= v2;
    v2 = _rotl32(v2, 16);
  }

  v0 ^= (y | 0);
  v2 ^= 0xff;

  for (let r = 0; r < 4; r++) {
    v0 = (v0 + v1) | 0;
    v1 = _rotl32(v1, 5);
    v1 ^= v0;
    v0 = _rotl32(v0, 16);
    v2 = (v2 + v3) | 0;
    v3 = _rotl32(v3, 8);
    v3 ^= v2;
    v0 = (v0 + v3) | 0;
    v3 = _rotl32(v3, 7);
    v3 ^= v0;
    v2 = (v2 + v1) | 0;
    v1 = _rotl32(v1, 13);
    v1 ^= v2;
    v2 = _rotl32(v2, 16);
  }

  return ((v0 ^ v1) ^ (v2 ^ v3)) >>> 0;
}

// ============================================================================
// 5. STRING HASHES
// ============================================================================
export function hashDJB2(str) {
  const s = String(str);
  let h = 5381;

  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }

  return h >>> 0;
}

export function hashSDBM(str) {
  const s = String(str);
  let h = 0;

  for (let i = 0; i < s.length; i++) {
    h = (s.charCodeAt(i) + (h << 6) + (h << 16) - h) | 0;
  }

  return h >>> 0;
}

export function hashFNV1aString(str) {
  const s = String(str);
  let h = FNV_OFFSET32;

  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h = Math.imul(h ^ (c & 0xff), FNV_PRIME32);
    h = Math.imul(h ^ ((c >>> 8) & 0xff), FNV_PRIME32);
  }

  return h >>> 0;
}

export function hashJavaString(str) {
  const s = String(str);
  let h = 0;

  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  }

  return h >>> 0;
}

// ============================================================================
// 6. SEEDED PRNG CLASSES (zero per-call allocation)
// ============================================================================
export class Mulberry32 {
  constructor(seed) {
    this.state = 0;
    this.reset(seed);
  }

  reset(seed) {
    this.state = (safeNumber(seed, 1) >>> 0) || 1;
    return this;
  }

  nextUint32() {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  }

  next() {
    return this.nextUint32() * INV_2_32;
  }

  nextFloat() {
    return this.next();
  }

  nextInt(n) {
    const m = Math.max(1, n | 0);
    return (this.nextUint32() % m) | 0;
  }

  nextRange(a, b) {
    return a + (b - a) * this.next();
  }
}

export class SplitMix32 {
  constructor(seed) {
    this.state = 0;
    this.reset(seed);
  }

  reset(seed) {
    this.state = (safeNumber(seed, 1) >>> 0) || 1;
    return this;
  }

  nextUint32() {
    this.state = (this.state + GOLDEN32) | 0;
    let z = this.state;
    z = Math.imul(z ^ (z >>> 16), MURMUR_C1);
    z = Math.imul(z ^ (z >>> 13), MURMUR_C2);
    return (z ^ (z >>> 16)) >>> 0;
  }

  next() {
    return this.nextUint32() * INV_2_32;
  }

  nextFloat() {
    return this.next();
  }

  nextInt(n) {
    const m = Math.max(1, n | 0);
    return (this.nextUint32() % m) | 0;
  }

  nextRange(a, b) {
    return a + (b - a) * this.next();
  }
}

export class XorShift32 {
  constructor(seed) {
    this.state = 0;
    this.reset(seed);
  }

  reset(seed) {
    this.state = (safeNumber(seed, 1) >>> 0) || 0x9e3779b9;
    return this;
  }

  nextUint32() {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x | 0;
    return x >>> 0;
  }

  next() {
    return this.nextUint32() * INV_2_32;
  }

  nextFloat() {
    return this.next();
  }

  nextInt(n) {
    const m = Math.max(1, n | 0);
    return (this.nextUint32() % m) | 0;
  }

  nextRange(a, b) {
    return a + (b - a) * this.next();
  }
}

export class SFC32 {
  constructor(seed) {
    this.a = 0;
    this.b = 0;
    this.c = 0;
    this.counter = 0;
    this.reset(seed);
  }

  reset(seed) {
    const s = (safeNumber(seed, 1) >>> 0) || 1;
    this.a = s;
    this.b = hashWang(s);
    this.c = hashMurmur3(s);
    this.counter = 1;

    for (let i = 0; i < 12; i++) {
      this.nextUint32();
    }

    return this;
  }

  nextUint32() {
    const out = ((this.a + this.b) | 0) + this.counter | 0;
    this.counter = (this.counter + 1) | 0;
    this.a = (this.b ^ (this.b >>> 9)) | 0;
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (_rotl32(this.c, 21) + out) | 0;
    return out >>> 0;
  }

  next() {
    return this.nextUint32() * INV_2_32;
  }

  nextFloat() {
    return this.next();
  }

  nextInt(n) {
    const m = Math.max(1, n | 0);
    return (this.nextUint32() % m) | 0;
  }

  nextRange(a, b) {
    return a + (b - a) * this.next();
  }
}

export class PCG32 {
  constructor(seed, stream) {
    this.hi = 0;
    this.lo = 0;
    this.incHi = 0;
    this.incLo = 0;
    this.reset(seed, stream);
  }

  reset(seed, stream) {
    const s = safeNumber(seed, 1);
    const st = safeNumber(stream, 54);

    this.incHi = ((Math.imul(st | 0, 2) | 1) >>> 0) & 0xffffffff;
    this.incLo = 0xf767814f;
    this.incHi = 0x14057b7e;

    this.hi = 0;
    this.lo = 0;
    this._step();
    this.lo = (this.lo + (s >>> 0)) | 0;
    this.hi = (this.hi + (Math.floor(s / 4294967296) >>> 0)) | 0;
    this._step();

    return this;
  }

  _step() {
    const mHi = 0x5851f42d;
    const mLo = 0x4c957f2d;

    const lo = this.lo >>> 0;
    const hi = this.hi >>> 0;

    const a0 = lo & 0xffff;
    const a1 = lo >>> 16;
    const b0 = mLo & 0xffff;
    const b1 = mLo >>> 16;

    const t0 = a0 * b0;
    const t1 = a0 * b1 + a1 * b0;
    const t2 = a1 * b1;

    const sum = t0 + (t1 & 0xffff) * 65536;
    const newLo = sum >>> 0;
    const carry = Math.floor(sum / 4294967296);

    const newHi = (
      t2 + Math.floor(t1 / 65536) + carry +
      Math.imul(hi, mLo) + Math.imul(lo, mHi) +
      this.incHi
    ) >>> 0;

    const loSum = newLo + this.incLo;
    this.lo = loSum >>> 0;
    this.hi = (newHi + Math.floor(loSum / 4294967296)) >>> 0;
  }

  nextUint32() {
    const oldHi = this.hi >>> 0;
    const oldLo = this.lo >>> 0;

    this._step();

    const xHi = (oldHi ^ (oldHi >>> 18)) >>> 0;
    const xLo = (oldLo ^ ((oldLo >>> 18) | (oldHi << 14))) >>> 0;
    const word = ((xLo >>> 27) | (xHi << 5)) >>> 0;
    const rot = oldHi >>> 27;

    return _rotr32(word, rot);
  }

  next() {
    return this.nextUint32() * INV_2_32;
  }

  nextFloat() {
    return this.next();
  }

  nextInt(n) {
    const m = Math.max(1, n | 0);
    return (this.nextUint32() % m) | 0;
  }

  nextRange(a, b) {
    return a + (b - a) * this.next();
  }
}

export function mulberry32(seed) {
  return new Mulberry32(seed);
}

export function splitmix32(seed) {
  return new SplitMix32(seed);
}

export function xorshift32(seed) {
  return new XorShift32(seed);
}

export function sfc32(seed) {
  return new SFC32(seed);
}

export function pcg32(seed, stream) {
  return new PCG32(seed, stream);
}

export function createPRNG(kind, seed) {
  switch (String(kind || "mulberry32")) {
    case "splitmix32": return new SplitMix32(seed);
    case "xorshift32": return new XorShift32(seed);
    case "sfc32": return new SFC32(seed);
    case "pcg32": return new PCG32(seed);
    default: return new Mulberry32(seed);
  }
}

export function createPRNGPool(kind, capacity) {
  const k = String(kind || "mulberry32");

  return createPool(
    function prngFactory() { return createPRNG(k, 1); },
    capacity || 16,
    function resetPRNG(p) { p.reset(1); }
  );
}

// ============================================================================
// 7. SPATIAL INTEGER HASHES
// ============================================================================
export function hash2i(x, y, seed) {
  const s = seed === undefined ? 0 : seed | 0;
  let h = (s ^ Math.imul(x | 0, 0x27d4eb2d)) | 0;
  h = (h ^ Math.imul(y | 0, 0x165667b1)) | 0;
  h ^= h >>> 15;
  h = Math.imul(h, MURMUR_C1);
  h ^= h >>> 13;
  h = Math.imul(h, MURMUR_C2);
  h ^= h >>> 16;
  return h >>> 0;
}

export function hash3i(x, y, z, seed) {
  const s = seed === undefined ? 0 : seed | 0;
  let h = (s ^ Math.imul(x | 0, 0x27d4eb2d)) | 0;
  h = (h ^ Math.imul(y | 0, 0x165667b1)) | 0;
  h = (h ^ Math.imul(z | 0, 0x9e3779b1)) | 0;
  h ^= h >>> 15;
  h = Math.imul(h, MURMUR_C1);
  h ^= h >>> 13;
  h = Math.imul(h, MURMUR_C2);
  h ^= h >>> 16;
  return h >>> 0;
}

export function hash4i(x, y, z, w, seed) {
  const s = seed === undefined ? 0 : seed | 0;
  let h = (s ^ Math.imul(x | 0, 0x27d4eb2d)) | 0;
  h = (h ^ Math.imul(y | 0, 0x165667b1)) | 0;
  h = (h ^ Math.imul(z | 0, 0x9e3779b1)) | 0;
  h = (h ^ Math.imul(w | 0, 0x85ebca6b)) | 0;
  h ^= h >>> 15;
  h = Math.imul(h, MURMUR_C1);
  h ^= h >>> 13;
  h = Math.imul(h, MURMUR_C2);
  h ^= h >>> 16;
  return h >>> 0;
}

export function hashFloat01(h) {
  return (h >>> 0) * INV_2_32;
}

export function hashFloatSigned(h) {
  return (h >>> 0) * INV_2_32 * 2 - 1;
}

export function hash2Float(x, y, seed) {
  return hashFloat01(hash2i(Math.floor(x), Math.floor(y), seed));
}

export function hash3Float(x, y, z, seed) {
  return hashFloat01(hash3i(Math.floor(x), Math.floor(y), Math.floor(z), seed));
}

export function hash2FloatSigned(x, y, seed) {
  return hashFloatSigned(hash2i(Math.floor(x), Math.floor(y), seed));
}

export function hash3FloatSigned(x, y, z, seed) {
  return hashFloatSigned(hash3i(Math.floor(x), Math.floor(y), Math.floor(z), seed));
}

export function hash4Float(x, y, z, w, seed) {
  return hashFloat01(hash4i(Math.floor(x), Math.floor(y), Math.floor(z), Math.floor(w), seed));
}

// ============================================================================
// 8. GRADIENT HASHES (Perlin lattice, zero allocation)
// ============================================================================
export function hashGradient2(out, x, y, seed) {
  const h = hash2i(x, y, seed) & 7;
  const a = h * (Math.PI / 4);
  out[0] = Math.cos(a);
  out[1] = Math.sin(a);
  return out;
}

export function hashGradient3(out, x, y, z, seed) {
  const h = hash3i(x, y, z, seed) % 12;
  const o = h * 3;
  out[0] = GRAD3[o];
  out[1] = GRAD3[o + 1];
  out[2] = GRAD3[o + 2];
  return out;
}

// ============================================================================
// 9. MORTON / Z-ORDER
// ============================================================================
function _part1By1(x) {
  let v = x & 0x0000ffff;
  v = (v ^ (v << 8)) & 0x00ff00ff;
  v = (v ^ (v << 4)) & 0x0f0f0f0f;
  v = (v ^ (v << 2)) & 0x33333333;
  v = (v ^ (v << 1)) & 0x55555555;
  return v >>> 0;
}

function _part1By2(x) {
  let v = x & 0x000003ff;
  v = (v ^ (v << 16)) & 0xff0000ff;
  v = (v ^ (v << 8)) & 0x0300f00f;
  v = (v ^ (v << 4)) & 0x030c30c3;
  v = (v ^ (v << 2)) & 0x09249249;
  return v >>> 0;
}

function _compact1By1(v) {
  let x = v & 0x55555555;
  x = (x ^ (x >>> 1)) & 0x33333333;
  x = (x ^ (x >>> 2)) & 0x0f0f0f0f;
  x = (x ^ (x >>> 4)) & 0x00ff00ff;
  x = (x ^ (x >>> 8)) & 0x0000ffff;
  return x >>> 0;
}

function _compact1By2(v) {
  let x = v & 0x09249249;
  x = (x ^ (x >>> 2)) & 0x030c30c3;
  x = (x ^ (x >>> 4)) & 0x0300f00f;
  x = (x ^ (x >>> 8)) & 0xff0000ff;
  x = (x ^ (x >>> 16)) & 0x000003ff;
  return x >>> 0;
}

export function morton2D(x, y) {
  return (_part1By1(x) | (_part1By1(y) << 1)) >>> 0;
}

export function morton3D(x, y, z) {
  return (_part1By2(x) | (_part1By2(y) << 1) | (_part1By2(z) << 2)) >>> 0;
}

export function morton4D(x, y, z, w) {
  const a = (x & 0xff) | 0;
  const b = (y & 0xff) | 0;
  const c = (z & 0xff) | 0;
  const d = (w & 0xff) | 0;

  let code = 0;

  for (let i = 0; i < 8; i++) {
    code |= ((a >>> i) & 1) << (i * 4);
    code |= ((b >>> i) & 1) << (i * 4 + 1);
    code |= ((c >>> i) & 1) << (i * 4 + 2);
    code |= ((d >>> i) & 1) << (i * 4 + 3);
  }

  return code >>> 0;
}

export function demorton2D(out2, code) {
  out2[0] = _compact1By1(code);
  out2[1] = _compact1By1(code >>> 1);
  return out2;
}

export function demorton3D(out3, code) {
  out3[0] = _compact1By2(code);
  out3[1] = _compact1By2(code >>> 1);
  out3[2] = _compact1By2(code >>> 2);
  return out3;
}

export function demorton4D(out4, code) {
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;

  for (let i = 0; i < 8; i++) {
    a |= ((code >>> (i * 4)) & 1) << i;
    b |= ((code >>> (i * 4 + 1)) & 1) << i;
    c |= ((code >>> (i * 4 + 2)) & 1) << i;
    d |= ((code >>> (i * 4 + 3)) & 1) << i;
  }

  out4[0] = a;
  out4[1] = b;
  out4[2] = c;
  out4[3] = d;
  return out4;
}

// ============================================================================
// 10. HASH COMBINE + 64-BIT COMPOSITE
// ============================================================================
export function hashCombine(seed, value) {
  let s = seed | 0;
  const v = value | 0;
  s ^= (v + GOLDEN32 + (s << 6) + (s >>> 2)) | 0;
  return s >>> 0;
}

export function hashCombine3(a, b, c) {
  return hashCombine(hashCombine(hashCombine(0, a), b), c);
}

export function hashCombine4(a, b, c, d) {
  return hashCombine(hashCombine3(a, b, c), d);
}

export function hash64(out2, x, y, z, seed) {
  const s = seed === undefined ? 0 : seed | 0;
  const hi = hash3i(x, y, z, s);
  const lo = hashSipLite(hash3i(x, y, z, (s ^ 0x5bf03635) | 0), hi, s, 0x9e3779b9);
  out2[0] = hi;
  out2[1] = lo;
  return out2;
}

export function hash64ToFloat(hi, lo) {
  return ((hi >>> 5) * TWO_26 + (lo >>> 6)) * INV_2_53;
}

export function hash64FromInputs(x, y, z, seed) {
  hash64(_hash64Tmp, x, y, z, seed);
  return hash64ToFloat(_hash64Tmp[0], _hash64Tmp[1]);
}

// ============================================================================
// 11. STREAMING HASHER (shared DataView, zero per-call allocation)
// ============================================================================
export class StreamingHasher {
  constructor(seed) {
    this.h = (seed === undefined ? 0xdeadbeef : seed) >>> 0;
  }

  reset(seed) {
    this.h = (seed === undefined ? 0xdeadbeef : seed) >>> 0;
    return this;
  }

  writeInt(x) {
    this.h = hashCombine(this.h, x | 0);
    return this;
  }

  write2i(x, y) {
    this.writeInt(x);
    this.writeInt(y);
    return this;
  }

  write3i(x, y, z) {
    this.writeInt(x);
    this.writeInt(y);
    this.writeInt(z);
    return this;
  }

  write4i(x, y, z, w) {
    this.writeInt(x);
    this.writeInt(y);
    this.writeInt(z);
    this.writeInt(w);
    return this;
  }

  writeFloat(v) {
    _hasherDV.setFloat64(0, safeNumber(v, 0), true);
    this.writeInt(_hasherDV.getInt32(0, true));
    this.writeInt(_hasherDV.getInt32(4, true));
    return this;
  }

  writeString(s) {
    const str = String(s);

    for (let i = 0; i < str.length; i++) {
      this.h = (Math.imul(this.h, 31) + str.charCodeAt(i)) >>> 0;
    }

    return this;
  }

  writeBytes(bytes, n) {
    const len = n === undefined ? bytes.length : n | 0;

    for (let i = 0; i < len; i++) {
      this.h = Math.imul(this.h ^ (bytes[i] & 0xff), FNV_PRIME32) >>> 0;
    }

    return this;
  }

  finish() {
    let h = this.h;
    h = Math.imul(h ^ (h >>> 16), MURMUR_C1);
    h = Math.imul(h ^ (h >>> 13), MURMUR_C2);
    h = (h ^ (h >>> 16)) >>> 0;
    return h;
  }
}

export function createHasher(seed) {
  return new StreamingHasher(seed);
}

export function createHasherPool(capacity) {
  return createPool(
    function hasherFactory() { return new StreamingHasher(0xdeadbeef); },
    capacity || 16,
    function resetHasher(h) { h.reset(0xdeadbeef); }
  );
}

// ============================================================================
// 12. DOMAIN HELPERS (scalar / out-parameter, zero allocation)
// ============================================================================
export function hashTerrainVariation(x, z, seed) {
  return hashFloatSigned(hash2i(Math.floor(x), Math.floor(z), seed));
}

export function hashTileSeed(tx, tz, worldSeed) {
  return hash2i(tx, tz, worldSeed);
}

export function hashScatterDensity(x, z, seed) {
  return hashFloat01(hash2i(Math.floor(x), Math.floor(z), seed));
}

export function hashMotionPhase(id, seed) {
  return hashFloat01(hashWang((id | 0) ^ (seed | 0))) * TWO_PI;
}

export function hashIKJitter(out3, boneIndex, frame, seed) {
  const h = hash3i(boneIndex | 0, frame | 0, 0, seed);
  out3[0] = hashFloatSigned(hashWang(h));
  out3[1] = hashFloatSigned(hashWang((h ^ 0x9e3779b9) | 0));
  out3[2] = hashFloatSigned(hashWang((h ^ 0x85ebca6b) | 0));
  return out3;
}

export function hashColorHDR(out4, id, seed, exposure) {
  const h = hash2i(id | 0, 0, seed);
  const e = Math.max(EPSILON, safeNumber(exposure, 1));

  _colorTmp[0] = hashFloat01(hashWang(h));
  _colorTmp[1] = hashFloat01(hashWang((h ^ 0x9e3779b9) | 0));
  _colorTmp[2] = hashFloat01(hashWang((h ^ 0x85ebca6b) | 0));
  _colorTmp[3] = 1;

  out4[0] = _colorTmp[0] * e;
  out4[1] = _colorTmp[1] * e;
  out4[2] = _colorTmp[2] * e;
  out4[3] = _colorTmp[3];

  return out4;
}

export function hashOrbitalSeed(id, seed) {
  return hashMurmur3((id | 0) ^ (seed | 0));
}

export function hashGridSlot(x, y, z, seed) {
  return hash3i(x, y, z, seed);
}

function _fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function hashValueNoise(x, y, z, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = x - xi;
  const yf = y - yi;
  const zf = z - zi;
  const u = _fade(xf);
  const v = _fade(yf);
  const w = _fade(zf);
  const s = seed === undefined ? 0 : seed | 0;

  const c000 = hashFloat01(hash3i(xi, yi, zi, s));
  const c100 = hashFloat01(hash3i(xi + 1, yi, zi, s));
  const c010 = hashFloat01(hash3i(xi, yi + 1, zi, s));
  const c110 = hashFloat01(hash3i(xi + 1, yi + 1, zi, s));
  const c001 = hashFloat01(hash3i(xi, yi, zi + 1, s));
  const c101 = hashFloat01(hash3i(xi + 1, yi, zi + 1, s));
  const c011 = hashFloat01(hash3i(xi, yi + 1, zi + 1, s));
  const c111 = hashFloat01(hash3i(xi + 1, yi + 1, zi + 1, s));

  const x00 = c000 + (c100 - c000) * u;
  const x10 = c010 + (c110 - c010) * u;
  const x01 = c001 + (c101 - c001) * u;
  const x11 = c011 + (c111 - c011) * u;
  const y0 = x00 + (x10 - x00) * v;
  const y1 = x01 + (x11 - x01) * v;

  return (y0 + (y1 - y0) * w) * 2 - 1;
}

// ============================================================================
// 13. SPATIAL BUCKETS (blueprint §50)
// ============================================================================
export function hashBucketIndex(x, y, z, tableSize, seed) {
  const size = Math.max(1, tableSize | 0);
  const mask = (size & (size - 1)) === 0 ? size - 1 : 0;
  const h = hash3i(x, y, z, seed);
  return mask !== 0 ? (h & mask) : (h % size);
}

export function microSpatialCollectBucket(outIndices, positions, count, tableSize, cellSize, tx, ty, tz, seed) {
  const n = count | 0;
  const cs = Math.max(EPSILON, safeNumber(cellSize, 1));
  const target = hashBucketIndex(tx, ty, tz, tableSize, seed);
  const cap = outIndices.length;
  let written = 0;

  for (let i = 0; i < n && written < cap; i++) {
    const o = i * 3;
    const cx = Math.floor(positions[o] / cs);
    const cy = Math.floor(positions[o + 1] / cs);
    const cz = Math.floor(positions[o + 2] / cs);

    if (hashBucketIndex(cx, cy, cz, tableSize, seed) === target) {
      outIndices[written++] = i;
    }
  }

  return written;
}

export async function microSpatialCollectBucketChunked(outIndices, positions, count, tableSize, cellSize, tx, ty, tz, seed, cs, ye, budget) {
  const n = count | 0;
  const cell = Math.max(EPSILON, safeNumber(cellSize, 1));
  const target = hashBucketIndex(tx, ty, tz, tableSize, seed);
  const cap = outIndices.length;
  let written = 0;

  await chunkedBudget(n, cs, ye, budget, function bucketChunk(start, end) {
    for (let i = start; i < end && written < cap; i++) {
      const o = i * 3;
      const cx = Math.floor(positions[o] / cell);
      const cy = Math.floor(positions[o + 1] / cell);
      const cz = Math.floor(positions[o + 2] / cell);

      if (hashBucketIndex(cx, cy, cz, tableSize, seed) === target) {
        outIndices[written++] = i;
      }
    }
  });

  return written;
}

// ============================================================================
// 14. SOA BATCH KERNELS (sync)
// ============================================================================
export function soaHash2i(out, xs, ys, seed, count) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    out[i] = hash2i(xs[i] | 0, ys[i] | 0, s);
  }

  return out;
}

export function soaHash3i(out, xs, ys, zs, seed, count) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    out[i] = hash3i(xs[i] | 0, ys[i] | 0, zs[i] | 0, s);
  }

  return out;
}

export function soaHash4i(out, xs, ys, zs, ws, seed, count) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    out[i] = hash4i(xs[i] | 0, ys[i] | 0, zs[i] | 0, ws[i] | 0, s);
  }

  return out;
}

export function soaHash3Float01(out, xs, ys, zs, seed, count) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    out[i] = hashFloat01(hash3i(Math.floor(xs[i]), Math.floor(ys[i]), Math.floor(zs[i]), s));
  }

  return out;
}

export function soaHash3FloatSigned(out, xs, ys, zs, seed, count) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    out[i] = hashFloatSigned(hash3i(Math.floor(xs[i]), Math.floor(ys[i]), Math.floor(zs[i]), s));
  }

  return out;
}

export function soaHashValue3(out, xs, ys, zs, seed, count) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    out[i] = hashValueNoise(xs[i], ys[i], zs[i], s);
  }

  return out;
}

export function soaGradient3(outX, outY, outZ, xs, ys, zs, seed, count) {
  const n = count === undefined ? outX.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    const h = hash3i(Math.floor(xs[i]), Math.floor(ys[i]), Math.floor(zs[i]), s) % 12;
    const o = h * 3;
    outX[i] = GRAD3[o];
    outY[i] = GRAD3[o + 1];
    outZ[i] = GRAD3[o + 2];
  }

  return outX;
}

export function soaOrbitalSeeds(out, ids, seed, count) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    out[i] = hashMurmur3((ids[i] | 0) ^ s);
  }

  return out;
}

export function soaMorton3D(out, xs, ys, zs, count) {
  const n = count === undefined ? out.length : count | 0;

  for (let i = 0; i < n; i++) {
    out[i] = morton3D(xs[i] | 0, ys[i] | 0, zs[i] | 0);
  }

  return out;
}

export function soaJitterPositions(positions, count, amplitude, seed) {
  const n = count | 0;
  const amp = safeNumber(amplitude, 0.1);
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const x = positions[o];
    const y = positions[o + 1];
    const z = positions[o + 2];

    const h = hash3i(Math.floor(x), Math.floor(y), Math.floor(z), s);

    positions[o] = x + hashFloatSigned(hashWang(h)) * amp;
    positions[o + 1] = y + hashFloatSigned(hashWang((h ^ 0x9e3779b9) | 0)) * amp;
    positions[o + 2] = z + hashFloatSigned(hashWang((h ^ 0x85ebca6b) | 0)) * amp;
  }

  return positions;
}

export function soaColorHDR(outRGBA, ids, count, seed, exposure) {
  const n = count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;
  const e = Math.max(EPSILON, safeNumber(exposure, 1));

  for (let i = 0; i < n; i++) {
    const h = hash2i(ids[i] | 0, 0, s);
    const o = i * 4;

    outRGBA[o] = hashFloat01(hashWang(h)) * e;
    outRGBA[o + 1] = hashFloat01(hashWang((h ^ 0x9e3779b9) | 0)) * e;
    outRGBA[o + 2] = hashFloat01(hashWang((h ^ 0x85ebca6b) | 0)) * e;
    outRGBA[o + 3] = 1;
  }

  return outRGBA;
}

export function soaHash64(outHi, outLo, xs, ys, zs, seed, count) {
  const n = count === undefined ? outHi.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  for (let i = 0; i < n; i++) {
    hash64(_hash64Tmp, xs[i] | 0, ys[i] | 0, zs[i] | 0, s);
    outHi[i] = _hash64Tmp[0];
    outLo[i] = _hash64Tmp[1];
  }

  return outHi;
}

// ============================================================================
// 15. SOA BATCH KERNELS (chunked async, inlined loops, zero closures)
// ============================================================================
export async function soaHash2iChunked(out, xs, ys, seed, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function hash2Chunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = hash2i(xs[i] | 0, ys[i] | 0, s);
    }
  });

  return out;
}

export async function soaHash3iChunked(out, xs, ys, zs, seed, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function hash3Chunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = hash3i(xs[i] | 0, ys[i] | 0, zs[i] | 0, s);
    }
  });

  return out;
}

export async function soaHash4iChunked(out, xs, ys, zs, ws, seed, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function hash4Chunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = hash4i(xs[i] | 0, ys[i] | 0, zs[i] | 0, ws[i] | 0, s);
    }
  });

  return out;
}

export async function soaHash3Float01Chunked(out, xs, ys, zs, seed, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function float01Chunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = hashFloat01(hash3i(Math.floor(xs[i]), Math.floor(ys[i]), Math.floor(zs[i]), s));
    }
  });

  return out;
}

export async function soaHash3FloatSignedChunked(out, xs, ys, zs, seed, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function signedChunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = hashFloatSigned(hash3i(Math.floor(xs[i]), Math.floor(ys[i]), Math.floor(zs[i]), s));
    }
  });

  return out;
}

export async function soaHashValue3Chunked(out, xs, ys, zs, seed, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs || DEVICE_BUDGET.heavyChunkSize, ye, budget, function valueChunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = hashValueNoise(xs[i], ys[i], zs[i], s);
    }
  });

  return out;
}

export async function soaGradient3Chunked(outX, outY, outZ, xs, ys, zs, seed, count, cs, ye, budget) {
  const n = count === undefined ? outX.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function gradientChunk(start, end) {
    for (let i = start; i < end; i++) {
      const h = hash3i(Math.floor(xs[i]), Math.floor(ys[i]), Math.floor(zs[i]), s) % 12;
      const o = h * 3;
      outX[i] = GRAD3[o];
      outY[i] = GRAD3[o + 1];
      outZ[i] = GRAD3[o + 2];
    }
  });

  return outX;
}

export async function soaOrbitalSeedsChunked(out, ids, seed, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function orbitalChunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = hashMurmur3((ids[i] | 0) ^ s);
    }
  });

  return out;
}

export async function soaMorton3DChunked(out, xs, ys, zs, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;

  await chunkedBudget(n, cs, ye, budget, function mortonChunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = morton3D(xs[i] | 0, ys[i] | 0, zs[i] | 0);
    }
  });

  return out;
}

export async function soaJitterPositionsChunked(positions, count, amplitude, seed, cs, ye, budget) {
  const n = count | 0;
  const amp = safeNumber(amplitude, 0.1);
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function jitterChunk(start, end) {
    for (let i = start; i < end; i++) {
      const o = i * 3;
      const x = positions[o];
      const y = positions[o + 1];
      const z = positions[o + 2];
      const h = hash3i(Math.floor(x), Math.floor(y), Math.floor(z), s);

      positions[o] = x + hashFloatSigned(hashWang(h)) * amp;
      positions[o + 1] = y + hashFloatSigned(hashWang((h ^ 0x9e3779b9) | 0)) * amp;
      positions[o + 2] = z + hashFloatSigned(hashWang((h ^ 0x85ebca6b) | 0)) * amp;
    }
  });

  return positions;
}

export async function soaColorHDRChunked(outRGBA, ids, count, seed, exposure, cs, ye, budget) {
  const n = count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;
  const e = Math.max(EPSILON, safeNumber(exposure, 1));

  await chunkedBudget(n, cs, ye, budget, function colorChunk(start, end) {
    for (let i = start; i < end; i++) {
      const h = hash2i(ids[i] | 0, 0, s);
      const o = i * 4;
      outRGBA[o] = hashFloat01(hashWang(h)) * e;
      outRGBA[o + 1] = hashFloat01(hashWang((h ^ 0x9e3779b9) | 0)) * e;
      outRGBA[o + 2] = hashFloat01(hashWang((h ^ 0x85ebca6b) | 0)) * e;
      outRGBA[o + 3] = 1;
    }
  });

  return outRGBA;
}

export async function soaHash64Chunked(outHi, outLo, xs, ys, zs, seed, count, cs, ye, budget) {
  const n = count === undefined ? outHi.length : count | 0;
  const s = (seed === undefined ? 0 : seed) >>> 0;

  await chunkedBudget(n, cs, ye, budget, function hash64Chunk(start, end) {
    for (let i = start; i < end; i++) {
      hash64(_hash64Tmp, xs[i] | 0, ys[i] | 0, zs[i] | 0, s);
      outHi[i] = _hash64Tmp[0];
      outLo[i] = _hash64Tmp[1];
    }
  });

  return outHi;
}

// ============================================================================
// 16. SCRATCH POOL (buffer-preserving release, bounded swap-remove)
// ============================================================================
function _hashScratchEnsure(s, n) {
  const need = Math.max(1, n | 0);
  const T = getArrayType();

  if (need <= s.size && T === s._dtype) {
    return s;
  }

  let cap = Math.max(s.size, need);

  if (cap > s.size) {
    let next = s.size > 0 ? s.size : 256;

    while (next < cap) {
      next *= 2;
    }

    cap = Math.min(next, MAX_UNITS);
  }

  const oldA = s.a;
  const oldB = s.b;
  const oldC = s.c;

  s.a = acquireTypedArray(T, cap);
  s.b = acquireTypedArray(T, cap);
  s.c = acquireTypedArray(T, cap);

  if (T === s._dtype && oldA) {
    s.a.set(oldA.subarray(0, Math.min(oldA.length, cap)));
  }

  releaseTypedArray(oldA);
  releaseTypedArray(oldB);
  releaseTypedArray(oldC);

  s.size = cap;
  s._dtype = T;
  return s;
}

export class HashScratch {
  constructor(size) {
    this.size = size || 256;
    this._dtype = getArrayType();
    this.a = acquireTypedArray(this._dtype, this.size);
    this.b = acquireTypedArray(this._dtype, this.size);
    this.c = acquireTypedArray(this._dtype, this.size);
  }

  ensure(n) {
    return _hashScratchEnsure(this, n);
  }

  reset() {
    if (this.a) { this.a.fill(0); }
    if (this.b) { this.b.fill(0); }
    if (this.c) { this.c.fill(0); }
    return this;
  }

  static acquire(size) {
    const pool = HashScratch._warm;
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
      s = new HashScratch(256);
    }

    return _hashScratchEnsure(s, size || 256);
  }

  static release(s) {
    if (!s) {
      return;
    }

    if (HashScratch._warm.length < HashScratch.MAX_POOLED) {
      HashScratch._warm.push(s);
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
    for (let i = 0; i < HashScratch._warm.length; i++) {
      const s = HashScratch._warm[i];
      releaseTypedArray(s.a);
      releaseTypedArray(s.b);
      releaseTypedArray(s.c);
      s.a = null;
      s.b = null;
      s.c = null;
      s.size = 0;
    }

    HashScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      HashScratch._warm.push(new HashScratch(256));
    }
  }
}

HashScratch._warm = [];
HashScratch.MAX_POOLED = 32;

(function warmHashScratch() {
  for (let i = 0; i < 4; i++) {
    HashScratch._warm.push(new HashScratch(256));
  }
})();

export function acquireHashScratch(size) {
  return HashScratch.acquire(size);
}

export function releaseHashScratch(s) {
  HashScratch.release(s);
}

export function createHashScratchPool(capacity) {
  return createPool(
    function hashScratchFactory() { return new HashScratch(256); },
    capacity || 8,
    function resetHashScratch(s) { s.reset(); }
  );
}

// ============================================================================
// 17. GPU ATTRIBUTE BRIDGE (three.js r185)
// ============================================================================
const BufferAttributeClass = _pickClass(coreBufferAttribute, "BufferAttribute");
const InstancedBufferAttributeClass = _pickClass(coreInstancedAttribute, "InstancedBufferAttribute");
const InterleavedBufferClass = _pickClass(coreInterleaved, "InterleavedBuffer");
const InstancedInterleavedBufferClass = _pickClass(coreInstancedInterleaved, "InstancedInterleavedBuffer");
const BufferGeometryClass = _pickClass(coreGeometry, "BufferGeometry");
const EventDispatcherClass = _pickClass(coreEvents, "EventDispatcher");
const LayersClass = _pickClass(coreLayers, "Layers");
const TimerClass = _pickClass(coreTimer, "Timer");

export function flagHashUpload(attr, count, itemSize) {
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

export function createHashAttribute(count, itemSize, options) {
  options = options || {};
  const n = Math.max(0, count | 0);
  const st = Math.max(1, itemSize | 0);
  const array = options.integer === true
    ? acquireTypedArray(Uint32Array, n * st)
    : acquireTypedArray(Float32Array, n * st);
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

export function streamHashToAttribute(attr, hashes, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? hashes.length : Math.min(count | 0, hashes.length);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 1);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const raw = options.raw === true;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = raw ? hashes[i] : (hashes[i] >>> 0) * INV_2_32;
  }

  flagHashUpload(attr, n, st);
  return n;
}

export function streamHashFloatToAttribute(attr, values, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? values.length : Math.min(count | 0, values.length);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 1);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const bias = options.bias === undefined ? 0 : options.bias;
  const flat = attr.array;

  for (let i = 0, o = off; i < n; i++, o += st) {
    flat[o] = values[i] * scale + bias;
  }

  flagHashUpload(attr, n, st);
  return n;
}

export function streamHashColorToAttribute(attr, rgba, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count | 0;
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 4);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0; i < n; i++) {
    const src = i * 4;
    const dst = off + i * st;
    flat[dst] = rgba[src];

    if (st > 1) { flat[dst + 1] = rgba[src + 1]; }
    if (st > 2) { flat[dst + 2] = rgba[src + 2]; }
    if (st > 3) { flat[dst + 3] = rgba[src + 3]; }
  }

  flagHashUpload(attr, n, st);
  return n;
}

export function createHashInterleavedBuffer(count, options) {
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

export function streamHashToInterleaved(buffer, hashes, floats, count, options) {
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
    flat[o] = (hashes[i] >>> 0) * INV_2_32;

    if (stride > 1) {
      flat[o + 1] = floats ? floats[i] : 0;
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

export function streamHashToGeometry(geometry, hashes, count, name) {
  if (!geometry || typeof geometry.setAttribute !== "function") {
    return 0;
  }

  const n = Math.max(0, count | 0);
  const array = acquireTypedArray(Float32Array, n);

  for (let i = 0; i < n && i < hashes.length; i++) {
    array[i] = (hashes[i] >>> 0) * INV_2_32;
  }

  if (BufferAttributeClass) {
    const attr = new BufferAttributeClass(array, 1, false);

    if (typeof attr.setUsage === "function") {
      attr.setUsage(DynamicDrawUsage);
    }

    geometry.setAttribute(name || "hash", attr);
  }

  return n;
}

export function createHashDataTextureDescriptor(width, height, data, options) {
  options = options || {};

  return {
    isDataTexture: true,
    image: { data: data, width: width | 0, height: height | 0 },
    format: options.format || "red",
    type: options.type || "float",
    magFilter: options.magFilter || "nearest",
    minFilter: options.minFilter || "nearest",
    wrapS: options.wrap || "repeat",
    wrapT: options.wrap || "repeat",
    generateMipmaps: false,
    needsUpdate: true
  };
}

export function createHashGeometry(options) {
  options = options || {};

  if (!BufferGeometryClass) {
    return null;
  }

  const geometry = new BufferGeometryClass();
  const count = options.count === undefined ? 0 : options.count | 0;

  if (count > 0) {
    geometry.setAttribute("hashValue", createHashAttribute(count, 1, options));

    if (options.color === true) {
      geometry.setAttribute("hashColor", createHashAttribute(count, 4, options));
    }
  }

  return geometry;
}

// ============================================================================
// 18. BATCH STATE (dense-array listeners — no Set)
// ============================================================================
export class HashBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = Math.max(0, count | 0);
    this.seed = (safeNumber(options.seed, 0) >>> 0);
    this._dtype = options.ArrayType || getArrayType();
    this.ids = acquireTypedArray(Uint32Array, this.count);
    this.xs = acquireTypedArray(this._dtype, this.count);
    this.ys = acquireTypedArray(this._dtype, this.count);
    this.zs = acquireTypedArray(this._dtype, this.count);
    this.out = acquireTypedArray(Uint32Array, this.count);
    this.outFloat = acquireTypedArray(this._dtype, this.count);
    this.outColor = acquireTypedArray(this._dtype, this.count * 4);
    this._listeners = [];
    this.layers = LayersClass ? new LayersClass() : { mask: 1 };
    this.time = 0;
    this.frame = 0;
    this.dirtyStart = 0;
    this.dirtyEnd = this.count;
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackHash(this);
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
          console.error("[066_hash-functions] listener failed", error);
        }
      }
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

  setIds(ids, count) {
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      this.ids[i] = ids[i] >>> 0;
    }

    return this.markDirty(0, n);
  }

  setPositions(xs, ys, zs, count) {
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      this.xs[i] = xs[i];
      this.ys[i] = ys ? ys[i] : 0;
      this.zs[i] = zs ? zs[i] : 0;
    }

    return this.markDirty(0, n);
  }

  compute() {
    soaHash3i(this.out, this.xs, this.ys, this.zs, this.seed, this.count);
    soaHash3Float01(this.outFloat, this.xs, this.ys, this.zs, this.seed, this.count);
    return this.markDirty(0, this.count);
  }

  async computeChunked(cs, ye, budget) {
    await soaHash3iChunked(this.out, this.xs, this.ys, this.zs, this.seed, this.count, cs, ye, budget);
    await soaHash3Float01Chunked(this.outFloat, this.xs, this.ys, this.zs, this.seed, this.count, cs, ye, budget);
    return this.markDirty(0, this.count);
  }

  computeColors(exposure) {
    soaColorHDR(this.outColor, this.ids, this.count, this.seed, exposure);
    return this.markDirty(0, this.count);
  }

  async computeColorsChunked(exposure, cs, ye, budget) {
    await soaColorHDRChunked(this.outColor, this.ids, this.count, this.seed, exposure, cs, ye, budget);
    return this.markDirty(0, this.count);
  }

  jitter(amplitude) {
    const pos = acquireTypedArray(this._dtype, this.count * 3);

    for (let i = 0; i < this.count; i++) {
      pos[i * 3] = this.xs[i];
      pos[i * 3 + 1] = this.ys[i];
      pos[i * 3 + 2] = this.zs[i];
    }

    soaJitterPositions(pos, this.count, amplitude, this.seed);

    for (let i = 0; i < this.count; i++) {
      this.xs[i] = pos[i * 3];
      this.ys[i] = pos[i * 3 + 1];
      this.zs[i] = pos[i * 3 + 2];
    }

    releaseTypedArray(pos);
    return this.markDirty(0, this.count);
  }

  uploadTo(attr, channel, count, options) {
    if (channel === "float") {
      return streamHashFloatToAttribute(attr, this.outFloat, count, options);
    }

    if (channel === "color") {
      return streamHashColorToAttribute(attr, this.outColor, count === undefined ? this.count : count, options);
    }

    return streamHashToAttribute(attr, this.out, count, options);
  }

  reset() {
    this.ids.fill(0);
    this.xs.fill(0);
    this.ys.fill(0);
    this.zs.fill(0);
    this.out.fill(0);
    this.outFloat.fill(0);
    this.outColor.fill(0);
    this.time = 0;
    this.frame = 0;
    return this.clearDirty();
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    this.xs = retypeArray(this.xs, T);
    this.ys = retypeArray(this.ys, T);
    this.zs = retypeArray(this.zs, T);
    this.outFloat = retypeArray(this.outFloat, T);
    this.outColor = retypeArray(this.outColor, T);
    this._dtype = T;
    return this;
  }

  toTransferable(options) {
    return hashBatchToTransferable(this, options);
  }

  stats() {
    return {
      count: this.count,
      seed: this.seed,
      frame: this.frame,
      time: this.time,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    releaseTypedArray(this.ids);
    releaseTypedArray(this.xs);
    releaseTypedArray(this.ys);
    releaseTypedArray(this.zs);
    releaseTypedArray(this.out);
    releaseTypedArray(this.outFloat);
    releaseTypedArray(this.outColor);

    this.ids = null;
    this.xs = null;
    this.ys = null;
    this.zs = null;
    this.out = null;
    this.outFloat = null;
    this.outColor = null;
    this._listeners.length = 0;

    if (this._tracked) {
      untrackHash(this);
      this._tracked = false;
    }

    this.emit("dispose", null);
    return this;
  }
}

export function createHashBatch(count, options) {
  return new HashBatchState(count, options);
}

function trackHash(state) {
  if (!state) {
    return state;
  }

  if (_trackedHashStates.indexOf(state) === -1) {
    _trackedHashStates.push(state);
  }

  return state;
}

function untrackHash(state) {
  const i = _trackedHashStates.indexOf(state);

  if (i !== -1) {
    _trackedHashStates.splice(i, 1);
  }

  return state;
}

function clearTrackedHash() {
  _trackedHashStates.length = 0;
}

function getTrackedHash() {
  return _trackedHashStates;
}

function migrateAllHashStates(targetPrecision) {
  for (let i = 0; i < _trackedHashStates.length; i++) {
    try {
      _trackedHashStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[066_hash-functions] migration failed", error);
    }
  }
}

// ============================================================================
// 19. ZERO-COPY TRANSFERABLE PACKETS
// ============================================================================
function _align(offset, alignment) {
  const rem = offset % alignment;
  return rem === 0 ? offset : offset + (alignment - rem);
}

export function hashBatchToTransferable(batch, options) {
  options = options || {};
  const n = batch.count | 0;
  const code = _valueTypeCode(batch.outFloat);
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);
  const includeColor = options.includeColor === true;

  const idsOffset = _align(HASH_HEADER_BYTES, 4);
  const outOffset = _align(idsOffset + n * 4, 4);
  const floatOffset = _align(outOffset + n * 4, bpe);
  const colorOffset = _align(floatOffset + n * bpe, bpe);
  const total = colorOffset + (includeColor ? n * 4 * bpe : 0);

  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, HASH_HEADER_INTS);

  header[0] = HASH_MAGIC;
  header[1] = HASH_VERSION;
  header[2] = n;
  header[3] = batch.seed | 0;
  header[4] = code;
  header[5] = includeColor ? 1 : 0;
  header[6] = idsOffset;
  header[7] = outOffset;
  header[8] = floatOffset;
  header[9] = colorOffset;
  header[10] = 0;
  header[11] = 0;

  new Uint32Array(buffer, idsOffset, n).set(batch.ids);
  new Uint32Array(buffer, outOffset, n).set(batch.out);
  new T(buffer, floatOffset, n).set(batch.outFloat);

  if (includeColor) {
    new T(buffer, colorOffset, n * 4).set(batch.outColor);
  }

  return {
    buffer: buffer,
    count: n,
    seed: batch.seed,
    valueType: code,
    transferable: [buffer]
  };
}

export function hashBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, HASH_HEADER_INTS);

  if (header[0] !== HASH_MAGIC) {
    throw new Error("hashBatchFromTransferable: bad magic");
  }

  if (header[1] !== HASH_VERSION) {
    throw new Error("hashBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const seed = header[3] >>> 0;
  const code = header[4];
  const hasColor = header[5] === 1;
  const idsOffset = header[6];
  const outOffset = header[7];
  const floatOffset = header[8];
  const colorOffset = header[9];
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;
  opts.seed = seed;

  const batch = new HashBatchState(n, opts);
  batch.ids.set(new Uint32Array(buffer, idsOffset, n));
  batch.out.set(new Uint32Array(buffer, outOffset, n));
  batch.outFloat.set(new T(buffer, floatOffset, n));

  if (hasColor) {
    batch.outColor.set(new T(buffer, colorOffset, n * 4));
  }

  return batch.clearDirty();
}

export function createHashPacketPool(capacity) {
  return createPool(
    function hashPacketFactory() {
      return { buffer: null, count: 0, seed: 0, valueType: VT_F32, transferable: null };
    },
    capacity || 8,
    function resetHashPacket(p) {
      p.buffer = null;
      p.count = 0;
      p.transferable = null;
    }
  );
}

// ============================================================================
// 20. FIXED-STEP HASH STREAM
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

export function createHashStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 4096;

  const scheduler = createFixedStepScheduler(options.hz || 60, function hashFixedStep(dt) {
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
    step: function hashStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function hashStreamReset() {
      scheduler.reset();
      batch.reset();
      return this;
    },
    get time() { return batch.time; },
    get frame() { return batch.frame; }
  };
}

export async function runHashBatchChunked(batch, generator, options) {
  options = options || {};
  const b = batch.count;
  const cs = options.chunkSize || DEVICE_BUDGET.chunkSize;
  const ye = options.yieldEvery || DEVICE_BUDGET.yieldEvery;
  const budget = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;
  const dt = safeNumber(options.dt, 1 / 60);

  batch.time += dt;
  batch.frame++;

  await chunkedBudget(b, cs, ye, budget, function hashBatchChunk(start, end) {
    if (typeof generator === "function") {
      generator(batch, dt, start, end);
    }
  });

  batch.markDirty(0, batch.count);
  batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  return batch;
}

export function createHashWorkerPool(size) {
  return createPool(
    function hashWorkerFactory() {
      return { busy: false, id: Math.random().toString(36).slice(2), packet: null };
    },
    size || 4,
    function resetHashWorker(w) {
      w.busy = false;
      w.packet = null;
    }
  );
}

// ============================================================================
// 21. NAMESPACES
// ============================================================================
export const integer = {
  wang: hashWang,
  murmur3: hashMurmur3,
  xx32: hashXX32,
  xx32Bytes: hashXX32Bytes,
  fnv1a: hashFNV1a,
  jenkins: hashJenkins,
  sipLite: hashSipLite
};

export const strings = {
  djb2: hashDJB2,
  sdbm: hashSDBM,
  fnv1a: hashFNV1aString,
  java: hashJavaString
};

export const prng = {
  Mulberry32: Mulberry32,
  SplitMix32: SplitMix32,
  XorShift32: XorShift32,
  SFC32: SFC32,
  PCG32: PCG32,
  mulberry32: mulberry32,
  splitmix32: splitmix32,
  xorshift32: xorshift32,
  sfc32: sfc32,
  pcg32: pcg32,
  create: createPRNG,
  createPool: createPRNGPool
};

export const spatial = {
  hash2i: hash2i,
  hash3i: hash3i,
  hash4i: hash4i,
  hash2Float: hash2Float,
  hash3Float: hash3Float,
  hash2FloatSigned: hash2FloatSigned,
  hash3FloatSigned: hash3FloatSigned,
  hash4Float: hash4Float,
  float01: hashFloat01,
  floatSigned: hashFloatSigned,
  gradient2: hashGradient2,
  gradient3: hashGradient3,
  bucketIndex: hashBucketIndex,
  collectBucket: microSpatialCollectBucket,
  collectBucketChunked: microSpatialCollectBucketChunked
};

export const morton = {
  encode2D: morton2D,
  encode3D: morton3D,
  encode4D: morton4D,
  decode2D: demorton2D,
  decode3D: demorton3D,
  decode4D: demorton4D
};

export const combine = {
  combine: hashCombine,
  combine3: hashCombine3,
  combine4: hashCombine4,
  hash64: hash64,
  toFloat: hash64ToFloat,
  fromInputs: hash64FromInputs
};

export const streaming = {
  Hasher: StreamingHasher,
  create: createHasher,
  createPool: createHasherPool
};

export const domain = {
  terrainVariation: hashTerrainVariation,
  tileSeed: hashTileSeed,
  scatterDensity: hashScatterDensity,
  motionPhase: hashMotionPhase,
  ikJitter: hashIKJitter,
  colorHDR: hashColorHDR,
  orbitalSeed: hashOrbitalSeed,
  gridSlot: hashGridSlot,
  valueNoise: hashValueNoise
};

export const batch = {
  hash2i: soaHash2i,
  hash2iChunked: soaHash2iChunked,
  hash3i: soaHash3i,
  hash3iChunked: soaHash3iChunked,
  hash4i: soaHash4i,
  hash4iChunked: soaHash4iChunked,
  hash3Float01: soaHash3Float01,
  hash3Float01Chunked: soaHash3Float01Chunked,
  hash3FloatSigned: soaHash3FloatSigned,
  hash3FloatSignedChunked: soaHash3FloatSignedChunked,
  hashValue3: soaHashValue3,
  hashValue3Chunked: soaHashValue3Chunked,
  gradient3: soaGradient3,
  gradient3Chunked: soaGradient3Chunked,
  orbitalSeeds: soaOrbitalSeeds,
  orbitalSeedsChunked: soaOrbitalSeedsChunked,
  morton3D: soaMorton3D,
  morton3DChunked: soaMorton3DChunked,
  jitterPositions: soaJitterPositions,
  jitterPositionsChunked: soaJitterPositionsChunked,
  colorHDR: soaColorHDR,
  colorHDRChunked: soaColorHDRChunked,
  hash64: soaHash64,
  hash64Chunked: soaHash64Chunked,
  State: HashBatchState,
  create: createHashBatch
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
  Scratch: HashScratch,
  acquireScratch: acquireHashScratch,
  releaseScratch: releaseHashScratch,
  createScratchPool: createHashScratchPool,
  stats: poolStats
};

export const states = {
  Batch: HashBatchState,
  create: createHashBatch,
  track: trackHash,
  untrack: untrackHash,
  clearTracked: clearTrackedHash,
  getTracked: getTrackedHash,
  migrateAll: migrateAllHashStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const gpu = {
  flagUpload: flagHashUpload,
  createAttribute: createHashAttribute,
  createGeometry: createHashGeometry,
  createInterleaved: createHashInterleavedBuffer,
  createDataTextureDescriptor: createHashDataTextureDescriptor,
  streamHash: streamHashToAttribute,
  streamFloat: streamHashFloatToAttribute,
  streamColor: streamHashColorToAttribute,
  streamInterleaved: streamHashToInterleaved,
  streamGeometry: streamHashToGeometry
};

export const transfer = {
  toTransferable: hashBatchToTransferable,
  fromTransferable: hashBatchFromTransferable,
  createPacketPool: createHashPacketPool
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createHashStream: createHashStream,
  createHashWorkerPool: createHashWorkerPool,
  runChunked: runHashBatchChunked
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
  dualNumbers: dualNumbers,
  statistics: statistics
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
  integer: integer,
  strings: strings,
  prng: prng,
  spatial: spatial,
  morton: morton,
  combine: combine,
  streaming: streaming,
  domain: domain,
  batch: batch,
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
// 22. FOUNDATION RE-EXPORTS
// ============================================================================
export {
  EPSILON,
  MAX_UNITS,
  INV_2_32,
  FNV_OFFSET32,
  FNV_PRIME32,
  getPrecision,
  setPrecision,
  onPrecisionChange,
  getArrayType,
  yieldToMain,
  chunked,
  chunkedBudget,
  trackHash,
  untrackHash,
  clearTrackedHash,
  getTrackedHash,
  migrateAllHashStates
};

// ============================================================================
// 23. DEFAULT EXPORT
// ============================================================================
export default {
  VERSION,
  EPSILON,
  MAX_UNITS,
  INV_2_32,
  FNV_OFFSET32,
  FNV_PRIME32,
  StaticDrawUsage,
  DynamicDrawUsage,
  StreamDrawUsage,
  Mulberry32,
  SplitMix32,
  XorShift32,
  SFC32,
  PCG32,
  StreamingHasher,
  HashScratch,
  HashBatchState,
  integer,
  strings,
  prng,
  spatial,
  morton,
  combine,
  streaming,
  domain,
  batch,
  pools,
  states,
  precision,
  gpu,
  transfer,
  animation,
  math,
  core,
  namespace,
  createPRNG,
  createPRNGPool,
  createHasher,
  createHasherPool,
  createHashBatch,
  createHashScratchPool,
  createHashPacketPool,
  createHashAttribute,
  createHashGeometry,
  createHashInterleavedBuffer,
  createHashDataTextureDescriptor,
  createFixedStepScheduler,
  createHashStream,
  createHashWorkerPool,
  runHashBatchChunked,
  hashBatchToTransferable,
  hashBatchFromTransferable,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  yieldToMain
};

