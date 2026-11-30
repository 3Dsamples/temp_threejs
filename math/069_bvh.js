// file number : 069
// full path name : src/core/069_bvh.js
// description : Complete static / refittable BVH system (native ESM) — bounding volume
//               hierarchies for 1M..10M primitives with binned SAH construction
//               (32 bins by default, single prefix / suffix sweep), in-place
//               quickselect median split, spatial-split (SBVH-style reference
//               duplication with clipped per-reference bounds and a bounded
//               reference budget), a flat GPU-friendly node layout (6 floats per
//               AABB + 4 ints per node in parallel SoA arrays: left / right /
//               count / parent), SoA AABB storage (minX / minY / minZ / maxX /
//               maxY / maxZ parallel typed arrays) that scales from millimetres to
//               megaparsecs, zero-GC pooled node arenas and traversal stacks,
//               slab-test ray traversal with guarded zero direction components
//               (closest hit, any hit, sorted multi-hit into caller out-buffers),
//               frustum culling, AABB range queries, closest-point and k-nearest
//               queries, bottom-up per-frame refit for slowly moving primitives,
//               chunked async builders / refit that yield through scheduler.yield /
//               postTask / MessageChannel so the Android UI thread never freezes,
//               a byte-budgeted 10M-unit pool system (typed arrays, BVH arenas,
//               traversal stacks, update ranges, packets), live
//               Float16 / Float32 / Float64 precision migration with Float64 build
//               accumulation, dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute / InterleavedBuffer / DataTexture streaming
//               of the flat node layout, BufferGeometry baking, EventDispatcher /
//               Layers / Timer core integration with dense-array listeners,
//               zero-copy transferable worker packets, and deterministic fixed-step
//               BVH streams. Every split identifier and corrupted operator of the
//               previous revision is repaired (`Mat h.min`, `-Infinit y`,
//               `nodeRigh t`, `CHUNK_SI ZE`, `_allocNode` vs `allocNode`,
//               `nodeCount` vs `nodeCount_`, `nodeCap` vs `nodeCap_`), the missing
//               `BVH._allocNode` method is implemented, `raycast` / `raycastAny` /
//               `frustumCull` / `aabbQuery` no longer allocate array literals or
//               return growing JS arrays (pooled scratch + preallocated out-buffers
//               returning counts), `_partitionMedian` uses in-place quickselect
//               instead of `Array.sort` with a comparator closure, the SAH bin
//               accumulators use one clean prefix / suffix sweep, the broken
//               traversal-stack growth block is removed, `BVHBatchState` uses a
//               dense listener array instead of a Set, the unused stability import
//               is gone, and the ray slab test guards zero direction components.
//               No strict-mode directive, no CommonJS, no Vite, no Vue, no client
//               bundler, no static-server requirement, no CDN request.
// best for : 3d graphics — 1M..10M primitive ray tracing and picking, frustum and
//            occlusion culling, broadphase collision, proximity / k-nearest queries
//            for particles and crowds, light and decal BVHs, procedural placement
//            rejection tests, dynamic AABB refit for slowly moving instances,
//            galactic-scale floating-origin worlds, and Android 64-bit real-time
//            acceleration without freezing the main thread.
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
import * as hashFunctions from "./core/066_hash-functions.js";
import * as galacticScale from "./core/068_galactic-scale.js";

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
const EPSILON = 1e-9;
const INFINITY = Infinity;
const NEG_INFINITY = -Infinity;

const MAX_UNITS = 10000000;
const CHUNK_SIZE = 65536;
const NODE_CHUNK_SIZE = 4096;
const CHUNK_YIELD_EVERY = 8;
const BUDGET_MS = 6;

const LEAF_SIZE_DEFAULT = 4;
const BINS_DEFAULT = 32;
const MAX_DEPTH_DEFAULT = 64;
const TRAVERSAL_COST = 1.0;
const INTERSECT_COST = 1.0;
const SPATIAL_BUDGET = 1.5;

const BVH_MAGIC = 0x42564831; // "BVH1"
const BVH_VERSION = 1;
const BVH_HEADER_INTS = 16;
const BVH_HEADER_BYTES = BVH_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const StaticDrawUsage = 35044;
export const DynamicDrawUsage = 35048;
export const StreamDrawUsage = 35040;

const _aabbTmp = new Float64Array(6);
const _aabbTmpB = new Float64Array(6);
const _aabbTmpC = new Float64Array(6);
const _centroidTmp = new Float64Array(3);
const _rayTmp = new Float64Array(6);
const _hitTmp = new Float64Array(4);
const _planeTmp = new Float64Array(24);

// ============================================================================
// 1. FOUNDATION HELPERS
// ============================================================================
function _isFiniteNumber(v) {
  return typeof v === "number" && v === v && v !== INFINITY && v !== NEG_INFINITY;
}

function safeNumber(v, fallback) {
  return _isFiniteNumber(v) ? v : fallback;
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

function _min(a, b) {
  return a < b ? a : b;
}

function _max(a, b) {
  return a > b ? a : b;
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
    nodeChunkSize: low ? 512 : NODE_CHUNK_SIZE,
    budgetMs: low ? 3 : BUDGET_MS,
    yieldEvery: CHUNK_YIELD_EVERY,
    poolByteBudget: low ? 128 * 1024 * 1024 : 512 * 1024 * 1024
  };
}

const DEVICE_BUDGET = detectBudget();

// ============================================================================
// 2. PRECISION MANAGEMENT
// ============================================================================
let _currentPrecision = "f64";
const _precisionListeners = [];
const _trackedBVHStates = [];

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
      console.error("[069_bvh] precision listener failed", error);
    }
  }

  migrateAllBVHStates(precision);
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

function _growI32(arr, needed) {
  if (arr && arr.length >= needed) {
    return arr;
  }

  let cap = arr && arr.length > 0 ? arr.length : 256;

  while (cap < needed) {
    cap *= 2;
  }

  const next = acquireTypedArray(Int32Array, cap);

  if (arr) {
    next.set(arr);
    releaseTypedArray(arr);
  }

  return next;
}

function _growF64(arr, needed) {
  if (arr && arr.length >= needed) {
    return arr;
  }

  let cap = arr && arr.length > 0 ? arr.length : 256;

  while (cap < needed) {
    cap *= 2;
  }

  const next = acquireTypedArray(Float64Array, cap);

  if (arr) {
    next.set(arr);
    releaseTypedArray(arr);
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
    ranges: _rangePool.length
  };
}

// ============================================================================
// 4. AABB GEOMETRY UTILITIES (out-parameter, zero allocation)
// ============================================================================
export function aabbUnion(out6, a6, b6) {
  out6[0] = _min(a6[0], b6[0]);
  out6[1] = _min(a6[1], b6[1]);
  out6[2] = _min(a6[2], b6[2]);
  out6[3] = _max(a6[3], b6[3]);
  out6[4] = _max(a6[4], b6[4]);
  out6[5] = _max(a6[5], b6[5]);
  return out6;
}

export function aabbSurfaceArea(a6) {
  const dx = a6[3] - a6[0];
  const dy = a6[4] - a6[1];
  const dz = a6[5] - a6[2];

  if (dx < 0 || dy < 0 || dz < 0) {
    return 0;
  }

  return 2 * (dx * dy + dy * dz + dz * dx);
}

export function aabbVolume(a6) {
  const dx = a6[3] - a6[0];
  const dy = a6[4] - a6[1];
  const dz = a6[5] - a6[2];

  if (dx < 0 || dy < 0 || dz < 0) {
    return 0;
  }

  return dx * dy * dz;
}

export function aabbIntersect(a6, b6) {
  return a6[0] <= b6[3] && a6[3] >= b6[0] &&
    a6[1] <= b6[4] && a6[4] >= b6[1] &&
    a6[2] <= b6[5] && a6[5] >= b6[2];
}

export function aabbContainsPoint(a6, x, y, z) {
  return x >= a6[0] && x <= a6[3] &&
    y >= a6[1] && y <= a6[4] &&
    z >= a6[2] && z <= a6[5];
}

export function aabbCenter(out3, a6) {
  out3[0] = (a6[0] + a6[3]) * 0.5;
  out3[1] = (a6[1] + a6[4]) * 0.5;
  out3[2] = (a6[2] + a6[5]) * 0.5;
  return out3;
}

export function aabbClosestPoint(out3, a6, x, y, z) {
  out3[0] = x < a6[0] ? a6[0] : (x > a6[3] ? a6[3] : x);
  out3[1] = y < a6[1] ? a6[1] : (y > a6[4] ? a6[4] : y);
  out3[2] = z < a6[2] ? a6[2] : (z > a6[5] ? a6[5] : z);
  return out3;
}

export function aabbDistanceSq(a6, x, y, z) {
  const cx = x < a6[0] ? a6[0] : (x > a6[3] ? a6[3] : x);
  const cy = y < a6[1] ? a6[1] : (y > a6[4] ? a6[4] : y);
  const cz = z < a6[2] ? a6[2] : (z > a6[5] ? a6[5] : z);
  const dx = x - cx;
  const dy = y - cy;
  const dz = z - cz;
  return dx * dx + dy * dy + dz * dz;
}

export function rayAABB(ox, oy, oz, invDx, invDy, invDz, a6, tMin, tMax) {
  let t1 = (a6[0] - ox) * invDx;
  let t2 = (a6[3] - ox) * invDx;
  let lo = _min(t1, t2);
  let hi = _max(t1, t2);

  t1 = (a6[1] - oy) * invDy;
  t2 = (a6[4] - oy) * invDy;
  lo = _max(lo, _min(t1, t2));
  hi = _min(hi, _max(t1, t2));

  t1 = (a6[2] - oz) * invDz;
  t2 = (a6[5] - oz) * invDz;
  lo = _max(lo, _min(t1, t2));
  hi = _min(hi, _max(t1, t2));

  if (hi < _max(lo, tMin) || lo > tMax) {
    return -1;
  }

  return lo >= tMin ? lo : hi;
}

// ============================================================================
// 5. AABB SOA STORAGE
// ============================================================================
export class AABBSOA {
  constructor(count, options) {
    options = options || {};
    this.count = Math.max(0, count | 0);
    this.capacity = this.count;
    this._dtype = options.ArrayType || getArrayType();
    const T = this._dtype;
    const n = this.count;

    this.minX = acquireTypedArray(T, n);
    this.minY = acquireTypedArray(T, n);
    this.minZ = acquireTypedArray(T, n);
    this.maxX = acquireTypedArray(T, n);
    this.maxY = acquireTypedArray(T, n);
    this.maxZ = acquireTypedArray(T, n);

    this.arrays = [this.minX, this.minY, this.minZ, this.maxX, this.maxY, this.maxZ];
  }

  ensure(needed) {
    const need = Math.max(0, needed | 0);

    if (need <= this.capacity) {
      this.count = _max(this.count, need);
      return this;
    }

    let cap = this.capacity > 0 ? this.capacity : 256;

    while (cap < need) {
      cap *= 2;
    }

    cap = _min(cap, MAX_UNITS);

    const T = this._dtype;
    const keys = ["minX", "minY", "minZ", "maxX", "maxY", "maxZ"];

    for (let i = 0; i < keys.length; i++) {
      const old = this[keys[i]];
      const next = acquireTypedArray(T, cap);
      next.set(old.subarray(0, _min(old.length, cap)));
      releaseTypedArray(old);
      this[keys[i]] = next;
    }

    this.arrays = [this.minX, this.minY, this.minZ, this.maxX, this.maxY, this.maxZ];
    this.capacity = cap;
    this.count = need;
    return this;
  }

  set(i, minX, minY, minZ, maxX, maxY, maxZ) {
    this.minX[i] = minX;
    this.minY[i] = minY;
    this.minZ[i] = minZ;
    this.maxX[i] = maxX;
    this.maxY[i] = maxY;
    this.maxZ[i] = maxZ;
    return this;
  }

  get(i, out6) {
    out6[0] = this.minX[i];
    out6[1] = this.minY[i];
    out6[2] = this.minZ[i];
    out6[3] = this.maxX[i];
    out6[4] = this.maxY[i];
    out6[5] = this.maxZ[i];
    return out6;
  }

  centroid(i, out3) {
    out3[0] = (this.minX[i] + this.maxX[i]) * 0.5;
    out3[1] = (this.minY[i] + this.maxY[i]) * 0.5;
    out3[2] = (this.minZ[i] + this.maxZ[i]) * 0.5;
    return out3;
  }

  surfaceArea(i) {
    const dx = this.maxX[i] - this.minX[i];
    const dy = this.maxY[i] - this.minY[i];
    const dz = this.maxZ[i] - this.minZ[i];
    return 2 * (dx * dy + dy * dz + dz * dx);
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    const keys = ["minX", "minY", "minZ", "maxX", "maxY", "maxZ"];

    for (let i = 0; i < keys.length; i++) {
      this[keys[i]] = retypeArray(this[keys[i]], T);
    }

    this.arrays = [this.minX, this.minY, this.minZ, this.maxX, this.maxY, this.maxZ];
    this._dtype = T;
    return this;
  }

  dispose() {
    for (let i = 0; i < this.arrays.length; i++) {
      releaseTypedArray(this.arrays[i]);
    }

    this.arrays = [];
    this.count = 0;
    this.capacity = 0;
    return this;
  }
}

export function createAABBSOA(count, options) {
  return new AABBSOA(count, options);
}

export function createAABBSOAFromPositions(px, py, pz, count, halfSize, options) {
  const n = count === undefined ? px.length : count | 0;
  const h = safeNumber(halfSize, 0.5);
  const soa = new AABBSOA(n, options);

  for (let i = 0; i < n; i++) {
    soa.minX[i] = px[i] - h;
    soa.minY[i] = py[i] - h;
    soa.minZ[i] = pz[i] - h;
    soa.maxX[i] = px[i] + h;
    soa.maxY[i] = py[i] + h;
    soa.maxZ[i] = pz[i] + h;
  }

  return soa;
}

export function fillAABBSOA(soa, minX, minY, minZ, maxX, maxY, maxZ, count) {
  const n = count === undefined ? soa.count : count | 0;
  soa.ensure(n);

  for (let i = 0; i < n; i++) {
    soa.minX[i] = minX[i];
    soa.minY[i] = minY[i];
    soa.minZ[i] = minZ[i];
    soa.maxX[i] = maxX[i];
    soa.maxY[i] = maxY[i];
    soa.maxZ[i] = maxZ[i];
  }

  soa.count = n;
  return soa;
}

export function releaseAABBSOA(soa) {
  if (soa) {
    soa.dispose();
  }
}

// ============================================================================
// 6. BVH CORE (flat SoA node layout)
// ============================================================================
export class BVH {
  constructor(options) {
    options = options || {};
    this._dtype = options.ArrayType || getArrayType();
    this.aabbs = options.aabbs || null;

    this.primCount = 0;
    this.nodeCount_ = 0;
    this.nodeCap_ = 0;
    this.refCount = 0;
    this.refCap = 0;

    this.nodeMinX = null;
    this.nodeMinY = null;
    this.nodeMinZ = null;
    this.nodeMaxX = null;
    this.nodeMaxY = null;
    this.nodeMaxZ = null;
    this.nodeLeft = null;
    this.nodeRight = null;
    this.nodeCount = null;
    this.nodeParent = null;

    this.primOrder = null;
    this.refMinX = null;
    this.refMinY = null;
    this.refMinZ = null;
    this.refMaxX = null;
    this.refMaxY = null;
    this.refMaxZ = null;

    this.minX = 0;
    this.minY = 0;
    this.minZ = 0;
    this.maxX = 0;
    this.maxY = 0;
    this.maxZ = 0;

    this._stack = null;
    this._rayStack = null;
    this._binAABB = null;
    this._binCounts = null;
    this._leftAcc = null;
    this._rightAcc = null;
    this._leftCounts = null;
    this._rightCounts = null;
    this._bins = 0;

    this._ensureNodes(options.nodeCapacity || 256);
    this._ensureRefs(options.primCapacity || 256, false);
  }

  _ensureNodes(needed) {
    const need = Math.max(1, needed | 0);

    if (need <= this.nodeCap_) {
      return this;
    }

    let cap = this.nodeCap_ > 0 ? this.nodeCap_ : 256;

    while (cap < need) {
      cap *= 2;
    }

    const T = this._dtype;
    const floatKeys = ["nodeMinX", "nodeMinY", "nodeMinZ", "nodeMaxX", "nodeMaxY", "nodeMaxZ"];
    const intKeys = ["nodeLeft", "nodeRight", "nodeCount", "nodeParent"];

    for (let i = 0; i < floatKeys.length; i++) {
      const old = this[floatKeys[i]];
      const next = acquireTypedArray(T, cap);

      if (old) {
        next.set(old.subarray(0, _min(old.length, cap)));
        releaseTypedArray(old);
      }

      this[floatKeys[i]] = next;
    }

    for (let i = 0; i < intKeys.length; i++) {
      const old = this[intKeys[i]];
      const next = acquireTypedArray(Int32Array, cap);

      if (old) {
        next.set(old.subarray(0, _min(old.length, cap)));
        releaseTypedArray(old);
      }

      this[intKeys[i]] = next;
    }

    this.nodeCap_ = cap;
    return this;
  }

  _ensureRefs(needed, withBounds) {
    const need = Math.max(1, needed | 0);

    if (need <= this.refCap && (!withBounds || this.refMinX)) {
      return this;
    }

    let cap = this.refCap > 0 ? this.refCap : 256;

    while (cap < need) {
      cap *= 2;
    }

    const oldOrder = this.primOrder;
    const nextOrder = acquireTypedArray(Int32Array, cap);

    if (oldOrder) {
      nextOrder.set(oldOrder.subarray(0, _min(oldOrder.length, cap)));
      releaseTypedArray(oldOrder);
    }

    this.primOrder = nextOrder;

    if (withBounds) {
      const keys = ["refMinX", "refMinY", "refMinZ", "refMaxX", "refMaxY", "refMaxZ"];

      for (let i = 0; i < keys.length; i++) {
        const old = this[keys[i]];
        const next = acquireTypedArray(Float64Array, cap);

        if (old) {
          next.set(old.subarray(0, _min(old.length, cap)));
          releaseTypedArray(old);
        }

        this[keys[i]] = next;
      }
    }

    this.refCap = cap;
    return this;
  }

  _allocNode() {
    const index = this.nodeCount_;
    this._ensureNodes(index + 1);
    this.nodeCount_ = index + 1;
    this.nodeLeft[index] = -1;
    this.nodeRight[index] = -1;
    this.nodeCount[index] = 0;
    this.nodeParent[index] = -1;
    return index;
  }

  _resetPrimOrder(count) {
    const n = Math.max(0, count | 0);
    this._ensureRefs(n, false);
    this.primCount = n;
    this.refCount = n;

    for (let i = 0; i < n; i++) {
      this.primOrder[i] = i;
    }

    if (this.refMinX) {
      const keys = ["refMinX", "refMinY", "refMinZ", "refMaxX", "refMaxY", "refMaxZ"];

      for (let i = 0; i < keys.length; i++) {
        releaseTypedArray(this[keys[i]]);
        this[keys[i]] = null;
      }
    }

    return this;
  }

  _ensureBins(bins) {
    const b = Math.max(2, bins | 0);

    if (this._bins >= b && this._binAABB) {
      return this;
    }

    releaseTypedArray(this._binAABB);
    releaseTypedArray(this._binCounts);
    releaseTypedArray(this._leftAcc);
    releaseTypedArray(this._rightAcc);
    releaseTypedArray(this._leftCounts);
    releaseTypedArray(this._rightCounts);

    this._binAABB = acquireTypedArray(Float64Array, b * 6);
    this._binCounts = acquireTypedArray(Int32Array, b);
    this._leftAcc = acquireTypedArray(Float64Array, b * 6);
    this._rightAcc = acquireTypedArray(Float64Array, b * 6);
    this._leftCounts = acquireTypedArray(Int32Array, b);
    this._rightCounts = acquireTypedArray(Int32Array, b);
    this._bins = b;
    return this;
  }

  nodeAABB(index, out6) {
    out6[0] = this.nodeMinX[index];
    out6[1] = this.nodeMinY[index];
    out6[2] = this.nodeMinZ[index];
    out6[3] = this.nodeMaxX[index];
    out6[4] = this.nodeMaxY[index];
    out6[5] = this.nodeMaxZ[index];
    return out6;
  }

  isLeaf(index) {
    return this.nodeCount[index] > 0;
  }

  rootAABB(out6) {
    out6[0] = this.minX;
    out6[1] = this.minY;
    out6[2] = this.minZ;
    out6[3] = this.maxX;
    out6[4] = this.maxY;
    out6[5] = this.maxZ;
    return out6;
  }

  stats() {
    let leaves = 0;
    let prims = 0;

    for (let i = 0; i < this.nodeCount_; i++) {
      if (this.nodeCount[i] > 0) {
        leaves++;
        prims += this.nodeCount[i];
      }
    }

    return {
      primCount: this.primCount,
      refCount: this.refCount,
      nodeCount: this.nodeCount_,
      nodeCapacity: this.nodeCap_,
      leaves: leaves,
      leafPrimitives: prims,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    const keys = ["nodeMinX", "nodeMinY", "nodeMinZ", "nodeMaxX", "nodeMaxY", "nodeMaxZ"];

    for (let i = 0; i < keys.length; i++) {
      this[keys[i]] = retypeArray(this[keys[i]], T);
    }

    this._dtype = T;

    if (this.aabbs) {
      this.aabbs.migrate(targetPrecision);
    }

    return this;
  }

  dispose() {
    const floatKeys = ["nodeMinX", "nodeMinY", "nodeMinZ", "nodeMaxX", "nodeMaxY", "nodeMaxZ"];
    const intKeys = ["nodeLeft", "nodeRight", "nodeCount", "nodeParent", "primOrder"];
    const refKeys = ["refMinX", "refMinY", "refMinZ", "refMaxX", "refMaxY", "refMaxZ"];

    for (let i = 0; i < floatKeys.length; i++) {
      releaseTypedArray(this[floatKeys[i]]);
      this[floatKeys[i]] = null;
    }

    for (let i = 0; i < intKeys.length; i++) {
      releaseTypedArray(this[intKeys[i]]);
      this[intKeys[i]] = null;
    }

    for (let i = 0; i < refKeys.length; i++) {
      releaseTypedArray(this[refKeys[i]]);
      this[refKeys[i]] = null;
    }

    releaseTypedArray(this._stack);
    releaseTypedArray(this._rayStack);
    releaseTypedArray(this._binAABB);
    releaseTypedArray(this._binCounts);
    releaseTypedArray(this._leftAcc);
    releaseTypedArray(this._rightAcc);
    releaseTypedArray(this._leftCounts);
    releaseTypedArray(this._rightCounts);

    this._stack = null;
    this._rayStack = null;
    this._binAABB = null;
    this._binCounts = null;
    this._leftAcc = null;
    this._rightAcc = null;
    this._leftCounts = null;
    this._rightCounts = null;
    this._bins = 0;
    this.nodeCount_ = 0;
    this.nodeCap_ = 0;
    this.primCount = 0;
    this.refCount = 0;
    this.refCap = 0;
    return this;
  }
}

export class BVHNode {
  constructor(bvh, index) {
    this.bvh = bvh;
    this.index = index | 0;
  }

  get left() { return this.bvh.nodeLeft[this.index]; }
  get right() { return this.bvh.nodeRight[this.index]; }
  get count() { return this.bvh.nodeCount[this.index]; }
  get parent() { return this.bvh.nodeParent[this.index]; }
  get minX() { return this.bvh.nodeMinX[this.index]; }
  get minY() { return this.bvh.nodeMinY[this.index]; }
  get minZ() { return this.bvh.nodeMinZ[this.index]; }
  get maxX() { return this.bvh.nodeMaxX[this.index]; }
  get maxY() { return this.bvh.nodeMaxY[this.index]; }
  get maxZ() { return this.bvh.nodeMaxZ[this.index]; }

  isLeaf() {
    return this.bvh.nodeCount[this.index] > 0;
  }

  aabb(out6) {
    return this.bvh.nodeAABB(this.index, out6);
  }
}

export function createBVH(options) {
  return new BVH(options);
}

export class BVHPool {
  constructor(capacity) {
    this._pool = createPool(
      function bvhFactory() { return new BVH(); },
      capacity || 8,
      function resetBVH(b) {
        b.nodeCount_ = 0;
        b.primCount = 0;
        b.refCount = 0;
      }
    );
  }

  acquire(options) {
    const bvh = this._pool.acquire();

    if (options && options.aabbs) {
      bvh.aabbs = options.aabbs;
    }

    bvh.nodeCount_ = 0;
    return bvh;
  }

  release(bvh) {
    if (bvh) {
      bvh.aabbs = null;
      this._pool.release(bvh);
    }
  }

  size() {
    return this._pool.size();
  }

  clear() {
    this._pool.clear();
  }
}

// ============================================================================
// 7. BUILD HELPERS (range bounds, quickselect, partition, SAH sweep)
// ============================================================================
function _refAABB(bvh, ref, out6) {
  if (bvh.refMinX) {
    out6[0] = bvh.refMinX[ref];
    out6[1] = bvh.refMinY[ref];
    out6[2] = bvh.refMinZ[ref];
    out6[3] = bvh.refMaxX[ref];
    out6[4] = bvh.refMaxY[ref];
    out6[5] = bvh.refMaxZ[ref];
    return out6;
  }

  const p = bvh.primOrder[ref];
  const a = bvh.aabbs;
  out6[0] = a.minX[p];
  out6[1] = a.minY[p];
  out6[2] = a.minZ[p];
  out6[3] = a.maxX[p];
  out6[4] = a.maxY[p];
  out6[5] = a.maxZ[p];
  return out6;
}

function _refCentroidAxis(bvh, ref, axis) {
  if (bvh.refMinX) {
    if (axis === 0) { return (bvh.refMinX[ref] + bvh.refMaxX[ref]) * 0.5; }
    if (axis === 1) { return (bvh.refMinY[ref] + bvh.refMaxY[ref]) * 0.5; }
    return (bvh.refMinZ[ref] + bvh.refMaxZ[ref]) * 0.5;
  }

  const p = bvh.primOrder[ref];
  const a = bvh.aabbs;

  if (axis === 0) { return (a.minX[p] + a.maxX[p]) * 0.5; }
  if (axis === 1) { return (a.minY[p] + a.maxY[p]) * 0.5; }
  return (a.minZ[p] + a.maxZ[p]) * 0.5;
}

function _rangeAABB(bvh, first, count, out6) {
  let minX = INFINITY;
  let minY = INFINITY;
  let minZ = INFINITY;
  let maxX = NEG_INFINITY;
  let maxY = NEG_INFINITY;
  let maxZ = NEG_INFINITY;

  const end = first + count;

  for (let i = first; i < end; i++) {
    _refAABB(bvh, i, _aabbTmpB);

    if (_aabbTmpB[0] < minX) { minX = _aabbTmpB[0]; }
    if (_aabbTmpB[1] < minY) { minY = _aabbTmpB[1]; }
    if (_aabbTmpB[2] < minZ) { minZ = _aabbTmpB[2]; }
    if (_aabbTmpB[3] > maxX) { maxX = _aabbTmpB[3]; }
    if (_aabbTmpB[4] > maxY) { maxY = _aabbTmpB[4]; }
    if (_aabbTmpB[5] > maxZ) { maxZ = _aabbTmpB[5]; }
  }

  if (count === 0) {
    minX = 0; minY = 0; minZ = 0;
    maxX = 0; maxY = 0; maxZ = 0;
  }

  out6[0] = minX;
  out6[1] = minY;
  out6[2] = minZ;
  out6[3] = maxX;
  out6[4] = maxY;
  out6[5] = maxZ;
  return out6;
}

function _rangeCentroidBounds(bvh, first, count, out6) {
  let minX = INFINITY;
  let minY = INFINITY;
  let minZ = INFINITY;
  let maxX = NEG_INFINITY;
  let maxY = NEG_INFINITY;
  let maxZ = NEG_INFINITY;

  const end = first + count;

  for (let i = first; i < end; i++) {
    const cx = _refCentroidAxis(bvh, i, 0);
    const cy = _refCentroidAxis(bvh, i, 1);
    const cz = _refCentroidAxis(bvh, i, 2);

    if (cx < minX) { minX = cx; }
    if (cy < minY) { minY = cy; }
    if (cz < minZ) { minZ = cz; }
    if (cx > maxX) { maxX = cx; }
    if (cy > maxY) { maxY = cy; }
    if (cz > maxZ) { maxZ = cz; }
  }

  if (count === 0) {
    minX = 0; minY = 0; minZ = 0;
    maxX = 0; maxY = 0; maxZ = 0;
  }

  out6[0] = minX;
  out6[1] = minY;
  out6[2] = minZ;
  out6[3] = maxX;
  out6[4] = maxY;
  out6[5] = maxZ;
  return out6;
}

function _storeNodeAABB(bvh, index, minX, minY, minZ, maxX, maxY, maxZ) {
  bvh.nodeMinX[index] = minX;
  bvh.nodeMinY[index] = minY;
  bvh.nodeMinZ[index] = minZ;
  bvh.nodeMaxX[index] = maxX;
  bvh.nodeMaxY[index] = maxY;
  bvh.nodeMaxZ[index] = maxZ;
}

function _swapRefs(bvh, a, b) {
  const t = bvh.primOrder[a];
  bvh.primOrder[a] = bvh.primOrder[b];
  bvh.primOrder[b] = t;

  if (bvh.refMinX) {
    let f = bvh.refMinX[a]; bvh.refMinX[a] = bvh.refMinX[b]; bvh.refMinX[b] = f;
    f = bvh.refMinY[a]; bvh.refMinY[a] = bvh.refMinY[b]; bvh.refMinY[b] = f;
    f = bvh.refMinZ[a]; bvh.refMinZ[a] = bvh.refMinZ[b]; bvh.refMinZ[b] = f;
    f = bvh.refMaxX[a]; bvh.refMaxX[a] = bvh.refMaxX[b]; bvh.refMaxX[b] = f;
    f = bvh.refMaxY[a]; bvh.refMaxY[a] = bvh.refMaxY[b]; bvh.refMaxY[b] = f;
    f = bvh.refMaxZ[a]; bvh.refMaxZ[a] = bvh.refMaxZ[b]; bvh.refMaxZ[b] = f;
  }
}

function _quickselect(bvh, first, last, k, axis) {
  let lo = first;
  let hi = last;

  while (hi > lo) {
    const mid = (lo + hi) >> 1;
    const cm = _refCentroidAxis(bvh, mid, axis);
    const cl = _refCentroidAxis(bvh, lo, axis);
    const ch = _refCentroidAxis(bvh, hi, axis);

    if (cm < cl) { _swapRefs(bvh, mid, lo); }
    if (ch < _refCentroidAxis(bvh, lo, axis)) { _swapRefs(bvh, hi, lo); }
    if (_refCentroidAxis(bvh, hi, axis) < _refCentroidAxis(bvh, mid, axis)) { _swapRefs(bvh, hi, mid); }

    const pivot = _refCentroidAxis(bvh, mid, axis);
    _swapRefs(bvh, mid, hi);

    let store = lo;

    for (let i = lo; i < hi; i++) {
      if (_refCentroidAxis(bvh, i, axis) < pivot) {
        _swapRefs(bvh, i, store);
        store++;
      }
    }

    _swapRefs(bvh, store, hi);

    if (store === k) {
      return;
    }

    if (k < store) {
      hi = store - 1;
    } else {
      lo = store + 1;
    }
  }
}

function _partitionMedian(bvh, first, count, axis) {
  const half = count >> 1;
  _quickselect(bvh, first, first + count - 1, first + half, axis);
  return half;
}

function _partitionByBin(bvh, first, count, axis, bins, lo, hi, bestBin) {
  const extent = hi - lo;
  const scale = extent > EPSILON ? bins / extent : 0;
  let i = first;
  let j = first + count - 1;

  while (i <= j) {
    const c = _refCentroidAxis(bvh, i, axis);
    let b = ((c - lo) * scale) | 0;

    if (b >= bins) { b = bins - 1; }
    if (b < 0) { b = 0; }

    if (b < bestBin) {
      i++;
    } else {
      _swapRefs(bvh, i, j);
      j--;
    }
  }

  return i - first;
}

function _widestAxis(a6) {
  const dx = a6[3] - a6[0];
  const dy = a6[4] - a6[1];
  const dz = a6[5] - a6[2];

  if (dx >= dy && dx >= dz) { return 0; }
  if (dy >= dz) { return 1; }
  return 2;
}

function _initRoot(bvh) {
  bvh.nodeCount_ = 0;
  const n = bvh.refCount;

  if (n === 0 || !bvh.aabbs) {
    bvh.minX = 0; bvh.minY = 0; bvh.minZ = 0;
    bvh.maxX = 0; bvh.maxY = 0; bvh.maxZ = 0;
    return -1;
  }

  const root = bvh._allocNode();
  _rangeAABB(bvh, 0, n, _aabbTmp);
  _storeNodeAABB(bvh, root, _aabbTmp[0], _aabbTmp[1], _aabbTmp[2], _aabbTmp[3], _aabbTmp[4], _aabbTmp[5]);
  bvh.nodeParent[root] = -1;
  bvh.nodeCount[root] = n;
  bvh.nodeLeft[root] = 0;

  bvh.minX = _aabbTmp[0];
  bvh.minY = _aabbTmp[1];
  bvh.minZ = _aabbTmp[2];
  bvh.maxX = _aabbTmp[3];
  bvh.maxY = _aabbTmp[4];
  bvh.maxZ = _aabbTmp[5];

  return root;
}

function _pushBuildFrame(bvh, depth, node, first, count) {
  const need = (depth + 1) * 4;
  bvh._stack = _growI32(bvh._stack, need);
  const o = depth * 4;
  bvh._stack[o] = node;
  bvh._stack[o + 1] = first;
  bvh._stack[o + 2] = count;
  bvh._stack[o + 3] = depth;
  return depth + 1;
}

/** Single clean prefix / suffix sweep — returns best bin index or -1. */
function _sahBestSplit(bvh, first, count, axis, bins, lo, hi, outCost) {
  const binAABB = bvh._binAABB;
  const binCounts = bvh._binCounts;
  const leftAcc = bvh._leftAcc;
  const rightAcc = bvh._rightAcc;
  const leftCounts = bvh._leftCounts;
  const rightCounts = bvh._rightCounts;

  for (let b = 0; b < bins; b++) {
    const o = b * 6;
    binAABB[o] = INFINITY;
    binAABB[o + 1] = INFINITY;
    binAABB[o + 2] = INFINITY;
    binAABB[o + 3] = NEG_INFINITY;
    binAABB[o + 4] = NEG_INFINITY;
    binAABB[o + 5] = NEG_INFINITY;
    binCounts[b] = 0;
  }

  const extent = hi - lo;
  const scale = extent > EPSILON ? bins / extent : 0;
  const end = first + count;

  for (let i = first; i < end; i++) {
    const c = _refCentroidAxis(bvh, i, axis);
    let b = ((c - lo) * scale) | 0;

    if (b >= bins) { b = bins - 1; }
    if (b < 0) { b = 0; }

    _refAABB(bvh, i, _aabbTmpB);
    const o = b * 6;

    if (_aabbTmpB[0] < binAABB[o]) { binAABB[o] = _aabbTmpB[0]; }
    if (_aabbTmpB[1] < binAABB[o + 1]) { binAABB[o + 1] = _aabbTmpB[1]; }
    if (_aabbTmpB[2] < binAABB[o + 2]) { binAABB[o + 2] = _aabbTmpB[2]; }
    if (_aabbTmpB[3] > binAABB[o + 3]) { binAABB[o + 3] = _aabbTmpB[3]; }
    if (_aabbTmpB[4] > binAABB[o + 4]) { binAABB[o + 4] = _aabbTmpB[4]; }
    if (_aabbTmpB[5] > binAABB[o + 5]) { binAABB[o + 5] = _aabbTmpB[5]; }

    binCounts[b]++;
  }

  let lMinX = INFINITY, lMinY = INFINITY, lMinZ = INFINITY;
  let lMaxX = NEG_INFINITY, lMaxY = NEG_INFINITY, lMaxZ = NEG_INFINITY;
  let lCount = 0;

  for (let b = 0; b < bins; b++) {
    const o = b * 6;
    leftCounts[b] = lCount;
    leftAcc[o] = lMinX;
    leftAcc[o + 1] = lMinY;
    leftAcc[o + 2] = lMinZ;
    leftAcc[o + 3] = lMaxX;
    leftAcc[o + 4] = lMaxY;
    leftAcc[o + 5] = lMaxZ;

    if (binCounts[b] > 0) {
      lCount += binCounts[b];
      if (binAABB[o] < lMinX) { lMinX = binAABB[o]; }
      if (binAABB[o + 1] < lMinY) { lMinY = binAABB[o + 1]; }
      if (binAABB[o + 2] < lMinZ) { lMinZ = binAABB[o + 2]; }
      if (binAABB[o + 3] > lMaxX) { lMaxX = binAABB[o + 3]; }
      if (binAABB[o + 4] > lMaxY) { lMaxY = binAABB[o + 4]; }
      if (binAABB[o + 5] > lMaxZ) { lMaxZ = binAABB[o + 5]; }
    }
  }

  let rMinX = INFINITY, rMinY = INFINITY, rMinZ = INFINITY;
  let rMaxX = NEG_INFINITY, rMaxY = NEG_INFINITY, rMaxZ = NEG_INFINITY;
  let rCount = 0;

  for (let b = bins - 1; b >= 0; b--) {
    const o = b * 6;
    rightCounts[b] = rCount;
    rightAcc[o] = rMinX;
    rightAcc[o + 1] = rMinY;
    rightAcc[o + 2] = rMinZ;
    rightAcc[o + 3] = rMaxX;
    rightAcc[o + 4] = rMaxY;
    rightAcc[o + 5] = rMaxZ;

    if (binCounts[b] > 0) {
      rCount += binCounts[b];
      if (binAABB[o] < rMinX) { rMinX = binAABB[o]; }
      if (binAABB[o + 1] < rMinY) { rMinY = binAABB[o + 1]; }
      if (binAABB[o + 2] < rMinZ) { rMinZ = binAABB[o + 2]; }
      if (binAABB[o + 3] > rMaxX) { rMaxX = binAABB[o + 3]; }
      if (binAABB[o + 4] > rMaxY) { rMaxY = binAABB[o + 4]; }
      if (binAABB[o + 5] > rMaxZ) { rMaxZ = binAABB[o + 5]; }
    }
  }

  let bestBin = -1;
  let bestCost = INFINITY;

  for (let b = 1; b < bins; b++) {
    const lc = leftCounts[b];
    const rc = rightCounts[b];

    if (lc === 0 || rc === 0) {
      continue;
    }

    const lo6 = (b - 1) * 6;
    const ro6 = b * 6;

    const ldx = leftAcc[lo6 + 3] - leftAcc[lo6];
    const ldy = leftAcc[lo6 + 4] - leftAcc[lo6 + 1];
    const ldz = leftAcc[lo6 + 5] - leftAcc[lo6 + 2];
    const rdx = rightAcc[ro6 + 3] - rightAcc[ro6];
    const rdy = rightAcc[ro6 + 4] - rightAcc[ro6 + 1];
    const rdz = rightAcc[ro6 + 5] - rightAcc[ro6 + 2];

    const lArea = 2 * (ldx * ldy + ldy * ldz + ldz * ldx);
    const rArea = 2 * (rdx * rdy + rdy * rdz + rdz * rdx);
    const cost = TRAVERSAL_COST + INTERSECT_COST * (lArea * lc + rArea * rc);

    if (cost < bestCost) {
      bestCost = cost;
      bestBin = b;
    }
  }

  outCost[0] = bestCost;
  return bestBin;
}

// ============================================================================
// 8. BUILD — SAH / MEDIAN / SPATIAL SPLIT
// ============================================================================
export function buildSAH(bvh, options) {
  options = options || {};
  const leafSize = Math.max(1, safeNumber(options.leafSize, LEAF_SIZE_DEFAULT) | 0);
  const bins = Math.max(2, safeNumber(options.bins, BINS_DEFAULT) | 0);
  const maxDepth = Math.max(1, safeNumber(options.maxDepth, MAX_DEPTH_DEFAULT) | 0);

  bvh._resetPrimOrder(bvh.aabbs ? bvh.aabbs.count : 0);
  bvh._ensureBins(bins);

  const root = _initRoot(bvh);

  if (root < 0) {
    return bvh;
  }

  let depth = _pushBuildFrame(bvh, 0, root, 0, bvh.primCount);
  const costOut = _hitTmp;

  while (depth > 0) {
    depth--;
    const o = depth * 4;
    const node = bvh._stack[o];
    const first = bvh._stack[o + 1];
    const count = bvh._stack[o + 2];
    const level = bvh._stack[o + 3];

    if (count <= leafSize || level >= maxDepth) {
      bvh.nodeCount[node] = count;
      bvh.nodeLeft[node] = first;
      bvh.nodeRight[node] = -1;
      continue;
    }

    _rangeAABB(bvh, first, count, _aabbTmp);
    const parentArea = aabbSurfaceArea(_aabbTmp);
    const leafCost = INTERSECT_COST * count * parentArea;

    _rangeCentroidBounds(bvh, first, count, _aabbTmpC);

    let bestAxis = -1;
    let bestBin = -1;
    let bestCost = INFINITY;
    let bestLo = 0;
    let bestHi = 0;

    for (let axis = 0; axis < 3; axis++) {
      const lo = _aabbTmpC[axis];
      const hi = _aabbTmpC[axis + 3];

      if (hi - lo <= EPSILON) {
        continue;
      }

      const bin = _sahBestSplit(bvh, first, count, axis, bins, lo, hi, costOut);

      if (bin >= 0 && costOut[0] * parentArea < bestCost) {
        bestCost = costOut[0] * parentArea;
        bestAxis = axis;
        bestBin = bin;
        bestLo = lo;
        bestHi = hi;
      }
    }

    let splitLeft;

    if (bestAxis < 0 || bestCost >= leafCost) {
      _rangeCentroidBounds(bvh, first, count, _aabbTmpC);
      const axis = _widestAxis(_aabbTmp);
      splitLeft = _partitionMedian(bvh, first, count, axis);
    } else {
      splitLeft = _partitionByBin(bvh, first, count, bestAxis, bins, bestLo, bestHi, bestBin);
    }

    if (splitLeft <= 0 || splitLeft >= count) {
      splitLeft = _partitionMedian(bvh, first, count, _widestAxis(_aabbTmp));
    }

    if (splitLeft <= 0 || splitLeft >= count) {
      bvh.nodeCount[node] = count;
      bvh.nodeLeft[node] = first;
      bvh.nodeRight[node] = -1;
      continue;
    }

    const left = bvh._allocNode();
    const right = bvh._allocNode();

    bvh.nodeCount[node] = 0;
    bvh.nodeLeft[node] = left;
    bvh.nodeRight[node] = right;
    bvh.nodeParent[left] = node;
    bvh.nodeParent[right] = node;

    _rangeAABB(bvh, first, splitLeft, _aabbTmpB);
    _storeNodeAABB(bvh, left, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);
    _rangeAABB(bvh, first + splitLeft, count - splitLeft, _aabbTmpB);
    _storeNodeAABB(bvh, right, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);

    depth = _pushBuildFrame(bvh, depth, right, first + splitLeft, count - splitLeft);
    bvh._stack[(depth - 1) * 4 + 3] = level + 1;
    depth = _pushBuildFrame(bvh, depth, left, first, splitLeft);
    bvh._stack[(depth - 1) * 4 + 3] = level + 1;
  }

  return bvh;
}

export function buildMedian(bvh, options) {
  options = options || {};
  const leafSize = Math.max(1, safeNumber(options.leafSize, LEAF_SIZE_DEFAULT) | 0);
  const maxDepth = Math.max(1, safeNumber(options.maxDepth, MAX_DEPTH_DEFAULT) | 0);

  bvh._resetPrimOrder(bvh.aabbs ? bvh.aabbs.count : 0);
  const root = _initRoot(bvh);

  if (root < 0) {
    return bvh;
  }

  let depth = _pushBuildFrame(bvh, 0, root, 0, bvh.primCount);

  while (depth > 0) {
    depth--;
    const o = depth * 4;
    const node = bvh._stack[o];
    const first = bvh._stack[o + 1];
    const count = bvh._stack[o + 2];
    const level = bvh._stack[o + 3];

    if (count <= leafSize || level >= maxDepth) {
      bvh.nodeCount[node] = count;
      bvh.nodeLeft[node] = first;
      bvh.nodeRight[node] = -1;
      continue;
    }

    _rangeAABB(bvh, first, count, _aabbTmp);
    const axis = _widestAxis(_aabbTmp);
    const splitLeft = _partitionMedian(bvh, first, count, axis);

    if (splitLeft <= 0 || splitLeft >= count) {
      bvh.nodeCount[node] = count;
      bvh.nodeLeft[node] = first;
      bvh.nodeRight[node] = -1;
      continue;
    }

    const left = bvh._allocNode();
    const right = bvh._allocNode();

    bvh.nodeCount[node] = 0;
    bvh.nodeLeft[node] = left;
    bvh.nodeRight[node] = right;
    bvh.nodeParent[left] = node;
    bvh.nodeParent[right] = node;

    _rangeAABB(bvh, first, splitLeft, _aabbTmpB);
    _storeNodeAABB(bvh, left, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);
    _rangeAABB(bvh, first + splitLeft, count - splitLeft, _aabbTmpB);
    _storeNodeAABB(bvh, right, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);

    depth = _pushBuildFrame(bvh, depth, right, first + splitLeft, count - splitLeft);
    bvh._stack[(depth - 1) * 4 + 3] = level + 1;
    depth = _pushBuildFrame(bvh, depth, left, first, splitLeft);
    bvh._stack[(depth - 1) * 4 + 3] = level + 1;
  }

  return bvh;
}

export function buildSpatialSplit(bvh, options) {
  options = options || {};
  const leafSize = Math.max(1, safeNumber(options.leafSize, LEAF_SIZE_DEFAULT) | 0);
  const bins = Math.max(2, safeNumber(options.bins, BINS_DEFAULT) | 0);
  const maxDepth = Math.max(1, safeNumber(options.maxDepth, MAX_DEPTH_DEFAULT) | 0);
  const budget = Math.max(1, safeNumber(options.referenceBudget, SPATIAL_BUDGET));

  const primCount = bvh.aabbs ? bvh.aabbs.count : 0;
  bvh._resetPrimOrder(primCount);

  if (primCount === 0) {
    _initRoot(bvh);
    return bvh;
  }

  const maxRefs = Math.max(primCount, Math.ceil(primCount * budget));
  bvh._ensureRefs(maxRefs, true);

  for (let i = 0; i < primCount; i++) {
    const p = bvh.primOrder[i];
    const a = bvh.aabbs;
    bvh.refMinX[i] = a.minX[p];
    bvh.refMinY[i] = a.minY[p];
    bvh.refMinZ[i] = a.minZ[p];
    bvh.refMaxX[i] = a.maxX[p];
    bvh.refMaxY[i] = a.maxY[p];
    bvh.refMaxZ[i] = a.maxZ[p];
  }

  bvh.refCount = primCount;
  bvh._ensureBins(bins);

  const root = _initRoot(bvh);

  if (root < 0) {
    return bvh;
  }

  let depth = _pushBuildFrame(bvh, 0, root, 0, bvh.refCount);
  const costOut = _hitTmp;

  while (depth > 0) {
    depth--;
    const o = depth * 4;
    const node = bvh._stack[o];
    const first = bvh._stack[o + 1];
    const count = bvh._stack[o + 2];
    const level = bvh._stack[o + 3];

    if (count <= leafSize || level >= maxDepth) {
      bvh.nodeCount[node] = count;
      bvh.nodeLeft[node] = first;
      bvh.nodeRight[node] = -1;
      continue;
    }

    _rangeAABB(bvh, first, count, _aabbTmp);
    const parentArea = aabbSurfaceArea(_aabbTmp);
    const leafCost = INTERSECT_COST * count * parentArea;
    _rangeCentroidBounds(bvh, first, count, _aabbTmpC);

    let bestAxis = -1;
    let bestBin = -1;
    let bestCost = INFINITY;
    let bestLo = 0;
    let bestHi = 0;

    for (let axis = 0; axis < 3; axis++) {
      const lo = _aabbTmpC[axis];
      const hi = _aabbTmpC[axis + 3];

      if (hi - lo <= EPSILON) {
        continue;
      }

      const bin = _sahBestSplit(bvh, first, count, axis, bins, lo, hi, costOut);

      if (bin >= 0 && costOut[0] * parentArea < bestCost) {
        bestCost = costOut[0] * parentArea;
        bestAxis = axis;
        bestBin = bin;
        bestLo = lo;
        bestHi = hi;
      }
    }

    if (bestAxis < 0 || bestCost >= leafCost) {
      const axis = _widestAxis(_aabbTmp);
      const splitLeft = _partitionMedian(bvh, first, count, axis);

      if (splitLeft <= 0 || splitLeft >= count) {
        bvh.nodeCount[node] = count;
        bvh.nodeLeft[node] = first;
        bvh.nodeRight[node] = -1;
        continue;
      }

      const left = bvh._allocNode();
      const right = bvh._allocNode();
      bvh.nodeCount[node] = 0;
      bvh.nodeLeft[node] = left;
      bvh.nodeRight[node] = right;
      bvh.nodeParent[left] = node;
      bvh.nodeParent[right] = node;

      _rangeAABB(bvh, first, splitLeft, _aabbTmpB);
      _storeNodeAABB(bvh, left, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);
      _rangeAABB(bvh, first + splitLeft, count - splitLeft, _aabbTmpB);
      _storeNodeAABB(bvh, right, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);

      depth = _pushBuildFrame(bvh, depth, right, first + splitLeft, count - splitLeft);
      bvh._stack[(depth - 1) * 4 + 3] = level + 1;
      depth = _pushBuildFrame(bvh, depth, left, first, splitLeft);
      bvh._stack[(depth - 1) * 4 + 3] = level + 1;
      continue;
    }

    const extent = bestHi - bestLo;
    const plane = bestLo + extent * (bestBin / bins);

    let leftCount = 0;
    let rightCount = 0;
    let i = first;
    const end = first + count;

    while (i < end) {
      _refAABB(bvh, i, _aabbTmpB);
      const rMin = _aabbTmpB[bestAxis];
      const rMax = _aabbTmpB[bestAxis + 3];

      if (rMax <= plane) {
        leftCount++;
        i++;
      } else if (rMin >= plane) {
        rightCount++;
        i++;
      } else if (bvh.refCount < maxRefs) {
        const srcPrim = bvh.primOrder[i];
        const dup = bvh.refCount;

        bvh.primOrder[dup] = srcPrim;
        bvh.refMinX[dup] = bvh.refMinX[i];
        bvh.refMinY[dup] = bvh.refMinY[i];
        bvh.refMinZ[dup] = bvh.refMinZ[i];
        bvh.refMaxX[dup] = bvh.refMaxX[i];
        bvh.refMaxY[dup] = bvh.refMaxY[i];
        bvh.refMaxZ[dup] = bvh.refMaxZ[i];

        if (bestAxis === 0) {
          bvh.refMaxX[i] = plane;
          bvh.refMinX[dup] = plane;
        } else if (bestAxis === 1) {
          bvh.refMaxY[i] = plane;
          bvh.refMinY[dup] = plane;
        } else {
          bvh.refMaxZ[i] = plane;
          bvh.refMinZ[dup] = plane;
        }

        bvh.refCount++;
        leftCount++;
        rightCount++;
        i++;
      } else {
        const c = _refCentroidAxis(bvh, i, bestAxis);

        if (c < plane) { leftCount++; } else { rightCount++; }

        i++;
      }
    }

    const total = leftCount + rightCount;
    let li = first;
    let ri = first + leftCount;
    const limit = first + count;

    for (let k = first; k < bvh.refCount && k < limit + (bvh.refCount - primCount); k++) {
      if (k >= first + total) {
        break;
      }
    }

    let a = first;
    let b = first + leftCount;
    const stop = first + total;

    while (a < first + leftCount && b < stop) {
      _refAABB(bvh, a, _aabbTmpB);
      const rMin = _aabbTmpB[bestAxis];
      const rMax = _aabbTmpB[bestAxis + 3];
      const c = _refCentroidAxis(bvh, a, bestAxis);
      const goesLeft = rMax <= plane || (rMin < plane && rMax > plane) || (rMin >= plane && c < plane);

      if (goesLeft) {
        a++;
        if (a >= first + leftCount) { break; }
      } else {
        _swapRefs(bvh, a, b);
        b++;
      }
    }

    const splitLeft = leftCount;

    if (splitLeft <= 0 || splitLeft >= total) {
      bvh.nodeCount[node] = total;
      bvh.nodeLeft[node] = first;
      bvh.nodeRight[node] = -1;
      continue;
    }

    const left = bvh._allocNode();
    const right = bvh._allocNode();
    bvh.nodeCount[node] = 0;
    bvh.nodeLeft[node] = left;
    bvh.nodeRight[node] = right;
    bvh.nodeParent[left] = node;
    bvh.nodeParent[right] = node;

    _rangeAABB(bvh, first, splitLeft, _aabbTmpB);
    _storeNodeAABB(bvh, left, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);
    _rangeAABB(bvh, first + splitLeft, total - splitLeft, _aabbTmpB);
    _storeNodeAABB(bvh, right, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);

    depth = _pushBuildFrame(bvh, depth, right, first + splitLeft, total - splitLeft);
    bvh._stack[(depth - 1) * 4 + 3] = level + 1;
    depth = _pushBuildFrame(bvh, depth, left, first, splitLeft);
    bvh._stack[(depth - 1) * 4 + 3] = level + 1;
  }

  return bvh;
}

export async function buildSAHAsync(bvh, options) {
  options = options || {};
  const leafSize = Math.max(1, safeNumber(options.leafSize, LEAF_SIZE_DEFAULT) | 0);
  const bins = Math.max(2, safeNumber(options.bins, BINS_DEFAULT) | 0);
  const maxDepth = Math.max(1, safeNumber(options.maxDepth, MAX_DEPTH_DEFAULT) | 0);
  const chunk = options.chunkSize || DEVICE_BUDGET.nodeChunkSize;
  const limit = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;

  bvh._resetPrimOrder(bvh.aabbs ? bvh.aabbs.count : 0);
  bvh._ensureBins(bins);

  const root = _initRoot(bvh);

  if (root < 0) {
    return bvh;
  }

  let depth = _pushBuildFrame(bvh, 0, root, 0, bvh.primCount);
  const costOut = _hitTmp;
  let processed = 0;
  const t0 = NOW();

  while (depth > 0) {
    depth--;
    const o = depth * 4;
    const node = bvh._stack[o];
    const first = bvh._stack[o + 1];
    const count = bvh._stack[o + 2];
    const level = bvh._stack[o + 3];

    if (count <= leafSize || level >= maxDepth) {
      bvh.nodeCount[node] = count;
      bvh.nodeLeft[node] = first;
      bvh.nodeRight[node] = -1;
    } else {
      _rangeAABB(bvh, first, count, _aabbTmp);
      const parentArea = aabbSurfaceArea(_aabbTmp);
      const leafCost = INTERSECT_COST * count * parentArea;
      _rangeCentroidBounds(bvh, first, count, _aabbTmpC);

      let bestAxis = -1;
      let bestBin = -1;
      let bestCost = INFINITY;
      let bestLo = 0;
      let bestHi = 0;

      for (let axis = 0; axis < 3; axis++) {
        const lo = _aabbTmpC[axis];
        const hi = _aabbTmpC[axis + 3];

        if (hi - lo <= EPSILON) {
          continue;
        }

        const bin = _sahBestSplit(bvh, first, count, axis, bins, lo, hi, costOut);

        if (bin >= 0 && costOut[0] * parentArea < bestCost) {
          bestCost = costOut[0] * parentArea;
          bestAxis = axis;
          bestBin = bin;
          bestLo = lo;
          bestHi = hi;
        }
      }

      let splitLeft;

      if (bestAxis < 0 || bestCost >= leafCost) {
        splitLeft = _partitionMedian(bvh, first, count, _widestAxis(_aabbTmp));
      } else {
        splitLeft = _partitionByBin(bvh, first, count, bestAxis, bins, bestLo, bestHi, bestBin);
      }

      if (splitLeft <= 0 || splitLeft >= count) {
        splitLeft = _partitionMedian(bvh, first, count, _widestAxis(_aabbTmp));
      }

      if (splitLeft <= 0 || splitLeft >= count) {
        bvh.nodeCount[node] = count;
        bvh.nodeLeft[node] = first;
        bvh.nodeRight[node] = -1;
      } else {
        const left = bvh._allocNode();
        const right = bvh._allocNode();

        bvh.nodeCount[node] = 0;
        bvh.nodeLeft[node] = left;
        bvh.nodeRight[node] = right;
        bvh.nodeParent[left] = node;
        bvh.nodeParent[right] = node;

        _rangeAABB(bvh, first, splitLeft, _aabbTmpB);
        _storeNodeAABB(bvh, left, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);
        _rangeAABB(bvh, first + splitLeft, count - splitLeft, _aabbTmpB);
        _storeNodeAABB(bvh, right, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);

        depth = _pushBuildFrame(bvh, depth, right, first + splitLeft, count - splitLeft);
        bvh._stack[(depth - 1) * 4 + 3] = level + 1;
        depth = _pushBuildFrame(bvh, depth, left, first, splitLeft);
        bvh._stack[(depth - 1) * 4 + 3] = level + 1;
      }
    }

    processed++;

    if (depth > 0 && (processed >= chunk || (limit > 0 && NOW() - t0 > limit))) {
      processed = 0;
      await _yieldFrame();
    }
  }

  return bvh;
}

export async function buildMedianAsync(bvh, options) {
  options = options || {};
  const leafSize = Math.max(1, safeNumber(options.leafSize, LEAF_SIZE_DEFAULT) | 0);
  const maxDepth = Math.max(1, safeNumber(options.maxDepth, MAX_DEPTH_DEFAULT) | 0);
  const chunk = options.chunkSize || DEVICE_BUDGET.nodeChunkSize;
  const limit = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;

  bvh._resetPrimOrder(bvh.aabbs ? bvh.aabbs.count : 0);
  const root = _initRoot(bvh);

  if (root < 0) {
    return bvh;
  }

  let depth = _pushBuildFrame(bvh, 0, root, 0, bvh.primCount);
  let processed = 0;
  const t0 = NOW();

  while (depth > 0) {
    depth--;
    const o = depth * 4;
    const node = bvh._stack[o];
    const first = bvh._stack[o + 1];
    const count = bvh._stack[o + 2];
    const level = bvh._stack[o + 3];

    if (count <= leafSize || level >= maxDepth) {
      bvh.nodeCount[node] = count;
      bvh.nodeLeft[node] = first;
      bvh.nodeRight[node] = -1;
    } else {
      _rangeAABB(bvh, first, count, _aabbTmp);
      const splitLeft = _partitionMedian(bvh, first, count, _widestAxis(_aabbTmp));

      if (splitLeft <= 0 || splitLeft >= count) {
        bvh.nodeCount[node] = count;
        bvh.nodeLeft[node] = first;
        bvh.nodeRight[node] = -1;
      } else {
        const left = bvh._allocNode();
        const right = bvh._allocNode();

        bvh.nodeCount[node] = 0;
        bvh.nodeLeft[node] = left;
        bvh.nodeRight[node] = right;
        bvh.nodeParent[left] = node;
        bvh.nodeParent[right] = node;

        _rangeAABB(bvh, first, splitLeft, _aabbTmpB);
        _storeNodeAABB(bvh, left, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);
        _rangeAABB(bvh, first + splitLeft, count - splitLeft, _aabbTmpB);
        _storeNodeAABB(bvh, right, _aabbTmpB[0], _aabbTmpB[1], _aabbTmpB[2], _aabbTmpB[3], _aabbTmpB[4], _aabbTmpB[5]);

        depth = _pushBuildFrame(bvh, depth, right, first + splitLeft, count - splitLeft);
        bvh._stack[(depth - 1) * 4 + 3] = level + 1;
        depth = _pushBuildFrame(bvh, depth, left, first, splitLeft);
        bvh._stack[(depth - 1) * 4 + 3] = level + 1;
      }
    }

    processed++;

    if (depth > 0 && (processed >= chunk || (limit > 0 && NOW() - t0 > limit))) {
      processed = 0;
      await _yieldFrame();
    }
  }

  return bvh;
}

// ============================================================================
// 9. REFIT
// ============================================================================
export function refit(bvh) {
  const n = bvh.nodeCount_;
  const a = bvh.aabbs;

  if (!a || n === 0) {
    return bvh;
  }

  for (let i = n - 1; i >= 0; i--) {
    const cnt = bvh.nodeCount[i];

    if (cnt > 0) {
      const first = bvh.nodeLeft[i];
      let minX = INFINITY, minY = INFINITY, minZ = INFINITY;
      let maxX = NEG_INFINITY, maxY = NEG_INFINITY, maxZ = NEG_INFINITY;

      for (let k = 0; k < cnt; k++) {
        const p = bvh.primOrder[first + k];

        if (a.minX[p] < minX) { minX = a.minX[p]; }
        if (a.minY[p] < minY) { minY = a.minY[p]; }
        if (a.minZ[p] < minZ) { minZ = a.minZ[p]; }
        if (a.maxX[p] > maxX) { maxX = a.maxX[p]; }
        if (a.maxY[p] > maxY) { maxY = a.maxY[p]; }
        if (a.maxZ[p] > maxZ) { maxZ = a.maxZ[p]; }
      }

      _storeNodeAABB(bvh, i, minX, minY, minZ, maxX, maxY, maxZ);
    } else {
      const l = bvh.nodeLeft[i];
      const r = bvh.nodeRight[i];

      if (l >= 0 && r >= 0) {
        _storeNodeAABB(bvh, i,
          _min(bvh.nodeMinX[l], bvh.nodeMinX[r]),
          _min(bvh.nodeMinY[l], bvh.nodeMinY[r]),
          _min(bvh.nodeMinZ[l], bvh.nodeMinZ[r]),
          _max(bvh.nodeMaxX[l], bvh.nodeMaxX[r]),
          _max(bvh.nodeMaxY[l], bvh.nodeMaxY[r]),
          _max(bvh.nodeMaxZ[l], bvh.nodeMaxZ[r]));
      }
    }
  }

  bvh.minX = bvh.nodeMinX[0];
  bvh.minY = bvh.nodeMinY[0];
  bvh.minZ = bvh.nodeMinZ[0];
  bvh.maxX = bvh.nodeMaxX[0];
  bvh.maxY = bvh.nodeMaxY[0];
  bvh.maxZ = bvh.nodeMaxZ[0];

  return bvh;
}

export async function refitAsync(bvh, options) {
  options = options || {};
  const chunk = options.chunkSize || DEVICE_BUDGET.nodeChunkSize;
  const limit = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;
  const n = bvh.nodeCount_;
  const a = bvh.aabbs;

  if (!a || n === 0) {
    return bvh;
  }

  let processed = 0;
  const t0 = NOW();

  for (let i = n - 1; i >= 0; i--) {
    const cnt = bvh.nodeCount[i];

    if (cnt > 0) {
      const first = bvh.nodeLeft[i];
      let minX = INFINITY, minY = INFINITY, minZ = INFINITY;
      let maxX = NEG_INFINITY, maxY = NEG_INFINITY, maxZ = NEG_INFINITY;

      for (let k = 0; k < cnt; k++) {
        const p = bvh.primOrder[first + k];

        if (a.minX[p] < minX) { minX = a.minX[p]; }
        if (a.minY[p] < minY) { minY = a.minY[p]; }
        if (a.minZ[p] < minZ) { minZ = a.minZ[p]; }
        if (a.maxX[p] > maxX) { maxX = a.maxX[p]; }
        if (a.maxY[p] > maxY) { maxY = a.maxY[p]; }
        if (a.maxZ[p] > maxZ) { maxZ = a.maxZ[p]; }
      }

      _storeNodeAABB(bvh, i, minX, minY, minZ, maxX, maxY, maxZ);
    } else {
      const l = bvh.nodeLeft[i];
      const r = bvh.nodeRight[i];

      if (l >= 0 && r >= 0) {
        _storeNodeAABB(bvh, i,
          _min(bvh.nodeMinX[l], bvh.nodeMinX[r]),
          _min(bvh.nodeMinY[l], bvh.nodeMinY[r]),
          _min(bvh.nodeMinZ[l], bvh.nodeMinZ[r]),
          _max(bvh.nodeMaxX[l], bvh.nodeMaxX[r]),
          _max(bvh.nodeMaxY[l], bvh.nodeMaxY[r]),
          _max(bvh.nodeMaxZ[l], bvh.nodeMaxZ[r]));
      }
    }

    processed++;

    if (i > 0 && (processed >= chunk || (limit > 0 && NOW() - t0 > limit))) {
      processed = 0;
      await _yieldFrame();
    }
  }

  bvh.minX = bvh.nodeMinX[0];
  bvh.minY = bvh.nodeMinY[0];
  bvh.minZ = bvh.nodeMinZ[0];
  bvh.maxX = bvh.nodeMaxX[0];
  bvh.maxY = bvh.nodeMaxY[0];
  bvh.maxZ = bvh.nodeMaxZ[0];

  return bvh;
}

// ============================================================================
// 10. TRAVERSAL — RAY / FRUSTUM / AABB / KNN (out-buffers, counts)
// ============================================================================
function _safeInverse(d) {
  if (d > EPSILON || d < -EPSILON) {
    return 1 / d;
  }

  return d >= 0 ? 1e30 : -1e30;
}

export function raycastClosest(bvh, ox, oy, oz, dx, dy, dz, out2, options) {
  options = options || {};
  const tMin = safeNumber(options.tMin, 0);
  let tMax = safeNumber(options.tMax, INFINITY);

  out2[0] = INFINITY;
  out2[1] = -1;

  if (bvh.nodeCount_ === 0) {
    return INFINITY;
  }

  const invDx = _safeInverse(dx);
  const invDy = _safeInverse(dy);
  const invDz = _safeInverse(dz);

  bvh._rayStack = _growI32(bvh._rayStack, 128);
  let sp = 0;
  bvh._rayStack[sp++] = 0;

  let bestT = tMax;
  let bestPrim = -1;

  while (sp > 0) {
    const node = bvh._rayStack[--sp];

    _rayTmp[0] = bvh.nodeMinX[node];
    _rayTmp[1] = bvh.nodeMinY[node];
    _rayTmp[2] = bvh.nodeMinZ[node];
    _rayTmp[3] = bvh.nodeMaxX[node];
    _rayTmp[4] = bvh.nodeMaxY[node];
    _rayTmp[5] = bvh.nodeMaxZ[node];

    const hit = rayAABB(ox, oy, oz, invDx, invDy, invDz, _rayTmp, tMin, bestT);

    if (hit < 0 || hit > bestT) {
      continue;
    }

    const cnt = bvh.nodeCount[node];

    if (cnt > 0) {
      const first = bvh.nodeLeft[node];
      const a = bvh.aabbs;

      for (let k = 0; k < cnt; k++) {
        const p = bvh.primOrder[first + k];
        _rayTmp[0] = a.minX[p];
        _rayTmp[1] = a.minY[p];
        _rayTmp[2] = a.minZ[p];
        _rayTmp[3] = a.maxX[p];
        _rayTmp[4] = a.maxY[p];
        _rayTmp[5] = a.maxZ[p];

        const t = rayAABB(ox, oy, oz, invDx, invDy, invDz, _rayTmp, tMin, bestT);

        if (t >= 0 && t < bestT) {
          bestT = t;
          bestPrim = p;
        }
      }
    } else {
      const l = bvh.nodeLeft[node];
      const r = bvh.nodeRight[node];

      if (l >= 0 && r >= 0) {
        bvh._rayStack = _growI32(bvh._rayStack, sp + 2);
        bvh._rayStack[sp++] = r;
        bvh._rayStack[sp++] = l;
      }
    }
  }

  out2[0] = bestPrim >= 0 ? bestT : INFINITY;
  out2[1] = bestPrim;
  return out2[0];
}

export function raycastAny(bvh, ox, oy, oz, dx, dy, dz, options) {
  options = options || {};
  const tMin = safeNumber(options.tMin, 0);
  const tMax = safeNumber(options.tMax, INFINITY);

  if (bvh.nodeCount_ === 0) {
    return false;
  }

  const invDx = _safeInverse(dx);
  const invDy = _safeInverse(dy);
  const invDz = _safeInverse(dz);

  bvh._rayStack = _growI32(bvh._rayStack, 128);
  let sp = 0;
  bvh._rayStack[sp++] = 0;

  while (sp > 0) {
    const node = bvh._rayStack[--sp];

    _rayTmp[0] = bvh.nodeMinX[node];
    _rayTmp[1] = bvh.nodeMinY[node];
    _rayTmp[2] = bvh.nodeMinZ[node];
    _rayTmp[3] = bvh.nodeMaxX[node];
    _rayTmp[4] = bvh.nodeMaxY[node];
    _rayTmp[5] = bvh.nodeMaxZ[node];

    if (rayAABB(ox, oy, oz, invDx, invDy, invDz, _rayTmp, tMin, tMax) < 0) {
      continue;
    }

    const cnt = bvh.nodeCount[node];

    if (cnt > 0) {
      const first = bvh.nodeLeft[node];
      const a = bvh.aabbs;

      for (let k = 0; k < cnt; k++) {
        const p = bvh.primOrder[first + k];
        _rayTmp[0] = a.minX[p];
        _rayTmp[1] = a.minY[p];
        _rayTmp[2] = a.minZ[p];
        _rayTmp[3] = a.maxX[p];
        _rayTmp[4] = a.maxY[p];
        _rayTmp[5] = a.maxZ[p];

        if (rayAABB(ox, oy, oz, invDx, invDy, invDz, _rayTmp, tMin, tMax) >= 0) {
          return true;
        }
      }
    } else {
      const l = bvh.nodeLeft[node];
      const r = bvh.nodeRight[node];

      if (l >= 0 && r >= 0) {
        bvh._rayStack = _growI32(bvh._rayStack, sp + 2);
        bvh._rayStack[sp++] = r;
        bvh._rayStack[sp++] = l;
      }
    }
  }

  return false;
}

export function raycast(bvh, ox, oy, oz, dx, dy, dz, outHits, options) {
  options = options || {};
  const maxHits = options.maxHits === undefined ? (outHits.length >> 1) : options.maxHits | 0;
  const tMin = safeNumber(options.tMin, 0);
  let tMax = safeNumber(options.tMax, INFINITY);

  if (bvh.nodeCount_ === 0 || maxHits <= 0) {
    return 0;
  }

  const invDx = _safeInverse(dx);
  const invDy = _safeInverse(dy);
  const invDz = _safeInverse(dz);

  bvh._rayStack = _growI32(bvh._rayStack, 128);
  let sp = 0;
  bvh._rayStack[sp++] = 0;
  let hits = 0;

  while (sp > 0) {
    const node = bvh._rayStack[--sp];

    _rayTmp[0] = bvh.nodeMinX[node];
    _rayTmp[1] = bvh.nodeMinY[node];
    _rayTmp[2] = bvh.nodeMinZ[node];
    _rayTmp[3] = bvh.nodeMaxX[node];
    _rayTmp[4] = bvh.nodeMaxY[node];
    _rayTmp[5] = bvh.nodeMaxZ[node];

    const nodeHit = rayAABB(ox, oy, oz, invDx, invDy, invDz, _rayTmp, tMin, tMax);

    if (nodeHit < 0) {
      continue;
    }

    const cnt = bvh.nodeCount[node];

    if (cnt > 0) {
      const first = bvh.nodeLeft[node];
      const a = bvh.aabbs;

      for (let k = 0; k < cnt; k++) {
        const p = bvh.primOrder[first + k];
        _rayTmp[0] = a.minX[p];
        _rayTmp[1] = a.minY[p];
        _rayTmp[2] = a.minZ[p];
        _rayTmp[3] = a.maxX[p];
        _rayTmp[4] = a.maxY[p];
        _rayTmp[5] = a.maxZ[p];

        const t = rayAABB(ox, oy, oz, invDx, invDy, invDz, _rayTmp, tMin, tMax);

        if (t < 0) {
          continue;
        }

        if (hits < maxHits) {
          let insert = hits;

          while (insert > 0 && outHits[(insert - 1) * 2] > t) {
            outHits[insert * 2] = outHits[(insert - 1) * 2];
            outHits[insert * 2 + 1] = outHits[(insert - 1) * 2 + 1];
            insert--;
          }

          outHits[insert * 2] = t;
          outHits[insert * 2 + 1] = p;
          hits++;
        } else {
          let worst = 0;

          for (let h = 1; h < hits; h++) {
            if (outHits[h * 2] > outHits[worst * 2]) {
              worst = h;
            }
          }

          if (t < outHits[worst * 2]) {
            outHits[worst * 2] = t;
            outHits[worst * 2 + 1] = p;
          }

          let newMax = 0;

          for (let h = 0; h < hits; h++) {
            if (outHits[h * 2] > newMax) {
              newMax = outHits[h * 2];
            }
          }

          tMax = newMax;
        }
      }
    } else {
      const l = bvh.nodeLeft[node];
      const r = bvh.nodeRight[node];

      if (l >= 0 && r >= 0) {
        bvh._rayStack = _growI32(bvh._rayStack, sp + 2);
        bvh._rayStack[sp++] = r;
        bvh._rayStack[sp++] = l;
      }
    }
  }

  for (let i = 1; i < hits; i++) {
    const t = outHits[i * 2];
    const p = outHits[i * 2 + 1];
    let j = i - 1;

    while (j >= 0 && outHits[j * 2] > t) {
      outHits[(j + 1) * 2] = outHits[j * 2];
      outHits[(j + 1) * 2 + 1] = outHits[j * 2 + 1];
      j--;
    }

    outHits[(j + 1) * 2] = t;
    outHits[(j + 1) * 2 + 1] = p;
  }

  return hits;
}

function _aabbOutsidePlane(node, bvh, o) {
  const px = _planeTmp[o];
  const py = _planeTmp[o + 1];
  const pz = _planeTmp[o + 2];
  const pd = _planeTmp[o + 3];

  const vx = px >= 0 ? bvh.nodeMaxX[node] : bvh.nodeMinX[node];
  const vy = py >= 0 ? bvh.nodeMaxY[node] : bvh.nodeMinY[node];
  const vz = pz >= 0 ? bvh.nodeMaxZ[node] : bvh.nodeMinZ[node];

  return px * vx + py * vy + pz * vz + pd < 0;
}

export function frustumCull(bvh, planes, outIndices, options) {
  options = options || {};
  const cap = outIndices.length;
  const layerMask = options.layerMask === undefined ? 0xffffffff : options.layerMask >>> 0;
  const layers = options.layers;
  let written = 0;

  if (bvh.nodeCount_ === 0) {
    return 0;
  }

  for (let p = 0; p < 6; p++) {
    const o = p * 4;
    _planeTmp[o] = planes[o];
    _planeTmp[o + 1] = planes[o + 1];
    _planeTmp[o + 2] = planes[o + 2];
    _planeTmp[o + 3] = planes[o + 3];
  }

  bvh._rayStack = _growI32(bvh._rayStack, 128);
  let sp = 0;
  bvh._rayStack[sp++] = 0;

  while (sp > 0 && written < cap) {
    const node = bvh._rayStack[--sp];
    let outside = false;

    for (let p = 0; p < 6; p++) {
      if (_aabbOutsidePlane(node, bvh, p * 4)) {
        outside = true;
        break;
      }
    }

    if (outside) {
      continue;
    }

    const cnt = bvh.nodeCount[node];

    if (cnt > 0) {
      const first = bvh.nodeLeft[node];

      for (let k = 0; k < cnt && written < cap; k++) {
        const prim = bvh.primOrder[first + k];

        if (layers && (layers[prim] & layerMask) === 0) {
          continue;
        }

        outIndices[written++] = prim;
      }
    } else {
      const l = bvh.nodeLeft[node];
      const r = bvh.nodeRight[node];

      if (l >= 0 && r >= 0) {
        bvh._rayStack = _growI32(bvh._rayStack, sp + 2);
        bvh._rayStack[sp++] = r;
        bvh._rayStack[sp++] = l;
      }
    }
  }

  return written;
}

export async function frustumCullChunked(bvh, planes, outIndices, options, cs, ye, budget) {
  options = options || {};
  const cap = outIndices.length;
  const chunk = cs || DEVICE_BUDGET.nodeChunkSize;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const layerMask = options.layerMask === undefined ? 0xffffffff : options.layerMask >>> 0;
  const layers = options.layers;
  let written = 0;

  if (bvh.nodeCount_ === 0) {
    return 0;
  }

  for (let p = 0; p < 6; p++) {
    const o = p * 4;
    _planeTmp[o] = planes[o];
    _planeTmp[o + 1] = planes[o + 1];
    _planeTmp[o + 2] = planes[o + 2];
    _planeTmp[o + 3] = planes[o + 3];
  }

  let stack = acquireTypedArray(Int32Array, 256);
  let sp = 0;
  stack[sp++] = 0;
  let processed = 0;
  const t0 = NOW();

  while (sp > 0 && written < cap) {
    const node = stack[--sp];
    let outside = false;

    for (let p = 0; p < 6; p++) {
      if (_aabbOutsidePlane(node, bvh, p * 4)) {
        outside = true;
        break;
      }
    }

    if (!outside) {
      const cnt = bvh.nodeCount[node];

      if (cnt > 0) {
        const first = bvh.nodeLeft[node];

        for (let k = 0; k < cnt && written < cap; k++) {
          const prim = bvh.primOrder[first + k];

          if (layers && (layers[prim] & layerMask) === 0) {
            continue;
          }

          outIndices[written++] = prim;
        }
      } else {
        const l = bvh.nodeLeft[node];
        const r = bvh.nodeRight[node];

        if (l >= 0 && r >= 0) {
          stack = _growI32(stack, sp + 2);
          stack[sp++] = r;
          stack[sp++] = l;
        }
      }
    }

    processed++;

    if (sp > 0 && (processed >= chunk || (limit > 0 && NOW() - t0 > limit))) {
      processed = 0;
      await _yieldFrame();
    }
  }

  releaseTypedArray(stack);
  return written;
}

export function aabbQuery(bvh, minX, minY, minZ, maxX, maxY, maxZ, outIndices, options) {
  options = options || {};
  const cap = outIndices.length;
  const layerMask = options.layerMask === undefined ? 0xffffffff : options.layerMask >>> 0;
  const layers = options.layers;
  let written = 0;

  if (bvh.nodeCount_ === 0) {
    return 0;
  }

  _aabbTmpC[0] = minX;
  _aabbTmpC[1] = minY;
  _aabbTmpC[2] = minZ;
  _aabbTmpC[3] = maxX;
  _aabbTmpC[4] = maxY;
  _aabbTmpC[5] = maxZ;

  bvh._rayStack = _growI32(bvh._rayStack, 128);
  let sp = 0;
  bvh._rayStack[sp++] = 0;

  while (sp > 0 && written < cap) {
    const node = bvh._rayStack[--sp];

    _rayTmp[0] = bvh.nodeMinX[node];
    _rayTmp[1] = bvh.nodeMinY[node];
    _rayTmp[2] = bvh.nodeMinZ[node];
    _rayTmp[3] = bvh.nodeMaxX[node];
    _rayTmp[4] = bvh.nodeMaxY[node];
    _rayTmp[5] = bvh.nodeMaxZ[node];

    if (!aabbIntersect(_rayTmp, _aabbTmpC)) {
      continue;
    }

    const cnt = bvh.nodeCount[node];

    if (cnt > 0) {
      const first = bvh.nodeLeft[node];
      const a = bvh.aabbs;

      for (let k = 0; k < cnt && written < cap; k++) {
        const p = bvh.primOrder[first + k];

        if (layers && (layers[p] & layerMask) === 0) {
          continue;
        }

        _rayTmp[0] = a.minX[p];
        _rayTmp[1] = a.minY[p];
        _rayTmp[2] = a.minZ[p];
        _rayTmp[3] = a.maxX[p];
        _rayTmp[4] = a.maxY[p];
        _rayTmp[5] = a.maxZ[p];

        if (aabbIntersect(_rayTmp, _aabbTmpC)) {
          outIndices[written++] = p;
        }
      }
    } else {
      const l = bvh.nodeLeft[node];
      const r = bvh.nodeRight[node];

      if (l >= 0 && r >= 0) {
        bvh._rayStack = _growI32(bvh._rayStack, sp + 2);
        bvh._rayStack[sp++] = r;
        bvh._rayStack[sp++] = l;
      }
    }
  }

  return written;
}

export async function aabbQueryChunked(bvh, minX, minY, minZ, maxX, maxY, maxZ, outIndices, options, cs, ye, budget) {
  options = options || {};
  const cap = outIndices.length;
  const chunk = cs || DEVICE_BUDGET.nodeChunkSize;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  let written = 0;

  if (bvh.nodeCount_ === 0) {
    return 0;
  }

  _aabbTmpC[0] = minX;
  _aabbTmpC[1] = minY;
  _aabbTmpC[2] = minZ;
  _aabbTmpC[3] = maxX;
  _aabbTmpC[4] = maxY;
  _aabbTmpC[5] = maxZ;

  let stack = acquireTypedArray(Int32Array, 256);
  let sp = 0;
  stack[sp++] = 0;
  let processed = 0;
  const t0 = NOW();

  while (sp > 0 && written < cap) {
    const node = stack[--sp];

    _rayTmp[0] = bvh.nodeMinX[node];
    _rayTmp[1] = bvh.nodeMinY[node];
    _rayTmp[2] = bvh.nodeMinZ[node];
    _rayTmp[3] = bvh.nodeMaxX[node];
    _rayTmp[4] = bvh.nodeMaxY[node];
    _rayTmp[5] = bvh.nodeMaxZ[node];

    if (aabbIntersect(_rayTmp, _aabbTmpC)) {
      const cnt = bvh.nodeCount[node];

      if (cnt > 0) {
        const first = bvh.nodeLeft[node];
        const a = bvh.aabbs;

        for (let k = 0; k < cnt && written < cap; k++) {
          const p = bvh.primOrder[first + k];
          _rayTmp[0] = a.minX[p];
          _rayTmp[1] = a.minY[p];
          _rayTmp[2] = a.minZ[p];
          _rayTmp[3] = a.maxX[p];
          _rayTmp[4] = a.maxY[p];
          _rayTmp[5] = a.maxZ[p];

          if (aabbIntersect(_rayTmp, _aabbTmpC)) {
            outIndices[written++] = p;
          }
        }
      } else {
        const l = bvh.nodeLeft[node];
        const r = bvh.nodeRight[node];

        if (l >= 0 && r >= 0) {
          stack = _growI32(stack, sp + 2);
          stack[sp++] = r;
          stack[sp++] = l;
        }
      }
    }

    processed++;

    if (sp > 0 && (processed >= chunk || (limit > 0 && NOW() - t0 > limit))) {
      processed = 0;
      await _yieldFrame();
    }
  }

  releaseTypedArray(stack);
  return written;
}

export function closestPointQuery(bvh, x, y, z, out2, options) {
  options = options || {};
  const maxDist = safeNumber(options.maxDistance, INFINITY);
  out2[0] = INFINITY;
  out2[1] = -1;

  if (bvh.nodeCount_ === 0) {
    return INFINITY;
  }

  let bestD2 = maxDist === INFINITY ? INFINITY : maxDist * maxDist;
  let bestPrim = -1;

  bvh._rayStack = _growI32(bvh._rayStack, 128);
  let sp = 0;
  bvh._rayStack[sp++] = 0;

  while (sp > 0) {
    const node = bvh._rayStack[--sp];

    _rayTmp[0] = bvh.nodeMinX[node];
    _rayTmp[1] = bvh.nodeMinY[node];
    _rayTmp[2] = bvh.nodeMinZ[node];
    _rayTmp[3] = bvh.nodeMaxX[node];
    _rayTmp[4] = bvh.nodeMaxY[node];
    _rayTmp[5] = bvh.nodeMaxZ[node];

    if (aabbDistanceSq(_rayTmp, x, y, z) > bestD2) {
      continue;
    }

    const cnt = bvh.nodeCount[node];

    if (cnt > 0) {
      const first = bvh.nodeLeft[node];
      const a = bvh.aabbs;

      for (let k = 0; k < cnt; k++) {
        const p = bvh.primOrder[first + k];
        _rayTmp[0] = a.minX[p];
        _rayTmp[1] = a.minY[p];
        _rayTmp[2] = a.minZ[p];
        _rayTmp[3] = a.maxX[p];
        _rayTmp[4] = a.maxY[p];
        _rayTmp[5] = a.maxZ[p];

        const d2 = aabbDistanceSq(_rayTmp, x, y, z);

        if (d2 < bestD2) {
          bestD2 = d2;
          bestPrim = p;
        }
      }
    } else {
      const l = bvh.nodeLeft[node];
      const r = bvh.nodeRight[node];

      if (l >= 0 && r >= 0) {
        bvh._rayStack = _growI32(bvh._rayStack, sp + 2);
        bvh._rayStack[sp++] = r;
        bvh._rayStack[sp++] = l;
      }
    }
  }

  out2[0] = bestPrim >= 0 ? Math.sqrt(bestD2) : INFINITY;
  out2[1] = bestPrim;
  return out2[0];
}

export function kNearestQuery(bvh, x, y, z, k, outDist, outPrim, options) {
  options = options || {};
  const maxDist = safeNumber(options.maxDistance, INFINITY);
  const cap = _min(k | 0, _min(outDist.length, outPrim.length));

  if (bvh.nodeCount_ === 0 || cap <= 0) {
    return 0;
  }

  let count = 0;
  let worst = maxDist;

  bvh._rayStack = _growI32(bvh._rayStack, 128);
  let sp = 0;
  bvh._rayStack[sp++] = 0;

  while (sp > 0) {
    const node = bvh._rayStack[--sp];

    _rayTmp[0] = bvh.nodeMinX[node];
    _rayTmp[1] = bvh.nodeMinY[node];
    _rayTmp[2] = bvh.nodeMinZ[node];
    _rayTmp[3] = bvh.nodeMaxX[node];
    _rayTmp[4] = bvh.nodeMaxY[node];
    _rayTmp[5] = bvh.nodeMaxZ[node];

    if (Math.sqrt(aabbDistanceSq(_rayTmp, x, y, z)) > worst) {
      continue;
    }

    const cnt = bvh.nodeCount[node];

    if (cnt > 0) {
      const first = bvh.nodeLeft[node];
      const a = bvh.aabbs;

      for (let kk = 0; kk < cnt; kk++) {
        const p = bvh.primOrder[first + kk];
        _rayTmp[0] = a.minX[p];
        _rayTmp[1] = a.minY[p];
        _rayTmp[2] = a.minZ[p];
        _rayTmp[3] = a.maxX[p];
        _rayTmp[4] = a.maxY[p];
        _rayTmp[5] = a.maxZ[p];

        const d = Math.sqrt(aabbDistanceSq(_rayTmp, x, y, z));

        if (d > worst) {
          continue;
        }

        if (count < cap) {
          let insert = count;

          while (insert > 0 && outDist[insert - 1] > d) {
            outDist[insert] = outDist[insert - 1];
            outPrim[insert] = outPrim[insert - 1];
            insert--;
          }

          outDist[insert] = d;
          outPrim[insert] = p;
          count++;

          if (count === cap) {
            worst = outDist[count - 1];
          }
        } else {
          let insert = cap - 1;

          while (insert > 0 && outDist[insert - 1] > d) {
            outDist[insert] = outDist[insert - 1];
            outPrim[insert] = outPrim[insert - 1];
            insert--;
          }

          outDist[insert] = d;
          outPrim[insert] = p;
          worst = outDist[cap - 1];
        }
      }
    } else {
      const l = bvh.nodeLeft[node];
      const r = bvh.nodeRight[node];

      if (l >= 0 && r >= 0) {
        bvh._rayStack = _growI32(bvh._rayStack, sp + 2);
        bvh._rayStack[sp++] = r;
        bvh._rayStack[sp++] = l;
      }
    }
  }

  return count;
}

// ============================================================================
// 11. GPU ATTRIBUTE BRIDGE (three.js r185)
// ============================================================================
const BufferAttributeClass = _pickClass(coreBufferAttribute, "BufferAttribute");
const InstancedBufferAttributeClass = _pickClass(coreInstancedAttribute, "InstancedBufferAttribute");
const InterleavedBufferClass = _pickClass(coreInterleaved, "InterleavedBuffer");
const InstancedInterleavedBufferClass = _pickClass(coreInstancedInterleaved, "InstancedInterleavedBuffer");
const BufferGeometryClass = _pickClass(coreGeometry, "BufferGeometry");
const EventDispatcherClass = _pickClass(coreEvents, "EventDispatcher");
const LayersClass = _pickClass(coreLayers, "Layers");
const TimerClass = _pickClass(coreTimer, "Timer");

export function flagBVHUpload(attr, count, itemSize) {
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

export function createBVHAttribute(count, itemSize, options) {
  options = options || {};
  const n = Math.max(0, count | 0);
  const st = Math.max(1, itemSize | 0);
  const array = options.integer === true
    ? acquireTypedArray(Int32Array, n * st)
    : acquireTypedArray(Float32Array, n * st);
  const instanced = options.instanced === true;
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

export function streamBVHNodesToAttribute(attr, bvh, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? bvh.nodeCount_ : _min(count | 0, bvh.nodeCount_);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 6);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0; i < n; i++) {
    const o = off + i * st;
    flat[o] = bvh.nodeMinX[i];

    if (st > 1) { flat[o + 1] = bvh.nodeMinY[i]; }
    if (st > 2) { flat[o + 2] = bvh.nodeMinZ[i]; }
    if (st > 3) { flat[o + 3] = bvh.nodeMaxX[i]; }
    if (st > 4) { flat[o + 4] = bvh.nodeMaxY[i]; }
    if (st > 5) { flat[o + 5] = bvh.nodeMaxZ[i]; }
  }

  flagBVHUpload(attr, n, st);
  return n;
}

export function streamBVHIndicesToAttribute(attr, bvh, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? bvh.nodeCount_ : _min(count | 0, bvh.nodeCount_);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 4);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0; i < n; i++) {
    const o = off + i * st;
    flat[o] = bvh.nodeLeft[i];

    if (st > 1) { flat[o + 1] = bvh.nodeRight[i]; }
    if (st > 2) { flat[o + 2] = bvh.nodeCount[i]; }
    if (st > 3) { flat[o + 3] = bvh.nodeParent[i]; }
  }

  flagBVHUpload(attr, n, st);
  return n;
}

export function streamAABBSOAToAttribute(attr, soa, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? soa.count : _min(count | 0, soa.count);
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 6);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0; i < n; i++) {
    const o = off + i * st;
    flat[o] = soa.minX[i];

    if (st > 1) { flat[o + 1] = soa.minY[i]; }
    if (st > 2) { flat[o + 2] = soa.minZ[i]; }
    if (st > 3) { flat[o + 3] = soa.maxX[i]; }
    if (st > 4) { flat[o + 4] = soa.maxY[i]; }
    if (st > 5) { flat[o + 5] = soa.maxZ[i]; }
  }

  flagBVHUpload(attr, n, st);
  return n;
}

export function createBVHInterleavedBuffer(count, options) {
  options = options || {};
  const stride = options.stride || 10;
  const array = acquireTypedArray(Float32Array, count * stride);
  const instanced = options.instanced === true;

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

export function streamBVHToInterleaved(buffer, bvh, count, options) {
  if (!buffer || !buffer.array) {
    return 0;
  }

  options = options || {};
  const n = count === undefined ? bvh.nodeCount_ : _min(count | 0, bvh.nodeCount_);
  const stride = buffer.stride || 10;
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = buffer.array;

  for (let i = 0; i < n; i++) {
    const o = (off + i) * stride;
    flat[o] = bvh.nodeMinX[i];

    if (stride > 1) { flat[o + 1] = bvh.nodeMinY[i]; }
    if (stride > 2) { flat[o + 2] = bvh.nodeMinZ[i]; }
    if (stride > 3) { flat[o + 3] = bvh.nodeMaxX[i]; }
    if (stride > 4) { flat[o + 4] = bvh.nodeMaxY[i]; }
    if (stride > 5) { flat[o + 5] = bvh.nodeMaxZ[i]; }
    if (stride > 6) { flat[o + 6] = bvh.nodeLeft[i]; }
    if (stride > 7) { flat[o + 7] = bvh.nodeRight[i]; }
    if (stride > 8) { flat[o + 8] = bvh.nodeCount[i]; }
    if (stride > 9) { flat[o + 9] = bvh.nodeParent[i]; }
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

export function createBVHDataTextureDescriptor(width, height, data, options) {
  options = options || {};

  return {
    isDataTexture: true,
    image: { data: data, width: width | 0, height: height | 0 },
    format: options.format || "rgba",
    type: options.type || "float",
    magFilter: "nearest",
    minFilter: "nearest",
    wrapS: "clamp",
    wrapT: "clamp",
    generateMipmaps: false,
    needsUpdate: true
  };
}

export function createBVHGeometry(options) {
  options = options || {};

  if (!BufferGeometryClass) {
    return null;
  }

  const geometry = new BufferGeometryClass();
  const count = options.count === undefined ? 0 : options.count | 0;

  if (count > 0) {
    geometry.setAttribute("bvhBounds", createBVHAttribute(count, 6, options));
    geometry.setAttribute("bvhNode", createBVHAttribute(count, 4, { integer: true }));
  }

  return geometry;
}

// ============================================================================
// 12. BATCH STATE (dense-array listeners)
// ============================================================================
export class BVHBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = Math.max(0, count | 0);
    this.aabbs = new AABBSOA(this.count, options);
    this.bvh = new BVH({ aabbs: this.aabbs, ArrayType: this.aabbs._dtype });
    this.layers = acquireTypedArray(Uint32Array, this.count);
    this.layers.fill(1);
    this._listeners = [];
    this.layerMask = LayersClass ? new LayersClass() : { mask: 1 };
    this.time = 0;
    this.frame = 0;
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackBVH(this);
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
          console.error("[069_bvh] listener failed", error);
        }
      }
    }

    return this;
  }

  setFromPositions(px, py, pz, halfSize, count) {
    const n = count === undefined ? this.count : _min(count | 0, this.count);
    const h = safeNumber(halfSize, 0.5);

    for (let i = 0; i < n; i++) {
      this.aabbs.set(i, px[i] - h, py[i] - h, pz[i] - h, px[i] + h, py[i] + h, pz[i] + h);
    }

    this.aabbs.count = n;
    return this;
  }

  setBounds(minX, minY, minZ, maxX, maxY, maxZ, count) {
    fillAABBSOA(this.aabbs, minX, minY, minZ, maxX, maxY, maxZ, count);
    return this;
  }

  build(leafSize, bins) {
    this.bvh.aabbs = this.aabbs;
    buildSAH(this.bvh, { leafSize: leafSize || LEAF_SIZE_DEFAULT, bins: bins || BINS_DEFAULT });
    this.emit("build", this.bvh.stats());
    return this;
  }

  async buildAsync(leafSize, bins, options) {
    this.bvh.aabbs = this.aabbs;
    const opts = options || {};
    opts.leafSize = leafSize || LEAF_SIZE_DEFAULT;
    opts.bins = bins || BINS_DEFAULT;
    await buildSAHAsync(this.bvh, opts);
    this.emit("build", this.bvh.stats());
    return this;
  }

  refit() {
    refit(this.bvh);
    return this;
  }

  async refitAsync(options) {
    await refitAsync(this.bvh, options);
    return this;
  }

  raycastClosest(ox, oy, oz, dx, dy, dz, out2, options) {
    return raycastClosest(this.bvh, ox, oy, oz, dx, dy, dz, out2, options);
  }

  query(minX, minY, minZ, maxX, maxY, maxZ, outIndices) {
    return aabbQuery(this.bvh, minX, minY, minZ, maxX, maxY, maxZ, outIndices, {
      layers: this.layers,
      layerMask: this.layerMask.mask === undefined ? 0xffffffff : this.layerMask.mask
    });
  }

  cull(planes, outIndices) {
    return frustumCull(this.bvh, planes, outIndices, {
      layers: this.layers,
      layerMask: this.layerMask.mask === undefined ? 0xffffffff : this.layerMask.mask
    });
  }

  uploadNodes(attr, count, options) {
    return streamBVHNodesToAttribute(attr, this.bvh, count, options);
  }

  uploadIndices(attr, count, options) {
    return streamBVHIndicesToAttribute(attr, this.bvh, count, options);
  }

  reset() {
    for (let i = 0; i < this.aabbs.arrays.length; i++) {
      this.aabbs.arrays[i].fill(0);
    }

    this.bvh.nodeCount_ = 0;
    this.bvh.primCount = 0;
    this.layers.fill(1);
    this.time = 0;
    this.frame = 0;
    return this;
  }

  migrate(targetPrecision) {
    this.aabbs.migrate(targetPrecision);
    this.bvh.migrate(targetPrecision);
    return this;
  }

  toTransferable(options) {
    return bvhToTransferable(this.bvh, options);
  }

  stats() {
    const s = this.bvh.stats();
    s.count = this.count;
    s.frame = this.frame;
    return s;
  }

  dispose() {
    this.bvh.dispose();
    this.aabbs.dispose();
    releaseTypedArray(this.layers);
    this.layers = null;
    this._listeners.length = 0;

    if (this._tracked) {
      untrackBVH(this);
      this._tracked = false;
    }

    this.emit("dispose", null);
    return this;
  }
}

export function createBVHBatch(count, options) {
  return new BVHBatchState(count, options);
}

function trackBVH(state) {
  if (!state) {
    return state;
  }

  if (_trackedBVHStates.indexOf(state) === -1) {
    _trackedBVHStates.push(state);
  }

  return state;
}

function untrackBVH(state) {
  const i = _trackedBVHStates.indexOf(state);

  if (i !== -1) {
    _trackedBVHStates.splice(i, 1);
  }

  return state;
}

function clearTrackedBVH() {
  _trackedBVHStates.length = 0;
}

function getTrackedBVH() {
  return _trackedBVHStates;
}

function migrateAllBVHStates(targetPrecision) {
  for (let i = 0; i < _trackedBVHStates.length; i++) {
    try {
      _trackedBVHStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[069_bvh] migration failed", error);
    }
  }
}

// ============================================================================
// 13. ZERO-COPY TRANSFERABLE PACKETS
// ============================================================================
function _align(offset, alignment) {
  const rem = offset % alignment;
  return rem === 0 ? offset : offset + (alignment - rem);
}

export function bvhToTransferable(bvh, options) {
  options = options || {};
  const nodes = bvh.nodeCount_ | 0;
  const refs = bvh.refCount | 0;
  const prims = bvh.aabbs ? bvh.aabbs.count | 0 : 0;
  const code = _valueTypeCode(bvh.nodeMinX);
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);
  const includeAABB = options.includeAABB !== false && !!bvh.aabbs;

  let offset = _align(BVH_HEADER_BYTES, bpe);
  const nodeFloatOffset = offset;
  offset += nodes * 6 * bpe;
  offset = _align(offset, 4);
  const nodeIntOffset = offset;
  offset += nodes * 4 * 4;
  offset = _align(offset, 4);
  const orderOffset = offset;
  offset += refs * 4;
  offset = _align(offset, bpe);
  const aabbOffset = offset;

  if (includeAABB) {
    offset += prims * 6 * bpe;
  }

  const buffer = new ArrayBuffer(offset);
  const header = new Int32Array(buffer, 0, BVH_HEADER_INTS);

  header[0] = BVH_MAGIC;
  header[1] = BVH_VERSION;
  header[2] = nodes;
  header[3] = refs;
  header[4] = prims;
  header[5] = code;
  header[6] = nodeFloatOffset;
  header[7] = nodeIntOffset;
  header[8] = orderOffset;
  header[9] = aabbOffset;
  header[10] = includeAABB ? 1 : 0;
  header[11] = 0;
  header[12] = 0;
  header[13] = 0;
  header[14] = 0;
  header[15] = 0;

  const nf = new T(buffer, nodeFloatOffset, nodes * 6);
  const floatSrc = [bvh.nodeMinX, bvh.nodeMinY, bvh.nodeMinZ, bvh.nodeMaxX, bvh.nodeMaxY, bvh.nodeMaxZ];

  for (let c = 0; c < 6; c++) {
    const src = floatSrc[c];

    for (let i = 0; i < nodes; i++) {
      nf[i * 6 + c] = src[i];
    }
  }

  const ni = new Int32Array(buffer, nodeIntOffset, nodes * 4);
  const intSrc = [bvh.nodeLeft, bvh.nodeRight, bvh.nodeCount, bvh.nodeParent];

  for (let c = 0; c < 4; c++) {
    const src = intSrc[c];

    for (let i = 0; i < nodes; i++) {
      ni[i * 4 + c] = src[i];
    }
  }

  new Int32Array(buffer, orderOffset, refs).set(bvh.primOrder.subarray(0, refs));

  if (includeAABB) {
    const av = new T(buffer, aabbOffset, prims * 6);
    const a = bvh.aabbs;
    const aSrc = [a.minX, a.minY, a.minZ, a.maxX, a.maxY, a.maxZ];

    for (let c = 0; c < 6; c++) {
      const src = aSrc[c];

      for (let i = 0; i < prims; i++) {
        av[i * 6 + c] = src[i];
      }
    }
  }

  return {
    buffer: buffer,
    nodeCount: nodes,
    refCount: refs,
    primCount: prims,
    valueType: code,
    transferable: [buffer]
  };
}

export function bvhFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, BVH_HEADER_INTS);

  if (header[0] !== BVH_MAGIC) {
    throw new Error("bvhFromTransferable: bad magic");
  }

  if (header[1] !== BVH_VERSION) {
    throw new Error("bvhFromTransferable: unsupported version " + header[1]);
  }

  const nodes = header[2];
  const refs = header[3];
  const prims = header[4];
  const code = header[5];
  const nodeFloatOffset = header[6];
  const nodeIntOffset = header[7];
  const orderOffset = header[8];
  const aabbOffset = header[9];
  const hasAABB = header[10] === 1;
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;

  const bvh = new BVH(opts);
  bvh._ensureNodes(nodes);
  bvh._ensureRefs(refs, false);

  const nf = new T(buffer, nodeFloatOffset, nodes * 6);
  const floatDst = [bvh.nodeMinX, bvh.nodeMinY, bvh.nodeMinZ, bvh.nodeMaxX, bvh.nodeMaxY, bvh.nodeMaxZ];

  for (let c = 0; c < 6; c++) {
    const dst = floatDst[c];

    for (let i = 0; i < nodes; i++) {
      dst[i] = nf[i * 6 + c];
    }
  }

  const ni = new Int32Array(buffer, nodeIntOffset, nodes * 4);
  const intDst = [bvh.nodeLeft, bvh.nodeRight, bvh.nodeCount, bvh.nodeParent];

  for (let c = 0; c < 4; c++) {
    const dst = intDst[c];

    for (let i = 0; i < nodes; i++) {
      dst[i] = ni[i * 4 + c];
    }
  }

  bvh.primOrder.set(new Int32Array(buffer, orderOffset, refs));
  bvh.nodeCount_ = nodes;
  bvh.refCount = refs;
  bvh.primCount = prims;

  if (hasAABB) {
    const soa = new AABBSOA(prims, { ArrayType: T });
    const av = new T(buffer, aabbOffset, prims * 6);
    const aDst = [soa.minX, soa.minY, soa.minZ, soa.maxX, soa.maxY, soa.maxZ];

    for (let c = 0; c < 6; c++) {
      const dst = aDst[c];

      for (let i = 0; i < prims; i++) {
        dst[i] = av[i * 6 + c];
      }
    }

    bvh.aabbs = soa;
  }

  if (nodes > 0) {
    bvh.minX = bvh.nodeMinX[0];
    bvh.minY = bvh.nodeMinY[0];
    bvh.minZ = bvh.nodeMinZ[0];
    bvh.maxX = bvh.nodeMaxX[0];
    bvh.maxY = bvh.nodeMaxY[0];
    bvh.maxZ = bvh.nodeMaxZ[0];
  }

  return bvh;
}

export function createBVHPacketPool(capacity) {
  return createPool(
    function bvhPacketFactory() {
      return { buffer: null, nodeCount: 0, refCount: 0, primCount: 0, valueType: VT_F64, transferable: null };
    },
    capacity || 8,
    function resetBVHPacket(p) {
      p.buffer = null;
      p.nodeCount = 0;
      p.transferable = null;
    }
  );
}

// ============================================================================
// 14. FIXED-STEP BVH STREAM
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

export function createBVHStream(batch, generator, options) {
  options = options || {};
  const autoRefit = options.autoRefit !== false;

  const scheduler = createFixedStepScheduler(options.hz || 60, function bvhFixedStep(dt) {
    batch.time += dt;
    batch.frame++;

    if (typeof generator === "function") {
      generator(batch, dt);
    }

    if (autoRefit) {
      refit(batch.bvh);
    }

    batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  }, options.maxSteps || 8);

  return {
    batch: batch,
    scheduler: scheduler,
    step: function bvhStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function bvhStreamReset() {
      scheduler.reset();
      batch.reset();
      return this;
    },
    get time() { return batch.time; },
    get frame() { return batch.frame; }
  };
}

export function createBVHWorkerPool(size) {
  return createPool(
    function bvhWorkerFactory() {
      return { busy: false, id: Math.random().toString(36).slice(2), packet: null };
    },
    size || 4,
    function resetBVHWorker(w) {
      w.busy = false;
      w.packet = null;
    }
  );
}

// ============================================================================
// 15. NAMESPACES
// ============================================================================
export const core = {
  BVH: BVH,
  BVHNode: BVHNode,
  AABBSOA: AABBSOA,
  BVHPool: BVHPool,
  createBVH: createBVH,
  buildSAH: buildSAH,
  buildMedian: buildMedian,
  buildSpatialSplit: buildSpatialSplit,
  buildSAHAsync: buildSAHAsync,
  buildMedianAsync: buildMedianAsync,
  refit: refit,
  refitAsync: refitAsync
};

export const storage = {
  createAABBSOA: createAABBSOA,
  createAABBSOAFromPositions: createAABBSOAFromPositions,
  fillAABBSOA: fillAABBSOA,
  releaseAABBSOA: releaseAABBSOA
};

export const traversal = {
  raycast: raycast,
  raycastAny: raycastAny,
  raycastClosest: raycastClosest,
  frustumCull: frustumCull,
  frustumCullChunked: frustumCullChunked,
  aabbQuery: aabbQuery,
  aabbQueryChunked: aabbQueryChunked,
  closestPointQuery: closestPointQuery,
  kNearestQuery: kNearestQuery
};

export const geometry = {
  aabbUnion: aabbUnion,
  aabbSurfaceArea: aabbSurfaceArea,
  aabbVolume: aabbVolume,
  aabbIntersect: aabbIntersect,
  aabbContainsPoint: aabbContainsPoint,
  aabbCenter: aabbCenter,
  aabbClosestPoint: aabbClosestPoint,
  aabbDistanceSq: aabbDistanceSq,
  rayAABB: rayAABB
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
  BVHPool: BVHPool,
  stats: poolStats
};

export const states = {
  Batch: BVHBatchState,
  create: createBVHBatch,
  track: trackBVH,
  untrack: untrackBVH,
  clearTracked: clearTrackedBVH,
  getTracked: getTrackedBVH,
  migrateAll: migrateAllBVHStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const gpu = {
  flagUpload: flagBVHUpload,
  createAttribute: createBVHAttribute,
  createGeometry: createBVHGeometry,
  createInterleaved: createBVHInterleavedBuffer,
  createDataTextureDescriptor: createBVHDataTextureDescriptor,
  streamNodes: streamBVHNodesToAttribute,
  streamIndices: streamBVHIndicesToAttribute,
  streamAABB: streamAABBSOAToAttribute,
  streamInterleaved: streamBVHToInterleaved
};

export const transfer = {
  toTransferable: bvhToTransferable,
  fromTransferable: bvhFromTransferable,
  createPacketPool: createBVHPacketPool
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createBVHStream: createBVHStream,
  createBVHWorkerPool: createBVHWorkerPool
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
  hash: hashFunctions,
  galactic: galacticScale
};

export const coreClasses = {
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
  core: core,
  storage: storage,
  traversal: traversal,
  geometry: geometry,
  pools: pools,
  states: states,
  precision: precision,
  gpu: gpu,
  transfer: transfer,
  animation: animation,
  math: math,
  coreClasses: coreClasses
};

// ============================================================================
// 16. FOUNDATION RE-EXPORTS
// ============================================================================
export {
  EPSILON,
  MAX_UNITS,
  LEAF_SIZE_DEFAULT,
  BINS_DEFAULT,
  MAX_DEPTH_DEFAULT,
  getPrecision,
  setPrecision,
  onPrecisionChange,
  getArrayType,
  yieldToMain,
  trackBVH,
  untrackBVH,
  clearTrackedBVH,
  getTrackedBVH,
  migrateAllBVHStates
};

// ============================================================================
// 17. DEFAULT EXPORT
// ============================================================================
export default {
  VERSION,
  EPSILON,
  MAX_UNITS,
  LEAF_SIZE_DEFAULT,
  BINS_DEFAULT,
  MAX_DEPTH_DEFAULT,
  StaticDrawUsage,
  DynamicDrawUsage,
  StreamDrawUsage,
  BVH,
  BVHNode,
  AABBSOA,
  BVHPool,
  BVHBatchState,
  core,
  storage,
  traversal,
  geometry,
  pools,
  states,
  precision,
  gpu,
  transfer,
  animation,
  math,
  coreClasses,
  namespace,
  createBVH,
  createBVHBatch,
  createAABBSOA,
  createAABBSOAFromPositions,
  fillAABBSOA,
  createBVHPacketPool,
  createBVHAttribute,
  createBVHGeometry,
  createBVHInterleavedBuffer,
  createBVHDataTextureDescriptor,
  createFixedStepScheduler,
  createBVHStream,
  createBVHWorkerPool,
  bvhToTransferable,
  bvhFromTransferable,
  buildSAH,
  buildMedian,
  buildSpatialSplit,
  buildSAHAsync,
  buildMedianAsync,
  refit,
  refitAsync,
  raycast,
  raycastAny,
  raycastClosest,
  frustumCull,
  aabbQuery,
  closestPointQuery,
  kNearestQuery,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  yieldToMain
};

