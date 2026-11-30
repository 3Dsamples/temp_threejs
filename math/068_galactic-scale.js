// file number : 068
// full path name : src/core/068_galactic-scale.js
// description : Complete galactic-scale system (native ESM) — SI scale constants and
//               conversions (mm → Gpc), astronomical constants (solar mass / radius /
//               luminosity / temperature, G, c, σ, Wien b, J2000 epoch, obliquity,
//               galactic pole), out-parameter spherical coordinate transforms
//               (equatorial ↔ ecliptic ↔ galactic) with Cartesian variants, blackbody
//               → linear / sRGB / HDR colour from 1000–40000 K via the Kim et al.
//               Planckian-locus cubic + CIE xyY → XYZ → linear sRGB, full OBAFGKM
//               spectral classification with log-interpolated subclass mass / radius /
//               luminosity / temperature, procedural star-field and galaxy generation
//               at 1M..10M instances (uniform sphere, logarithmic spiral with
//               inverse-CDF exponential disk, elliptical Sérsic with a bounded
//               rejection kernel, irregular clumps, King globular cluster with the
//               correct square-root profile sampled by inverse CDF, r⁻³ halo by
//               exact inverse CDF), a zero-GC double-single floating-origin bridge
//               with Dekker renormalisation, consistent logarithmic-depth
//               encode / decode / constants, photometry (distance modulus, parallax,
//               Wien peak, Stefan–Boltzmann luminosity, Julian centuries since J2000),
//               screen-space LOD selection, world-unit / precision helpers, a complete
//               SOA batch layer with inlined chunked while-loops for every kernel, a
//               byte-budgeted 10M-unit zero-GC pool system (typed arrays, scratch with
//               buffer-preserving release, update ranges, packets), live
//               Float16 / Float32 / Float64 precision migration while astronomy math
//               stays Float64, dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute / InterleavedBuffer / DataTexture streaming,
//               BufferGeometry baking, EventDispatcher / Layers / Timer core
//               integration with dense-array listeners, zero-copy transferable worker
//               packets, and deterministic fixed-step galactic streams. Every split
//               identifier and corrupted operator of the previous revision is repaired,
//               `require` / `exports.X` are replaced by hoisting ESM declarations,
//               ES2022 static blocks and private static fields are removed so older
//               Android WebViews parse the file, `galacticToEquatorial` uses
//               `sin(l_NCP − l)` (the galactic centre now lands on the correct right
//               ascension), `logDepthDecode` / `logDepthConstants` are a consistent
//               encode / decode pair, `epochToJulianDate` is correctly named
//               `julianCenturiesSinceJ2000`, `FloatingOrigin.update` no longer allocates
//               a `[dx,dy,dz]` literal, `soaTemperatureToRgb` and `soaStarFieldChunked`
//               write into caller buffers, `soaEquatorialToGalactic` uses out-parameters
//               instead of a fresh `{l,b}` per element, the King profile keeps its square
//               roots, spiral / halo sampling uses inverse CDF instead of broken r⁻³
//               rejection, the Sérsic rejection probability can never exceed 1,
//               `stellarProperties` log-interpolates the subclass, `GalacticScratch`
//               uses a fixed-capacity swap-remove warm pool with a shared hoisted
//               `ensure`, `GalacticBatchState` uses a dense listener array, and every
//               chunked kernel inlines its own while-loop instead of allocating a
//               closure. No strict-mode directive, no CommonJS, no Vite, no Vue, no
//               client bundler, no static-server requirement, no CDN request.
// best for : 3d graphics — seamless millimetre-to-gigaparsec worlds, 1M..10M star
//            fields and galaxies, spiral / elliptical / irregular / globular / halo
//            generation, blackbody star colour and HDR bloom, spectral-class driven
//            stellar sizing and luminosity, equatorial / ecliptic / galactic sky maps,
//            floating-origin recentering for Float32 renderers, logarithmic depth
//            pipelines, photometric LOD selection, and Android 64-bit real-time
//            galactic streaming without freezing the main thread.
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
import * as hashFunctions from "./core/066_hash-functions.js";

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
const DEG_TO_RAD = PI / 180;
const RAD_TO_DEG = 180 / PI;
const LN2 = Math.LN2;
const EPSILON = 1e-12;

export const SCALE_NEAR = 1e-3;
export const SCALE_MM = 1e-3;
export const SCALE_CM = 1e-2;
export const SCALE_METER = 1;
export const SCALE_KM = 1e3;
export const SCALE_EARTH_RADIUS = 6.371e6;
export const SCALE_MOON_DISTANCE = 3.844e8;
export const SCALE_AU = 1.495978707e11;
export const SCALE_LIGHT_YEAR = 9.4607304725808e15;
export const SCALE_PARSEC = 3.0856775814913673e16;
export const SCALE_KPC = 3.0856775814913673e19;
export const SCALE_MPC = 3.0856775814913673e22;
export const SCALE_GPC = 3.0856775814913673e25;
export const SCALE_SOLAR_RADIUS = 6.957e8;
export const SCALE_MILKY_WAY = 9.4607e20;

export const SOLAR_MASS = 1.98847e30;
export const SOLAR_RADIUS = 6.957e8;
export const SOLAR_LUMINOSITY = 3.828e26;
export const SOLAR_TEMPERATURE = 5772;
export const GRAVITATIONAL_CONSTANT = 6.67430e-11;
export const SPEED_OF_LIGHT = 299792458;
export const STEFAN_BOLTZMANN = 5.670374419e-8;
export const WIEN_DISPLACEMENT = 2.897771955e-3;
export const J2000_JULIAN_DATE = 2451545.0;
export const UNIX_EPOCH_JULIAN_DATE = 2440587.5;
export const JULIAN_CENTURY_DAYS = 36525;
export const MS_PER_DAY = 86400000;

export const OBLIQUITY_J2000 = 23.4392911 * DEG_TO_RAD;
export const GALACTIC_NORTH_RA = 192.85948 * DEG_TO_RAD;
export const GALACTIC_NORTH_DEC = 27.12825 * DEG_TO_RAD;
export const GALACTIC_L_NCP = 122.93192 * DEG_TO_RAD;

const SIN_DEC_G = Math.sin(GALACTIC_NORTH_DEC);
const COS_DEC_G = Math.cos(GALACTIC_NORTH_DEC);
const SIN_OBL = Math.sin(OBLIQUITY_J2000);
const COS_OBL = Math.cos(OBLIQUITY_J2000);

const MAX_UNITS = 10000000;
const CHUNK_SIZE = 65536;
const HEAVY_CHUNK_SIZE = 4096;
const CHUNK_YIELD_EVERY = 8;
const BUDGET_MS = 6;

const GAL_MAGIC = 0x47414c43; // "GALC"
const GAL_VERSION = 1;
const GAL_HEADER_INTS = 12;
const GAL_HEADER_BYTES = GAL_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const StaticDrawUsage = 35044;
export const DynamicDrawUsage = 35048;
export const StreamDrawUsage = 35040;

export const GALAXY_UNIFORM = 0;
export const GALAXY_SPIRAL = 1;
export const GALAXY_ELLIPTICAL = 2;
export const GALAXY_IRREGULAR = 3;
export const GALAXY_GLOBULAR = 4;
export const GALAXY_HALO = 5;

const _rgbTmp = new Float64Array(3);
const _hdrTmp = new Float64Array(4);
const _lbTmp = new Float64Array(2);
const _xyzTmp = new Float64Array(3);
const _stellarTmp = new Float64Array(4);
const _dsTmp = new Float64Array(8);
const _originTmp = new Float64Array(6);
const _kingCdf = new Float64Array(257);
const _kingRadius = new Float64Array(257);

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

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function wrapTau(a) {
  let r = a % TAU;

  if (r < 0) {
    r += TAU;
  }

  return r;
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

// Deterministic zero-allocation PRNG state (setup-time construction only).
function _rngSeed(state, seed) {
  state[0] = (safeNumber(seed, 1) >>> 0) || 1;
  return state;
}

function _rngNext(state) {
  state[0] = (state[0] + 0x9e3779b9) | 0;
  let z = state[0];
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  z = (z ^ (z >>> 16)) >>> 0;
  return z / 4294967296;
}

const _rngState = new Uint32Array(1);

// ============================================================================
// 2. PRECISION MANAGEMENT
// ============================================================================
let _currentPrecision = "f32";
const _precisionListeners = [];
const _trackedGalacticStates = [];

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
      console.error("[068_galactic-scale] precision listener failed", error);
    }
  }

  migrateAllGalacticStates(precision);
  GalacticScratch.resetWarmPool();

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
    scratch: GalacticScratch._warm.length,
    ranges: _rangePool.length
  };
}

// ============================================================================
// 4. SCALE CONVERSIONS AND PRECISION LIMITS
// ============================================================================
export function metersTo(value, unit) {
  return safeNumber(value, 0) / Math.max(EPSILON, safeNumber(unit, 1));
}

export function toMeters(value, unit) {
  return safeNumber(value, 0) * safeNumber(unit, 1);
}

export function parsecsToMeters(pc) {
  return safeNumber(pc, 0) * SCALE_PARSEC;
}

export function metersToParsecs(m) {
  return safeNumber(m, 0) / SCALE_PARSEC;
}

export function lightYearsToMeters(ly) {
  return safeNumber(ly, 0) * SCALE_LIGHT_YEAR;
}

export function metersToLightYears(m) {
  return safeNumber(m, 0) / SCALE_LIGHT_YEAR;
}

export function auToMeters(au) {
  return safeNumber(au, 0) * SCALE_AU;
}

export function metersToAu(m) {
  return safeNumber(m, 0) / SCALE_AU;
}

export function worldUnitFor(scaleName) {
  switch (String(scaleName || "meter")) {
    case "mm": case "millimeter": return SCALE_MM;
    case "cm": case "centimeter": return SCALE_CM;
    case "km": case "kilometer": return SCALE_KM;
    case "earth": return SCALE_EARTH_RADIUS;
    case "moon": return SCALE_MOON_DISTANCE;
    case "au": return SCALE_AU;
    case "ly": case "lightyear": return SCALE_LIGHT_YEAR;
    case "pc": case "parsec": return SCALE_PARSEC;
    case "kpc": return SCALE_KPC;
    case "mpc": return SCALE_MPC;
    case "gpc": return SCALE_GPC;
    case "solar": return SCALE_SOLAR_RADIUS;
    case "galaxy": return SCALE_MILKY_WAY;
    default: return SCALE_METER;
  }
}

export function maxCoordinateForPrecision(precision, resolution) {
  const res = Math.max(EPSILON, safeNumber(resolution, 1));
  const p = String(precision || _currentPrecision);

  if (p === "f64") {
    return res * 9007199254740992;
  }

  if (p === "f16") {
    return res * 2048;
  }

  return res * 8388608;
}

export function requiredPrecisionFor(maxCoordinate, resolution) {
  const span = Math.abs(safeNumber(maxCoordinate, 0)) / Math.max(EPSILON, safeNumber(resolution, 1));

  if (span <= 2048) {
    return "f16";
  }

  if (span <= 8388608) {
    return "f32";
  }

  return "f64";
}

// ============================================================================
// 5. COORDINATE TRANSFORMS (out-parameter, zero allocation)
// ============================================================================
export function equatorialToGalacticInto(out2, ra, dec) {
  const dRa = ra - GALACTIC_NORTH_RA;
  const sinDec = Math.sin(dec);
  const cosDec = Math.cos(dec);
  const sinDRa = Math.sin(dRa);
  const cosDRa = Math.cos(dRa);

  const sinB = sinDec * SIN_DEC_G + cosDec * COS_DEC_G * cosDRa;
  const b = Math.asin(clamp(sinB, -1, 1));

  const y = cosDec * sinDRa;
  const x = sinDec * COS_DEC_G - cosDec * SIN_DEC_G * cosDRa;

  out2[0] = wrapTau(GALACTIC_L_NCP - Math.atan2(y, x));
  out2[1] = b;
  return out2;
}

export function galacticToEquatorialInto(out2, l, b) {
  const dl = GALACTIC_L_NCP - l;
  const sinB = Math.sin(b);
  const cosB = Math.cos(b);
  const sinDl = Math.sin(dl);
  const cosDl = Math.cos(dl);

  const sinDec = sinB * SIN_DEC_G + cosB * COS_DEC_G * cosDl;
  const dec = Math.asin(clamp(sinDec, -1, 1));

  const y = cosB * sinDl;
  const x = sinB * COS_DEC_G - cosB * SIN_DEC_G * cosDl;

  out2[0] = wrapTau(GALACTIC_NORTH_RA + Math.atan2(y, x));
  out2[1] = dec;
  return out2;
}

export function equatorialToEclipticInto(out2, ra, dec) {
  const sinDec = Math.sin(dec);
  const cosDec = Math.cos(dec);
  const sinRa = Math.sin(ra);
  const cosRa = Math.cos(ra);

  const sinBeta = sinDec * COS_OBL - cosDec * SIN_OBL * sinRa;
  const beta = Math.asin(clamp(sinBeta, -1, 1));

  const y = sinDec * SIN_OBL + cosDec * COS_OBL * sinRa;
  const x = cosDec * cosRa;

  out2[0] = wrapTau(Math.atan2(y, x));
  out2[1] = beta;
  return out2;
}

export function eclipticToEquatorialInto(out2, lambda, beta) {
  const sinB = Math.sin(beta);
  const cosB = Math.cos(beta);
  const sinL = Math.sin(lambda);
  const cosL = Math.cos(lambda);

  const sinDec = sinB * COS_OBL + cosB * SIN_OBL * sinL;
  const dec = Math.asin(clamp(sinDec, -1, 1));

  const y = cosB * COS_OBL * sinL - sinB * SIN_OBL;
  const x = cosB * cosL;

  out2[0] = wrapTau(Math.atan2(y, x));
  out2[1] = dec;
  return out2;
}

export function equatorialToGalactic(ra, dec) {
  equatorialToGalacticInto(_lbTmp, ra, dec);
  return { l: _lbTmp[0], b: _lbTmp[1] };
}

export function galacticToEquatorial(l, b) {
  galacticToEquatorialInto(_lbTmp, l, b);
  return { ra: _lbTmp[0], dec: _lbTmp[1] };
}

export function equatorialToEcliptic(ra, dec) {
  equatorialToEclipticInto(_lbTmp, ra, dec);
  return { lambda: _lbTmp[0], beta: _lbTmp[1] };
}

export function eclipticToEquatorial(lambda, beta) {
  eclipticToEquatorialInto(_lbTmp, lambda, beta);
  return { ra: _lbTmp[0], dec: _lbTmp[1] };
}

export function equatorialToCartesianInto(out3, ra, dec, distance) {
  const r = safeNumber(distance, 1);
  const cosDec = Math.cos(dec);
  out3[0] = r * cosDec * Math.cos(ra);
  out3[1] = r * cosDec * Math.sin(ra);
  out3[2] = r * Math.sin(dec);
  return out3;
}

export function cartesianToEquatorialInto(out3, x, y, z) {
  const r = Math.sqrt(x * x + y * y + z * z);
  out3[0] = r;
  out3[1] = wrapTau(Math.atan2(y, x));
  out3[2] = r > EPSILON ? Math.asin(clamp(z / r, -1, 1)) : 0;
  return out3;
}

export function galacticToCartesianInto(out3, l, b, distance) {
  const r = safeNumber(distance, 1);
  const cosB = Math.cos(b);
  out3[0] = r * cosB * Math.cos(l);
  out3[1] = r * cosB * Math.sin(l);
  out3[2] = r * Math.sin(b);
  return out3;
}

export function cartesianToGalacticInto(out3, x, y, z) {
  const r = Math.sqrt(x * x + y * y + z * z);
  out3[0] = r;
  out3[1] = wrapTau(Math.atan2(y, x));
  out3[2] = r > EPSILON ? Math.asin(clamp(z / r, -1, 1)) : 0;
  return out3;
}

// ============================================================================
// 6. BLACKBODY COLOUR (Planckian locus → CIE xyY → linear sRGB)
// ============================================================================
function _planckianXY(out2, temperature) {
  const t = clamp(safeNumber(temperature, SOLAR_TEMPERATURE), 1000, 40000);
  const t2 = t * t;
  const t3 = t2 * t;
  let x;

  if (t < 1667) {
    x = -0.2661239e9 / (1667 * 1667 * 1667) - 0.2343589e6 / (1667 * 1667) + 0.8776956e3 / 1667 + 0.179910;
  } else if (t < 4000) {
    x = -0.2661239e9 / t3 - 0.2343589e6 / t2 + 0.8776956e3 / t + 0.179910;
  } else {
    x = -3.0258469e9 / t3 + 2.1070379e6 / t2 + 0.2226347e3 / t + 0.240390;
  }

  const x2 = x * x;
  const x3 = x2 * x;
  let y;

  if (t < 2222) {
    y = -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683;
  } else if (t < 4000) {
    y = -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867;
  } else {
    y = 3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483;
  }

  out2[0] = x;
  out2[1] = Math.max(1e-6, y);
  return out2;
}

function _srgbGamma(c) {
  const v = clamp01(c);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export function temperatureToLinearRgbInto(out3, temperature) {
  _planckianXY(_lbTmp, temperature);
  const x = _lbTmp[0];
  const y = _lbTmp[1];

  const X = x / y;
  const Y = 1;
  const Z = (1 - x - y) / y;

  let r = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  let g = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  let b = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;

  if (r < 0) { r = 0; }
  if (g < 0) { g = 0; }
  if (b < 0) { b = 0; }

  const m = Math.max(r, Math.max(g, b));
  const inv = m > EPSILON ? 1 / m : 0;

  out3[0] = r * inv;
  out3[1] = g * inv;
  out3[2] = b * inv;
  return out3;
}

export function temperatureToRgbInto(out3, temperature) {
  temperatureToLinearRgbInto(_rgbTmp, temperature);
  out3[0] = _srgbGamma(_rgbTmp[0]);
  out3[1] = _srgbGamma(_rgbTmp[1]);
  out3[2] = _srgbGamma(_rgbTmp[2]);
  return out3;
}

export function temperatureToRgbHDRInto(out4, temperature, luminosity, exposure) {
  temperatureToLinearRgbInto(_rgbTmp, temperature);
  const lum = Math.max(0, safeNumber(luminosity, 1));
  const e = Math.max(EPSILON, safeNumber(exposure, 1));
  const gain = Math.pow(lum, 0.25) * e;

  out4[0] = _rgbTmp[0] * gain;
  out4[1] = _rgbTmp[1] * gain;
  out4[2] = _rgbTmp[2] * gain;
  out4[3] = 1;
  return out4;
}

export function temperatureToRgb(temperature) {
  temperatureToRgbInto(_rgbTmp, temperature);
  return { r: _rgbTmp[0], g: _rgbTmp[1], b: _rgbTmp[2] };
}

export function temperatureToHex(temperature) {
  temperatureToRgbInto(_rgbTmp, temperature);
  const r = Math.round(clamp01(_rgbTmp[0]) * 255) & 255;
  const g = Math.round(clamp01(_rgbTmp[1]) * 255) & 255;
  const b = Math.round(clamp01(_rgbTmp[2]) * 255) & 255;
  return (r << 16) | (g << 8) | b;
}

export function wienPeakWavelength(temperature) {
  const t = Math.max(EPSILON, safeNumber(temperature, SOLAR_TEMPERATURE));
  return WIEN_DISPLACEMENT / t;
}

export function luminosityFromRadiusTemp(radiusMeters, temperature) {
  const r = Math.max(0, safeNumber(radiusMeters, SOLAR_RADIUS));
  const t = Math.max(0, safeNumber(temperature, SOLAR_TEMPERATURE));
  const t2 = t * t;
  return 4 * PI * r * r * STEFAN_BOLTZMANN * t2 * t2;
}

export function luminositySolarFromRadiusTemp(radiusSolar, temperature) {
  const r = Math.max(0, safeNumber(radiusSolar, 1));
  const ratio = Math.max(0, safeNumber(temperature, SOLAR_TEMPERATURE)) / SOLAR_TEMPERATURE;
  const ratio2 = ratio * ratio;
  return r * r * ratio2 * ratio2;
}

// ============================================================================
// 7. SPECTRAL CLASSIFICATION (OBAFGKM, log-interpolated subclass)
// ============================================================================
const SPECTRAL_CLASSES = "OBAFGKM";

// Anchors: [index, temperature K, mass Msun, radius Rsun, luminosity Lsun]
const SPECTRAL_ANCHORS = new Float64Array([
  0, 50000, 90.0, 15.0, 800000,
  5, 42000, 40.0, 10.0, 200000,
  10, 30000, 17.0, 7.4, 20000,
  15, 15200, 5.9, 3.9, 830,
  20, 9700, 2.9, 2.4, 48,
  25, 8180, 2.0, 1.7, 12,
  30, 7300, 1.6, 1.4, 6.5,
  35, 6650, 1.3, 1.2, 2.6,
  40, 5930, 1.05, 1.05, 1.2,
  45, 5660, 0.92, 0.93, 0.79,
  50, 5270, 0.79, 0.85, 0.44,
  55, 4410, 0.67, 0.74, 0.16,
  60, 3850, 0.51, 0.63, 0.072,
  65, 3170, 0.21, 0.32, 0.0079,
  69, 2400, 0.08, 0.11, 0.0005
]);

const SPECTRAL_ANCHOR_COUNT = SPECTRAL_ANCHORS.length / 5;

export function spectralIndex(spectralClass, subclass) {
  const ch = String(spectralClass || "G").charAt(0).toUpperCase();
  let ci = SPECTRAL_CLASSES.indexOf(ch);

  if (ci < 0) {
    ci = 4;
  }

  const sub = clamp(safeNumber(subclass, 0), 0, 9);
  return ci * 10 + sub;
}

export function stellarPropertiesInto(out4, spectralClass, subclass) {
  const idx = spectralIndex(spectralClass, subclass);
  let lo = 0;
  let hi = SPECTRAL_ANCHOR_COUNT - 1;

  for (let i = 0; i < SPECTRAL_ANCHOR_COUNT - 1; i++) {
    const a = SPECTRAL_ANCHORS[i * 5];
    const b = SPECTRAL_ANCHORS[(i + 1) * 5];

    if (idx >= a && idx <= b) {
      lo = i;
      hi = i + 1;
      break;
    }
  }

  const ao = lo * 5;
  const bo = hi * 5;
  const span = SPECTRAL_ANCHORS[bo] - SPECTRAL_ANCHORS[ao];
  const t = span > EPSILON ? clamp01((idx - SPECTRAL_ANCHORS[ao]) / span) : 0;

  const temp = Math.exp(lerp(Math.log(SPECTRAL_ANCHORS[ao + 1]), Math.log(SPECTRAL_ANCHORS[bo + 1]), t));
  const mass = Math.exp(lerp(Math.log(SPECTRAL_ANCHORS[ao + 2]), Math.log(SPECTRAL_ANCHORS[bo + 2]), t));
  const radius = Math.exp(lerp(Math.log(SPECTRAL_ANCHORS[ao + 3]), Math.log(SPECTRAL_ANCHORS[bo + 3]), t));
  const lum = Math.exp(lerp(Math.log(SPECTRAL_ANCHORS[ao + 4]), Math.log(SPECTRAL_ANCHORS[bo + 4]), t));

  out4[0] = mass;
  out4[1] = radius;
  out4[2] = lum;
  out4[3] = temp;
  return out4;
}

export function stellarProperties(spectralClass, subclass) {
  stellarPropertiesInto(_stellarTmp, spectralClass, subclass);
  return {
    mass: _stellarTmp[0],
    radius: _stellarTmp[1],
    luminosity: _stellarTmp[2],
    temperature: _stellarTmp[3],
    spectralClass: String(spectralClass || "G").charAt(0).toUpperCase(),
    subclass: clamp(safeNumber(subclass, 0), 0, 9)
  };
}

export function spectralIndexFromTemperature(temperature) {
  const t = clamp(safeNumber(temperature, SOLAR_TEMPERATURE), 2400, 50000);
  let lo = 0;
  let hi = SPECTRAL_ANCHOR_COUNT - 1;

  for (let i = 0; i < SPECTRAL_ANCHOR_COUNT - 1; i++) {
    const ta = SPECTRAL_ANCHORS[i * 5 + 1];
    const tb = SPECTRAL_ANCHORS[(i + 1) * 5 + 1];

    if (t <= ta && t >= tb) {
      lo = i;
      hi = i + 1;
      break;
    }
  }

  const ao = lo * 5;
  const bo = hi * 5;
  const la = Math.log(SPECTRAL_ANCHORS[ao + 1]);
  const lb = Math.log(SPECTRAL_ANCHORS[bo + 1]);
  const span = la - lb;
  const f = Math.abs(span) > EPSILON ? clamp01((la - Math.log(t)) / span) : 0;

  return lerp(SPECTRAL_ANCHORS[ao], SPECTRAL_ANCHORS[bo], f);
}

export function spectralStringFromTemperature(temperature) {
  const idx = spectralIndexFromTemperature(temperature);
  const ci = clamp(Math.floor(idx / 10), 0, 6);
  const sub = clamp(Math.round(idx - ci * 10), 0, 9);
  return SPECTRAL_CLASSES.charAt(ci) + sub;
}

// ============================================================================
// 8. PHOTOMETRY / TIME / DEPTH
// ============================================================================
export function distanceModulus(distanceParsecs) {
  const d = Math.max(EPSILON, safeNumber(distanceParsecs, 10));
  return 5 * Math.log10(d) - 5;
}

export function distanceFromDistanceModulus(modulus) {
  return Math.pow(10, (safeNumber(modulus, 0) + 5) / 5);
}

export function apparentMagnitude(absoluteMagnitude, distanceParsecs) {
  return safeNumber(absoluteMagnitude, 0) + distanceModulus(distanceParsecs);
}

export function absoluteMagnitude(apparentMag, distanceParsecs) {
  return safeNumber(apparentMag, 0) - distanceModulus(distanceParsecs);
}

export function parsecsFromParallax(parallaxMas) {
  const p = safeNumber(parallaxMas, 0);
  return p > EPSILON ? 1000 / p : Infinity;
}

export function parallaxFromParsecs(distanceParsecs) {
  const d = safeNumber(distanceParsecs, 0);
  return d > EPSILON ? 1000 / d : 0;
}

export function julianDateFromUnixMs(ms) {
  return safeNumber(ms, 0) / MS_PER_DAY + UNIX_EPOCH_JULIAN_DATE;
}

export function julianCenturiesSinceJ2000(ms) {
  return (julianDateFromUnixMs(ms) - J2000_JULIAN_DATE) / JULIAN_CENTURY_DAYS;
}

export function logDepthConstants(near, far) {
  const f = Math.max(1e-6, safeNumber(far, 1e6));
  const n = Math.max(1e-9, safeNumber(near, 0.1));
  const C = 1 / Math.log2(1 + f);

  return {
    near: n,
    far: f,
    C: C,
    FC: 2 * C,
    log2FarPlusOne: Math.log2(1 + f)
  };
}

export function logDepthEncode(viewZ, far) {
  const f = Math.max(1e-6, safeNumber(far, 1e6));
  const w = Math.max(0, safeNumber(viewZ, 0));
  return Math.log2(1 + w) / Math.log2(1 + f);
}

export function logDepthDecode(depth, far) {
  const f = Math.max(1e-6, safeNumber(far, 1e6));
  const d = clamp01(safeNumber(depth, 0));
  return Math.pow(1 + f, d) - 1;
}

export function lodLevel(distance, radius, screenHeight, fovScale) {
  const d = Math.max(EPSILON, safeNumber(distance, 1));
  const r = Math.max(EPSILON, safeNumber(radius, 1));
  const h = Math.max(1, safeNumber(screenHeight, 1080));
  const k = Math.max(EPSILON, safeNumber(fovScale, 1));
  const pixels = (r / d) * h * k;

  if (pixels < 1) {
    return 8;
  }

  return clamp(Math.round(Math.log2(Math.max(1, h / Math.max(1, pixels)))), 0, 8);
}

// ============================================================================
// 9. DOUBLE-SINGLE FLOATING ORIGIN
// ============================================================================
function _twoSumAt(out, off, a, b) {
  const s = a + b;
  const bb = s - a;
  out[off] = s;
  out[off + 1] = (a - (s - bb)) + (b - bb);
  return out;
}

function _dsAddAt(out, off, aHi, aLo, bHi, bLo) {
  _twoSumAt(_dsTmp, 0, aHi, bHi);
  _twoSumAt(_dsTmp, 2, aLo, bLo);
  _twoSumAt(_dsTmp, 4, _dsTmp[0], _dsTmp[2]);
  const lo = _dsTmp[1] + _dsTmp[3] + _dsTmp[5];
  const hi = _dsTmp[4];
  const s = hi + lo;
  out[off] = s;
  out[off + 1] = lo - (s - hi);
  return out;
}

function _dsSub(out2, aHi, aLo, bHi, bLo) {
  return _dsAddAt(out2, 0, aHi, aLo, -bHi, -bLo);
}

export class FloatingOrigin {
  constructor(options) {
    options = options || {};
    this.hi = new Float64Array(3);
    this.lo = new Float64Array(3);
    this.threshold = Math.max(1, safeNumber(options.threshold, 4096));
    this.recenters = 0;
  }

  set(x, y, z) {
    const hx = Math.fround(safeNumber(x, 0));
    const hy = Math.fround(safeNumber(y, 0));
    const hz = Math.fround(safeNumber(z, 0));
    this.hi[0] = hx;
    this.hi[1] = hy;
    this.hi[2] = hz;
    this.lo[0] = safeNumber(x, 0) - hx;
    this.lo[1] = safeNumber(y, 0) - hy;
    this.lo[2] = safeNumber(z, 0) - hz;
    return this;
  }

  needsRecenter(x, y, z) {
    const dx = safeNumber(x, 0) - (this.hi[0] + this.lo[0]);
    const dy = safeNumber(y, 0) - (this.hi[1] + this.lo[1]);
    const dz = safeNumber(z, 0) - (this.hi[2] + this.lo[2]);
    return dx * dx + dy * dy + dz * dz > this.threshold * this.threshold;
  }

  update(x, y, z) {
    if (!this.needsRecenter(x, y, z)) {
      return false;
    }

    this.set(x, y, z);
    this.recenters++;
    return true;
  }

  relativeInto(out3, x, y, z) {
    _dsSub(_originTmp, x, 0, this.hi[0], this.lo[0]);
    out3[0] = Math.fround(_originTmp[0] + _originTmp[1]);
    _dsSub(_originTmp, y, 0, this.hi[1], this.lo[1]);
    out3[1] = Math.fround(_originTmp[0] + _originTmp[1]);
    _dsSub(_originTmp, z, 0, this.hi[2], this.lo[2]);
    out3[2] = Math.fround(_originTmp[0] + _originTmp[1]);
    return out3;
  }

  reset() {
    this.hi[0] = 0; this.hi[1] = 0; this.hi[2] = 0;
    this.lo[0] = 0; this.lo[1] = 0; this.lo[2] = 0;
    this.recenters = 0;
    return this;
  }
}

export function createFloatingOrigin(options) {
  return new FloatingOrigin(options);
}

export function soaFloatingOriginBridge(outX, outY, outZ, hiX, loX, hiY, loY, hiZ, loZ, originHi, originLo, count) {
  const n = count === undefined ? outX.length : count | 0;
  const ohx = originHi[0], ohy = originHi[1], ohz = originHi[2];
  const olx = originLo ? originLo[0] : 0;
  const oly = originLo ? originLo[1] : 0;
  const olz = originLo ? originLo[2] : 0;

  for (let i = 0; i < n; i++) {
    _dsSub(_originTmp, hiX[i], loX ? loX[i] : 0, ohx, olx);
    outX[i] = Math.fround(_originTmp[0] + _originTmp[1]);
    _dsSub(_originTmp, hiY[i], loY ? loY[i] : 0, ohy, oly);
    outY[i] = Math.fround(_originTmp[0] + _originTmp[1]);
    _dsSub(_originTmp, hiZ[i], loZ ? loZ[i] : 0, ohz, olz);
    outZ[i] = Math.fround(_originTmp[0] + _originTmp[1]);
  }

  return outX;
}

export async function soaFloatingOriginBridgeChunked(outX, outY, outZ, hiX, loX, hiY, loY, hiZ, loZ, originHi, originLo, count, cs, ye, budget) {
  const n = count === undefined ? outX.length : count | 0;
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const ohx = originHi[0], ohy = originHi[1], ohz = originHi[2];
  const olx = originLo ? originLo[0] : 0;
  const oly = originLo ? originLo[1] : 0;
  const olz = originLo ? originLo[2] : 0;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      _dsSub(_originTmp, hiX[i], loX ? loX[i] : 0, ohx, olx);
      outX[i] = Math.fround(_originTmp[0] + _originTmp[1]);
      _dsSub(_originTmp, hiY[i], loY ? loY[i] : 0, ohy, oly);
      outY[i] = Math.fround(_originTmp[0] + _originTmp[1]);
      _dsSub(_originTmp, hiZ[i], loZ ? loZ[i] : 0, ohz, olz);
      outZ[i] = Math.fround(_originTmp[0] + _originTmp[1]);
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return outX;
}

// ============================================================================
// 10. GALAXY / STAR-FIELD GENERATORS (inverse CDF, bounded rejection)
// ============================================================================
function _uniformDirection(out3, rng) {
  const z = 2 * _rngNext(rng) - 1;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const phi = TAU * _rngNext(rng);
  out3[0] = r * Math.cos(phi);
  out3[1] = r * Math.sin(phi);
  out3[2] = z;
  return out3;
}

export function generateStarFieldSOA(outX, outY, outZ, count, radius, seed) {
  const n = count | 0;
  const R = Math.max(EPSILON, safeNumber(radius, 1000));
  _rngSeed(_rngState, seed);

  for (let i = 0; i < n; i++) {
    _uniformDirection(_xyzTmp, _rngState);
    const r = R * Math.cbrt(_rngNext(_rngState));
    outX[i] = _xyzTmp[0] * r;
    outY[i] = _xyzTmp[1] * r;
    outZ[i] = _xyzTmp[2] * r;
  }

  return outX;
}

export function generateSpiralGalaxySOA(outX, outY, outZ, count, options) {
  options = options || {};
  const n = count | 0;
  const arms = Math.max(1, safeNumber(options.arms, 2) | 0);
  const radius = Math.max(EPSILON, safeNumber(options.radius, 50000));
  const scaleLength = Math.max(EPSILON, safeNumber(options.scaleLength, radius * 0.25));
  const pitch = Math.max(0.02, safeNumber(options.pitch, 0.25));
  const thickness = Math.max(0, safeNumber(options.thickness, radius * 0.02));
  const bulge = clamp01(safeNumber(options.bulgeFraction, 0.15));
  const scatter = Math.max(0, safeNumber(options.armScatter, 0.25));
  _rngSeed(_rngState, options.seed);

  const trunc = 1 - Math.exp(-radius / scaleLength);
  const invPitch = 1 / Math.tan(pitch);

  for (let i = 0; i < n; i++) {
    if (_rngNext(_rngState) < bulge) {
      _uniformDirection(_xyzTmp, _rngState);
      const r = radius * 0.15 * Math.cbrt(_rngNext(_rngState));
      outX[i] = _xyzTmp[0] * r;
      outY[i] = _xyzTmp[1] * r * 0.7;
      outZ[i] = _xyzTmp[2] * r;
      continue;
    }

    // Exact inverse CDF of a truncated exponential disk (no rejection).
    const u = _rngNext(_rngState);
    const r = -scaleLength * Math.log(Math.max(1e-12, 1 - u * trunc));
    const arm = (i % arms) * (TAU / arms);
    const theta = arm + Math.log(Math.max(EPSILON, r) / (radius * 0.02)) * invPitch +
      (_rngNext(_rngState) * 2 - 1) * scatter;

    outX[i] = r * Math.cos(theta);
    outZ[i] = r * Math.sin(theta);
    outY[i] = (_rngNext(_rngState) * 2 - 1) * thickness * Math.exp(-r / scaleLength);
  }

  return outX;
}

export function generateEllipticalGalaxySOA(outX, outY, outZ, count, options) {
  options = options || {};
  const n = count | 0;
  const re = Math.max(EPSILON, safeNumber(options.effectiveRadius, 20000));
  const sersic = clamp(safeNumber(options.sersicIndex, 4), 0.5, 8);
  const bn = 1.9992 * sersic - 0.3271;
  const invN = 1 / sersic;
  const axisB = clamp(safeNumber(options.axisRatioB, 0.85), 0.1, 1);
  const axisC = clamp(safeNumber(options.axisRatioC, 0.7), 0.1, 1);
  const maxR = re * 8;
  _rngSeed(_rngState, options.seed);

  for (let i = 0; i < n; i++) {
    let r = re;

    // Bounded rejection: p = exp(-bn * (r/re)^(1/n)) is always <= 1.
    for (let attempt = 0; attempt < 48; attempt++) {
      const candidate = maxR * _rngNext(_rngState);
      const p = Math.exp(-bn * Math.pow(candidate / re, invN));

      if (_rngNext(_rngState) <= p) {
        r = candidate;
        break;
      }
    }

    _uniformDirection(_xyzTmp, _rngState);
    outX[i] = _xyzTmp[0] * r;
    outY[i] = _xyzTmp[1] * r * axisB;
    outZ[i] = _xyzTmp[2] * r * axisC;
  }

  return outX;
}

export function generateIrregularGalaxySOA(outX, outY, outZ, count, options) {
  options = options || {};
  const n = count | 0;
  const radius = Math.max(EPSILON, safeNumber(options.radius, 20000));
  const clumps = Math.max(1, safeNumber(options.clumps, 7) | 0);
  const clumpRadius = Math.max(EPSILON, safeNumber(options.clumpRadius, radius * 0.18));
  _rngSeed(_rngState, options.seed);

  const cx = acquireTypedArray(Float64Array, clumps);
  const cy = acquireTypedArray(Float64Array, clumps);
  const cz = acquireTypedArray(Float64Array, clumps);

  for (let c = 0; c < clumps; c++) {
    _uniformDirection(_xyzTmp, _rngState);
    const r = radius * Math.cbrt(_rngNext(_rngState));
    cx[c] = _xyzTmp[0] * r;
    cy[c] = _xyzTmp[1] * r * 0.5;
    cz[c] = _xyzTmp[2] * r;
  }

  for (let i = 0; i < n; i++) {
    const c = (i % clumps) | 0;
    _uniformDirection(_xyzTmp, _rngState);
    const r = clumpRadius * Math.cbrt(_rngNext(_rngState));
    outX[i] = cx[c] + _xyzTmp[0] * r;
    outY[i] = cy[c] + _xyzTmp[1] * r;
    outZ[i] = cz[c] + _xyzTmp[2] * r;
  }

  releaseTypedArray(cx);
  releaseTypedArray(cy);
  releaseTypedArray(cz);
  return outX;
}

function _buildKingCdf(coreRadius, tidalRadius) {
  const rc = Math.max(EPSILON, coreRadius);
  const rt = Math.max(rc * 1.001, tidalRadius);
  const xt = rt / rc;
  const invTidal = 1 / Math.sqrt(1 + xt * xt);
  const steps = 256;
  let acc = 0;

  _kingRadius[0] = 0;
  _kingCdf[0] = 0;

  for (let i = 1; i <= steps; i++) {
    const r = (i / steps) * rt;
    const x = r / rc;
    // Correct King (1962) profile — both square roots retained.
    const f = 1 / Math.sqrt(1 + x * x) - invTidal;
    const density = f > 0 ? f * f : 0;
    const weight = density * r * r;
    acc += weight;
    _kingRadius[i] = r;
    _kingCdf[i] = acc;
  }

  const inv = acc > EPSILON ? 1 / acc : 0;

  for (let i = 0; i <= steps; i++) {
    _kingCdf[i] *= inv;
  }

  return steps;
}

function _kingSampleRadius(u) {
  let lo = 0;
  let hi = 256;

  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;

    if (_kingCdf[mid] < u) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = _kingCdf[lo];
  const b = _kingCdf[hi];
  const span = b - a;
  const t = span > EPSILON ? (u - a) / span : 0;
  return lerp(_kingRadius[lo], _kingRadius[hi], t);
}

export function generateGlobularClusterSOA(outX, outY, outZ, count, options) {
  options = options || {};
  const n = count | 0;
  const rc = Math.max(EPSILON, safeNumber(options.coreRadius, 5));
  const rt = Math.max(rc * 1.01, safeNumber(options.tidalRadius, 60));
  _buildKingCdf(rc, rt);
  _rngSeed(_rngState, options.seed);

  for (let i = 0; i < n; i++) {
    _uniformDirection(_xyzTmp, _rngState);
    const r = _kingSampleRadius(_rngNext(_rngState));
    outX[i] = _xyzTmp[0] * r;
    outY[i] = _xyzTmp[1] * r;
    outZ[i] = _xyzTmp[2] * r;
  }

  return outX;
}

export function generateHaloSOA(outX, outY, outZ, count, options) {
  options = options || {};
  const n = count | 0;
  const rMin = Math.max(EPSILON, safeNumber(options.innerRadius, 100));
  const rMax = Math.max(rMin * 1.001, safeNumber(options.outerRadius, 100000));
  const ratio = rMax / rMin;
  _rngSeed(_rngState, options.seed);

  for (let i = 0; i < n; i++) {
    _uniformDirection(_xyzTmp, _rngState);
    // rho ∝ r^-3 → p(r) ∝ 1/r → exact inverse CDF r = rMin * ratio^u.
    const r = rMin * Math.pow(ratio, _rngNext(_rngState));
    outX[i] = _xyzTmp[0] * r;
    outY[i] = _xyzTmp[1] * r;
    outZ[i] = _xyzTmp[2] * r;
  }

  return outX;
}

export function generateGalaxySOA(outX, outY, outZ, count, kind, options) {
  switch (kind | 0) {
    case GALAXY_SPIRAL: return generateSpiralGalaxySOA(outX, outY, outZ, count, options);
    case GALAXY_ELLIPTICAL: return generateEllipticalGalaxySOA(outX, outY, outZ, count, options);
    case GALAXY_IRREGULAR: return generateIrregularGalaxySOA(outX, outY, outZ, count, options);
    case GALAXY_GLOBULAR: return generateGlobularClusterSOA(outX, outY, outZ, count, options);
    case GALAXY_HALO: return generateHaloSOA(outX, outY, outZ, count, options);
    default: return generateStarFieldSOA(outX, outY, outZ, count, options && options.radius, options && options.seed);
  }
}

// ============================================================================
// 11. SOA SYNC KERNELS
// ============================================================================
export function soaTemperatureToRgb(outR, outG, outB, temperatures, count) {
  const n = count === undefined ? outR.length : count | 0;

  for (let i = 0; i < n; i++) {
    temperatureToRgbInto(_rgbTmp, temperatures[i]);
    outR[i] = _rgbTmp[0];
    outG[i] = _rgbTmp[1];
    outB[i] = _rgbTmp[2];
  }

  return outR;
}

export function soaTemperatureToRgbHDR(outRGBA, temperatures, luminosities, count, exposure) {
  const n = count === undefined ? outRGBA.length >> 2 : count | 0;

  for (let i = 0; i < n; i++) {
    temperatureToRgbHDRInto(_hdrTmp, temperatures[i], luminosities ? luminosities[i] : 1, exposure);
    const o = i * 4;
    outRGBA[o] = _hdrTmp[0];
    outRGBA[o + 1] = _hdrTmp[1];
    outRGBA[o + 2] = _hdrTmp[2];
    outRGBA[o + 3] = _hdrTmp[3];
  }

  return outRGBA;
}

export function soaEquatorialToGalactic(outL, outB, raArr, decArr, count) {
  const n = count === undefined ? outL.length : count | 0;

  for (let i = 0; i < n; i++) {
    equatorialToGalacticInto(_lbTmp, raArr[i], decArr[i]);
    outL[i] = _lbTmp[0];
    outB[i] = _lbTmp[1];
  }

  return outL;
}

export function soaGalacticToEquatorial(outRa, outDec, lArr, bArr, count) {
  const n = count === undefined ? outRa.length : count | 0;

  for (let i = 0; i < n; i++) {
    galacticToEquatorialInto(_lbTmp, lArr[i], bArr[i]);
    outRa[i] = _lbTmp[0];
    outDec[i] = _lbTmp[1];
  }

  return outRa;
}

export function soaEquatorialToCartesian(outX, outY, outZ, raArr, decArr, distArr, count) {
  const n = count === undefined ? outX.length : count | 0;

  for (let i = 0; i < n; i++) {
    equatorialToCartesianInto(_xyzTmp, raArr[i], decArr[i], distArr ? distArr[i] : 1);
    outX[i] = _xyzTmp[0];
    outY[i] = _xyzTmp[1];
    outZ[i] = _xyzTmp[2];
  }

  return outX;
}

export function soaDistanceModulus(out, distances, count) {
  const n = count === undefined ? out.length : count | 0;

  for (let i = 0; i < n; i++) {
    out[i] = distanceModulus(distances[i]);
  }

  return out;
}

export function soaLodLevel(out, distances, radii, count, screenHeight, fovScale) {
  const n = count === undefined ? out.length : count | 0;

  for (let i = 0; i < n; i++) {
    out[i] = lodLevel(distances[i], radii ? radii[i] : 1, screenHeight, fovScale);
  }

  return out;
}

export function soaStellarProperties(outMass, outRadius, outLum, outTemp, indices, count) {
  const n = count === undefined ? outMass.length : count | 0;

  for (let i = 0; i < n; i++) {
    const idx = indices[i];
    const ci = clamp(Math.floor(idx / 10), 0, 6);
    const sub = clamp(idx - ci * 10, 0, 9);
    stellarPropertiesInto(_stellarTmp, SPECTRAL_CLASSES.charAt(ci), sub);
    outMass[i] = _stellarTmp[0];
    outRadius[i] = _stellarTmp[1];
    outLum[i] = _stellarTmp[2];
    outTemp[i] = _stellarTmp[3];
  }

  return outMass;
}

export function soaStarField(outX, outY, outZ, outTemp, outLum, count, options) {
  options = options || {};
  const n = count | 0;
  generateStarFieldSOA(outX, outY, outZ, n, options.radius, options.seed);
  _rngSeed(_rngState, safeNumber(options.seed, 1) + 7919);

  for (let i = 0; i < n; i++) {
    const idx = 20 + _rngNext(_rngState) * 49;
    const ci = clamp(Math.floor(idx / 10), 0, 6);
    const sub = clamp(idx - ci * 10, 0, 9);
    stellarPropertiesInto(_stellarTmp, SPECTRAL_CLASSES.charAt(ci), sub);
    outTemp[i] = _stellarTmp[3];
    outLum[i] = _stellarTmp[2];
  }

  return outX;
}

export function soaSpiralGalaxy(outX, outY, outZ, outTemp, outLum, count, options) {
  options = options || {};
  const n = count | 0;
  generateSpiralGalaxySOA(outX, outY, outZ, n, options);
  _rngSeed(_rngState, safeNumber(options.seed, 1) + 104729);

  for (let i = 0; i < n; i++) {
    const idx = 10 + _rngNext(_rngState) * 59;
    const ci = clamp(Math.floor(idx / 10), 0, 6);
    const sub = clamp(idx - ci * 10, 0, 9);
    stellarPropertiesInto(_stellarTmp, SPECTRAL_CLASSES.charAt(ci), sub);
    outTemp[i] = _stellarTmp[3];
    outLum[i] = _stellarTmp[2];
  }

  return outX;
}

export function soaLogDepthEncode(out, viewZ, count, far) {
  const n = count === undefined ? out.length : count | 0;
  const invLog = 1 / Math.log2(1 + Math.max(1e-6, safeNumber(far, 1e6)));

  for (let i = 0; i < n; i++) {
    out[i] = Math.log2(1 + Math.max(0, viewZ[i])) * invLog;
  }

  return out;
}

export function soaLogDepthDecode(out, depth, count, far) {
  const n = count === undefined ? out.length : count | 0;
  const logFar = Math.log2(1 + Math.max(1e-6, safeNumber(far, 1e6)));

  for (let i = 0; i < n; i++) {
    out[i] = Math.pow(2, clamp01(depth[i]) * logFar) - 1;
  }

  return out;
}

// ============================================================================
// 12. SOA CHUNKED KERNELS (inlined while-loops, zero closures)
// ============================================================================
export async function soaTemperatureToRgbChunked(outR, outG, outB, temperatures, count, cs, ye, budget) {
  const n = count === undefined ? outR.length : count | 0;
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      temperatureToRgbInto(_rgbTmp, temperatures[i]);
      outR[i] = _rgbTmp[0];
      outG[i] = _rgbTmp[1];
      outB[i] = _rgbTmp[2];
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return outR;
}

export async function soaTemperatureToRgbHDRChunked(outRGBA, temperatures, luminosities, count, exposure, cs, ye, budget) {
  const n = count === undefined ? outRGBA.length >> 2 : count | 0;
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      temperatureToRgbHDRInto(_hdrTmp, temperatures[i], luminosities ? luminosities[i] : 1, exposure);
      const o = i * 4;
      outRGBA[o] = _hdrTmp[0];
      outRGBA[o + 1] = _hdrTmp[1];
      outRGBA[o + 2] = _hdrTmp[2];
      outRGBA[o + 3] = _hdrTmp[3];
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return outRGBA;
}

export async function soaEquatorialToGalacticChunked(outL, outB, raArr, decArr, count, cs, ye, budget) {
  const n = count === undefined ? outL.length : count | 0;
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      equatorialToGalacticInto(_lbTmp, raArr[i], decArr[i]);
      outL[i] = _lbTmp[0];
      outB[i] = _lbTmp[1];
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return outL;
}

export async function soaGalacticToEquatorialChunked(outRa, outDec, lArr, bArr, count, cs, ye, budget) {
  const n = count === undefined ? outRa.length : count | 0;
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      galacticToEquatorialInto(_lbTmp, lArr[i], bArr[i]);
      outRa[i] = _lbTmp[0];
      outDec[i] = _lbTmp[1];
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return outRa;
}

export async function soaEquatorialToCartesianChunked(outX, outY, outZ, raArr, decArr, distArr, count, cs, ye, budget) {
  const n = count === undefined ? outX.length : count | 0;
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      equatorialToCartesianInto(_xyzTmp, raArr[i], decArr[i], distArr ? distArr[i] : 1);
      outX[i] = _xyzTmp[0];
      outY[i] = _xyzTmp[1];
      outZ[i] = _xyzTmp[2];
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return outX;
}

export async function soaDistanceModulusChunked(out, distances, count, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      out[i] = distanceModulus(distances[i]);
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return out;
}

export async function soaLodLevelChunked(out, distances, radii, count, screenHeight, fovScale, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      out[i] = lodLevel(distances[i], radii ? radii[i] : 1, screenHeight, fovScale);
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return out;
}

export async function soaStarFieldChunked(outX, outY, outZ, outTemp, outLum, count, options, cs, ye, budget) {
  options = options || {};
  const n = count | 0;
  const R = Math.max(EPSILON, safeNumber(options.radius, 1000));
  const chunk = cs || DEVICE_BUDGET.heavyChunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  _rngSeed(_rngState, options.seed);
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      _uniformDirection(_xyzTmp, _rngState);
      const r = R * Math.cbrt(_rngNext(_rngState));
      outX[i] = _xyzTmp[0] * r;
      outY[i] = _xyzTmp[1] * r;
      outZ[i] = _xyzTmp[2] * r;

      const idx = 20 + _rngNext(_rngState) * 49;
      const ci = clamp(Math.floor(idx / 10), 0, 6);
      const sub = clamp(idx - ci * 10, 0, 9);
      stellarPropertiesInto(_stellarTmp, SPECTRAL_CLASSES.charAt(ci), sub);
      outTemp[i] = _stellarTmp[3];
      outLum[i] = _stellarTmp[2];
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return outX;
}

export async function soaSpiralGalaxyChunked(outX, outY, outZ, outTemp, outLum, count, options, cs, ye, budget) {
  options = options || {};
  const n = count | 0;
  const arms = Math.max(1, safeNumber(options.arms, 2) | 0);
  const radius = Math.max(EPSILON, safeNumber(options.radius, 50000));
  const scaleLength = Math.max(EPSILON, safeNumber(options.scaleLength, radius * 0.25));
  const pitch = Math.max(0.02, safeNumber(options.pitch, 0.25));
  const thickness = Math.max(0, safeNumber(options.thickness, radius * 0.02));
  const bulge = clamp01(safeNumber(options.bulgeFraction, 0.15));
  const scatter = Math.max(0, safeNumber(options.armScatter, 0.25));
  const trunc = 1 - Math.exp(-radius / scaleLength);
  const invPitch = 1 / Math.tan(pitch);
  const chunk = cs || DEVICE_BUDGET.heavyChunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  _rngSeed(_rngState, options.seed);
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      if (_rngNext(_rngState) < bulge) {
        _uniformDirection(_xyzTmp, _rngState);
        const br = radius * 0.15 * Math.cbrt(_rngNext(_rngState));
        outX[i] = _xyzTmp[0] * br;
        outY[i] = _xyzTmp[1] * br * 0.7;
        outZ[i] = _xyzTmp[2] * br;
      } else {
        const u = _rngNext(_rngState);
        const r = -scaleLength * Math.log(Math.max(1e-12, 1 - u * trunc));
        const arm = (i % arms) * (TAU / arms);
        const theta = arm + Math.log(Math.max(EPSILON, r) / (radius * 0.02)) * invPitch +
          (_rngNext(_rngState) * 2 - 1) * scatter;
        outX[i] = r * Math.cos(theta);
        outZ[i] = r * Math.sin(theta);
        outY[i] = (_rngNext(_rngState) * 2 - 1) * thickness * Math.exp(-r / scaleLength);
      }

      const idx = 10 + _rngNext(_rngState) * 59;
      const ci = clamp(Math.floor(idx / 10), 0, 6);
      const sub = clamp(idx - ci * 10, 0, 9);
      stellarPropertiesInto(_stellarTmp, SPECTRAL_CLASSES.charAt(ci), sub);
      outTemp[i] = _stellarTmp[3];
      outLum[i] = _stellarTmp[2];
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return outX;
}

export async function soaLogDepthEncodeChunked(out, viewZ, count, far, cs, ye, budget) {
  const n = count === undefined ? out.length : count | 0;
  const invLog = 1 / Math.log2(1 + Math.max(1e-6, safeNumber(far, 1e6)));
  const chunk = cs || DEVICE_BUDGET.chunkSize;
  const every = ye || DEVICE_BUDGET.yieldEvery;
  const limit = budget === undefined ? DEVICE_BUDGET.budgetMs : budget;
  const t0 = NOW();
  let start = 0;
  let c = 0;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    for (let i = start; i < end; i++) {
      out[i] = Math.log2(1 + Math.max(0, viewZ[i])) * invLog;
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  return out;
}

// ============================================================================
// 13. SCRATCH POOL (shared hoisted ensure, bounded swap-remove)
// ============================================================================
function _galacticScratchEnsure(s, n) {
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

export class GalacticScratch {
  constructor(size) {
    this.size = size || 256;
    this._dtype = getArrayType();
    this.a = acquireTypedArray(this._dtype, this.size);
    this.b = acquireTypedArray(this._dtype, this.size);
    this.c = acquireTypedArray(this._dtype, this.size);
  }

  ensure(n) {
    return _galacticScratchEnsure(this, n);
  }

  reset() {
    if (this.a) { this.a.fill(0); }
    if (this.b) { this.b.fill(0); }
    if (this.c) { this.c.fill(0); }
    return this;
  }

  static acquire(size) {
    const pool = GalacticScratch._warm;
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
      s = new GalacticScratch(256);
    }

    return _galacticScratchEnsure(s, size || 256);
  }

  static release(s) {
    if (!s) {
      return;
    }

    if (GalacticScratch._warm.length < GalacticScratch.MAX_POOLED) {
      GalacticScratch._warm.push(s);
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
    for (let i = 0; i < GalacticScratch._warm.length; i++) {
      const s = GalacticScratch._warm[i];
      releaseTypedArray(s.a);
      releaseTypedArray(s.b);
      releaseTypedArray(s.c);
      s.a = null;
      s.b = null;
      s.c = null;
      s.size = 0;
    }

    GalacticScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      GalacticScratch._warm.push(new GalacticScratch(256));
    }
  }
}

GalacticScratch._warm = [];
GalacticScratch.MAX_POOLED = 32;

(function warmGalacticScratch() {
  for (let i = 0; i < 4; i++) {
    GalacticScratch._warm.push(new GalacticScratch(256));
  }
})();

export function acquireGalacticScratch(size) {
  return GalacticScratch.acquire(size);
}

export function releaseGalacticScratch(s) {
  GalacticScratch.release(s);
}

export function createGalacticScratchPool(capacity) {
  return createPool(
    function galacticScratchFactory() { return new GalacticScratch(256); },
    capacity || 8,
    function resetGalacticScratch(s) { s.reset(); }
  );
}

// ============================================================================
// 14. GPU ATTRIBUTE BRIDGE (three.js r185)
// ============================================================================
const BufferAttributeClass = _pickClass(coreBufferAttribute, "BufferAttribute");
const InstancedBufferAttributeClass = _pickClass(coreInstancedAttribute, "InstancedBufferAttribute");
const InterleavedBufferClass = _pickClass(coreInterleaved, "InterleavedBuffer");
const InstancedInterleavedBufferClass = _pickClass(coreInstancedInterleaved, "InstancedInterleavedBuffer");
const BufferGeometryClass = _pickClass(coreGeometry, "BufferGeometry");
const EventDispatcherClass = _pickClass(coreEvents, "EventDispatcher");
const LayersClass = _pickClass(coreLayers, "Layers");
const TimerClass = _pickClass(coreTimer, "Timer");

export function flagGalacticUpload(attr, count, itemSize) {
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

export function createGalacticAttribute(count, itemSize, options) {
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

export function streamGalacticToAttribute(attr, data, count, options) {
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

  flagGalacticUpload(attr, n, st);
  return n;
}

export function streamGalacticPositions(attr, x, y, z, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count | 0;
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 3);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const flat = attr.array;

  for (let i = 0; i < n; i++) {
    const o = off + i * st;
    flat[o] = x[i] * scale;

    if (st > 1) { flat[o + 1] = y[i] * scale; }
    if (st > 2) { flat[o + 2] = z[i] * scale; }
    if (st > 3) { flat[o + 3] = 1; }
  }

  flagGalacticUpload(attr, n, st);
  return n;
}

export function streamGalacticColors(attr, r, g, b, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const n = count | 0;
  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 3);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0; i < n; i++) {
    const o = off + i * st;
    flat[o] = r[i];

    if (st > 1) { flat[o + 1] = g[i]; }
    if (st > 2) { flat[o + 2] = b[i]; }
    if (st > 3) { flat[o + 3] = 1; }
  }

  flagGalacticUpload(attr, n, st);
  return n;
}

export function createGalacticInterleavedBuffer(count, options) {
  options = options || {};
  const stride = options.stride || 4;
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

export function streamStarToInterleaved(buffer, x, y, z, luminosity, count, options) {
  if (!buffer || !buffer.array) {
    return 0;
  }

  options = options || {};
  const n = count | 0;
  const stride = buffer.stride || 4;
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const flat = buffer.array;

  for (let i = 0; i < n; i++) {
    const o = (off + i) * stride;
    flat[o] = x[i] * scale;

    if (stride > 1) { flat[o + 1] = y[i] * scale; }
    if (stride > 2) { flat[o + 2] = z[i] * scale; }
    if (stride > 3) { flat[o + 3] = luminosity ? luminosity[i] : 1; }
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

export function streamGalacticToGeometry(geometry, x, y, z, count) {
  if (!geometry || typeof geometry.setAttribute !== "function") {
    return 0;
  }

  const n = Math.max(0, count | 0);
  const array = acquireTypedArray(Float32Array, n * 3);

  for (let i = 0; i < n; i++) {
    array[i * 3] = x[i];
    array[i * 3 + 1] = y[i];
    array[i * 3 + 2] = z[i];
  }

  if (BufferAttributeClass) {
    const attr = new BufferAttributeClass(array, 3, false);

    if (typeof attr.setUsage === "function") {
      attr.setUsage(DynamicDrawUsage);
    }

    geometry.setAttribute("position", attr);
  }

  return n;
}

export function createGalacticDataTextureDescriptor(width, height, data, options) {
  options = options || {};

  return {
    isDataTexture: true,
    image: { data: data, width: width | 0, height: height | 0 },
    format: options.format || "rgba",
    type: options.type || "float",
    magFilter: options.magFilter || "nearest",
    minFilter: options.minFilter || "nearest",
    wrapS: options.wrap || "clamp",
    wrapT: options.wrap || "clamp",
    generateMipmaps: false,
    needsUpdate: true
  };
}

export function createGalacticGeometry(options) {
  options = options || {};

  if (!BufferGeometryClass) {
    return null;
  }

  const geometry = new BufferGeometryClass();
  const count = options.count === undefined ? 0 : options.count | 0;

  if (count > 0) {
    geometry.setAttribute("position", createGalacticAttribute(count, 3, options));
    geometry.setAttribute("starColor", createGalacticAttribute(count, 3, options));

    if (options.photometry !== false) {
      geometry.setAttribute("starData", createGalacticAttribute(count, 4, options));
    }
  }

  return geometry;
}

// ============================================================================
// 15. BATCH STATE (dense-array listeners)
// ============================================================================
export class GalacticBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = Math.max(0, count | 0);
    this._dtype = options.ArrayType || getArrayType();
    this.x = acquireTypedArray(this._dtype, this.count);
    this.y = acquireTypedArray(this._dtype, this.count);
    this.z = acquireTypedArray(this._dtype, this.count);
    this.temperature = acquireTypedArray(this._dtype, this.count);
    this.luminosity = acquireTypedArray(this._dtype, this.count);
    this.radius = acquireTypedArray(this._dtype, this.count);
    this.r = acquireTypedArray(this._dtype, this.count);
    this.g = acquireTypedArray(this._dtype, this.count);
    this.b = acquireTypedArray(this._dtype, this.count);
    this.lod = acquireTypedArray(Uint8Array, this.count);
    this.origin = new FloatingOrigin(options.origin);
    this._listeners = [];
    this.layers = LayersClass ? new LayersClass() : { mask: 1 };
    this.time = 0;
    this.frame = 0;
    this.dirtyStart = 0;
    this.dirtyEnd = this.count;
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackGalactic(this);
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
          console.error("[068_galactic-scale] listener failed", error);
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

  generate(kind, options) {
    generateGalaxySOA(this.x, this.y, this.z, this.count, kind, options);
    return this.markDirty(0, this.count);
  }

  starField(options) {
    soaStarField(this.x, this.y, this.z, this.temperature, this.luminosity, this.count, options);
    return this.markDirty(0, this.count);
  }

  async starFieldChunked(options, cs, ye, budget) {
    await soaStarFieldChunked(this.x, this.y, this.z, this.temperature, this.luminosity, this.count, options, cs, ye, budget);
    return this.markDirty(0, this.count);
  }

  spiralGalaxy(options) {
    soaSpiralGalaxy(this.x, this.y, this.z, this.temperature, this.luminosity, this.count, options);
    return this.markDirty(0, this.count);
  }

  async spiralGalaxyChunked(options, cs, ye, budget) {
    await soaSpiralGalaxyChunked(this.x, this.y, this.z, this.temperature, this.luminosity, this.count, options, cs, ye, budget);
    return this.markDirty(0, this.count);
  }

  computeColors() {
    soaTemperatureToRgb(this.r, this.g, this.b, this.temperature, this.count);
    return this.markDirty(0, this.count);
  }

  async computeColorsChunked(cs, ye, budget) {
    await soaTemperatureToRgbChunked(this.r, this.g, this.b, this.temperature, this.count, cs, ye, budget);
    return this.markDirty(0, this.count);
  }

  computeLod(screenHeight, fovScale) {
    const cx = this.origin.hi[0] + this.origin.lo[0];
    const cy = this.origin.hi[1] + this.origin.lo[1];
    const cz = this.origin.hi[2] + this.origin.lo[2];

    for (let i = 0; i < this.count; i++) {
      const dx = this.x[i] - cx;
      const dy = this.y[i] - cy;
      const dz = this.z[i] - cz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      this.lod[i] = lodLevel(d, this.radius[i] || 1, screenHeight, fovScale);
    }

    return this;
  }

  recenter(x, y, z) {
    if (!this.origin.update(x, y, z)) {
      return false;
    }

    const ox = this.origin.hi[0] + this.origin.lo[0];
    const oy = this.origin.hi[1] + this.origin.lo[1];
    const oz = this.origin.hi[2] + this.origin.lo[2];

    for (let i = 0; i < this.count; i++) {
      this.x[i] -= ox;
      this.y[i] -= oy;
      this.z[i] -= oz;
    }

    this.emit("recenter", { x: ox, y: oy, z: oz });
    return this.markDirty(0, this.count);
  }

  uploadPositions(attr, count, options) {
    return streamGalacticPositions(attr, this.x, this.y, this.z, count === undefined ? this.count : count, options);
  }

  uploadColors(attr, count, options) {
    return streamGalacticColors(attr, this.r, this.g, this.b, count === undefined ? this.count : count, options);
  }

  reset() {
    this.x.fill(0);
    this.y.fill(0);
    this.z.fill(0);
    this.temperature.fill(0);
    this.luminosity.fill(0);
    this.radius.fill(0);
    this.r.fill(0);
    this.g.fill(0);
    this.b.fill(0);
    this.lod.fill(0);
    this.origin.reset();
    this.time = 0;
    this.frame = 0;
    return this.clearDirty();
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    this.x = retypeArray(this.x, T);
    this.y = retypeArray(this.y, T);
    this.z = retypeArray(this.z, T);
    this.temperature = retypeArray(this.temperature, T);
    this.luminosity = retypeArray(this.luminosity, T);
    this.radius = retypeArray(this.radius, T);
    this.r = retypeArray(this.r, T);
    this.g = retypeArray(this.g, T);
    this.b = retypeArray(this.b, T);
    this._dtype = T;
    return this;
  }

  toTransferable(options) {
    return galacticBatchToTransferable(this, options);
  }

  stats() {
    return {
      count: this.count,
      frame: this.frame,
      time: this.time,
      recenters: this.origin.recenters,
      precision: this._dtype === Float64Array ? "f64" : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    releaseTypedArray(this.x);
    releaseTypedArray(this.y);
    releaseTypedArray(this.z);
    releaseTypedArray(this.temperature);
    releaseTypedArray(this.luminosity);
    releaseTypedArray(this.radius);
    releaseTypedArray(this.r);
    releaseTypedArray(this.g);
    releaseTypedArray(this.b);
    releaseTypedArray(this.lod);

    this.x = null;
    this.y = null;
    this.z = null;
    this.temperature = null;
    this.luminosity = null;
    this.radius = null;
    this.r = null;
    this.g = null;
    this.b = null;
    this.lod = null;
    this._listeners.length = 0;

    if (this._tracked) {
      untrackGalactic(this);
      this._tracked = false;
    }

    this.emit("dispose", null);
    return this;
  }
}

export function createGalacticBatch(count, options) {
  return new GalacticBatchState(count, options);
}

function trackGalactic(state) {
  if (!state) {
    return state;
  }

  if (_trackedGalacticStates.indexOf(state) === -1) {
    _trackedGalacticStates.push(state);
  }

  return state;
}

function untrackGalactic(state) {
  const i = _trackedGalacticStates.indexOf(state);

  if (i !== -1) {
    _trackedGalacticStates.splice(i, 1);
  }

  return state;
}

function clearTrackedGalactic() {
  _trackedGalacticStates.length = 0;
}

function getTrackedGalactic() {
  return _trackedGalacticStates;
}

function migrateAllGalacticStates(targetPrecision) {
  for (let i = 0; i < _trackedGalacticStates.length; i++) {
    try {
      _trackedGalacticStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[068_galactic-scale] migration failed", error);
    }
  }
}

// ============================================================================
// 16. ZERO-COPY TRANSFERABLE PACKETS
// ============================================================================
function _align(offset, alignment) {
  const rem = offset % alignment;
  return rem === 0 ? offset : offset + (alignment - rem);
}

export function galacticBatchToTransferable(batch, options) {
  options = options || {};
  const n = batch.count | 0;
  const code = _valueTypeCode(batch.x);
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);
  const channels = 8;

  const dataOffset = _align(GAL_HEADER_BYTES, bpe);
  const lodOffset = _align(dataOffset + n * channels * bpe, 4);
  const total = lodOffset + n;

  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, GAL_HEADER_INTS);

  header[0] = GAL_MAGIC;
  header[1] = GAL_VERSION;
  header[2] = n;
  header[3] = channels;
  header[4] = code;
  header[5] = dataOffset;
  header[6] = lodOffset;
  header[7] = batch.origin.recenters | 0;
  header[8] = 0;
  header[9] = 0;
  header[10] = 0;
  header[11] = 0;

  const view = new T(buffer, dataOffset, n * channels);
  const sources = [batch.x, batch.y, batch.z, batch.temperature, batch.luminosity, batch.radius, batch.r, batch.g];

  for (let c = 0; c < channels; c++) {
    const src = sources[c];

    for (let i = 0; i < n; i++) {
      view[i * channels + c] = src[i];
    }
  }

  new Uint8Array(buffer, lodOffset, n).set(batch.lod);

  return {
    buffer: buffer,
    count: n,
    channels: channels,
    valueType: code,
    transferable: [buffer]
  };
}

export function galacticBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, GAL_HEADER_INTS);

  if (header[0] !== GAL_MAGIC) {
    throw new Error("galacticBatchFromTransferable: bad magic");
  }

  if (header[1] !== GAL_VERSION) {
    throw new Error("galacticBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const channels = header[3];
  const code = header[4];
  const dataOffset = header[5];
  const lodOffset = header[6];
  const T = _ctorForCode(code);
  const opts = options || {};

  opts.ArrayType = T;

  const batch = new GalacticBatchState(n, opts);
  const view = new T(buffer, dataOffset, n * channels);
  const targets = [batch.x, batch.y, batch.z, batch.temperature, batch.luminosity, batch.radius, batch.r, batch.g];

  for (let c = 0; c < channels && c < targets.length; c++) {
    const dst = targets[c];

    for (let i = 0; i < n; i++) {
      dst[i] = view[i * channels + c];
    }
  }

  batch.lod.set(new Uint8Array(buffer, lodOffset, n));
  return batch.clearDirty();
}

export function createGalacticPacketPool(capacity) {
  return createPool(
    function galacticPacketFactory() {
      return { buffer: null, count: 0, channels: 8, valueType: VT_F32, transferable: null };
    },
    capacity || 8,
    function resetGalacticPacket(p) {
      p.buffer = null;
      p.count = 0;
      p.transferable = null;
    }
  );
}

// ============================================================================
// 17. FIXED-STEP GALACTIC STREAM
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

export function createGalacticStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 4096;
  const timeScale = safeNumber(options.timeScale, 1);

  const scheduler = createFixedStepScheduler(options.hz || 60, function galacticFixedStep(dt) {
    batch.time += dt * timeScale;
    batch.frame++;

    if (typeof generator === "function") {
      generator(batch, dt * timeScale, chunkSize);
    }

    batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  }, options.maxSteps || 8);

  return {
    batch: batch,
    scheduler: scheduler,
    step: function galacticStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function galacticStreamReset() {
      scheduler.reset();
      batch.reset();
      return this;
    },
    get time() { return batch.time; },
    get frame() { return batch.frame; }
  };
}

export async function runGalacticBatchChunked(batch, generator, options) {
  options = options || {};
  const n = batch.count;
  const chunk = options.chunkSize || DEVICE_BUDGET.heavyChunkSize;
  const every = options.yieldEvery || DEVICE_BUDGET.yieldEvery;
  const limit = options.budgetMs === undefined ? DEVICE_BUDGET.budgetMs : options.budgetMs;
  const dt = safeNumber(options.dt, 1 / 60);
  const t0 = NOW();
  let start = 0;
  let c = 0;

  batch.time += dt;
  batch.frame++;

  while (start < n) {
    const end = Math.min(start + chunk, n);

    if (typeof generator === "function") {
      generator(batch, dt, start, end);
    }

    start = end;

    if (start >= n) {
      break;
    }

    if ((++c >= every) || (limit > 0 && NOW() - t0 > limit)) {
      c = 0;
      await _yieldFrame();
    }
  }

  batch.markDirty(0, n);
  batch.emit("step", { dt: dt, time: batch.time, frame: batch.frame });
  return batch;
}

export function createGalacticWorkerPool(size) {
  return createPool(
    function galacticWorkerFactory() {
      return { busy: false, id: Math.random().toString(36).slice(2), packet: null };
    },
    size || 4,
    function resetGalacticWorker(w) {
      w.busy = false;
      w.packet = null;
    }
  );
}

// ============================================================================
// 18. NAMESPACES
// ============================================================================
export const scales = {
  NEAR: SCALE_NEAR,
  MM: SCALE_MM,
  CM: SCALE_CM,
  METER: SCALE_METER,
  KM: SCALE_KM,
  EARTH_RADIUS: SCALE_EARTH_RADIUS,
  MOON_DISTANCE: SCALE_MOON_DISTANCE,
  AU: SCALE_AU,
  LIGHT_YEAR: SCALE_LIGHT_YEAR,
  PARSEC: SCALE_PARSEC,
  KPC: SCALE_KPC,
  MPC: SCALE_MPC,
  GPC: SCALE_GPC,
  SOLAR_RADIUS: SCALE_SOLAR_RADIUS,
  MILKY_WAY: SCALE_MILKY_WAY,
  metersTo: metersTo,
  toMeters: toMeters,
  parsecsToMeters: parsecsToMeters,
  metersToParsecs: metersToParsecs,
  lightYearsToMeters: lightYearsToMeters,
  metersToLightYears: metersToLightYears,
  auToMeters: auToMeters,
  metersToAu: metersToAu,
  worldUnitFor: worldUnitFor,
  maxCoordinateForPrecision: maxCoordinateForPrecision,
  requiredPrecisionFor: requiredPrecisionFor
};

export const astronomy = {
  SOLAR_MASS: SOLAR_MASS,
  SOLAR_RADIUS: SOLAR_RADIUS,
  SOLAR_LUMINOSITY: SOLAR_LUMINOSITY,
  SOLAR_TEMPERATURE: SOLAR_TEMPERATURE,
  G: GRAVITATIONAL_CONSTANT,
  c: SPEED_OF_LIGHT,
  sigma: STEFAN_BOLTZMANN,
  wien: WIEN_DISPLACEMENT,
  J2000: J2000_JULIAN_DATE,
  obliquity: OBLIQUITY_J2000,
  wienPeakWavelength: wienPeakWavelength,
  luminosityFromRadiusTemp: luminosityFromRadiusTemp,
  luminositySolarFromRadiusTemp: luminositySolarFromRadiusTemp,
  julianDateFromUnixMs: julianDateFromUnixMs,
  julianCenturiesSinceJ2000: julianCenturiesSinceJ2000
};

export const coordinates = {
  equatorialToGalacticInto: equatorialToGalacticInto,
  galacticToEquatorialInto: galacticToEquatorialInto,
  equatorialToEclipticInto: equatorialToEclipticInto,
  eclipticToEquatorialInto: eclipticToEquatorialInto,
  equatorialToGalactic: equatorialToGalactic,
  galacticToEquatorial: galacticToEquatorial,
  equatorialToEcliptic: equatorialToEcliptic,
  eclipticToEquatorial: eclipticToEquatorial,
  equatorialToCartesianInto: equatorialToCartesianInto,
  cartesianToEquatorialInto: cartesianToEquatorialInto,
  galacticToCartesianInto: galacticToCartesianInto,
  cartesianToGalacticInto: cartesianToGalacticInto
};

export const blackbody = {
  toLinearRgbInto: temperatureToLinearRgbInto,
  toRgbInto: temperatureToRgbInto,
  toRgbHDRInto: temperatureToRgbHDRInto,
  toRgb: temperatureToRgb,
  toHex: temperatureToHex
};

export const spectral = {
  CLASSES: SPECTRAL_CLASSES,
  index: spectralIndex,
  propertiesInto: stellarPropertiesInto,
  properties: stellarProperties,
  indexFromTemperature: spectralIndexFromTemperature,
  stringFromTemperature: spectralStringFromTemperature
};

export const photometry = {
  distanceModulus: distanceModulus,
  distanceFromDistanceModulus: distanceFromDistanceModulus,
  apparentMagnitude: apparentMagnitude,
  absoluteMagnitude: absoluteMagnitude,
  parsecsFromParallax: parsecsFromParallax,
  parallaxFromParsecs: parallaxFromParsecs
};

export const depth = {
  constants: logDepthConstants,
  encode: logDepthEncode,
  decode: logDepthDecode,
  lodLevel: lodLevel,
  soaEncode: soaLogDepthEncode,
  soaDecode: soaLogDepthDecode,
  soaEncodeChunked: soaLogDepthEncodeChunked
};

export const origin = {
  FloatingOrigin: FloatingOrigin,
  create: createFloatingOrigin,
  bridge: soaFloatingOriginBridge,
  bridgeChunked: soaFloatingOriginBridgeChunked
};

export const generators = {
  UNIFORM: GALAXY_UNIFORM,
  SPIRAL: GALAXY_SPIRAL,
  ELLIPTICAL: GALAXY_ELLIPTICAL,
  IRREGULAR: GALAXY_IRREGULAR,
  GLOBULAR: GALAXY_GLOBULAR,
  HALO: GALAXY_HALO,
  starField: generateStarFieldSOA,
  spiral: generateSpiralGalaxySOA,
  elliptical: generateEllipticalGalaxySOA,
  irregular: generateIrregularGalaxySOA,
  globular: generateGlobularClusterSOA,
  halo: generateHaloSOA,
  galaxy: generateGalaxySOA
};

export const batch = {
  temperatureToRgb: soaTemperatureToRgb,
  temperatureToRgbChunked: soaTemperatureToRgbChunked,
  temperatureToRgbHDR: soaTemperatureToRgbHDR,
  temperatureToRgbHDRChunked: soaTemperatureToRgbHDRChunked,
  equatorialToGalactic: soaEquatorialToGalactic,
  equatorialToGalacticChunked: soaEquatorialToGalacticChunked,
  galacticToEquatorial: soaGalacticToEquatorial,
  galacticToEquatorialChunked: soaGalacticToEquatorialChunked,
  equatorialToCartesian: soaEquatorialToCartesian,
  equatorialToCartesianChunked: soaEquatorialToCartesianChunked,
  distanceModulus: soaDistanceModulus,
  distanceModulusChunked: soaDistanceModulusChunked,
  lodLevel: soaLodLevel,
  lodLevelChunked: soaLodLevelChunked,
  stellarProperties: soaStellarProperties,
  starField: soaStarField,
  starFieldChunked: soaStarFieldChunked,
  spiralGalaxy: soaSpiralGalaxy,
  spiralGalaxyChunked: soaSpiralGalaxyChunked,
  State: GalacticBatchState,
  create: createGalacticBatch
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
  Scratch: GalacticScratch,
  acquireScratch: acquireGalacticScratch,
  releaseScratch: releaseGalacticScratch,
  createScratchPool: createGalacticScratchPool,
  stats: poolStats
};

export const states = {
  Batch: GalacticBatchState,
  create: createGalacticBatch,
  track: trackGalactic,
  untrack: untrackGalactic,
  clearTracked: clearTrackedGalactic,
  getTracked: getTrackedGalactic,
  migrateAll: migrateAllGalacticStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const gpu = {
  flagUpload: flagGalacticUpload,
  createAttribute: createGalacticAttribute,
  createGeometry: createGalacticGeometry,
  createInterleaved: createGalacticInterleavedBuffer,
  createDataTextureDescriptor: createGalacticDataTextureDescriptor,
  streamScalar: streamGalacticToAttribute,
  streamPositions: streamGalacticPositions,
  streamColors: streamGalacticColors,
  streamInterleaved: streamStarToInterleaved,
  streamGeometry: streamGalacticToGeometry
};

export const transfer = {
  toTransferable: galacticBatchToTransferable,
  fromTransferable: galacticBatchFromTransferable,
  createPacketPool: createGalacticPacketPool
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createGalacticStream: createGalacticStream,
  createGalacticWorkerPool: createGalacticWorkerPool,
  runChunked: runGalacticBatchChunked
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
  hash: hashFunctions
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
  scales: scales,
  astronomy: astronomy,
  coordinates: coordinates,
  blackbody: blackbody,
  spectral: spectral,
  photometry: photometry,
  depth: depth,
  origin: origin,
  generators: generators,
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
// 19. FOUNDATION RE-EXPORTS
// ============================================================================
export {
  EPSILON,
  MAX_UNITS,
  DEG_TO_RAD,
  RAD_TO_DEG,
  getPrecision,
  setPrecision,
  onPrecisionChange,
  getArrayType,
  yieldToMain,
  trackGalactic,
  untrackGalactic,
  clearTrackedGalactic,
  getTrackedGalactic,
  migrateAllGalacticStates
};

// ============================================================================
// 20. DEFAULT EXPORT
// ============================================================================
export default {
  VERSION,
  EPSILON,
  MAX_UNITS,
  DEG_TO_RAD,
  RAD_TO_DEG,
  StaticDrawUsage,
  DynamicDrawUsage,
  StreamDrawUsage,
  GALAXY_UNIFORM,
  GALAXY_SPIRAL,
  GALAXY_ELLIPTICAL,
  GALAXY_IRREGULAR,
  GALAXY_GLOBULAR,
  GALAXY_HALO,
  FloatingOrigin,
  GalacticScratch,
  GalacticBatchState,
  scales,
  astronomy,
  coordinates,
  blackbody,
  spectral,
  photometry,
  depth,
  origin,
  generators,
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
  createFloatingOrigin,
  createGalacticBatch,
  createGalacticScratchPool,
  createGalacticPacketPool,
  createGalacticAttribute,
  createGalacticGeometry,
  createGalacticInterleavedBuffer,
  createGalacticDataTextureDescriptor,
  createFixedStepScheduler,
  createGalacticStream,
  createGalacticWorkerPool,
  runGalacticBatchChunked,
  galacticBatchToTransferable,
  galacticBatchFromTransferable,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  yieldToMain
};

