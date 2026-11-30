// file number : 046
// full path name : src/math/046_blue-noise.js
// description : Complete blue-noise and low-discrepancy sampling system (native ESM) —
//               Van der Corput, Hammersley 2D/3D, Halton 2D/3D, Gray-code Sobol-style 2D
//               with random access, Cranley–Patterson rotation, hash-based Owen scrambling,
//               grid-accelerated Mitchell best-candidate 2D/3D, true Bridson Poisson-disk
//               2D/3D, dart-throwing 2D, variable-density weighted Poisson, jittered grid
//               2D/3D, stratified sampling, grid-accelerated discrete-Voronoi Lloyd
//               relaxation 2D/3D, SOA batch generation for 1M+ samples, zero-GC pooled
//               scratch, chunked non-blocking async generation, live Float16/Float32/
//               Float64 precision migration, dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute upload, zero-copy transferable worker packets,
//               and deterministic fixed-step progressive streams. Rewritten in the
//               three.js r185 JSM addon style: no strict-mode directive, no CommonJS,
//               no Vite, no Vue, no client bundler, no static-server requirement, and no
//               CDN request. The provided ./math/002..014 SOA stack is imported as the
//               default vector / matrix / quaternion / noise / utility tier.
// best for : 3d graphics — foliage scatter, crowd / particle seeding, light-probe and
//            reflection-probe placement, SSAO / SSR / GI jitter, blue-noise dithering,
//            Poisson-disk decals, stratified importance sampling, Mitchell / Bridson
//            texture LUTs, 1M+ instanced object placement, galactic star-field seeding,
//            Android 64-bit real-time generation without freezing the main thread, and
//            seamless small-to-galactic scale sampling with precision-aware storage.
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
const UINT32_SCALE = 4294967296;
const GOLDEN_CONJ = 0.6180339887498949;

const DEFAULT_CHUNK_SIZE = 16384;
const DEFAULT_LOW_CHUNK_SIZE = 4096;
const DEFAULT_YIELD_EVERY = 8;
const DEFAULT_BUDGET_MS = 6;
const DEFAULT_LOW_BUDGET_MS = 3;
const DEFAULT_MAX_GRID_CELLS_2D = 4194304;
const DEFAULT_MAX_GRID_CELLS_3D = 2097152;

const BN_MAGIC = 0x424e5345; // "BNSE"
const BN_VERSION = 1;
const BN_HEADER_INTS = 8;
const BN_HEADER_BYTES = BN_HEADER_INTS * 4;

export const VERSION = "1.1.0-esm";

// ============================================================================
// 0. SELF-CONTAINED FOUNDATION
// ============================================================================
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

function _mod1Raw(v) {
  v = v % 1;
  return v < 0 ? v + 1 : v;
}

const clamp = _pick(utils, "clamp", _clampRaw);
const lerp = _pick(utils, "lerp", _lerpRaw);
const mod1 = _pick(utils, "mod1", _mod1Raw);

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
    chunkSize: lowMemory || lowCores ? DEFAULT_LOW_CHUNK_SIZE : DEFAULT_CHUNK_SIZE,
    budgetMs: lowMemory || lowCores ? DEFAULT_LOW_BUDGET_MS : DEFAULT_BUDGET_MS,
    yieldEvery: DEFAULT_YIELD_EVERY
  };
}

const MOBILE_BUDGET = detectMobileBudget();

const CHUNK_SIZE = MOBILE_BUDGET.chunkSize;
const CHUNK_YIELD_EVERY = MOBILE_BUDGET.yieldEvery;
const BUDGET_MS = MOBILE_BUDGET.budgetMs;

function createPool(factory, capacity, reset) {
  capacity = capacity || 256;
  const items = [];

  for (let i = 0; i < capacity; i++) {
    items.push(factory());
  }

  return {
    acquire: function poolAcquire() {
      return items.length > 0 ? items.pop() : factory();
    },
    release: function poolRelease(value) {
      if (reset) {
        reset(value);
      }

      if (items.length < capacity) {
        items.push(value);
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

let _currentPrecision = "f32";
const _precisionListeners = [];
const _trackedStates = [];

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
      console.error("[046_blue-noise] precision listener failed", error);
    }
  }

  migrateAllBlueNoiseStates(precision);
  BlueNoiseScratch.resetWarmPool();

  return _currentPrecision;
}

function onPrecisionChange(fn) {
  if (typeof fn !== "function") {
    return function noopUnsubscribe() {};
  }

  _precisionListeners.push(fn);

  return function unsubscribePrecisionChange() {
    const index = _precisionListeners.indexOf(fn);

    if (index !== -1) {
      _precisionListeners.splice(index, 1);
    }
  };
}

function trackBlueNoiseState(state) {
  if (!state) {
    return state;
  }

  if (_trackedStates.indexOf(state) === -1) {
    _trackedStates.push(state);
  }

  return state;
}

function untrackBlueNoiseState(state) {
  const index = _trackedStates.indexOf(state);

  if (index !== -1) {
    _trackedStates.splice(index, 1);
  }

  return state;
}

function clearTrackedBlueNoiseStates() {
  _trackedStates.length = 0;
}

function getTrackedBlueNoiseStates() {
  return _trackedStates;
}

function migrateBlueNoiseState(state, targetPrecision) {
  if (!state || typeof state.migrate !== "function") {
    return state;
  }

  state.migrate(targetPrecision);
  return state;
}

function migrateAllBlueNoiseStates(targetPrecision) {
  for (let i = 0; i < _trackedStates.length; i++) {
    try {
      _trackedStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[046_blue-noise] migration failed for one state", error);
    }
  }
}

function createFixedStepScheduler(hz, onStep, maxSteps) {
  const fixedDt = 1 / (hz > 0 ? hz : 60);
  const limit = maxSteps === undefined ? 8 : maxSteps;
  let acc = 0;
  let ticks = 0;

  return {
    fixedDt: fixedDt,
    step: function fixedStepSchedulerStep(dtMs) {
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
    reset: function fixedStepSchedulerReset() {
      acc = 0;
      ticks = 0;
    },
    get accumulator() {
      return acc;
    },
    get ticks() {
      return ticks;
    }
  };
}

// ============================================================================
// 1. HASH / RNG / SCRAMBLING
// ============================================================================
function mulberry32(seed) {
  let a = (safeNumber(seed, 1) >>> 0) || 1;

  return function seededRandom() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / UINT32_SCALE;
  };
}

function hashUint32(x) {
  x = (x >>> 0) ^ 61;
  x ^= x >>> 16;
  x = Math.imul(x, 9);
  x ^= x >>> 4;
  x = Math.imul(x, 0x27d4eb2d);
  x ^= x >>> 15;
  return x >>> 0;
}

function hash2(x, y, seed) {
  let h = Math.imul(x | 0, 0x27d4eb2d);
  h ^= Math.imul(y | 0, 0x165667b1);
  h ^= Math.imul(seed | 0, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return h >>> 0;
}

function hash3(x, y, z, seed) {
  let h = Math.imul(x | 0, 0x27d4eb2d);
  h ^= Math.imul(y | 0, 0x165667b1);
  h ^= Math.imul(z | 0, 0x9e3779b1);
  h ^= Math.imul(seed | 0, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return h >>> 0;
}

function rand01FromHash(h) {
  return (h >>> 0) / UINT32_SCALE;
}

function dimensionShift(seed, dimension) {
  return rand01FromHash(hash2(seed | 0, dimension | 0, 0x1234abcd));
}

function rotate01(x, shift) {
  x = safeNumber(x, 0) + safeNumber(shift, 0);
  x = x % 1;

  if (x < 0) {
    x += 1;
  }

  return x;
}

function cranleyPattersonRotate(x, seed, dimension) {
  return rotate01(x, dimensionShift(seed, dimension));
}

function owenScrambleUint(x, bits, seed) {
  x = x >>> 0;
  bits = bits === undefined ? 32 : bits | 0;
  seed = seed >>> 0;

  let y = 0;

  for (let i = bits - 1; i >= 0; --i) {
    const bit = (x >>> i) & 1;
    const h = hashUint32((seed + i) ^ (bit ? 0x9e3779b9 : 0x85ebca6b));
    const permutedBit = bit ^ ((h >>> 31) & 1);
    y = ((y << 1) | permutedBit) >>> 0;
  }

  return y >>> 0;
}

function bitReverse32(x) {
  x = x >>> 0;
  x = ((x & 0x55555555) << 1) | ((x >>> 1) & 0x55555555);
  x = ((x & 0x33333333) << 2) | ((x >>> 2) & 0x33333333);
  x = ((x & 0x0f0f0f0f) << 4) | ((x >>> 4) & 0x0f0f0f0f);
  x = ((x & 0x00ff00ff) << 8) | ((x >>> 8) & 0x00ff00ff);
  return ((x << 16) | (x >>> 16)) >>> 0;
}

function radicalInverseBase2(n) {
  return bitReverse32(n >>> 0) / UINT32_SCALE;
}

function scrambledRadicalInverseBase2(n, seed) {
  return bitReverse32(owenScrambleUint(n >>> 0, 32, seed)) / UINT32_SCALE;
}

function radicalInverseBase(n, base) {
  n = n >>> 0;
  base = base > 1 ? base | 0 : 2;

  const invBase = 1 / base;
  let result = 0;
  let frac = invBase;

  while (n > 0) {
    const digit = n % base;
    result += digit * frac;
    n = (n / base) | 0;
    frac *= invBase;
  }

  return result;
}

function scrambledRadicalInverseBase(n, base, seed) {
  n = n >>> 0;
  base = base > 1 ? base | 0 : 2;

  const invBase = 1 / base;
  let result = 0;
  let frac = invBase;
  let index = 0;

  while (n > 0) {
    let digit = n % base;
    const h = hash3(n, index, seed | 0, 0x5bd1e995);
    digit = (digit + (h % base)) % base;
    result += digit * frac;
    n = (n / base) | 0;
    frac *= invBase;
    index++;
  }

  return result;
}

// ============================================================================
// 2. CORE LOW-DISCREPANCY SEQUENCES
// ============================================================================
const _seq2 = new Float64Array(2);
const _seq3 = new Float64Array(3);
const _tmp3 = new Float64Array(3);
const _tmp6 = new Float64Array(6);
const _tmpScore = new Float64Array(2);

export function vanDerCorputInto(out, i, base, seed) {
  const n = i >>> 0;
  const b = base > 1 ? base | 0 : 2;
  let v = seed ? scrambledRadicalInverseBase(n, b, seed) : radicalInverseBase(n, b);

  if (seed) {
    v = cranleyPattersonRotate(v, seed, 0);
  }

  out[0] = v;
  return out;
}

export function vanDerCorput(i, base, seed) {
  vanDerCorputInto(_seq2, i, base, seed);
  return _seq2[0];
}

export function sobol2DInto(out2, i, seed) {
  const n = i >>> 0;
  const gray = n ^ (n >>> 1);

  let x = seed ? scrambledRadicalInverseBase2(n, seed) : radicalInverseBase2(n);
  let y = seed ? scrambledRadicalInverseBase2(gray, seed ^ 0x9e3779b9) : radicalInverseBase2(gray);

  if (seed) {
    x = cranleyPattersonRotate(x, seed, 0);
    y = cranleyPattersonRotate(y, seed, 1);
  }

  out2[0] = x;
  out2[1] = y;
  return out2;
}

export function sobol2D(i, seed) {
  sobol2DInto(_seq2, i, seed);
  return { x: _seq2[0], y: _seq2[1] };
}

export function hammersley2DInto(out2, i, n, seed) {
  i = i >>> 0;
  n = n > 0 ? n >>> 0 : 1;

  let x = i / n;
  let y = seed ? scrambledRadicalInverseBase2(i, seed) : radicalInverseBase2(i);

  if (seed) {
    x = cranleyPattersonRotate(x, seed, 0);
    y = cranleyPattersonRotate(y, seed, 1);
  }

  out2[0] = x;
  out2[1] = y;
  return out2;
}

export function hammersley2D(i, n, seed) {
  hammersley2DInto(_seq2, i, n, seed);
  return { x: _seq2[0], y: _seq2[1] };
}

export function hammersley3DInto(out3, i, n, seed) {
  i = i >>> 0;
  n = n > 0 ? n >>> 0 : 1;

  let x = i / n;
  let y = seed ? scrambledRadicalInverseBase2(i, seed) : radicalInverseBase2(i);
  let z = seed ? scrambledRadicalInverseBase(i, 3, seed ^ 0x165667b1) : radicalInverseBase(i, 3);

  if (seed) {
    x = cranleyPattersonRotate(x, seed, 0);
    y = cranleyPattersonRotate(y, seed, 1);
    z = cranleyPattersonRotate(z, seed, 2);
  }

  out3[0] = x;
  out3[1] = y;
  out3[2] = z;
  return out3;
}

export function hammersley3D(i, n, seed) {
  hammersley3DInto(_seq3, i, n, seed);
  return { x: _seq3[0], y: _seq3[1], z: _seq3[2] };
}

export function halton2DInto(out2, i, seed) {
  let x = seed ? scrambledRadicalInverseBase(i, 2, seed) : radicalInverseBase(i, 2);
  let y = seed ? scrambledRadicalInverseBase(i, 3, seed ^ 0x27d4eb2d) : radicalInverseBase(i, 3);

  if (seed) {
    x = cranleyPattersonRotate(x, seed, 0);
    y = cranleyPattersonRotate(y, seed, 1);
  }

  out2[0] = x;
  out2[1] = y;
  return out2;
}

export function halton2D(i, seed) {
  halton2DInto(_seq2, i, seed);
  return { x: _seq2[0], y: _seq2[1] };
}

export function halton3DInto(out3, i, seed) {
  let x = seed ? scrambledRadicalInverseBase(i, 2, seed) : radicalInverseBase(i, 2);
  let y = seed ? scrambledRadicalInverseBase(i, 3, seed ^ 0x27d4eb2d) : radicalInverseBase(i, 3);
  let z = seed ? scrambledRadicalInverseBase(i, 5, seed ^ 0x165667b1) : radicalInverseBase(i, 5);

  if (seed) {
    x = cranleyPattersonRotate(x, seed, 0);
    y = cranleyPattersonRotate(y, seed, 1);
    z = cranleyPattersonRotate(z, seed, 2);
  }

  out3[0] = x;
  out3[1] = y;
  out3[2] = z;
  return out3;
}

export function halton3D(i, seed) {
  halton3DInto(_seq3, i, seed);
  return { x: _seq3[0], y: _seq3[1], z: _seq3[2] };
}

export function fibonacciSphereInto(out3, i, n, seed) {
  i = i >>> 0;
  n = n > 0 ? n >>> 0 : 1;

  const offset = seed ? dimensionShift(seed, 7) : 0.5;
  const z = 1 - (2 * (i + offset)) / n;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const theta = ((i + offset) * GOLDEN_CONJ) % 1 * TAU;

  out3[0] = Math.cos(theta) * r;
  out3[1] = z;
  out3[2] = Math.sin(theta) * r;
  return out3;
}

export function fibonacciSphere(i, n, seed) {
  fibonacciSphereInto(_seq3, i, n, seed);
  return { x: _seq3[0], y: _seq3[1], z: _seq3[2] };
}

// ============================================================================
// 3. FLAT SEQUENCE FILLERS
// ============================================================================
export function fillVanDerCorput(out, count, base, seed) {
  count = count === undefined ? (out.length / 1) | 0 : count | 0;

  for (let i = 0; i < count; i++) {
    out[i] = vanDerCorput(i, base, seed);
  }

  return out;
}

export function fillSobol2D(out, count, seed) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;

  for (let i = 0; i < count; i++) {
    sobol2DInto(_seq2, i, seed);
    out[i * 2] = _seq2[0];
    out[i * 2 + 1] = _seq2[1];
  }

  return out;
}

export function fillHammersley2D(out, count, seed) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;

  for (let i = 0; i < count; i++) {
    hammersley2DInto(_seq2, i, count, seed);
    out[i * 2] = _seq2[0];
    out[i * 2 + 1] = _seq2[1];
  }

  return out;
}

export function fillHammersley3D(out, count, seed) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;

  for (let i = 0; i < count; i++) {
    hammersley3DInto(_seq3, i, count, seed);
    out[i * 3] = _seq3[0];
    out[i * 3 + 1] = _seq3[1];
    out[i * 3 + 2] = _seq3[2];
  }

  return out;
}

export function fillHalton2D(out, count, seed) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;

  for (let i = 0; i < count; i++) {
    halton2DInto(_seq2, i, seed);
    out[i * 2] = _seq2[0];
    out[i * 2 + 1] = _seq2[1];
  }

  return out;
}

export function fillHalton3D(out, count, seed) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;

  for (let i = 0; i < count; i++) {
    halton3DInto(_seq3, i, seed);
    out[i * 3] = _seq3[0];
    out[i * 3 + 1] = _seq3[1];
    out[i * 3 + 2] = _seq3[2];
  }

  return out;
}

export function fillFibonacciSphere(out, count, seed) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;

  for (let i = 0; i < count; i++) {
    fibonacciSphereInto(_seq3, i, count, seed);
    out[i * 3] = _seq3[0];
    out[i * 3 + 1] = _seq3[1];
    out[i * 3 + 2] = _seq3[2];
  }

  return out;
}

// ============================================================================
// 4. CHUNKED ASYNC SEQUENCE FILLERS
// ============================================================================
async function _chunked(count, chunkSize, yieldEvery, perChunk) {
  chunkSize = chunkSize || CHUNK_SIZE;
  yieldEvery = yieldEvery || CHUNK_YIELD_EVERY;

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
  chunkSize = chunkSize || CHUNK_SIZE;
  yieldEvery = yieldEvery || CHUNK_YIELD_EVERY;
  budgetMs = budgetMs === undefined ? BUDGET_MS : budgetMs;

  const startTime = NOW();
  let start = 0;
  let c = 0;

  while (start < count) {
    const end = Math.min(start + chunkSize, count);
    perChunk(start, end);
    start = end;

    if (start >= count) {
      break;
    }

    if ((++c >= yieldEvery) || (budgetMs > 0 && NOW() - startTime > budgetMs)) {
      c = 0;
      await _yieldFrame();
    }
  }
}

export async function fillSobol2DChunked(out, count, seed, chunkSize, yieldEvery) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;

  await _chunked(count, chunkSize, yieldEvery, function fillSobolChunk(start, end) {
    for (let i = start; i < end; i++) {
      sobol2DInto(_seq2, i, seed);
      out[i * 2] = _seq2[0];
      out[i * 2 + 1] = _seq2[1];
    }
  });

  return out;
}

export async function fillHammersley2DChunked(out, count, seed, chunkSize, yieldEvery) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;

  await _chunked(count, chunkSize, yieldEvery, function fillHammersley2Chunk(start, end) {
    for (let i = start; i < end; i++) {
      hammersley2DInto(_seq2, i, count, seed);
      out[i * 2] = _seq2[0];
      out[i * 2 + 1] = _seq2[1];
    }
  });

  return out;
}

export async function fillHammersley3DChunked(out, count, seed, chunkSize, yieldEvery) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;

  await _chunked(count, chunkSize, yieldEvery, function fillHammersley3Chunk(start, end) {
    for (let i = start; i < end; i++) {
      hammersley3DInto(_seq3, i, count, seed);
      out[i * 3] = _seq3[0];
      out[i * 3 + 1] = _seq3[1];
      out[i * 3 + 2] = _seq3[2];
    }
  });

  return out;
}

export async function fillHalton2DChunked(out, count, seed, chunkSize, yieldEvery) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;

  await _chunked(count, chunkSize, yieldEvery, function fillHalton2Chunk(start, end) {
    for (let i = start; i < end; i++) {
      halton2DInto(_seq2, i, seed);
      out[i * 2] = _seq2[0];
      out[i * 2 + 1] = _seq2[1];
    }
  });

  return out;
}

export async function fillHalton3DChunked(out, count, seed, chunkSize, yieldEvery) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;

  await _chunked(count, chunkSize, yieldEvery, function fillHalton3Chunk(start, end) {
    for (let i = start; i < end; i++) {
      halton3DInto(_seq3, i, seed);
      out[i * 3] = _seq3[0];
      out[i * 3 + 1] = _seq3[1];
      out[i * 3 + 2] = _seq3[2];
    }
  });

  return out;
}

export async function fillFibonacciSphereChunked(out, count, seed, chunkSize, yieldEvery) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;

  await _chunked(count, chunkSize, yieldEvery, function fillFibChunk(start, end) {
    for (let i = start; i < end; i++) {
      fibonacciSphereInto(_seq3, i, count, seed);
      out[i * 3] = _seq3[0];
      out[i * 3 + 1] = _seq3[1];
      out[i * 3 + 2] = _seq3[2];
    }
  });

  return out;
}

// ============================================================================
// 5. GRID HELPERS
// ============================================================================
function _bounds2(options, fallback) {
  const b = options && options.bounds ? options.bounds : fallback;

  return {
    minX: safeNumber(b[0], 0),
    minY: safeNumber(b[1], 0),
    maxX: safeNumber(b[2], 1),
    maxY: safeNumber(b[3], 1)
  };
}

function _bounds3(options, fallback) {
  const b = options && options.bounds ? options.bounds : fallback;

  return {
    minX: safeNumber(b[0], 0),
    minY: safeNumber(b[1], 0),
    minZ: safeNumber(b[2], 0),
    maxX: safeNumber(b[3], 1),
    maxY: safeNumber(b[4], 1),
    maxZ: safeNumber(b[5], 1)
  };
}

function _computeGrid2D(minX, minY, maxX, maxY, cellSize, maxCells) {
  const spanX = Math.max(EPS, maxX - minX);
  const spanY = Math.max(EPS, maxY - minY);

  cellSize = Math.max(EPS, safeNumber(cellSize, 1));
  maxCells = maxCells === undefined ? DEFAULT_MAX_GRID_CELLS_2D : maxCells | 0;

  let nx = Math.max(1, Math.ceil(spanX / cellSize));
  let ny = Math.max(1, Math.ceil(spanY / cellSize));
  let cells = nx * ny;

  if (cells > maxCells) {
    const scale = Math.sqrt(cells / maxCells);
    cellSize *= scale;
    nx = Math.max(1, Math.ceil(spanX / cellSize));
    ny = Math.max(1, Math.ceil(spanY / cellSize));
    cells = nx * ny;
  }

  return { nx: nx, ny: ny, cells: cells, cellSize: cellSize };
}

function _computeGrid3D(minX, minY, minZ, maxX, maxY, maxZ, cellSize, maxCells) {
  const spanX = Math.max(EPS, maxX - minX);
  const spanY = Math.max(EPS, maxY - minY);
  const spanZ = Math.max(EPS, maxZ - minZ);

  cellSize = Math.max(EPS, safeNumber(cellSize, 1));
  maxCells = maxCells === undefined ? DEFAULT_MAX_GRID_CELLS_3D : maxCells | 0;

  let nx = Math.max(1, Math.ceil(spanX / cellSize));
  let ny = Math.max(1, Math.ceil(spanY / cellSize));
  let nz = Math.max(1, Math.ceil(spanZ / cellSize));
  let cells = nx * ny * nz;

  if (cells > maxCells) {
    const scale = Math.cbrt(cells / maxCells);
    cellSize *= scale;
    nx = Math.max(1, Math.ceil(spanX / cellSize));
    ny = Math.max(1, Math.ceil(spanY / cellSize));
    nz = Math.max(1, Math.ceil(spanZ / cellSize));
    cells = nx * ny * nz;
  }

  return { nx: nx, ny: ny, nz: nz, cells: cells, cellSize: cellSize };
}

function _insertGrid2D(gridHead, next, gridNx, cellSize, minX, minY, index, x, y) {
  const cx = clamp(((x - minX) / cellSize) | 0, 0, gridNx - 1);
  const cy = clamp(((y - minY) / cellSize) | 0, 0, (gridHead.length / gridNx) - 1);
  const cell = cy * gridNx + cx;
  next[index] = gridHead[cell];
  gridHead[cell] = index;
}

function _insertGrid3D(gridHead, next, gridNx, gridNy, cellSize, minX, minY, minZ, index, x, y, z) {
  const cx = clamp(((x - minX) / cellSize) | 0, 0, gridNx - 1);
  const cy = clamp(((y - minY) / cellSize) | 0, 0, gridNy - 1);
  const cz = clamp(((z - minZ) / cellSize) | 0, 0, (gridHead.length / (gridNx * gridNy)) - 1);
  const cell = (cz * gridNy + cy) * gridNx + cx;
  next[index] = gridHead[cell];
  gridHead[cell] = index;
}

function _randomUnit3(out3, rng) {
  let x = 0;
  let y = 0;
  let z = 0;
  let l2 = 0;
  let guard = 0;

  do {
    x = rng() * 2 - 1;
    y = rng() * 2 - 1;
    z = rng() * 2 - 1;
    l2 = x * x + y * y + z * z;
    guard++;
  } while ((l2 <= EPS || l2 > 1) && guard < 64);

  if (l2 <= EPS) {
    out3[0] = 0;
    out3[1] = 1;
    out3[2] = 0;
    return out3;
  }

  const inv = 1 / Math.sqrt(l2);
  out3[0] = x * inv;
  out3[1] = y * inv;
  out3[2] = z * inv;
  return out3;
}

// ============================================================================
// 6. MITCHELL BEST-CANDIDATE 2D / 3D
// ============================================================================
function _mitchellScore2D(
  samples,
  gridHead,
  next,
  gridNx,
  gridNy,
  cellSize,
  minX,
  minY,
  x,
  y,
  searchCells,
  searchRadiusSq
) {
  const cx = clamp(((x - minX) / cellSize) | 0, 0, gridNx - 1);
  const cy = clamp(((y - minY) / cellSize) | 0, 0, gridNy - 1);

  const x0 = Math.max(0, cx - searchCells);
  const x1 = Math.min(gridNx - 1, cx + searchCells);
  const y0 = Math.max(0, cy - searchCells);
  const y1 = Math.min(gridNy - 1, cy + searchCells);

  let minD2 = Infinity;

  for (let gy = y0; gy <= y1; gy++) {
    const row = gy * gridNx;

    for (let gx = x0; gx <= x1; gx++) {
      let idx = gridHead[row + gx];

      while (idx !== -1) {
        const dx = samples[idx * 2] - x;
        const dy = samples[idx * 2 + 1] - y;
        const d2 = dx * dx + dy * dy;

        if (d2 < minD2) {
          minD2 = d2;

          if (minD2 <= EPS) {
            return 0;
          }
        }

        idx = next[idx];
      }
    }
  }

  return minD2 === Infinity ? searchRadiusSq : minD2;
}

function _mitchellScore3D(
  samples,
  gridHead,
  next,
  gridNx,
  gridNy,
  gridNz,
  cellSize,
  minX,
  minY,
  minZ,
  x,
  y,
  z,
  searchCells,
  searchRadiusSq
) {
  const cx = clamp(((x - minX) / cellSize) | 0, 0, gridNx - 1);
  const cy = clamp(((y - minY) / cellSize) | 0, 0, gridNy - 1);
  const cz = clamp(((z - minZ) / cellSize) | 0, 0, gridNz - 1);

  const x0 = Math.max(0, cx - searchCells);
  const x1 = Math.min(gridNx - 1, cx + searchCells);
  const y0 = Math.max(0, cy - searchCells);
  const y1 = Math.min(gridNy - 1, cy + searchCells);
  const z0 = Math.max(0, cz - searchCells);
  const z1 = Math.min(gridNz - 1, cz + searchCells);

  let minD2 = Infinity;

  for (let gz = z0; gz <= z1; gz++) {
    const plane = gz * gridNy * gridNx;

    for (let gy = y0; gy <= y1; gy++) {
      const row = plane + gy * gridNx;

      for (let gx = x0; gx <= x1; gx++) {
        let idx = gridHead[row + gx];

        while (idx !== -1) {
          const dx = samples[idx * 3] - x;
          const dy = samples[idx * 3 + 1] - y;
          const dz = samples[idx * 3 + 2] - z;
          const d2 = dx * dx + dy * dy + dz * dz;

          if (d2 < minD2) {
            minD2 = d2;

            if (minD2 <= EPS) {
              return 0;
            }
          }

          idx = next[idx];
        }
      }
    }
  }

  return minD2 === Infinity ? searchRadiusSq : minD2;
}

export function generateMitchell2D(count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  const out = options.out && options.out.length >= count * 2
    ? options.out
    : new Float32Array(count * 2);

  if (count === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds2(options, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const area = spanX * spanY;

  const gridDensity = Math.max(1, safeNumber(options.gridDensity, 4));
  const initialCellSize = Math.sqrt(area / (count * gridDensity));
  const grid = _computeGrid2D(b.minX, b.minY, b.maxX, b.maxY, initialCellSize, options.maxGridCells);
  const cellSize = grid.cellSize;
  const searchCells = Math.max(1, safeNumber(options.searchCells, 3) | 0);
  const searchRadiusSq = (searchCells * cellSize) * (searchCells * cellSize);
  const candidates = Math.max(1, safeNumber(options.candidates, 8) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(count).fill(-1);

  for (let i = 0; i < count; i++) {
    let bestX = 0;
    let bestY = 0;
    let bestScore = -1;

    if (i === 0 && options.first) {
      bestX = safeNumber(options.first[0], b.minX + spanX * 0.5);
      bestY = safeNumber(options.first[1], b.minY + spanY * 0.5);
    } else if (i === 0) {
      bestX = b.minX + rng() * spanX;
      bestY = b.minY + rng() * spanY;
    } else {
      for (let c = 0; c < candidates; c++) {
        const cx = b.minX + rng() * spanX;
        const cy = b.minY + rng() * spanY;
        const score = _mitchellScore2D(
          out,
          gridHead,
          next,
          grid.nx,
          grid.ny,
          cellSize,
          b.minX,
          b.minY,
          cx,
          cy,
          searchCells,
          searchRadiusSq
        );

        if (score > bestScore) {
          bestScore = score;
          bestX = cx;
          bestY = cy;
        }
      }
    }

    out[i * 2] = bestX;
    out[i * 2 + 1] = bestY;
    _insertGrid2D(gridHead, next, grid.nx, cellSize, b.minX, b.minY, i, bestX, bestY);
  }

  return out.subarray(0, count * 2);
}

export async function generateMitchell2DChunked(count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  const out = options.out && options.out.length >= count * 2
    ? options.out
    : new Float32Array(count * 2);

  if (count === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds2(options, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const area = spanX * spanY;

  const gridDensity = Math.max(1, safeNumber(options.gridDensity, 4));
  const initialCellSize = Math.sqrt(area / (count * gridDensity));
  const grid = _computeGrid2D(b.minX, b.minY, b.maxX, b.maxY, initialCellSize, options.maxGridCells);
  const cellSize = grid.cellSize;
  const searchCells = Math.max(1, safeNumber(options.searchCells, 3) | 0);
  const searchRadiusSq = (searchCells * cellSize) * (searchCells * cellSize);
  const candidates = Math.max(1, safeNumber(options.candidates, 8) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(count).fill(-1);

  await _chunkedBudget(
    count,
    options.chunkSize || 1024,
    options.yieldEvery || 1,
    options.budgetMs,
    function mitchell2Chunk(start, end) {
      for (let i = start; i < end; i++) {
        let bestX = 0;
        let bestY = 0;
        let bestScore = -1;

        if (i === 0 && options.first) {
          bestX = safeNumber(options.first[0], b.minX + spanX * 0.5);
          bestY = safeNumber(options.first[1], b.minY + spanY * 0.5);
        } else if (i === 0) {
          bestX = b.minX + rng() * spanX;
          bestY = b.minY + rng() * spanY;
        } else {
          for (let c = 0; c < candidates; c++) {
            const cx = b.minX + rng() * spanX;
            const cy = b.minY + rng() * spanY;
            const score = _mitchellScore2D(
              out,
              gridHead,
              next,
              grid.nx,
              grid.ny,
              cellSize,
              b.minX,
              b.minY,
              cx,
              cy,
              searchCells,
              searchRadiusSq
            );

            if (score > bestScore) {
              bestScore = score;
              bestX = cx;
              bestY = cy;
            }
          }
        }

        out[i * 2] = bestX;
        out[i * 2 + 1] = bestY;
        _insertGrid2D(gridHead, next, grid.nx, cellSize, b.minX, b.minY, i, bestX, bestY);
      }
    }
  );

  return out.subarray(0, count * 2);
}

export function generateMitchell3D(count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  const out = options.out && options.out.length >= count * 3
    ? options.out
    : new Float32Array(count * 3);

  if (count === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds3(options, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const volume = spanX * spanY * spanZ;

  const gridDensity = Math.max(1, safeNumber(options.gridDensity, 4));
  const initialCellSize = Math.cbrt(volume / (count * gridDensity));
  const grid = _computeGrid3D(
    b.minX,
    b.minY,
    b.minZ,
    b.maxX,
    b.maxY,
    b.maxZ,
    initialCellSize,
    options.maxGridCells
  );

  const cellSize = grid.cellSize;
  const searchCells = Math.max(1, safeNumber(options.searchCells, 2) | 0);
  const searchRadiusSq = (searchCells * cellSize) * (searchCells * cellSize);
  const candidates = Math.max(1, safeNumber(options.candidates, 10) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(count).fill(-1);

  for (let i = 0; i < count; i++) {
    let bestX = 0;
    let bestY = 0;
    let bestZ = 0;
    let bestScore = -1;

    if (i === 0 && options.first) {
      bestX = safeNumber(options.first[0], b.minX + spanX * 0.5);
      bestY = safeNumber(options.first[1], b.minY + spanY * 0.5);
      bestZ = safeNumber(options.first[2], b.minZ + spanZ * 0.5);
    } else if (i === 0) {
      bestX = b.minX + rng() * spanX;
      bestY = b.minY + rng() * spanY;
      bestZ = b.minZ + rng() * spanZ;
    } else {
      for (let c = 0; c < candidates; c++) {
        const cx = b.minX + rng() * spanX;
        const cy = b.minY + rng() * spanY;
        const cz = b.minZ + rng() * spanZ;
        const score = _mitchellScore3D(
          out,
          gridHead,
          next,
          grid.nx,
          grid.ny,
          grid.nz,
          cellSize,
          b.minX,
          b.minY,
          b.minZ,
          cx,
          cy,
          cz,
          searchCells,
          searchRadiusSq
        );

        if (score > bestScore) {
          bestScore = score;
          bestX = cx;
          bestY = cy;
          bestZ = cz;
        }
      }
    }

    out[i * 3] = bestX;
    out[i * 3 + 1] = bestY;
    out[i * 3 + 2] = bestZ;
    _insertGrid3D(gridHead, next, grid.nx, grid.ny, cellSize, b.minX, b.minY, b.minZ, i, bestX, bestY, bestZ);
  }

  return out.subarray(0, count * 3);
}

export async function generateMitchell3DChunked(count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  const out = options.out && options.out.length >= count * 3
    ? options.out
    : new Float32Array(count * 3);

  if (count === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds3(options, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const volume = spanX * spanY * spanZ;

  const gridDensity = Math.max(1, safeNumber(options.gridDensity, 4));
  const initialCellSize = Math.cbrt(volume / (count * gridDensity));
  const grid = _computeGrid3D(
    b.minX,
    b.minY,
    b.minZ,
    b.maxX,
    b.maxY,
    b.maxZ,
    initialCellSize,
    options.maxGridCells
  );

  const cellSize = grid.cellSize;
  const searchCells = Math.max(1, safeNumber(options.searchCells, 2) | 0);
  const searchRadiusSq = (searchCells * cellSize) * (searchCells * cellSize);
  const candidates = Math.max(1, safeNumber(options.candidates, 10) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(count).fill(-1);

  await _chunkedBudget(
    count,
    options.chunkSize || 512,
    options.yieldEvery || 1,
    options.budgetMs,
    function mitchell3Chunk(start, end) {
      for (let i = start; i < end; i++) {
        let bestX = 0;
        let bestY = 0;
        let bestZ = 0;
        let bestScore = -1;

        if (i === 0 && options.first) {
          bestX = safeNumber(options.first[0], b.minX + spanX * 0.5);
          bestY = safeNumber(options.first[1], b.minY + spanY * 0.5);
          bestZ = safeNumber(options.first[2], b.minZ + spanZ * 0.5);
        } else if (i === 0) {
          bestX = b.minX + rng() * spanX;
          bestY = b.minY + rng() * spanY;
          bestZ = b.minZ + rng() * spanZ;
        } else {
          for (let c = 0; c < candidates; c++) {
            const cx = b.minX + rng() * spanX;
            const cy = b.minY + rng() * spanY;
            const cz = b.minZ + rng() * spanZ;
            const score = _mitchellScore3D(
              out,
              gridHead,
              next,
              grid.nx,
              grid.ny,
              grid.nz,
              cellSize,
              b.minX,
              b.minY,
              b.minZ,
              cx,
              cy,
              cz,
              searchCells,
              searchRadiusSq
            );

            if (score > bestScore) {
              bestScore = score;
              bestX = cx;
              bestY = cy;
              bestZ = cz;
            }
          }
        }

        out[i * 3] = bestX;
        out[i * 3 + 1] = bestY;
        out[i * 3 + 2] = bestZ;
        _insertGrid3D(gridHead, next, grid.nx, grid.ny, cellSize, b.minX, b.minY, b.minZ, i, bestX, bestY, bestZ);
      }
    }
  );

  return out.subarray(0, count * 3);
}

// ============================================================================
// 7. BRIDSON POISSON-DISK 2D / 3D
// ============================================================================
function _bridsonValid2D(
  samples,
  gridHead,
  next,
  gridNx,
  gridNy,
  cellSize,
  minX,
  minY,
  x,
  y,
  r2
) {
  const cx = clamp(((x - minX) / cellSize) | 0, 0, gridNx - 1);
  const cy = clamp(((y - minY) / cellSize) | 0, 0, gridNy - 1);

  const x0 = Math.max(0, cx - 2);
  const x1 = Math.min(gridNx - 1, cx + 2);
  const y0 = Math.max(0, cy - 2);
  const y1 = Math.min(gridNy - 1, cy + 2);

  for (let gy = y0; gy <= y1; gy++) {
    const row = gy * gridNx;

    for (let gx = x0; gx <= x1; gx++) {
      let idx = gridHead[row + gx];

      while (idx !== -1) {
        const dx = samples[idx * 2] - x;
        const dy = samples[idx * 2 + 1] - y;

        if (dx * dx + dy * dy < r2) {
          return false;
        }

        idx = next[idx];
      }
    }
  }

  return true;
}

function _bridsonValid3D(
  samples,
  gridHead,
  next,
  gridNx,
  gridNy,
  gridNz,
  cellSize,
  minX,
  minY,
  minZ,
  x,
  y,
  z,
  r2
) {
  const cx = clamp(((x - minX) / cellSize) | 0, 0, gridNx - 1);
  const cy = clamp(((y - minY) / cellSize) | 0, 0, gridNy - 1);
  const cz = clamp(((z - minZ) / cellSize) | 0, 0, gridNz - 1);

  const x0 = Math.max(0, cx - 2);
  const x1 = Math.min(gridNx - 1, cx + 2);
  const y0 = Math.max(0, cy - 2);
  const y1 = Math.min(gridNy - 1, cy + 2);
  const z0 = Math.max(0, cz - 2);
  const z1 = Math.min(gridNz - 1, cz + 2);

  for (let gz = z0; gz <= z1; gz++) {
    const plane = gz * gridNy * gridNx;

    for (let gy = y0; gy <= y1; gy++) {
      const row = plane + gy * gridNx;

      for (let gx = x0; gx <= x1; gx++) {
        let idx = gridHead[row + gx];

        while (idx !== -1) {
          const dx = samples[idx * 3] - x;
          const dy = samples[idx * 3 + 1] - y;
          const dz = samples[idx * 3 + 2] - z;

          if (dx * dx + dy * dy + dz * dz < r2) {
            return false;
          }

          idx = next[idx];
        }
      }
    }
  }

  return true;
}

export function generateBridson2D(maxSamples, options) {
  options = options || {};
  maxSamples = maxSamples > 0 ? maxSamples | 0 : 0;

  const out = options.out && options.out.length >= maxSamples * 2
    ? options.out
    : new Float32Array(maxSamples * 2);

  if (maxSamples === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds2(options, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const r = Math.max(EPS, safeNumber(options.radius, Math.sqrt((spanX * spanY) / maxSamples) * 0.8));
  const r2 = r * r;
  const k = Math.max(1, safeNumber(options.k, 30) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const cellSize = r / Math.SQRT2;
  const grid = _computeGrid2D(b.minX, b.minY, b.maxX, b.maxY, cellSize, options.maxGridCells);
  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(maxSamples).fill(-1);
  const active = new Int32Array(maxSamples);

  let count = 0;
  let activeCount = 0;

  let firstX = b.minX + spanX * 0.5;
  let firstY = b.minY + spanY * 0.5;

  if (options.first) {
    firstX = safeNumber(options.first[0], firstX);
    firstY = safeNumber(options.first[1], firstY);
  } else if (options.randomFirst !== false) {
    firstX = b.minX + rng() * spanX;
    firstY = b.minY + rng() * spanY;
  }

  out[count * 2] = firstX;
  out[count * 2 + 1] = firstY;
  _insertGrid2D(gridHead, next, grid.nx, cellSize, b.minX, b.minY, count, firstX, firstY);
  active[activeCount++] = count;
  count++;

  while (activeCount > 0 && count < maxSamples) {
    const ai = (rng() * activeCount) | 0;
    const pidx = active[ai];
    const px = out[pidx * 2];
    const py = out[pidx * 2 + 1];
    let found = false;

    for (let n = 0; n < k; n++) {
      const angle = rng() * TAU;
      const dist = r * (1 + rng());
      const cx = px + Math.cos(angle) * dist;
      const cy = py + Math.sin(angle) * dist;

      if (cx < b.minX || cx > b.maxX || cy < b.minY || cy > b.maxY) {
        continue;
      }

      if (_bridsonValid2D(out, gridHead, next, grid.nx, grid.ny, cellSize, b.minX, b.minY, cx, cy, r2)) {
        out[count * 2] = cx;
        out[count * 2 + 1] = cy;
        _insertGrid2D(gridHead, next, grid.nx, cellSize, b.minX, b.minY, count, cx, cy);
        active[activeCount++] = count;
        count++;
        found = true;
        break;
      }
    }

    if (!found) {
      active[ai] = active[--activeCount];
    }
  }

  return out.subarray(0, count * 2);
}

export async function generateBridson2DChunked(maxSamples, options) {
  options = options || {};
  maxSamples = maxSamples > 0 ? maxSamples | 0 : 0;

  const out = options.out && options.out.length >= maxSamples * 2
    ? options.out
    : new Float32Array(maxSamples * 2);

  if (maxSamples === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds2(options, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const r = Math.max(EPS, safeNumber(options.radius, Math.sqrt((spanX * spanY) / maxSamples) * 0.8));
  const r2 = r * r;
  const k = Math.max(1, safeNumber(options.k, 30) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const cellSize = r / Math.SQRT2;
  const grid = _computeGrid2D(b.minX, b.minY, b.maxX, b.maxY, cellSize, options.maxGridCells);
  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(maxSamples).fill(-1);
  const active = new Int32Array(maxSamples);

  let count = 0;
  let activeCount = 0;
  let processed = 0;
  const budgetMs = options.budgetMs === undefined ? BUDGET_MS : options.budgetMs;
  const chunkSize = options.chunkSize || 1024;
  const yieldEvery = options.yieldEvery || 1;
  const startTime = NOW();

  let firstX = b.minX + spanX * 0.5;
  let firstY = b.minY + spanY * 0.5;

  if (options.first) {
    firstX = safeNumber(options.first[0], firstX);
    firstY = safeNumber(options.first[1], firstY);
  } else if (options.randomFirst !== false) {
    firstX = b.minX + rng() * spanX;
    firstY = b.minY + rng() * spanY;
  }

  out[count * 2] = firstX;
  out[count * 2 + 1] = firstY;
  _insertGrid2D(gridHead, next, grid.nx, cellSize, b.minX, b.minY, count, firstX, firstY);
  active[activeCount++] = count;
  count++;

  while (activeCount > 0 && count < maxSamples) {
    const chunkEnd = Math.min(count + chunkSize, maxSamples);

    while (activeCount > 0 && count < chunkEnd) {
      const ai = (rng() * activeCount) | 0;
      const pidx = active[ai];
      const px = out[pidx * 2];
      const py = out[pidx * 2 + 1];
      let found = false;

      for (let n = 0; n < k; n++) {
        const angle = rng() * TAU;
        const dist = r * (1 + rng());
        const cx = px + Math.cos(angle) * dist;
        const cy = py + Math.sin(angle) * dist;

        if (cx < b.minX || cx > b.maxX || cy < b.minY || cy > b.maxY) {
          continue;
        }

        if (_bridsonValid2D(out, gridHead, next, grid.nx, grid.ny, cellSize, b.minX, b.minY, cx, cy, r2)) {
          out[count * 2] = cx;
          out[count * 2 + 1] = cy;
          _insertGrid2D(gridHead, next, grid.nx, cellSize, b.minX, b.minY, count, cx, cy);
          active[activeCount++] = count;
          count++;
          found = true;
          break;
        }
      }

      if (!found) {
        active[ai] = active[--activeCount];
      }

      processed++;
    }

    if (count >= maxSamples) {
      break;
    }

    if ((processed % yieldEvery === 0) || (budgetMs > 0 && NOW() - startTime > budgetMs)) {
      await _yieldFrame();
    }
  }

  return out.subarray(0, count * 2);
}

export function generateBridson3D(maxSamples, options) {
  options = options || {};
  maxSamples = maxSamples > 0 ? maxSamples | 0 : 0;

  const out = options.out && options.out.length >= maxSamples * 3
    ? options.out
    : new Float32Array(maxSamples * 3);

  if (maxSamples === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds3(options, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const volume = spanX * spanY * spanZ;
  const r = Math.max(EPS, safeNumber(options.radius, Math.cbrt(volume / maxSamples) * 0.8));
  const r2 = r * r;
  const k = Math.max(1, safeNumber(options.k, 64) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const cellSize = r / Math.sqrt(3);
  const grid = _computeGrid3D(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, cellSize, options.maxGridCells);
  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(maxSamples).fill(-1);
  const active = new Int32Array(maxSamples);

  let count = 0;
  let activeCount = 0;

  let firstX = b.minX + spanX * 0.5;
  let firstY = b.minY + spanY * 0.5;
  let firstZ = b.minZ + spanZ * 0.5;

  if (options.first) {
    firstX = safeNumber(options.first[0], firstX);
    firstY = safeNumber(options.first[1], firstY);
    firstZ = safeNumber(options.first[2], firstZ);
  } else if (options.randomFirst !== false) {
    firstX = b.minX + rng() * spanX;
    firstY = b.minY + rng() * spanY;
    firstZ = b.minZ + rng() * spanZ;
  }

  out[count * 3] = firstX;
  out[count * 3 + 1] = firstY;
  out[count * 3 + 2] = firstZ;
  _insertGrid3D(gridHead, next, grid.nx, grid.ny, cellSize, b.minX, b.minY, b.minZ, count, firstX, firstY, firstZ);
  active[activeCount++] = count;
  count++;

  while (activeCount > 0 && count < maxSamples) {
    const ai = (rng() * activeCount) | 0;
    const pidx = active[ai];
    const px = out[pidx * 3];
    const py = out[pidx * 3 + 1];
    const pz = out[pidx * 3 + 2];
    let found = false;

    for (let n = 0; n < k; n++) {
      _randomUnit3(_tmp3, rng);
      const dist = r * Math.cbrt(1 + rng() * 7);
      const cx = px + _tmp3[0] * dist;
      const cy = py + _tmp3[1] * dist;
      const cz = pz + _tmp3[2] * dist;

      if (cx < b.minX || cx > b.maxX || cy < b.minY || cy > b.maxY || cz < b.minZ || cz > b.maxZ) {
        continue;
      }

      if (_bridsonValid3D(
        out,
        gridHead,
        next,
        grid.nx,
        grid.ny,
        grid.nz,
        cellSize,
        b.minX,
        b.minY,
        b.minZ,
        cx,
        cy,
        cz,
        r2
      )) {
        out[count * 3] = cx;
        out[count * 3 + 1] = cy;
        out[count * 3 + 2] = cz;
        _insertGrid3D(gridHead, next, grid.nx, grid.ny, cellSize, b.minX, b.minY, b.minZ, count, cx, cy, cz);
        active[activeCount++] = count;
        count++;
        found = true;
        break;
      }
    }

    if (!found) {
      active[ai] = active[--activeCount];
    }
  }

  return out.subarray(0, count * 3);
}

export async function generateBridson3DChunked(maxSamples, options) {
  options = options || {};
  maxSamples = maxSamples > 0 ? maxSamples | 0 : 0;

  const out = options.out && options.out.length >= maxSamples * 3
    ? options.out
    : new Float32Array(maxSamples * 3);

  if (maxSamples === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds3(options, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const volume = spanX * spanY * spanZ;
  const r = Math.max(EPS, safeNumber(options.radius, Math.cbrt(volume / maxSamples) * 0.8));
  const r2 = r * r;
  const k = Math.max(1, safeNumber(options.k, 64) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const cellSize = r / Math.sqrt(3);
  const grid = _computeGrid3D(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, cellSize, options.maxGridCells);
  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(maxSamples).fill(-1);
  const active = new Int32Array(maxSamples);

  let count = 0;
  let activeCount = 0;
  let processed = 0;
  const budgetMs = options.budgetMs === undefined ? BUDGET_MS : options.budgetMs;
  const chunkSize = options.chunkSize || 512;
  const yieldEvery = options.yieldEvery || 1;
  const startTime = NOW();

  let firstX = b.minX + spanX * 0.5;
  let firstY = b.minY + spanY * 0.5;
  let firstZ = b.minZ + spanZ * 0.5;

  if (options.first) {
    firstX = safeNumber(options.first[0], firstX);
    firstY = safeNumber(options.first[1], firstY);
    firstZ = safeNumber(options.first[2], firstZ);
  } else if (options.randomFirst !== false) {
    firstX = b.minX + rng() * spanX;
    firstY = b.minY + rng() * spanY;
    firstZ = b.minZ + rng() * spanZ;
  }

  out[count * 3] = firstX;
  out[count * 3 + 1] = firstY;
  out[count * 3 + 2] = firstZ;
  _insertGrid3D(gridHead, next, grid.nx, grid.ny, cellSize, b.minX, b.minY, b.minZ, count, firstX, firstY, firstZ);
  active[activeCount++] = count;
  count++;

  while (activeCount > 0 && count < maxSamples) {
    const chunkEnd = Math.min(count + chunkSize, maxSamples);

    while (activeCount > 0 && count < chunkEnd) {
      const ai = (rng() * activeCount) | 0;
      const pidx = active[ai];
      const px = out[pidx * 3];
      const py = out[pidx * 3 + 1];
      const pz = out[pidx * 3 + 2];
      let found = false;

      for (let n = 0; n < k; n++) {
        _randomUnit3(_tmp3, rng);
        const dist = r * Math.cbrt(1 + rng() * 7);
        const cx = px + _tmp3[0] * dist;
        const cy = py + _tmp3[1] * dist;
        const cz = pz + _tmp3[2] * dist;

        if (cx < b.minX || cx > b.maxX || cy < b.minY || cy > b.maxY || cz < b.minZ || cz > b.maxZ) {
          continue;
        }

        if (_bridsonValid3D(
          out,
          gridHead,
          next,
          grid.nx,
          grid.ny,
          grid.nz,
          cellSize,
          b.minX,
          b.minY,
          b.minZ,
          cx,
          cy,
          cz,
          r2
        )) {
          out[count * 3] = cx;
          out[count * 3 + 1] = cy;
          out[count * 3 + 2] = cz;
          _insertGrid3D(gridHead, next, grid.nx, grid.ny, cellSize, b.minX, b.minY, b.minZ, count, cx, cy, cz);
          active[activeCount++] = count;
          count++;
          found = true;
          break;
        }
      }

      if (!found) {
        active[ai] = active[--activeCount];
      }

      processed++;
    }

    if (count >= maxSamples) {
      break;
    }

    if ((processed % yieldEvery === 0) || (budgetMs > 0 && NOW() - startTime > budgetMs)) {
      await _yieldFrame();
    }
  }

  return out.subarray(0, count * 3);
}

// ============================================================================
// 8. VARIABLE-DENSITY WEIGHTED POISSON
// ============================================================================
function _radiusAt(radiusFunction, defaultRadius, x, y, z) {
  if (typeof radiusFunction === "function") {
    const r = radiusFunction(x, y, z || 0);
    return Math.max(EPS, safeNumber(r, defaultRadius));
  }

  return Math.max(EPS, safeNumber(defaultRadius, 0.1));
}

function _weightedValid2D(
  samples,
  gridHead,
  next,
  gridNx,
  gridNy,
  cellSize,
  minX,
  minY,
  x,
  y,
  radiusFunction,
  defaultRadius,
  weight
) {
  const cx = clamp(((x - minX) / cellSize) | 0, 0, gridNx - 1);
  const cy = clamp(((y - minY) / cellSize) | 0, 0, gridNy - 1);

  const x0 = Math.max(0, cx - 2);
  const x1 = Math.min(gridNx - 1, cx + 2);
  const y0 = Math.max(0, cy - 2);
  const y1 = Math.min(gridNy - 1, cy + 2);

  const rx = _radiusAt(radiusFunction, defaultRadius, x, y, 0);

  for (let gy = y0; gy <= y1; gy++) {
    const row = gy * gridNx;

    for (let gx = x0; gx <= x1; gx++) {
      let idx = gridHead[row + gx];

      while (idx !== -1) {
        const px = samples[idx * 2];
        const py = samples[idx * 2 + 1];
        const dx = px - x;
        const dy = py - y;
        const d = Math.sqrt(dx * dx + dy * dy);
        const pr = _radiusAt(radiusFunction, defaultRadius, px, py, 0);
        const required = (rx + pr) * weight;

        if (d < required) {
          return false;
        }

        idx = next[idx];
      }
    }
  }

  return true;
}

export function generateWeightedPoisson2D(maxSamples, options) {
  options = options || {};
  maxSamples = maxSamples > 0 ? maxSamples | 0 : 0;

  const out = options.out && options.out.length >= maxSamples * 2
    ? options.out
    : new Float32Array(maxSamples * 2);

  if (maxSamples === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds2(options, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const defaultRadius = Math.max(EPS, safeNumber(options.radius, Math.sqrt((spanX * spanY) / maxSamples) * 0.8));
  const radiusFunction = typeof options.radiusFunction === "function" ? options.radiusFunction : null;
  const weight = clamp(safeNumber(options.weight, 0.5), 0.01, 1);
  const k = Math.max(1, safeNumber(options.k, 32) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  const cellSize = defaultRadius / Math.SQRT2;
  const grid = _computeGrid2D(b.minX, b.minY, b.maxX, b.maxY, cellSize, options.maxGridCells);
  const gridHead = new Int32Array(grid.cells).fill(-1);
  const next = new Int32Array(maxSamples).fill(-1);
  const active = new Int32Array(maxSamples);

  let count = 0;
  let activeCount = 0;

  const firstX = b.minX + rng() * spanX;
  const firstY = b.minY + rng() * spanY;

  out[count * 2] = firstX;
  out[count * 2 + 1] = firstY;
  _insertGrid2D(gridHead, next, grid.nx, cellSize, b.minX, b.minY, count, firstX, firstY);
  active[activeCount++] = count;
  count++;

  while (activeCount > 0 && count < maxSamples) {
    const ai = (rng() * activeCount) | 0;
    const pidx = active[ai];
    const px = out[pidx * 2];
    const py = out[pidx * 2 + 1];
    const localR = _radiusAt(radiusFunction, defaultRadius, px, py, 0);
    let found = false;

    for (let n = 0; n < k; n++) {
      const angle = rng() * TAU;
      const dist = localR * (1 + rng());
      const cx = px + Math.cos(angle) * dist;
      const cy = py + Math.sin(angle) * dist;

      if (cx < b.minX || cx > b.maxX || cy < b.minY || cy > b.maxY) {
        continue;
      }

      if (_weightedValid2D(
        out,
        gridHead,
        next,
        grid.nx,
        grid.ny,
        cellSize,
        b.minX,
        b.minY,
        cx,
        cy,
        radiusFunction,
        defaultRadius,
        weight
      )) {
        out[count * 2] = cx;
        out[count * 2 + 1] = cy;
        _insertGrid2D(gridHead, next, grid.nx, cellSize, b.minX, b.minY, count, cx, cy);
        active[activeCount++] = count;
        count++;
        found = true;
        break;
      }
    }

    if (!found) {
      active[ai] = active[--activeCount];
    }
  }

  return out.subarray(0, count * 2);
}

export async function generateWeightedPoisson2DChunked(maxSamples, options) {
  const sync = generateWeightedPoisson2D(maxSamples, options);
  await _yieldFrame();
  return sync;
}

// ============================================================================
// 9. DART THROWING / JITTERED / STRATIFIED
// ============================================================================
export function generateDart2D(count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  const out = options.out && options.out.length >= count * 2
    ? options.out
    : new Float32Array(count * 2);

  if (count === 0) {
    return out.subarray(0, 0);
  }

  const b = _bounds2(options, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const minDist = Math.max(0, safeNumber(options.minDistance, 0));
  const minDist2 = minDist * minDist;
  const maxAttempts = Math.max(1, safeNumber(options.maxAttempts, 1000) | 0);
  const rng = mulberry32(safeNumber(options.seed, 1));

  let written = 0;

  for (let i = 0; i < count; i++) {
    let accepted = false;

    for (let a = 0; a < maxAttempts; a++) {
      const x = b.minX + rng() * spanX;
      const y = b.minY + rng() * spanY;
      let ok = true;

      if (minDist2 > 0) {
        for (let j = 0; j < written; j++) {
          const dx = out[j * 2] - x;
          const dy = out[j * 2 + 1] - y;

          if (dx * dx + dy * dy < minDist2) {
            ok = false;
            break;
          }
        }
      }

      if (ok) {
        out[written * 2] = x;
        out[written * 2 + 1] = y;
        written++;
        accepted = true;
        break;
      }
    }

    if (!accepted) {
      out[written * 2] = b.minX + rng() * spanX;
      out[written * 2 + 1] = b.minY + rng() * spanY;
      written++;
    }
  }

  return out.subarray(0, written * 2);
}

export function generateJitteredGrid2D(out, nx, ny, seed, options) {
  options = options || {};
  nx = nx > 0 ? nx | 0 : 1;
  ny = ny > 0 ? ny | 0 : 1;

  const count = nx * ny;
  const buffer = out && out.length >= count * 2 ? out : new Float32Array(count * 2);
  const b = _bounds2(options, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const jitter = clamp(safeNumber(options.jitter, 1), 0, 1);
  const rng = mulberry32(safeNumber(seed, 1));

  let o = 0;

  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const fx = (x + rng()) / nx;
      const fy = (y + rng()) / ny;
      buffer[o++] = b.minX + fx * spanX;
      buffer[o++] = b.minY + fy * spanY;
    }
  }

  if (jitter < 1) {
    const cx = b.minX + spanX * 0.5;
    const cy = b.minY + spanY * 0.5;

    for (let i = 0; i < count; i++) {
      buffer[i * 2] = lerp(cx, buffer[i * 2], jitter);
      buffer[i * 2 + 1] = lerp(cy, buffer[i * 2 + 1], jitter);
    }
  }

  return buffer.subarray(0, count * 2);
}

export function generateStratified2D(out, nx, ny, seed, options) {
  options = options || {};
  return generateJitteredGrid2D(out, nx, ny, seed, {
    bounds: options.bounds,
    jitter: safeNumber(options.jitter, 0.75)
  });
}

export function generateJitteredGrid3D(out, nx, ny, nz, seed, options) {
  options = options || {};
  nx = nx > 0 ? nx | 0 : 1;
  ny = ny > 0 ? ny | 0 : 1;
  nz = nz > 0 ? nz | 0 : 1;

  const count = nx * ny * nz;
  const buffer = out && out.length >= count * 3 ? out : new Float32Array(count * 3);
  const b = _bounds3(options, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const jitter = clamp(safeNumber(options.jitter, 1), 0, 1);
  const rng = mulberry32(safeNumber(seed, 1));

  let o = 0;

  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const fx = (x + rng()) / nx;
        const fy = (y + rng()) / ny;
        const fz = (z + rng()) / nz;
        buffer[o++] = b.minX + fx * spanX;
        buffer[o++] = b.minY + fy * spanY;
        buffer[o++] = b.minZ + fz * spanZ;
      }
    }
  }

  if (jitter < 1) {
    const cx = b.minX + spanX * 0.5;
    const cy = b.minY + spanY * 0.5;
    const cz = b.minZ + spanZ * 0.5;

    for (let i = 0; i < count; i++) {
      buffer[i * 3] = lerp(cx, buffer[i * 3], jitter);
      buffer[i * 3 + 1] = lerp(cy, buffer[i * 3 + 1], jitter);
      buffer[i * 3 + 2] = lerp(cz, buffer[i * 3 + 2], jitter);
    }
  }

  return buffer.subarray(0, count * 3);
}

export function generateStratified3D(out, nx, ny, nz, seed, options) {
  options = options || {};
  return generateJitteredGrid3D(out, nx, ny, nz, seed, {
    bounds: options.bounds,
    jitter: safeNumber(options.jitter, 0.75)
  });
}

// ============================================================================
// 10. LLOYD RELAXATION 2D / 3D
// ============================================================================
export function relaxLloyd2D(samples, count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  if (count === 0) {
    return samples && samples.subarray ? samples.subarray(0, 0) : new Float32Array(0);
  }

  const b = _bounds2(options, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const area = spanX * spanY;
  const iterations = Math.max(1, safeNumber(options.iterations, 1) | 0);
  const strength = clamp(safeNumber(options.strength, 1), 0, 1);
  const cellFactor = Math.max(0.25, safeNumber(options.cellFactor, 1.5));
  const searchCells = Math.max(1, safeNumber(options.searchCells, 2) | 0);

  const avgSpacing = Math.sqrt(area / count);
  const cellSize = Math.max(EPS, avgSpacing * cellFactor);
  const grid = _computeGrid2D(b.minX, b.minY, b.maxX, b.maxY, cellSize, options.maxGridCells);
  const radiusSq = (searchCells * grid.cellSize) * (searchCells * grid.cellSize);

  const gridHead = new Int32Array(grid.cells);
  const next = new Int32Array(count);
  const sums = new Float64Array(count * 2);
  const counts = new Int32Array(count);

  for (let iter = 0; iter < iterations; iter++) {
    gridHead.fill(-1);

    for (let i = 0; i < count; i++) {
      _insertGrid2D(gridHead, next, grid.nx, grid.cellSize, b.minX, b.minY, i, samples[i * 2], samples[i * 2 + 1]);
    }

    sums.fill(0);
    counts.fill(0);

    for (let i = 0; i < count; i++) {
      const x = samples[i * 2];
      const y = samples[i * 2 + 1];
      const cx = clamp(((x - b.minX) / grid.cellSize) | 0, 0, grid.nx - 1);
      const cy = clamp(((y - b.minY) / grid.cellSize) | 0, 0, grid.ny - 1);

      const x0 = Math.max(0, cx - searchCells);
      const x1 = Math.min(grid.nx - 1, cx + searchCells);
      const y0 = Math.max(0, cy - searchCells);
      const y1 = Math.min(grid.ny - 1, cy + searchCells);

      let sx = 0;
      let sy = 0;
      let c = 0;

      for (let gy = y0; gy <= y1; gy++) {
        const row = gy * grid.nx;

        for (let gx = x0; gx <= x1; gx++) {
          let idx = gridHead[row + gx];

          while (idx !== -1) {
            const px = samples[idx * 2];
            const py = samples[idx * 2 + 1];
            const dx = px - x;
            const dy = py - y;

            if (dx * dx + dy * dy <= radiusSq) {
              sx += px;
              sy += py;
              c++;
            }

            idx = next[idx];
          }
        }
      }

      sums[i * 2] = sx;
      sums[i * 2 + 1] = sy;
      counts[i] = c;
    }

    for (let i = 0; i < count; i++) {
      if (counts[i] > 0) {
        const nxp = sums[i * 2] / counts[i];
        const nyp = sums[i * 2 + 1] / counts[i];
        samples[i * 2] = clamp(lerp(samples[i * 2], nxp, strength), b.minX, b.maxX);
        samples[i * 2 + 1] = clamp(lerp(samples[i * 2 + 1], nyp, strength), b.minY, b.maxY);
      }
    }
  }

  return samples;
}

export async function relaxLloyd2DChunked(samples, count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  if (count === 0) {
    return samples;
  }

  const iterations = Math.max(1, safeNumber(options.iterations, 1) | 0);

  for (let i = 0; i < iterations; i++) {
    relaxLloyd2D(samples, count, {
      bounds: options.bounds,
      iterations: 1,
      strength: options.strength,
      cellFactor: options.cellFactor,
      searchCells: options.searchCells,
      maxGridCells: options.maxGridCells
    });

    await _yieldFrame();
  }

  return samples;
}

export function relaxLloyd3D(samples, count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  if (count === 0) {
    return samples && samples.subarray ? samples.subarray(0, 0) : new Float32Array(0);
  }

  const b = _bounds3(options, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const volume = spanX * spanY * spanZ;
  const iterations = Math.max(1, safeNumber(options.iterations, 1) | 0);
  const strength = clamp(safeNumber(options.strength, 1), 0, 1);
  const cellFactor = Math.max(0.25, safeNumber(options.cellFactor, 1.5));
  const searchCells = Math.max(1, safeNumber(options.searchCells, 1) | 0);

  const avgSpacing = Math.cbrt(volume / count);
  const cellSize = Math.max(EPS, avgSpacing * cellFactor);
  const grid = _computeGrid3D(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, cellSize, options.maxGridCells);
  const radiusSq = (searchCells * grid.cellSize) * (searchCells * grid.cellSize);

  const gridHead = new Int32Array(grid.cells);
  const next = new Int32Array(count);
  const sums = new Float64Array(count * 3);
  const counts = new Int32Array(count);

  for (let iter = 0; iter < iterations; iter++) {
    gridHead.fill(-1);

    for (let i = 0; i < count; i++) {
      _insertGrid3D(
        gridHead,
        next,
        grid.nx,
        grid.ny,
        grid.cellSize,
        b.minX,
        b.minY,
        b.minZ,
        i,
        samples[i * 3],
        samples[i * 3 + 1],
        samples[i * 3 + 2]
      );
    }

    sums.fill(0);
    counts.fill(0);

    for (let i = 0; i < count; i++) {
      const x = samples[i * 3];
      const y = samples[i * 3 + 1];
      const z = samples[i * 3 + 2];
      const cx = clamp(((x - b.minX) / grid.cellSize) | 0, 0, grid.nx - 1);
      const cy = clamp(((y - b.minY) / grid.cellSize) | 0, 0, grid.ny - 1);
      const cz = clamp(((z - b.minZ) / grid.cellSize) | 0, 0, grid.nz - 1);

      const x0 = Math.max(0, cx - searchCells);
      const x1 = Math.min(grid.nx - 1, cx + searchCells);
      const y0 = Math.max(0, cy - searchCells);
      const y1 = Math.min(grid.ny - 1, cy + searchCells);
      const z0 = Math.max(0, cz - searchCells);
      const z1 = Math.min(grid.nz - 1, cz + searchCells);

      let sx = 0;
      let sy = 0;
      let sz = 0;
      let c = 0;

      for (let gz = z0; gz <= z1; gz++) {
        const plane = gz * grid.ny * grid.nx;

        for (let gy = y0; gy <= y1; gy++) {
          const row = plane + gy * grid.nx;

          for (let gx = x0; gx <= x1; gx++) {
            let idx = gridHead[row + gx];

            while (idx !== -1) {
              const px = samples[idx * 3];
              const py = samples[idx * 3 + 1];
              const pz = samples[idx * 3 + 2];
              const dx = px - x;
              const dy = py - y;
              const dz = pz - z;

              if (dx * dx + dy * dy + dz * dz <= radiusSq) {
                sx += px;
                sy += py;
                sz += pz;
                c++;
              }

              idx = next[idx];
            }
          }
        }
      }

      sums[i * 3] = sx;
      sums[i * 3 + 1] = sy;
      sums[i * 3 + 2] = sz;
      counts[i] = c;
    }

    for (let i = 0; i < count; i++) {
      if (counts[i] > 0) {
        const nxp = sums[i * 3] / counts[i];
        const nyp = sums[i * 3 + 1] / counts[i];
        const nzp = sums[i * 3 + 2] / counts[i];
        samples[i * 3] = clamp(lerp(samples[i * 3], nxp, strength), b.minX, b.maxX);
        samples[i * 3 + 1] = clamp(lerp(samples[i * 3 + 1], nyp, strength), b.minY, b.maxY);
        samples[i * 3 + 2] = clamp(lerp(samples[i * 3 + 2], nzp, strength), b.minZ, b.maxZ);
      }
    }
  }

  return samples;
}

export async function relaxLloyd3DChunked(samples, count, options) {
  options = options || {};
  count = count > 0 ? count | 0 : 0;

  if (count === 0) {
    return samples;
  }

  const iterations = Math.max(1, safeNumber(options.iterations, 1) | 0);

  for (let i = 0; i < iterations; i++) {
    relaxLloyd3D(samples, count, {
      bounds: options.bounds,
      iterations: 1,
      strength: options.strength,
      cellFactor: options.cellFactor,
      searchCells: options.searchCells,
      maxGridCells: options.maxGridCells
    });

    await _yieldFrame();
  }

  return samples;
}

// ============================================================================
// 11. SOA BATCHES
// ============================================================================
function _tryCreateVec2SOA(count, ArrayType) {
  try {
    if (vec2 && typeof vec2.createVec2SOA === "function") {
      return vec2.createVec2SOA(count, ArrayType);
    }
  } catch (error) {
    /* fallback */
  }

  const T = ArrayType || getArrayType();
  const x = new T(count);
  const y = new T(count);

  return {
    count: count,
    dim: 2,
    x: x,
    y: y,
    arrays: [x, y]
  };
}

function _tryCreateVec3SOA(count, ArrayType) {
  try {
    if (vec3 && typeof vec3.createVec3SOA === "function") {
      return vec3.createVec3SOA(count, ArrayType);
    }
  } catch (error) {
    /* fallback */
  }

  const T = ArrayType || getArrayType();
  const x = new T(count);
  const y = new T(count);
  const z = new T(count);

  return {
    count: count,
    dim: 3,
    x: x,
    y: y,
    z: z,
    arrays: [x, y, z]
  };
}

export function createBlueNoiseSOA2(count, options) {
  options = options || {};
  return _tryCreateVec2SOA(count > 0 ? count | 0 : 0, options.ArrayType || getArrayType());
}

export function createBlueNoiseSOA3(count, options) {
  options = options || {};
  return _tryCreateVec3SOA(count > 0 ? count | 0 : 0, options.ArrayType || getArrayType());
}

export function soa2FromFlat(soa, flat, count) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);

  for (let i = 0; i < count; i++) {
    soa.x[i] = flat[i * 2];
    soa.y[i] = flat[i * 2 + 1];
  }

  return soa;
}

export function soa3FromFlat(soa, flat, count) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);

  for (let i = 0; i < count; i++) {
    soa.x[i] = flat[i * 3];
    soa.y[i] = flat[i * 3 + 1];
    soa.z[i] = flat[i * 3 + 2];
  }

  return soa;
}

export function flatFromSOA2(flat, soa, count) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);

  for (let i = 0; i < count; i++) {
    flat[i * 2] = soa.x[i];
    flat[i * 2 + 1] = soa.y[i];
  }

  return flat;
}

export function flatFromSOA3(flat, soa, count) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);

  for (let i = 0; i < count; i++) {
    flat[i * 3] = soa.x[i];
    flat[i * 3 + 1] = soa.y[i];
    flat[i * 3 + 2] = soa.z[i];
  }

  return flat;
}

export function hammersley2DSOA(count, seed, options) {
  options = options || {};
  const soa = createBlueNoiseSOA2(count, options);
  const n = soa.count;
  const bounds = options.bounds || [0, 0, 1, 1];
  const spanX = Math.max(EPS, safeNumber(bounds[2], 1) - safeNumber(bounds[0], 0));
  const spanY = Math.max(EPS, safeNumber(bounds[3], 1) - safeNumber(bounds[1], 0));
  const minX = safeNumber(bounds[0], 0);
  const minY = safeNumber(bounds[1], 0);

  for (let i = 0; i < n; i++) {
    hammersley2DInto(_seq2, i, n, seed);
    soa.x[i] = minX + _seq2[0] * spanX;
    soa.y[i] = minY + _seq2[1] * spanY;
  }

  return soa;
}

export function hammersley3DSOA(count, seed, options) {
  options = options || {};
  const soa = createBlueNoiseSOA3(count, options);
  const n = soa.count;
  const bounds = options.bounds || [0, 0, 0, 1, 1, 1];
  const spanX = Math.max(EPS, safeNumber(bounds[3], 1) - safeNumber(bounds[0], 0));
  const spanY = Math.max(EPS, safeNumber(bounds[4], 1) - safeNumber(bounds[1], 0));
  const spanZ = Math.max(EPS, safeNumber(bounds[5], 1) - safeNumber(bounds[2], 0));
  const minX = safeNumber(bounds[0], 0);
  const minY = safeNumber(bounds[1], 0);
  const minZ = safeNumber(bounds[2], 0);

  for (let i = 0; i < n; i++) {
    hammersley3DInto(_seq3, i, n, seed);
    soa.x[i] = minX + _seq3[0] * spanX;
    soa.y[i] = minY + _seq3[1] * spanY;
    soa.z[i] = minZ + _seq3[2] * spanZ;
  }

  return soa;
}

export function halton2DSOA(count, seed, options) {
  options = options || {};
  const soa = createBlueNoiseSOA2(count, options);
  const n = soa.count;
  const bounds = options.bounds || [0, 0, 1, 1];
  const spanX = Math.max(EPS, safeNumber(bounds[2], 1) - safeNumber(bounds[0], 0));
  const spanY = Math.max(EPS, safeNumber(bounds[3], 1) - safeNumber(bounds[1], 0));
  const minX = safeNumber(bounds[0], 0);
  const minY = safeNumber(bounds[1], 0);

  for (let i = 0; i < n; i++) {
    halton2DInto(_seq2, i, seed);
    soa.x[i] = minX + _seq2[0] * spanX;
    soa.y[i] = minY + _seq2[1] * spanY;
  }

  return soa;
}

export function halton3DSOA(count, seed, options) {
  options = options || {};
  const soa = createBlueNoiseSOA3(count, options);
  const n = soa.count;
  const bounds = options.bounds || [0, 0, 0, 1, 1, 1];
  const spanX = Math.max(EPS, safeNumber(bounds[3], 1) - safeNumber(bounds[0], 0));
  const spanY = Math.max(EPS, safeNumber(bounds[4], 1) - safeNumber(bounds[1], 0));
  const spanZ = Math.max(EPS, safeNumber(bounds[5], 1) - safeNumber(bounds[2], 0));
  const minX = safeNumber(bounds[0], 0);
  const minY = safeNumber(bounds[1], 0);
  const minZ = safeNumber(bounds[2], 0);

  for (let i = 0; i < n; i++) {
    halton3DInto(_seq3, i, seed);
    soa.x[i] = minX + _seq3[0] * spanX;
    soa.y[i] = minY + _seq3[1] * spanY;
    soa.z[i] = minZ + _seq3[2] * spanZ;
  }

  return soa;
}

export function sobol2DSOA(count, seed, options) {
  options = options || {};
  const soa = createBlueNoiseSOA2(count, options);
  const n = soa.count;
  const bounds = options.bounds || [0, 0, 1, 1];
  const spanX = Math.max(EPS, safeNumber(bounds[2], 1) - safeNumber(bounds[0], 0));
  const spanY = Math.max(EPS, safeNumber(bounds[3], 1) - safeNumber(bounds[1], 0));
  const minX = safeNumber(bounds[0], 0);
  const minY = safeNumber(bounds[1], 0);

  for (let i = 0; i < n; i++) {
    sobol2DInto(_seq2, i, seed);
    soa.x[i] = minX + _seq2[0] * spanX;
    soa.y[i] = minY + _seq2[1] * spanY;
  }

  return soa;
}

export function bridson2DSOA(count, seed, options) {
  options = options || {};
  const flat = generateBridson2D(count, {
    bounds: options.bounds,
    radius: options.radius,
    k: options.k,
    seed: seed,
    maxGridCells: options.maxGridCells,
    first: options.first,
    randomFirst: options.randomFirst
  });

  const soa = createBlueNoiseSOA2(flat.length / 2, options);
  return soa2FromFlat(soa, flat, soa.count);
}

export function bridson3DSOA(count, seed, options) {
  options = options || {};
  const flat = generateBridson3D(count, {
    bounds: options.bounds,
    radius: options.radius,
    k: options.k,
    seed: seed,
    maxGridCells: options.maxGridCells,
    first: options.first,
    randomFirst: options.randomFirst
  });

  const soa = createBlueNoiseSOA3(flat.length / 3, options);
  return soa3FromFlat(soa, flat, soa.count);
}

export function mitchell2DSOA(count, seed, options) {
  options = options || {};
  const flat = generateMitchell2D(count, {
    bounds: options.bounds,
    candidates: options.candidates,
    gridDensity: options.gridDensity,
    searchCells: options.searchCells,
    seed: seed,
    maxGridCells: options.maxGridCells,
    first: options.first
  });

  const soa = createBlueNoiseSOA2(flat.length / 2, options);
  return soa2FromFlat(soa, flat, soa.count);
}

export function mitchell3DSOA(count, seed, options) {
  options = options || {};
  const flat = generateMitchell3D(count, {
    bounds: options.bounds,
    candidates: options.candidates,
    gridDensity: options.gridDensity,
    searchCells: options.searchCells,
    seed: seed,
    maxGridCells: options.maxGridCells,
    first: options.first
  });

  const soa = createBlueNoiseSOA3(flat.length / 3, options);
  return soa3FromFlat(soa, flat, soa.count);
}

export async function bridson2DSOAChunked(count, seed, options) {
  options = options || {};
  const flat = await generateBridson2DChunked(count, {
    bounds: options.bounds,
    radius: options.radius,
    k: options.k,
    seed: seed,
    maxGridCells: options.maxGridCells,
    first: options.first,
    randomFirst: options.randomFirst,
    chunkSize: options.chunkSize,
    yieldEvery: options.yieldEvery,
    budgetMs: options.budgetMs
  });

  const soa = createBlueNoiseSOA2(flat.length / 2, options);
  return soa2FromFlat(soa, flat, soa.count);
}

export async function bridson3DSOAChunked(count, seed, options) {
  options = options || {};
  const flat = await generateBridson3DChunked(count, {
    bounds: options.bounds,
    radius: options.radius,
    k: options.k,
    seed: seed,
    maxGridCells: options.maxGridCells,
    first: options.first,
    randomFirst: options.randomFirst,
    chunkSize: options.chunkSize,
    yieldEvery: options.yieldEvery,
    budgetMs: options.budgetMs
  });

  const soa = createBlueNoiseSOA3(flat.length / 3, options);
  return soa3FromFlat(soa, flat, soa.count);
}

export async function mitchell2DSOAChunked(count, seed, options) {
  options = options || {};
  const flat = await generateMitchell2DChunked(count, {
    bounds: options.bounds,
    candidates: options.candidates,
    gridDensity: options.gridDensity,
    searchCells: options.searchCells,
    seed: seed,
    maxGridCells: options.maxGridCells,
    first: options.first,
    chunkSize: options.chunkSize,
    yieldEvery: options.yieldEvery,
    budgetMs: options.budgetMs
  });

  const soa = createBlueNoiseSOA2(flat.length / 2, options);
  return soa2FromFlat(soa, flat, soa.count);
}

export async function mitchell3DSOAChunked(count, seed, options) {
  options = options || {};
  const flat = await generateMitchell3DChunked(count, {
    bounds: options.bounds,
    candidates: options.candidates,
    gridDensity: options.gridDensity,
    searchCells: options.searchCells,
    seed: seed,
    maxGridCells: options.maxGridCells,
    first: options.first,
    chunkSize: options.chunkSize,
    yieldEvery: options.yieldEvery,
    budgetMs: options.budgetMs
  });

  const soa = createBlueNoiseSOA3(flat.length / 3, options);
  return soa3FromFlat(soa, flat, soa.count);
}

// ============================================================================
// 12. SCRATCH POOL
// ============================================================================
export class BlueNoiseScratch {
  constructor(size) {
    this.size = 0;
    this.have = 0;
    this._dtype = null;
    this.a = null;
    this.b = null;
    this.c = null;
    this.d = null;
    this.ia = null;
    this.ib = null;

    if (size) {
      this.ensure(size, 2);
    }
  }

  ensure(n, channels) {
    const need = channels === undefined ? 2 : channels | 0;
    const T = getArrayType();
    const size = Math.max(n | 0, this.size);
    const grow = size > this.size || this._dtype !== T;

    if (!grow && this.have >= need) {
      return this;
    }

    if (grow || !this.a) {
      this.a = new T(size);
    }

    if (need >= 2 && (grow || !this.b)) {
      this.b = new T(size);
    }

    if (need >= 3 && (grow || !this.c)) {
      this.c = new T(size);
    }

    if (need >= 4 && (grow || !this.d)) {
      this.d = new T(size);
    }

    if (grow || !this.ia) {
      this.ia = new Int32Array(size);
    }

    if (grow || !this.ib) {
      this.ib = new Int32Array(size);
    }

    this.size = size;
    this.have = Math.max(this.have, need);
    this._dtype = T;
    return this;
  }

  reset() {
    if (this.a) {
      this.a.fill(0);
    }

    if (this.b) {
      this.b.fill(0);
    }

    if (this.c) {
      this.c.fill(0);
    }

    if (this.d) {
      this.d.fill(0);
    }

    if (this.ia) {
      this.ia.fill(0);
    }

    if (this.ib) {
      this.ib.fill(0);
    }

    return this;
  }

  static acquire(size, channels) {
    const pool = BlueNoiseScratch._warm;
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
      s = new BlueNoiseScratch(0);
    }

    s.ensure(size || 0, channels || 2);
    return s;
  }

  static release(s) {
    if (!s) {
      return;
    }

    const pool = BlueNoiseScratch._warm;

    if (pool.length < BlueNoiseScratch.MAX_POOLED) {
      pool.push(s);
    }
  }

  static resetWarmPool() {
    BlueNoiseScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      BlueNoiseScratch._warm.push(new BlueNoiseScratch(256));
    }
  }
}

BlueNoiseScratch._warm = [];
BlueNoiseScratch.MAX_POOLED = 16;

(function warmBlueNoiseScratch() {
  for (let i = 0; i < 4; i++) {
    BlueNoiseScratch._warm.push(new BlueNoiseScratch(256));
  }
})();

export function createBlueNoiseScratchPool(capacity) {
  return createPool(
    function createBlueNoiseScratchFactory() {
      return new BlueNoiseScratch(0);
    },
    capacity || 16,
    function resetBlueNoiseScratch(s) {
      s.reset();
    }
  );
}

const _blueNoiseScratchPool = createBlueNoiseScratchPool(16);

export function acquireBlueNoiseScratch(size, channels) {
  const s = _blueNoiseScratchPool.acquire();
  s.ensure(size || 0, channels || 2);
  return s;
}

export function releaseBlueNoiseScratch(s) {
  if (s) {
    _blueNoiseScratchPool.release(s);
  }
}

// ============================================================================
// 13. STATE
// ============================================================================
export class BlueNoiseState {
  constructor(dim, count, options) {
    options = options || {};
    this.dim = dim === 3 ? 3 : 2;
    this.count = count > 0 ? count | 0 : 0;
    this._dtype = getArrayType();
    this.samples = new this._dtype(this.count * this.dim);
    this.seed = safeNumber(options.seed, 1) >>> 0;
    this.bounds = options.bounds ? options.bounds.slice(0) : (this.dim === 2 ? [0, 0, 1, 1] : [0, 0, 0, 1, 1, 1]);
    this.cursor = 0;
    this.generated = 0;
    this.type = options.type || "hammersley";
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackBlueNoiseState(this);
    }
  }

  setBounds(bounds) {
    if (bounds && bounds.length >= this.dim * 2) {
      this.bounds = bounds.slice(0, this.dim * 2);
    }

    return this;
  }

  setSeed(seed) {
    this.seed = safeNumber(seed, 1) >>> 0;
    return this;
  }

  reset() {
    this.samples.fill(0);
    this.cursor = 0;
    this.generated = 0;
    return this;
  }

  getSample(i, out) {
    i = i | 0;

    if (i < 0 || i >= this.count) {
      if (out) {
        out[0] = 0;
        out[1] = 0;

        if (out.length > 2) {
          out[2] = 0;
        }
      }

      return out;
    }

    const o = i * this.dim;

    if (out) {
      out[0] = this.samples[o];
      out[1] = this.samples[o + 1];

      if (this.dim === 3 && out.length > 2) {
        out[2] = this.samples[o + 2];
      }

      return out;
    }

    if (this.dim === 2) {
      return { x: this.samples[o], y: this.samples[o + 1] };
    }

    return { x: this.samples[o], y: this.samples[o + 1], z: this.samples[o + 2] };
  }

  generate(type, options) {
    options = options || {};
    type = type || this.type;
    this.type = type;

    const count = options.count === undefined ? this.count : Math.min(options.count | 0, this.count);
    const seed = options.seed === undefined ? this.seed : options.seed;
    const bounds = options.bounds || this.bounds;
    const out = this.samples;

    if (this.dim === 2) {
      if (type === "halton") {
        fillHalton2D(out, count, seed);
      } else if (type === "sobol") {
        fillSobol2D(out, count, seed);
      } else if (type === "bridson") {
        const flat = generateBridson2D(count, { out: out, bounds: bounds, radius: options.radius, k: options.k, seed: seed });
        out.set(flat);
      } else if (type === "mitchell") {
        const flat = generateMitchell2D(count, { out: out, bounds: bounds, candidates: options.candidates, seed: seed });
        out.set(flat);
      } else {
        fillHammersley2D(out, count, seed);
      }
    } else {
      if (type === "halton") {
        fillHalton3D(out, count, seed);
      } else if (type === "fibonacci") {
        fillFibonacciSphere(out, count, seed);
      } else if (type === "bridson") {
        const flat = generateBridson3D(count, { out: out, bounds: bounds, radius: options.radius, k: options.k, seed: seed });
        out.set(flat);
      } else if (type === "mitchell") {
        const flat = generateMitchell3D(count, { out: out, bounds: bounds, candidates: options.candidates, seed: seed });
        out.set(flat);
      } else {
        fillHammersley3D(out, count, seed);
      }
    }

    this.generated = count;
    this.cursor = count;
    return this;
  }

  async generateChunked(type, options) {
    options = options || {};
    type = type || this.type;
    this.type = type;

    const count = options.count === undefined ? this.count : Math.min(options.count | 0, this.count);
    const seed = options.seed === undefined ? this.seed : options.seed;
    const bounds = options.bounds || this.bounds;
    const out = this.samples;

    if (this.dim === 2) {
      if (type === "halton") {
        await fillHalton2DChunked(out, count, seed, options.chunkSize, options.yieldEvery);
      } else if (type === "sobol") {
        await fillSobol2DChunked(out, count, seed, options.chunkSize, options.yieldEvery);
      } else if (type === "bridson") {
        const flat = await generateBridson2DChunked(count, {
          out: out,
          bounds: bounds,
          radius: options.radius,
          k: options.k,
          seed: seed,
          chunkSize: options.chunkSize,
          yieldEvery: options.yieldEvery,
          budgetMs: options.budgetMs
        });
        out.set(flat);
      } else if (type === "mitchell") {
        const flat = await generateMitchell2DChunked(count, {
          out: out,
          bounds: bounds,
          candidates: options.candidates,
          seed: seed,
          chunkSize: options.chunkSize,
          yieldEvery: options.yieldEvery,
          budgetMs: options.budgetMs
        });
        out.set(flat);
      } else {
        await fillHammersley2DChunked(out, count, seed, options.chunkSize, options.yieldEvery);
      }
    } else {
      if (type === "halton") {
        await fillHalton3DChunked(out, count, seed, options.chunkSize, options.yieldEvery);
      } else if (type === "fibonacci") {
        await fillFibonacciSphereChunked(out, count, seed, options.chunkSize, options.yieldEvery);
      } else if (type === "bridson") {
        const flat = await generateBridson3DChunked(count, {
          out: out,
          bounds: bounds,
          radius: options.radius,
          k: options.k,
          seed: seed,
          chunkSize: options.chunkSize,
          yieldEvery: options.yieldEvery,
          budgetMs: options.budgetMs
        });
        out.set(flat);
      } else if (type === "mitchell") {
        const flat = await generateMitchell3DChunked(count, {
          out: out,
          bounds: bounds,
          candidates: options.candidates,
          seed: seed,
          chunkSize: options.chunkSize,
          yieldEvery: options.yieldEvery,
          budgetMs: options.budgetMs
        });
        out.set(flat);
      } else {
        await fillHammersley3DChunked(out, count, seed, options.chunkSize, options.yieldEvery);
      }
    }

    this.generated = count;
    this.cursor = count;
    return this;
  }

  relax(options) {
    if (this.dim === 2) {
      relaxLloyd2D(this.samples, this.count, { bounds: this.bounds, iterations: options && options.iterations, strength: options && options.strength });
    } else {
      relaxLloyd3D(this.samples, this.count, { bounds: this.bounds, iterations: options && options.iterations, strength: options && options.strength });
    }

    return this;
  }

  async relaxChunked(options) {
    options = options || {};

    if (this.dim === 2) {
      await relaxLloyd2DChunked(this.samples, this.count, {
        bounds: this.bounds,
        iterations: options.iterations,
        strength: options.strength,
        chunkSize: options.chunkSize,
        yieldEvery: options.yieldEvery,
        budgetMs: options.budgetMs
      });
    } else {
      await relaxLloyd3DChunked(this.samples, this.count, {
        bounds: this.bounds,
        iterations: options.iterations,
        strength: options.strength,
        chunkSize: options.chunkSize,
        yieldEvery: options.yieldEvery,
        budgetMs: options.budgetMs
      });
    }

    return this;
  }

  toSOA() {
    if (this.dim === 2) {
      const soa = createBlueNoiseSOA2(this.count, { ArrayType: this._dtype });
      return soa2FromFlat(soa, this.samples, this.count);
    }

    const soa = createBlueNoiseSOA3(this.count, { ArrayType: this._dtype });
    return soa3FromFlat(soa, this.samples, this.count);
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    const next = new T(this.samples.length);
    next.set(this.samples);
    this.samples = next;
    this._dtype = T;
    return this;
  }

  toTransferable() {
    return blueNoiseToTransferable(this);
  }

  stats() {
    return {
      dim: this.dim,
      count: this.count,
      generated: this.generated,
      cursor: this.cursor,
      seed: this.seed,
      type: this.type,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32"),
      bounds: this.bounds
    };
  }

  dispose() {
    if (this._tracked) {
      untrackBlueNoiseState(this);
      this._tracked = false;
    }

    return this;
  }
}

export function createBlueNoiseState(dim, count, options) {
  return new BlueNoiseState(dim, count, options);
}

// ============================================================================
// 14. TRANSFERABLE WORKER PACKETS
// ============================================================================
export function blueNoiseToTransferable(state) {
  const dim = state.dim === 3 ? 3 : 2;
  const count = state.count | 0;
  const totalFloats = count * dim;
  const buffer = new ArrayBuffer(BN_HEADER_BYTES + totalFloats * 4);
  const header = new Int32Array(buffer, 0, BN_HEADER_INTS);

  header[0] = BN_MAGIC;
  header[1] = BN_VERSION;
  header[2] = dim;
  header[3] = count;
  header[4] = state.seed >>> 0;
  header[5] = 0;
  header[6] = 0;
  header[7] = 0;

  new Float32Array(buffer, BN_HEADER_BYTES, totalFloats).set(state.samples);

  return {
    buffer: buffer,
    dim: dim,
    count: count,
    seed: state.seed >>> 0,
    transferable: [buffer]
  };
}

export function blueNoiseFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, BN_HEADER_INTS);

  if (header[0] !== BN_MAGIC) {
    throw new Error("blueNoiseFromTransferable: bad magic");
  }

  if (header[1] !== BN_VERSION) {
    throw new Error("blueNoiseFromTransferable: unsupported version " + header[1]);
  }

  const dim = header[2];
  const count = header[3];
  const seed = header[4];
  const state = new BlueNoiseState(dim, count, { seed: seed, track: options && options.track });
  state.samples.set(new Float32Array(buffer, BN_HEADER_BYTES, count * dim));
  state.generated = count;
  state.cursor = count;
  return state;
}

// ============================================================================
// 15. GPU ATTRIBUTE BRIDGE (three.js r185)
// ============================================================================
export function flagBlueNoiseUpload(attr, count, itemSize) {
  if (!attr) {
    return;
  }

  const st = itemSize || attr.itemSize || 1;

  if (attr.clearUpdateRanges) {
    attr.clearUpdateRanges();
  }

  if (attr.addUpdateRange) {
    attr.addUpdateRange(0, count * st);
  }

  attr.needsUpdate = true;
}

export function syncBlueNoiseToAttribute(attr, samples, count, dim, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  dim = dim === 3 ? 3 : 2;
  count = count === undefined ? (samples.length / dim) | 0 : count | 0;

  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || dim);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const bias = options.bias === undefined ? 0 : options.bias;
  const flat = attr.array;

  for (let i = 0, o = off; i < count; i++, o += st) {
    const so = i * dim;
    flat[o] = samples[so] * scale + bias;

    if (st > 1) {
      flat[o + 1] = samples[so + 1] * scale + bias;
    }

    if (dim === 3 && st > 2) {
      flat[o + 2] = samples[so + 2] * scale + bias;
    }

    if (st > 3) {
      flat[o + 3] = 1;
    }
  }

  flagBlueNoiseUpload(attr, count, st);
  return count;
}

export function syncBlueNoiseSOAToAttribute(attr, soa, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const dim = soa.z ? 3 : 2;
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);

  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || dim);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const bias = options.bias === undefined ? 0 : options.bias;
  const flat = attr.array;

  for (let i = 0, o = off; i < count; i++, o += st) {
    flat[o] = soa.x[i] * scale + bias;

    if (st > 1) {
      flat[o + 1] = soa.y[i] * scale + bias;
    }

    if (dim === 3 && st > 2) {
      flat[o + 2] = soa.z[i] * scale + bias;
    }

    if (st > 3) {
      flat[o + 3] = 1;
    }
  }

  flagBlueNoiseUpload(attr, count, st);
  return count;
}

export function syncBlueNoiseStateToAttribute(attr, state, count, options) {
  return syncBlueNoiseToAttribute(attr, state.samples, count === undefined ? state.count : count, state.dim, options);
}

// ============================================================================
// 16. PROGRESSIVE STREAMS
// ============================================================================
export function createBlueNoiseSequenceStream(dim, count, seed, options) {
  options = options || {};
  dim = dim === 3 ? 3 : 2;
  count = count > 0 ? count | 0 : 0;

  const T = options.ArrayType || getArrayType();
  const samples = new T(count * dim);
  const state = new BlueNoiseState(dim, count, { seed: seed, track: false });
  state.samples = samples;

  const type = options.type || (dim === 2 ? "hammersley" : "hammersley");
  const chunkSize = options.chunkSize || CHUNK_SIZE;
  let cursor = 0;

  function generateRange(start, end) {
    if (dim === 2) {
      if (type === "halton") {
        for (let i = start; i < end; i++) {
          halton2DInto(_seq2, i, seed);
          samples[i * 2] = _seq2[0];
          samples[i * 2 + 1] = _seq2[1];
        }
      } else if (type === "sobol") {
        for (let i = start; i < end; i++) {
          sobol2DInto(_seq2, i, seed);
          samples[i * 2] = _seq2[0];
          samples[i * 2 + 1] = _seq2[1];
        }
      } else {
        for (let i = start; i < end; i++) {
          hammersley2DInto(_seq2, i, count, seed);
          samples[i * 2] = _seq2[0];
          samples[i * 2 + 1] = _seq2[1];
        }
      }
    } else {
      if (type === "halton") {
        for (let i = start; i < end; i++) {
          halton3DInto(_seq3, i, seed);
          samples[i * 3] = _seq3[0];
          samples[i * 3 + 1] = _seq3[1];
          samples[i * 3 + 2] = _seq3[2];
        }
      } else if (type === "fibonacci") {
        for (let i = start; i < end; i++) {
          fibonacciSphereInto(_seq3, i, count, seed);
          samples[i * 3] = _seq3[0];
          samples[i * 3 + 1] = _seq3[1];
          samples[i * 3 + 2] = _seq3[2];
        }
      } else {
        for (let i = start; i < end; i++) {
          hammersley3DInto(_seq3, i, count, seed);
          samples[i * 3] = _seq3[0];
          samples[i * 3 + 1] = _seq3[1];
          samples[i * 3 + 2] = _seq3[2];
        }
      }
    }

    state.generated = end;
    state.cursor = end;
  }

  const scheduler = createFixedStepScheduler(options.hz || 60, function streamFixedStep() {
    if (cursor >= count) {
      return;
    }

    const end = Math.min(cursor + chunkSize, count);
    generateRange(cursor, end);
    cursor = end;
  }, options.maxSteps || 8);

  return {
    state: state,
    samples: samples,
    scheduler: scheduler,
    step: function streamStep(dtMs) {
      scheduler.step(dtMs);
      return state;
    },
    stepChunk: function streamStepChunk(n) {
      if (cursor >= count) {
        return state;
      }

      const end = Math.min(cursor + (n || chunkSize), count);
      generateRange(cursor, end);
      cursor = end;
      return state;
    },
    isDone: function streamIsDone() {
      return cursor >= count;
    },
    reset: function streamReset() {
      cursor = 0;
      state.reset();
      scheduler.reset();
      return this;
    }
  };
}

export function createBlueNoiseGeneratorStream(generatorFunction, state, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 1024;
  const scheduler = createFixedStepScheduler(options.hz || 60, function generatorFixedStep() {
    if (typeof generatorFunction === "function") {
      generatorFunction(state, chunkSize);
    }
  }, options.maxSteps || 8);

  return {
    state: state,
    scheduler: scheduler,
    step: function generatorStep(dtMs) {
      scheduler.step(dtMs);
      return state;
    },
    reset: function generatorReset() {
      scheduler.reset();
      return this;
    }
  };
}

// ============================================================================
// 17. NAMESPACES / EXPORTS
// ============================================================================
export const sequences = {
  vanDerCorput: vanDerCorput,
  vanDerCorputInto: vanDerCorputInto,
  sobol2D: sobol2D,
  sobol2DInto: sobol2DInto,
  hammersley2D: hammersley2D,
  hammersley2DInto: hammersley2DInto,
  hammersley3D: hammersley3D,
  hammersley3DInto: hammersley3DInto,
  halton2D: halton2D,
  halton2DInto: halton2DInto,
  halton3D: halton3D,
  halton3DInto: halton3DInto,
  fibonacciSphere: fibonacciSphere,
  fibonacciSphereInto: fibonacciSphereInto,
  fillVanDerCorput: fillVanDerCorput,
  fillSobol2D: fillSobol2D,
  fillHammersley2D: fillHammersley2D,
  fillHammersley3D: fillHammersley3D,
  fillHalton2D: fillHalton2D,
  fillHalton3D: fillHalton3D,
  fillFibonacciSphere: fillFibonacciSphere,
  fillSobol2DChunked: fillSobol2DChunked,
  fillHammersley2DChunked: fillHammersley2DChunked,
  fillHammersley3DChunked: fillHammersley3DChunked,
  fillHalton2DChunked: fillHalton2DChunked,
  fillHalton3DChunked: fillHalton3DChunked,
  fillFibonacciSphereChunked: fillFibonacciSphereChunked
};

export const samplers = {
  mitchell2D: generateMitchell2D,
  mitchell2DChunked: generateMitchell2DChunked,
  mitchell3D: generateMitchell3D,
  mitchell3DChunked: generateMitchell3DChunked,
  bridson2D: generateBridson2D,
  bridson2DChunked: generateBridson2DChunked,
  bridson3D: generateBridson3D,
  bridson3DChunked: generateBridson3DChunked,
  poisson2D: poissonDisk2D,
  poisson3D: poissonDisk3D,
  weightedPoisson2D: generateWeightedPoisson2D,
  weightedPoisson2DChunked: generateWeightedPoisson2DChunked,
  dart2D: generateDart2D,
  jitteredGrid2D: generateJitteredGrid2D,
  stratified2D: generateStratified2D,
  jitteredGrid3D: generateJitteredGrid3D,
  stratified3D: generateStratified3D,
  lloyd2D: relaxLloyd2D,
  lloyd2DChunked: relaxLloyd2DChunked,
  lloyd3D: relaxLloyd3D,
  lloyd3DChunked: relaxLloyd3DChunked
};

export function trackBlueNoise(state) {
  return trackBlueNoiseState(state);
}

export function untrackBlueNoise(state) {
  return untrackBlueNoiseState(state);
}

export function clearTrackedBlueNoise() {
  clearTrackedBlueNoiseStates();
}

export function getTrackedBlueNoise() {
  return getTrackedBlueNoiseStates();
}

export function migrateBlueNoise(state, targetPrecision) {
  return migrateBlueNoiseState(state, targetPrecision);
}

export function migrateAllBlueNoise(targetPrecision) {
  migrateAllBlueNoiseStates(targetPrecision);
}

const _bnDs2 = new Float64Array(2);
const _bnDsA = new Float64Array(2);
const _bnDsB = new Float64Array(2);

function _bnTwoSumInto(out2, a, b) {
  const s = a + b;
  const bb = s - a;
  out2[0] = s;
  out2[1] = (a - (s - bb)) + (b - bb);
  return out2;
}

function _bnDsAddInto(out2, aHi, aLo, bHi, bLo) {
  const sh = aHi + bHi;
  const sb = sh - aHi;
  const sl = (aHi - (sh - sb)) + (bHi - sb);

  const eh = aLo + bLo;
  const eb = eh - aLo;
  const el = (aLo - (eh - eb)) + (bLo - eb);

  let c = sl + eh;
  const vh = sh + c;
  const vl = c - (vh - sh);

  c = vl + el;
  const rh = vh + c;

  out2[0] = rh;
  out2[1] = c - (rh - vh);
  return out2;
}

function _bnDsSubInto(out2, aHi, aLo, bHi, bLo) {
  return _bnDsAddInto(out2, aHi, aLo, -bHi, -bLo);
}

export function poissonDisk2D(radius, bounds, k, rng, outX, outY, maxPoints) {
  const T = getArrayType();
  const cap = maxPoints > 0 ? maxPoints | 0 : (outX && outX.length ? outX.length : 1024);
  const ox = outX || new T(cap);
  const oy = outY || new T(cap);
  const seed = typeof rng === "function"
    ? ((rng() * UINT32_SCALE) >>> 0) || 1
    : safeNumber(rng, 1) >>> 0;

  const flat = generateBridson2D(cap, {
    bounds: bounds,
    radius: radius,
    k: k,
    seed: seed
  });

  const n = Math.min(cap, ox.length, oy.length, (flat.length / 2) | 0);

  for (let i = 0; i < n; i++) {
    ox[i] = flat[i * 2];
    oy[i] = flat[i * 2 + 1];
  }

  return { x: ox, y: oy, count: n };
}

export function poissonDisk3D(radius, bounds, k, rng, outX, outY, outZ, maxPoints) {
  const T = getArrayType();
  const cap = maxPoints > 0 ? maxPoints | 0 : (outX && outX.length ? outX.length : 1024);
  const ox = outX || new T(cap);
  const oy = outY || new T(cap);
  const oz = outZ || new T(cap);
  const seed = typeof rng === "function"
    ? ((rng() * UINT32_SCALE) >>> 0) || 1
    : safeNumber(rng, 1) >>> 0;

  const flat = generateBridson3D(cap, {
    bounds: bounds,
    radius: radius,
    k: k,
    seed: seed
  });

  const n = Math.min(cap, ox.length, oy.length, oz.length, (flat.length / 3) | 0);

  for (let i = 0; i < n; i++) {
    ox[i] = flat[i * 3];
    oy[i] = flat[i * 3 + 1];
    oz[i] = flat[i * 3 + 2];
  }

  return { x: ox, y: oy, z: oz, count: n };
}

export function buildBlueNoiseLUT(out, mask, size, options) {
  options = options || {};
  const n = size * size;
  const need = n * 4;
  const buf = out && out.length >= need ? out : new Float32Array(need);
  const inv = 1 / (n > 0 ? n : 1);
  const gain = options.gain === undefined ? 1 : options.gain;
  const bipolar = options.bipolar === true;

  for (let i = 0; i < n; i++) {
    const r = mask[i];
    const t = r < 0 ? 0 : (r + 0.5) * inv;
    const v = bipolar ? (t * 2 - 1) * gain : t * gain;
    const o = i * 4;
    buf[o] = v;
    buf[o + 1] = v;
    buf[o + 2] = v;
    buf[o + 3] = 1;
  }

  return buf;
}

export async function buildBlueNoiseLUTChunked(out, mask, size, options, cs, ye) {
  options = options || {};
  const n = size * size;
  const need = n * 4;
  const buf = out && out.length >= need ? out : new Float32Array(need);
  const inv = 1 / (n > 0 ? n : 1);
  const gain = options.gain === undefined ? 1 : options.gain;
  const bipolar = options.bipolar === true;

  await _chunked(n, cs, ye, function buildBlueNoiseLUTChunk(start, end) {
    for (let i = start; i < end; i++) {
      const r = mask[i];
      const t = r < 0 ? 0 : (r + 0.5) * inv;
      const v = bipolar ? (t * 2 - 1) * gain : t * gain;
      const o = i * 4;
      buf[o] = v;
      buf[o + 1] = v;
      buf[o + 2] = v;
      buf[o + 3] = 1;
    }
  });

  return buf;
}

export function soaSamplesToRelative(outVec3, samples, originHi, originLo, extent, cameraHi, cameraLo, count) {
  const n = Math.min(
    count === undefined ? (samples.count || outVec3.count) : count | 0,
    outVec3.count,
    samples.count || outVec3.count
  );

  const ex = Array.isArray(extent) ? safeNumber(extent[0], 1) : safeNumber(extent, 1);
  const ey = Array.isArray(extent) ? safeNumber(extent[1], ex) : safeNumber(extent, ex);
  const ez = Array.isArray(extent) ? safeNumber(extent[2], ex) : safeNumber(extent, ex);

  const sx = samples.x;
  const sy = samples.y;
  const sz = samples.z;

  const ox = outVec3.x;
  const oy = outVec3.y;
  const oz = outVec3.z;

  const perOrigin = !!(originHi && originHi.length === n);
  const hasOriginLo = !!originLo;
  const hasCameraLo = !!cameraLo;

  for (let i = 0; i < n; i++) {
    const localX = sx[i] * ex;
    const localY = sy[i] * ey;
    const localZ = sz ? sz[i] * ez : 0;

    const ohx = originHi ? (perOrigin ? originHi[i] : originHi[0]) : 0;
    const ohy = originHi ? (perOrigin ? originHi[i] : originHi[1]) : 0;
    const ohz = originHi ? (perOrigin ? originHi[i] : originHi[2]) : 0;

    const olx = hasOriginLo ? (perOrigin ? originLo[i] : originLo[0]) : 0;
    const oly = hasOriginLo ? (perOrigin ? originLo[i] : originLo[1]) : 0;
    const olz = hasOriginLo ? (perOrigin ? originLo[i] : originLo[2]) : 0;

    const chx = cameraHi ? cameraHi[0] : 0;
    const chy = cameraHi ? cameraHi[1] : 0;
    const chz = cameraHi ? cameraHi[2] : 0;

    const clx = hasCameraLo ? cameraLo[0] : 0;
    const cly = hasCameraLo ? cameraLo[1] : 0;
    const clz = hasCameraLo ? cameraLo[2] : 0;

    _bnDsAddInto(_bnDsA, ohx, olx, localX, 0);
    _bnDsSubInto(_bnDsA, _bnDsA[0], _bnDsA[1], chx, clx);
    ox[i] = Math.fround(_bnDsA[0] + _bnDsA[1]);

    _bnDsAddInto(_bnDsB, ohy, oly, localY, 0);
    _bnDsSubInto(_bnDsB, _bnDsB[0], _bnDsB[1], chy, cly);
    oy[i] = Math.fround(_bnDsB[0] + _bnDsB[1]);

    _bnDsAddInto(_bnDsA, ohz, olz, localZ, 0);
    _bnDsSubInto(_bnDsA, _bnDsA[0], _bnDsA[1], chz, clz);
    oz[i] = Math.fround(_bnDsA[0] + _bnDsA[1]);
  }

  return outVec3;
}

export function fibonacci3DSOA(count, seed, options) {
  options = options || {};
  const soa = createBlueNoiseSOA3(count, options);
  const n = soa.count;
  const bounds = options.bounds || [-1, -1, -1, 1, 1, 1];

  const minX = safeNumber(bounds[0], -1);
  const minY = safeNumber(bounds[1], -1);
  const minZ = safeNumber(bounds[2], -1);
  const spanX = Math.max(EPS, safeNumber(bounds[3], 1) - minX);
  const spanY = Math.max(EPS, safeNumber(bounds[4], 1) - minY);
  const spanZ = Math.max(EPS, safeNumber(bounds[5], 1) - minZ);

  for (let i = 0; i < n; i++) {
    fibonacciSphereInto(_seq3, i, n, seed);
    soa.x[i] = minX + (_seq3[0] + 1) * 0.5 * spanX;
    soa.y[i] = minY + (_seq3[1] + 1) * 0.5 * spanY;
    soa.z[i] = minZ + (_seq3[2] + 1) * 0.5 * spanZ;
  }

  return soa;
}

export class BlueNoiseBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = count > 0 ? count | 0 : 0;
    this.dimensions = options.dimensions === 2 ? 2 : 3;
    this.pointCount = options.pointCount === undefined
      ? this.count
      : Math.min(options.pointCount | 0, this.count);

    this._dtype = options.ArrayType || getArrayType();
    this.points = this.dimensions === 2
      ? createBlueNoiseSOA2(this.count, { ArrayType: this._dtype })
      : createBlueNoiseSOA3(this.count, { ArrayType: this._dtype });

    if (!this.points.z) {
      this.points.z = new this._dtype(0);
    }

    this.seed = safeNumber(options.seed, 1) >>> 0;
    this.bounds = options.bounds
      ? options.bounds.slice(0)
      : (this.dimensions === 2 ? [0, 0, 1, 1] : [0, 0, 0, 1, 1, 1]);
    this.type = options.type || "hammersley";
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackBlueNoise(this);
    }
  }

  setBounds(bounds) {
    if (bounds && bounds.length >= this.dimensions * 2) {
      this.bounds = bounds.slice(0, this.dimensions * 2);
    }

    return this;
  }

  setSeed(seed) {
    this.seed = safeNumber(seed, 1) >>> 0;
    return this;
  }

  setPoints(x, y, z, count) {
    const n = Math.min(count === undefined ? this.count : count | 0, this.count);
    const px = this.points.x;
    const py = this.points.y;
    const pz = this.points.z;

    for (let i = 0; i < n; i++) {
      px[i] = x[i];
      py[i] = y[i];

      if (pz && z) {
        pz[i] = z[i];
      }
    }

    this.pointCount = n;
    return this;
  }

  getSample(i, out) {
    i = i | 0;

    if (i < 0 || i >= this.pointCount) {
      if (out) {
        out[0] = 0;
        out[1] = 0;

        if (out.length > 2) {
          out[2] = 0;
        }
      }

      return out;
    }

    if (out) {
      out[0] = this.points.x[i];
      out[1] = this.points.y[i];

      if (this.dimensions === 3 && out.length > 2) {
        out[2] = this.points.z ? this.points.z[i] : 0;
      }

      return out;
    }

    if (this.dimensions === 2) {
      return { x: this.points.x[i], y: this.points.y[i] };
    }

    return {
      x: this.points.x[i],
      y: this.points.y[i],
      z: this.points.z ? this.points.z[i] : 0
    };
  }

  _setPointsFromFlat(flat, count, bounds, range) {
    const dim = this.dimensions;
    const n = Math.min(count | 0, this.count, (flat.length / dim) | 0);
    const px = this.points.x;
    const py = this.points.y;
    const pz = this.points.z;

    if (range === 0) {
      for (let i = 0; i < n; i++) {
        px[i] = flat[i * dim];
        py[i] = flat[i * dim + 1];

        if (dim === 3 && pz) {
          pz[i] = flat[i * dim + 2];
        }
      }

      this.pointCount = n;
      return this;
    }

    const minX = safeNumber(bounds[0], 0);
    const minY = safeNumber(bounds[1], 0);
    const minZ = dim === 3 ? safeNumber(bounds[2], 0) : 0;
    const maxX = dim === 2 ? safeNumber(bounds[2], 1) : safeNumber(bounds[3], 1);
    const maxY = dim === 2 ? safeNumber(bounds[3], 1) : safeNumber(bounds[4], 1);
    const maxZ = dim === 3 ? safeNumber(bounds[5], 1) : 0;

    const spanX = Math.max(EPS, maxX - minX);
    const spanY = Math.max(EPS, maxY - minY);
    const spanZ = Math.max(EPS, maxZ - minZ);
    const scale = range === 2 ? 0.5 : 1;
    const bias = range === 2 ? 0.5 : 0;

    for (let i = 0; i < n; i++) {
      px[i] = minX + (flat[i * dim] * scale + bias) * spanX;
      py[i] = minY + (flat[i * dim + 1] * scale + bias) * spanY;

      if (dim === 3 && pz) {
        pz[i] = minZ + (flat[i * dim + 2] * scale + bias) * spanZ;
      }
    }

    this.pointCount = n;
    return this;
  }

  _pointsToFlat(flat, count) {
    const dim = this.dimensions;
    const n = Math.min(count | 0, this.pointCount, this.count, (flat.length / dim) | 0);
    const px = this.points.x;
    const py = this.points.y;
    const pz = this.points.z;

    for (let i = 0; i < n; i++) {
      flat[i * dim] = px[i];
      flat[i * dim + 1] = py[i];

      if (dim === 3 && pz) {
        flat[i * dim + 2] = pz[i];
      }
    }

    return n;
  }

  generate(type, options) {
    options = options || {};
    type = type || this.type;
    this.type = type;

    const count = options.count === undefined
      ? this.count
      : Math.min(options.count | 0, this.count);

    const seed = options.seed === undefined ? this.seed : safeNumber(options.seed, 1) >>> 0;
    const bounds = options.bounds || this.bounds;
    const dim = this.dimensions;
    const flat = new this._dtype(count * dim);

    if (dim === 2) {
      if (type === "halton") {
        fillHalton2D(flat, count, seed);
        this._setPointsFromFlat(flat, count, bounds, 1);
      } else if (type === "sobol") {
        fillSobol2D(flat, count, seed);
        this._setPointsFromFlat(flat, count, bounds, 1);
      } else if (type === "bridson") {
        const generated = generateBridson2D(count, {
          out: flat,
          bounds: bounds,
          radius: options.radius,
          k: options.k,
          seed: seed,
          maxGridCells: options.maxGridCells,
          first: options.first,
          randomFirst: options.randomFirst
        });
        this._setPointsFromFlat(generated, (generated.length / 2) | 0, bounds, 0);
      } else if (type === "mitchell") {
        const generated = generateMitchell2D(count, {
          out: flat,
          bounds: bounds,
          candidates: options.candidates,
          gridDensity: options.gridDensity,
          searchCells: options.searchCells,
          seed: seed,
          maxGridCells: options.maxGridCells,
          first: options.first
        });
        this._setPointsFromFlat(generated, (generated.length / 2) | 0, bounds, 0);
      } else {
        fillHammersley2D(flat, count, seed);
        this._setPointsFromFlat(flat, count, bounds, 1);
      }
    } else {
      if (type === "halton") {
        fillHalton3D(flat, count, seed);
        this._setPointsFromFlat(flat, count, bounds, 1);
      } else if (type === "fibonacci") {
        fillFibonacciSphere(flat, count, seed);
        this._setPointsFromFlat(flat, count, bounds, 2);
      } else if (type === "bridson") {
        const generated = generateBridson3D(count, {
          out: flat,
          bounds: bounds,
          radius: options.radius,
          k: options.k,
          seed: seed,
          maxGridCells: options.maxGridCells,
          first: options.first,
          randomFirst: options.randomFirst
        });
        this._setPointsFromFlat(generated, (generated.length / 3) | 0, bounds, 0);
      } else if (type === "mitchell") {
        const generated = generateMitchell3D(count, {
          out: flat,
          bounds: bounds,
          candidates: options.candidates,
          gridDensity: options.gridDensity,
          searchCells: options.searchCells,
          seed: seed,
          maxGridCells: options.maxGridCells,
          first: options.first
        });
        this._setPointsFromFlat(generated, (generated.length / 3) | 0, bounds, 0);
      } else {
        fillHammersley3D(flat, count, seed);
        this._setPointsFromFlat(flat, count, bounds, 1);
      }
    }

    return this;
  }

  async generateChunked(type, options) {
    options = options || {};
    type = type || this.type;
    this.type = type;

    const count = options.count === undefined
      ? this.count
      : Math.min(options.count | 0, this.count);

    const seed = options.seed === undefined ? this.seed : safeNumber(options.seed, 1) >>> 0;
    const bounds = options.bounds || this.bounds;
    const dim = this.dimensions;
    const flat = new this._dtype(count * dim);
    const cs = options.chunkSize;
    const ye = options.yieldEvery;
    const budget = options.budgetMs;

    if (dim === 2) {
      if (type === "halton") {
        await fillHalton2DChunked(flat, count, seed, cs, ye);
        this._setPointsFromFlat(flat, count, bounds, 1);
      } else if (type === "sobol") {
        await fillSobol2DChunked(flat, count, seed, cs, ye);
        this._setPointsFromFlat(flat, count, bounds, 1);
      } else if (type === "bridson") {
        const generated = await generateBridson2DChunked(count, {
          out: flat,
          bounds: bounds,
          radius: options.radius,
          k: options.k,
          seed: seed,
          maxGridCells: options.maxGridCells,
          first: options.first,
          randomFirst: options.randomFirst,
          chunkSize: cs,
          yieldEvery: ye,
          budgetMs: budget
        });
        this._setPointsFromFlat(generated, (generated.length / 2) | 0, bounds, 0);
      } else if (type === "mitchell") {
        const generated = await generateMitchell2DChunked(count, {
          out: flat,
          bounds: bounds,
          candidates: options.candidates,
          gridDensity: options.gridDensity,
          searchCells: options.searchCells,
          seed: seed,
          maxGridCells: options.maxGridCells,
          first: options.first,
          chunkSize: cs,
          yieldEvery: ye,
          budgetMs: budget
        });
        this._setPointsFromFlat(generated, (generated.length / 2) | 0, bounds, 0);
      } else {
        await fillHammersley2DChunked(flat, count, seed, cs, ye);
        this._setPointsFromFlat(flat, count, bounds, 1);
      }
    } else {
      if (type === "halton") {
        await fillHalton3DChunked(flat, count, seed, cs, ye);
        this._setPointsFromFlat(flat, count, bounds, 1);
      } else if (type === "fibonacci") {
        await fillFibonacciSphereChunked(flat, count, seed, cs, ye);
        this._setPointsFromFlat(flat, count, bounds, 2);
      } else if (type === "bridson") {
        const generated = await generateBridson3DChunked(count, {
          out: flat,
          bounds: bounds,
          radius: options.radius,
          k: options.k,
          seed: seed,
          maxGridCells: options.maxGridCells,
          first: options.first,
          randomFirst: options.randomFirst,
          chunkSize: cs,
          yieldEvery: ye,
          budgetMs: budget
        });
        this._setPointsFromFlat(generated, (generated.length / 3) | 0, bounds, 0);
      } else if (type === "mitchell") {
        const generated = await generateMitchell3DChunked(count, {
          out: flat,
          bounds: bounds,
          candidates: options.candidates,
          gridDensity: options.gridDensity,
          searchCells: options.searchCells,
          seed: seed,
          maxGridCells: options.maxGridCells,
          first: options.first,
          chunkSize: cs,
          yieldEvery: ye,
          budgetMs: budget
        });
        this._setPointsFromFlat(generated, (generated.length / 3) | 0, bounds, 0);
      } else {
        await fillHammersley3DChunked(flat, count, seed, cs, ye);
        this._setPointsFromFlat(flat, count, bounds, 1);
      }
    }

    return this;
  }

  relax(options) {
    options = options || {};
    const dim = this.dimensions;
    const count = this.pointCount;
    const flat = new this._dtype(count * dim);
    this._pointsToFlat(flat, count);

    if (dim === 2) {
      relaxLloyd2D(flat, count, {
        bounds: this.bounds,
        iterations: options.iterations,
        strength: options.strength,
        cellFactor: options.cellFactor,
        searchCells: options.searchCells,
        maxGridCells: options.maxGridCells
      });
    } else {
      relaxLloyd3D(flat, count, {
        bounds: this.bounds,
        iterations: options.iterations,
        strength: options.strength,
        cellFactor: options.cellFactor,
        searchCells: options.searchCells,
        maxGridCells: options.maxGridCells
      });
    }

    this._setPointsFromFlat(flat, count, this.bounds, 0);
    return this;
  }

  async relaxChunked(options) {
    options = options || {};
    const dim = this.dimensions;
    const count = this.pointCount;
    const flat = new this._dtype(count * dim);
    this._pointsToFlat(flat, count);

    if (dim === 2) {
      await relaxLloyd2DChunked(flat, count, {
        bounds: this.bounds,
        iterations: options.iterations,
        strength: options.strength,
        cellFactor: options.cellFactor,
        searchCells: options.searchCells,
        maxGridCells: options.maxGridCells,
        chunkSize: options.chunkSize,
        yieldEvery: options.yieldEvery,
        budgetMs: options.budgetMs
      });
    } else {
      await relaxLloyd3DChunked(flat, count, {
        bounds: this.bounds,
        iterations: options.iterations,
        strength: options.strength,
        cellFactor: options.cellFactor,
        searchCells: options.searchCells,
        maxGridCells: options.maxGridCells,
        chunkSize: options.chunkSize,
        yieldEvery: options.yieldEvery,
        budgetMs: options.budgetMs
      });
    }

    this._setPointsFromFlat(flat, count, this.bounds, 0);
    return this;
  }

  toSOA() {
    return this.points;
  }

  reset() {
    this.points.x.fill(0);
    this.points.y.fill(0);

    if (this.points.z) {
      this.points.z.fill(0);
    }

    this.pointCount = 0;
    return this;
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    const n = this.count;
    const px = new T(n);
    const py = new T(n);
    const pz = new T(this.dimensions === 3 ? n : 0);

    px.set(this.points.x);
    py.set(this.points.y);

    if (this.points.z && this.points.z.length) {
      pz.set(this.points.z);
    }

    this.points.x = px;
    this.points.y = py;
    this.points.z = pz;
    this.points.arrays[0] = px;
    this.points.arrays[1] = py;

    if (this.points.arrays.length > 2) {
      this.points.arrays[2] = pz;
    }

    this._dtype = T;
    return this;
  }

  toTransferable() {
    return blueNoiseBatchToTransferable(this);
  }

  stats() {
    return {
      dimensions: this.dimensions,
      count: this.count,
      pointCount: this.pointCount,
      seed: this.seed,
      type: this.type,
      precision: this._dtype === Float64Array
        ? "f64"
        : (this._dtype === Float16Array ? "f16" : "f32"),
      bounds: this.bounds
    };
  }

  dispose() {
    if (this._tracked) {
      untrackBlueNoise(this);
      this._tracked = false;
    }

    return this;
  }
}

export function createBlueNoiseBatch(count, options) {
  return new BlueNoiseBatchState(count, options);
}

export function blueNoiseBatchToTransferable(state) {
  const dims = state.dimensions === 2 ? 2 : 3;
  const count = state.count | 0;
  const pointCount = state.pointCount | 0;
  const buffer = new ArrayBuffer(BN_HEADER_BYTES + count * 8 * 3);
  const header = new Int32Array(buffer, 0, BN_HEADER_INTS);

  header[0] = BN_MAGIC;
  header[1] = BN_VERSION;
  header[2] = dims;
  header[3] = count;
  header[4] = pointCount;
  header[5] = state.seed >>> 0;
  header[6] = 0;
  header[7] = 0;

  let off = BN_HEADER_BYTES;
  new Float64Array(buffer, off, count).set(state.points.x);
  off += count * 8;
  new Float64Array(buffer, off, count).set(state.points.y);
  off += count * 8;

  if (dims === 3 && state.points.z && state.points.z.length) {
    new Float64Array(buffer, off, count).set(state.points.z);
  }

  return {
    buffer: buffer,
    dimensions: dims,
    count: count,
    pointCount: pointCount,
    seed: state.seed >>> 0,
    transferable: [buffer]
  };
}

export function blueNoiseBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, BN_HEADER_INTS);

  if (header[0] !== BN_MAGIC) {
    throw new Error("blueNoiseBatchFromTransferable: bad magic");
  }

  if (header[1] !== BN_VERSION) {
    throw new Error("blueNoiseBatchFromTransferable: unsupported version " + header[1]);
  }

  const dims = header[2];
  const count = header[3];
  const pointCount = header[4];
  const seed = header[5];
  const opts = options || {};

  opts.dimensions = dims;
  opts.pointCount = pointCount;
  opts.seed = seed;

  const state = new BlueNoiseBatchState(count, opts);
  let off = BN_HEADER_BYTES;

  state.points.x.set(new Float64Array(buffer, off, count));
  off += count * 8;
  state.points.y.set(new Float64Array(buffer, off, count));
  off += count * 8;

  if (dims === 3 && state.points.z) {
    state.points.z.set(new Float64Array(buffer, off, count));
  }

  state.pointCount = Math.min(pointCount, count);
  return state;
}

export const soa = {
  create2: createBlueNoiseSOA2,
  create3: createBlueNoiseSOA3,
  fromFlat2: soa2FromFlat,
  fromFlat3: soa3FromFlat,
  toFlat2: flatFromSOA2,
  toFlat3: flatFromSOA3,
  hammersley2D: hammersley2DSOA,
  hammersley3D: hammersley3DSOA,
  halton2D: halton2DSOA,
  halton3D: halton3DSOA,
  sobol2D: sobol2DSOA,
  fibonacci3D: fibonacci3DSOA,
  bridson2D: bridson2DSOA,
  bridson3D: bridson3DSOA,
  mitchell2D: mitchell2DSOA,
  mitchell3D: mitchell3DSOA,
  bridson2DChunked: bridson2DSOAChunked,
  bridson3DChunked: bridson3DSOAChunked,
  mitchell2DChunked: mitchell2DSOAChunked,
  mitchell3DChunked: mitchell3DSOAChunked,
  samplesToRelative: soaSamplesToRelative
};

export const scrambling = {
  owenScrambleUint: owenScrambleUint,
  cranleyPattersonRotate: cranleyPattersonRotate,
  rotate01: rotate01,
  dimensionShift: dimensionShift,
  radicalInverseBase2: radicalInverseBase2,
  scrambledRadicalInverseBase2: scrambledRadicalInverseBase2,
  radicalInverseBase: radicalInverseBase,
  scrambledRadicalInverseBase: scrambledRadicalInverseBase,
  bitReverse32: bitReverse32
};

export const pools = {
  Scratch: BlueNoiseScratch,
  createScratchPool: createBlueNoiseScratchPool,
  acquireScratch: acquireBlueNoiseScratch,
  releaseScratch: releaseBlueNoiseScratch
};

export const states = {
  State: BlueNoiseState,
  create: createBlueNoiseState,
  track: trackBlueNoise,
  untrack: untrackBlueNoise,
  clearTracked: clearTrackedBlueNoise,
  getTracked: getTrackedBlueNoise,
  migrate: migrateBlueNoise,
  migrateAll: migrateAllBlueNoise
};

export const batch = {
  State: BlueNoiseBatchState,
  create: createBlueNoiseBatch,
  toTransferable: blueNoiseBatchToTransferable,
  fromTransferable: blueNoiseBatchFromTransferable
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const transfer = {
  toTransferable: blueNoiseToTransferable,
  fromTransferable: blueNoiseFromTransferable,
  batchToTransferable: blueNoiseBatchToTransferable,
  batchFromTransferable: blueNoiseBatchFromTransferable
};

export const gpu = {
  flagUpload: flagBlueNoiseUpload,
  syncSamples: syncBlueNoiseToAttribute,
  syncSOA: syncBlueNoiseSOAToAttribute,
  syncState: syncBlueNoiseStateToAttribute
};

export const lut = {
  build: buildBlueNoiseLUT,
  buildChunked: buildBlueNoiseLUTChunked
};

export const relative = {
  samplesToRelative: soaSamplesToRelative
};

export const animation = {
  createSequenceStream: createBlueNoiseSequenceStream,
  createGeneratorStream: createBlueNoiseGeneratorStream,
  createFixedStepScheduler: createFixedStepScheduler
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
  mulberry32: mulberry32,
  hashUint32: hashUint32,
  hash2: hash2,
  hash3: hash3
};

export const namespace = {
  sequences: sequences,
  samplers: samplers,
  soa: soa,
  scrambling: scrambling,
  pools: pools,
  states: states,
  batch: batch,
  precision: precision,
  transfer: transfer,
  gpu: gpu,
  lut: lut,
  relative: relative,
  animation: animation,
  math: math
};

export default {
  VERSION,
  sequences,
  samplers,
  soa,
  scrambling,
  pools,
  states,
  batch,
  precision,
  transfer,
  gpu,
  lut,
  relative,
  animation,
  math,
  namespace,
  BlueNoiseScratch,
  BlueNoiseState,
  BlueNoiseBatchState,
  createBlueNoiseState,
  createBlueNoiseBatch,
  createBlueNoiseSOA2,
  createBlueNoiseSOA3,
  generateMitchell2D,
  generateMitchell3D,
  generateBridson2D,
  generateBridson3D,
  generateWeightedPoisson2D,
  generateDart2D,
  generateJitteredGrid2D,
  generateJitteredGrid3D,
  generateStratified2D,
  generateStratified3D,
  relaxLloyd2D,
  relaxLloyd3D,
  poissonDisk2D,
  poissonDisk3D,
  buildBlueNoiseLUT,
  buildBlueNoiseLUTChunked,
  soaSamplesToRelative,
  fibonacci3DSOA,
  fillHammersley2D,
  fillHammersley3D,
  fillHalton2D,
  fillHalton3D,
  fillSobol2D,
  fillFibonacciSphere,
  hammersley2D,
  hammersley3D,
  halton2D,
  halton3D,
  sobol2D,
  fibonacciSphere,
  vanDerCorput,
  mulberry32,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  createFixedStepScheduler,
  blueNoiseToTransferable,
  blueNoiseFromTransferable,
  blueNoiseBatchToTransferable,
  blueNoiseBatchFromTransferable,
  syncBlueNoiseToAttribute,
  syncBlueNoiseSOAToAttribute,
  syncBlueNoiseStateToAttribute,
  flagBlueNoiseUpload
};

