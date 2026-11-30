// file number : 055
// full path name : src/math/055_special-functions.js
// description : Complete special-functions math system (native ESM) — Gamma family
//               (Γ, lnΓ, digamma, polygamma, factorial, binomial, Pochhammer,
//               Beta, lnBeta), regularized incomplete gamma (P,Q), error functions
//               (erf, erfc, erfinv, erfcinv, scaled erfcx), regularized incomplete
//               beta, integer Bessel functions (J0,J1,Jn,Y0,Y1,Yn,I0,I1,K0,K1),
//               Airy functions (Ai,Bi), orthogonal polynomials (Legendre P_n,
//               associated Legendre P_l^m, Hermite, generalized Laguerre,
//               Chebyshev T_n/U_n), Riemann zeta, Lambert W (principal and
//               -1 branches), Fresnel integrals (S,C), Dawson integral, and
//               elliptic integrals (complete K,E and incomplete F,E,Π via
//               Gauss-Legendre quadrature). Adds SOA batch evaluation for 1M+
//               scalar samples, zero-GC pooled scratch, chunked non-blocking
//               async generation, live Float16/Float32/Float64 precision
//               migration, deterministic fixed-step progressive streams,
//               dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute upload, and zero-copy transferable
//               worker packets. Rewritten in the three.js r185 JSM addon style:
//               no strict-mode directive, no CommonJS, no Vite, no Vue, no
//               client bundler, no static-server requirement, and no CDN
//               request. The provided ./math/002..014 SOA stack is imported as
//               the default vector / matrix / quaternion / noise / utility tier.
// best for : 3d graphics — physically based spectral / dispersion models,
//            Gaussian / Fresnel / Airy beam profiles, diffusion and heat
//            kernels, statistical sky / atmosphere scattering, Bessel-based
//            wave fields, elliptic integral lens / caustic mappings, orthogonal
//            polynomial basis functions for SH / IBL / geometry compression,
//            Lambert W for transcendental material / orbital solves, 1M+
//            per-frame special-function evaluation on Android 64-bit without
//            freezing the main thread, and seamless upload into three.js r185
//            instanced attributes or DataTexture channels.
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

export const VERSION = "1.1.0-esm";

// ============================================================================
// 0. SELF-CONTAINED FOUNDATION
// ============================================================================
const PI = Math.PI;
const TAU = PI * 2;
const HALF_PI = PI * 0.5;
const LN2 = Math.LN2;
const LOG2E = 1 / LN2;
const EULER_GAMMA = 0.5772156649015329;
const SQRT_PI = Math.sqrt(PI);
const SQRT_2 = Math.SQRT2;
const SQRT_3 = Math.sqrt(3);
const ONE_OVER_SQRT_2PI = 1 / Math.sqrt(TAU);
const EPS = 1e-12;
const FPMIN = 1e-300;
const MAX_ITER = 200;

const CHUNK_SIZE = 65536;
const CHUNK_YIELD_EVERY = 8;
const BUDGET_MS = 6;

const SF_MAGIC = 0x5346554e; // "SFUN"
const SF_VERSION = 1;
const SF_HEADER_INTS = 8;
const SF_HEADER_BYTES = SF_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

function _isFiniteNumber(v) {
  return typeof v === "number" && v === v && v !== Infinity && v !== -Infinity;
}

function safeNumber(v, fallback) {
  return _isFiniteNumber(v) ? v : fallback;
}

function _isArr(t) {
  return t != null && t.length !== undefined;
}

function clamp(v, a, b) {
  return v < a ? a : (v > b ? b : v);
}

function abs(v) {
  return v < 0 ? -v : v;
}

function sign(v) {
  return v < 0 ? -1 : (v > 0 ? 1 : 0);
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
const _trackedSpecialStates = [];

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
      console.error("[055_special-functions] precision listener failed", error);
    }
  }

  migrateAllSpecialStates(precision);
  SpecialFunctionScratch.resetWarmPool();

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

function trackSpecial(state) {
  if (!state) {
    return state;
  }

  if (_trackedSpecialStates.indexOf(state) === -1) {
    _trackedSpecialStates.push(state);
  }

  return state;
}

function untrackSpecial(state) {
  const index = _trackedSpecialStates.indexOf(state);

  if (index !== -1) {
    _trackedSpecialStates.splice(index, 1);
  }

  return state;
}

function clearTrackedSpecial() {
  _trackedSpecialStates.length = 0;
}

function getTrackedSpecial() {
  return _trackedSpecialStates;
}

function migrateSpecial(state, targetPrecision) {
  if (!state || typeof state.migrate !== "function") {
    return state;
  }

  state.migrate(targetPrecision);
  return state;
}

function migrateAllSpecialStates(targetPrecision) {
  for (let i = 0; i < _trackedSpecialStates.length; i++) {
    try {
      _trackedSpecialStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[055_special-functions] migration failed for one state", error);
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

export {
  getPrecision,
  setPrecision,
  onPrecisionChange,
  getArrayType,
  createFixedStepScheduler,
  yieldToMain
};

// ============================================================================
// 1. MODULE SCRATCH
// ============================================================================
const _sf2 = new Float64Array(2);
const _sf3 = new Float64Array(3);
const _sf4 = new Float64Array(4);
const _sfPair = new Float64Array(2);

// ============================================================================
// 2. GAMMA FAMILY
// ============================================================================
const LANCZOS = new Float64Array([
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

const FACT_TABLE = new Float64Array(171);

(function buildFactorialTable() {
  FACT_TABLE[0] = 1;

  for (let i = 1; i < FACT_TABLE.length; i++) {
    FACT_TABLE[i] = FACT_TABLE[i - 1] * i;
  }
})();

export function logGamma(x) {
  if (!isFinite(x)) {
    return x === Infinity ? Infinity : NaN;
  }

  if (x < 0.5) {
    const s = Math.sin(PI * x);

    if (abs(s) < 1e-15) {
      return Infinity;
    }

    return Math.log(PI) - Math.log(abs(s)) - logGamma(1 - x);
  }

  x -= 1;

  let a = LANCZOS[0];

  for (let i = 1; i < 9; i++) {
    a += LANCZOS[i] / (x + i);
  }

  const t = x + 7.5;

  return 0.5 * Math.log(TAU) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

export function gamma(x) {
  if (!isFinite(x)) {
    return x === Infinity ? Infinity : NaN;
  }

  if (x < 0.5) {
    const s = Math.sin(PI * x);

    if (abs(s) < 1e-15) {
      return NaN;
    }

    return PI / (s * gamma(1 - x));
  }

  const lg = logGamma(x);

  if (lg > 709.782712893384) {
    return Infinity;
  }

  if (lg < -745.1332191019411) {
    return 0;
  }

  return Math.exp(lg);
}

export function factorial(n) {
  if (!isFinite(n)) {
    return n === Infinity ? Infinity : NaN;
  }

  if (n < 0 && n === Math.floor(n)) {
    return NaN;
  }

  if (n === Math.floor(n) && n >= 0 && n < FACT_TABLE.length) {
    return FACT_TABLE[n | 0];
  }

  return gamma(n + 1);
}

export function logBinomial(n, k) {
  if (k < 0 || k > n) {
    return -Infinity;
  }

  if (k === 0 || k === n) {
    return 0;
  }

  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

export function binomial(n, k) {
  const lb = logBinomial(n, k);

  if (lb === -Infinity) {
    return 0;
  }

  if (lb > 709.782712893384) {
    return Infinity;
  }

  return Math.exp(lb);
}

export function pochhammer(x, n) {
  if (n === 0) {
    return 1;
  }

  if (x === 0) {
    return n > 0 ? 0 : Infinity;
  }

  if (n === Math.floor(n) && n > 0 && n < 1000) {
    let p = 1;

    for (let i = 0; i < n; i++) {
      p *= (x + i);
    }

    return p;
  }

  const lv = logGamma(x + n) - logGamma(x);

  if (lv > 709.782712893384) {
    return Infinity;
  }

  if (lv < -745.1332191019411) {
    return 0;
  }

  return Math.exp(lv);
}

export function logBeta(a, b) {
  if (a <= 0 || b <= 0) {
    return NaN;
  }

  return logGamma(a) + logGamma(b) - logGamma(a + b);
}

export function beta(a, b) {
  const lb = logBeta(a, b);

  if (lb > 709.782712893384) {
    return Infinity;
  }

  if (lb < -745.1332191019411) {
    return 0;
  }

  return Math.exp(lb);
}

export function digamma(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  if (x <= 0 && x === Math.floor(x)) {
    return NaN;
  }

  let result = 0;

  while (x < 6) {
    result -= 1 / x;
    x += 1;
  }

  const inv = 1 / x;
  const inv2 = inv * inv;

  result += Math.log(x) - 0.5 * inv - inv2 * (1 / 12 - inv2 * (1 / 120 - inv2 / 252));

  return result;
}

export function polygamma(order, x) {
  order = order | 0;

  if (order < 0 || !isFinite(x)) {
    return NaN;
  }

  if (order === 0) {
    return digamma(x);
  }

  if (x <= 0 && x === Math.floor(x)) {
    return NaN;
  }

  let result = 0;
  let factor = 1;

  for (let k = 0; k < order; k++) {
    factor *= (k + 1);
  }

  const signPoly = (order % 2) === 0 ? -1 : 1;

  while (x < 8) {
    result += factor / Math.pow(x, order + 1);
    x += 1;
    factor *= (order + 1);
  }

  const inv = 1 / x;
  const inv2 = inv * inv;
  let term = factor * Math.pow(x, -order);

  result += signPoly * (
    term * inv / (order + 1) +
    0.5 * term * inv2 / (order + 1) +
    term * inv2 * (1 / 12 - inv2 * (1 / 120 - inv2 / 252)) / (order + 1)
  );

  return result;
}

// ============================================================================
// 3. INCOMPLETE GAMMA / ERROR FUNCTIONS
// ============================================================================
function _gammaSeries(a, x) {
  if (x === 0) {
    return 0;
  }

  const ap = a;
  let sum = 1 / a;
  let del = sum;

  for (let n = 1; n < MAX_ITER; n++) {
    del *= x / (ap + n);
    sum += del;

    if (abs(del) < abs(sum) * EPS) {
      break;
    }
  }

  const lp = -x + a * Math.log(x) - logGamma(a);

  if (lp < -745.1332191019411) {
    return 0;
  }

  return sum * Math.exp(lp);
}

function _gammaContinuedFractionQ(a, x) {
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;

  for (let i = 1; i < MAX_ITER; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;

    if (abs(d) < FPMIN) {
      d = FPMIN;
    }

    c = b + an / c;

    if (abs(c) < FPMIN) {
      c = FPMIN;
    }

    d = 1 / d;
    const del = d * c;
    h *= del;

    if (abs(del - 1) < EPS) {
      break;
    }
  }

  const lp = -x + a * Math.log(x) - logGamma(a);

  if (lp < -745.1332191019411) {
    return 0;
  }

  return Math.exp(lp) * h;
}

export function regularizedGammaP(a, x) {
  if (a <= 0 || x < 0) {
    return NaN;
  }

  if (x === 0) {
    return 0;
  }

  if (x < a + 1) {
    return _gammaSeries(a, x);
  }

  return 1 - _gammaContinuedFractionQ(a, x);
}

export function regularizedGammaQ(a, x) {
  if (a <= 0 || x < 0) {
    return NaN;
  }

  if (x === 0) {
    return 1;
  }

  if (x < a + 1) {
    return 1 - _gammaSeries(a, x);
  }

  return _gammaContinuedFractionQ(a, x);
}

export function erf(x) {
  if (!isFinite(x)) {
    return x > 0 ? 1 : -1;
  }

  if (x === 0) {
    return 0;
  }

  const s = x < 0 ? -1 : 1;
  return s * Math.sqrt(regularizedGammaP(0.5, x * x));
}

export function erfc(x) {
  if (!isFinite(x)) {
    return x > 0 ? 0 : 2;
  }

  if (x < 0) {
    return 2 - erfc(-x);
  }

  if (x === 0) {
    return 1;
  }

  return regularizedGammaQ(0.5, x * x);
}

const NQ_A = new Float64Array([
  -3.969683028665376e+01,
  2.209460984245205e+02,
  -2.759285104469687e+02,
  1.383577518672690e+02,
  -3.066479806614716e+01,
  2.506628277459239e+00
]);

const NQ_B = new Float64Array([
  -5.447609879822406e+01,
  1.615858368580409e+02,
  -1.556989798598866e+02,
  6.680131188771972e+01,
  -1.328068155288572e+01
]);

const NQ_C = new Float64Array([
  -7.784894002430293e-03,
  -3.223964580411365e-01,
  -2.400758277161838e+00,
  -2.549732578800792e+00,
  4.374664141464968e+00,
  2.938163982698783e+00
]);

const NQ_D = new Float64Array([
  7.784695709041462e-03,
  3.224671290700398e-01,
  2.445134137142996e+00,
  3.754408661907416e+00
]);

export function normalQuantile(p) {
  if (!isFinite(p) || p <= 0 || p >= 1) {
    return p <= 0 ? -Infinity : (p >= 1 ? Infinity : NaN);
  }

  const q = p - 0.5;

  if (abs(q) <= 0.425) {
    const r = 0.180625 - q * q;

    return (((((NQ_A[0] * r + NQ_A[1]) * r + NQ_A[2]) * r + NQ_A[3]) * r + NQ_A[4]) * r + NQ_A[5]) * q /
      ((((NQ_B[0] * r + NQ_B[1]) * r + NQ_B[2]) * r + NQ_B[3]) * r + NQ_B[4]) * r + 1;
  }

  let pp;

  if (q < 0) {
    pp = p;
  } else {
    pp = 1 - p;
  }

  const r = Math.sqrt(-2 * Math.log(pp));
  let value;

  if (r <= 5) {
    const s = r - 1.6;
    value = (((((NQ_C[0] * s + NQ_C[1]) * s + NQ_C[2]) * s + NQ_C[3]) * s + NQ_C[4]) * s + NQ_C[5]) /
      ((((NQ_D[0] * s + NQ_D[1]) * s + NQ_D[2]) * s + NQ_D[3]) * s + 1);
  } else {
    const s = r - 5;
    value = (((((NQ_C[0] * s + NQ_C[1]) * s + NQ_C[2]) * s + NQ_C[3]) * s + NQ_C[4]) * s + NQ_C[5]) /
      ((((NQ_D[0] * s + NQ_D[1]) * s + NQ_D[2]) * s + NQ_D[3]) * s + 1);
  }

  return q < 0 ? -value : value;
}

export function erfinv(p) {
  if (!isFinite(p)) {
    return NaN;
  }

  if (p <= -1) {
    return -Infinity;
  }

  if (p >= 1) {
    return Infinity;
  }

  return normalQuantile((p + 1) * 0.5) / SQRT_2;
}

export function erfcinv(y) {
  if (!isFinite(y)) {
    return NaN;
  }

  if (y <= 0) {
    return Infinity;
  }

  if (y >= 2) {
    return -Infinity;
  }

  return normalQuantile(1 - y * 0.5) / SQRT_2;
}

export function erfcx(x) {
  if (!isFinite(x)) {
    return x > 0 ? 0 : Infinity;
  }

  if (x < 0) {
    const ex = erfcx(-x);
    const xx = x * x;

    if (xx > 709.782712893384) {
      return Infinity;
    }

    return 2 * Math.exp(xx) - ex;
  }

  const e = erfc(x);

  if (e <= 0) {
    return 0;
  }

  const le = x * x + Math.log(e);

  if (le > 709.782712893384) {
    return Infinity;
  }

  if (le < -745.1332191019411) {
    return 0;
  }

  return Math.exp(le);
}

// ============================================================================
// 4. INCOMPLETE BETA
// ============================================================================
function _betaContinuedFraction(a, b, x) {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - qab * x / qap;

  if (abs(d) < FPMIN) {
    d = FPMIN;
  }

  d = 1 / d;
  let h = d;

  for (let m = 1; m < MAX_ITER; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));

    d = 1 + aa * d;

    if (abs(d) < FPMIN) {
      d = FPMIN;
    }

    c = 1 + aa / c;

    if (abs(c) < FPMIN) {
      c = FPMIN;
    }

    d = 1 / d;
    h *= d * c;

    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));

    d = 1 + aa * d;

    if (abs(d) < FPMIN) {
      d = FPMIN;
    }

    c = 1 + aa / c;

    if (abs(c) < FPMIN) {
      c = FPMIN;
    }

    d = 1 / d;
    const del = d * c;
    h *= del;

    if (abs(del - 1) < EPS) {
      break;
    }
  }

  return h;
}

export function regularizedIncompleteBeta(x, a, b) {
  if (x <= 0) {
    return 0;
  }

  if (x >= 1) {
    return 1;
  }

  if (a <= 0 || b <= 0) {
    return NaN;
  }

  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) +
    a * Math.log(x) + b * Math.log(1 - x)
  );

  if (x < (a + 1) / (a + b + 2)) {
    return bt * _betaContinuedFraction(a, b, x) / a;
  }

  return 1 - bt * _betaContinuedFraction(b, a, 1 - x) / b;
}

// ============================================================================
// 5. BESSEL FUNCTIONS
// ============================================================================
function _besselJ0Series(x) {
  const y = (x * x) * 0.25;
  let term = 1;
  let sum = 1;

  for (let k = 1; k < MAX_ITER; k++) {
    term *= -y / (k * k);
    sum += term;

    if (abs(term) < abs(sum) * 1e-15) {
      break;
    }
  }

  return sum;
}

function _besselJ1Series(x) {
  const xy = x * 0.5;
  const y = xy * xy;
  let term = 1;
  let sum = 1;

  for (let k = 1; k < MAX_ITER; k++) {
    term *= -y / (k * (k + 1));
    sum += term;

    if (abs(term) < abs(sum) * 1e-15) {
      break;
    }
  }

  return xy * sum;
}

function _besselJAsymptotic(nu, x) {
  const ax = abs(x);

  if (ax < EPS) {
    return 0;
  }

  const parity = (nu % 2) !== 0;
  const s = (x < 0 && parity) ? -1 : 1;
  const omega = ax - nu * HALF_PI - PI * 0.25;
  const mu = 4 * nu * nu;
  let a = 1;
  let p = 1;
  let q = 0;

  for (let k = 1; k <= 30; k++) {
    a *= (mu - (2 * k - 1) * (2 * k - 1)) / (8 * k * ax);

    if ((k & 1) === 0) {
      p += a;
    } else {
      q += a;
    }

    if (abs(a) < 1e-16) {
      break;
    }
  }

  const amp = Math.sqrt(2 / (PI * ax));

  return s * amp * (Math.cos(omega) * p - Math.sin(omega) * q);
}

export function besselJ0(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  const ax = abs(x);

  if (ax < 30) {
    return _besselJ0Series(x);
  }

  return _besselJAsymptotic(0, x);
}

export function besselJ1(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  const ax = abs(x);

  if (ax < 30) {
    return _besselJ1Series(x);
  }

  return _besselJAsymptotic(1, x);
}

export function besselJn(n, x) {
  n = n | 0;

  if (n < 0) {
    return ((n & 1) === 0 ? 1 : -1) * besselJn(-n, x);
  }

  if (n === 0) {
    return besselJ0(x);
  }

  if (n === 1) {
    return besselJ1(x);
  }

  if (!isFinite(x)) {
    return NaN;
  }

  if (x === 0) {
    return 0;
  }

  const ax = abs(x);
  const s = (x < 0 && (n & 1) !== 0) ? -1 : 1;

  if (ax > n + 20) {
    let jm1 = besselJ0(ax);
    let j = besselJ1(ax);

    for (let k = 1; k < n; k++) {
      const jp1 = (2 * k / ax) * j - jm1;
      jm1 = j;
      j = jp1;
    }

    return s * j;
  }

  const m = n + 40;
  let jp1 = 0;
  let j = 1;
  let result = 0;
  let evenSum = 0;

  for (let k = m; k >= 1; k--) {
    const jm1 = (2 * k / ax) * j - jp1;
    jp1 = j;
    j = jm1;

    if (k === n) {
      result = j;
    }

    if ((k & 1) === 0) {
      evenSum += j;
    }
  }

  const j0Calc = j;

  if (abs(j0Calc) < EPS) {
    return 0;
  }

  return s * result * (besselJ0(ax) / j0Calc);
}

export function besselY0(x) {
  if (!isFinite(x) || x <= 0) {
    return NaN;
  }

  if (x < 8) {
    const y = (x * x) * 0.25;
    const j0 = besselJ0(x);
    const logTerm = Math.log(x * 0.5) + EULER_GAMMA;
    let term = 1;
    let harmonic = 0;
    let sum = 0;

    for (let k = 1; k < MAX_ITER; k++) {
      term *= y / (k * k);
      harmonic += 1 / k;
      const signed = ((k & 1) === 1) ? harmonic * term : -harmonic * term;
      sum += signed;

      if (abs(signed) < abs(sum) * 1e-15) {
        break;
      }
    }

    return (TAU / PI) * 0.5 * (logTerm * j0 + sum);
  }

  const omega = x - PI * 0.25;
  const mu = 0;
  let a = 1;
  let p = 1;
  let q = 0;

  for (let k = 1; k <= 20; k++) {
    a *= (mu - (2 * k - 1) * (2 * k - 1)) / (8 * k * x);

    if ((k & 1) === 0) {
      p += a;
    } else {
      q += a;
    }
  }

  return Math.sqrt(2 / (PI * x)) * (Math.sin(omega) * p + Math.cos(omega) * q);
}

export function besselY1(x) {
  if (!isFinite(x) || x <= 0) {
    return NaN;
  }

  if (x < 0.5) {
    return -2 / (PI * x) + (x / PI) * (Math.log(x * 0.5) + EULER_GAMMA - 0.5);
  }

  if (x < 8) {
    const j1 = besselJ1(x);
    const logTerm = Math.log(x * 0.5) + EULER_GAMMA;
    return (2 / PI) * logTerm * j1 - 2 / (PI * x);
  }

  const omega = x - 3 * PI * 0.25;
  const mu = 4;
  let a = 1;
  let p = 1;
  let q = 0;

  for (let k = 1; k <= 20; k++) {
    a *= (mu - (2 * k - 1) * (2 * k - 1)) / (8 * k * x);

    if ((k & 1) === 0) {
      p += a;
    } else {
      q += a;
    }
  }

  return Math.sqrt(2 / (PI * x)) * (Math.sin(omega) * p + Math.cos(omega) * q);
}

export function besselYn(n, x) {
  n = n | 0;

  if (n < 0) {
    return ((n & 1) === 0 ? 1 : -1) * besselYn(-n, x);
  }

  if (n === 0) {
    return besselY0(x);
  }

  if (n === 1) {
    return besselY1(x);
  }

  if (!isFinite(x) || x <= 0) {
    return NaN;
  }

  let ym1 = besselY0(x);
  let y = besselY1(x);

  for (let k = 1; k < n; k++) {
    const yp1 = (2 * k / x) * y - ym1;
    ym1 = y;
    y = yp1;
  }

  return y;
}

export function besselI0(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  const ax = abs(x);

  if (ax < 20) {
    const y = (x * x) * 0.25;
    let term = 1;
    let sum = 1;

    for (let k = 1; k < MAX_ITER; k++) {
      term *= y / (k * k);
      sum += term;

      if (abs(term) < abs(sum) * 1e-15) {
        break;
      }
    }

    return sum;
  }

  const corr = 1 + 1 / (8 * ax) + 9 / (128 * ax * ax) + 225 / (3072 * ax * ax * ax);
  const lp = ax - 0.5 * Math.log(TAU * ax);

  if (lp > 709.782712893384) {
    return Infinity;
  }

  return Math.exp(lp) * corr;
}

export function besselI1(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  const ax = abs(x);
  const s = x < 0 ? -1 : 1;

  if (ax < 20) {
    const xy = x * 0.5;
    const y = xy * xy;
    let term = 1;
    let sum = 1;

    for (let k = 1; k < MAX_ITER; k++) {
      term *= y / (k * (k + 1));
      sum += term;

      if (abs(term) < abs(sum) * 1e-15) {
        break;
      }
    }

    return xy * sum;
  }

  const corr = 1 - 3 / (8 * ax) - 15 / (128 * ax * ax) - 315 / (3072 * ax * ax * ax);
  const lp = ax - 0.5 * Math.log(TAU * ax);

  if (lp > 709.782712893384) {
    return s * Infinity;
  }

  return s * Math.exp(lp) * corr;
}

export function besselK0(x) {
  if (!isFinite(x) || x <= 0) {
    return NaN;
  }

  if (x < 2) {
    const y = (x * x) * 0.25;
    const i0 = besselI0(x);
    let term = 1;
    let harmonic = 0;
    let sum = 0;

    for (let k = 1; k < MAX_ITER; k++) {
      term *= y / (k * k);
      harmonic += 1 / k;
      sum += harmonic * term;

      if (abs(harmonic * term) < abs(sum) * 1e-15) {
        break;
      }
    }

    return -Math.log(x * 0.5) * i0 + sum;
  }

  const corr = 1 - 1 / (8 * x) + 9 / (128 * x * x) - 225 / (3072 * x * x * x);
  const lp = -x - 0.5 * Math.log(TAU * x);

  if (lp < -745.1332191019411) {
    return 0;
  }

  return Math.exp(lp) * corr;
}

export function besselK1(x) {
  if (!isFinite(x) || x <= 0) {
    return NaN;
  }

  if (x < 2) {
    return 1 / x + 0.5 * x * (Math.log(x * 0.5) + EULER_GAMMA - 0.5);
  }

  const corr = 1 + 3 / (8 * x) - 15 / (128 * x * x) - 315 / (3072 * x * x * x);
  const lp = -x - 0.5 * Math.log(TAU * x);

  if (lp < -745.1332191019411) {
    return 0;
  }

  return Math.exp(lp) * corr;
}

// ============================================================================
// 6. AIRY FUNCTIONS
// ============================================================================
const AIRY_C1 = 1 / (Math.pow(3, 2 / 3) * gamma(2 / 3));
const AIRY_C2 = Math.pow(3, 1 / 3) / gamma(1 / 3);

function _airyFG(x) {
  let f = 1;
  let g = x;
  let tf = 1;
  let tg = x;
  const x3 = x * x * x;

  for (let k = 1; k < MAX_ITER; k++) {
    tf *= 3 * x3 / (k * (2 * k) * (2 * k - 1));
    tg *= 3 * x3 / (k * (2 * k + 1) * (2 * k));
    f += tf;
    g += tg;

    if (abs(tf) + abs(tg) < (abs(f) + abs(g)) * 1e-15) {
      break;
    }
  }

  _sf2[0] = f;
  _sf2[1] = g;
  return _sf2;
}

export function airyAi(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  if (x > 8) {
    const z = (2 / 3) * Math.pow(x, 1.5);
    const lp = -z - 0.25 * Math.log(z) - 0.5 * Math.log(PI);

    if (lp < -745.1332191019411) {
      return 0;
    }

    return Math.exp(lp) * (1 - 5 / (48 * z * z));
  }

  if (x < -8) {
    const ax = -x;
    const z = (2 / 3) * Math.pow(ax, 1.5);
    return Math.sin(z + PI / 6) / (SQRT_PI * Math.pow(ax, 0.25));
  }

  const fg = _airyFG(x);
  return AIRY_C1 * fg[0] - AIRY_C2 * fg[1];
}

export function airyBi(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  if (x > 8) {
    const z = (2 / 3) * Math.pow(x, 1.5);
    const lp = z - 0.25 * Math.log(z) - 0.5 * Math.log(PI);

    if (lp > 709.782712893384) {
      return Infinity;
    }

    return Math.exp(lp) * (1 + 5 / (48 * z * z));
  }

  if (x < -8) {
    const ax = -x;
    const z = (2 / 3) * Math.pow(ax, 1.5);
    return Math.cos(z + PI / 6) / (SQRT_PI * Math.pow(ax, 0.25));
  }

  const fg = _airyFG(x);
  return SQRT_3 * (AIRY_C1 * fg[0] + AIRY_C2 * fg[1]);
}

// ============================================================================
// 7. ORTHOGONAL POLYNOMIALS
// ============================================================================
export function legendreP(n, x) {
  n = n | 0;

  if (n < 0) {
    return legendreP(-n, x);
  }

  if (n === 0) {
    return 1;
  }

  if (n === 1) {
    return x;
  }

  let p0 = 1;
  let p1 = x;

  for (let k = 2; k <= n; k++) {
    const p2 = ((2 * k - 1) * x * p1 - (k - 1) * p0) / k;
    p0 = p1;
    p1 = p2;
  }

  return p1;
}

export function associatedLegendreP(l, m, x) {
  l = l | 0;
  m = m | 0;

  if (m < 0) {
    const f = ((l + m) > 0 ? 1 : -1) * gamma(l - m + 1) / gamma(l + m + 1);
    return f * associatedLegendreP(l, -m, x);
  }

  if (m > l) {
    return 0;
  }

  let pmm = 1;

  if (m > 0) {
    const somx2 = Math.sqrt(Math.max(0, (1 - x) * (1 + x)));
    let fact = 1;

    for (let i = 1; i <= m; i++) {
      pmm *= -fact * somx2;
      fact += 2;
    }
  }

  if (l === m) {
    return pmm;
  }

  let pmmp1 = x * (2 * m + 1) * pmm;

  if (l === m + 1) {
    return pmmp1;
  }

  let pll = 0;

  for (let ll = m + 2; ll <= l; ll++) {
    pll = (x * (2 * ll - 1) * pmmp1 - (ll + m - 1) * pmm) / (ll - m);
    pmm = pmmp1;
    pmmp1 = pll;
  }

  return pll;
}

export function hermiteH(n, x) {
  n = n | 0;

  if (n < 0) {
    return NaN;
  }

  if (n === 0) {
    return 1;
  }

  if (n === 1) {
    return 2 * x;
  }

  let h0 = 1;
  let h1 = 2 * x;

  for (let k = 2; k <= n; k++) {
    const h2 = 2 * x * h1 - 2 * (k - 1) * h0;
    h0 = h1;
    h1 = h2;
  }

  return h1;
}

export function laguerreL(n, x) {
  n = n | 0;

  if (n < 0) {
    return NaN;
  }

  if (n === 0) {
    return 1;
  }

  if (n === 1) {
    return 1 - x;
  }

  let l0 = 1;
  let l1 = 1 - x;

  for (let k = 2; k <= n; k++) {
    const l2 = ((2 * k - 1 - x) * l1 - (k - 1) * l0) / k;
    l0 = l1;
    l1 = l2;
  }

  return l1;
}

export function generalizedLaguerreL(n, alpha, x) {
  n = n | 0;

  if (n < 0) {
    return NaN;
  }

  if (n === 0) {
    return 1;
  }

  if (n === 1) {
    return 1 + alpha - x;
  }

  let l0 = 1;
  let l1 = 1 + alpha - x;

  for (let k = 2; k <= n; k++) {
    const l2 = ((2 * k - 1 + alpha - x) * l1 - (k - 1 + alpha) * l0) / k;
    l0 = l1;
    l1 = l2;
  }

  return l1;
}

export function chebyshevT(n, x) {
  n = n | 0;

  if (n < 0) {
    return chebyshevT(-n, x);
  }

  if (n === 0) {
    return 1;
  }

  if (n === 1) {
    return x;
  }

  let t0 = 1;
  let t1 = x;

  for (let k = 2; k <= n; k++) {
    const t2 = 2 * x * t1 - t0;
    t0 = t1;
    t1 = t2;
  }

  return t1;
}

export function chebyshevU(n, x) {
  n = n | 0;

  if (n < 0) {
    return 0;
  }

  if (n === 0) {
    return 1;
  }

  if (n === 1) {
    return 2 * x;
  }

  let u0 = 1;
  let u1 = 2 * x;

  for (let k = 2; k <= n; k++) {
    const u2 = 2 * x * u1 - u0;
    u0 = u1;
    u1 = u2;
  }

  return u1;
}

// ============================================================================
// 8. RIEMANN ZETA
// ============================================================================
function _zetaPositive(s) {
  if (s <= 1) {
    return Infinity;
  }

  const N = 20;
  let sum = 0;

  for (let n = 1; n < N; n++) {
    sum += Math.pow(n, -s);
  }

  sum += Math.pow(N, 1 - s) / (s - 1);
  sum += 0.5 * Math.pow(N, -s);
  sum += (s / 12) * Math.pow(N, -s - 1);
  sum -= (s * (s + 1) * (s + 2) / 720) * Math.pow(N, -s - 3);
  sum += (s * (s + 1) * (s + 2) * (s + 3) * (s + 4) / 30240) * Math.pow(N, -s - 5);

  return sum;
}

export function riemannZeta(s) {
  if (!isFinite(s)) {
    return NaN;
  }

  if (s === 1) {
    return Infinity;
  }

  if (s > 1) {
    return _zetaPositive(s);
  }

  if (s <= 0 && s === Math.floor(s) && (s % 2) === 0) {
    return 0;
  }

  const factor = Math.pow(2, s) * Math.pow(PI, s - 1) * Math.sin(PI * s / 2) * gamma(1 - s);
  return factor * _zetaPositive(1 - s);
}

// ============================================================================
// 9. LAMBERT W
// ============================================================================
function _lambertHalley(w, x) {
  for (let i = 0; i < 12; i++) {
    const ew = Math.exp(w);
    const we = w * ew;
    const diff = we - x;

    if (abs(diff) < EPS * (abs(we) + 1)) {
      break;
    }

    const denom = ew * (w + 1) - ((w + 2) * diff) / (2 * w + 2);

    if (abs(denom) < FPMIN) {
      break;
    }

    w -= diff / denom;
  }

  return w;
}

export function lambertW0(x) {
  if (!isFinite(x)) {
    return x === Infinity ? Infinity : NaN;
  }

  if (x < -1 / Math.E) {
    return NaN;
  }

  if (x === 0) {
    return 0;
  }

  if (x === -1 / Math.E) {
    return -1;
  }

  let w;

  if (x < 1) {
    w = x / (1 + x);
  } else {
    const lx = Math.log(x);
    w = lx - Math.log(lx);
  }

  return _lambertHalley(w, x);
}

export function lambertWm1(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  if (x < -1 / Math.E || x >= 0) {
    return NaN;
  }

  if (x === 0) {
    return -Infinity;
  }

  if (x === -1 / Math.E) {
    return -1;
  }

  let w;

  if (x > -0.1) {
    w = -1 - Math.sqrt(Math.max(0, -2 * (Math.E * x + 1)));
  } else {
    const l1 = Math.log(-x);
    const l2 = Math.log(-l1);
    w = l1 - l2;
  }

  w = _lambertHalley(w, x);

  if (w > -1) {
    w = -1 - abs(w + 1);
  }

  return w;
}

// ============================================================================
// 10. FRESNEL INTEGRALS
// ============================================================================
export function fresnelC(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  if (x === 0) {
    return 0;
  }

  const s = x < 0 ? -1 : 1;
  const ax = abs(x);

  if (ax < 2.5) {
    const pih = PI * 0.5;
    const x2 = ax * ax;
    const x4 = x2 * x2;
    let term = ax;
    let sum = term;

    for (let n = 1; n < MAX_ITER; n++) {
      term *= -pih * pih * x4 / ((2 * n) * (2 * n - 1)) * (4 * n - 3) / (4 * n + 1);
      sum += term;

      if (abs(term) < abs(sum) * 1e-15) {
        break;
      }
    }

    return s * sum;
  }

  const u = pih * ax * ax;
  const f = 1 / (PI * ax);
  const g = 1 / (PI * PI * ax * ax * ax);
  return s * (0.5 + f * Math.cos(u) + g * Math.sin(u));
}

export function fresnelS(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  if (x === 0) {
    return 0;
  }

  const s = x < 0 ? -1 : 1;
  const ax = abs(x);

  if (ax < 2.5) {
    const pih = PI * 0.5;
    const x2 = ax * ax;
    const x4 = x2 * x2;
    let term = pih * ax * x2 / 3;
    let sum = term;

    for (let n = 1; n < MAX_ITER; n++) {
      term *= -pih * pih * x4 / ((2 * n + 1) * (2 * n)) * (4 * n - 1) / (4 * n + 3);
      sum += term;

      if (abs(term) < abs(sum) * 1e-15) {
        break;
      }
    }

    return s * sum;
  }

  const u = pih * ax * ax;
  const f = 1 / (PI * ax);
  const g = 1 / (PI * PI * ax * ax * ax);
  return s * (0.5 + f * Math.sin(u) - g * Math.cos(u));
}

// ============================================================================
// 11. DAWSON INTEGRAL
// ============================================================================
export function dawson(x) {
  if (!isFinite(x)) {
    return NaN;
  }

  if (x === 0) {
    return 0;
  }

  const s = x < 0 ? -1 : 1;
  const ax = abs(x);

  if (ax < 2) {
    let term = ax;
    let sum = term;

    for (let n = 1; n < MAX_ITER; n++) {
      term *= -2 * ax * ax / (2 * n + 1);
      sum += term;

      if (abs(term) < abs(sum) * 1e-15) {
        break;
      }
    }

    return s * sum;
  }

  if (ax > 8) {
    const inv = 1 / ax;
    const inv2 = inv * inv;
    return s * (0.5 * inv + 0.25 * inv * inv2 + 0.375 * inv * inv2 * inv2 + 0.9375 * inv * inv2 * inv2 * inv2);
  }

  const x2 = ax * ax;
  let f = 1;
  let c = 1;
  let d = 1;

  for (let i = 1; i < MAX_ITER; i++) {
    const an = 2 * i * x2;
    const bn = 2 * i + 1;

    d = bn + an * d;

    if (abs(d) < FPMIN) {
      d = FPMIN;
    }

    c = bn + an / c;

    if (abs(c) < FPMIN) {
      c = FPMIN;
    }

    d = 1 / d;
    const del = c * d;
    f *= del;

    if (abs(del - 1) < EPS) {
      break;
    }
  }

  return s * ax / f;
}

// ============================================================================
// 12. ELLIPTIC INTEGRALS
// ============================================================================
const GL4_X = new Float64Array([
  0.0694318442029737,
  0.3304745525386656,
  0.6695254474613344,
  0.9305681557970262
]);

const GL4_W = new Float64Array([
  0.1739274225687269,
  0.3260725774312731,
  0.3260725774312731,
  0.1739274225687269
]);

function _integrate0x(f, x) {
  if (x === 0) {
    return 0;
  }

  let sum = 0;

  for (let i = 0; i < 4; i++) {
    sum += GL4_W[i] * f(x * GL4_X[i]);
  }

  return x * sum;
}

export function ellipticK(k) {
  if (!isFinite(k)) {
    return NaN;
  }

  const ak = abs(k);

  if (ak >= 1) {
    return ak === 1 ? Infinity : NaN;
  }

  let a = 1;
  let b = Math.sqrt(1 - ak * ak);
  let c = ak;
  let sum = 0;
  let power = 1;

  for (let i = 0; i < 64 && abs(c) > EPS; i++) {
    sum += power * c * c;
    const an = (a + b) * 0.5;
    const bn = Math.sqrt(a * b);
    c = (a - b) * 0.5;
    a = an;
    b = bn;
    power *= 2;
  }

  return PI / (2 * a);
}

export function ellipticE(k) {
  if (!isFinite(k)) {
    return NaN;
  }

  const ak = abs(k);

  if (ak > 1) {
    return NaN;
  }

  if (ak === 1) {
    return 1;
  }

  let a = 1;
  let b = Math.sqrt(1 - ak * ak);
  let c = ak;
  let sum = 0;
  let power = 1;

  for (let i = 0; i < 64 && abs(c) > EPS; i++) {
    sum += power * c * c;
    const an = (a + b) * 0.5;
    const bn = Math.sqrt(a * b);
    c = (a - b) * 0.5;
    a = an;
    b = bn;
    power *= 2;
  }

  const K = PI / (2 * a);
  return K * (1 - sum * 0.5);
}

export function ellipticF(phi, k) {
  if (!isFinite(phi) || !isFinite(k)) {
    return NaN;
  }

  const s = Math.sin(phi);

  if (s === 0) {
    return 0;
  }

  if (abs(s) === 1) {
    return sign(s) * ellipticK(k);
  }

  const k2 = k * k;
  const as = abs(s);

  const val = _integrate0x(function ellipticFIntegrand(t) {
    const t2 = t * t;
    const den = Math.sqrt(Math.max(EPS, (1 - t2) * (1 - k2 * t2)));
    return 1 / den;
  }, as);

  return sign(s) * val;
}

export function ellipticEIncomplete(phi, k) {
  if (!isFinite(phi) || !isFinite(k)) {
    return NaN;
  }

  const s = Math.sin(phi);

  if (s === 0) {
    return 0;
  }

  if (abs(s) === 1) {
    return sign(s) * ellipticE(k);
  }

  const k2 = k * k;
  const as = abs(s);

  const val = _integrate0x(function ellipticEIntegrand(t) {
    const t2 = t * t;
    return Math.sqrt(Math.max(0, (1 - k2 * t2) / Math.max(EPS, 1 - t2)));
  }, as);

  return sign(s) * val;
}

export function ellipticPi(n, phi, k) {
  if (!isFinite(n) || !isFinite(phi) || !isFinite(k)) {
    return NaN;
  }

  const s = Math.sin(phi);

  if (s === 0) {
    return 0;
  }

  const k2 = k * k;
  const as = abs(s);

  const val = _integrate0x(function ellipticPiIntegrand(t) {
    const t2 = t * t;
    const den = (1 - n * t2) * Math.sqrt(Math.max(EPS, (1 - t2) * (1 - k2 * t2)));

    if (abs(den) < EPS) {
      return NaN;
    }

    return 1 / den;
  }, as);

  return sign(s) * val;
}

// ============================================================================
// 13. SOA HELPERS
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

export function createSpecialVec2SOA(count, options) {
  options = options || {};
  return _tryCreateVec2SOA(count > 0 ? count | 0 : 0, options.ArrayType || getArrayType());
}

export function createSpecialVec3SOA(count, options) {
  options = options || {};
  return _tryCreateVec3SOA(count > 0 ? count | 0 : 0, options.ArrayType || getArrayType());
}

function _soaUnary(out, xs, count, fn) {
  count = count === undefined ? out.length : count | 0;

  for (let i = 0; i < count; i++) {
    out[i] = fn(xs[i]);
  }

  return out;
}

function _soaBinaryScalar(out, xs, scalar, count, fn) {
  count = count === undefined ? out.length : count | 0;

  for (let i = 0; i < count; i++) {
    out[i] = fn(xs[i], scalar);
  }

  return out;
}

function _soaBinaryArray(out, xs, ys, count, fn) {
  count = count === undefined ? out.length : count | 0;

  for (let i = 0; i < count; i++) {
    out[i] = fn(xs[i], ys[i]);
  }

  return out;
}

// ============================================================================
// 14. SOA BATCH FUNCTIONS
// ============================================================================
export function soaLogGamma(out, xs, count) {
  return _soaUnary(out, xs, count, logGamma);
}

export function soaGamma(out, xs, count) {
  return _soaUnary(out, xs, count, gamma);
}

export function soaDigamma(out, xs, count) {
  return _soaUnary(out, xs, count, digamma);
}

export function soaErf(out, xs, count) {
  return _soaUnary(out, xs, count, erf);
}

export function soaErfc(out, xs, count) {
  return _soaUnary(out, xs, count, erfc);
}

export function soaErfinv(out, xs, count) {
  return _soaUnary(out, xs, count, erfinv);
}

export function soaErfcinv(out, xs, count) {
  return _soaUnary(out, xs, count, erfcinv);
}

export function soaErfcx(out, xs, count) {
  return _soaUnary(out, xs, count, erfcx);
}

export function soaRegularizedGammaP(out, a, xs, count) {
  return _soaBinaryScalar(out, xs, a, count, function gammaPScalar(x) {
    return regularizedGammaP(a, x);
  });
}

export function soaRegularizedGammaQ(out, a, xs, count) {
  return _soaBinaryScalar(out, xs, a, count, function gammaQScalar(x) {
    return regularizedGammaQ(a, x);
  });
}

export function soaRegularizedIncompleteBeta(out, xs, a, b, count) {
  return _soaBinaryScalar(out, xs, 0, count, function betaScalar(x) {
    return regularizedIncompleteBeta(x, a, b);
  });
}

export function soaBesselJ0(out, xs, count) {
  return _soaUnary(out, xs, count, besselJ0);
}

export function soaBesselJ1(out, xs, count) {
  return _soaUnary(out, xs, count, besselJ1);
}

export function soaBesselJn(out, n, xs, count) {
  return _soaBinaryScalar(out, xs, n, count, function jnScalar(x) {
    return besselJn(n, x);
  });
}

export function soaBesselY0(out, xs, count) {
  return _soaUnary(out, xs, count, besselY0);
}

export function soaBesselY1(out, xs, count) {
  return _soaUnary(out, xs, count, besselY1);
}

export function soaBesselYn(out, n, xs, count) {
  return _soaBinaryScalar(out, xs, n, count, function ynScalar(x) {
    return besselYn(n, x);
  });
}

export function soaBesselI0(out, xs, count) {
  return _soaUnary(out, xs, count, besselI0);
}

export function soaBesselI1(out, xs, count) {
  return _soaUnary(out, xs, count, besselI1);
}

export function soaBesselK0(out, xs, count) {
  return _soaUnary(out, xs, count, besselK0);
}

export function soaBesselK1(out, xs, count) {
  return _soaUnary(out, xs, count, besselK1);
}

export function soaAiryAi(out, xs, count) {
  return _soaUnary(out, xs, count, airyAi);
}

export function soaAiryBi(out, xs, count) {
  return _soaUnary(out, xs, count, airyBi);
}

export function soaLegendreP(out, n, xs, count) {
  return _soaBinaryScalar(out, xs, n, count, function legendreScalar(x) {
    return legendreP(n, x);
  });
}

export function soaChebyshevT(out, n, xs, count) {
  return _soaBinaryScalar(out, xs, n, count, function chebTScalar(x) {
    return chebyshevT(n, x);
  });
}

export function soaChebyshevU(out, n, xs, count) {
  return _soaBinaryScalar(out, xs, n, count, function chebUScalar(x) {
    return chebyshevU(n, x);
  });
}

export function soaHermiteH(out, n, xs, count) {
  return _soaBinaryScalar(out, xs, n, count, function hermiteScalar(x) {
    return hermiteH(n, x);
  });
}

export function soaLaguerreL(out, n, xs, count) {
  return _soaBinaryScalar(out, xs, n, count, function laguerreScalar(x) {
    return laguerreL(n, x);
  });
}

export function soaRiemannZeta(out, xs, count) {
  return _soaUnary(out, xs, count, riemannZeta);
}

export function soaLambertW0(out, xs, count) {
  return _soaUnary(out, xs, count, lambertW0);
}

export function soaLambertWm1(out, xs, count) {
  return _soaUnary(out, xs, count, lambertWm1);
}

export function soaFresnelC(out, xs, count) {
  return _soaUnary(out, xs, count, fresnelC);
}

export function soaFresnelS(out, xs, count) {
  return _soaUnary(out, xs, count, fresnelS);
}

export function soaDawson(out, xs, count) {
  return _soaUnary(out, xs, count, dawson);
}

export function soaEllipticK(out, ks, count) {
  return _soaUnary(out, ks, count, ellipticK);
}

export function soaEllipticE(out, ks, count) {
  return _soaUnary(out, ks, count, ellipticE);
}

// ============================================================================
// 15. CHUNKED ASYNC SOA BATCHES
// ============================================================================
export async function soaUnaryChunked(out, xs, count, fn, cs, ye, budget) {
  count = count === undefined ? out.length : count | 0;

  await _chunkedBudget(count, cs, ye, budget, function soaUnaryChunk(start, end) {
    for (let i = start; i < end; i++) {
      out[i] = fn(xs[i]);
    }
  });

  return out;
}

export async function soaLogGammaChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, logGamma, cs, ye, budget);
}

export async function soaGammaChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, gamma, cs, ye, budget);
}

export async function soaDigammaChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, digamma, cs, ye, budget);
}

export async function soaErfChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, erf, cs, ye, budget);
}

export async function soaErfcChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, erfc, cs, ye, budget);
}

export async function soaErfinvChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, erfinv, cs, ye, budget);
}

export async function soaErfcinvChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, erfcinv, cs, ye, budget);
}

export async function soaErfcxChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, erfcx, cs, ye, budget);
}

export async function soaBesselJ0Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, besselJ0, cs, ye, budget);
}

export async function soaBesselJ1Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, besselJ1, cs, ye, budget);
}

export async function soaBesselY0Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, besselY0, cs, ye, budget);
}

export async function soaBesselY1Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, besselY1, cs, ye, budget);
}

export async function soaBesselI0Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, besselI0, cs, ye, budget);
}

export async function soaBesselI1Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, besselI1, cs, ye, budget);
}

export async function soaBesselK0Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, besselK0, cs, ye, budget);
}

export async function soaBesselK1Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, besselK1, cs, ye, budget);
}

export async function soaAiryAiChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, airyAi, cs, ye, budget);
}

export async function soaAiryBiChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, airyBi, cs, ye, budget);
}

export async function soaRiemannZetaChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, riemannZeta, cs, ye, budget);
}

export async function soaLambertW0Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, lambertW0, cs, ye, budget);
}

export async function soaLambertWm1Chunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, lambertWm1, cs, ye, budget);
}

export async function soaFresnelCChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, fresnelC, cs, ye, budget);
}

export async function soaFresnelSChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, fresnelS, cs, ye, budget);
}

export async function soaDawsonChunked(out, xs, count, cs, ye, budget) {
  return soaUnaryChunked(out, xs, count, dawson, cs, ye, budget);
}

export async function soaEllipticKChunked(out, ks, count, cs, ye, budget) {
  return soaUnaryChunked(out, ks, count, ellipticK, cs, ye, budget);
}

export async function soaEllipticEChunked(out, ks, count, cs, ye, budget) {
  return soaUnaryChunked(out, ks, count, ellipticE, cs, ye, budget);
}

// ============================================================================
// 16. SCRATCH POOL
// ============================================================================
export class SpecialFunctionScratch {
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
    const pool = SpecialFunctionScratch._warm;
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
      s = new SpecialFunctionScratch(0);
    }

    s.ensure(size || 0, floats || 2, ints || 2);
    return s;
  }

  static release(s) {
    if (!s) {
      return;
    }

    const pool = SpecialFunctionScratch._warm;

    if (pool.length < SpecialFunctionScratch.MAX_POOLED) {
      pool.push(s);
    }
  }

  static resetWarmPool() {
    SpecialFunctionScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      SpecialFunctionScratch._warm.push(new SpecialFunctionScratch(256));
    }
  }
}

SpecialFunctionScratch._warm = [];
SpecialFunctionScratch.MAX_POOLED = 16;

(function warmSpecialFunctionScratch() {
  for (let i = 0; i < 4; i++) {
    SpecialFunctionScratch._warm.push(new SpecialFunctionScratch(256));
  }
})();

export function createSpecialFunctionScratchPool(capacity) {
  return createPool(
    function createSpecialFunctionScratchFactory() {
      return new SpecialFunctionScratch(0);
    },
    capacity || 16,
    function resetSpecialFunctionScratch(s) {
      s.reset();
    }
  );
}

const _specialFunctionScratchPool = createSpecialFunctionScratchPool(16);

export function acquireSpecialFunctionScratch(size, floats, ints) {
  const s = _specialFunctionScratchPool.acquire();
  s.ensure(size || 0, floats || 2, ints || 2);
  return s;
}

export function releaseSpecialFunctionScratch(s) {
  if (s) {
    _specialFunctionScratchPool.release(s);
  }
}

// ============================================================================
// 17. BATCH STATE
// ============================================================================
export class SpecialFunctionBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = count > 0 ? count | 0 : 0;
    this._dtype = options.ArrayType || getArrayType();

    this.xs = new this._dtype(this.count);
    this.ys = new this._dtype(this.count);
    this.zs = new this._dtype(this.count);
    this.out = new this._dtype(this.count);
    this.outAux = new this._dtype(this.count);

    this._tracked = options.track !== false;

    if (this._tracked) {
      trackSpecial(this);
    }
  }

  setInputs(x, y, z, count) {
    count = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < count; i++) {
      this.xs[i] = x[i];
      this.ys[i] = y ? y[i] : 0;
      this.zs[i] = z ? z[i] : 0;
    }

    return this;
  }

  setInputsSOA(soa, count) {
    count = count === undefined ? this.count : Math.min(count | 0, this.count, soa.count);
    const sx = soa.x;
    const sy = soa.y;
    const sz = soa.z;

    for (let i = 0; i < count; i++) {
      this.xs[i] = sx[i];
      this.ys[i] = sy ? sy[i] : 0;
      this.zs[i] = sz ? sz[i] : 0;
    }

    return this;
  }

  setScalarInputs(x, y, z, count) {
    count = count === undefined ? this.count : Math.min(count | 0, this.count);
    const xv = safeNumber(x, 0);
    const yv = safeNumber(y, 0);
    const zv = safeNumber(z, 0);

    this.xs.fill(xv, 0, count);
    this.ys.fill(yv, 0, count);
    this.zs.fill(zv, 0, count);

    return this;
  }

  logGamma() {
    return soaLogGamma(this.out, this.xs, this.count);
  }

  gamma() {
    return soaGamma(this.out, this.xs, this.count);
  }

  digamma() {
    return soaDigamma(this.out, this.xs, this.count);
  }

  erf() {
    return soaErf(this.out, this.xs, this.count);
  }

  erfc() {
    return soaErfc(this.out, this.xs, this.count);
  }

  erfinv() {
    return soaErfinv(this.out, this.xs, this.count);
  }

  erfcinv() {
    return soaErfcinv(this.out, this.xs, this.count);
  }

  erfcx() {
    return soaErfcx(this.out, this.xs, this.count);
  }

  regularizedGammaP(a) {
    return soaRegularizedGammaP(this.out, a, this.xs, this.count);
  }

  regularizedGammaQ(a) {
    return soaRegularizedGammaQ(this.out, a, this.xs, this.count);
  }

  regularizedIncompleteBeta(a, b) {
    return soaRegularizedIncompleteBeta(this.out, this.xs, a, b, this.count);
  }

  besselJ0() {
    return soaBesselJ0(this.out, this.xs, this.count);
  }

  besselJ1() {
    return soaBesselJ1(this.out, this.xs, this.count);
  }

  besselJn(n) {
    return soaBesselJn(this.out, n, this.xs, this.count);
  }

  besselY0() {
    return soaBesselY0(this.out, this.xs, this.count);
  }

  besselY1() {
    return soaBesselY1(this.out, this.xs, this.count);
  }

  besselYn(n) {
    return soaBesselYn(this.out, n, this.xs, this.count);
  }

  besselI0() {
    return soaBesselI0(this.out, this.xs, this.count);
  }

  besselI1() {
    return soaBesselI1(this.out, this.xs, this.count);
  }

  besselK0() {
    return soaBesselK0(this.out, this.xs, this.count);
  }

  besselK1() {
    return soaBesselK1(this.out, this.xs, this.count);
  }

  airyAi() {
    return soaAiryAi(this.out, this.xs, this.count);
  }

  airyBi() {
    return soaAiryBi(this.out, this.xs, this.count);
  }

  legendreP(n) {
    return soaLegendreP(this.out, n, this.xs, this.count);
  }

  chebyshevT(n) {
    return soaChebyshevT(this.out, n, this.xs, this.count);
  }

  chebyshevU(n) {
    return soaChebyshevU(this.out, n, this.xs, this.count);
  }

  hermiteH(n) {
    return soaHermiteH(this.out, n, this.xs, this.count);
  }

  laguerreL(n) {
    return soaLaguerreL(this.out, n, this.xs, this.count);
  }

  riemannZeta() {
    return soaRiemannZeta(this.out, this.xs, this.count);
  }

  lambertW0() {
    return soaLambertW0(this.out, this.xs, this.count);
  }

  lambertWm1() {
    return soaLambertWm1(this.out, this.xs, this.count);
  }

  fresnelC() {
    return soaFresnelC(this.out, this.xs, this.count);
  }

  fresnelS() {
    return soaFresnelS(this.out, this.xs, this.count);
  }

  dawson() {
    return soaDawson(this.out, this.xs, this.count);
  }

  ellipticK() {
    return soaEllipticK(this.out, this.xs, this.count);
  }

  ellipticE() {
    return soaEllipticE(this.out, this.xs, this.count);
  }

  async logGammaChunked(cs, ye, budget) {
    await soaLogGammaChunked(this.out, this.xs, this.count, cs, ye, budget);
    return this;
  }

  async gammaChunked(cs, ye, budget) {
    await soaGammaChunked(this.out, this.xs, this.count, cs, ye, budget);
    return this;
  }

  async erfChunked(cs, ye, budget) {
    await soaErfChunked(this.out, this.xs, this.count, cs, ye, budget);
    return this;
  }

  async erfcChunked(cs, ye, budget) {
    await soaErfcChunked(this.out, this.xs, this.count, cs, ye, budget);
    return this;
  }

  async besselJ0Chunked(cs, ye, budget) {
    await soaBesselJ0Chunked(this.out, this.xs, this.count, cs, ye, budget);
    return this;
  }

  async airyAiChunked(cs, ye, budget) {
    await soaAiryAiChunked(this.out, this.xs, this.count, cs, ye, budget);
    return this;
  }

  uploadTo(attr, channel, options) {
    return syncSpecialBatchAttribute(attr, this, channel || "out", this.count, options);
  }

  reset() {
    this.xs.fill(0);
    this.ys.fill(0);
    this.zs.fill(0);
    this.out.fill(0);
    this.outAux.fill(0);
    return this;
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    const n = this.count;
    const names = ["xs", "ys", "zs", "out", "outAux"];

    for (let i = 0; i < names.length; i++) {
      const old = this[names[i]];
      const next = new T(n);
      next.set(old);
      this[names[i]] = next;
    }

    this._dtype = T;
    return this;
  }

  toTransferable() {
    return specialBatchToTransferable(this);
  }

  stats() {
    return {
      count: this.count,
      precision: this._dtype === Float64Array
        ? "f64"
        : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    if (this._tracked) {
      untrackSpecial(this);
      this._tracked = false;
    }

    return this;
  }
}

export function createSpecialBatch(count, options) {
  return new SpecialFunctionBatchState(count, options);
}

// ============================================================================
// 18. TRANSFERABLE WORKER PACKETS
// ============================================================================
export function specialBatchToTransferable(state) {
  const n = state.count | 0;
  const code = _valueTypeCode(state.out);
  const bpe = code === VT_F64 ? 8 : (code === VT_F16 ? 2 : 4);
  const floatBytes = n * bpe;
  const total = SF_HEADER_BYTES + floatBytes * 5;
  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, SF_HEADER_INTS);

  header[0] = SF_MAGIC;
  header[1] = SF_VERSION;
  header[2] = n;
  header[3] = code;
  header[4] = 0;
  header[5] = 0;
  header[6] = 0;
  header[7] = 0;

  const T = _ctorForCode(code);
  let off = SF_HEADER_BYTES;

  new T(buffer, off, n).set(state.xs); off += floatBytes;
  new T(buffer, off, n).set(state.ys); off += floatBytes;
  new T(buffer, off, n).set(state.zs); off += floatBytes;
  new T(buffer, off, n).set(state.out); off += floatBytes;
  new T(buffer, off, n).set(state.outAux); off += floatBytes;

  return {
    buffer: buffer,
    count: n,
    valueType: code,
    transferable: [buffer]
  };
}

export function specialBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, SF_HEADER_INTS);

  if (header[0] !== SF_MAGIC) {
    throw new Error("specialBatchFromTransferable: bad magic");
  }

  if (header[1] !== SF_VERSION) {
    throw new Error("specialBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const code = header[3];
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;

  const state = new SpecialFunctionBatchState(n, opts);
  const floatBytes = n * (code === VT_F64 ? 8 : (code === VT_F16 ? 2 : 4));
  let off = SF_HEADER_BYTES;

  state.xs.set(new T(buffer, off, n)); off += floatBytes;
  state.ys.set(new T(buffer, off, n)); off += floatBytes;
  state.zs.set(new T(buffer, off, n)); off += floatBytes;
  state.out.set(new T(buffer, off, n)); off += floatBytes;
  state.outAux.set(new T(buffer, off, n)); off += floatBytes;

  return state;
}

// ============================================================================
// 19. GPU ATTRIBUTE BRIDGE (three.js r185)
// ============================================================================
export function flagSpecialUpload(attr, count, itemSize) {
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

export function syncSpecialAttribute(attr, array, count, options) {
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

  flagSpecialUpload(attr, count, st);
  return count;
}

export function syncSpecialSOA(attr, soa, count, options) {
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

  flagSpecialUpload(attr, count, st);
  return count;
}

export function syncSpecialBatchAttribute(attr, batch, channel, count, options) {
  channel = channel || "out";
  count = count === undefined ? batch.count : count | 0;

  if (channel === "xs") {
    return syncSpecialAttribute(attr, batch.xs, count, options);
  }

  if (channel === "ys") {
    return syncSpecialAttribute(attr, batch.ys, count, options);
  }

  if (channel === "zs") {
    return syncSpecialAttribute(attr, batch.zs, count, options);
  }

  if (channel === "outAux") {
    return syncSpecialAttribute(attr, batch.outAux, count, options);
  }

  return syncSpecialAttribute(attr, batch.out, count, options);
}

// ============================================================================
// 20. PROGRESSIVE STREAMS
// ============================================================================
export function createSpecialFunctionStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 4096;
  const scheduler = createFixedStepScheduler(options.hz || 60, function specialFixedStep() {
    if (typeof generator === "function") {
      generator(batch, chunkSize);
    }
  }, options.maxSteps || 8);

  return {
    batch: batch,
    scheduler: scheduler,
    step: function specialStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function specialStreamReset() {
      scheduler.reset();
      return this;
    }
  };
}

// ============================================================================
// 21. NAMESPACES / EXPORTS
// ============================================================================
export const gammaFamily = {
  logGamma: logGamma,
  gamma: gamma,
  factorial: factorial,
  logBinomial: logBinomial,
  binomial: binomial,
  pochhammer: pochhammer,
  logBeta: logBeta,
  beta: beta,
  digamma: digamma,
  polygamma: polygamma
};

export const incompleteGamma = {
  P: regularizedGammaP,
  Q: regularizedGammaQ
};

export const errorFunctions = {
  erf: erf,
  erfc: erfc,
  erfinv: erfinv,
  erfcinv: erfcinv,
  erfcx: erfcx,
  normalQuantile: normalQuantile
};

export const incompleteBeta = {
  regularized: regularizedIncompleteBeta
};

export const bessel = {
  J0: besselJ0,
  J1: besselJ1,
  Jn: besselJn,
  Y0: besselY0,
  Y1: besselY1,
  Yn: besselYn,
  I0: besselI0,
  I1: besselI1,
  K0: besselK0,
  K1: besselK1
};

export const airy = {
  Ai: airyAi,
  Bi: airyBi
};

export const orthogonal = {
  legendreP: legendreP,
  associatedLegendreP: associatedLegendreP,
  hermiteH: hermiteH,
  laguerreL: laguerreL,
  generalizedLaguerreL: generalizedLaguerreL,
  chebyshevT: chebyshevT,
  chebyshevU: chebyshevU
};

export const zeta = {
  riemann: riemannZeta
};

export const lambert = {
  W0: lambertW0,
  Wm1: lambertWm1
};

export const fresnel = {
  C: fresnelC,
  S: fresnelS
};

export const dawsonIntegral = {
  F: dawson
};

export const elliptic = {
  K: ellipticK,
  E: ellipticE,
  F: ellipticF,
  EIncomplete: ellipticEIncomplete,
  Pi: ellipticPi
};

export const soa = {
  createVec2: createSpecialVec2SOA,
  createVec3: createSpecialVec3SOA,
  logGamma: soaLogGamma,
  gamma: soaGamma,
  digamma: soaDigamma,
  erf: soaErf,
  erfc: soaErfc,
  erfinv: soaErfinv,
  erfcinv: soaErfcinv,
  erfcx: soaErfcx,
  regularizedGammaP: soaRegularizedGammaP,
  regularizedGammaQ: soaRegularizedGammaQ,
  regularizedIncompleteBeta: soaRegularizedIncompleteBeta,
  besselJ0: soaBesselJ0,
  besselJ1: soaBesselJ1,
  besselJn: soaBesselJn,
  besselY0: soaBesselY0,
  besselY1: soaBesselY1,
  besselYn: soaBesselYn,
  besselI0: soaBesselI0,
  besselI1: soaBesselI1,
  besselK0: soaBesselK0,
  besselK1: soaBesselK1,
  airyAi: soaAiryAi,
  airyBi: soaAiryBi,
  legendreP: soaLegendreP,
  chebyshevT: soaChebyshevT,
  chebyshevU: soaChebyshevU,
  hermiteH: soaHermiteH,
  laguerreL: soaLaguerreL,
  riemannZeta: soaRiemannZeta,
  lambertW0: soaLambertW0,
  lambertWm1: soaLambertWm1,
  fresnelC: soaFresnelC,
  fresnelS: soaFresnelS,
  dawson: soaDawson,
  ellipticK: soaEllipticK,
  ellipticE: soaEllipticE
};

export const soaChunked = {
  unary: soaUnaryChunked,
  logGamma: soaLogGammaChunked,
  gamma: soaGammaChunked,
  digamma: soaDigammaChunked,
  erf: soaErfChunked,
  erfc: soaErfcChunked,
  erfinv: soaErfinvChunked,
  erfcinv: soaErfcinvChunked,
  erfcx: soaErfcxChunked,
  besselJ0: soaBesselJ0Chunked,
  besselJ1: soaBesselJ1Chunked,
  besselY0: soaBesselY0Chunked,
  besselY1: soaBesselY1Chunked,
  besselI0: soaBesselI0Chunked,
  besselI1: soaBesselI1Chunked,
  besselK0: soaBesselK0Chunked,
  besselK1: soaBesselK1Chunked,
  airyAi: soaAiryAiChunked,
  airyBi: soaAiryBiChunked,
  riemannZeta: soaRiemannZetaChunked,
  lambertW0: soaLambertW0Chunked,
  lambertWm1: soaLambertWm1Chunked,
  fresnelC: soaFresnelCChunked,
  fresnelS: soaFresnelSChunked,
  dawson: soaDawsonChunked,
  ellipticK: soaEllipticKChunked,
  ellipticE: soaEllipticEChunked
};

export const pools = {
  Scratch: SpecialFunctionScratch,
  createScratchPool: createSpecialFunctionScratchPool,
  acquireScratch: acquireSpecialFunctionScratch,
  releaseScratch: releaseSpecialFunctionScratch
};

export const states = {
  Batch: SpecialFunctionBatchState,
  createBatch: createSpecialBatch,
  track: trackSpecial,
  untrack: untrackSpecial,
  clearTracked: clearTrackedSpecial,
  getTracked: getTrackedSpecial,
  migrate: migrateSpecial,
  migrateAll: migrateAllSpecialStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const transfer = {
  toTransferable: specialBatchToTransferable,
  fromTransferable: specialBatchFromTransferable
};

export const gpu = {
  flagUpload: flagSpecialUpload,
  syncAttribute: syncSpecialAttribute,
  syncSOA: syncSpecialSOA,
  syncBatch: syncSpecialBatchAttribute
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createSpecialFunctionStream: createSpecialFunctionStream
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
  utils: utils
};

export const namespace = {
  gammaFamily: gammaFamily,
  incompleteGamma: incompleteGamma,
  errorFunctions: errorFunctions,
  incompleteBeta: incompleteBeta,
  bessel: bessel,
  airy: airy,
  orthogonal: orthogonal,
  zeta: zeta,
  lambert: lambert,
  fresnel: fresnel,
  dawsonIntegral: dawsonIntegral,
  elliptic: elliptic,
  soa: soa,
  soaChunked: soaChunked,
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
  gammaFamily,
  incompleteGamma,
  errorFunctions,
  incompleteBeta,
  bessel,
  airy,
  orthogonal,
  zeta,
  lambert,
  fresnel,
  dawsonIntegral,
  elliptic,
  soa,
  soaChunked,
  pools,
  states,
  precision,
  transfer,
  gpu,
  animation,
  math,
  namespace,
  SpecialFunctionScratch,
  SpecialFunctionBatchState,
  createSpecialBatch,
  createSpecialVec2SOA,
  createSpecialVec3SOA,
  createSpecialFunctionScratchPool,
  acquireSpecialFunctionScratch,
  releaseSpecialFunctionScratch,
  createSpecialFunctionStream,
  createFixedStepScheduler,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  trackSpecial,
  untrackSpecial,
  clearTrackedSpecial,
  getTrackedSpecial,
  migrateSpecial,
  migrateAllSpecialStates,
  specialBatchToTransferable,
  specialBatchFromTransferable,
  flagSpecialUpload,
  syncSpecialAttribute,
  syncSpecialSOA,
  syncSpecialBatchAttribute,
  logGamma,
  gamma,
  factorial,
  logBinomial,
  binomial,
  pochhammer,
  logBeta,
  beta,
  digamma,
  polygamma,
  regularizedGammaP,
  regularizedGammaQ,
  erf,
  erfc,
  erfinv,
  erfcinv,
  erfcx,
  normalQuantile,
  regularizedIncompleteBeta,
  besselJ0,
  besselJ1,
  besselJn,
  besselY0,
  besselY1,
  besselYn,
  besselI0,
  besselI1,
  besselK0,
  besselK1,
  airyAi,
  airyBi,
  legendreP,
  associatedLegendreP,
  hermiteH,
  laguerreL,
  generalizedLaguerreL,
  chebyshevT,
  chebyshevU,
  riemannZeta,
  lambertW0,
  lambertWm1,
  fresnelC,
  fresnelS,
  dawson,
  ellipticK,
  ellipticE,
  ellipticF,
  ellipticEIncomplete,
  ellipticPi
};

