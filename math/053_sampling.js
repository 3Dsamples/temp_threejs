// file number : 053
// full path name : src/math/053_sampling.js
// description : Complete sampling / stochastic-geometry math system (native ESM) —
//               deterministic RNG (xorshift128 / splitmix seeding), normal /
//               exponential / log-normal / gamma / beta / chi-square / Poisson /
//               binomial distributions, alias tables, discrete CDFs,
//               piecewise-constant PDFs, histograms, quantiles, low-discrepancy
//               sequences (van der Corput, Halton, Hammersley, Sobol-style 2D,
//               Latin hypercube, stratified, blue-noise bridges), geometric
//               area/volume sampling (disk, sphere, hemisphere, cosine hemisphere,
//               triangle, quad/box, cylinder, cone, torus, ball), material
//               importance sampling (GGX, Beckmann, anisotropic GGX, von Mises
//               Fisher), multiple-importance sampling (balance / power
//               heuristics), SOA batch generation for 1M+ samples, zero-GC
//               pooled scratch, chunked non-blocking async generation, live
//               Float16/Float32/Float64 precision migration, dirty-range
//               three.js r185 BufferAttribute / InstancedBufferAttribute upload,
//               zero-copy transferable worker packets, and deterministic
//               fixed-step progressive sampling streams. Rewritten in the
//               three.js r185 JSM addon style: no strict-mode directive, no
//               CommonJS, no Vite, no Vue, no client bundler, no static-server
//               requirement, and no CDN request. The provided ./math/002..014
//               SOA stack is imported as the default vector / matrix /
//               quaternion / noise / utility tier, and ./math/046_blue-noise.js
//               is used for Mitchell / Bridson blue-noise sampling when present.
// best for : 3d graphics — Monte-Carlo GI / NEE / MIS sample generation,
//            cosine-weighted hemisphere BRDF sampling, GGX / Beckmann importance
//            sampling, blue-noise SSAO / SSR / soft-shadow jitter, stratified
//            environment-light sampling, procedural scatter (foliage, rocks,
//            stars, crowds), triangle / mesh area sampling, particle direction
//            fields, 1M+ instanced sample sets without freezing the Android UI
//            thread, galactic-scale deterministic replay, and seamless upload of
//            sample positions / directions / weights / PDFs into three.js r185
//            instanced attributes or DataTextures.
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
import * as blueNoise from "./math/046_blue-noise.js";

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
const EPS = 1e-12;
const UINT32_SCALE = 4294967296;
const GOLDEN_CONJ = 0.6180339887498949;

const CHUNK_SIZE = 65536;
const CHUNK_YIELD_EVERY = 8;
const BUDGET_MS = 6;

const SMPL_MAGIC = 0x534d504c; // "SMPL"
const SMPL_VERSION = 1;
const SMPL_HEADER_INTS = 8;
const SMPL_HEADER_BYTES = SMPL_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

function _isFiniteNumber(v) {
  return typeof v === "number" && v === v && v !== Infinity && v !== -Infinity;
}

function safeNumber(v, fallback) {
  return _isFiniteNumber(v) ? v : fallback;
}

function clamp(v, a, b) {
  return v < a ? a : (v > b ? b : v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mod1(v) {
  v = v % 1;
  return v < 0 ? v + 1 : v;
}

function _isArr(t) {
  return t != null && t.length !== undefined;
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

function yieldToMain() {
  return _yieldFrame();
}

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
const _trackedSamplingStates = [];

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
      console.error("[053_sampling] precision listener failed", error);
    }
  }

  migrateAllSamplingStates(precision);
  SamplingScratch.resetWarmPool();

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

function trackSampling(state) {
  if (!state) {
    return state;
  }

  if (_trackedSamplingStates.indexOf(state) === -1) {
    _trackedSamplingStates.push(state);
  }

  return state;
}

function untrackSampling(state) {
  const index = _trackedSamplingStates.indexOf(state);

  if (index !== -1) {
    _trackedSamplingStates.splice(index, 1);
  }

  return state;
}

function clearTrackedSampling() {
  _trackedSamplingStates.length = 0;
}

function getTrackedSampling() {
  return _trackedSamplingStates;
}

function migrateSampling(state, targetPrecision) {
  if (!state || typeof state.migrate !== "function") {
    return state;
  }

  state.migrate(targetPrecision);
  return state;
}

function migrateAllSamplingStates(targetPrecision) {
  for (let i = 0; i < _trackedSamplingStates.length; i++) {
    try {
      _trackedSamplingStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[053_sampling] migration failed for one state", error);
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

// ============================================================================
// 1. MODULE SCRATCH
// ============================================================================
const _seq2 = new Float64Array(2);
const _seq3 = new Float64Array(3);
const _dir3 = new Float64Array(3);
const _basis9 = new Float64Array(9);
const _tmp3 = new Float64Array(3);
const _tmp6 = new Float64Array(6);

let _lhsA = new Int32Array(0);
let _lhsB = new Int32Array(0);
let _lhsC = new Int32Array(0);

function _ensureInt32(arr, n) {
  return arr.length >= n ? arr : new Int32Array(n);
}

function _shuffleInt32(arr, n, rng) {
  for (let i = 0; i < n; i++) {
    arr[i] = i;
  }

  for (let i = n - 1; i > 0; i--) {
    const j = rng.nextInt(i + 1);
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
}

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

// ============================================================================
// 2. RNG
// ============================================================================
export class RNG {
  constructor(seed) {
    this.state = new Uint32Array(4);
    this.seed(seed === undefined ? 1 : seed);
  }

  seed(seed) {
    let x = (safeNumber(seed, 1) >>> 0) || 1;

    for (let i = 0; i < 4; i++) {
      x = (x + 0x9e3779b9) | 0;
      let z = x >>> 0;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      z = (z ^ (z >>> 16)) >>> 0;
      this.state[i] = z;
    }

    this._normalHas = false;
    this._normalSpare = 0;
    return this;
  }

  nextUint32() {
    const s = this.state;
    let s0 = s[0] >>> 0;
    let s1 = s[1] >>> 0;
    let s2 = s[2] >>> 0;
    let s3 = s[3] >>> 0;

    const t = (s1 << 9) >>> 0;

    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = ((s3 << 11) >>> 0 | (s3 >>> 21)) >>> 0;

    s0 >>>= 0;
    s1 >>>= 0;
    s2 >>>= 0;

    s[0] = s0;
    s[1] = s1;
    s[2] = s2;
    s[3] = s3;

    return s0 >>> 0;
  }

  next() {
    return this.nextUint32() / UINT32_SCALE;
  }

  nextFloat() {
    return this.next();
  }

  nextRange(a, b) {
    return a + (b - a) * this.next();
  }

  nextInt(n) {
    n = n > 0 ? n | 0 : 0;

    if (n <= 1) {
      return 0;
    }

    const max = UINT32_SCALE - (UINT32_SCALE % n);
    let x;

    do {
      x = this.nextUint32();
    } while (x >= max);

    return x % n;
  }

  normal() {
    if (this._normalHas) {
      this._normalHas = false;
      return this._normalSpare;
    }

    let u1;

    do {
      u1 = this.next();
    } while (u1 <= EPS);

    const u2 = this.next();
    const r = Math.sqrt(-2 * Math.log(u1));
    const theta = TAU * u2;

    this._normalSpare = r * Math.sin(theta);
    this._normalHas = true;

    return r * Math.cos(theta);
  }

  reset() {
    this.seed(1);
    return this;
  }
}

function _nextOpen(rng) {
  let u;

  do {
    u = rng.next();
  } while (u <= EPS || u >= 1 - EPS);

  return u;
}

// ============================================================================
// 3. SPECIAL FUNCTIONS
// ============================================================================
const _lanczos = new Float64Array([
  0.99999999999980993,
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7
]);

export function logGamma(x) {
  if (x < 0.5) {
    return Math.log(PI) - Math.log(Math.sin(PI * x)) - logGamma(1 - x);
  }

  x -= 1;

  let a = _lanczos[0];

  for (let i = 1; i < 9; i++) {
    a += _lanczos[i] / (x + i);
  }

  const t = x + 7.5;

  return 0.5 * Math.log(TAU) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

// ============================================================================
// 4. CONTINUOUS / DISCRETE DISTRIBUTIONS
// ============================================================================
export function sampleNormalRNG(rng, mean, stddev) {
  return safeNumber(mean, 0) + safeNumber(stddev, 1) * rng.normal();
}

export function sampleExponentialRNG(rng, lambda) {
  const l = safeNumber(lambda, 1);

  if (l <= 0) {
    return 0;
  }

  return -Math.log(_nextOpen(rng)) / l;
}

export function sampleLogNormalRNG(rng, mu, sigma) {
  return Math.exp(safeNumber(mu, 0) + safeNumber(sigma, 1) * rng.normal());
}

export function sampleGammaRNG(rng, shape, scale) {
  const k = safeNumber(shape, 1);
  const s = safeNumber(scale, 1);

  if (k <= 0 || s <= 0) {
    return 0;
  }

  if (k < 1) {
    const u = rng.next();
    return sampleGammaRNG(rng, k + 1, s) * Math.pow(u, 1 / k);
  }

  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);

  for (;;) {
    const x = rng.normal();
    const v = 1 + c * x;

    if (v <= 0) {
      continue;
    }

    const u = rng.next();
    const x2 = x * x;

    if (u < 1 - 0.0331 * x2 * x2) {
      return d * v * s;
    }

    if (Math.log(u) < 0.5 * x2 + d * (1 - v + Math.log(v))) {
      return d * v * s;
    }
  }
}

export function sampleBetaRNG(rng, alpha, beta) {
  const a = safeNumber(alpha, 1);
  const b = safeNumber(beta, 1);

  if (a <= 0 || b <= 0) {
    return 0;
  }

  const x = sampleGammaRNG(rng, a, 1);
  const y = sampleGammaRNG(rng, b, 1);
  const s = x + y;

  return s > EPS ? x / s : 0;
}

export function sampleChiSquareRNG(rng, k) {
  return sampleGammaRNG(rng, safeNumber(k, 1) * 0.5, 2);
}

export function samplePoissonRNG(rng, lambda) {
  const l = safeNumber(lambda, 1);

  if (l <= 0) {
    return 0;
  }

  if (l < 10) {
    const L = Math.exp(-l);
    let k = 0;
    let p = 1;

    do {
      k++;
      p *= rng.next();
    } while (p > L);

    return k - 1;
  }

  const c = 0.767 - 3.36 / l;
  const beta = PI / Math.sqrt(3 * l);
  const alpha = beta * l;
  const klog = Math.log(c) - l - Math.log(beta);

  for (;;) {
    const u = _nextOpen(rng);
    const x = (alpha - Math.log((1 - u) / u)) / beta;
    const n = Math.floor(x + 0.5);

    if (n < 0) {
      continue;
    }

    const u2 = _nextOpen(rng);
    const y = alpha - beta * x;
    const temp = 1 + Math.exp(y);
    const lu = y + Math.log(u2 / (temp * temp));

    if (lu <= klog + n * Math.log(l) - logGamma(n + 1)) {
      return n;
    }
  }
}

export function sampleBinomialRNG(rng, n, p) {
  const trials = safeNumber(n, 0) | 0;
  const prob = clamp(safeNumber(p, 0.5), 0, 1);

  if (trials <= 0 || prob <= 0) {
    return 0;
  }

  if (prob >= 1) {
    return trials;
  }

  if (trials <= 30) {
    let count = 0;

    for (let i = 0; i < trials; i++) {
      if (rng.next() < prob) {
        count++;
      }
    }

    return count;
  }

  const mean = trials * prob;
  const variance = trials * prob * (1 - prob);
  const sd = Math.sqrt(variance);
  let x = Math.round(mean + sd * rng.normal());

  if (x < 0) {
    x = 0;
  }

  if (x > trials) {
    x = trials;
  }

  return x;
}

// ============================================================================
// 5. ALIAS TABLE / CDF / PDF / HISTOGRAM
// ============================================================================
export class AliasTable {
  constructor(weights, options) {
    options = options || {};
    this.n = weights && weights.length ? weights.length | 0 : 0;
    this.prob = new Float64Array(this.n);
    this.alias = new Int32Array(this.n);
    this.build(weights);
  }

  build(weights) {
    const n = this.n;
    const prob = this.prob;
    const alias = this.alias;

    if (n === 0) {
      return this;
    }

    const small = new Int32Array(n);
    const large = new Int32Array(n);
    let sum = 0;

    for (let i = 0; i < n; i++) {
      const w = safeNumber(weights[i], 0);
      sum += w > 0 ? w : 0;
    }

    if (sum <= EPS) {
      for (let i = 0; i < n; i++) {
        prob[i] = 1;
        alias[i] = 0;
      }

      return this;
    }

    const scaled = n / sum;
    let ns = 0;
    let nl = 0;

    for (let i = 0; i < n; i++) {
      const p = safeNumber(weights[i], 0) * scaled;
      prob[i] = p;

      if (p < 1) {
        small[ns++] = i;
      } else {
        large[nl++] = i;
      }
    }

    while (ns > 0 && nl > 0) {
      const l = small[--ns];
      const g = large[--nl];

      alias[l] = g;
      prob[g] -= 1 - prob[l];

      if (prob[g] < 1) {
        small[ns++] = g;
      } else {
        large[nl++] = g;
      }
    }

    while (nl > 0) {
      const g = large[--nl];
      prob[g] = 1;
      alias[g] = 0;
    }

    while (ns > 0) {
      const l = small[--ns];
      prob[l] = 1;
      alias[l] = 0;
    }

    return this;
  }

  sample(rng) {
    if (this.n === 0) {
      return 0;
    }

    const i = rng.nextInt(this.n);
    const p = this.prob[i];

    if (p >= 1) {
      return i;
    }

    if (p <= 0) {
      return this.alias[i];
    }

    return rng.next() < p ? i : this.alias[i];
  }

  sampleInto(out, count, rng) {
    count = count === undefined ? out.length : count | 0;

    for (let i = 0; i < count; i++) {
      out[i] = this.sample(rng);
    }

    return out;
  }
}

export class DiscreteCDF {
  constructor(values, weights) {
    this.values = values instanceof Float64Array ? values : Float64Array.from(values || []);
    this.cumulative = new Float64Array(this.values.length);
    this.total = 0;
    this.build(weights);
  }

  build(weights) {
    const n = this.values.length;
    const cum = this.cumulative;
    let sum = 0;

    for (let i = 0; i < n; i++) {
      const w = safeNumber(weights && weights[i], 0);
      sum += w > 0 ? w : 0;
      cum[i] = sum;
    }

    this.total = sum;
    return this;
  }

  sample(rng) {
    const n = this.values.length;

    if (n === 0 || this.total <= EPS) {
      return n > 0 ? this.values[0] : 0;
    }

    const u = rng.next() * this.total;
    let lo = 0;
    let hi = n - 1;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;

      if (this.cumulative[mid] < u) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    return this.values[lo];
  }

  sampleInto(out, count, rng) {
    count = count === undefined ? out.length : count | 0;

    for (let i = 0; i < count; i++) {
      out[i] = this.sample(rng);
    }

    return out;
  }
}

export class PiecewiseConstantPDF {
  constructor(edges, densities) {
    const n = densities && densities.length ? densities.length | 0 : 0;
    this.edges = Float64Array.from(edges || []);
    this.areas = new Float64Array(n);
    this.cdf = new Float64Array(n);
    this.total = 0;
    this.build(densities);
  }

  build(densities) {
    const n = this.areas.length;
    let sum = 0;

    for (let i = 0; i < n; i++) {
      const e0 = safeNumber(this.edges[i], 0);
      const e1 = safeNumber(this.edges[i + 1], e0);
      const d = safeNumber(densities && densities[i], 0);
      const a = (e1 - e0) * (d > 0 ? d : 0);

      this.areas[i] = a > 0 ? a : 0;
      sum += this.areas[i];
      this.cdf[i] = sum;
    }

    this.total = sum;
    return this;
  }

  sample(rng) {
    const n = this.areas.length;

    if (n === 0) {
      return 0;
    }

    if (this.total <= EPS) {
      const a = safeNumber(this.edges[0], 0);
      const b = safeNumber(this.edges[n], a);
      return a + (b - a) * rng.next();
    }

    const u = rng.next() * this.total;
    let lo = 0;
    let hi = n - 1;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;

      if (this.cdf[mid] < u) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    const i = lo;
    const prev = i > 0 ? this.cdf[i - 1] : 0;
    const area = this.areas[i];
    const e0 = safeNumber(this.edges[i], 0);
    const e1 = safeNumber(this.edges[i + 1], e0);

    if (area <= EPS) {
      return e0;
    }

    return e0 + ((u - prev) / area) * (e1 - e0);
  }

  sampleInto(out, count, rng) {
    count = count === undefined ? out.length : count | 0;

    for (let i = 0; i < count; i++) {
      out[i] = this.sample(rng);
    }

    return out;
  }
}

export class Histogram1D {
  constructor(min, max, bins) {
    this.min = safeNumber(min, 0);
    this.max = safeNumber(max, 1);
    this.bins = Math.max(1, safeNumber(bins, 256) | 0);
    this.counts = new Float64Array(this.bins);
    this.cdf = new Float64Array(this.bins);
    this.total = 0;
    this.built = false;
  }

  add(x, weight) {
    const w = safeNumber(weight, 1);

    if (w <= 0) {
      return this;
    }

    const span = Math.max(EPS, this.max - this.min);
    const t = clamp((safeNumber(x, this.min) - this.min) / span, 0, 1);
    let idx = (t * this.bins) | 0;

    if (idx >= this.bins) {
      idx = this.bins - 1;
    }

    this.counts[idx] += w;
    this.total += w;
    this.built = false;
    return this;
  }

  build() {
    const n = this.bins;
    let sum = 0;

    for (let i = 0; i < n; i++) {
      sum += this.counts[i];
      this.cdf[i] = this.total > EPS ? sum / this.total : (i + 1) / n;
    }

    this.built = true;
    return this;
  }

  quantile(q) {
    if (!this.built) {
      this.build();
    }

    const qq = clamp(safeNumber(q, 0), 0, 1);
    const n = this.bins;

    if (n === 0) {
      return this.min;
    }

    let lo = 0;
    let hi = n - 1;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;

      if (this.cdf[mid] < qq) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    const span = Math.max(EPS, this.max - this.min);
    return this.min + ((lo + 0.5) / n) * span;
  }

  sample(rng) {
    return this.quantile(rng.next());
  }

  sampleInto(out, count, rng) {
    count = count === undefined ? out.length : count | 0;

    for (let i = 0; i < count; i++) {
      out[i] = this.sample(rng);
    }

    return out;
  }
}

// ============================================================================
// 6. LOW-DISCREPANCY SEQUENCES
// ============================================================================
function bitReverse32(x) {
  x = x >>> 0;
  x = ((x & 0x55555555) << 1) | ((x >>> 1) & 0x55555555);
  x = ((x & 0x33333333) << 2) | ((x >>> 2) & 0x33333333);
  x = ((x & 0x0f0f0f0f) << 4) | ((x >>> 4) & 0x0f0f0f0f);
  x = ((x & 0x00ff00ff) << 8) | ((x >>> 8) & 0x00ff00ff);
  return ((x << 16) | (x >>> 16)) >>> 0;
}

function radicalInverseBase2(i) {
  return bitReverse32((i >>> 0) + 1) / UINT32_SCALE;
}

function radicalInverseBase(i, base) {
  let n = (i >>> 0) + 1;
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

function dimensionShift(seed, dimension) {
  let h = Math.imul(seed | 0, 0x27d4eb2d) ^ Math.imul(dimension | 0, 0x165667b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return (h >>> 0) / UINT32_SCALE;
}

function rotate01(x, shift) {
  x = safeNumber(x, 0) + safeNumber(shift, 0);
  x = x % 1;

  if (x < 0) {
    x += 1;
  }

  return x;
}

export function vanDerCorput(i, base, seed) {
  const b = base > 1 ? base | 0 : 2;
  let v = b === 2 ? radicalInverseBase2(i) : radicalInverseBase(i, b);

  if (seed) {
    v = rotate01(v, dimensionShift(seed, 0));
  }

  return v;
}

export function halton2DInto(out2, i, seed) {
  let x = radicalInverseBase(i, 2);
  let y = radicalInverseBase(i, 3);

  if (seed) {
    x = rotate01(x, dimensionShift(seed, 0));
    y = rotate01(y, dimensionShift(seed, 1));
  }

  out2[0] = x;
  out2[1] = y;
  return out2;
}

export function halton3DInto(out3, i, seed) {
  let x = radicalInverseBase(i, 2);
  let y = radicalInverseBase(i, 3);
  let z = radicalInverseBase(i, 5);

  if (seed) {
    x = rotate01(x, dimensionShift(seed, 0));
    y = rotate01(y, dimensionShift(seed, 1));
    z = rotate01(z, dimensionShift(seed, 2));
  }

  out3[0] = x;
  out3[1] = y;
  out3[2] = z;
  return out3;
}

export function hammersley2DInto(out2, i, n, seed) {
  i = i >>> 0;
  n = n > 0 ? n >>> 0 : 1;

  let x = i / n;
  let y = radicalInverseBase2(i);

  if (seed) {
    x = rotate01(x, dimensionShift(seed, 0));
    y = rotate01(y, dimensionShift(seed, 1));
  }

  out2[0] = x;
  out2[1] = y;
  return out2;
}

export function hammersley3DInto(out3, i, n, seed) {
  i = i >>> 0;
  n = n > 0 ? n >>> 0 : 1;

  let x = i / n;
  let y = radicalInverseBase2(i);
  let z = radicalInverseBase(i, 3);

  if (seed) {
    x = rotate01(x, dimensionShift(seed, 0));
    y = rotate01(y, dimensionShift(seed, 1));
    z = rotate01(z, dimensionShift(seed, 2));
  }

  out3[0] = x;
  out3[1] = y;
  out3[2] = z;
  return out3;
}

export function sobol2DInto(out2, i, seed) {
  const n = (i >>> 0) + 1;
  const gray = n ^ (n >>> 1);

  let x = bitReverse32(n) / UINT32_SCALE;
  let y = bitReverse32(gray) / UINT32_SCALE;

  if (seed) {
    x = rotate01(x, dimensionShift(seed, 0));
    y = rotate01(y, dimensionShift(seed, 1));
  }

  out2[0] = x;
  out2[1] = y;
  return out2;
}

export function fillHalton2D(out, count, seed, bounds) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);

  for (let i = 0; i < count; i++) {
    halton2DInto(_seq2, i, seed);
    out[i * 2] = b.minX + _seq2[0] * spanX;
    out[i * 2 + 1] = b.minY + _seq2[1] * spanY;
  }

  return out;
}

export function fillHalton3D(out, count, seed, bounds) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);

  for (let i = 0; i < count; i++) {
    halton3DInto(_seq3, i, seed);
    out[i * 3] = b.minX + _seq3[0] * spanX;
    out[i * 3 + 1] = b.minY + _seq3[1] * spanY;
    out[i * 3 + 2] = b.minZ + _seq3[2] * spanZ;
  }

  return out;
}

export function fillHammersley2D(out, count, seed, bounds) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);

  for (let i = 0; i < count; i++) {
    hammersley2DInto(_seq2, i, count, seed);
    out[i * 2] = b.minX + _seq2[0] * spanX;
    out[i * 2 + 1] = b.minY + _seq2[1] * spanY;
  }

  return out;
}

export function fillHammersley3D(out, count, seed, bounds) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);

  for (let i = 0; i < count; i++) {
    hammersley3DInto(_seq3, i, count, seed);
    out[i * 3] = b.minX + _seq3[0] * spanX;
    out[i * 3 + 1] = b.minY + _seq3[1] * spanY;
    out[i * 3 + 2] = b.minZ + _seq3[2] * spanZ;
  }

  return out;
}

export function fillSobol2D(out, count, seed, bounds) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);

  for (let i = 0; i < count; i++) {
    sobol2DInto(_seq2, i, seed);
    out[i * 2] = b.minX + _seq2[0] * spanX;
    out[i * 2 + 1] = b.minY + _seq2[1] * spanY;
  }

  return out;
}

export function fillLatinHypercube2D(out, count, seed, bounds, jitter) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const j = clamp(safeNumber(jitter, 1), 0, 1);
  const rng = new RNG(seed);

  _lhsA = _ensureInt32(_lhsA, count);
  _lhsB = _ensureInt32(_lhsB, count);

  _shuffleInt32(_lhsA, count, rng);
  _shuffleInt32(_lhsB, count, rng);

  const inv = 1 / (count > 0 ? count : 1);

  for (let i = 0; i < count; i++) {
    const ux = (_lhsA[i] + (j > 0 ? rng.next() : 0.5)) * inv;
    const uy = (_lhsB[i] + (j > 0 ? rng.next() : 0.5)) * inv;
    out[i * 2] = b.minX + ux * spanX;
    out[i * 2 + 1] = b.minY + uy * spanY;
  }

  return out;
}

export function fillLatinHypercube3D(out, count, seed, bounds, jitter) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const j = clamp(safeNumber(jitter, 1), 0, 1);
  const rng = new RNG(seed);

  _lhsA = _ensureInt32(_lhsA, count);
  _lhsB = _ensureInt32(_lhsB, count);
  _lhsC = _ensureInt32(_lhsC, count);

  _shuffleInt32(_lhsA, count, rng);
  _shuffleInt32(_lhsB, count, rng);
  _shuffleInt32(_lhsC, count, rng);

  const inv = 1 / (count > 0 ? count : 1);

  for (let i = 0; i < count; i++) {
    const ux = (_lhsA[i] + (j > 0 ? rng.next() : 0.5)) * inv;
    const uy = (_lhsB[i] + (j > 0 ? rng.next() : 0.5)) * inv;
    const uz = (_lhsC[i] + (j > 0 ? rng.next() : 0.5)) * inv;
    out[i * 3] = b.minX + ux * spanX;
    out[i * 3 + 1] = b.minY + uy * spanY;
    out[i * 3 + 2] = b.minZ + uz * spanZ;
  }

  return out;
}

export function fillStratified2D(out, count, seed, bounds, jitter) {
  count = count === undefined ? (out.length / 2) | 0 : count | 0;
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const j = clamp(safeNumber(jitter, 1), 0, 1);
  const rng = new RNG(seed);
  const nx = Math.max(1, Math.ceil(Math.sqrt(count)));
  const ny = Math.max(1, Math.ceil(count / nx));
  const invX = 1 / nx;
  const invY = 1 / ny;

  for (let i = 0; i < count; i++) {
    const ix = i % nx;
    const iy = (i / nx) | 0;
    const ux = (ix + (1 - j) * 0.5 + j * rng.next()) * invX;
    const uy = (iy + (1 - j) * 0.5 + j * rng.next()) * invY;
    out[i * 2] = b.minX + ux * spanX;
    out[i * 2 + 1] = b.minY + uy * spanY;
  }

  return out;
}

export function fillStratified3D(out, count, seed, bounds, jitter) {
  count = count === undefined ? (out.length / 3) | 0 : count | 0;
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const j = clamp(safeNumber(jitter, 1), 0, 1);
  const rng = new RNG(seed);
  const n = Math.max(1, Math.ceil(Math.cbrt(count)));
  const inv = 1 / n;

  for (let i = 0; i < count; i++) {
    const ix = i % n;
    const iy = ((i / n) | 0) % n;
    const iz = ((i / (n * n)) | 0) % n;
    const ux = (ix + (1 - j) * 0.5 + j * rng.next()) * inv;
    const uy = (iy + (1 - j) * 0.5 + j * rng.next()) * inv;
    const uz = (iz + (1 - j) * 0.5 + j * rng.next()) * inv;
    out[i * 3] = b.minX + ux * spanX;
    out[i * 3 + 1] = b.minY + uy * spanY;
    out[i * 3 + 2] = b.minZ + uz * spanZ;
  }

  return out;
}

function _hasBlue(name) {
  return blueNoise && typeof blueNoise[name] === "function";
}

export function fillBridson2D(out, count, seed, options) {
  options = options || {};
  count = count === undefined ? (out.length / 2) | 0 : count | 0;

  if (_hasBlue("generateBridson2D")) {
    const flat = blueNoise.generateBridson2D(count, {
      out: out,
      bounds: options.bounds,
      radius: options.radius,
      k: options.k,
      seed: seed
    });

    if (flat !== out && flat.length <= out.length) {
      out.set(flat);
    }

    return out;
  }

  return fillHalton2D(out, count, seed, options.bounds);
}

export function fillBridson3D(out, count, seed, options) {
  options = options || {};
  count = count === undefined ? (out.length / 3) | 0 : count | 0;

  if (_hasBlue("generateBridson3D")) {
    const flat = blueNoise.generateBridson3D(count, {
      out: out,
      bounds: options.bounds,
      radius: options.radius,
      k: options.k,
      seed: seed
    });

    if (flat !== out && flat.length <= out.length) {
      out.set(flat);
    }

    return out;
  }

  return fillHalton3D(out, count, seed, options.bounds);
}

export function fillMitchell2D(out, count, seed, options) {
  options = options || {};
  count = count === undefined ? (out.length / 2) | 0 : count | 0;

  if (_hasBlue("generateMitchell2D")) {
    const flat = blueNoise.generateMitchell2D(count, {
      out: out,
      bounds: options.bounds,
      candidates: options.candidates,
      seed: seed
    });

    if (flat !== out && flat.length <= out.length) {
      out.set(flat);
    }

    return out;
  }

  return fillLatinHypercube2D(out, count, seed, options.bounds, 1);
}

export function fillMitchell3D(out, count, seed, options) {
  options = options || {};
  count = count === undefined ? (out.length / 3) | 0 : count | 0;

  if (_hasBlue("generateMitchell3D")) {
    const flat = blueNoise.generateMitchell3D(count, {
      out: out,
      bounds: options.bounds,
      candidates: options.candidates,
      seed: seed
    });

    if (flat !== out && flat.length <= out.length) {
      out.set(flat);
    }

    return out;
  }

  return fillLatinHypercube3D(out, count, seed, options.bounds, 1);
}

// ============================================================================
// 7. SOA HELPERS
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

export function createSamplingVec2SOA(count, options) {
  options = options || {};
  return _tryCreateVec2SOA(count > 0 ? count | 0 : 0, options.ArrayType || getArrayType());
}

export function createSamplingVec3SOA(count, options) {
  options = options || {};
  return _tryCreateVec3SOA(count > 0 ? count | 0 : 0, options.ArrayType || getArrayType());
}

function _fillHalton2DSOA(soa, count, seed, bounds) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0; i < count; i++) {
    halton2DInto(_seq2, i, seed);
    x[i] = b.minX + _seq2[0] * spanX;
    y[i] = b.minY + _seq2[1] * spanY;

    if (z) {
      z[i] = 0;
    }
  }

  return soa;
}

function _fillHalton3DSOA(soa, count, seed, bounds) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0; i < count; i++) {
    halton3DInto(_seq3, i, seed);
    x[i] = b.minX + _seq3[0] * spanX;
    y[i] = b.minY + _seq3[1] * spanY;
    z[i] = b.minZ + _seq3[2] * spanZ;
  }

  return soa;
}

function _fillHammersley2DSOA(soa, count, seed, bounds) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0; i < count; i++) {
    hammersley2DInto(_seq2, i, count, seed);
    x[i] = b.minX + _seq2[0] * spanX;
    y[i] = b.minY + _seq2[1] * spanY;

    if (z) {
      z[i] = 0;
    }
  }

  return soa;
}

function _fillHammersley3DSOA(soa, count, seed, bounds) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0; i < count; i++) {
    hammersley3DInto(_seq3, i, count, seed);
    x[i] = b.minX + _seq3[0] * spanX;
    y[i] = b.minY + _seq3[1] * spanY;
    z[i] = b.minZ + _seq3[2] * spanZ;
  }

  return soa;
}

function _fillLatinHypercube2DSOA(soa, count, seed, bounds, jitter) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const j = clamp(safeNumber(jitter, 1), 0, 1);
  const rng = new RNG(seed);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  _lhsA = _ensureInt32(_lhsA, count);
  _lhsB = _ensureInt32(_lhsB, count);

  _shuffleInt32(_lhsA, count, rng);
  _shuffleInt32(_lhsB, count, rng);

  const inv = 1 / (count > 0 ? count : 1);

  for (let i = 0; i < count; i++) {
    x[i] = b.minX + ((_lhsA[i] + (j > 0 ? rng.next() : 0.5)) * inv) * spanX;
    y[i] = b.minY + ((_lhsB[i] + (j > 0 ? rng.next() : 0.5)) * inv) * spanY;

    if (z) {
      z[i] = 0;
    }
  }

  return soa;
}

function _fillLatinHypercube3DSOA(soa, count, seed, bounds, jitter) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const j = clamp(safeNumber(jitter, 1), 0, 1);
  const rng = new RNG(seed);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  _lhsA = _ensureInt32(_lhsA, count);
  _lhsB = _ensureInt32(_lhsB, count);
  _lhsC = _ensureInt32(_lhsC, count);

  _shuffleInt32(_lhsA, count, rng);
  _shuffleInt32(_lhsB, count, rng);
  _shuffleInt32(_lhsC, count, rng);

  const inv = 1 / (count > 0 ? count : 1);

  for (let i = 0; i < count; i++) {
    x[i] = b.minX + ((_lhsA[i] + (j > 0 ? rng.next() : 0.5)) * inv) * spanX;
    y[i] = b.minY + ((_lhsB[i] + (j > 0 ? rng.next() : 0.5)) * inv) * spanY;
    z[i] = b.minZ + ((_lhsC[i] + (j > 0 ? rng.next() : 0.5)) * inv) * spanZ;
  }

  return soa;
}

function _fillStratified2DSOA(soa, count, seed, bounds, jitter) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds2({ bounds: bounds }, [0, 0, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const j = clamp(safeNumber(jitter, 1), 0, 1);
  const rng = new RNG(seed);
  const nx = Math.max(1, Math.ceil(Math.sqrt(count)));
  const ny = Math.max(1, Math.ceil(count / nx));
  const invX = 1 / nx;
  const invY = 1 / ny;
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0; i < count; i++) {
    const ix = i % nx;
    const iy = (i / nx) | 0;
    x[i] = b.minX + ((ix + (1 - j) * 0.5 + j * rng.next()) * invX) * spanX;
    y[i] = b.minY + ((iy + (1 - j) * 0.5 + j * rng.next()) * invY) * spanY;

    if (z) {
      z[i] = 0;
    }
  }

  return soa;
}

function _fillStratified3DSOA(soa, count, seed, bounds, jitter) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const j = clamp(safeNumber(jitter, 1), 0, 1);
  const rng = new RNG(seed);
  const n = Math.max(1, Math.ceil(Math.cbrt(count)));
  const inv = 1 / n;
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0; i < count; i++) {
    const ix = i % n;
    const iy = ((i / n) | 0) % n;
    const iz = ((i / (n * n)) | 0) % n;
    x[i] = b.minX + ((ix + (1 - j) * 0.5 + j * rng.next()) * inv) * spanX;
    y[i] = b.minY + ((iy + (1 - j) * 0.5 + j * rng.next()) * inv) * spanY;
    z[i] = b.minZ + ((iz + (1 - j) * 0.5 + j * rng.next()) * inv) * spanZ;
  }

  return soa;
}

// ============================================================================
// 8. GEOMETRY SAMPLING PRIMITIVES
// ============================================================================
export function sampleDiskInto(out, off, rng, radius) {
  const u = Math.sqrt(rng.next());
  const phi = TAU * rng.next();
  const r = safeNumber(radius, 1);
  out[off] = r * u * Math.cos(phi);
  out[off + 1] = r * u * Math.sin(phi);
  return out;
}

export function sampleSphereInto(out, off, rng, radius) {
  const z = 1 - 2 * rng.next();
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const phi = TAU * rng.next();
  const rad = safeNumber(radius, 1);
  out[off] = rad * r * Math.cos(phi);
  out[off + 1] = rad * r * Math.sin(phi);
  out[off + 2] = rad * z;
  return out;
}

export function sampleHemisphereInto(out, off, rng, radius, sign) {
  const s = sign < 0 ? -1 : 1;
  const z = s * rng.next();
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const phi = TAU * rng.next();
  const rad = safeNumber(radius, 1);
  out[off] = rad * r * Math.cos(phi);
  out[off + 1] = rad * r * Math.sin(phi);
  out[off + 2] = rad * z;
  return out;
}

export function sampleCosineHemisphereInto(out, off, rng, sign) {
  const s = sign < 0 ? -1 : 1;
  const z = s * Math.sqrt(rng.next());
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const phi = TAU * rng.next();
  out[off] = r * Math.cos(phi);
  out[off + 1] = r * Math.sin(phi);
  out[off + 2] = z;
  return out;
}

export function basisFromNormalInto(out9, nx, ny, nz) {
  let len = Math.sqrt(nx * nx + ny * ny + nz * nz);

  if (len < EPS) {
    nx = 0;
    ny = 0;
    nz = 1;
    len = 1;
  }

  const inv = 1 / len;
  nx *= inv;
  ny *= inv;
  nz *= inv;

  let ux = 0;
  let uy = 0;
  let uz = 1;

  if (Math.abs(nz) > 0.999) {
    ux = 1;
    uy = 0;
    uz = 0;
  }

  let tx = ny * uz - nz * uy;
  let ty = nz * ux - nx * uz;
  let tz = nx * uy - ny * ux;
  let tl = Math.sqrt(tx * tx + ty * ty + tz * tz);

  if (tl < EPS) {
    tx = 1;
    ty = 0;
    tz = 0;
    tl = 1;
  }

  const tinv = 1 / tl;
  tx *= tinv;
  ty *= tinv;
  tz *= tinv;

  const bx = ny * tz - nz * ty;
  const by = nz * tx - nx * tz;
  const bz = nx * ty - ny * tx;

  out9[0] = tx;
  out9[1] = ty;
  out9[2] = tz;
  out9[3] = bx;
  out9[4] = by;
  out9[5] = bz;
  out9[6] = nx;
  out9[7] = ny;
  out9[8] = nz;

  return out9;
}

export function transformDirByBasisInto(out, off, dx, dy, dz, basis9) {
  out[off] = basis9[0] * dx + basis9[3] * dy + basis9[6] * dz;
  out[off + 1] = basis9[1] * dx + basis9[4] * dy + basis9[7] * dz;
  out[off + 2] = basis9[2] * dx + basis9[5] * dy + basis9[8] * dz;
  return out;
}

export function sampleTriangleInto(out, off, ax, ay, az, bx, by, bz, cx, cy, cz, u1, u2) {
  const s1 = Math.sqrt(u1);
  const s2 = u2;
  const w0 = 1 - s1;
  const w1 = s1 * (1 - s2);
  const w2 = s1 * s2;
  out[off] = w0 * ax + w1 * bx + w2 * cx;
  out[off + 1] = w0 * ay + w1 * by + w2 * cy;
  out[off + 2] = w0 * az + w1 * bz + w2 * cz;
  return out;
}

export function fillUniformSphereSOA(soa, count, radius, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const rad = safeNumber(radius, 1);

  for (let i = 0; i < count; i++) {
    const zz = 1 - 2 * rng.next();
    const r = Math.sqrt(Math.max(0, 1 - zz * zz));
    const phi = TAU * rng.next();
    x[i] = rad * r * Math.cos(phi);
    y[i] = rad * r * Math.sin(phi);
    z[i] = rad * zz;
  }

  return soa;
}

export function fillCosineHemisphereSOA(soa, count, sign, nx, ny, nz, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const s = sign < 0 ? -1 : 1;
  const hasNormal = nx !== undefined && ny !== undefined && nz !== undefined;

  if (hasNormal) {
    basisFromNormalInto(_basis9, nx, ny, nz);
  }

  for (let i = 0; i < count; i++) {
    const zz = s * Math.sqrt(rng.next());
    const r = Math.sqrt(Math.max(0, 1 - zz * zz));
    const phi = TAU * rng.next();
    const dx = r * Math.cos(phi);
    const dy = r * Math.sin(phi);

    if (hasNormal) {
      transformDirByBasisInto(_tmp3, 0, dx, dy, zz, _basis9);
      x[i] = _tmp3[0];
      y[i] = _tmp3[1];
      z[i] = _tmp3[2];
    } else {
      x[i] = dx;
      y[i] = dy;
      z[i] = zz;
    }
  }

  return soa;
}

export function fillTriangleSOA(soa, count, a, b, c, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const ax = a[0], ay = a[1], az = a[2];
  const bx = b[0], by = b[1], bz = b[2];
  const cx = c[0], cy = c[1], cz = c[2];

  for (let i = 0; i < count; i++) {
    const u1 = rng.next();
    const u2 = rng.next();
    const s1 = Math.sqrt(u1);
    const s2 = u2;
    const w0 = 1 - s1;
    const w1 = s1 * (1 - s2);
    const w2 = s1 * s2;
    x[i] = w0 * ax + w1 * bx + w2 * cx;
    y[i] = w0 * ay + w1 * by + w2 * cy;
    z[i] = w0 * az + w1 * bz + w2 * cz;
  }

  return soa;
}

export function fillBoxSOA(soa, count, bounds, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const b = _bounds3({ bounds: bounds }, [0, 0, 0, 1, 1, 1]);
  const spanX = Math.max(EPS, b.maxX - b.minX);
  const spanY = Math.max(EPS, b.maxY - b.minY);
  const spanZ = Math.max(EPS, b.maxZ - b.minZ);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0; i < count; i++) {
    x[i] = b.minX + rng.next() * spanX;
    y[i] = b.minY + rng.next() * spanY;
    z[i] = b.minZ + rng.next() * spanZ;
  }

  return soa;
}

export function fillBallSOA(soa, count, radius, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const rad = safeNumber(radius, 1);

  for (let i = 0; i < count; i++) {
    const zz = 1 - 2 * rng.next();
    const r = Math.sqrt(Math.max(0, 1 - zz * zz));
    const phi = TAU * rng.next();
    const rr = rad * Math.cbrt(rng.next());
    x[i] = rr * r * Math.cos(phi);
    y[i] = rr * r * Math.sin(phi);
    z[i] = rr * zz;
  }

  return soa;
}

export function fillCylinderSOA(soa, count, radius, height, caps, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const r = Math.max(EPS, safeNumber(radius, 1));
  const h = Math.max(EPS, safeNumber(height, 1));
  const sideArea = TAU * r * h;
  const capArea = PI * r * r;
  const total = caps ? sideArea + 2 * capArea : sideArea;

  for (let i = 0; i < count; i++) {
    const pick = rng.next() * total;

    if (caps && pick < capArea) {
      const u = Math.sqrt(rng.next());
      const phi = TAU * rng.next();
      x[i] = r * u * Math.cos(phi);
      y[i] = r * u * Math.sin(phi);
      z[i] = 0;
    } else if (caps && pick < capArea + capArea) {
      const u = Math.sqrt(rng.next());
      const phi = TAU * rng.next();
      x[i] = r * u * Math.cos(phi);
      y[i] = r * u * Math.sin(phi);
      z[i] = h;
    } else {
      const phi = TAU * rng.next();
      x[i] = r * Math.cos(phi);
      y[i] = r * Math.sin(phi);
      z[i] = rng.next() * h;
    }
  }

  return soa;
}

export function fillConeSOA(soa, count, radius, height, lateralOnly, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const r = Math.max(EPS, safeNumber(radius, 1));
  const h = Math.max(EPS, safeNumber(height, 1));
  const slant = Math.sqrt(r * r + h * h);
  const lateralArea = PI * r * slant;
  const baseArea = PI * r * r;
  const total = lateralOnly ? lateralArea : lateralArea + baseArea;

  for (let i = 0; i < count; i++) {
    const pick = rng.next() * total;

    if (!lateralOnly && pick >= lateralArea) {
      const u = Math.sqrt(rng.next());
      const phi = TAU * rng.next();
      x[i] = r * u * Math.cos(phi);
      y[i] = r * u * Math.sin(phi);
      z[i] = h;
    } else {
      const t = Math.sqrt(rng.next());
      const phi = TAU * rng.next();
      x[i] = r * t * Math.cos(phi);
      y[i] = r * t * Math.sin(phi);
      z[i] = h * t;
    }
  }

  return soa;
}

export function fillTorusSOA(soa, count, majorRadius, minorRadius, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const R = Math.max(EPS, safeNumber(majorRadius, 1));
  const r = Math.max(EPS, safeNumber(minorRadius, 0.25));
  const maxProb = R + r;

  for (let i = 0; i < count; i++) {
    let v = 0;

    for (;;) {
      v = TAU * rng.next();
      const prob = (R + r * Math.cos(v)) / maxProb;

      if (rng.next() < prob) {
        break;
      }
    }

    const u = TAU * rng.next();
    const rr = R + r * Math.cos(v);
    x[i] = rr * Math.cos(u);
    y[i] = rr * Math.sin(u);
    z[i] = r * Math.sin(v);
  }

  return soa;
}

// ============================================================================
// 9. MATERIAL IMPORTANCE SAMPLING
// ============================================================================
export function sampleGGXInto(out, off, rng, alpha) {
  const a = Math.max(EPS, safeNumber(alpha, 0.25));
  const a2 = a * a;
  const u1 = rng.next();
  const u2 = rng.next();
  const cos2 = (1 - u1) / (1 + (a2 - 1) * u1);
  const cos = Math.sqrt(Math.max(0, cos2));
  const sin = Math.sqrt(Math.max(0, 1 - cos2));
  const phi = TAU * u2;
  out[off] = sin * Math.cos(phi);
  out[off + 1] = sin * Math.sin(phi);
  out[off + 2] = cos;
  return out;
}

export function sampleBeckmannInto(out, off, rng, alpha) {
  const a = Math.max(EPS, safeNumber(alpha, 0.25));
  const u = _nextOpen(rng);
  const tan2 = -a * a * Math.log(1 - u);
  const cos = 1 / Math.sqrt(1 + tan2);
  const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
  const phi = TAU * rng.next();
  out[off] = sin * Math.cos(phi);
  out[off + 1] = sin * Math.sin(phi);
  out[off + 2] = cos;
  return out;
}

export function sampleAnisotropicGGXInto(out, off, rng, alphaX, alphaY) {
  const ax = Math.max(EPS, safeNumber(alphaX, 0.25));
  const ay = Math.max(EPS, safeNumber(alphaY, 0.25));
  sampleGGXInto(_dir3, 0, rng, 1);
  _dir3[0] *= ax;
  _dir3[1] *= ay;
  const len = Math.sqrt(_dir3[0] * _dir3[0] + _dir3[1] * _dir3[1] + _dir3[2] * _dir3[2]);
  const inv = len > EPS ? 1 / len : 1;
  out[off] = _dir3[0] * inv;
  out[off + 1] = _dir3[1] * inv;
  out[off + 2] = _dir3[2] * inv;
  return out;
}

export function sampleVonMisesFisherInto(out, off, rng, kappa, ax, ay, az) {
  const k = safeNumber(kappa, 0);
  let len = Math.sqrt(ax * ax + ay * ay + az * az);

  if (len < EPS) {
    ax = 0;
    ay = 0;
    az = 1;
    len = 1;
  }

  const inv = 1 / len;
  ax *= inv;
  ay *= inv;
  az *= inv;

  if (k < 1e-6) {
    sampleSphereInto(_dir3, 0, rng, 1);
    out[off] = _dir3[0];
    out[off + 1] = _dir3[1];
    out[off + 2] = _dir3[2];
    return out;
  }

  basisFromNormalInto(_basis9, ax, ay, az);

  if (k < 8) {
    let cos = 0;

    for (;;) {
      cos = 1 - 2 * rng.next();
      const accept = Math.exp(k * (cos - 1));

      if (rng.next() < accept) {
        break;
      }
    }

    const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    const phi = TAU * rng.next();
    const dx = sin * Math.cos(phi);
    const dy = sin * Math.sin(phi);
    transformDirByBasisInto(out, off, dx, dy, cos, _basis9);
    return out;
  }

  const sigma = 1 / Math.sqrt(k);
  const dx = sigma * rng.normal();
  const dy = sigma * rng.normal();
  const dz = 1;
  transformDirByBasisInto(_dir3, 0, dx, dy, dz, _basis9);
  const l2 = _dir3[0] * _dir3[0] + _dir3[1] * _dir3[1] + _dir3[2] * _dir3[2];
  const ninv = l2 > EPS ? 1 / Math.sqrt(l2) : 1;
  out[off] = _dir3[0] * ninv;
  out[off + 1] = _dir3[1] * ninv;
  out[off + 2] = _dir3[2] * ninv;
  return out;
}

export function fillGGXSOA(soa, count, alpha, nx, ny, nz, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const hasNormal = nx !== undefined && ny !== undefined && nz !== undefined;

  if (hasNormal) {
    basisFromNormalInto(_basis9, nx, ny, nz);
  }

  for (let i = 0; i < count; i++) {
    sampleGGXInto(_dir3, 0, rng, alpha);

    if (hasNormal) {
      transformDirByBasisInto(_tmp3, 0, _dir3[0], _dir3[1], _dir3[2], _basis9);
      x[i] = _tmp3[0];
      y[i] = _tmp3[1];
      z[i] = _tmp3[2];
    } else {
      x[i] = _dir3[0];
      y[i] = _dir3[1];
      z[i] = _dir3[2];
    }
  }

  return soa;
}

export function fillBeckmannSOA(soa, count, alpha, nx, ny, nz, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const hasNormal = nx !== undefined && ny !== undefined && nz !== undefined;

  if (hasNormal) {
    basisFromNormalInto(_basis9, nx, ny, nz);
  }

  for (let i = 0; i < count; i++) {
    sampleBeckmannInto(_dir3, 0, rng, alpha);

    if (hasNormal) {
      transformDirByBasisInto(_tmp3, 0, _dir3[0], _dir3[1], _dir3[2], _basis9);
      x[i] = _tmp3[0];
      y[i] = _tmp3[1];
      z[i] = _tmp3[2];
    } else {
      x[i] = _dir3[0];
      y[i] = _dir3[1];
      z[i] = _dir3[2];
    }
  }

  return soa;
}

export function fillVonMisesFisherSOA(soa, count, kappa, ax, ay, az, rng) {
  count = count === undefined ? soa.count : Math.min(count | 0, soa.count);
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0; i < count; i++) {
    sampleVonMisesFisherInto(_dir3, 0, rng, kappa, ax, ay, az);
    x[i] = _dir3[0];
    y[i] = _dir3[1];
    z[i] = _dir3[2];
  }

  return soa;
}

// ============================================================================
// 10. MULTIPLE IMPORTANCE SAMPLING
// ============================================================================
export function balanceHeuristicInto(outWeights, pdfs, count) {
  count = count === undefined ? outWeights.length : count | 0;
  let sum = 0;

  for (let i = 0; i < count; i++) {
    const p = safeNumber(pdfs[i], 0);
    sum += p > 0 ? p : 0;
  }

  if (sum <= EPS) {
    const uniform = count > 0 ? 1 / count : 0;

    for (let i = 0; i < count; i++) {
      outWeights[i] = uniform;
    }

    return outWeights;
  }

  const inv = 1 / sum;

  for (let i = 0; i < count; i++) {
    const p = safeNumber(pdfs[i], 0);
    outWeights[i] = p > 0 ? p * inv : 0;
  }

  return outWeights;
}

export function powerHeuristicInto(outWeights, pdfs, count, beta) {
  count = count === undefined ? outWeights.length : count | 0;
  const b = safeNumber(beta, 2);
  let sum = 0;

  for (let i = 0; i < count; i++) {
    const p = safeNumber(pdfs[i], 0);
    const w = p > 0 ? Math.pow(p, b) : 0;
    outWeights[i] = w;
    sum += w;
  }

  if (sum <= EPS) {
    const uniform = count > 0 ? 1 / count : 0;

    for (let i = 0; i < count; i++) {
      outWeights[i] = uniform;
    }

    return outWeights;
  }

  const inv = 1 / sum;

  for (let i = 0; i < count; i++) {
    outWeights[i] *= inv;
  }

  return outWeights;
}

export const mis = {
  balance: balanceHeuristicInto,
  power: powerHeuristicInto
};

// ============================================================================
// 11. SCRATCH POOL
// ============================================================================
export class SamplingScratch {
  constructor(size) {
    this.size = 0;
    this.floatChannels = 0;
    this.intChannels = 0;
    this._dtype = null;
    this.a = null;
    this.b = null;
    this.c = null;
    this.d = null;
    this.ia = null;
    this.ib = null;
    this.ic = null;

    if (size) {
      this.ensure(size, 2, 2);
    }
  }

  ensure(n, floats, ints) {
    const needF = floats === undefined ? 2 : floats | 0;
    const needI = ints === undefined ? 2 : ints | 0;
    const T = getArrayType();
    const size = Math.max(n | 0, this.size);
    const grow = size > this.size || this._dtype !== T;

    if (!grow && this.floatChannels >= needF && this.intChannels >= needI) {
      return this;
    }

    if (grow || !this.a) {
      this.a = new T(size);
    }

    if (needF >= 2 && (grow || !this.b)) {
      this.b = new T(size);
    }

    if (needF >= 3 && (grow || !this.c)) {
      this.c = new T(size);
    }

    if (needF >= 4 && (grow || !this.d)) {
      this.d = new T(size);
    }

    if (grow || !this.ia) {
      this.ia = new Int32Array(size);
    }

    if (needI >= 2 && (grow || !this.ib)) {
      this.ib = new Int32Array(size);
    }

    if (needI >= 3 && (grow || !this.ic)) {
      this.ic = new Int32Array(size);
    }

    this.size = size;
    this.floatChannels = Math.max(this.floatChannels, needF);
    this.intChannels = Math.max(this.intChannels, needI);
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

    if (this.ic) {
      this.ic.fill(0);
    }

    return this;
  }

  static acquire(size, floats, ints) {
    const pool = SamplingScratch._warm;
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
      s = new SamplingScratch(0);
    }

    s.ensure(size || 0, floats || 2, ints || 2);
    return s;
  }

  static release(s) {
    if (!s) {
      return;
    }

    const pool = SamplingScratch._warm;

    if (pool.length < SamplingScratch.MAX_POOLED) {
      pool.push(s);
    }
  }

  static resetWarmPool() {
    SamplingScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      SamplingScratch._warm.push(new SamplingScratch(256));
    }
  }
}

SamplingScratch._warm = [];
SamplingScratch.MAX_POOLED = 16;

(function warmSamplingScratch() {
  for (let i = 0; i < 4; i++) {
    SamplingScratch._warm.push(new SamplingScratch(256));
  }
})();

export function createSamplingScratchPool(capacity) {
  return createPool(
    function createSamplingScratchFactory() {
      return new SamplingScratch(0);
    },
    capacity || 16,
    function resetSamplingScratch(s) {
      s.reset();
    }
  );
}

const _samplingScratchPool = createSamplingScratchPool(16);

export function acquireSamplingScratch(size, floats, ints) {
  const s = _samplingScratchPool.acquire();
  s.ensure(size || 0, floats || 2, ints || 2);
  return s;
}

export function releaseSamplingScratch(s) {
  if (s) {
    _samplingScratchPool.release(s);
  }
}

// ============================================================================
// 12. BATCH STATE
// ============================================================================
export class SamplingBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = count > 0 ? count | 0 : 0;
    this._dtype = options.ArrayType || getArrayType();
    this.positions = _tryCreateVec3SOA(this.count, this._dtype);
    this.directions = _tryCreateVec3SOA(this.count, this._dtype);
    this.weights = new this._dtype(this.count);
    this.pdfs = new this._dtype(this.count);
    this.values = new this._dtype(this.count);
    this.indices = new Int32Array(this.count);
    this.seed = safeNumber(options.seed, 1) >>> 0;
    this.rng = new RNG(this.seed);
    this.bounds = options.bounds ? options.bounds.slice(0) : [0, 0, 0, 1, 1, 1];
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackSampling(this);
    }
  }

  _beginRng() {
    this.rng.seed(this.seed);
    return this.rng;
  }

  setSeed(seed) {
    this.seed = safeNumber(seed, 1) >>> 0;
    this.rng.seed(this.seed);
    return this;
  }

  setBounds(bounds) {
    if (bounds && bounds.length >= 6) {
      this.bounds = bounds.slice(0, 6);
    }

    return this;
  }

  reset() {
    this.positions.x.fill(0);
    this.positions.y.fill(0);
    this.positions.z.fill(0);
    this.directions.x.fill(0);
    this.directions.y.fill(0);
    this.directions.z.fill(0);
    this.weights.fill(0);
    this.pdfs.fill(0);
    this.values.fill(0);
    this.indices.fill(0);
    this.rng.seed(this.seed);
    return this;
  }

  fillUniformSphere(radius) {
    fillUniformSphereSOA(this.positions, this.count, radius, this._beginRng());
    return this;
  }

  fillCosineHemisphere(sign, nx, ny, nz) {
    fillCosineHemisphereSOA(this.directions, this.count, sign, nx, ny, nz, this._beginRng());
    return this;
  }

  fillGGX(alpha, nx, ny, nz) {
    fillGGXSOA(this.directions, this.count, alpha, nx, ny, nz, this._beginRng());
    return this;
  }

  fillBeckmann(alpha, nx, ny, nz) {
    fillBeckmannSOA(this.directions, this.count, alpha, nx, ny, nz, this._beginRng());
    return this;
  }

  fillVonMisesFisher(kappa, ax, ay, az) {
    fillVonMisesFisherSOA(this.directions, this.count, kappa, ax, ay, az, this._beginRng());
    return this;
  }

  fillTriangle(a, b, c) {
    fillTriangleSOA(this.positions, this.count, a, b, c, this._beginRng());
    return this;
  }

  fillBox(bounds) {
    fillBoxSOA(this.positions, this.count, bounds || this.bounds, this._beginRng());
    return this;
  }

  fillBall(radius) {
    fillBallSOA(this.positions, this.count, radius, this._beginRng());
    return this;
  }

  fillCylinder(radius, height, caps) {
    fillCylinderSOA(this.positions, this.count, radius, height, caps, this._beginRng());
    return this;
  }

  fillCone(radius, height, lateralOnly) {
    fillConeSOA(this.positions, this.count, radius, height, lateralOnly, this._beginRng());
    return this;
  }

  fillTorus(majorRadius, minorRadius) {
    fillTorusSOA(this.positions, this.count, majorRadius, minorRadius, this._beginRng());
    return this;
  }

  fillHalton2D(bounds) {
    _fillHalton2DSOA(this.positions, this.count, this.seed, bounds || this.bounds);
    return this;
  }

  fillHalton3D(bounds) {
    _fillHalton3DSOA(this.positions, this.count, this.seed, bounds || this.bounds);
    return this;
  }

  fillHammersley2D(bounds) {
    _fillHammersley2DSOA(this.positions, this.count, this.seed, bounds || this.bounds);
    return this;
  }

  fillHammersley3D(bounds) {
    _fillHammersley3DSOA(this.positions, this.count, this.seed, bounds || this.bounds);
    return this;
  }

  fillLatinHypercube2D(bounds, jitter) {
    _fillLatinHypercube2DSOA(this.positions, this.count, this.seed, bounds || this.bounds, jitter);
    return this;
  }

  fillLatinHypercube3D(bounds, jitter) {
    _fillLatinHypercube3DSOA(this.positions, this.count, this.seed, bounds || this.bounds, jitter);
    return this;
  }

  fillStratified2D(bounds, jitter) {
    _fillStratified2DSOA(this.positions, this.count, this.seed, bounds || this.bounds, jitter);
    return this;
  }

  fillStratified3D(bounds, jitter) {
    _fillStratified3DSOA(this.positions, this.count, this.seed, bounds || this.bounds, jitter);
    return this;
  }

  fillBridson2D(options) {
    options = options || {};
    const flat = new this._dtype(this.count * 2);
    fillBridson2D(flat, this.count, this.seed, { bounds: options.bounds || this.bounds, radius: options.radius, k: options.k });

    for (let i = 0; i < this.count; i++) {
      this.positions.x[i] = flat[i * 2];
      this.positions.y[i] = flat[i * 2 + 1];
      this.positions.z[i] = 0;
    }

    return this;
  }

  fillBridson3D(options) {
    options = options || {};
    const flat = new this._dtype(this.count * 3);
    fillBridson3D(flat, this.count, this.seed, { bounds: options.bounds || this.bounds, radius: options.radius, k: options.k });

    for (let i = 0; i < this.count; i++) {
      this.positions.x[i] = flat[i * 3];
      this.positions.y[i] = flat[i * 3 + 1];
      this.positions.z[i] = flat[i * 3 + 2];
    }

    return this;
  }

  fillMitchell2D(options) {
    options = options || {};
    const flat = new this._dtype(this.count * 2);
    fillMitchell2D(flat, this.count, this.seed, { bounds: options.bounds || this.bounds, candidates: options.candidates });

    for (let i = 0; i < this.count; i++) {
      this.positions.x[i] = flat[i * 2];
      this.positions.y[i] = flat[i * 2 + 1];
      this.positions.z[i] = 0;
    }

    return this;
  }

  fillMitchell3D(options) {
    options = options || {};
    const flat = new this._dtype(this.count * 3);
    fillMitchell3D(flat, this.count, this.seed, { bounds: options.bounds || this.bounds, candidates: options.candidates });

    for (let i = 0; i < this.count; i++) {
      this.positions.x[i] = flat[i * 3];
      this.positions.y[i] = flat[i * 3 + 1];
      this.positions.z[i] = flat[i * 3 + 2];
    }

    return this;
  }

  fillAlias(table) {
    const rng = this._beginRng();
    table.sampleInto(this.indices, this.count, rng);
    return this;
  }

  fillUniformValues(a, b) {
    const rng = this._beginRng();
    const lo = safeNumber(a, 0);
    const hi = safeNumber(b, 1);

    for (let i = 0; i < this.count; i++) {
      this.values[i] = lo + (hi - lo) * rng.next();
    }

    return this;
  }

  fillNormalValues(mean, stddev) {
    const rng = this._beginRng();
    const m = safeNumber(mean, 0);
    const s = safeNumber(stddev, 1);

    for (let i = 0; i < this.count; i++) {
      this.values[i] = m + s * rng.normal();
    }

    return this;
  }

  fillExponentialValues(lambda) {
    const rng = this._beginRng();

    for (let i = 0; i < this.count; i++) {
      this.values[i] = sampleExponentialRNG(rng, lambda);
    }

    return this;
  }

  fillGammaValues(shape, scale) {
    const rng = this._beginRng();

    for (let i = 0; i < this.count; i++) {
      this.values[i] = sampleGammaRNG(rng, shape, scale);
    }

    return this;
  }

  fillBetaValues(alpha, beta) {
    const rng = this._beginRng();

    for (let i = 0; i < this.count; i++) {
      this.values[i] = sampleBetaRNG(rng, alpha, beta);
    }

    return this;
  }

  fillPoissonValues(lambda) {
    const rng = this._beginRng();

    for (let i = 0; i < this.count; i++) {
      this.values[i] = samplePoissonRNG(rng, lambda);
    }

    return this;
  }

  fillMIS(beta) {
    powerHeuristicInto(this.weights, this.pdfs, this.count, beta);
    return this;
  }

  async fillUniformSphereChunked(radius, cs, ye) {
    const rng = this._beginRng();
    const x = this.positions.x;
    const y = this.positions.y;
    const z = this.positions.z;
    const rad = safeNumber(radius, 1);

    await _chunkedBudget(this.count, cs, ye, undefined, function fillSphereChunk(start, end) {
      for (let i = start; i < end; i++) {
        const zz = 1 - 2 * rng.next();
        const r = Math.sqrt(Math.max(0, 1 - zz * zz));
        const phi = TAU * rng.next();
        x[i] = rad * r * Math.cos(phi);
        y[i] = rad * r * Math.sin(phi);
        z[i] = rad * zz;
      }
    });

    return this;
  }

  async fillCosineHemisphereChunked(sign, nx, ny, nz, cs, ye) {
    const rng = this._beginRng();
    const x = this.directions.x;
    const y = this.directions.y;
    const z = this.directions.z;
    const s = sign < 0 ? -1 : 1;
    const hasNormal = nx !== undefined && ny !== undefined && nz !== undefined;

    if (hasNormal) {
      basisFromNormalInto(_basis9, nx, ny, nz);
    }

    await _chunkedBudget(this.count, cs, ye, undefined, function fillCosineChunk(start, end) {
      for (let i = start; i < end; i++) {
        const zz = s * Math.sqrt(rng.next());
        const r = Math.sqrt(Math.max(0, 1 - zz * zz));
        const phi = TAU * rng.next();
        const dx = r * Math.cos(phi);
        const dy = r * Math.sin(phi);

        if (hasNormal) {
          transformDirByBasisInto(_tmp3, 0, dx, dy, zz, _basis9);
          x[i] = _tmp3[0];
          y[i] = _tmp3[1];
          z[i] = _tmp3[2];
        } else {
          x[i] = dx;
          y[i] = dy;
          z[i] = zz;
        }
      }
    });

    return this;
  }

  async fillGGXChunked(alpha, nx, ny, nz, cs, ye) {
    const rng = this._beginRng();
    const x = this.directions.x;
    const y = this.directions.y;
    const z = this.directions.z;
    const hasNormal = nx !== undefined && ny !== undefined && nz !== undefined;

    if (hasNormal) {
      basisFromNormalInto(_basis9, nx, ny, nz);
    }

    await _chunkedBudget(this.count, cs, ye, undefined, function fillGGXChunk(start, end) {
      for (let i = start; i < end; i++) {
        sampleGGXInto(_dir3, 0, rng, alpha);

        if (hasNormal) {
          transformDirByBasisInto(_tmp3, 0, _dir3[0], _dir3[1], _dir3[2], _basis9);
          x[i] = _tmp3[0];
          y[i] = _tmp3[1];
          z[i] = _tmp3[2];
        } else {
          x[i] = _dir3[0];
          y[i] = _dir3[1];
          z[i] = _dir3[2];
        }
      }
    });

    return this;
  }

  async fillHalton3DChunked(bounds, cs, ye) {
    const b = _bounds3({ bounds: bounds || this.bounds }, [0, 0, 0, 1, 1, 1]);
    const spanX = Math.max(EPS, b.maxX - b.minX);
    const spanY = Math.max(EPS, b.maxY - b.minY);
    const spanZ = Math.max(EPS, b.maxZ - b.minZ);
    const x = this.positions.x;
    const y = this.positions.y;
    const z = this.positions.z;

    await _chunked(this.count, cs, ye, function fillHalton3Chunk(start, end) {
      for (let i = start; i < end; i++) {
        halton3DInto(_seq3, i, this.seed);
        x[i] = b.minX + _seq3[0] * spanX;
        y[i] = b.minY + _seq3[1] * spanY;
        z[i] = b.minZ + _seq3[2] * spanZ;
      }
    }.bind(this));

    return this;
  }

  uploadTo(attr, kind, options) {
    return syncSamplingBatchAttribute(attr, this, kind || "positions", this.count, options);
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    const n = this.count;
    const px = new T(n);
    const py = new T(n);
    const pz = new T(n);
    const dx = new T(n);
    const dy = new T(n);
    const dz = new T(n);

    px.set(this.positions.x);
    py.set(this.positions.y);
    pz.set(this.positions.z);
    dx.set(this.directions.x);
    dy.set(this.directions.y);
    dz.set(this.directions.z);

    this.positions.x = px;
    this.positions.y = py;
    this.positions.z = pz;
    this.positions.arrays[0] = px;
    this.positions.arrays[1] = py;
    this.positions.arrays[2] = pz;

    this.directions.x = dx;
    this.directions.y = dy;
    this.directions.z = dz;
    this.directions.arrays[0] = dx;
    this.directions.arrays[1] = dy;
    this.directions.arrays[2] = dz;

    const w = new T(n); w.set(this.weights);
    const p = new T(n); p.set(this.pdfs);
    const v = new T(n); v.set(this.values);

    this.weights = w;
    this.pdfs = p;
    this.values = v;
    this._dtype = T;
    return this;
  }

  toTransferable() {
    return samplingBatchToTransferable(this);
  }

  stats() {
    return {
      count: this.count,
      seed: this.seed,
      precision: this._dtype === Float64Array
        ? "f64"
        : (this._dtype === Float16Array ? "f16" : "f32"),
      bounds: this.bounds
    };
  }

  dispose() {
    if (this._tracked) {
      untrackSampling(this);
      this._tracked = false;
    }

    return this;
  }
}

export function createSamplingBatch(count, options) {
  return new SamplingBatchState(count, options);
}

// ============================================================================
// 13. TRANSFERABLE WORKER PACKETS
// ============================================================================
export function samplingBatchToTransferable(state) {
  const n = state.count | 0;
  const code = _valueTypeCode(state.weights);
  const bpe = code === VT_F64 ? 8 : (code === VT_F16 ? 2 : 4);
  const floatBytes = n * bpe;
  const floatTotal = floatBytes * 9;
  const intOffsetRaw = SMPL_HEADER_BYTES + floatTotal;
  const pad = (4 - (intOffsetRaw & 3)) & 3;
  const intOffset = intOffsetRaw + pad;
  const total = intOffset + n * 4;
  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, SMPL_HEADER_INTS);

  header[0] = SMPL_MAGIC;
  header[1] = SMPL_VERSION;
  header[2] = n;
  header[3] = 3;
  header[4] = state.seed >>> 0;
  header[5] = code;
  header[6] = pad;
  header[7] = 0;

  const T = _ctorForCode(code);
  let off = SMPL_HEADER_BYTES;

  new T(buffer, off, n).set(state.positions.x); off += floatBytes;
  new T(buffer, off, n).set(state.positions.y); off += floatBytes;
  new T(buffer, off, n).set(state.positions.z); off += floatBytes;
  new T(buffer, off, n).set(state.directions.x); off += floatBytes;
  new T(buffer, off, n).set(state.directions.y); off += floatBytes;
  new T(buffer, off, n).set(state.directions.z); off += floatBytes;
  new T(buffer, off, n).set(state.weights); off += floatBytes;
  new T(buffer, off, n).set(state.pdfs); off += floatBytes;
  new T(buffer, off, n).set(state.values); off += floatBytes;

  new Int32Array(buffer, intOffset, n).set(state.indices);

  return {
    buffer: buffer,
    count: n,
    seed: state.seed >>> 0,
    valueType: code,
    transferable: [buffer]
  };
}

export function samplingBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, SMPL_HEADER_INTS);

  if (header[0] !== SMPL_MAGIC) {
    throw new Error("samplingBatchFromTransferable: bad magic");
  }

  if (header[1] !== SMPL_VERSION) {
    throw new Error("samplingBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const seed = header[4];
  const code = header[5];
  const pad = header[6];
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;
  opts.seed = seed;

  const state = new SamplingBatchState(n, opts);
  const floatBytes = n * (code === VT_F64 ? 8 : (code === VT_F16 ? 2 : 4));
  let off = SMPL_HEADER_BYTES;

  state.positions.x.set(new T(buffer, off, n)); off += floatBytes;
  state.positions.y.set(new T(buffer, off, n)); off += floatBytes;
  state.positions.z.set(new T(buffer, off, n)); off += floatBytes;
  state.directions.x.set(new T(buffer, off, n)); off += floatBytes;
  state.directions.y.set(new T(buffer, off, n)); off += floatBytes;
  state.directions.z.set(new T(buffer, off, n)); off += floatBytes;
  state.weights.set(new T(buffer, off, n)); off += floatBytes;
  state.pdfs.set(new T(buffer, off, n)); off += floatBytes;
  state.values.set(new T(buffer, off, n)); off += floatBytes;

  const intOffset = SMPL_HEADER_BYTES + floatBytes * 9 + pad;
  state.indices.set(new Int32Array(buffer, intOffset, n));

  return state;
}

// ============================================================================
// 14. GPU ATTRIBUTE BRIDGE (three.js r185)
// ============================================================================
export function flagSamplingUpload(attr, count, itemSize) {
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

export function syncSamplingAttribute(attr, array, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  count = count === undefined ? array.length : count | 0;

  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 1);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const bias = options.bias === undefined ? 0 : options.bias;
  const flat = attr.array;

  for (let i = 0, o = off; i < count; i++, o += st) {
    flat[o] = array[i] * scale + bias;
  }

  flagSamplingUpload(attr, count, st);
  return count;
}

export function syncSamplingSOA(attr, soa, count, options) {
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
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;

  for (let i = 0, o = off; i < count; i++, o += st) {
    flat[o] = x[i] * scale + bias;

    if (st > 1) {
      flat[o + 1] = y[i] * scale + bias;
    }

    if (dim === 3 && st > 2 && z) {
      flat[o + 2] = z[i] * scale + bias;
    }

    if (st > 3) {
      flat[o + 3] = 1;
    }
  }

  flagSamplingUpload(attr, count, st);
  return count;
}

export function syncSamplingBatchAttribute(attr, batch, kind, count, options) {
  kind = kind || "positions";
  count = count === undefined ? batch.count : count | 0;

  if (kind === "positions") {
    return syncSamplingSOA(attr, batch.positions, count, options);
  }

  if (kind === "directions") {
    return syncSamplingSOA(attr, batch.directions, count, options);
  }

  if (kind === "weights") {
    return syncSamplingAttribute(attr, batch.weights, count, options);
  }

  if (kind === "pdfs") {
    return syncSamplingAttribute(attr, batch.pdfs, count, options);
  }

  if (kind === "values") {
    return syncSamplingAttribute(attr, batch.values, count, options);
  }

  if (kind === "indices") {
    return syncSamplingAttribute(attr, batch.indices, count, options);
  }

  return 0;
}

// ============================================================================
// 15. PROGRESSIVE STREAMS
// ============================================================================
export function createSamplingStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 4096;
  const scheduler = createFixedStepScheduler(options.hz || 60, function samplingFixedStep() {
    if (typeof generator === "function") {
      generator(batch, chunkSize);
    }
  }, options.maxSteps || 8);

  return {
    batch: batch,
    scheduler: scheduler,
    step: function samplingStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function samplingStreamReset() {
      scheduler.reset();
      return this;
    }
  };
}

// ============================================================================
// 16. NAMESPACES / EXPORTS
// ============================================================================
export const rng = {
  RNG: RNG,
  normal: sampleNormalRNG,
  exponential: sampleExponentialRNG,
  logNormal: sampleLogNormalRNG,
  gamma: sampleGammaRNG,
  beta: sampleBetaRNG,
  chiSquare: sampleChiSquareRNG,
  poisson: samplePoissonRNG,
  binomial: sampleBinomialRNG,
  logGamma: logGamma
};

export const tables = {
  AliasTable: AliasTable,
  DiscreteCDF: DiscreteCDF,
  PiecewiseConstantPDF: PiecewiseConstantPDF,
  Histogram1D: Histogram1D
};

export const lowDiscrepancy = {
  vanDerCorput: vanDerCorput,
  halton2DInto: halton2DInto,
  halton3DInto: halton3DInto,
  hammersley2DInto: hammersley2DInto,
  hammersley3DInto: hammersley3DInto,
  sobol2DInto: sobol2DInto,
  fillHalton2D: fillHalton2D,
  fillHalton3D: fillHalton3D,
  fillHammersley2D: fillHammersley2D,
  fillHammersley3D: fillHammersley3D,
  fillSobol2D: fillSobol2D,
  fillLatinHypercube2D: fillLatinHypercube2D,
  fillLatinHypercube3D: fillLatinHypercube3D,
  fillStratified2D: fillStratified2D,
  fillStratified3D: fillStratified3D,
  fillBridson2D: fillBridson2D,
  fillBridson3D: fillBridson3D,
  fillMitchell2D: fillMitchell2D,
  fillMitchell3D: fillMitchell3D
};

export const geometry = {
  sampleDiskInto: sampleDiskInto,
  sampleSphereInto: sampleSphereInto,
  sampleHemisphereInto: sampleHemisphereInto,
  sampleCosineHemisphereInto: sampleCosineHemisphereInto,
  sampleTriangleInto: sampleTriangleInto,
  basisFromNormalInto: basisFromNormalInto,
  transformDirByBasisInto: transformDirByBasisInto,
  fillUniformSphereSOA: fillUniformSphereSOA,
  fillCosineHemisphereSOA: fillCosineHemisphereSOA,
  fillTriangleSOA: fillTriangleSOA,
  fillBoxSOA: fillBoxSOA,
  fillBallSOA: fillBallSOA,
  fillCylinderSOA: fillCylinderSOA,
  fillConeSOA: fillConeSOA,
  fillTorusSOA: fillTorusSOA
};

export const materials = {
  sampleGGXInto: sampleGGXInto,
  sampleBeckmannInto: sampleBeckmannInto,
  sampleAnisotropicGGXInto: sampleAnisotropicGGXInto,
  sampleVonMisesFisherInto: sampleVonMisesFisherInto,
  fillGGXSOA: fillGGXSOA,
  fillBeckmannSOA: fillBeckmannSOA,
  fillVonMisesFisherSOA: fillVonMisesFisherSOA
};

export const soa = {
  createVec2: createSamplingVec2SOA,
  createVec3: createSamplingVec3SOA,
  halton2D: _fillHalton2DSOA,
  halton3D: _fillHalton3DSOA,
  hammersley2D: _fillHammersley2DSOA,
  hammersley3D: _fillHammersley3DSOA,
  latinHypercube2D: _fillLatinHypercube2DSOA,
  latinHypercube3D: _fillLatinHypercube3DSOA,
  stratified2D: _fillStratified2DSOA,
  stratified3D: _fillStratified3DSOA
};

export const pools = {
  Scratch: SamplingScratch,
  createScratchPool: createSamplingScratchPool,
  acquireScratch: acquireSamplingScratch,
  releaseScratch: releaseSamplingScratch
};

export const states = {
  Batch: SamplingBatchState,
  createBatch: createSamplingBatch,
  track: trackSampling,
  untrack: untrackSampling,
  clearTracked: clearTrackedSampling,
  getTracked: getTrackedSampling,
  migrate: migrateSampling,
  migrateAll: migrateAllSamplingStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const transfer = {
  toTransferable: samplingBatchToTransferable,
  fromTransferable: samplingBatchFromTransferable
};

export const gpu = {
  flagUpload: flagSamplingUpload,
  syncAttribute: syncSamplingAttribute,
  syncSOA: syncSamplingSOA,
  syncBatch: syncSamplingBatchAttribute
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createSamplingStream: createSamplingStream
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
  blueNoise: blueNoise
};

export const namespace = {
  rng: rng,
  tables: tables,
  lowDiscrepancy: lowDiscrepancy,
  geometry: geometry,
  materials: materials,
  mis: mis,
  soa: soa,
  pools: pools,
  states: states,
  precision: precision,
  transfer: transfer,
  gpu: gpu,
  animation: animation,
  math: math
};

export default {
  VERSION,
  rng,
  tables,
  lowDiscrepancy,
  geometry,
  materials,
  mis,
  soa,
  pools,
  states,
  precision,
  transfer,
  gpu,
  animation,
  math,
  namespace,
  RNG,
  AliasTable,
  DiscreteCDF,
  PiecewiseConstantPDF,
  Histogram1D,
  SamplingScratch,
  SamplingBatchState,
  createSamplingBatch,
  createSamplingVec2SOA,
  createSamplingVec3SOA,
  createSamplingScratchPool,
  acquireSamplingScratch,
  releaseSamplingScratch,
  createSamplingStream,
  createFixedStepScheduler,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  trackSampling,
  untrackSampling,
  clearTrackedSampling,
  getTrackedSampling,
  migrateSampling,
  migrateAllSamplingStates,
  samplingBatchToTransferable,
  samplingBatchFromTransferable,
  flagSamplingUpload,
  syncSamplingAttribute,
  syncSamplingSOA,
  syncSamplingBatchAttribute,
  logGamma,
  sampleNormalRNG,
  sampleExponentialRNG,
  sampleLogNormalRNG,
  sampleGammaRNG,
  sampleBetaRNG,
  sampleChiSquareRNG,
  samplePoissonRNG,
  sampleBinomialRNG,
  balanceHeuristicInto,
  powerHeuristicInto
};
