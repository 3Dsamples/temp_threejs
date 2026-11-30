// file number : 027
// full path name : math/027_motion-engine.js
// description : High-performance SOA motion engine for real-time translation, rotation, scaling, springs, dampers, bezier/catmull-rom/hermite paths, keyframe clips, orbital propagation, procedural noise motion, IK utilities, pooled resource registries, chunked scheduling, zero-GC typed-array updates, and three.js r185 duck-typed interop without requiring a bundler, client framework, or CDN blocking request.
// best for : 3d graphics with 1M+ units, particles, instanced meshes, procedural worlds, living animation layers, context-aware motion pipelines, Android 64-bit real-time simulation, and seamless small-to-galactic scale motion using the provided SOA math stack as the default vector, matrix, and quaternion layer.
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

const MOTION_TYPE = Object.freeze({
  NONE: 0,
  SPRING: 1,
  DAMPER: 2,
  PATH: 3,
  ORBIT: 4,
  NOISE: 5,
  IK: 6,
  KEYFRAME: 7,
  MANUAL: 8
});

const FLAGS = Object.freeze({
  ENABLED: 1,
  PAUSED: 2,
  USE_QUATERNION: 4,
  USE_SCALE: 8,
  LOOP: 16,
  USE_TARGET_QUATERNION: 32,
  DIRTY: 64,
  ALIVE: 128
});

const PATH_TYPE = Object.freeze({
  LINEAR: 0,
  BEZIER_QUADRATIC: 1,
  BEZIER_CUBIC: 2,
  CATMULL_ROM: 3,
  HERMITE: 4
});

const INTERPOLATION = Object.freeze({
  STEP: 0,
  LINEAR: 1,
  SMOOTHSTEP: 2,
  SMOTHERSTEP: 3,
  CATMULL_ROM: 4
});

const PARAM_STRIDE = 10;
const ID_STRIDE = 4;

const PI = Math.PI;
const TAU = PI * 2;
const EPS = 1e-12;
const DEG2RAD = PI / 180;
const RAD2DEG = 180 / PI;

function _pick(mod, name, fallback) {
  return mod && typeof mod[name] === "function" ? mod[name] : fallback;
}

function _clampRaw(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

function _lerpRaw(a, b, t) {
  return a + (b - a) * t;
}

function _smoothstepRaw(t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

function _smootherstepRaw(t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function _moduloRaw(v, m) {
  if (m <= 0) return 0;
  const r = v % m;
  return r < 0 ? r + m : r;
}

function _isFiniteNumber(v) {
  return typeof v === "number" && v === v && v !== Infinity && v !== -Infinity;
}

const clamp = _pick(utils, "clamp", _clampRaw);
const lerp = _pick(utils, "lerp", _lerpRaw);
const smoothstep = _pick(utils, "smoothstep", _smoothstepRaw);
const smootherstep = _pick(utils, "smootherstep", _smootherstepRaw);
const modulo = _pick(utils, "modulo", _moduloRaw);

function safeNumber(v, fallback) {
  return _isFiniteNumber(v) ? v : fallback;
}

function makeSeededRandom(seed) {
  let s = (safeNumber(seed, 1) >>> 0) || 1;
  return function seededRandom() {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3i(x, y, z) {
  let h = Math.imul(x | 0, 0x27d4eb2d);
  h ^= Math.imul(y | 0, 0x165667b1);
  h ^= Math.imul(z | 0, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function fallbackValueNoise3D(x, y, z) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);

  const xf = x - xi;
  const yf = y - yi;
  const zf = z - zi;

  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);

  const c000 = hash3i(xi, yi, zi);
  const c100 = hash3i(xi + 1, yi, zi);
  const c010 = hash3i(xi, yi + 1, zi);
  const c110 = hash3i(xi + 1, yi + 1, zi);
  const c001 = hash3i(xi, yi, zi + 1);
  const c101 = hash3i(xi + 1, yi, zi + 1);
  const c011 = hash3i(xi, yi + 1, zi + 1);
  const c111 = hash3i(xi + 1, yi + 1, zi + 1);

  const x00 = c000 + (c100 - c000) * u;
  const x10 = c010 + (c110 - c010) * u;
  const x01 = c001 + (c101 - c001) * u;
  const x11 = c011 + (c111 - c011) * u;

  const y0 = x00 + (x10 - x00) * v;
  const y1 = x01 + (x11 - x01) * v;

  return (y0 + (y1 - y0) * w) * 2 - 1;
}

function fallbackFbm3D(x, y, z, octaves, lacunarity, gain) {
  octaves = safeNumber(octaves, 4) | 0;
  lacunarity = safeNumber(lacunarity, 2);
  gain = safeNumber(gain, 0.5);

  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;

  for (let i = 0; i < octaves; ++i) {
    sum += fallbackValueNoise3D(x * freq, y * freq, z * freq) * amp;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }

  return norm > 0 ? sum / norm : 0;
}

function resolveNoise3D(customNoise) {
  if (typeof customNoise === "function") return customNoise;

  if (simplex) {
    if (typeof simplex.createNoise3D === "function") {
      try {
        return simplex.createNoise3D(makeSeededRandom(1));
      } catch (_error) {
        try {
          return simplex.createNoise3D();
        } catch (_innerError) {
          /* fall through */
        }
      }
    }

    if (typeof simplex.noise3D === "function") {
      return simplex.noise3D;
    }
  }

  if (vec3) {
    if (typeof vec3.gradientNoise3D === "function") {
      return function vec3GradientNoise(x, y, z) {
        return vec3.gradientNoise3D(x, y, z);
      };
    }

    if (typeof vec3.valueNoise3D === "function") {
      return function vec3ValueNoise(x, y, z) {
        return vec3.valueNoise3D(x, y, z);
      };
    }

    if (typeof vec3.fbm3D === "function") {
      return function vec3FbmNoise(x, y, z) {
        return vec3.fbm3D(x, y, z, 3, 2, 0.5);
      };
    }
  }

  if (vec2 && typeof vec2.gradientNoise2D === "function") {
    return function vec2DerivedNoise(x, y, z) {
      return vec2.gradientNoise2D(x + z * 0.37, y - z * 0.21);
    };
  }

  return fallbackValueNoise3D;
}

function quatIdentityInto(arr, off) {
  arr[off] = 0;
  arr[off + 1] = 0;
  arr[off + 2] = 0;
  arr[off + 3] = 1;
}

function quatNormalizeInto(arr, off) {
  const x = arr[off];
  const y = arr[off + 1];
  const z = arr[off + 2];
  const w = arr[off + 3];
  const len = Math.sqrt(x * x + y * y + z * z + w * w);

  if (len > EPS) {
    const inv = 1 / len;
    arr[off] = x * inv;
    arr[off + 1] = y * inv;
    arr[off + 2] = z * inv;
    arr[off + 3] = w * inv;
  } else {
    quatIdentityInto(arr, off);
  }
}

function quatSlerpTowards(arr, ao, tar, to, t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;

  let x0 = arr[ao];
  let y0 = arr[ao + 1];
  let z0 = arr[ao + 2];
  let w0 = arr[ao + 3];

  let x1 = tar[to];
  let y1 = tar[to + 1];
  let z1 = tar[to + 2];
  let w1 = tar[to + 3];

  let dot = x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1;

  if (dot < 0) {
    dot = -dot;
    x1 = -x1;
    y1 = -y1;
    z1 = -z1;
    w1 = -w1;
  }

  if (dot > 0.9995) {
    arr[ao] = x0 + (x1 - x0) * t;
    arr[ao + 1] = y0 + (y1 - y0) * t;
    arr[ao + 2] = z0 + (z1 - z0) * t;
    arr[ao + 3] = w0 + (w1 - w0) * t;
    quatNormalizeInto(arr, ao);
    return;
  }

  const theta = Math.acos(dot);
  const sinTheta = Math.sin(theta);
  const scale0 = Math.sin((1 - t) * theta) / sinTheta;
  const scale1 = Math.sin(t * theta) / sinTheta;

  arr[ao] = scale0 * x0 + scale1 * x1;
  arr[ao + 1] = scale0 * y0 + scale1 * y1;
  arr[ao + 2] = scale0 * z0 + scale1 * z1;
  arr[ao + 3] = scale0 * w0 + scale1 * w1;

  quatNormalizeInto(arr, ao);
}

function quatSpinAroundY(arr, off, angle) {
  const half = angle * 0.5;
  const s = Math.sin(half);
  const c = Math.cos(half);

  const x = arr[off];
  const y = arr[off + 1];
  const z = arr[off + 2];
  const w = arr[off + 3];

  const rx = 0;
  const ry = s;
  const rz = 0;
  const rw = c;

  const nx = w * rx + x * rw + y * rz - z * ry;
  const ny = w * ry - x * rz + y * rw + z * rx;
  const nz = w * rz + x * ry - y * rx + z * rw;
  const nw = w * rw - x * rx - y * ry - z * rz;

  arr[off] = nx;
  arr[off + 1] = ny;
  arr[off + 2] = nz;
  arr[off + 3] = nw;

  quatNormalizeInto(arr, off);
}

function quatFromAxisAngle(axisX, axisY, axisZ, angle, out, off) {
  const len = Math.sqrt(axisX * axisX + axisY * axisY + axisZ * axisZ);

  if (len < EPS) {
    quatIdentityInto(out, off);
    return;
  }

  const inv = 1 / len;
  const hx = axisX * inv;
  const hy = axisY * inv;
  const hz = axisZ * inv;
  const half = angle * 0.5;
  const s = Math.sin(half);

  out[off] = hx * s;
  out[off + 1] = hy * s;
  out[off + 2] = hz * s;
  out[off + 3] = Math.cos(half);
}

function composeTRSInto(pos, po, q, qo, s, so, out, oo) {
  const px = pos[po];
  const py = pos[po + 1];
  const pz = pos[po + 2];

  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  if (q) {
    x = q[qo];
    y = q[qo + 1];
    z = q[qo + 2];
    w = q[qo + 3];
  }

  let sx = 1;
  let sy = 1;
  let sz = 1;

  if (s) {
    sx = s[so];
    sy = s[so + 1];
    sz = s[so + 2];
  }

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;

  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  out[oo] = (1 - (yy + zz)) * sx;
  out[oo + 1] = (xy + wz) * sx;
  out[oo + 2] = (xz - wy) * sx;
  out[oo + 3] = 0;

  out[oo + 4] = (xy - wz) * sy;
  out[oo + 5] = (1 - (xx + zz)) * sy;
  out[oo + 6] = (yz + wx) * sy;
  out[oo + 7] = 0;

  out[oo + 8] = (xz + wy) * sz;
  out[oo + 9] = (yz - wx) * sz;
  out[oo + 10] = (1 - (xx + yy)) * sz;
  out[oo + 11] = 0;

  out[oo + 12] = px;
  out[oo + 13] = py;
  out[oo + 14] = pz;
  out[oo + 15] = 1;
}

function _typedPoints(points, ArrayType) {
  if (points && points.buffer && points.BYTES_PER_ELEMENT) {
    return points;
  }

  if (Array.isArray(points)) {
    if (points.length === 0) {
      return new ArrayType(0);
    }

    if (typeof points[0] === "number") {
      return new ArrayType(points);
    }

    const out = new ArrayType(points.length * 3);

    for (let i = 0, o = 0; i < points.length; ++i) {
      const p = points[i];
      out[o++] = safeNumber(p.x, 0);
      out[o++] = safeNumber(p.y, 0);
      out[o++] = safeNumber(p.z, 0);
    }

    return out;
  }

  return new ArrayType(0);
}

function _resizeFloat(src, newLength, ArrayType) {
  if (!src) return src;
  const dst = new ArrayType(newLength);
  dst.set(src);
  return dst;
}

function _resizeUint8(src, newLength) {
  if (!src) return new Uint8Array(newLength);
  const dst = new Uint8Array(newLength);
  dst.set(src);
  return dst;
}

function _resizeInt32(src, newLength, fillValue, oldLength) {
  const dst = new Int32Array(newLength);

  if (src) {
    dst.set(src);
  }

  if (fillValue !== undefined && oldLength < newLength) {
    dst.fill(fillValue, oldLength);
  }

  return dst;
}

function _resizeUint32(src, newLength, oldLength) {
  const dst = new Uint32Array(newLength);

  if (src) {
    dst.set(src);
  }

  if (oldLength < newLength) {
    dst.fill(0, oldLength);
  }

  return dst;
}

class PathResource {
  constructor(type, points, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.type = safeNumber(type, PATH_TYPE.LINEAR) | 0;
    this.points = _typedPoints(points, ArrayType);
    this.pointCount = this.points.length / 3;
    this.closed = !!options.closed;
    this.loop = options.loop === undefined ? this.closed : !!options.loop;
    this.tension = safeNumber(options.tension, 0.5);
    this.segmentCount = this._computeSegmentCount();
  }

  _computeSegmentCount() {
    const pc = this.pointCount;

    switch (this.type) {
      case PATH_TYPE.LINEAR:
        return this.closed ? pc : Math.max(0, pc - 1);
      case PATH_TYPE.BEZIER_QUADRATIC:
        return Math.floor(pc / 3);
      case PATH_TYPE.BEZIER_CUBIC:
        return Math.floor(pc / 4);
      case PATH_TYPE.CATMULL_ROM:
        return this.closed ? pc : Math.max(0, pc - 1);
      case PATH_TYPE.HERMITE:
        return Math.floor(pc / 4);
      default:
        return 0;
    }
  }

  _linearSegment(i, f, out, off) {
    const pc = this.pointCount;
    const pts = this.points;

    let i0 = i * 3;
    let i1 = (i + 1) * 3;

    if (this.closed) {
      if (i1 >= pts.length) i1 = 0;
    } else if (i1 >= pts.length) {
      i1 = (pc - 1) * 3;
    }

    out[off] = lerp(pts[i0], pts[i1], f);
    out[off + 1] = lerp(pts[i0 + 1], pts[i1 + 1], f);
    out[off + 2] = lerp(pts[i0 + 2], pts[i1 + 2], f);
  }

  _quadraticSegment(i, f, out, off) {
    const pts = this.points;
    const b = i * 9;

    const p0x = pts[b];
    const p0y = pts[b + 1];
    const p0z = pts[b + 2];

    const p1x = pts[b + 3];
    const p1y = pts[b + 4];
    const p1z = pts[b + 5];

    const p2x = pts[b + 6];
    const p2y = pts[b + 7];
    const p2z = pts[b + 8];

    const inv = 1 - f;
    const w0 = inv * inv;
    const w1 = 2 * inv * f;
    const w2 = f * f;

    out[off] = w0 * p0x + w1 * p1x + w2 * p2x;
    out[off + 1] = w0 * p0y + w1 * p1y + w2 * p2y;
    out[off + 2] = w0 * p0z + w1 * p1z + w2 * p2z;
  }

  _cubicSegment(i, f, out, off) {
    const pts = this.points;
    const b = i * 12;

    const p0x = pts[b];
    const p0y = pts[b + 1];
    const p0z = pts[b + 2];

    const p1x = pts[b + 3];
    const p1y = pts[b + 4];
    const p1z = pts[b + 5];

    const p2x = pts[b + 6];
    const p2y = pts[b + 7];
    const p2z = pts[b + 8];

    const p3x = pts[b + 9];
    const p3y = pts[b + 10];
    const p3z = pts[b + 11];

    const inv = 1 - f;
    const w0 = inv * inv * inv;
    const w1 = 3 * inv * inv * f;
    const w2 = 3 * inv * f * f;
    const w3 = f * f * f;

    out[off] = w0 * p0x + w1 * p1x + w2 * p2x + w3 * p3x;
    out[off + 1] = w0 * p0y + w1 * p1y + w2 * p2y + w3 * p3y;
    out[off + 2] = w0 * p0z + w1 * p1z + w2 * p2z + w3 * p3z;
  }

  _catmullSegment(i, f, out, off) {
    const pts = this.points;
    const pc = this.pointCount;

    let i0 = i - 1;
    let i1 = i;
    let i2 = i + 1;
    let i3 = i + 2;

    if (this.closed) {
      i0 = modulo(i0, pc);
      i1 = modulo(i1, pc);
      i2 = modulo(i2, pc);
      i3 = modulo(i3, pc);
    } else {
      i0 = i0 < 0 ? 0 : i0;
      i3 = i3 >= pc ? pc - 1 : i3;
    }

    const b0 = i0 * 3;
    const b1 = i1 * 3;
    const b2 = i2 * 3;
    const b3 = i3 * 3;

    const p0x = pts[b0];
    const p0y = pts[b0 + 1];
    const p0z = pts[b0 + 2];

    const p1x = pts[b1];
    const p1y = pts[b1 + 1];
    const p1z = pts[b1 + 2];

    const p2x = pts[b2];
    const p2y = pts[b2 + 1];
    const p2z = pts[b2 + 2];

    const p3x = pts[b3];
    const p3y = pts[b3 + 1];
    const p3z = pts[b3 + 2];

    const t = f;
    const t2 = t * t;
    const t3 = t2 * t;

    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    const m1x = (p2x - p0x) * 0.5;
    const m1y = (p2y - p0y) * 0.5;
    const m1z = (p2z - p0z) * 0.5;

    const m2x = (p3x - p1x) * 0.5;
    const m2y = (p3y - p1y) * 0.5;
    const m2z = (p3z - p1z) * 0.5;

    const tension = 1 - this.tension;

    out[off] =
      h00 * p1x +
      h10 * m1x * tension +
      h01 * p2x +
      h11 * m2x * tension;

    out[off + 1] =
      h00 * p1y +
      h10 * m1y * tension +
      h01 * p2y +
      h11 * m2y * tension;

    out[off + 2] =
      h00 * p1z +
      h10 * m1z * tension +
      h01 * p2z +
      h11 * m2z * tension;
  }

  _hermiteSegment(i, f, out, off) {
    const pts = this.points;
    const b = i * 12;

    const p0x = pts[b];
    const p0y = pts[b + 1];
    const p0z = pts[b + 2];

    const m0x = pts[b + 3];
    const m0y = pts[b + 4];
    const m0z = pts[b + 5];

    const p1x = pts[b + 6];
    const p1y = pts[b + 7];
    const p1z = pts[b + 8];

    const m1x = pts[b + 9];
    const m1y = pts[b + 10];
    const m1z = pts[b + 11];

    const t = f;
    const t2 = t * t;
    const t3 = t2 * t;

    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    out[off] = h00 * p0x + h10 * m0x + h01 * p1x + h11 * m1x;
    out[off + 1] = h00 * p0y + h10 * m0y + h01 * p1y + h11 * m1y;
    out[off + 2] = h00 * p0z + h10 * m0z + h01 * p1z + h11 * m1z;
  }

  evaluate(t, out, off) {
    if (this.segmentCount <= 0 || this.pointCount < 2) {
      return;
    }

    let local;

    if (this.loop) {
      local = modulo(t, 1);
    } else {
      local = t < 0 ? 0 : t > 1 ? 1 : t;
    }

    const scaled = local * this.segmentCount;
    let i = Math.floor(scaled);
    let f = scaled - i;

    if (i >= this.segmentCount) {
      i = this.segmentCount - 1;
      f = 1;
    }

    switch (this.type) {
      case PATH_TYPE.LINEAR:
        this._linearSegment(i, f, out, off);
        break;
      case PATH_TYPE.BEZIER_QUADRATIC:
        this._quadraticSegment(i, f, out, off);
        break;
      case PATH_TYPE.BEZIER_CUBIC:
        this._cubicSegment(i, f, out, off);
        break;
      case PATH_TYPE.CATMULL_ROM:
        this._catmullSegment(i, f, out, off);
        break;
      case PATH_TYPE.HERMITE:
        this._hermiteSegment(i, f, out, off);
        break;
      default:
        this._linearSegment(i, f, out, off);
        break;
    }
  }
}

class KeyframeClip {
  constructor(times, values, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.times = times instanceof Object && times.buffer ? times : new ArrayType(times || []);
    this.values = _typedPoints(values, ArrayType);
    this.keyCount = this.times.length;
    this.loop = !!options.loop;
    this.interpolation = safeNumber(options.interpolation, INTERPOLATION.LINEAR) | 0;
    this.duration = this.keyCount > 0 ? this.times[this.keyCount - 1] - this.times[0] : 0;
  }

  _copyKey(index, out, off) {
    const b = index * 3;
    out[off] = this.values[b];
    out[off + 1] = this.values[b + 1];
    out[off + 2] = this.values[b + 2];
  }

  evaluate(t, out, off) {
    const n = this.keyCount;

    if (n === 0) {
      return;
    }

    if (n === 1) {
      this._copyKey(0, out, off);
      return;
    }

    let local = t;

    if (this.loop && this.duration > 0) {
      local = this.times[0] + modulo(t - this.times[0], this.duration);
    }

    if (local <= this.times[0]) {
      this._copyKey(0, out, off);
      return;
    }

    if (local >= this.times[n - 1]) {
      this._copyKey(n - 1, out, off);
      return;
    }

    let low = 0;
    let high = n - 1;

    while (high - low > 1) {
      const mid = (low + high) >> 1;

      if (this.times[mid] <= local) {
        low = mid;
      } else {
        high = mid;
      }
    }

    const t0 = this.times[low];
    const t1 = this.times[high];
    const span = t1 - t0;
    let f = span > EPS ? (local - t0) / span : 0;

    switch (this.interpolation) {
      case INTERPOLATION.STEP:
        f = 0;
        break;
      case INTERPOLATION.SMOOTHSTEP:
        f = smoothstep(f);
        break;
      case INTERPOLATION.SMOTHERSTEP:
        f = smootherstep(f);
        break;
      case INTERPOLATION.LINEAR:
      default:
        break;
    }

    const b0 = low * 3;
    const b1 = high * 3;
    const v = this.values;

    out[off] = lerp(v[b0], v[b1], f);
    out[off + 1] = lerp(v[b0 + 1], v[b1 + 1], f);
    out[off + 2] = lerp(v[b0 + 2], v[b1 + 2], f);
  }
}

function solveKepler(M, e) {
  M = modulo(M + PI, TAU) - PI;

  if (e < 1e-8) {
    return M;
  }

  let E = e < 0.8 ? M : PI;

  for (let i = 0; i < 10; ++i) {
    const sinE = Math.sin(E);
    const cosE = Math.cos(E);
    const f = E - e * sinE - M;
    const fp = 1 - e * cosE;

    if (Math.abs(fp) < EPS) {
      break;
    }

    const delta = f / fp;
    E -= delta;

    if (Math.abs(delta) < 1e-12) {
      break;
    }
  }

  return E;
}

class OrbitElement {
  constructor(options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.storage = ArrayType;
    this.a = safeNumber(options.a, 1);
    this.e = clamp(safeNumber(options.e, 0), 0, 0.999999);
    this.inclination = safeNumber(options.inclination, 0);
    this.ascendingNode = safeNumber(options.ascendingNode, 0);
    this.argumentOfPeriapsis = safeNumber(options.argumentOfPeriapsis, 0);
    this.meanAnomalyAtEpoch = safeNumber(options.meanAnomalyAtEpoch, 0);
    this.mu = safeNumber(options.mu, 0);
    this.n = safeNumber(options.n, 0);

    if (this.a <= EPS) {
      this.a = 1;
    }

    if (this.n <= EPS && this.mu > EPS) {
      this.n = Math.sqrt(this.mu / (this.a * this.a * this.a));
    }

    if (this.n <= EPS) {
      this.n = 1;
    }

    if (this.mu <= EPS) {
      this.mu = this.n * this.n * this.a * this.a * this.a;
    }

    this.cosNode = Math.cos(this.ascendingNode);
    this.sinNode = Math.sin(this.ascendingNode);
    this.cosInc = Math.cos(this.inclination);
    this.sinInc = Math.sin(this.inclination);
    this.cosArg = Math.cos(this.argumentOfPeriapsis);
    this.sinArg = Math.sin(this.argumentOfPeriapsis);
    this.sqrtOneMinusESq = Math.sqrt(Math.max(0, 1 - this.e * this.e));
  }

  evaluate(meanAnomaly, outPos, posOff, outVel, velOff) {
    const e = this.e;
    const a = this.a;
    const n = this.n;

    const E = solveKepler(meanAnomaly, e);
    const cosE = Math.cos(E);
    const sinE = Math.sin(E);

    const denom = 1 - e * cosE;
    const r = a * denom;

    const nu = Math.atan2(this.sqrtOneMinusESq * sinE, cosE - e);
    const cosNu = Math.cos(nu);
    const sinNu = Math.sin(nu);

    const xOrb = r * cosNu;
    const yOrb = r * sinNu;

    const vxOrb = (-a * n * sinE) / denom;
    const vyOrb = (a * n * this.sqrtOneMinusESq * cosE) / denom;

    const cosW = this.cosArg;
    const sinW = this.sinArg;
    const cosI = this.cosInc;
    const sinI = this.sinInc;
    const cosO = this.cosNode;
    const sinO = this.sinNode;

    const x1 = cosW * xOrb - sinW * yOrb;
    const y1 = sinW * xOrb + cosW * yOrb;

    const x2 = x1;
    const y2 = cosI * y1;
    const z2 = sinI * y1;

    outPos[posOff] = cosO * x2 - sinO * y2;
    outPos[posOff + 1] = sinO * x2 + cosO * y2;
    outPos[posOff + 2] = z2;

    if (outVel && velOff >= 0) {
      const vx1 = cosW * vxOrb - sinW * vyOrb;
      const vy1 = sinW * vxOrb + cosW * vyOrb;

      const vx2 = vx1;
      const vy2 = cosI * vy1;
      const vz2 = sinI * vy1;

      outVel[velOff] = cosO * vx2 - sinO * vy2;
      outVel[velOff + 1] = sinO * vx2 + cosO * vy2;
      outVel[velOff + 2] = vz2;
    }
  }
}

class IKChain {
  constructor(joints, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.joints = _typedPoints(joints, ArrayType);
    this.jointCount = this.joints.length / 3;
    this.rootFixed = options.rootFixed === undefined ? true : !!options.rootFixed;

    if (options.lengths) {
      this.lengths = options.lengths instanceof Object && options.lengths.buffer
        ? options.lengths
        : new ArrayType(options.lengths);
    } else {
      this.lengths = this._computeLengths(ArrayType);
    }

    this.totalLength = 0;

    for (let i = 0; i < this.lengths.length; ++i) {
      this.totalLength += this.lengths[i];
    }
  }

  _computeLengths(ArrayType) {
    const count = Math.max(0, this.jointCount - 1);
    const out = new ArrayType(count);
    const j = this.joints;

    for (let i = 0; i < count; ++i) {
      const a = i * 3;
      const b = a + 3;
      const dx = j[b] - j[a];
      const dy = j[b + 1] - j[a + 1];
      const dz = j[b + 2] - j[a + 2];
      out[i] = Math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    return out;
  }

  solveFABRIK(targetX, targetY, targetZ, iterations) {
    iterations = safeNumber(iterations, 8) | 0;

    const j = this.joints;
    const n = this.jointCount;

    if (n < 2) {
      return;
    }

    const rootOff = 0;
    const endOff = (n - 1) * 3;

    const rootX = j[rootOff];
    const rootY = j[rootOff + 1];
    const rootZ = j[rootOff + 2];

    for (let iter = 0; iter < iterations; ++iter) {
      j[endOff] = targetX;
      j[endOff + 1] = targetY;
      j[endOff + 2] = targetZ;

      for (let i = n - 2; i >= 0; --i) {
        const cur = i * 3;
        const next = cur + 3;
        const len = this.lengths[i] || EPS;

        let dx = j[cur] - j[next];
        let dy = j[cur + 1] - j[next + 1];
        let dz = j[cur + 2] - j[next + 2];
        let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

        if (dist < EPS) {
          dx = 0;
          dy = 0;
          dz = 1;
          dist = 1;
        }

        const scale = len / dist;

        j[cur] = j[next] + dx * scale;
        j[cur + 1] = j[next + 1] + dy * scale;
        j[cur + 2] = j[next + 2] + dz * scale;
      }

      if (this.rootFixed) {
        j[rootOff] = rootX;
        j[rootOff + 1] = rootY;
        j[rootOff + 2] = rootZ;
      }

      for (let i = 1; i < n; ++i) {
        const prev = (i - 1) * 3;
        const cur = i * 3;
        const len = this.lengths[i - 1] || EPS;

        let dx = j[cur] - j[prev];
        let dy = j[cur + 1] - j[prev + 1];
        let dz = j[cur + 2] - j[prev + 2];
        let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

        if (dist < EPS) {
          dx = 0;
          dy = 0;
          dz = 1;
          dist = 1;
        }

        const scale = len / dist;

        j[cur] = j[prev] + dx * scale;
        j[cur + 1] = j[prev + 1] + dy * scale;
        j[cur + 2] = j[prev + 2] + dz * scale;
      }
    }
  }

  solveCCD(targetX, targetY, targetZ, iterations) {
    iterations = safeNumber(iterations, 8) | 0;

    const j = this.joints;
    const n = this.jointCount;

    if (n < 2) {
      return;
    }

    const endOff = (n - 1) * 3;

    for (let iter = 0; iter < iterations; ++iter) {
      for (let i = n - 2; i >= 0; --i) {
        const cur = i * 3;
        const next = cur + 3;

        let dx = j[next] - j[cur];
        let dy = j[next + 1] - j[cur + 1];
        let dz = j[next + 2] - j[cur + 2];
        let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

        if (dist < EPS) {
          continue;
        }

        let tx = targetX - j[cur];
        let ty = targetY - j[cur + 1];
        let tz = targetZ - j[cur + 2];
        let tdist = Math.sqrt(tx * tx + ty * ty + tz * tz);

        if (tdist < EPS) {
          continue;
        }

        const len = this.lengths[i] || dist;
        const scale = len / tdist;

        j[next] = j[cur] + tx * scale;
        j[next + 1] = j[cur + 1] + ty * scale;
        j[next + 2] = j[cur + 2] + tz * scale;
      }
    }
  }
}

function fabrikStep3(joints, jointCount, targetX, targetY, targetZ, lengths, iterations, rootX, rootY, rootZ) {
  iterations = safeNumber(iterations, 8) | 0;

  if (jointCount < 2) {
    return joints;
  }

  const rootOff = 0;
  const endOff = (jointCount - 1) * 3;

  const savedRootX = rootX === undefined ? joints[rootOff] : rootX;
  const savedRootY = rootY === undefined ? joints[rootOff + 1] : rootY;
  const savedRootZ = rootZ === undefined ? joints[rootOff + 2] : rootZ;

  for (let iter = 0; iter < iterations; ++iter) {
    joints[endOff] = targetX;
    joints[endOff + 1] = targetY;
    joints[endOff + 2] = targetZ;

    for (let i = jointCount - 2; i >= 0; --i) {
      const cur = i * 3;
      const next = cur + 3;
      const len = lengths && lengths[i] !== undefined ? lengths[i] : EPS;

      let dx = joints[cur] - joints[next];
      let dy = joints[cur + 1] - joints[next + 1];
      let dz = joints[cur + 2] - joints[next + 2];
      let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (dist < EPS) {
        dx = 0;
        dy = 0;
        dz = 1;
        dist = 1;
      }

      const scale = len / dist;

      joints[cur] = joints[next] + dx * scale;
      joints[cur + 1] = joints[next + 1] + dy * scale;
      joints[cur + 2] = joints[next + 2] + dz * scale;
    }

    joints[rootOff] = savedRootX;
    joints[rootOff + 1] = savedRootY;
    joints[rootOff + 2] = savedRootZ;

    for (let i = 1; i < jointCount; ++i) {
      const prev = (i - 1) * 3;
      const cur = i * 3;
      const len = lengths && lengths[i - 1] !== undefined ? lengths[i - 1] : EPS;

      let dx = joints[cur] - joints[prev];
      let dy = joints[cur + 1] - joints[prev + 1];
      let dz = joints[cur + 2] - joints[prev + 2];
      let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (dist < EPS) {
        dx = 0;
        dy = 0;
        dz = 1;
        dist = 1;
      }

      const scale = len / dist;

      joints[cur] = joints[prev] + dx * scale;
      joints[cur + 1] = joints[prev + 1] + dy * scale;
      joints[cur + 2] = joints[prev + 2] + dz * scale;
    }
  }

  return joints;
}

function ccdStep3(joints, jointCount, targetX, targetY, targetZ, lengths, iterations) {
  iterations = safeNumber(iterations, 8) | 0;

  if (jointCount < 2) {
    return joints;
  }

  const endOff = (jointCount - 1) * 3;

  for (let iter = 0; iter < iterations; ++iter) {
    for (let i = jointCount - 2; i >= 0; --i) {
      const cur = i * 3;
      const next = cur + 3;

      let dx = joints[next] - joints[cur];
      let dy = joints[next + 1] - joints[cur + 1];
      let dz = joints[next + 2] - joints[cur + 2];
      let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (dist < EPS) {
        continue;
      }

      let tx = targetX - joints[cur];
      let ty = targetY - joints[cur + 1];
      let tz = targetZ - joints[cur + 2];
      let tdist = Math.sqrt(tx * tx + ty * ty + tz * tz);

      if (tdist < EPS) {
        continue;
      }

      const len = lengths && lengths[i] !== undefined ? lengths[i] : dist;
      const scale = len / tdist;

      joints[next] = joints[cur] + tx * scale;
      joints[next + 1] = joints[cur + 1] + ty * scale;
      joints[next + 2] = joints[cur + 2] + tz * scale;
    }
  }

  return joints;
}

function lookAtQuaternion(fromX, fromY, fromZ, toX, toY, toZ, upX, upY, upZ, out, off) {
  let fx = toX - fromX;
  let fy = toY - fromY;
  let fz = toZ - fromZ;

  let flen = Math.sqrt(fx * fx + fy * fy + fz * fz);

  if (flen < EPS) {
    quatIdentityInto(out, off);
    return out;
  }

  fx /= flen;
  fy /= flen;
  fz /= flen;

  let rx = upY * fz - upZ * fy;
  let ry = upZ * fx - upX * fz;
  let rz = upX * fy - upY * fx;

  let rlen = Math.sqrt(rx * rx + ry * ry + rz * rz);

  if (rlen < EPS) {
    rx = fy < 0.999 && fy > -0.999 ? 1 : 0;
    ry = 0;
    rz = 0;
    rlen = 1;
  }

  rx /= rlen;
  ry /= rlen;
  rz /= rlen;

  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  const m00 = rx;
  const m01 = ry;
  const m02 = rz;
  const m10 = ux;
  const m11 = uy;
  const m12 = uz;
  const m20 = fx;
  const m21 = fy;
  const m22 = fz;

  const trace = m00 + m11 + m22;

  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    out[off + 3] = 0.25 * s;
    out[off] = (m21 - m12) / s;
    out[off + 1] = (m02 - m20) / s;
    out[off + 2] = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    out[off + 3] = (m21 - m12) / s;
    out[off] = 0.25 * s;
    out[off + 1] = (m01 + m10) / s;
    out[off + 2] = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    out[off + 3] = (m02 - m20) / s;
    out[off] = (m01 + m10) / s;
    out[off + 1] = 0.25 * s;
    out[off + 2] = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    out[off + 3] = (m10 - m01) / s;
    out[off] = (m02 + m20) / s;
    out[off + 1] = (m12 + m21) / s;
    out[off + 2] = 0.25 * s;
  }

  quatNormalizeInto(out, off);
  return out;
}

const EASING = Object.freeze({
  linear: function linear(t) { return t; },
  inQuad: function inQuad(t) { return t * t; },
  outQuad: function outQuad(t) { return t * (2 - t); },
  inOutQuad: function inOutQuad(t) { return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t; },
  inCubic: function inCubic(t) { return t * t * t; },
  outCubic: function outCubic(t) { const f = t - 1; return f * f * f + 1; },
  inOutCubic: function inOutCubic(t) { return t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1; },
  inQuart: function inQuart(t) { return t * t * t * t; },
  outQuart: function outQuart(t) { const f = t - 1; return 1 - f * f * f * f; },
  inOutQuart: function inOutQuart(t) { return t < 0.5 ? 8 * t * t * t * t : 1 - 8 * (--t) * t * t * t; },
  inSine: function inSine(t) { return 1 - Math.cos(t * PI / 2); },
  outSine: function outSine(t) { return Math.sin(t * PI / 2); },
  inOutSine: function inOutSine(t) { return 0.5 * (1 - Math.cos(PI * t)); },
  inExpo: function inExpo(t) { return t === 0 ? 0 : Math.pow(2, 10 * (t - 1)); },
  outExpo: function outExpo(t) { return t === 1 ? 1 : 1 - Math.pow(2, -10 * t); },
  inOutExpo: function inOutExpo(t) {
    if (t === 0) return 0;
    if (t === 1) return 1;
    t *= 2;
    if (t < 1) return 0.5 * Math.pow(2, 10 * (t - 1));
    return 0.5 * (2 - Math.pow(2, -10 * (t - 1)));
  },
  inCirc: function inCirc(t) { return 1 - Math.sqrt(1 - t * t); },
  outCirc: function outCirc(t) { const f = t - 1; return Math.sqrt(1 - f * f); },
  inOutCirc: function inOutCirc(t) {
    t *= 2;
    if (t < 1) return -0.5 * (Math.sqrt(1 - t * t) - 1);
    t -= 2;
    return 0.5 * (Math.sqrt(1 - t * t) + 1);
  },
  smoothstep: smoothstep,
  smootherstep: smootherstep
});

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
    chunkSize: lowMemory || lowCores ? 8192 : 16384,
    budgetMs: lowMemory || lowCores ? 4 : 8,
    fixedStep: 1 / 120,
    maxSubSteps: lowMemory || lowCores ? 2 : 4
  };
}

class MotionEngine {
  constructor(options) {
    options = options || {};

    const budget = detectMobileBudget();

    this.precision = options.precision === "high" ? "high" : "fast";
    this.ArrayType = this.precision === "high" ? Float64Array : Float32Array;

    this.capacity = Math.max(64, safeNumber(options.capacity, 1024) | 0);
    this.count = 0;
    this.freeCount = 0;

    this.chunkSize = Math.max(1024, safeNumber(options.chunkSize, budget.chunkSize) | 0);
    this.budgetMs = Math.max(1, safeNumber(options.budgetMs, budget.budgetMs));
    this.fixedStep = safeNumber(options.fixedStep, budget.fixedStep);
    this.maxSubSteps = Math.max(1, safeNumber(options.maxSubSteps, budget.maxSubSteps));

    this.accumulator = 0;
    this.cursor = 0;
    this.simulationTime = 0;

    this.noise3D = resolveNoise3D(options.noise3D);

    this.paths = [];
    this.clips = [];
    this.orbits = [];
    this.iks = [];

    this.type = new Uint8Array(this.capacity);
    this.flags = new Uint8Array(this.capacity);

    this.pos = new this.ArrayType(this.capacity * 3);
    this.vel = new this.ArrayType(this.capacity * 3);
    this.params = new this.ArrayType(this.capacity * PARAM_STRIDE);
    this.ids = new Int32Array(this.capacity * ID_STRIDE);
    this.ids.fill(-1);

    this.free = new Int32Array(this.capacity);

    this.target = null;
    this.quat = null;
    this.targetQuat = null;
    this.scale = null;
    this.seed = null;

    this.onBeforeUpdate = typeof options.onBeforeUpdate === "function" ? options.onBeforeUpdate : null;
    this.onAfterUpdate = typeof options.onAfterUpdate === "function" ? options.onAfterUpdate : null;
    this.context = options.context || null;
  }

  reserve(needed) {
    needed = Math.max(1, safeNumber(needed, this.capacity) | 0);

    if (needed <= this.capacity) {
      return this;
    }

    this._resize(needed);
    return this;
  }

  _resize(newCapacity) {
    const oldCapacity = this.capacity;
    newCapacity = Math.max(newCapacity, oldCapacity + 1, oldCapacity << 1);

    this.type = _resizeUint8(this.type, newCapacity);
    this.flags = _resizeUint8(this.flags, newCapacity);

    this.pos = _resizeFloat(this.pos, newCapacity * 3, this.ArrayType);
    this.vel = _resizeFloat(this.vel, newCapacity * 3, this.ArrayType);
    this.params = _resizeFloat(this.params, newCapacity * PARAM_STRIDE, this.ArrayType);

    this.ids = _resizeInt32(
      this.ids,
      newCapacity * ID_STRIDE,
      -1,
      oldCapacity * ID_STRIDE
    );

    this.free = _resizeInt32(this.free, newCapacity, undefined, oldCapacity);

    if (this.target) {
      this.target = _resizeFloat(this.target, newCapacity * 3, this.ArrayType);
    }

    if (this.quat) {
      const oldQuat = this.quat;
      this.quat = _resizeFloat(oldQuat, newCapacity * 4, this.ArrayType);

      for (let i = oldCapacity; i < newCapacity; ++i) {
        quatIdentityInto(this.quat, i * 4);
      }
    }

    if (this.targetQuat) {
      const oldTargetQuat = this.targetQuat;
      this.targetQuat = _resizeFloat(oldTargetQuat, newCapacity * 4, this.ArrayType);

      for (let i = oldCapacity; i < newCapacity; ++i) {
        quatIdentityInto(this.targetQuat, i * 4);
      }
    }

    if (this.scale) {
      const oldScale = this.scale;
      this.scale = _resizeFloat(oldScale, newCapacity * 3, this.ArrayType);

      for (let i = oldCapacity; i < newCapacity; ++i) {
        const o = i * 3;
        this.scale[o] = 1;
        this.scale[o + 1] = 1;
        this.scale[o + 2] = 1;
      }
    }

    if (this.seed) {
      this.seed = _resizeUint32(this.seed, newCapacity, oldCapacity);
    }

    this.capacity = newCapacity;
  }

  _ensureStream(name, stride, initializer) {
    if (this[name]) {
      return this[name];
    }

    if (name === "seed") {
      this.seed = new Uint32Array(this.capacity);

      if (initializer) {
        initializer(this.seed, this.count);
      }

      return this.seed;
    }

    const arr = new this.ArrayType(this.capacity * stride);

    if (initializer) {
      initializer(arr, this.count);
    }

    this[name] = arr;
    return arr;
  }

  _isAlive(id) {
    return id >= 0 && id < this.count && (this.flags[id] & FLAGS.ALIVE) !== 0;
  }

  create() {
    if (this.count + 1 > this.capacity) {
      this._resize(this.count + 1);
    }

    let id;

    if (this.freeCount > 0) {
      id = this.free[--this.freeCount];
    } else {
      id = this.count++;
    }

    const i3 = id * 3;
    const p = id * PARAM_STRIDE;
    const ii = id * ID_STRIDE;

    this.type[id] = MOTION_TYPE.NONE;
    this.flags[id] = FLAGS.ALIVE;

    this.pos[i3] = 0;
    this.pos[i3 + 1] = 0;
    this.pos[i3 + 2] = 0;

    this.vel[i3] = 0;
    this.vel[i3 + 1] = 0;
    this.vel[i3 + 2] = 0;

    for (let k = 0; k < PARAM_STRIDE; ++k) {
      this.params[p + k] = 0;
    }

    this.params[p + 2] = 1;

    this.ids[ii] = -1;
    this.ids[ii + 1] = -1;
    this.ids[ii + 2] = -1;
    this.ids[ii + 3] = -1;

    if (this.quat) {
      quatIdentityInto(this.quat, id * 4);
    }

    if (this.targetQuat) {
      quatIdentityInto(this.targetQuat, id * 4);
    }

    if (this.scale) {
      const s3 = id * 3;
      this.scale[s3] = 1;
      this.scale[s3 + 1] = 1;
      this.scale[s3 + 2] = 1;
    }

    if (this.target) {
      this.target[i3] = 0;
      this.target[i3 + 1] = 0;
      this.target[i3 + 2] = 0;
    }

    if (this.seed) {
      this.seed[id] = 0;
    }

    return id;
  }

  destroy(id) {
    if (!this._isAlive(id)) {
      return false;
    }

    this.type[id] = MOTION_TYPE.NONE;
    this.flags[id] = 0;

    if (this.freeCount < this.free.length) {
      this.free[this.freeCount++] = id;
    }

    return true;
  }

  clear() {
    this.count = 0;
    this.freeCount = 0;
    this.cursor = 0;
    this.accumulator = 0;
    this.simulationTime = 0;

    this.type.fill(0);
    this.flags.fill(0);
    this.pos.fill(0);
    this.vel.fill(0);
    this.params.fill(0);
    this.ids.fill(-1);

    if (this.target) this.target.fill(0);
    if (this.quat) {
      for (let i = 0; i < this.capacity; ++i) {
        quatIdentityInto(this.quat, i * 4);
      }
    }
    if (this.targetQuat) {
      for (let i = 0; i < this.capacity; ++i) {
        quatIdentityInto(this.targetQuat, i * 4);
      }
    }
    if (this.scale) {
      for (let i = 0; i < this.capacity; ++i) {
        const o = i * 3;
        this.scale[o] = 1;
        this.scale[o + 1] = 1;
        this.scale[o + 2] = 1;
      }
    }
    if (this.seed) this.seed.fill(0);

    return this;
  }

  setEnabled(id, enabled) {
    if (!this._isAlive(id)) return this;

    if (enabled) {
      this.flags[id] |= FLAGS.ENABLED;
    } else {
      this.flags[id] &= ~FLAGS.ENABLED;
    }

    return this;
  }

  setPaused(id, paused) {
    if (!this._isAlive(id)) return this;

    if (paused) {
      this.flags[id] |= FLAGS.PAUSED;
    } else {
      this.flags[id] &= ~FLAGS.PAUSED;
    }

    return this;
  }

  setLoop(id, loop) {
    if (!this._isAlive(id)) return this;

    if (loop) {
      this.flags[id] |= FLAGS.LOOP;
    } else {
      this.flags[id] &= ~FLAGS.LOOP;
    }

    return this;
  }

  setPosition(id, x, y, z) {
    if (!this._isAlive(id)) return this;

    const o = id * 3;
    this.pos[o] = safeNumber(x, 0);
    this.pos[o + 1] = safeNumber(y, 0);
    this.pos[o + 2] = safeNumber(z, 0);
    this.flags[id] |= FLAGS.DIRTY;

    return this;
  }

  setVelocity(id, x, y, z) {
    if (!this._isAlive(id)) return this;

    const o = id * 3;
    this.vel[o] = safeNumber(x, 0);
    this.vel[o + 1] = safeNumber(y, 0);
    this.vel[o + 2] = safeNumber(z, 0);

    return this;
  }

  setTarget(id, x, y, z) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("target", 3);

    const o = id * 3;
    this.target[o] = safeNumber(x, 0);
    this.target[o + 1] = safeNumber(y, 0);
    this.target[o + 2] = safeNumber(z, 0);

    return this;
  }

  setQuaternion(id, x, y, z, w) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("quat", 4, function initQuat(arr, count) {
      for (let i = 0; i < count; ++i) {
        quatIdentityInto(arr, i * 4);
      }
    });

    const o = id * 4;
    this.quat[o] = safeNumber(x, 0);
    this.quat[o + 1] = safeNumber(y, 0);
    this.quat[o + 2] = safeNumber(z, 0);
    this.quat[o + 3] = safeNumber(w, 1);

    quatNormalizeInto(this.quat, o);
    this.flags[id] |= FLAGS.USE_QUATERNION;

    return this;
  }

  setTargetQuaternion(id, x, y, z, w) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("targetQuat", 4, function initTargetQuat(arr, count) {
      for (let i = 0; i < count; ++i) {
        quatIdentityInto(arr, i * 4);
      }
    });

    const o = id * 4;
    this.targetQuat[o] = safeNumber(x, 0);
    this.targetQuat[o + 1] = safeNumber(y, 0);
    this.targetQuat[o + 2] = safeNumber(z, 0);
    this.targetQuat[o + 3] = safeNumber(w, 1);

    quatNormalizeInto(this.targetQuat, o);
    this.flags[id] |= FLAGS.USE_TARGET_QUATERNION;

    return this;
  }

  setScale(id, x, y, z) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("scale", 3, function initScale(arr, count) {
      for (let i = 0; i < count; ++i) {
        const o = i * 3;
        arr[o] = 1;
        arr[o + 1] = 1;
        arr[o + 2] = 1;
      }
    });

    const o = id * 3;
    this.scale[o] = safeNumber(x, 1);
    this.scale[o + 1] = safeNumber(y, 1);
    this.scale[o + 2] = safeNumber(z, 1);

    this.flags[id] |= FLAGS.USE_SCALE;

    return this;
  }

  setSpring(id, targetX, targetY, targetZ, stiffness, damping, mass) {
    if (!this._isAlive(id)) return this;

    this.setTarget(id, targetX, targetY, targetZ);

    const p = id * PARAM_STRIDE;
    this.params[p] = safeNumber(stiffness, 12);
    this.params[p + 1] = safeNumber(damping, 4);
    this.params[p + 2] = Math.max(EPS, safeNumber(mass, 1));

    this.type[id] = MOTION_TYPE.SPRING;
    this.flags[id] |= FLAGS.ENABLED | FLAGS.DIRTY;

    return this;
  }

  setDamper(id, targetX, targetY, targetZ, damping) {
    if (!this._isAlive(id)) return this;

    this.setTarget(id, targetX, targetY, targetZ);

    const p = id * PARAM_STRIDE;
    this.params[p + 1] = Math.max(0, safeNumber(damping, 3));

    this.type[id] = MOTION_TYPE.DAMPER;
    this.flags[id] |= FLAGS.ENABLED | FLAGS.DIRTY;

    return this;
  }

  setPath(id, pathId, time, speed) {
    if (!this._isAlive(id)) return this;

    const p = id * PARAM_STRIDE;
    const ii = id * ID_STRIDE;

    this.ids[ii] = safeNumber(pathId, -1) | 0;
    this.params[p + 3] = safeNumber(time, 0);
    this.params[p + 4] = safeNumber(speed, 1);

    this.type[id] = MOTION_TYPE.PATH;
    this.flags[id] |= FLAGS.ENABLED | FLAGS.DIRTY;

    return this;
  }

  setOrbit(id, orbitId, time, timeScale, meanAnomalyOffset) {
    if (!this._isAlive(id)) return this;

    const p = id * PARAM_STRIDE;
    const ii = id * ID_STRIDE;

    this.ids[ii + 1] = safeNumber(orbitId, -1) | 0;
    this.params[p + 3] = safeNumber(time, 0);
    this.params[p + 4] = safeNumber(timeScale, 1);
    this.params[p + 5] = safeNumber(meanAnomalyOffset, 0);

    this.type[id] = MOTION_TYPE.ORBIT;
    this.flags[id] |= FLAGS.ENABLED | FLAGS.DIRTY;

    return this;
  }

  setNoise(id, amplitude, frequency, damping, seed) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("seed", 1);

    const p = id * PARAM_STRIDE;

    this.params[p + 1] = Math.max(0, safeNumber(damping, 0.75));
    this.params[p + 3] = 0;
    this.params[p + 6] = safeNumber(amplitude, 1);
    this.params[p + 7] = safeNumber(frequency, 0.05);
    this.seed[id] = (safeNumber(seed, 0) >>> 0);

    this.type[id] = MOTION_TYPE.NOISE;
    this.flags[id] |= FLAGS.ENABLED | FLAGS.DIRTY;

    return this;
  }

  setKeyframe(id, clipId, time, speed, loop) {
    if (!this._isAlive(id)) return this;

    const p = id * PARAM_STRIDE;
    const ii = id * ID_STRIDE;

    this.ids[ii + 2] = safeNumber(clipId, -1) | 0;
    this.params[p + 3] = safeNumber(time, 0);
    this.params[p + 4] = safeNumber(speed, 1);

    if (loop) {
      this.flags[id] |= FLAGS.LOOP;
    } else {
      this.flags[id] &= ~FLAGS.LOOP;
    }

    this.type[id] = MOTION_TYPE.KEYFRAME;
    this.flags[id] |= FLAGS.ENABLED | FLAGS.DIRTY;

    return this;
  }

  setIK(id, ikId, targetX, targetY, targetZ) {
    if (!this._isAlive(id)) return this;

    this.setTarget(id, targetX, targetY, targetZ);

    const ii = id * ID_STRIDE;
    this.ids[ii + 3] = safeNumber(ikId, -1) | 0;

    this.type[id] = MOTION_TYPE.IK;
    this.flags[id] |= FLAGS.ENABLED | FLAGS.DIRTY;

    return this;
  }

  setManual(id) {
    if (!this._isAlive(id)) return this;

    this.type[id] = MOTION_TYPE.MANUAL;
    this.flags[id] |= FLAGS.ENABLED;

    return this;
  }

  setSpin(id, spinSpeed) {
    if (!this._isAlive(id)) return this;

    this._ensureStream("quat", 4, function initQuat(arr, count) {
      for (let i = 0; i < count; ++i) {
        quatIdentityInto(arr, i * 4);
      }
    });

    const p = id * PARAM_STRIDE;
    this.params[p + 8] = safeNumber(spinSpeed, 0);
    this.flags[id] |= FLAGS.USE_QUATERNION;

    return this;
  }

  addPath(points, options) {
    const resource = new PathResource(
      options && options.type !== undefined ? options.type : PATH_TYPE.LINEAR,
      points,
      options,
      this.ArrayType
    );

    this.paths.push(resource);
    return this.paths.length - 1;
  }

  addKeyframeClip(times, values, options) {
    const resource = new KeyframeClip(times, values, options, this.ArrayType);
    this.clips.push(resource);
    return this.clips.length - 1;
  }

  addOrbit(options) {
    const resource = new OrbitElement(options, this.ArrayType);
    this.orbits.push(resource);
    return this.orbits.length - 1;
  }

  addIKChain(joints, options) {
    const resource = new IKChain(joints, options, this.ArrayType);
    this.iks.push(resource);
    return this.iks.length - 1;
  }

  update(dt, budgetMs) {
    dt = safeNumber(dt, 0);

    if (dt <= 0) {
      return true;
    }

    this.accumulator += dt;

    const budget = budgetMs === undefined ? this.budgetMs : budgetMs;
    let steps = 0;

    while (this.accumulator >= this.fixedStep && steps < this.maxSubSteps) {
      const completed = this._stepChunked(this.fixedStep, budget);

      if (!completed) {
        return false;
      }

      this.accumulator -= this.fixedStep;
      this.simulationTime += this.fixedStep;
      ++steps;
    }

    if (this.accumulator > this.fixedStep * this.maxSubSteps) {
      this.accumulator = this.fixedStep * this.maxSubSteps;
    }

    return this.accumulator < this.fixedStep;
  }

  async updateAsync(dt, budgetMs) {
    dt = safeNumber(dt, 0);

    if (dt <= 0) {
      return true;
    }

    this.accumulator += dt;

    const budget = budgetMs === undefined ? this.budgetMs : budgetMs;
    let steps = 0;

    while (this.accumulator >= this.fixedStep && steps < this.maxSubSteps) {
      const completed = await this._stepChunkedAsync(this.fixedStep, budget);

      if (!completed) {
        return false;
      }

      this.accumulator -= this.fixedStep;
      this.simulationTime += this.fixedStep;
      ++steps;
    }

    if (this.accumulator > this.fixedStep * this.maxSubSteps) {
      this.accumulator = this.fixedStep * this.maxSubSteps;
    }

    return this.accumulator < this.fixedStep;
  }

  _stepChunked(dt, budgetMs) {
    const count = this.count;

    if (count === 0) {
      this.cursor = 0;
      return true;
    }

    if (this.onBeforeUpdate) {
      this.onBeforeUpdate(this, dt, this.context);
    }

    const start = NOW();
    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processRange(i, end, dt);
      i = end;

      if (budgetMs > 0 && NOW() - start > budgetMs) {
        this.cursor = i;

        if (this.onAfterUpdate) {
          this.onAfterUpdate(this, dt, false, this.context);
        }

        return false;
      }
    }

    this.cursor = 0;

    if (this.onAfterUpdate) {
      this.onAfterUpdate(this, dt, true, this.context);
    }

    return true;
  }

  async _stepChunkedAsync(dt, budgetMs) {
    const count = this.count;

    if (count === 0) {
      this.cursor = 0;
      return true;
    }

    if (this.onBeforeUpdate) {
      this.onBeforeUpdate(this, dt, this.context);
    }

    const start = NOW();
    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processRange(i, end, dt);
      i = end;

      if (budgetMs > 0 && NOW() - start > budgetMs) {
        this.cursor = i;

        await new Promise(function resumeAfterYield(resolve) {
          SET_TIMEOUT(resolve, 0);
        });

        if (this.onAfterUpdate) {
          this.onAfterUpdate(this, dt, false, this.context);
        }

        return false;
      }
    }

    this.cursor = 0;

    if (this.onAfterUpdate) {
      this.onAfterUpdate(this, dt, true, this.context);
    }

    return true;
  }

  _processRange(start, end, dt) {
    const type = this.type;
    const flags = this.flags;
    const pos = this.pos;
    const vel = this.vel;
    const params = this.params;
    const ids = this.ids;

    const target = this.target;
    const quat = this.quat;
    const targetQuat = this.targetQuat;
    const scale = this.scale;
    const seed = this.seed;

    const paths = this.paths;
    const clips = this.clips;
    const orbits = this.orbits;
    const iks = this.iks;
    const noise3D = this.noise3D;

    for (let id = start; id < end; ++id) {
      const f = flags[id];

      if ((f & FLAGS.ALIVE) === 0) {
        continue;
      }

      if ((f & FLAGS.ENABLED) === 0 || (f & FLAGS.PAUSED) !== 0) {
        continue;
      }

      const motion = type[id];

      if (motion === MOTION_TYPE.NONE || motion === MOTION_TYPE.MANUAL) {
        continue;
      }

      const i3 = id * 3;
      const p = id * PARAM_STRIDE;
      const ii = id * ID_STRIDE;

      let px = pos[i3];
      let py = pos[i3 + 1];
      let pz = pos[i3 + 2];

      let vx = vel[i3];
      let vy = vel[i3 + 1];
      let vz = vel[i3 + 2];

      if (motion === MOTION_TYPE.SPRING) {
        if (target) {
          const tx = target[i3];
          const ty = target[i3 + 1];
          const tz = target[i3 + 2];

          const dx = tx - px;
          const dy = ty - py;
          const dz = tz - pz;

          let mass = params[p + 2];

          if (!(mass > EPS)) {
            mass = 1;
          }

          const invMass = 1 / mass;
          const k = params[p];
          const c = params[p + 1];

          const ax = (dx * k - vx * c) * invMass;
          const ay = (dy * k - vy * c) * invMass;
          const az = (dz * k - vz * c) * invMass;

          vx += ax * dt;
          vy += ay * dt;
          vz += az * dt;

          px += vx * dt;
          py += vy * dt;
          pz += vz * dt;

          const dist2 = dx * dx + dy * dy + dz * dz;
          const vel2 = vx * vx + vy * vy + vz * vz;

          if (dist2 < 1e-14 && vel2 < 1e-14) {
            px = tx;
            py = ty;
            pz = tz;
            vx = 0;
            vy = 0;
            vz = 0;
          }
        } else {
          const c = params[p + 1];

          if (c > 0) {
            const decay = Math.exp(-c * dt);
            vx *= decay;
            vy *= decay;
            vz *= decay;
          }

          px += vx * dt;
          py += vy * dt;
          pz += vz * dt;
        }
      } else if (motion === MOTION_TYPE.DAMPER) {
        const damping = Math.max(0, params[p + 1]);

        if (target) {
          const ox = px;
          const oy = py;
          const oz = pz;

          const alpha = 1 - Math.exp(-damping * dt);

          px += (target[i3] - px) * alpha;
          py += (target[i3 + 1] - py) * alpha;
          pz += (target[i3 + 2] - pz) * alpha;

          if (dt > EPS) {
            vx = (px - ox) / dt;
            vy = (py - oy) / dt;
            vz = (pz - oz) / dt;
          } else {
            vx = 0;
            vy = 0;
            vz = 0;
          }
        } else {
          const decay = Math.exp(-damping * dt);

          vx *= decay;
          vy *= decay;
          vz *= decay;

          px += vx * dt;
          py += vy * dt;
          pz += vz * dt;
        }
      } else if (motion === MOTION_TYPE.PATH) {
        const pathId = ids[ii];

        if (pathId >= 0 && paths[pathId]) {
          const path = paths[pathId];
          let time = params[p + 3] + params[p + 4] * dt;

          if (path.loop || (flags[id] & FLAGS.LOOP) !== 0) {
            time = modulo(time, 1);
          } else {
            time = time < 0 ? 0 : time > 1 ? 1 : time;
          }

          path.evaluate(time, pos, i3);

          px = pos[i3];
          py = pos[i3 + 1];
          pz = pos[i3 + 2];

          vx = 0;
          vy = 0;
          vz = 0;

          params[p + 3] = time;
        }
      } else if (motion === MOTION_TYPE.ORBIT) {
        const orbitId = ids[ii + 1];

        if (orbitId >= 0 && orbits[orbitId]) {
          const orbit = orbits[orbitId];
          const time = params[p + 3] + params[p + 4] * dt;
          const meanAnomaly = params[p + 5] + orbit.meanAnomalyAtEpoch + orbit.n * time;

          orbit.evaluate(meanAnomaly, pos, i3, vel, i3);

          px = pos[i3];
          py = pos[i3 + 1];
          pz = pos[i3 + 2];

          vx = vel[i3];
          vy = vel[i3 + 1];
          vz = vel[i3 + 2];

          params[p + 3] = time;
        }
      } else if (motion === MOTION_TYPE.NOISE) {
        const time = params[p + 3] + dt;
        const amp = params[p + 6];
        const freq = params[p + 7];
        const damping = Math.max(0, params[p + 1]);
        const s = seed ? seed[id] * 0.0001 : 0;

        const nx = noise3D(px * freq + time * 0.37 + s, py * freq + time * 0.11, pz * freq - time * 0.23);
        const ny = noise3D(py * freq + time * 0.29 + s, pz * freq + time * 0.17, px * freq - time * 0.41);
        const nz = noise3D(pz * freq + time * 0.23 + s, px * freq + time * 0.31, py * freq - time * 0.19);

        const ax = nx * amp;
        const ay = ny * amp;
        const az = nz * amp;

        const decay = damping > 0 ? Math.exp(-damping * dt) : 1;

        vx = (vx + ax * dt) * decay;
        vy = (vy + ay * dt) * decay;
        vz = (vz + az * dt) * decay;

        px += vx * dt;
        py += vy * dt;
        pz += vz * dt;

        params[p + 3] = time;
      } else if (motion === MOTION_TYPE.KEYFRAME) {
        const clipId = ids[ii + 2];

        if (clipId >= 0 && clips[clipId]) {
          const clip = clips[clipId];
          let time = params[p + 3] + params[p + 4] * dt;

          if (clip.loop || (flags[id] & FLAGS.LOOP) !== 0) {
            time = clip.times[0] + modulo(time - clip.times[0], clip.duration || 1);
          }

          clip.evaluate(time, pos, i3);

          px = pos[i3];
          py = pos[i3 + 1];
          pz = pos[i3 + 2];

          vx = 0;
          vy = 0;
          vz = 0;

          params[p + 3] = time;
        }
      } else if (motion === MOTION_TYPE.IK) {
        const ikId = ids[ii + 3];

        if (ikId >= 0 && iks[ikId] && target) {
          const chain = iks[ikId];
          const tx = target[i3];
          const ty = target[i3 + 1];
          const tz = target[i3 + 2];

          let dx = tx - px;
          let dy = ty - py;
          let dz = tz - pz;
          let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

          const reach = chain.totalLength;

          if (dist > reach && dist > EPS) {
            const scaleToReach = reach / dist;
            dx *= scaleToReach;
            dy *= scaleToReach;
            dz *= scaleToReach;
            dist = reach;
          }

          const alpha = 1 - Math.exp(-Math.max(1, params[p + 1]) * dt);

          px += dx * alpha;
          py += dy * alpha;
          pz += dz * alpha;

          if (dt > EPS) {
            vx = dx / dt;
            vy = dy / dt;
            vz = dz / dt;
          }
        }
      }

      pos[i3] = px;
      pos[i3 + 1] = py;
      pos[i3 + 2] = pz;

      vel[i3] = vx;
      vel[i3 + 1] = vy;
      vel[i3 + 2] = vz;

      if (quat && (flags[id] & (FLAGS.USE_QUATERNION | FLAGS.USE_TARGET_QUATERNION)) !== 0) {
        const qo = id * 4;

        if (targetQuat && (flags[id] & FLAGS.USE_TARGET_QUATERNION) !== 0) {
          const to = id * 4;
          const stiffness = Math.max(0, params[p]);
          const blend = 1 - Math.exp(-stiffness * dt);
          quatSlerpTowards(quat, qo, targetQuat, to, blend);
        }

        const spin = params[p + 8];

        if (spin !== 0) {
          quatSpinAroundY(quat, qo, spin * dt);
        }

        quatNormalizeInto(quat, qo);
      }

      flags[id] &= ~FLAGS.DIRTY;
    }
  }

  getPosition(id, out) {
    if (!this._isAlive(id)) {
      if (out) {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
      }
      return out;
    }

    const o = id * 3;

    if (out) {
      out[0] = this.pos[o];
      out[1] = this.pos[o + 1];
      out[2] = this.pos[o + 2];
      return out;
    }

    if (vec3 && typeof vec3.fromValues === "function") {
      return vec3.fromValues(this.pos[o], this.pos[o + 1], this.pos[o + 2]);
    }

    return { x: this.pos[o], y: this.pos[o + 1], z: this.pos[o + 2] };
  }

  getQuaternion(id, out) {
    if (!this.quat || !this._isAlive(id)) {
      if (out) {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
        out[3] = 1;
      }
      return out;
    }

    const o = id * 4;

    if (out) {
      out[0] = this.quat[o];
      out[1] = this.quat[o + 1];
      out[2] = this.quat[o + 2];
      out[3] = this.quat[o + 3];
      return out;
    }

    if (quat && typeof quat.fromValues === "function") {
      return quat.fromValues(this.quat[o], this.quat[o + 1], this.quat[o + 2], this.quat[o + 3]);
    }

    return { x: this.quat[o], y: this.quat[o + 1], z: this.quat[o + 2], w: this.quat[o + 3] };
  }

  getScale(id, out) {
    if (!this.scale || !this._isAlive(id)) {
      if (out) {
        out[0] = 1;
        out[1] = 1;
        out[2] = 1;
      }
      return out;
    }

    const o = id * 3;

    if (out) {
      out[0] = this.scale[o];
      out[1] = this.scale[o + 1];
      out[2] = this.scale[o + 2];
      return out;
    }

    if (vec3 && typeof vec3.fromValues === "function") {
      return vec3.fromValues(this.scale[o], this.scale[o + 1], this.scale[o + 2]);
    }

    return { x: this.scale[o], y: this.scale[o + 1], z: this.scale[o + 2] };
  }

  getMatrix(id, out) {
    const matrix = out && out.length ? out : new Float32Array(16);

    if (!this._isAlive(id)) {
      matrix.fill(0);
      matrix[0] = 1;
      matrix[5] = 1;
      matrix[10] = 1;
      matrix[15] = 1;
      return matrix;
    }

    composeTRSInto(
      this.pos,
      id * 3,
      this.quat,
      id * 4,
      this.scale,
      id * 3,
      matrix,
      0
    );

    return matrix;
  }

  applyToObject3D(id, object) {
    if (!object || !this._isAlive(id)) {
      return this;
    }

    const o3 = id * 3;

    if (object.position) {
      if (typeof object.position.set === "function") {
        object.position.set(this.pos[o3], this.pos[o3 + 1], this.pos[o3 + 2]);
      } else {
        object.position.x = this.pos[o3];
        object.position.y = this.pos[o3 + 1];
        object.position.z = this.pos[o3 + 2];
      }
    }

    if (this.quat && object.quaternion) {
      const qo = id * 4;

      if (typeof object.quaternion.set === "function") {
        object.quaternion.set(this.quat[qo], this.quat[qo + 1], this.quat[qo + 2], this.quat[qo + 3]);
      } else {
        object.quaternion.x = this.quat[qo];
        object.quaternion.y = this.quat[qo + 1];
        object.quaternion.z = this.quat[qo + 2];
        object.quaternion.w = this.quat[qo + 3];
      }
    }

    if (this.scale && object.scale) {
      const so = id * 3;

      if (typeof object.scale.set === "function") {
        object.scale.set(this.scale[so], this.scale[so + 1], this.scale[so + 2]);
      } else {
        object.scale.x = this.scale[so];
        object.scale.y = this.scale[so + 1];
        object.scale.z = this.scale[so + 2];
      }
    }

    if (typeof object.updateMatrix === "function") {
      object.updateMatrix();
    }

    return this;
  }

  writeInstanceMatrix(id, array, offset) {
    if (!array || !this._isAlive(id)) {
      return this;
    }

    composeTRSInto(
      this.pos,
      id * 3,
      this.quat,
      id * 4,
      this.scale,
      id * 3,
      array,
      offset | 0
    );

    return this;
  }

  writePositionAttribute(attribute, first, count) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 3;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined ? Math.min(attribute.count, this.count) : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      const so = i * 3;
      const ao = i * itemSize;

      array[ao] = this.pos[so];
      array[ao + 1] = this.pos[so + 1];
      array[ao + 2] = this.pos[so + 2];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeQuaternionAttribute(attribute, first, count) {
    if (!this.quat || !attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 4;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined ? Math.min(attribute.count, this.count) : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      const qo = i * 4;
      const ao = i * itemSize;

      array[ao] = this.quat[qo];
      array[ao + 1] = this.quat[qo + 1];
      array[ao + 2] = this.quat[qo + 2];
      array[ao + 3] = this.quat[qo + 3];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeScaleAttribute(attribute, first, count) {
    if (!this.scale || !attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 3;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined ? Math.min(attribute.count, this.count) : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      const so = i * 3;
      const ao = i * itemSize;

      array[ao] = this.scale[so];
      array[ao + 1] = this.scale[so + 1];
      array[ao + 2] = this.scale[so + 2];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeMatrixAttribute(attribute, first, count) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 16;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined ? Math.min(attribute.count, this.count) : Math.min(start + count, this.count);

    for (let i = start; i < end; ++i) {
      composeTRSInto(
        this.pos,
        i * 3,
        this.quat,
        i * 4,
        this.scale,
        i * 3,
        array,
        i * itemSize
      );
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  syncGeometry(geometry, options) {
    if (!geometry || !geometry.attributes) {
      return this;
    }

    options = options || {};

    const first = options.first === undefined ? 0 : options.first | 0;
    const count = options.count === undefined ? this.count : Math.min(options.count | 0, this.count);

    if (options.position !== false && geometry.attributes.position) {
      this.writePositionAttribute(geometry.attributes.position, first, count);
    }

    if (options.quaternion !== false && geometry.attributes.quaternion && this.quat) {
      this.writeQuaternionAttribute(geometry.attributes.quaternion, first, count);
    }

    if (options.scale !== false && geometry.attributes.scale && this.scale) {
      this.writeScaleAttribute(geometry.attributes.scale, first, count);
    }

    if (options.matrix !== false && geometry.attributes.instanceMatrix) {
      this.writeMatrixAttribute(geometry.attributes.instanceMatrix, first, count);
    }

    return this;
  }

  stats() {
    let active = 0;
    let enabled = 0;
    let paused = 0;

    for (let i = 0; i < this.count; ++i) {
      if ((this.flags[i] & FLAGS.ALIVE) !== 0) {
        ++active;

        if ((this.flags[i] & FLAGS.ENABLED) !== 0) {
          ++enabled;
        }

        if ((this.flags[i] & FLAGS.PAUSED) !== 0) {
          ++paused;
        }
      }
    }

    return {
      capacity: this.capacity,
      count: this.count,
      active: active,
      enabled: enabled,
      paused: paused,
      free: this.freeCount,
      paths: this.paths.length,
      clips: this.clips.length,
      orbits: this.orbits.length,
      iks: this.iks.length,
      cursor: this.cursor,
      accumulator: this.accumulator,
      simulationTime: this.simulationTime,
      precision: this.precision,
      chunkSize: this.chunkSize,
      budgetMs: this.budgetMs,
      fixedStep: this.fixedStep
    };
  }
}

function createMotionEngine(options) {
  return new MotionEngine(options);
}

function interpolateScalar(a, b, t, easing) {
  const f = typeof easing === "function" ? easing(t) : t;
  return lerp(safeNumber(a, 0), safeNumber(b, 0), f);
}

function interpolateVector3(out, a, b, t, easing) {
  const f = typeof easing === "function" ? easing(t) : t;

  out[0] = lerp(a[0], b[0], f);
  out[1] = lerp(a[1], b[1], f);
  out[2] = lerp(a[2], b[2], f);

  return out;
}

function interpolateQuaternion(out, a, b, t) {
  let x0 = a[0];
  let y0 = a[1];
  let z0 = a[2];
  let w0 = a[3];

  let x1 = b[0];
  let y1 = b[1];
  let z1 = b[2];
  let w1 = b[3];

  let dot = x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1;

  if (dot < 0) {
    dot = -dot;
    x1 = -x1;
    y1 = -y1;
    z1 = -z1;
    w1 = -w1;
  }

  if (dot > 0.9995) {
    out[0] = x0 + (x1 - x0) * t;
    out[1] = y0 + (y1 - y0) * t;
    out[2] = z0 + (z1 - z0) * t;
    out[3] = w0 + (w1 - w0) * t;
    quatNormalizeInto(out, 0);
    return out;
  }

  const theta = Math.acos(dot);
  const sinTheta = Math.sin(theta);
  const scale0 = Math.sin((1 - t) * theta) / sinTheta;
  const scale1 = Math.sin(t * theta) / sinTheta;

  out[0] = scale0 * x0 + scale1 * x1;
  out[1] = scale0 * y0 + scale1 * y1;
  out[2] = scale0 * z0 + scale1 * z1;
  out[3] = scale0 * w0 + scale1 * w1;

  quatNormalizeInto(out, 0);
  return out;
}

function springAnalyticPosition(start, target, velocity, stiffness, damping, mass, t) {
  mass = Math.max(EPS, safeNumber(mass, 1));
  stiffness = Math.max(0, safeNumber(stiffness, 1));
  damping = Math.max(0, safeNumber(damping, 0));
  t = Math.max(0, safeNumber(t, 0));

  const omega0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const x0 = start - target;
  const v0 = velocity;

  if (zeta < 1) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const expTerm = Math.exp(-zeta * omega0 * t);
    const cosTerm = Math.cos(omegaD * t);
    const sinTerm = Math.sin(omegaD * t);

    const a = x0;
    const b = (v0 + zeta * omega0 * x0) / omegaD;

    return target + expTerm * (a * cosTerm + b * sinTerm);
  }

  if (zeta > 1) {
    const root = Math.sqrt(zeta * zeta - 1);
    const lambda1 = omega0 * (-zeta + root);
    const lambda2 = omega0 * (-zeta - root);

    const c2 = (v0 - lambda1 * x0) / (lambda2 - lambda1);
    const c1 = x0 - c2;

    return target + c1 * Math.exp(lambda1 * t) + c2 * Math.exp(lambda2 * t);
  }

  const expTerm = Math.exp(-omega0 * t);
  const c1 = x0;
  const c2 = v0 + omega0 * x0;

  return target + (c1 + c2 * t) * expTerm;
}

function springAnalyticVelocity(start, target, velocity, stiffness, damping, mass, t) {
  mass = Math.max(EPS, safeNumber(mass, 1));
  stiffness = Math.max(0, safeNumber(stiffness, 1));
  damping = Math.max(0, safeNumber(damping, 0));
  t = Math.max(0, safeNumber(t, 0));

  const omega0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const x0 = start - target;
  const v0 = velocity;

  if (zeta < 1) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const expTerm = Math.exp(-zeta * omega0 * t);
    const cosTerm = Math.cos(omegaD * t);
    const sinTerm = Math.sin(omegaD * t);

    const a = x0;
    const b = (v0 + zeta * omega0 * x0) / omegaD;

    return expTerm * (
      (-zeta * omega0) * (a * cosTerm + b * sinTerm) +
      (-a * omegaD * sinTerm + b * omegaD * cosTerm)
    );
  }

  if (zeta > 1) {
    const root = Math.sqrt(zeta * zeta - 1);
    const lambda1 = omega0 * (-zeta + root);
    const lambda2 = omega0 * (-zeta - root);

    const c2 = (v0 - lambda1 * x0) / (lambda2 - lambda1);
    const c1 = x0 - c2;

    return c1 * lambda1 * Math.exp(lambda1 * t) + c2 * lambda2 * Math.exp(lambda2 * t);
  }

  const expTerm = Math.exp(-omega0 * t);
  const c1 = x0;
  const c2 = v0 + omega0 * x0;

  return expTerm * (c2 - omega0 * (c1 + c2 * t));
}

export {
  MotionEngine,
  PathResource,
  KeyframeClip,
  OrbitElement,
  IKChain,
  MOTION_TYPE,
  FLAGS,
  PATH_TYPE,
  INTERPOLATION,
  EASING,
  createMotionEngine,
  interpolateScalar,
  interpolateVector3,
  interpolateQuaternion,
  springAnalyticPosition,
  springAnalyticVelocity,
  solveKepler,
  fabrikStep3,
  ccdStep3,
  lookAtQuaternion,
  quatIdentityInto,
  quatNormalizeInto,
  quatSlerpTowards,
  quatSpinAroundY,
  quatFromAxisAngle,
  composeTRSInto,
  fallbackValueNoise3D,
  fallbackFbm3D,
  resolveNoise3D,
  detectMobileBudget
};

export default MotionEngine;

