// file number : 057
// File : src/math/057_rotation-representations.js
// description : Complete rotation-representation system (native ESM) — quaternion XYZW,
//               all 24 Euler conventions (12 Tait-Bryan + 12 proper Euler; uppercase
//               intrinsic, lowercase extrinsic), axis-angle, rotation vector /
//               exponential map, logarithmic map with Taylor fallback, 3x3 rotation
//               matrix, 4x4 homogeneous rotation matrix, modified Rodrigues
//               parameters, shadow MRP, dual quaternion rigid transform, short-arc
//               quaternion from two vectors, hemisphere-correct slerp,
//               physics-correct angular-velocity integration, all-pairs dispatchers
//               (toQuat / fromQuat / convert), SOA batch conversion for 1M+
//               instances, chunked async non-blocking variants, pooled zero-GC
//               scratch, live Float16 / Float32 / Float64 precision migration,
//               dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute upload, zero-copy transferable worker
//               packets, and deterministic fixed-step rotation streams. Rewritten
//               in the three.js r185 JSM addon style: no strict-mode directive, no
//               CommonJS, no Vite, no Vue, no client bundler, no static-server
//               requirement, and no CDN request. The provided ./math/002..014 SOA
//               stack is imported as the default vector / matrix / quaternion /
//               noise / utility tier.
// best for : 3d graphics — instanced rigid-body orientation fields, character /
//            vehicle / camera / orbital rotation conversion, skeletal animation
//            retargeting, procedural object alignment, short-arc billboard /
//            look-at quaternions, angular-velocity integration, Euler-order-safe
//            UI / inspector conversion, 1M+ real-time rotation updates on Android
//            64-bit without freezing the main thread, deterministic replay across
//            precision tiers, and seamless upload into three.js r185 instanced
//            quaternion / matrix attributes.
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
const EPS = 1e-12;
const GIMBAL_EPS = 1e-7;
const SIN_EPS = 1e-8;
const QUAT_EPS = 1e-12;

const CHUNK_SIZE = 65536;
const CHUNK_YIELD_EVERY = 8;
const BUDGET_MS = 6;

const ROT_MAGIC = 0x524f5431; // "ROT1"
const ROT_VERSION = 1;
const ROT_HEADER_INTS = 8;
const ROT_HEADER_BYTES = ROT_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

export const REP_QUAT = 0;
export const REP_EULER = 1;
export const REP_AXIS_ANGLE = 2;
export const REP_ROT_VECTOR = 3;
export const REP_MAT3 = 4;
export const REP_MAT4 = 5;
export const REP_MRP = 6;
export const REP_SHADOW_MRP = 7;
export const REP_DUAL_QUAT = 8;
export const REP_EXP_MAP = 9;
export const REP_LOG_MAP = 10;

export const REP_NAMES = [
  "quat",
  "euler",
  "axisAngle",
  "rotVector",
  "mat3",
  "mat4",
  "mrp",
  "shadowMrp",
  "dualQuat",
  "expMap",
  "logMap"
];

export const REP_CHANNELS = [
  4,
  3,
  4,
  3,
  9,
  16,
  3,
  3,
  8,
  3,
  3
];

const _REP_LOOKUP = {};

(function buildRepLookup() {
  for (let i = 0; i < REP_NAMES.length; i++) {
    _REP_LOOKUP[REP_NAMES[i]] = i;
  }
  _REP_LOOKUP.quaternion = REP_QUAT;
  _REP_LOOKUP.eulerAngles = REP_EULER;
  _REP_LOOKUP.axisAngle = REP_AXIS_ANGLE;
  _REP_LOOKUP.rotationVector = REP_ROT_VECTOR;
  _REP_LOOKUP.matrix3 = REP_MAT3;
  _REP_LOOKUP.matrix4 = REP_MAT4;
  _REP_LOOKUP.modifiedRodriguesParameters = REP_MRP;
  _REP_LOOKUP.shadowMRP = REP_SHADOW_MRP;
  _REP_LOOKUP.dualQuaternion = REP_DUAL_QUAT;
  _REP_LOOKUP.exponentialMap = REP_EXP_MAP;
  _REP_LOOKUP.logarithmicMap = REP_LOG_MAP;
})();

function resolveRep(rep) {
  if (typeof rep === "number") {
    return rep >= 0 && rep < REP_NAMES.length ? rep | 0 : REP_QUAT;
  }

  const id = _REP_LOOKUP[rep];
  return id === undefined ? REP_QUAT : id;
}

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

function clamp11(v) {
  return v < -1 ? -1 : (v > 1 ? 1 : v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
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
const _trackedRotationStates = [];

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
  if (code === VT_F64) {
    return 8;
  }

  if (code === VT_F16) {
    return 2;
  }

  return 4;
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
      console.error("[057_rotation-representations] precision listener failed", error);
    }
  }

  migrateAllRotationStates(precision);
  RotationScratch.resetWarmPool();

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

function trackRotation(state) {
  if (!state) {
    return state;
  }

  if (_trackedRotationStates.indexOf(state) === -1) {
    _trackedRotationStates.push(state);
  }

  return state;
}

function untrackRotation(state) {
  const index = _trackedRotationStates.indexOf(state);

  if (index !== -1) {
    _trackedRotationStates.splice(index, 1);
  }

  return state;
}

function clearTrackedRotation() {
  _trackedRotationStates.length = 0;
}

function getTrackedRotation() {
  return _trackedRotationStates;
}

function migrateRotation(state, targetPrecision) {
  if (!state || typeof state.migrate !== "function") {
    return state;
  }

  state.migrate(targetPrecision);
  return state;
}

function migrateAllRotationStates(targetPrecision) {
  for (let i = 0; i < _trackedRotationStates.length; i++) {
    try {
      _trackedRotationStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[057_rotation-representations] migration failed for one state", error);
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
const _q0 = new Float64Array(4);
const _q1 = new Float64Array(4);
const _q2 = new Float64Array(4);
const _q3 = new Float64Array(4);
const _qOut = new Float64Array(4);
const _v0 = new Float64Array(3);
const _v1 = new Float64Array(3);
const _v2 = new Float64Array(3);
const _mat9 = new Float64Array(9);
const _mat16 = new Float64Array(16);
const _mrp3 = new Float64Array(3);
const _dual8 = new Float64Array(8);
const _euler3 = new Float64Array(3);

// ============================================================================
// 2. BASIC QUATERNION MATH (XYZW, Hamilton, active column-vector convention)
// ============================================================================
function quatIdentity(out) {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 1;
  return out;
}

function quatCopy(out, q) {
  out[0] = q[0];
  out[1] = q[1];
  out[2] = q[2];
  out[3] = q[3];
  return out;
}

function quatDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}

function quatLength(q) {
  return Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
}

function quatNormalize(out, q) {
  const len = quatLength(q);

  if (len < QUAT_EPS) {
    return quatIdentity(out);
  }

  const inv = 1 / len;
  out[0] = q[0] * inv;
  out[1] = q[1] * inv;
  out[2] = q[2] * inv;
  out[3] = q[3] * inv;
  return out;
}

function quatConjugate(out, q) {
  out[0] = -q[0];
  out[1] = -q[1];
  out[2] = -q[2];
  out[3] = q[3];
  return out;
}

function quatInvert(out, q) {
  const len2 = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];

  if (len2 < QUAT_EPS) {
    return quatIdentity(out);
  }

  const inv = 1 / len2;
  out[0] = -q[0] * inv;
  out[1] = -q[1] * inv;
  out[2] = -q[2] * inv;
  out[3] = q[3] * inv;
  return out;
}

function quatMul(out, a, b) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];

  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;

  return out;
}

function quatFromAxisAngle(out, ax, ay, az, angle) {
  let len = Math.sqrt(ax * ax + ay * ay + az * az);

  if (len < EPS) {
    return quatIdentity(out);
  }

  const inv = 1 / len;
  ax *= inv;
  ay *= inv;
  az *= inv;

  const half = angle * 0.5;
  const s = Math.sin(half);

  out[0] = ax * s;
  out[1] = ay * s;
  out[2] = az * s;
  out[3] = Math.cos(half);

  return out;
}

function quatToAxisAngle(out4, q) {
  let x = q[0], y = q[1], z = q[2], w = q[3];

  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }

  const angle = 2 * Math.acos(clamp11(w));
  const s = Math.sqrt(Math.max(0, 1 - w * w));

  if (s < SIN_EPS) {
    out4[0] = 1;
    out4[1] = 0;
    out4[2] = 0;
    out4[3] = 0;
    return out4;
  }

  out4[0] = x / s;
  out4[1] = y / s;
  out4[2] = z / s;
  out4[3] = angle;

  return out4;
}

function quatFromRotationVector(out, rx, ry, rz) {
  const angle = Math.sqrt(rx * rx + ry * ry + rz * rz);

  if (angle < EPS) {
    const angle2 = angle * angle;
    const angle4 = angle2 * angle2;

    out[0] = rx * (0.5 - angle2 / 48 + angle4 / 3840);
    out[1] = ry * (0.5 - angle2 / 48 + angle4 / 3840);
    out[2] = rz * (0.5 - angle2 / 48 + angle4 / 3840);
    out[3] = 1 - angle2 / 8 + angle4 / 384;

    return quatNormalize(out, out);
  }

  const half = angle * 0.5;
  const s = Math.sin(half) / angle;

  out[0] = rx * s;
  out[1] = ry * s;
  out[2] = rz * s;
  out[3] = Math.cos(half);

  return quatNormalize(out, out);
}

function quatToRotationVector(out3, q) {
  let x = q[0], y = q[1], z = q[2], w = q[3];

  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }

  const sinHalf = Math.sqrt(x * x + y * y + z * z);

  if (sinHalf < SIN_EPS) {
    out3[0] = 2 * x;
    out3[1] = 2 * y;
    out3[2] = 2 * z;
    return out3;
  }

  const angle = 2 * Math.atan2(sinHalf, w);
  const scale = angle / sinHalf;

  out3[0] = x * scale;
  out3[1] = y * scale;
  out3[2] = z * scale;

  return out3;
}

function quatSlerp(out, a, b, t) {
  let ax = a[0], ay = a[1], az = a[2], aw = a[3];
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];

  let cosHalf = ax * bx + ay * by + az * bz + aw * bw;

  if (cosHalf < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
    cosHalf = -cosHalf;
  }

  if (cosHalf >= 1 - EPS) {
    out[0] = ax + (bx - ax) * t;
    out[1] = ay + (by - ay) * t;
    out[2] = az + (bz - az) * t;
    out[3] = aw + (bw - aw) * t;
    return quatNormalize(out, out);
  }

  const halfTheta = Math.acos(clamp11(cosHalf));
  const sinHalfTheta = Math.sin(halfTheta);

  if (sinHalfTheta < EPS) {
    out[0] = ax * 0.5 + bx * 0.5;
    out[1] = ay * 0.5 + by * 0.5;
    out[2] = az * 0.5 + bz * 0.5;
    out[3] = aw * 0.5 + bw * 0.5;
    return quatNormalize(out, out);
  }

  const wa = Math.sin((1 - t) * halfTheta) / sinHalfTheta;
  const wb = Math.sin(t * halfTheta) / sinHalfTheta;

  out[0] = ax * wa + bx * wb;
  out[1] = ay * wa + by * wb;
  out[2] = az * wa + bz * wb;
  out[3] = aw * wa + bw * wb;

  return quatNormalize(out, out);
}

function quatShortArcFromVectors(out, ax, ay, az, bx, by, bz) {
  let al = Math.sqrt(ax * ax + ay * ay + az * az);
  let bl = Math.sqrt(bx * bx + by * by + bz * bz);

  if (al < EPS || bl < EPS) {
    return quatIdentity(out);
  }

  const ainv = 1 / al;
  const binv = 1 / bl;

  ax *= ainv;
  ay *= ainv;
  az *= ainv;
  bx *= binv;
  by *= binv;
  bz *= binv;

  const dot = ax * bx + ay * by + az * bz;

  if (dot > 1 - EPS) {
    return quatIdentity(out);
  }

  if (dot < -1 + EPS) {
    let ox = ay * bz - az * by;
    let oy = az * bx - ax * bz;
    let oz = ax * by - ay * bx;
    let ol = Math.sqrt(ox * ox + oy * oy + oz * oz);

    if (ol < EPS) {
      ox = 1;
      oy = 0;
      oz = 0;
      ol = 1;
    }

    const inv = 1 / ol;
    return quatFromAxisAngle(out, ox * inv, oy * inv, oz * inv, PI);
  }

  out[0] = ay * bz - az * by;
  out[1] = az * bx - ax * bz;
  out[2] = ax * by - ay * bx;
  out[3] = 1 + dot;

  return quatNormalize(out, out);
}

// ============================================================================
// 3. MATRIX 3x3 (row-major internal: m00 m01 m02 / m10 m11 m12 / m20 m21 m22)
// ============================================================================
function mat3Identity(out9) {
  out9[0] = 1; out9[1] = 0; out9[2] = 0;
  out9[3] = 0; out9[4] = 1; out9[5] = 0;
  out9[6] = 0; out9[7] = 0; out9[8] = 1;
  return out9;
}

function mat3FromQuat(out9, q) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;

  out9[0] = 1 - yy - zz;
  out9[1] = xy - wz;
  out9[2] = xz + wy;

  out9[3] = xy + wz;
  out9[4] = 1 - xx - zz;
  out9[5] = yz - wx;

  out9[6] = xz - wy;
  out9[7] = yz + wx;
  out9[8] = 1 - xx - yy;

  return out9;
}

function mat3ToQuat(out4, m9) {
  const m00 = m9[0], m01 = m9[1], m02 = m9[2];
  const m10 = m9[3], m11 = m9[4], m12 = m9[5];
  const m20 = m9[6], m21 = m9[7], m22 = m9[8];
  const trace = m00 + m11 + m22;

  let x, y, z, w, s;

  if (trace > 0) {
    s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }

  out4[0] = x;
  out4[1] = y;
  out4[2] = z;
  out4[3] = w;

  return quatNormalize(out4, out4);
}

function mat3Mul(out9, a9, b9) {
  const a00 = a9[0], a01 = a9[1], a02 = a9[2];
  const a10 = a9[3], a11 = a9[4], a12 = a9[5];
  const a20 = a9[6], a21 = a9[7], a22 = a9[8];

  const b00 = b9[0], b01 = b9[1], b02 = b9[2];
  const b10 = b9[3], b11 = b9[4], b12 = b9[5];
  const b20 = b9[6], b21 = b9[7], b22 = b9[8];

  out9[0] = a00 * b00 + a01 * b10 + a02 * b20;
  out9[1] = a00 * b01 + a01 * b11 + a02 * b21;
  out9[2] = a00 * b02 + a01 * b12 + a02 * b22;

  out9[3] = a10 * b00 + a11 * b10 + a12 * b20;
  out9[4] = a10 * b01 + a11 * b11 + a12 * b21;
  out9[5] = a10 * b02 + a11 * b12 + a12 * b22;

  out9[6] = a20 * b00 + a21 * b10 + a22 * b20;
  out9[7] = a20 * b01 + a21 * b11 + a22 * b21;
  out9[8] = a20 * b02 + a21 * b12 + a22 * b22;

  return out9;
}

// ============================================================================
// 4. MATRIX 4x4 (column-major, three.js-compatible: translation at 12,13,14)
// ============================================================================
function mat4Identity(out16) {
  out16[0] = 1; out16[1] = 0; out16[2] = 0; out16[3] = 0;
  out16[4] = 0; out16[5] = 1; out16[6] = 0; out16[7] = 0;
  out16[8] = 0; out16[9] = 0; out16[10] = 1; out16[11] = 0;
  out16[12] = 0; out16[13] = 0; out16[14] = 0; out16[15] = 1;
  return out16;
}

function mat4FromQuatTranslation(out16, q, tx, ty, tz) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;

  out16[0] = 1 - yy - zz;
  out16[1] = xy + wz;
  out16[2] = xz - wy;
  out16[3] = 0;

  out16[4] = xy - wz;
  out16[5] = 1 - xx - zz;
  out16[6] = yz + wx;
  out16[7] = 0;

  out16[8] = xz + wy;
  out16[9] = yz - wx;
  out16[10] = 1 - xx - yy;
  out16[11] = 0;

  out16[12] = safeNumber(tx, 0);
  out16[13] = safeNumber(ty, 0);
  out16[14] = safeNumber(tz, 0);
  out16[15] = 1;

  return out16;
}

function mat4ToQuat(out4, m16) {
  _mat9[0] = m16[0];
  _mat9[1] = m16[4];
  _mat9[2] = m16[8];
  _mat9[3] = m16[1];
  _mat9[4] = m16[5];
  _mat9[5] = m16[9];
  _mat9[6] = m16[2];
  _mat9[7] = m16[6];
  _mat9[8] = m16[10];

  return mat3ToQuat(out4, _mat9);
}

function mat4GetTranslation(out3, m16) {
  out3[0] = m16[12];
  out3[1] = m16[13];
  out3[2] = m16[14];
  return out3;
}

// ============================================================================
// 5. EULER CONVENTIONS (24: uppercase intrinsic, lowercase extrinsic)
// ============================================================================
function axisIndex(ch) {
  if (ch === "X" || ch === "x") {
    return 0;
  }

  if (ch === "Y" || ch === "y") {
    return 1;
  }

  return 2;
}

function permutationSign(i, j, k) {
  if ((i === 0 && j === 1 && k === 2) ||
      (i === 1 && j === 2 && k === 0) ||
      (i === 2 && j === 0 && k === 1)) {
    return 1;
  }

  return -1;
}

function parseEulerConvention(convention) {
  const raw = String(convention || "ZYX");
  const upper = raw.toUpperCase();
  const first = raw.charAt(0);
  const intrinsic = first === first.toUpperCase();
  const seq = intrinsic ? upper : upper.split("").reverse().join("");

  return {
    raw: raw,
    intrinsic: intrinsic,
    seq: seq,
    i: axisIndex(seq.charAt(0)),
    j: axisIndex(seq.charAt(1)),
    k: axisIndex(seq.charAt(2))
  };
}

function elementaryQuatFromAxisAngle(out, axis, angle) {
  if (axis === 0) {
    const h = angle * 0.5;
    out[0] = Math.sin(h);
    out[1] = 0;
    out[2] = 0;
    out[3] = Math.cos(h);
    return out;
  }

  if (axis === 1) {
    const h = angle * 0.5;
    out[0] = 0;
    out[1] = Math.sin(h);
    out[2] = 0;
    out[3] = Math.cos(h);
    return out;
  }

  const h = angle * 0.5;
  out[0] = 0;
  out[1] = 0;
  out[2] = Math.sin(h);
  out[3] = Math.cos(h);
  return out;
}

function eulerToQuat(out4, convention, a0, a1, a2) {
  const parsed = parseEulerConvention(convention);
  const seq = parsed.seq;

  elementaryQuatFromAxisAngle(_q1, axisIndex(seq.charAt(0)), safeNumber(a0, 0));
  elementaryQuatFromAxisAngle(_q2, axisIndex(seq.charAt(1)), safeNumber(a1, 0));
  elementaryQuatFromAxisAngle(_q3, axisIndex(seq.charAt(2)), safeNumber(a2, 0));

  quatMul(_qOut, _q1, _q2);
  quatMul(out4, _qOut, _q3);

  return quatNormalize(out4, out4);
}

function mat3ToEulerIntrinsic(out3, m9, seq) {
  const i = axisIndex(seq.charAt(0));
  const j = axisIndex(seq.charAt(1));
  const k = axisIndex(seq.charAt(2));

  const m00 = m9[0], m01 = m9[1], m02 = m9[2];
  const m10 = m9[3], m11 = m9[4], m12 = m9[5];
  const m20 = m9[6], m21 = m9[7], m22 = m9[8];

  function elem(r, c) {
    if (r === 0) {
      return c === 0 ? m00 : (c === 1 ? m01 : m02);
    }

    if (r === 1) {
      return c === 0 ? m10 : (c === 1 ? m11 : m12);
    }

    return c === 0 ? m20 : (c === 1 ? m21 : m22);
  }

  if (i !== k) {
    const sigma = permutationSign(i, j, k);
    const sinBeta = clamp11(sigma * elem(i, k));
    const beta = Math.asin(sinBeta);
    const cosBeta = Math.cos(beta);

    if (cosBeta > GIMBAL_EPS) {
      out3[0] = Math.atan2(-sigma * elem(j, k), elem(k, k));
      out3[1] = beta;
      out3[2] = Math.atan2(-sigma * elem(i, j), elem(i, i));
      return out3;
    }

    const sBeta = sinBeta >= 0 ? 1 : -1;
    out3[0] = Math.atan2(sigma * elem(k, j), -sigma * sBeta * elem(k, i));
    out3[1] = beta;
    out3[2] = 0;
    return out3;
  }

  const remaining = 3 - i - j;
  const tau = permutationSign(i, j, remaining);
  const cosBeta = clamp11(elem(i, i));
  const beta = Math.acos(cosBeta);
  const sinBeta = Math.sqrt(Math.max(0, 1 - cosBeta * cosBeta));

  if (sinBeta > GIMBAL_EPS) {
    if (tau > 0) {
      out3[0] = Math.atan2(elem(remaining, i), elem(j, i));
      out3[1] = beta;
      out3[2] = Math.atan2(elem(i, remaining), -elem(i, j));
    } else {
      out3[0] = Math.atan2(elem(j, i), elem(remaining, i));
      out3[1] = beta;
      out3[2] = Math.atan2(elem(i, j), -elem(i, remaining));
    }

    return out3;
  }

  out3[1] = beta;
  out3[2] = 0;

  if (cosBeta > 0) {
    out3[0] = Math.atan2(tau * elem(remaining, j), elem(j, j));
  } else {
    out3[0] = Math.atan2(tau * elem(j, remaining), -elem(j, j));
  }

  return out3;
}

function quatToEuler(out3, q4, convention) {
  const parsed = parseEulerConvention(convention);

  quatCopy(_q0, q4);
  quatNormalize(_q0, _q0);
  mat3FromQuat(_mat9, _q0);
  mat3ToEulerIntrinsic(_euler3, _mat9, parsed.seq);

  if (parsed.intrinsic) {
    out3[0] = _euler3[0];
    out3[1] = _euler3[1];
    out3[2] = _euler3[2];
  } else {
    out3[0] = _euler3[2];
    out3[1] = _euler3[1];
    out3[2] = _euler3[0];
  }

  return out3;
}

// ============================================================================
// 6. MODIFIED RODRIGUES PARAMETERS / SHADOW MRP
// ============================================================================
function quatToMRP(out3, q) {
  let x = q[0], y = q[1], z = q[2], w = q[3];

  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }

  const denom = 1 + w;

  if (denom < EPS) {
    out3[0] = 0;
    out3[1] = 0;
    out3[2] = 0;
    return out3;
  }

  const inv = 1 / denom;
  out3[0] = x * inv;
  out3[1] = y * inv;
  out3[2] = z * inv;

  return out3;
}

function mrpToQuat(out4, mx, my, mz) {
  const d = mx * mx + my * my + mz * mz;
  const inv = 1 / (1 + d);

  out4[0] = 2 * mx * inv;
  out4[1] = 2 * my * inv;
  out4[2] = 2 * mz * inv;
  out4[3] = (1 - d) * inv;

  return quatNormalize(out4, out4);
}

function mrpToShadowMRP(out3, m3) {
  const d = m3[0] * m3[0] + m3[1] * m3[1] + m3[2] * m3[2];

  if (d < EPS) {
    out3[0] = 0;
    out3[1] = 0;
    out3[2] = 0;
    return out3;
  }

  const inv = -1 / d;
  out3[0] = m3[0] * inv;
  out3[1] = m3[1] * inv;
  out3[2] = m3[2] * inv;

  return out3;
}

function shadowMrpToQuat(out4, sx, sy, sz) {
  const d = sx * sx + sy * sy + sz * sz;

  if (d < EPS) {
    return quatIdentity(out4);
  }

  const inv = 1 / (1 + d);
  out4[0] = -2 * sx * inv;
  out4[1] = -2 * sy * inv;
  out4[2] = -2 * sz * inv;
  out4[3] = (d - 1) * inv;

  return quatNormalize(out4, out4);
}

// ============================================================================
// 7. DUAL QUATERNION (rigid transform: real quat + dual quat, 8 floats)
// ============================================================================
function dualQuatFromMat4(out8, m16) {
  mat4ToQuat(_q0, m16);
  mat4GetTranslation(_v0, m16);

  const tx = _v0[0], ty = _v0[1], tz = _v0[2];
  const qx = _q0[0], qy = _q0[1], qz = _q0[2], qw = _q0[3];

  // t_quat = [tx, ty, tz, 0]
  // dual = 0.5 * t_quat * q
  out8[0] = qx;
  out8[1] = qy;
  out8[2] = qz;
  out8[3] = qw;

  out8[4] = 0.5 * (tx * qw + ty * qz - tz * qy);
  out8[5] = 0.5 * (ty * qw + tz * qx - tx * qz);
  out8[6] = 0.5 * (tz * qw + tx * qy - ty * qx);
  out8[7] = 0.5 * (-tx * qx - ty * qy - tz * qz);

  return out8;
}

function dualQuatToMat4(out16, d8) {
  const qx = d8[0], qy = d8[1], qz = d8[2], qw = d8[3];
  const dx = d8[4], dy = d8[5], dz = d8[6], dw = d8[7];

  _q0[0] = qx;
  _q0[1] = qy;
  _q0[2] = qz;
  _q0[3] = qw;
  quatNormalize(_q0, _q0);

  quatConjugate(_q1, _q0);

  _q2[0] = dx;
  _q2[1] = dy;
  _q2[2] = dz;
  _q2[3] = dw;

  quatMul(_q3, _q2, _q1);

  const tx = 2 * _q3[0];
  const ty = 2 * _q3[1];
  const tz = 2 * _q3[2];

  return mat4FromQuatTranslation(out16, _q0, tx, ty, tz);
}

// ============================================================================
// 8. ALL-PAIRS DISPATCHER
// ============================================================================
function rotationToQuat(out4, rep, src, offset, options) {
  offset = offset === undefined ? 0 : offset | 0;
  options = options || {};

  switch (resolveRep(rep)) {
    case REP_QUAT:
      out4[0] = src[offset];
      out4[1] = src[offset + 1];
      out4[2] = src[offset + 2];
      out4[3] = src[offset + 3];
      return quatNormalize(out4, out4);

    case REP_EULER:
      return eulerToQuat(out4, options.convention || "ZYX", src[offset], src[offset + 1], src[offset + 2]);

    case REP_AXIS_ANGLE:
      return quatFromAxisAngle(out4, src[offset], src[offset + 1], src[offset + 2], src[offset + 3]);

    case REP_ROT_VECTOR:
    case REP_EXP_MAP:
      return quatFromRotationVector(out4, src[offset], src[offset + 1], src[offset + 2]);

    case REP_MAT3:
      _mat9[0] = src[offset];
      _mat9[1] = src[offset + 1];
      _mat9[2] = src[offset + 2];
      _mat9[3] = src[offset + 3];
      _mat9[4] = src[offset + 4];
      _mat9[5] = src[offset + 5];
      _mat9[6] = src[offset + 6];
      _mat9[7] = src[offset + 7];
      _mat9[8] = src[offset + 8];
      return mat3ToQuat(out4, _mat9);

    case REP_MAT4:
      return mat4ToQuat(out4, src.subarray ? src.subarray(offset, offset + 16) : src);

    case REP_MRP:
      return mrpToQuat(out4, src[offset], src[offset + 1], src[offset + 2]);

    case REP_SHADOW_MRP:
      return shadowMrpToQuat(out4, src[offset], src[offset + 1], src[offset + 2]);

    case REP_DUAL_QUAT:
      out4[0] = src[offset];
      out4[1] = src[offset + 1];
      out4[2] = src[offset + 2];
      out4[3] = src[offset + 3];
      return quatNormalize(out4, out4);

    default:
      return quatIdentity(out4);
  }
}

function quatToRotation(out, rep, q4, offset, options) {
  offset = offset === undefined ? 0 : offset | 0;
  options = options || {};

  switch (resolveRep(rep)) {
    case REP_QUAT:
      out[offset] = q4[0];
      out[offset + 1] = q4[1];
      out[offset + 2] = q4[2];
      out[offset + 3] = q4[3];
      return out;

    case REP_EULER:
      quatToEuler(_euler3, q4, options.convention || "ZYX");
      out[offset] = _euler3[0];
      out[offset + 1] = _euler3[1];
      out[offset + 2] = _euler3[2];
      return out;

    case REP_AXIS_ANGLE:
      quatToAxisAngle(_q0, q4);
      out[offset] = _q0[0];
      out[offset + 1] = _q0[1];
      out[offset + 2] = _q0[2];
      out[offset + 3] = _q0[3];
      return out;

    case REP_ROT_VECTOR:
    case REP_LOG_MAP:
    case REP_EXP_MAP:
      quatToRotationVector(_v0, q4);
      out[offset] = _v0[0];
      out[offset + 1] = _v0[1];
      out[offset + 2] = _v0[2];
      return out;

    case REP_MAT3:
      mat3FromQuat(_mat9, q4);

      for (let i = 0; i < 9; i++) {
        out[offset + i] = _mat9[i];
      }

      return out;

    case REP_MAT4:
      mat4FromQuatTranslation(_mat16, q4, 0, 0, 0);

      for (let i = 0; i < 16; i++) {
        out[offset + i] = _mat16[i];
      }

      return out;

    case REP_MRP:
      quatToMRP(_mrp3, q4);
      out[offset] = _mrp3[0];
      out[offset + 1] = _mrp3[1];
      out[offset + 2] = _mrp3[2];
      return out;

    case REP_SHADOW_MRP:
      quatToMRP(_mrp3, q4);
      mrpToShadowMRP(_mrp3, _mrp3);
      out[offset] = _mrp3[0];
      out[offset + 1] = _mrp3[1];
      out[offset + 2] = _mrp3[2];
      return out;

    case REP_DUAL_QUAT:
      dualQuatFromMat4(_dual8, mat4FromQuatTranslation(_mat16, q4, 0, 0, 0));

      for (let i = 0; i < 8; i++) {
        out[offset + i] = _dual8[i];
      }

      return out;

    default:
      return out;
  }
}

export function convertRotation(out, outRep, inRep, src, srcOffset, options) {
  rotationToQuat(_qOut, inRep, src, srcOffset, options);
  return quatToRotation(out, outRep, _qOut, 0, options);
}

export function toQuat(out4, rep, src, srcOffset, options) {
  return rotationToQuat(out4, rep, src, srcOffset, options);
}

export function fromQuat(out, rep, q4, offset, options) {
  return quatToRotation(out, rep, q4, offset, options);
}

// ============================================================================
// 9. SOA HELPERS
// ============================================================================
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
    channels: 3,
    x: x,
    y: y,
    z: z,
    arrays: [x, y, z]
  };
}

function _tryCreateVec4SOA(count, ArrayType) {
  try {
    if (vec4 && typeof vec4.createVec4SOA === "function") {
      return vec4.createVec4SOA(count, ArrayType);
    }
  } catch (error) {
    /* fallback */
  }

  const T = ArrayType || getArrayType();
  const x = new T(count);
  const y = new T(count);
  const z = new T(count);
  const w = new T(count);

  return {
    count: count,
    dim: 4,
    channels: 4,
    x: x,
    y: y,
    z: z,
    w: w,
    arrays: [x, y, z, w]
  };
}

function _tryCreateQuatSOA(count, ArrayType) {
  try {
    if (quat && typeof quat.createQuatSOA === "function") {
      return quat.createQuatSOA(count, ArrayType);
    }
  } catch (error) {
    /* fallback */
  }

  return _tryCreateVec4SOA(count, ArrayType);
}

function _createMat3SOA(count, ArrayType) {
  const T = ArrayType || getArrayType();

  return {
    count: count,
    dim: 9,
    channels: 9,
    m00: new T(count),
    m01: new T(count),
    m02: new T(count),
    m10: new T(count),
    m11: new T(count),
    m12: new T(count),
    m20: new T(count),
    m21: new T(count),
    m22: new T(count),
    arrays: []
  };
}

function _createDualQuatSOA(count, ArrayType) {
  const T = ArrayType || getArrayType();

  return {
    count: count,
    dim: 8,
    channels: 8,
    rx: new T(count),
    ry: new T(count),
    rz: new T(count),
    rw: new T(count),
    dx: new T(count),
    dy: new T(count),
    dz: new T(count),
    dw: new T(count),
    arrays: []
  };
}

function _readVec3(source, i, stride, out3) {
  if (source && source.x !== undefined && source.count !== undefined) {
    out3[0] = source.x[i];
    out3[1] = source.y[i];
    out3[2] = source.z ? source.z[i] : 0;
    return out3;
  }

  const st = stride === undefined ? 3 : stride | 0;
  const o = i * st;
  out3[0] = source[o];
  out3[1] = source[o + 1];
  out3[2] = st > 2 ? source[o + 2] : 0;
  return out3;
}

function _readQuat(source, i, stride, out4) {
  if (source && source.x !== undefined && source.count !== undefined) {
    out4[0] = source.x[i];
    out4[1] = source.y[i];
    out4[2] = source.z[i];
    out4[3] = source.w ? source.w[i] : 1;
    return out4;
  }

  const st = stride === undefined ? 4 : stride | 0;
  const o = i * st;
  out4[0] = source[o];
  out4[1] = source[o + 1];
  out4[2] = source[o + 2];
  out4[3] = source[o + 3];
  return out4;
}

function _writeVec3(target, i, stride, x, y, z) {
  if (target && target.x !== undefined && target.count !== undefined) {
    target.x[i] = x;
    target.y[i] = y;

    if (target.z) {
      target.z[i] = z;
    }

    return target;
  }

  const st = stride === undefined ? 3 : stride | 0;
  const o = i * st;
  target[o] = x;
  target[o + 1] = y;

  if (st > 2) {
    target[o + 2] = z;
  }

  return target;
}

function _writeQuat(target, i, stride, x, y, z, w) {
  if (target && target.x !== undefined && target.count !== undefined) {
    target.x[i] = x;
    target.y[i] = y;
    target.z[i] = z;

    if (target.w) {
      target.w[i] = w;
    }

    return target;
  }

  const st = stride === undefined ? 4 : stride | 0;
  const o = i * st;
  target[o] = x;
  target[o + 1] = y;
  target[o + 2] = z;
  target[o + 3] = w;
  return target;
}

// ============================================================================
// 10. SCRATCH POOL
// ============================================================================
export class RotationScratch {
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

    return this;
  }

  static acquire(size, floats, ints) {
    const pool = RotationScratch._warm;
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
      s = new RotationScratch(0);
    }

    s.ensure(size || 0, floats || 2, ints || 2);
    return s;
  }

  static release(s) {
    if (!s) {
      return;
    }

    const pool = RotationScratch._warm;

    if (pool.length < RotationScratch.MAX_POOLED) {
      pool.push(s);
    }
  }

  static resetWarmPool() {
    RotationScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      RotationScratch._warm.push(new RotationScratch(256));
    }
  }
}

RotationScratch._warm = [];
RotationScratch.MAX_POOLED = 16;

(function warmRotationScratch() {
  for (let i = 0; i < 4; i++) {
    RotationScratch._warm.push(new RotationScratch(256));
  }
})();

export function createRotationScratchPool(capacity) {
  return createPool(
    function createRotationScratchFactory() {
      return new RotationScratch(0);
    },
    capacity || 16,
    function resetRotationScratch(s) {
      s.reset();
    }
  );
}

const _rotationScratchPool = createRotationScratchPool(16);

export function acquireRotationScratch(size, floats, ints) {
  const s = _rotationScratchPool.acquire();
  s.ensure(size || 0, floats || 2, ints || 2);
  return s;
}

export function releaseRotationScratch(s) {
  if (s) {
    _rotationScratchPool.release(s);
  }
}

// ============================================================================
// 11. BATCH STATE
// ============================================================================
export class RotationBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = count > 0 ? count | 0 : 0;
    this._dtype = options.ArrayType || getArrayType();
    this.eulerConvention = options.eulerConvention || "ZYX";
    this.fields = {};
    this.activeFields = [];
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackRotation(this);
    }

    this.ensureQuat();

    if (options.fields && options.fields.length) {
      this.requestFields(options.fields);
    }
  }

  requestFields(list) {
    if (!list) {
      return this;
    }

    for (let i = 0; i < list.length; i++) {
      this.ensureField(list[i]);
    }

    return this;
  }

  ensureField(repNameOrId) {
    const rep = resolveRep(repNameOrId);

    switch (rep) {
      case REP_QUAT:
        return this.ensureQuat();
      case REP_EULER:
        return this.ensureEuler();
      case REP_AXIS_ANGLE:
        return this.ensureAxisAngle();
      case REP_ROT_VECTOR:
      case REP_EXP_MAP:
      case REP_LOG_MAP:
        return this.ensureRotVector();
      case REP_MAT3:
        return this.ensureMat3();
      case REP_MAT4:
        return this.ensureMat4();
      case REP_MRP:
        return this.ensureMRP();
      case REP_SHADOW_MRP:
        return this.ensureShadowMRP();
      case REP_DUAL_QUAT:
        return this.ensureDualQuat();
      default:
        return this.ensureQuat();
    }
  }

  _registerField(name, ref) {
    this.fields[name] = ref;

    if (this.activeFields.indexOf(name) === -1) {
      this.activeFields.push(name);
    }

    return ref;
  }

  ensureQuat() {
    if (this.fields.quat) {
      return this.fields.quat;
    }

    return this._registerField("quat", _tryCreateQuatSOA(this.count, this._dtype));
  }

  ensureEuler() {
    if (this.fields.euler) {
      return this.fields.euler;
    }

    return this._registerField("euler", _tryCreateVec3SOA(this.count, this._dtype));
  }

  ensureAxisAngle() {
    if (this.fields.axisAngle) {
      return this.fields.axisAngle;
    }

    return this._registerField("axisAngle", _tryCreateVec4SOA(this.count, this._dtype));
  }

  ensureRotVector() {
    if (this.fields.rotVector) {
      return this.fields.rotVector;
    }

    return this._registerField("rotVector", _tryCreateVec3SOA(this.count, this._dtype));
  }

  ensureMat3() {
    if (this.fields.mat3) {
      return this.fields.mat3;
    }

    return this._registerField("mat3", _createMat3SOA(this.count, this._dtype));
  }

  ensureMat4() {
    if (this.fields.mat4) {
      return this.fields.mat4;
    }

    const T = this._dtype;
    const ref = {
      count: this.count,
      dim: 16,
      channels: 16,
      arrays: []
    };

    for (let i = 0; i < 16; i++) {
      ref["m" + i] = new T(this.count);
      ref.arrays.push(ref["m" + i]);
    }

    return this._registerField("mat4", ref);
  }

  ensureMRP() {
    if (this.fields.mrp) {
      return this.fields.mrp;
    }

    return this._registerField("mrp", _tryCreateVec3SOA(this.count, this._dtype));
  }

  ensureShadowMRP() {
    if (this.fields.shadowMrp) {
      return this.fields.shadowMrp;
    }

    return this._registerField("shadowMrp", _tryCreateVec3SOA(this.count, this._dtype));
  }

  ensureDualQuat() {
    if (this.fields.dualQuat) {
      return this.fields.dualQuat;
    }

    return this._registerField("dualQuat", _createDualQuatSOA(this.count, this._dtype));
  }

  getField(repNameOrId) {
    const rep = resolveRep(repNameOrId);

    switch (rep) {
      case REP_QUAT: return this.fields.quat || null;
      case REP_EULER: return this.fields.euler || null;
      case REP_AXIS_ANGLE: return this.fields.axisAngle || null;
      case REP_ROT_VECTOR:
      case REP_EXP_MAP:
      case REP_LOG_MAP: return this.fields.rotVector || null;
      case REP_MAT3: return this.fields.mat3 || null;
      case REP_MAT4: return this.fields.mat4 || null;
      case REP_MRP: return this.fields.mrp || null;
      case REP_SHADOW_MRP: return this.fields.shadowMrp || null;
      case REP_DUAL_QUAT: return this.fields.dualQuat || null;
      default: return this.fields.quat || null;
    }
  }

  setQuat(x, y, z, w, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _q0[0] = x[i];
      _q0[1] = y[i];
      _q0[2] = z[i];
      _q0[3] = w[i];
      quatNormalize(_q0, _q0);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  fromEuler(angles, convention, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const conv = convention || this.eulerConvention;
    this.eulerConvention = conv;

    for (let i = 0; i < n; i++) {
      _readVec3(angles, i, 3, _v0);
      eulerToQuat(_q0, conv, _v0[0], _v0[1], _v0[2]);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  toEuler(angles, convention, count) {
    const q = this.ensureQuat();
    const out = angles || this.ensureEuler();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const conv = convention || this.eulerConvention;

    for (let i = 0; i < n; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];
      quatToEuler(_euler3, _q0, conv);
      _writeVec3(out, i, 3, _euler3[0], _euler3[1], _euler3[2]);
    }

    return this;
  }

  fromAxisAngle(axis, angles, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _readVec3(axis, i, 3, _v0);
      const angle = angles && angles[i] !== undefined ? angles[i] : (angles && angles.count !== undefined ? angles.w[i] : 0);
      quatFromAxisAngle(_q0, _v0[0], _v0[1], _v0[2], angle);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  toAxisAngle(axis, angles, count) {
    const q = this.ensureQuat();
    const outAxis = axis || this.ensureAxisAngle();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];
      quatToAxisAngle(_q1, _q0);

      if (outAxis.x !== undefined) {
        outAxis.x[i] = _q1[0];
        outAxis.y[i] = _q1[1];
        outAxis.z[i] = _q1[2];

        if (outAxis.w) {
          outAxis.w[i] = _q1[3];
        }
      } else {
        const o = i * 4;
        outAxis[o] = _q1[0];
        outAxis[o + 1] = _q1[1];
        outAxis[o + 2] = _q1[2];
        outAxis[o + 3] = _q1[3];
      }
    }

    return this;
  }

  fromRotVector(rotVec, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _readVec3(rotVec, i, 3, _v0);
      quatFromRotationVector(_q0, _v0[0], _v0[1], _v0[2]);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  toRotVector(outRotVec, count) {
    const q = this.ensureQuat();
    const out = outRotVec || this.ensureRotVector();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];
      quatToRotationVector(_v0, _q0);
      _writeVec3(out, i, 3, _v0[0], _v0[1], _v0[2]);
    }

    return this;
  }

  fromMat3(m9, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      const o = i * 9;

      _mat9[0] = m9[o];
      _mat9[1] = m9[o + 1];
      _mat9[2] = m9[o + 2];
      _mat9[3] = m9[o + 3];
      _mat9[4] = m9[o + 4];
      _mat9[5] = m9[o + 5];
      _mat9[6] = m9[o + 6];
      _mat9[7] = m9[o + 7];
      _mat9[8] = m9[o + 8];

      mat3ToQuat(_q0, _mat9);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  toMat3(outMat3, count) {
    const q = this.ensureQuat();
    const out = outMat3 || this.ensureMat3();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];
      mat3FromQuat(_mat9, _q0);

      if (out.m00 !== undefined) {
        out.m00[i] = _mat9[0];
        out.m01[i] = _mat9[1];
        out.m02[i] = _mat9[2];
        out.m10[i] = _mat9[3];
        out.m11[i] = _mat9[4];
        out.m12[i] = _mat9[5];
        out.m20[i] = _mat9[6];
        out.m21[i] = _mat9[7];
        out.m22[i] = _mat9[8];
      } else {
        const o = i * 9;

        for (let k = 0; k < 9; k++) {
          out[o + k] = _mat9[k];
        }
      }
    }

    return this;
  }

  fromMat4(m16, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      const o = i * 16;

      for (let k = 0; k < 16; k++) {
        _mat16[k] = m16[o + k];
      }

      mat4ToQuat(_q0, _mat16);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  toMat4(outMat4, translations, count) {
    const q = this.ensureQuat();
    const out = outMat4 || this.ensureMat4();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];

      let tx = 0;
      let ty = 0;
      let tz = 0;

      if (translations) {
        _readVec3(translations, i, 3, _v0);
        tx = _v0[0];
        ty = _v0[1];
        tz = _v0[2];
      }

      mat4FromQuatTranslation(_mat16, _q0, tx, ty, tz);

      if (out.m0 !== undefined) {
        for (let k = 0; k < 16; k++) {
          out["m" + k][i] = _mat16[k];
        }
      } else {
        const o = i * 16;

        for (let k = 0; k < 16; k++) {
          out[o + k] = _mat16[k];
        }
      }
    }

    return this;
  }

  fromMRP(mrp, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _readVec3(mrp, i, 3, _v0);
      mrpToQuat(_q0, _v0[0], _v0[1], _v0[2]);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  toMRP(outMRP, count) {
    const q = this.ensureQuat();
    const out = outMRP || this.ensureMRP();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];
      quatToMRP(_mrp3, _q0);
      _writeVec3(out, i, 3, _mrp3[0], _mrp3[1], _mrp3[2]);
    }

    return this;
  }

  fromShadowMRP(shadow, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _readVec3(shadow, i, 3, _v0);
      shadowMrpToQuat(_q0, _v0[0], _v0[1], _v0[2]);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  toShadowMRP(outShadow, count) {
    const q = this.ensureQuat();
    const out = outShadow || this.ensureShadowMRP();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];
      quatToMRP(_mrp3, _q0);
      mrpToShadowMRP(_mrp3, _mrp3);
      _writeVec3(out, i, 3, _mrp3[0], _mrp3[1], _mrp3[2]);
    }

    return this;
  }

  fromDualQuat(dual, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      const o = i * 8;
      _q0[0] = dual[o];
      _q0[1] = dual[o + 1];
      _q0[2] = dual[o + 2];
      _q0[3] = dual[o + 3];
      quatNormalize(_q0, _q0);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  toDualQuat(outDual, translations, count) {
    const q = this.ensureQuat();
    const out = outDual || this.ensureDualQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];

      let tx = 0;
      let ty = 0;
      let tz = 0;

      if (translations) {
        _readVec3(translations, i, 3, _v0);
        tx = _v0[0];
        ty = _v0[1];
        tz = _v0[2];
      }

      mat4FromQuatTranslation(_mat16, _q0, tx, ty, tz);
      dualQuatFromMat4(_dual8, _mat16);

      out.rx[i] = _dual8[0];
      out.ry[i] = _dual8[1];
      out.rz[i] = _dual8[2];
      out.rw[i] = _dual8[3];
      out.dx[i] = _dual8[4];
      out.dy[i] = _dual8[5];
      out.dz[i] = _dual8[6];
      out.dw[i] = _dual8[7];
    }

    return this;
  }

  shortArcFromVectors(a, b, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);

    for (let i = 0; i < n; i++) {
      _readVec3(a, i, 3, _v0);
      _readVec3(b, i, 3, _v1);
      quatShortArcFromVectors(_q0, _v0[0], _v0[1], _v0[2], _v1[0], _v1[1], _v1[2]);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }

    return this;
  }

  integrateAngularVelocity(omega, dt, mode, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const step = safeNumber(dt, 0);
    const local = mode === "local" || mode === 1;

    for (let i = 0; i < n; i++) {
      _readVec3(omega, i, 3, _v0);
      quatFromRotationVector(_q1, _v0[0] * step, _v0[1] * step, _v0[2] * step);

      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];

      if (local) {
        quatMul(_q2, _q0, _q1);
      } else {
        quatMul(_q2, _q1, _q0);
      }

      quatNormalize(_q2, _q2);
      q.x[i] = _q2[0];
      q.y[i] = _q2[1];
      q.z[i] = _q2[2];
      q.w[i] = _q2[3];
    }

    return this;
  }

  slerp(a, b, t, count) {
    const q = this.ensureQuat();
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const tt = safeNumber(t, 0);

    for (let i = 0; i < n; i++) {
      _readQuat(a, i, 4, _q0);
      _readQuat(b, i, 4, _q1);
      quatSlerp(_q2, _q0, _q1, tt);
      q.x[i] = _q2[0];
      q.y[i] = _q2[1];
      q.z[i] = _q2[2];
      q.w[i] = _q2[3];
    }

    return this;
  }

  convert(outRep, inRep, source, options, count) {
    const q = this.ensureQuat();
    const out = this.ensureField(outRep);
    const n = count === undefined ? this.count : Math.min(count | 0, this.count);
    const opts = options || {};

    if (resolveRep(inRep) === REP_QUAT) {
      for (let i = 0; i < n; i++) {
        _q0[0] = q.x[i];
        _q0[1] = q.y[i];
        _q0[2] = q.z[i];
        _q0[3] = q.w[i];
        quatToRotation(out, outRep, _q0, i * REP_CHANNELS[resolveRep(outRep)], opts);
      }

      return this;
    }

    for (let i = 0; i < n; i++) {
      rotationToQuat(_q0, inRep, source, i * REP_CHANNELS[resolveRep(inRep)], opts);
      quatToRotation(out, outRep, _q0, i * REP_CHANNELS[resolveRep(outRep)], opts);
    }

    return this;
  }

  reset() {
    for (let i = 0; i < this.activeFields.length; i++) {
      const ref = this.fields[this.activeFields[i]];

      if (!ref) {
        continue;
      }

      if (ref.arrays && ref.arrays.length) {
        for (let k = 0; k < ref.arrays.length; k++) {
          ref.arrays[k].fill(0);
        }
      } else if (ref.fill) {
        ref.fill(0);
      }
    }

    const q = this.fields.quat;

    if (q) {
      for (let i = 0; i < q.count; i++) {
        q.x[i] = 0;
        q.y[i] = 0;
        q.z[i] = 0;
        q.w[i] = 1;
      }
    }

    return this;
  }

  migrate(targetPrecision) {
    const T = targetPrecision ? getArrayType(targetPrecision) : getArrayType();

    if (T === this._dtype) {
      return this;
    }

    const n = this.count;

    for (let i = 0; i < this.activeFields.length; i++) {
      const name = this.activeFields[i];
      const old = this.fields[name];

      if (!old) {
        continue;
      }

      if (old.arrays && old.arrays.length) {
        for (let k = 0; k < old.arrays.length; k++) {
          const next = new T(n);
          next.set(old.arrays[k]);
          old.arrays[k] = next;

          const key = Object.keys(old)[k];
          if (key && key !== "arrays" && key !== "count" && key !== "dim" && key !== "channels") {
              old[key] = next;
          }
        }
      } else if (old.length !== undefined) {
        const next = new T(old.length);
        next.set(old);
        this.fields[name] = next;
      }
    }

    const q = this.fields.quat;

    if (q) {
      q.x = new T(n); q.x.set(this.fields.quat.x);
      q.y = new T(n); q.y.set(this.fields.quat.y);
      q.z = new T(n); q.z.set(this.fields.quat.z);
      q.w = new T(n); q.w.set(this.fields.quat.w);
      q.arrays[0] = q.x;
      q.arrays[1] = q.y;
      q.arrays[2] = q.z;
      q.arrays[3] = q.w;
    }

    this._dtype = T;
    return this;
  }

  toTransferable(options) {
    return rotationBatchToTransferable(this, options);
  }

  stats() {
    return {
      count: this.count,
      activeFields: this.activeFields.slice(0),
      eulerConvention: this.eulerConvention,
      precision: this._dtype === Float64Array
        ? "f64"
        : (this._dtype === Float16Array ? "f16" : "f32")
    };
  }

  dispose() {
    if (this._tracked) {
      untrackRotation(this);
      this._tracked = false;
    }

    return this;
  }
}

export function createRotationBatch(count, options) {
  return new RotationBatchState(count, options);
}

// ============================================================================
// 12. CHUNKED ASYNC BATCH METHODS
// ============================================================================
export async function batchFromEulerChunked(batch, angles, convention, count, cs, ye, budget) {
  const q = batch.ensureQuat();
  const n = count === undefined ? batch.count : Math.min(count | 0, batch.count);
  const conv = convention || batch.eulerConvention;

  await _chunkedBudget(n, cs, ye, budget, function eulerChunk(start, end) {
    for (let i = start; i < end; i++) {
      _readVec3(angles, i, 3, _v0);
      eulerToQuat(_q0, conv, _v0[0], _v0[1], _v0[2]);
      q.x[i] = _q0[0];
      q.y[i] = _q0[1];
      q.z[i] = _q0[2];
      q.w[i] = _q0[3];
    }
  });

  return batch;
}

export async function batchToEulerChunked(batch, angles, convention, count, cs, ye, budget) {
  const q = batch.ensureQuat();
  const out = angles || batch.ensureEuler();
  const n = count === undefined ? batch.count : Math.min(count | 0, batch.count);
  const conv = convention || batch.eulerConvention;

  await _chunkedBudget(n, cs, ye, budget, function toEulerChunk(start, end) {
    for (let i = start; i < end; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];
      quatToEuler(_euler3, _q0, conv);
      _writeVec3(out, i, 3, _euler3[0], _euler3[1], _euler3[2]);
    }
  });

  return batch;
}

export async function batchToMat3Chunked(batch, outMat3, count, cs, ye, budget) {
  const q = batch.ensureQuat();
  const out = outMat3 || batch.ensureMat3();
  const n = count === undefined ? batch.count : Math.min(count | 0, batch.count);

  await _chunkedBudget(n, cs, ye, budget, function mat3Chunk(start, end) {
    for (let i = start; i < end; i++) {
      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];
      mat3FromQuat(_mat9, _q0);

      if (out.m00 !== undefined) {
        out.m00[i] = _mat9[0];
        out.m01[i] = _mat9[1];
        out.m02[i] = _mat9[2];
        out.m10[i] = _mat9[3];
        out.m11[i] = _mat9[4];
        out.m12[i] = _mat9[5];
        out.m20[i] = _mat9[6];
        out.m21[i] = _mat9[7];
        out.m22[i] = _mat9[8];
      } else {
        const o = i * 9;

        for (let k = 0; k < 9; k++) {
          out[o + k] = _mat9[k];
        }
      }
    }
  });

  return batch;
}

export async function batchIntegrateAngularVelocityChunked(batch, omega, dt, mode, count, cs, ye, budget) {
  const q = batch.ensureQuat();
  const n = count === undefined ? batch.count : Math.min(count | 0, batch.count);
  const step = safeNumber(dt, 0);
  const local = mode === "local" || mode === 1;

  await _chunkedBudget(n, cs, ye, budget, function integrateChunk(start, end) {
    for (let i = start; i < end; i++) {
      _readVec3(omega, i, 3, _v0);
      quatFromRotationVector(_q1, _v0[0] * step, _v0[1] * step, _v0[2] * step);

      _q0[0] = q.x[i];
      _q0[1] = q.y[i];
      _q0[2] = q.z[i];
      _q0[3] = q.w[i];

      if (local) {
        quatMul(_q2, _q0, _q1);
      } else {
        quatMul(_q2, _q1, _q0);
      }

      quatNormalize(_q2, _q2);
      q.x[i] = _q2[0];
      q.y[i] = _q2[1];
      q.z[i] = _q2[2];
      q.w[i] = _q2[3];
    }
  });

  return batch;
}

// ============================================================================
// 13. TRANSFERABLE WORKER PACKETS
// ============================================================================
export function rotationBatchToTransferable(batch, options) {
  options = options || {};
  const fields = options.fields && options.fields.length ? options.fields : ["quat"];
  const n = batch.count | 0;
  const code = _valueTypeCode(batch._dtype === Float64Array ? new Float64Array(1) : (batch._dtype === Float16Array ? new Float16Array(1) : new Float32Array(1)));
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);

  let total = ROT_HEADER_BYTES;
  const packed = [];

  for (let i = 0; i < fields.length; i++) {
    const name = fields[i];
    const rep = resolveRep(name);
    const channels = REP_CHANNELS[rep];
    const ref = batch.getField(rep);

    if (!ref) {
      continue;
    }

    const metaOffset = total;
    total += 8;
    const dataOffset = total;
    total += n * channels * bpe;
    total = (total + 7) & ~7;
    packed.push({ name: name, rep: rep, channels: channels, ref: ref, metaOffset: metaOffset, dataOffset: dataOffset });
  }

  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, ROT_HEADER_INTS);

  header[0] = ROT_MAGIC;
  header[1] = ROT_VERSION;
  header[2] = n;
  header[3] = packed.length;
  header[4] = code;
  header[5] = 0;
  header[6] = 0;
  header[7] = 0;

  for (let i = 0; i < packed.length; i++) {
    const p = packed[i];
    const meta = new Int32Array(buffer, p.metaOffset, 2);
    meta[0] = p.rep;
    meta[1] = p.channels;

    const view = new T(buffer, p.dataOffset, n * p.channels);
    const ref = p.ref;

    if (p.rep === REP_QUAT) {
      for (let j = 0; j < n; j++) {
        const o = j * 4;
        view[o] = ref.x[j];
        view[o + 1] = ref.y[j];
        view[o + 2] = ref.z[j];
        view[o + 3] = ref.w[j];
      }
    } else if (p.channels === 3) {
      for (let j = 0; j < n; j++) {
        const o = j * 3;
        view[o] = ref.x[j];
        view[o + 1] = ref.y[j];
        view[o + 2] = ref.z[j];
      }
    } else if (p.channels === 4) {
      for (let j = 0; j < n; j++) {
        const o = j * 4;
        view[o] = ref.x[j];
        view[o + 1] = ref.y[j];
        view[o + 2] = ref.z[j];
        view[o + 3] = ref.w[j];
      }
    } else if (p.rep === REP_MAT3) {
      for (let j = 0; j < n; j++) {
        const o = j * 9;
        view[o] = ref.m00[j];
        view[o + 1] = ref.m01[j];
        view[o + 2] = ref.m02[j];
        view[o + 3] = ref.m10[j];
        view[o + 4] = ref.m11[j];
        view[o + 5] = ref.m12[j];
        view[o + 6] = ref.m20[j];
        view[o + 7] = ref.m21[j];
        view[o + 8] = ref.m22[j];
      }
    } else if (p.rep === REP_DUAL_QUAT) {
      for (let j = 0; j < n; j++) {
        const o = j * 8;
        view[o] = ref.rx[j];
        view[o + 1] = ref.ry[j];
        view[o + 2] = ref.rz[j];
        view[o + 3] = ref.rw[j];
        view[o + 4] = ref.dx[j];
        view[o + 5] = ref.dy[j];
        view[o + 6] = ref.dz[j];
        view[o + 7] = ref.dw[j];
      }
    }
  }

  return {
    buffer: buffer,
    count: n,
    valueType: code,
    fields: packed.map(function packedName(p) { return p.name; }),
    transferable: [buffer]
  };
}

export function rotationBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, ROT_HEADER_INTS);

  if (header[0] !== ROT_MAGIC) {
    throw new Error("rotationBatchFromTransferable: bad magic");
  }

  if (header[1] !== ROT_VERSION) {
    throw new Error("rotationBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const fieldCount = header[3];
  const code = header[4];
  const T = _ctorForCode(code);
  const bpe = _bytesForCode(code);
  const opts = options || {};

  opts.ArrayType = T;

  const batch = new RotationBatchState(n, opts);
  let offset = ROT_HEADER_BYTES;

  for (let i = 0; i < fieldCount; i++) {
    const meta = new Int32Array(buffer, offset, 2);
    const rep = meta[0];
    const channels = meta[1];
    offset += 8;

    const ref = batch.ensureField(REP_NAMES[rep]);
    const view = new T(buffer, offset, n * channels);

    if (rep === REP_QUAT) {
      for (let j = 0; j < n; j++) {
        const o = j * 4;
        ref.x[j] = view[o];
        ref.y[j] = view[o + 1];
        ref.z[j] = view[o + 2];
        ref.w[j] = view[o + 3];
      }
    } else if (channels === 3) {
      for (let j = 0; j < n; j++) {
        const o = j * 3;
        ref.x[j] = view[o];
        ref.y[j] = view[o + 1];
        ref.z[j] = view[o + 2];
      }
    } else if (channels === 4) {
      for (let j = 0; j < n; j++) {
        const o = j * 4;
        ref.x[j] = view[o];
        ref.y[j] = view[o + 1];
        ref.z[j] = view[o + 2];
        ref.w[j] = view[o + 3];
      }
    } else if (rep === REP_MAT3) {
      for (let j = 0; j < n; j++) {
        const o = j * 9;
        ref.m00[j] = view[o];
        ref.m01[j] = view[o + 1];
        ref.m02[j] = view[o + 2];
        ref.m10[j] = view[o + 3];
        ref.m11[j] = view[o + 4];
        ref.m12[j] = view[o + 5];
        ref.m20[j] = view[o + 6];
        ref.m21[j] = view[o + 7];
        ref.m22[j] = view[o + 8];
      }
    } else if (rep === REP_DUAL_QUAT) {
      for (let j = 0; j < n; j++) {
        const o = j * 8;
        ref.rx[j] = view[o];
        ref.ry[j] = view[o + 1];
        ref.rz[j] = view[o + 2];
        ref.rw[j] = view[o + 3];
        ref.dx[j] = view[o + 4];
        ref.dy[j] = view[o + 5];
        ref.dz[j] = view[o + 6];
        ref.dw[j] = view[o + 7];
      }
    }

    offset += n * channels * bpe;
    offset = (offset + 7) & ~7;
  }

  return batch;
}

// ============================================================================
// 14. GPU ATTRIBUTE BRIDGE (three.js r185 duck-typed)
// ============================================================================
export function flagRotationUpload(attr, count, itemSize) {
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

export function syncRotationQuatToAttribute(attr, batch, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const q = batch.ensureQuat();
  count = count === undefined ? batch.count : Math.min(count | 0, batch.count);

  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 4);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0, o = off; i < count; i++, o += st) {
    flat[o] = q.x[i];
    flat[o + 1] = q.y[i];
    flat[o + 2] = q.z[i];
    flat[o + 3] = q.w[i];
  }

  flagRotationUpload(attr, count, st);
  return count;
}

export function syncRotationVec3ToAttribute(attr, vec, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  count = count === undefined ? vec.count : Math.min(count | 0, vec.count);

  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 3);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const flat = attr.array;

  for (let i = 0, o = off; i < count; i++, o += st) {
    flat[o] = vec.x[i] * scale;
    flat[o + 1] = vec.y[i] * scale;
    flat[o + 2] = vec.z[i] * scale;
  }

  flagRotationUpload(attr, count, st);
  return count;
}

export function syncRotationMat3ToAttribute(attr, batch, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};
  const m = batch.ensureMat3();
  count = count === undefined ? batch.count : Math.min(count | 0, batch.count);

  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || 9);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const flat = attr.array;

  for (let i = 0, o = off; i < count; i++, o += st) {
    flat[o] = m.m00[i];
    flat[o + 1] = m.m01[i];
    flat[o + 2] = m.m02[i];
    flat[o + 3] = m.m10[i];
    flat[o + 4] = m.m11[i];
    flat[o + 5] = m.m12[i];
    flat[o + 6] = m.m20[i];
    flat[o + 7] = m.m21[i];
    flat[o + 8] = m.m22[i];
  }

  flagRotationUpload(attr, count, st);
  return count;
}

// ============================================================================
// 15. PROGRESSIVE STREAMS
// ============================================================================
export function createRotationStream(batch, generator, options) {
  options = options || {};
  const chunkSize = options.chunkSize || 4096;
  const scheduler = createFixedStepScheduler(options.hz || 60, function rotationFixedStep() {
    if (typeof generator === "function") {
      generator(batch, chunkSize);
    }
  }, options.maxSteps || 8);

  return {
    batch: batch,
    scheduler: scheduler,
    step: function rotationStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    reset: function rotationStreamReset() {
      scheduler.reset();
      return this;
    }
  };
}

// ============================================================================
// 16. NAMESPACES / EXPORTS
// ============================================================================
export const quaternion = {
  identity: quatIdentity,
  copy: quatCopy,
  dot: quatDot,
  length: quatLength,
  normalize: quatNormalize,
  conjugate: quatConjugate,
  invert: quatInvert,
  mul: quatMul,
  fromAxisAngle: quatFromAxisAngle,
  toAxisAngle: quatToAxisAngle,
  fromRotationVector: quatFromRotationVector,
  toRotationVector: quatToRotationVector,
  slerp: quatSlerp,
  shortArcFromVectors: quatShortArcFromVectors
};

export const matrix3 = {
  identity: mat3Identity,
  fromQuat: mat3FromQuat,
  toQuat: mat3ToQuat,
  mul: mat3Mul
};

export const matrix4 = {
  identity: mat4Identity,
  fromQuatTranslation: mat4FromQuatTranslation,
  toQuat: mat4ToQuat,
  getTranslation: mat4GetTranslation
};

export const euler = {
  toQuat: eulerToQuat,
  fromQuat: quatToEuler,
  parseConvention: parseEulerConvention,
  conventions: [
    "XYZ", "XZY", "YXZ", "YZX", "ZXY", "ZYX",
    "XYX", "XZX", "YXY", "YZY", "ZXZ", "ZYZ",
    "xyz", "xzy", "yxz", "yzx", "zxy", "zyx",
    "xyx", "xzx", "yxy", "yzy", "zxz", "zyz"
  ]
};

export const mrp = {
  quatToMRP: quatToMRP,
  mrpToQuat: mrpToQuat,
  toShadow: mrpToShadowMRP,
  shadowToQuat: shadowMrpToQuat
};

export const dual = {
  fromMat4: dualQuatFromMat4,
  toMat4: dualQuatToMat4
};

export dispatch = {
  toQuat: toQuat,
  fromQuat: fromQuat,
  convert: convertRotation,
  resolveRep: resolveRep,
  names: REP_NAMES,
  channels: REP_CHANNELS
};

export const batch = {
  State: RotationBatchState,
  create: createRotationBatch,
  fromEulerChunked: batchFromEulerChunked,
  toEulerChunked: batchToEulerChunked,
  toMat3Chunked: batchToMat3Chunked,
  integrateChunked: batchIntegrateAngularVelocityChunked
};

export const pools = {
  Scratch: RotationScratch,
  createScratchPool: createRotationScratchPool,
  acquireScratch: acquireRotationScratch,
  releaseScratch: releaseRotationScratch
};

export const states = {
  track: trackRotation,
  untrack: untrackRotation,
  clearTracked: clearTrackedRotation,
  getTracked: getTrackedRotation,
  migrate: migrateRotation,
  migrateAll: migrateAllRotationStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const transfer = {
  toTransferable: rotationBatchToTransferable,
  fromTransferable: rotationBatchFromTransferable
};

export const gpu = {
  flagUpload: flagRotationUpload,
  syncQuat: syncRotationQuatToAttribute,
  syncVec3: syncRotationVec3ToAttribute,
  syncMat3: syncRotationMat3ToAttribute
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createRotationStream: createRotationStream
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
  quaternion: quaternion,
  matrix3: matrix3,
  matrix4: matrix4,
  euler: euler,
  mrp: mrp,
  dual: dual,
  dispatch: dispatch,
  batch: batch,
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
  REP_QUAT,
  REP_EULER,
  REP_AXIS_ANGLE,
  REP_ROT_VECTOR,
  REP_MAT3,
  REP_MAT4,
  REP_MRP,
  REP_SHADOW_MRP,
  REP_DUAL_QUAT,
  REP_EXP_MAP,
  REP_LOG_MAP,
  REP_NAMES,
  REP_CHANNELS,
  resolveRep,
  quaternion,
  matrix3,
  matrix4,
  euler,
  mrp,
  dual,
  dispatch,
  batch,
  pools,
  states,
  precision,
  transfer,
  gpu,
  animation,
  math,
  namespace,
  RotationScratch,
  RotationBatchState,
  createRotationBatch,
  createRotationScratchPool,
  acquireRotationScratch,
  releaseRotationScratch,
  createRotationStream,
  createFixedStepScheduler,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  trackRotation,
  untrackRotation,
  clearTrackedRotation,
  getTrackedRotation,
  migrateRotation,
  migrateAllRotationStates,
  rotationBatchToTransferable,
  rotationBatchFromTransferable,
  flagRotationUpload,
  syncRotationQuatToAttribute,
  syncRotationVec3ToAttribute,
  syncRotationMat3ToAttribute,
  toQuat,
  fromQuat,
  convertRotation
};

