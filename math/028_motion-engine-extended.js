// file number : 028
// full path name : math/028_motion-engine-extended.js
// description : Extended high-performance SOA motion engine built on 027_motion-engine.js, adding force fields, constraints, state machines, emitters, events, spatial collision broadphase, LOD/context layers, shader-ready per-entity channels, chunked async scheduling, pooled scratch memory, and three.js r185 duck-typed instanced streaming without Vite, Vue, client bundlers, CDN blocking requests, or main-thread freezes.
// best for : 3d graphics with 1M+ units, particles, instanced meshes, procedural living worlds, context-aware motion pipelines, real-time Android 64-bit simulation, seamless small-to-galactic scale motion, and feeding PBR/anime/semi-realistic shader parameters such as speed, age, energy, stress, noise, state, and layer.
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
import * as MotionCore from "./math/027_motion-engine.js";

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

const EXT_FLAGS = Object.freeze({
  ALIVE: 1,
  ENABLED: 2,
  PAUSED: 4,
  COLLIDABLE: 8,
  EMITTER_OWNER: 16,
  STATE_ACTIVE: 32,
  LOD_LOW: 64,
  DIRTY: 128
});

const FORCE_TYPE = Object.freeze({
  NONE: 0,
  UNIFORM: 1,
  GRAVITY: 2,
  DRAG: 3,
  WIND: 4,
  VORTEX: 5,
  RADIAL_ATTRACT: 6,
  RADIAL_REPEL: 7,
  TURBULENCE: 8,
  SPRING_FIELD: 9,
  NOISE_FIELD: 10,
  CUSTOM: 11
});

const CONSTRAINT_TYPE = Object.freeze({
  NONE: 0,
  DISTANCE: 1,
  LIMIT: 2,
  COLLISION_SPHERE: 3,
  PLANE: 4,
  TARGET_LOCK: 5,
  VEL_ALIGN: 6,
  ORIENTATION: 7
});

const EVENT_TYPE = Object.freeze({
  NONE: 0,
  CREATED: 1,
  DESTROYED: 2,
  STATE_ENTER: 3,
  STATE_EXIT: 4,
  STATE_TRANSITION: 5,
  SPAWNED: 6,
  COLLISION: 7,
  FIELD_TOUCH: 8,
  LAYER_SWITCH: 9
});

const FIELD_STRIDE = 16;
const CONSTRAINT_STRIDE = 12;
const STATE_STRIDE = 12;
const EMITTER_STRIDE = 16;

const CORE_MOTION_TYPE = MotionCore.MOTION_TYPE || {
  NONE: 0,
  SPRING: 1,
  DAMPER: 2,
  PATH: 3,
  ORBIT: 4,
  NOISE: 5,
  IK: 6,
  KEYFRAME: 7,
  MANUAL: 8
};

function _pick(mod, name, fallback) {
  return mod && typeof mod[name] === "function" ? mod[name] : fallback;
}

function _clampRaw(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

function _lerpRaw(a, b, t) {
  return a + (b - a) * t;
}

function _safeNumber(v, fallback) {
  return typeof v === "number" && v === v && v !== Infinity && v !== -Infinity ? v : fallback;
}

const clamp = _pick(utils, "clamp", _clampRaw);
const lerp = _pick(utils, "lerp", _lerpRaw);

function safeNumber(v, fallback) {
  return _safeNumber(v, fallback);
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

function resolveNoise3D(customNoise) {
  if (typeof customNoise === "function") {
    return customNoise;
  }

  if (MotionCore && typeof MotionCore.resolveNoise3D === "function") {
    try {
      return MotionCore.resolveNoise3D(customNoise);
    } catch (_error) {
      /* fall through */
    }
  }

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

  if (vec3 && typeof vec3.gradientNoise3D === "function") {
    return function vec3GradientNoise(x, y, z) {
      return vec3.gradientNoise3D(x, y, z);
    };
  }

  if (vec3 && typeof vec3.valueNoise3D === "function") {
    return function vec3ValueNoise(x, y, z) {
      return vec3.valueNoise3D(x, y, z);
    };
  }

  return fallbackValueNoise3D;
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
    chunkSize: lowMemory || lowCores ? 8192 : 16384,
    budgetMs: lowMemory || lowCores ? 4 : 8,
    eventCapacity: lowMemory || lowCores ? 4096 : 16384,
    spatialTableSize: lowMemory || lowCores ? 8192 : 32768
  };
}

function _resizeFloat(src, newLength, ArrayType) {
  if (!src) return new ArrayType(newLength);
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

class ScratchPool {
  constructor(ArrayType) {
    this.ArrayType = ArrayType || Float32Array;
    this.pools = new Map();
    this.maxPerKey = 64;
  }

  acquire(length) {
    length = Math.max(1, length | 0);
    const list = this.pools.get(length);

    if (list && list.length > 0) {
      return list.pop();
    }

    return new this.ArrayType(length);
  }

  release(arr) {
    if (!arr || !arr.buffer) {
      return;
    }

    const length = arr.length;
    let list = this.pools.get(length);

    if (!list) {
      list = [];
      this.pools.set(length, list);
    }

    if (list.length < this.maxPerKey) {
      arr.fill(0);
      list.push(arr);
    }
  }

  clear() {
    this.pools.clear();
  }
}

class RingEventBuffer {
  constructor(capacity) {
    let size = 16;

    while (size < capacity) {
      size <<= 1;
    }

    this.capacity = size;
    this.mask = size - 1;
    this.head = 0;
    this.size = 0;

    this.type = new Uint8Array(size);
    this.entity = new Int32Array(size);
    this.a = new Float32Array(size);
    this.b = new Float32Array(size);
    this.c = new Float32Array(size);
    this.time = new Float64Array(size);
  }

  push(type, entity, a, b, c, time) {
    const idx = this.head;

    this.type[idx] = type | 0;
    this.entity[idx] = entity | 0;
    this.a[idx] = safeNumber(a, 0);
    this.b[idx] = safeNumber(b, 0);
    this.c[idx] = safeNumber(c, 0);
    this.time[idx] = safeNumber(time, NOW() * 0.001);

    this.head = (idx + 1) & this.mask;

    if (this.size < this.capacity) {
      ++this.size;
    }
  }

  drain(callback) {
    while (this.size > 0) {
      const idx = (this.head - this.size) & this.mask;

      callback(
        this.type[idx],
        this.entity[idx],
        this.a[idx],
        this.b[idx],
        this.c[idx],
        this.time[idx]
      );

      --this.size;
    }
  }

  clear() {
    this.head = 0;
    this.size = 0;
  }
}

class ForceFieldResource {
  constructor(type, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.alive = true;
    this.type = safeNumber(type, FORCE_TYPE.NONE) | 0;
    this.params = new ArrayType(FIELD_STRIDE);
    this.custom = typeof options.custom === "function" ? options.custom : null;

    const p = this.params;

    p[0] = safeNumber(options.x, 0);
    p[1] = safeNumber(options.y, 0);
    p[2] = safeNumber(options.z, 0);

    p[3] = safeNumber(options.dx, 0);
    p[4] = safeNumber(options.dy, 0);
    p[5] = safeNumber(options.dz, 0);

    p[6] = safeNumber(options.strength, 1);
    p[7] = safeNumber(options.radius, 0);
    p[8] = safeNumber(options.falloff, 1);
    p[9] = safeNumber(options.frequency, 0.05);
    p[10] = safeNumber(options.amplitude, 1);
    p[11] = safeNumber(options.damping, 0.5);
    p[12] = safeNumber(options.exponent, 2);
    p[13] = safeNumber(options.seed, 0);
    p[14] = safeNumber(options.timeOffset, 0);
    p[15] = 0;
  }
}

class ConstraintResource {
  constructor(type, a, b, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.alive = true;
    this.type = safeNumber(type, CONSTRAINT_TYPE.NONE) | 0;
    this.a = safeNumber(a, -1) | 0;
    this.b = safeNumber(b, -1) | 0;
    this.iterations = Math.max(1, safeNumber(options.iterations, 1) | 0);
    this.params = new ArrayType(CONSTRAINT_STRIDE);

    const p = this.params;

    p[0] = safeNumber(options.target, safeNumber(options.min, 1));
    p[1] = safeNumber(options.max, 0);
    p[2] = safeNumber(options.stiffness, 1);
    p[3] = safeNumber(options.damping, 0);
    p[4] = safeNumber(options.radiusA, 0);
    p[5] = safeNumber(options.radiusB, 0);
    p[6] = safeNumber(options.nx, 0);
    p[7] = safeNumber(options.ny, 1);
    p[8] = safeNumber(options.nz, 0);
    p[9] = safeNumber(options.d, 0);
    p[10] = safeNumber(options.speed, 0);
    p[11] = 0;
  }
}

class StateResource {
  constructor(type, options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.alive = true;
    this.type = safeNumber(type, CORE_MOTION_TYPE.MANUAL) | 0;
    this.duration = Math.max(0, safeNumber(options.duration, 1));
    this.next = safeNumber(options.next, -1) | 0;
    this.loop = !!options.loop;
    this.params = new ArrayType(STATE_STRIDE);

    const p = this.params;

    p[0] = safeNumber(options.tx, 0);
    p[1] = safeNumber(options.ty, 0);
    p[2] = safeNumber(options.tz, 0);
    p[3] = safeNumber(options.stiffness, 12);
    p[4] = safeNumber(options.damping, 4);
    p[5] = safeNumber(options.mass, 1);
    p[6] = safeNumber(options.pathId, -1) | 0;
    p[7] = safeNumber(options.time, 0);
    p[8] = safeNumber(options.speed, 1);
    p[9] = safeNumber(options.orbitId, safeNumber(options.ikId, -1)) | 0;
    p[10] = safeNumber(options.clipId, -1) | 0;
    p[11] = safeNumber(options.seed, 0);
  }
}

class EmitterResource {
  constructor(options, ArrayType) {
    options = options || {};
    ArrayType = ArrayType || Float32Array;

    this.alive = true;
    this.params = new ArrayType(EMITTER_STRIDE);
    this.accum = 0;
    this.burstRemaining = Math.max(0, safeNumber(options.burst, 0) | 0);
    this.random = makeSeededRandom(options.seed);

    const p = this.params;

    p[0] = safeNumber(options.rate, 0);
    p[1] = safeNumber(options.burst, 0);
    p[2] = safeNumber(options.x, 0);
    p[3] = safeNumber(options.y, 0);
    p[4] = safeNumber(options.z, 0);
    p[5] = safeNumber(options.dx, 0);
    p[6] = safeNumber(options.dy, 1);
    p[7] = safeNumber(options.dz, 0);
    p[8] = safeNumber(options.speed, 1);
    p[9] = safeNumber(options.spread, 0.25);
    p[10] = safeNumber(options.lifetime, 0);
    p[11] = safeNumber(options.layer, 0) | 0;
    p[12] = safeNumber(options.stateId, -1) | 0;
    p[13] = safeNumber(options.seed, 1);
    p[14] = safeNumber(options.maxActive, 0);
    p[15] = 0;
  }
}

class SpatialHash {
  constructor(tableSize, cellSize, capacity, ArrayType) {
    let size = 16;

    while (size < tableSize) {
      size <<= 1;
    }

    this.ArrayType = ArrayType || Float32Array;
    this.tableSize = size;
    this.mask = size - 1;
    this.cellSize = cellSize > EPS ? cellSize : 1;
    this.heads = new Int32Array(size);
    this.heads.fill(-1);
    this.next = new Int32Array(Math.max(1, capacity | 0));
    this.next.fill(-1);
  }

  resize(capacity) {
    capacity = Math.max(1, capacity | 0);

    if (capacity <= this.next.length) {
      return;
    }

    const oldLength = this.next.length;
    const dst = new Int32Array(capacity);
    dst.set(this.next);
    dst.fill(-1, oldLength);
    this.next = dst;
  }

  hashCell(ix, iy, iz) {
    let h = Math.imul(ix | 0, 0x27d4eb2d);
    h ^= Math.imul(iy | 0, 0x165667b1);
    h ^= Math.imul(iz | 0, 0x9e3779b1);
    h ^= h >>> 15;
    h = Math.imul(h, 0x2545f491);
    h ^= h >>> 13;
    return h & this.mask;
  }

  build(pos, count, extFlags) {
    this.heads.fill(-1);

    const cs = this.cellSize;
    const next = this.next;
    const heads = this.heads;
    const mask = this.mask;

    if (next.length < count) {
      this.resize(count);
    }

    for (let i = 0; i < count; ++i) {
      if ((extFlags[i] & (EXT_FLAGS.ALIVE | EXT_FLAGS.COLLIDABLE)) === 0) {
        next[i] = -1;
        continue;
      }

      const o = i * 3;
      const ix = Math.floor(pos[o] / cs);
      const iy = Math.floor(pos[o + 1] / cs);
      const iz = Math.floor(pos[o + 2] / cs);

      let h = Math.imul(ix, 0x27d4eb2d);
      h ^= Math.imul(iy, 0x165667b1);
      h ^= Math.imul(iz, 0x9e3779b1);
      h ^= h >>> 15;
      h = Math.imul(h, 0x2545f491);
      h ^= h >>> 13;

      const cell = h & mask;
      next[i] = heads[cell];
      heads[cell] = i;
    }
  }
}

function randomUnitVector(rnd, out, off) {
  const u = rnd() * 2 - 1;
  const theta = rnd() * TAU;
  const r = Math.sqrt(Math.max(0, 1 - u * u));

  out[off] = r * Math.cos(theta);
  out[off + 1] = r * Math.sin(theta);
  out[off + 2] = u;
}

class MotionEngineExtended {
  constructor(options) {
    options = options || {};

    const budget = detectMobileBudget();
    const createCore =
      MotionCore.createMotionEngine ||
      function createFallbackCore(o) {
        const BaseEngine = MotionCore.MotionEngine || MotionCore.default;
        return new BaseEngine(o);
      };

    this.core = createCore(options);
    this.ArrayType = this.core.ArrayType || Float32Array;
    this.precision = this.core.precision || "fast";

    this.capacity = Math.max(64, safeNumber(this.core.capacity, 1024) | 0);
    this.count = 0;

    this.chunkSize = Math.max(1024, safeNumber(options.chunkSize, budget.chunkSize) | 0);
    this.budgetMs = Math.max(1, safeNumber(options.budgetMs, budget.budgetMs));
    this.simTime = 0;
    this.cursor = 0;
    this.constraintCursor = 0;
    this.emitterCursor = 0;

    this.noise3D = resolveNoise3D(options.noise3D);
    this.scratch = new ScratchPool(this.ArrayType);
    this.events = new RingEventBuffer(safeNumber(options.eventCapacity, budget.eventCapacity));

    this.fields = [];
    this.fieldFree = [];

    this.constraints = [];
    this.constraintFree = [];

    this.states = [];
    this.stateFree = [];

    this.emitters = [];
    this.emitterFree = [];

    this.layerCount = Math.max(1, safeNumber(options.layerCount, 16) | 0);
    this.layerEnabled = new Uint8Array(this.layerCount);
    this.layerInterval = new this.ArrayType(this.layerCount);
    this.layerAccum = new this.ArrayType(this.layerCount);
    this.layerPriority = new Int32Array(this.layerCount);
    this.layerReady = new Uint8Array(this.layerCount);

    this.layerEnabled.fill(1);

    for (let i = 0; i < this.layerCount; ++i) {
      this.layerPriority[i] = i;
    }

    this.extFlags = new Uint8Array(this.capacity);
    this.layer = new Int32Array(this.capacity);
    this.priority = new Int32Array(this.capacity);
    this.stateId = new Int32Array(this.capacity);
    this.stateTime = new this.ArrayType(this.capacity);
    this.stateBlend = new this.ArrayType(this.capacity);
    this.emitterId = new Int32Array(this.capacity);
    this.age = new this.ArrayType(this.capacity);
    this.speed = new this.ArrayType(this.capacity);
    this.energy = new this.ArrayType(this.capacity);
    this.noise = new this.ArrayType(this.capacity);
    this.stress = new this.ArrayType(this.capacity);
    this.radius = new this.ArrayType(this.capacity);
    this.lifetime = new this.ArrayType(this.capacity);
    this.forceAccum = new this.ArrayType(this.capacity * 3);

    this.stateId.fill(-1);
    this.emitterId.fill(-1);
    this.stateBlend.fill(1);

    this.autoCollision = !!options.autoCollision;
    this.collisionRadius = Math.max(0, safeNumber(options.collisionRadius, 0.5));
    this.maxAutoCollisionChecks = Math.max(1, safeNumber(options.maxAutoCollisionChecks, 16) | 0);
    this.emitterSpawnBudget = Math.max(0, safeNumber(options.emitterSpawnBudget, this.chunkSize) | 0);

    this.spatial = this.autoCollision
      ? new SpatialHash(
          safeNumber(options.spatialTableSize, budget.spatialTableSize),
          this.collisionRadius > EPS ? this.collisionRadius * 2 : 1,
          this.capacity,
          this.ArrayType
        )
      : null;

    this.onBeforeUpdate = typeof options.onBeforeUpdate === "function" ? options.onBeforeUpdate : null;
    this.onAfterUpdate = typeof options.onAfterUpdate === "function" ? options.onAfterUpdate : null;
    this.onEvent = typeof options.onEvent === "function" ? options.onEvent : null;
    this.context = options.context || null;
  }

  _isAlive(id) {
    return id >= 0 && id < this.core.count && (this.extFlags[id] & EXT_FLAGS.ALIVE) !== 0;
  }

  _isActive(id) {
    const f = this.extFlags[id];
    return (f & EXT_FLAGS.ALIVE) !== 0 && (f & EXT_FLAGS.ENABLED) !== 0 && (f & EXT_FLAGS.PAUSED) === 0;
  }

  _resetEntity(id) {
    this.extFlags[id] = EXT_FLAGS.ALIVE | EXT_FLAGS.ENABLED;
    this.layer[id] = 0;
    this.priority[id] = 0;
    this.stateId[id] = -1;
    this.stateTime[id] = 0;
    this.stateBlend[id] = 1;
    this.emitterId[id] = -1;
    this.age[id] = 0;
    this.speed[id] = 0;
    this.energy[id] = 0;
    this.noise[id] = 0;
    this.stress[id] = 0;
    this.radius[id] = 0;
    this.lifetime[id] = 0;

    const o = id * 3;
    this.forceAccum[o] = 0;
    this.forceAccum[o + 1] = 0;
    this.forceAccum[o + 2] = 0;
  }

  _resizeEntityArrays(newCapacity) {
    const oldCapacity = this.capacity;
    newCapacity = Math.max(newCapacity, oldCapacity + 1, oldCapacity << 1);

    this.extFlags = _resizeUint8(this.extFlags, newCapacity);
    this.layer = _resizeInt32(this.layer, newCapacity, 0, oldCapacity);
    this.priority = _resizeInt32(this.priority, newCapacity, 0, oldCapacity);
    this.stateId = _resizeInt32(this.stateId, newCapacity, -1, oldCapacity);
    this.emitterId = _resizeInt32(this.emitterId, newCapacity, -1, oldCapacity);

    this.stateTime = _resizeFloat(this.stateTime, newCapacity, this.ArrayType);
    this.stateBlend = _resizeFloat(this.stateBlend, newCapacity, this.ArrayType);
    this.age = _resizeFloat(this.age, newCapacity, this.ArrayType);
    this.speed = _resizeFloat(this.speed, newCapacity, this.ArrayType);
    this.energy = _resizeFloat(this.energy, newCapacity, this.ArrayType);
    this.noise = _resizeFloat(this.noise, newCapacity, this.ArrayType);
    this.stress = _resizeFloat(this.stress, newCapacity, this.ArrayType);
    this.radius = _resizeFloat(this.radius, newCapacity, this.ArrayType);
    this.lifetime = _resizeFloat(this.lifetime, newCapacity, this.ArrayType);
    this.forceAccum = _resizeFloat(this.forceAccum, newCapacity * 3, this.ArrayType);

    for (let i = oldCapacity; i < newCapacity; ++i) {
      this.stateBlend[i] = 1;
    }

    if (this.spatial) {
      this.spatial.resize(newCapacity);
    }

    this.capacity = newCapacity;
  }

  _ensureCapacity(needed) {
    needed = Math.max(1, safeNumber(needed, this.capacity) | 0);

    if (needed <= this.capacity) {
      return this;
    }

    if (this.core.reserve) {
      this.core.reserve(needed);
    }

    this._resizeEntityArrays(needed);
    return this;
  }

  _pushEvent(type, entity, a, b, c) {
    this.events.push(type, entity, a, b, c, this.simTime);

    if (this.onEvent) {
      this.onEvent(type, entity, a, b, c, this.simTime, this.context);
    }
  }

  create() {
    const id = this.core.create();
    this._ensureCapacity(this.core.count);
    this._resetEntity(id);
    this._pushEvent(EVENT_TYPE.CREATED, id, 0, 0, 0);
    return id;
  }

  destroy(id) {
    if (!this._isAlive(id)) {
      return false;
    }

    const ok = this.core.destroy ? this.core.destroy(id) : false;
    this.extFlags[id] = 0;
    this._pushEvent(EVENT_TYPE.DESTROYED, id, 0, 0, 0);
    return ok;
  }

  clear() {
    if (this.core.clear) {
      this.core.clear();
    }

    this.count = 0;
    this.cursor = 0;
    this.constraintCursor = 0;
    this.emitterCursor = 0;
    this.simTime = 0;

    this.extFlags.fill(0);
    this.layer.fill(0);
    this.priority.fill(0);
    this.stateId.fill(-1);
    this.stateTime.fill(0);
    this.stateBlend.fill(1);
    this.emitterId.fill(-1);
    this.age.fill(0);
    this.speed.fill(0);
    this.energy.fill(0);
    this.noise.fill(0);
    this.stress.fill(0);
    this.radius.fill(0);
    this.lifetime.fill(0);
    this.forceAccum.fill(0);

    this.events.clear();
    return this;
  }

  setEnabled(id, enabled) {
    if (!this._isAlive(id)) return this;

    if (enabled) {
      this.extFlags[id] |= EXT_FLAGS.ENABLED;
    } else {
      this.extFlags[id] &= ~EXT_FLAGS.ENABLED;
    }

    if (this.core.setEnabled) {
      this.core.setEnabled(id, enabled);
    }

    return this;
  }

  setPaused(id, paused) {
    if (!this._isAlive(id)) return this;

    if (paused) {
      this.extFlags[id] |= EXT_FLAGS.PAUSED;
    } else {
      this.extFlags[id] &= ~EXT_FLAGS.PAUSED;
    }

    if (this.core.setPaused) {
      this.core.setPaused(id, paused);
    }

    return this;
  }

  setLayer(id, layer) {
    if (!this._isAlive(id)) return this;

    layer = clamp(layer | 0, 0, this.layerCount - 1);
    this.layer[id] = layer;
    this._pushEvent(EVENT_TYPE.LAYER_SWITCH, id, layer, 0, 0);
    return this;
  }

  setPriority(id, priority) {
    if (!this._isAlive(id)) return this;

    this.priority[id] = priority | 0;
    return this;
  }

  setCollidable(id, collidable, radius) {
    if (!this._isAlive(id)) return this;

    if (collidable) {
      this.extFlags[id] |= EXT_FLAGS.COLLIDABLE;
    } else {
      this.extFlags[id] &= ~EXT_FLAGS.COLLIDABLE;
    }

    if (radius !== undefined) {
      this.radius[id] = Math.max(0, safeNumber(radius, 0));
    }

    return this;
  }

  setRadius(id, radius) {
    if (!this._isAlive(id)) return this;

    this.radius[id] = Math.max(0, safeNumber(radius, 0));
    return this;
  }

  setLifetime(id, lifetime) {
    if (!this._isAlive(id)) return this;

    this.lifetime[id] = Math.max(0, safeNumber(lifetime, 0));
    return this;
  }

  setPosition(id, x, y, z) {
    if (this.core.setPosition) {
      this.core.setPosition(id, x, y, z);
    }

    return this;
  }

  setVelocity(id, x, y, z) {
    if (this.core.setVelocity) {
      this.core.setVelocity(id, x, y, z);
    }

    return this;
  }

  setSpring(id, tx, ty, tz, stiffness, damping, mass) {
    if (this.core.setSpring) {
      this.core.setSpring(id, tx, ty, tz, stiffness, damping, mass);
    }

    return this;
  }

  setDamper(id, tx, ty, tz, damping) {
    if (this.core.setDamper) {
      this.core.setDamper(id, tx, ty, tz, damping);
    }

    return this;
  }

  setPath(id, pathId, time, speed) {
    if (this.core.setPath) {
      this.core.setPath(id, pathId, time, speed);
    }

    return this;
  }

  setOrbit(id, orbitId, time, timeScale, meanAnomalyOffset) {
    if (this.core.setOrbit) {
      this.core.setOrbit(id, orbitId, time, timeScale, meanAnomalyOffset);
    }

    return this;
  }

  setNoise(id, amplitude, frequency, damping, seed) {
    if (this.core.setNoise) {
      this.core.setNoise(id, amplitude, frequency, damping, seed);
    }

    return this;
  }

  setKeyframe(id, clipId, time, speed, loop) {
    if (this.core.setKeyframe) {
      this.core.setKeyframe(id, clipId, time, speed, loop);
    }

    return this;
  }

  setIK(id, ikId, tx, ty, tz) {
    if (this.core.setIK) {
      this.core.setIK(id, ikId, tx, ty, tz);
    }

    return this;
  }

  setManual(id) {
    if (this.core.setManual) {
      this.core.setManual(id);
    }

    return this;
  }

  addField(type, options) {
    const field = new ForceFieldResource(type, options, this.ArrayType);
    let id;

    if (this.fieldFree.length > 0) {
      id = this.fieldFree.pop();
      this.fields[id] = field;
    } else {
      id = this.fields.length;
      this.fields.push(field);
    }

    return id;
  }

  removeField(id) {
    if (id < 0 || id >= this.fields.length || !this.fields[id]) {
      return false;
    }

    this.fields[id].alive = false;
    this.fieldFree.push(id);
    return true;
  }

  addConstraint(type, a, b, options) {
    const constraint = new ConstraintResource(type, a, b, options, this.ArrayType);
    let id;

    if (this.constraintFree.length > 0) {
      id = this.constraintFree.pop();
      this.constraints[id] = constraint;
    } else {
      id = this.constraints.length;
      this.constraints.push(constraint);
    }

    return id;
  }

  removeConstraint(id) {
    if (id < 0 || id >= this.constraints.length || !this.constraints[id]) {
      return false;
    }

    this.constraints[id].alive = false;
    this.constraintFree.push(id);
    return true;
  }

  addState(type, options) {
    const state = new StateResource(type, options, this.ArrayType);
    let id;

    if (this.stateFree.length > 0) {
      id = this.stateFree.pop();
      this.states[id] = state;
    } else {
      id = this.states.length;
      this.states.push(state);
    }

    return id;
  }

  removeState(id) {
    if (id < 0 || id >= this.states.length || !this.states[id]) {
      return false;
    }

    this.states[id].alive = false;
    this.stateFree.push(id);
    return true;
  }

  addEmitter(options) {
    const emitter = new EmitterResource(options, this.ArrayType);
    let id;

    if (this.emitterFree.length > 0) {
      id = this.emitterFree.pop();
      this.emitters[id] = emitter;
    } else {
      id = this.emitters.length;
      this.emitters.push(emitter);
    }

    return id;
  }

  removeEmitter(id) {
    if (id < 0 || id >= this.emitters.length || !this.emitters[id]) {
      return false;
    }

    this.emitters[id].alive = false;
    this.emitterFree.push(id);
    return true;
  }

  triggerEmitterBurst(id, count) {
    if (id < 0 || id >= this.emitters.length || !this.emitters[id]) {
      return this;
    }

    this.emitters[id].burstRemaining += Math.max(0, count | 0);
    return this;
  }

  setState(id, stateId) {
    if (!this._isAlive(id)) return this;

    this.stateId[id] = stateId | 0;
    this.stateTime[id] = 0;
    this.stateBlend[id] = 0;

    if ((stateId | 0) >= 0) {
      this.extFlags[id] |= EXT_FLAGS.STATE_ACTIVE;
      this._applyState(id, stateId | 0);
      this._pushEvent(EVENT_TYPE.STATE_ENTER, id, stateId, 0, 0);
    } else {
      this.extFlags[id] &= ~EXT_FLAGS.STATE_ACTIVE;
      this._pushEvent(EVENT_TYPE.STATE_EXIT, id, -1, 0, 0);
    }

    return this;
  }

  _applyState(id, stateId) {
    const state = this.states[stateId];

    if (!state || !state.alive) {
      return;
    }

    const p = state.params;
    const type = state.type;

    if (type === CORE_MOTION_TYPE.MANUAL || type === CORE_MOTION_TYPE.NONE) {
      this.setManual(id);
    } else if (type === CORE_MOTION_TYPE.SPRING) {
      this.setSpring(id, p[0], p[1], p[2], p[3], p[4], p[5]);
    } else if (type === CORE_MOTION_TYPE.DAMPER) {
      this.setDamper(id, p[0], p[1], p[2], p[4]);
    } else if (type === CORE_MOTION_TYPE.PATH) {
      this.setPath(id, p[6], p[7], p[8]);
    } else if (type === CORE_MOTION_TYPE.ORBIT) {
      this.setOrbit(id, p[9], p[7], p[8], p[10]);
    } else if (type === CORE_MOTION_TYPE.NOISE) {
      this.setNoise(id, p[3], p[4], p[5], p[11]);
    } else if (type === CORE_MOTION_TYPE.KEYFRAME) {
      this.setKeyframe(id, p[10], p[7], p[8], state.loop);
    } else if (type === CORE_MOTION_TYPE.IK) {
      this.setIK(id, p[9], p[0], p[1], p[2]);
    }
  }

  _updateLayerClock(dt) {
    for (let l = 0; l < this.layerCount; ++l) {
      if (this.layerEnabled[l] === 0) {
        this.layerReady[l] = 0;
        continue;
      }

      const interval = this.layerInterval[l];

      if (interval <= EPS) {
        this.layerReady[l] = 1;
        continue;
      }

      this.layerAccum[l] += dt;

      if (this.layerAccum[l] >= interval) {
        this.layerAccum[l] -= interval;
        this.layerReady[l] = 1;
      } else {
        this.layerReady[l] = 0;
      }
    }
  }

  _updateStatesRange(start, end, dt) {
    const states = this.states;

    if (states.length === 0) {
      return;
    }

    for (let id = start; id < end; ++id) {
      if (!this._isActive(id)) {
        continue;
      }

      if (this.layerReady[this.layer[id]] === 0) {
        continue;
      }

      const sid = this.stateId[id];

      if (sid < 0) {
        continue;
      }

      const state = states[sid];

      if (!state || !state.alive) {
        this.stateId[id] = -1;
        this.extFlags[id] &= ~EXT_FLAGS.STATE_ACTIVE;
        continue;
      }

      this.stateTime[id] += dt * Math.max(0, state.params[8]);
      this.stateBlend[id] = clamp(this.stateBlend[id] + dt * 2, 0, 1);

      if (this.stateTime[id] >= state.duration) {
        const next = state.next;

        if (next >= 0 && this.states[next] && this.states[next].alive) {
          this._pushEvent(EVENT_TYPE.STATE_TRANSITION, id, sid, next, 0);
          this.stateId[id] = next;
          this.stateTime[id] = 0;
          this.stateBlend[id] = 0;
          this._applyState(id, next);
          this._pushEvent(EVENT_TYPE.STATE_ENTER, id, next, 0, 0);
        } else {
          this._pushEvent(EVENT_TYPE.STATE_EXIT, id, sid, 0, 0);
          this.stateId[id] = -1;
          this.extFlags[id] &= ~EXT_FLAGS.STATE_ACTIVE;
          this.setManual(id);
        }
      }
    }
  }

  _applyFieldsRange(start, end, dt) {
    const fields = this.fields;

    if (fields.length === 0) {
      return;
    }

    const pos = this.core.pos;
    const vel = this.core.vel;
    const force = this.forceAccum;
    const noise3D = this.noise3D;
    const time = this.simTime;

    for (let f = 0; f < fields.length; ++f) {
      const field = fields[f];

      if (!field || !field.alive) {
        continue;
      }

      const type = field.type;
      const p = field.params;

      const fx = p[0];
      const fy = p[1];
      const fz = p[2];

      const dx = p[3];
      const dy = p[4];
      const dz = p[5];

      const strength = p[6];
      const radius = p[7];
      const frequency = p[9];
      const amplitude = p[10];
      const damping = p[11];
      const exponent = Math.max(0.1, p[12]);
      const seed = p[13];
      const timeOffset = p[14];

      const radius2 = radius > EPS ? radius * radius : 0;

      for (let id = start; id < end; ++id) {
        if (!this._isActive(id)) {
          continue;
        }

        if (this.layerReady[this.layer[id]] === 0) {
          continue;
        }

        const o = id * 3;

        const px = pos[o];
        const py = pos[o + 1];
        const pz = pos[o + 2];

        const vx = vel[o];
        const vy = vel[o + 1];
        const vz = vel[o + 2];

        let ax = 0;
        let ay = 0;
        let az = 0;

        if (type === FORCE_TYPE.CUSTOM && field.custom) {
          field.custom(this, id, field, dt);
          continue;
        }

        const rx = fx - px;
        const ry = fy - py;
        const rz = fz - pz;

        const dist2 = rx * rx + ry * ry + rz * rz;
        let factor = 1;

        if (radius2 > 0) {
          if (dist2 > radius2) {
            continue;
          }

          const dist = Math.sqrt(dist2);
          const t = 1 - dist / radius;
          factor = t > 0 ? Math.pow(t, exponent) : 0;
        }

        if (type === FORCE_TYPE.UNIFORM || type === FORCE_TYPE.GRAVITY) {
          ax = dx * strength * factor;
          ay = dy * strength * factor;
          az = dz * strength * factor;
        } else if (type === FORCE_TYPE.DRAG) {
          const d = damping > 0 ? damping : 0.5;
          ax = -vx * d * strength * factor;
          ay = -vy * d * strength * factor;
          az = -vz * d * strength * factor;
        } else if (type === FORCE_TYPE.WIND) {
          const n = noise3D(px * frequency + seed + timeOffset, py * frequency + time * 0.11, pz * frequency - time * 0.07);
          ax = dx * strength * factor * (0.75 + 0.25 * n);
          ay = dy * strength * factor * (0.75 + 0.25 * n);
          az = dz * strength * factor * (0.75 + 0.25 * n);
        } else if (type === FORCE_TYPE.VORTEX) {
          const tx = dy * rz - dz * ry;
          const ty = dz * rx - dx * rz;
          const tz = dx * ry - dy * rx;
          const len = Math.sqrt(tx * tx + ty * ty + tz * tz);

          if (len > EPS) {
            const inv = strength * factor / len;
            ax = tx * inv;
            ay = ty * inv;
            az = tz * inv;
          }
        } else if (type === FORCE_TYPE.RADIAL_ATTRACT || type === FORCE_TYPE.RADIAL_REPEL) {
          const dist = Math.sqrt(dist2);

          if (dist > EPS) {
            const invDist = 1 / dist;
            const falloff = radius2 > 0 ? factor : 1 / Math.max(EPS, dist2);
            const sign = type === FORCE_TYPE.RADIAL_ATTRACT ? 1 : -1;

            ax = rx * invDist * strength * falloff * sign;
            ay = ry * invDist * strength * falloff * sign;
            az = rz * invDist * strength * falloff * sign;
          }
        } else if (type === FORCE_TYPE.TURBULENCE || type === FORCE_TYPE.NOISE_FIELD) {
          const s = seed * 0.0001;
          const nx = noise3D(px * frequency + time * 0.37 + s, py * frequency + time * 0.11, pz * frequency - time * 0.23);
          const ny = noise3D(py * frequency + time * 0.29 + s, pz * frequency + time * 0.17, px * frequency - time * 0.41);
          const nz = noise3D(pz * frequency + time * 0.23 + s, px * frequency + time * 0.31, py * frequency - time * 0.19);

          ax = nx * amplitude * factor;
          ay = ny * amplitude * factor;
          az = nz * amplitude * factor;
        } else if (type === FORCE_TYPE.SPRING_FIELD) {
          ax = rx * strength - vx * damping;
          ay = ry * strength - vy * damping;
          az = rz * strength - vz * damping;

          ax *= factor;
          ay *= factor;
          az *= factor;
        }

        force[o] += ax;
        force[o + 1] += ay;
        force[o + 2] += az;
      }
    }
  }

  _integrateForcesRange(start, end, dt) {
    const pos = this.core.pos;
    const vel = this.core.vel;
    const force = this.forceAccum;
    const noise3D = this.noise3D;

    for (let id = start; id < end; ++id) {
      if (!this._isActive(id)) {
        continue;
      }

      if (this.layerReady[this.layer[id]] === 0) {
        continue;
      }

      const o = id * 3;

      const fx = force[o];
      const fy = force[o + 1];
      const fz = force[o + 2];

      if (fx !== 0 || fy !== 0 || fz !== 0) {
        vel[o] += fx * dt;
        vel[o + 1] += fy * dt;
        vel[o + 2] += fz * dt;

        const fm = Math.sqrt(fx * fx + fy * fy + fz * fz);
        this.stress[id] = clamp(this.stress[id] * 0.94 + fm * dt * 0.1, 0, 1);

        force[o] = 0;
        force[o + 1] = 0;
        force[o + 2] = 0;
      } else {
        this.stress[id] *= 0.96;
      }

      this.age[id] += dt;

      const vx = vel[o];
      const vy = vel[o + 1];
      const vz = vel[o + 2];

      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      this.speed[id] = sp;
      this.energy[id] = 0.5 * sp * sp;

      const px = pos[o];
      const py = pos[o + 1];
      const pz = pos[o + 2];

      this.noise[id] = noise3D(px * 0.07 + this.age[id] * 0.13, py * 0.07 - this.age[id] * 0.09, pz * 0.07 + this.age[id] * 0.11);

      const life = this.lifetime[id];

      if (life > 0 && this.age[id] >= life) {
        this.destroy(id);
      }
    }
  }

  _processEntityRange(start, end, dt) {
    this._updateStatesRange(start, end, dt);
    this._applyFieldsRange(start, end, dt);
    this._integrateForcesRange(start, end, dt);
  }

  _solveConstraint(c) {
    if (!c || !c.alive) {
      return;
    }

    const type = c.type;
    const a = c.a;
    const b = c.b;
    const p = c.params;
    const pos = this.core.pos;
    const vel = this.core.vel;

    if (type === CONSTRAINT_TYPE.DISTANCE || type === CONSTRAINT_TYPE.LIMIT || type === CONSTRAINT_TYPE.COLLISION_SPHERE) {
      if (!this._isAlive(a) || !this._isAlive(b)) {
        return;
      }

      const ao = a * 3;
      const bo = b * 3;

      let dx = pos[bo] - pos[ao];
      let dy = pos[bo + 1] - pos[ao + 1];
      let dz = pos[bo + 2] - pos[ao + 2];

      let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (dist < EPS) {
        dx = 0;
        dy = 0;
        dz = 1;
        dist = 1;
      }

      let target = 0;
      let correction = 0;

      if (type === CONSTRAINT_TYPE.DISTANCE) {
        target = p[0];
        correction = (dist - target) / dist * p[2];
      } else if (type === CONSTRAINT_TYPE.LIMIT) {
        const min = p[0];
        const max = p[1];

        if (dist < min) {
          correction = (dist - min) / dist * p[2];
        } else if (max > 0 && dist > max) {
          correction = (dist - max) / dist * p[2];
        }
      } else if (type === CONSTRAINT_TYPE.COLLISION_SPHERE) {
        const ra = p[4] > 0 ? p[4] : this.radius[a];
        const rb = p[5] > 0 ? p[5] : this.radius[b];
        const minDist = ra + rb;

        if (dist < minDist) {
          correction = (dist - minDist) / dist * p[2];
          this._pushEvent(EVENT_TYPE.COLLISION, a, b, dist, minDist);
        }
      }

      if (correction !== 0) {
        const cx = dx * correction * 0.5;
        const cy = dy * correction * 0.5;
        const cz = dz * correction * 0.5;

        pos[ao] += cx;
        pos[ao + 1] += cy;
        pos[ao + 2] += cz;

        pos[bo] -= cx;
        pos[bo + 1] -= cy;
        pos[bo + 2] -= cz;

        if (p[3] > 0) {
          const damp = p[3] * 0.5;

          vel[ao] -= dx * damp;
          vel[ao + 1] -= dy * damp;
          vel[ao + 2] -= dz * damp;

          vel[bo] += dx * damp;
          vel[bo + 1] += dy * damp;
          vel[bo + 2] += dz * damp;
        }
      }
    } else if (type === CONSTRAINT_TYPE.PLANE) {
      if (!this._isAlive(a)) {
        return;
      }

      const ao = a * 3;
      const nx = p[6];
      const ny = p[7];
      const nz = p[8];
      const d = p[9];
      const r = p[4] > 0 ? p[4] : this.radius[a];

      const signed = pos[ao] * nx + pos[ao + 1] * ny + pos[ao + 2] * nz + d;

      if (signed < r) {
        const push = (r - signed) * p[2];
        pos[ao] += nx * push;
        pos[ao + 1] += ny * push;
        pos[ao + 2] += nz * push;

        const vn = vel[ao] * nx + vel[ao + 1] * ny + vel[ao + 2] * nz;

        if (vn < 0) {
          vel[ao] -= nx * vn;
          vel[ao + 1] -= ny * vn;
          vel[ao + 2] -= nz * vn;
        }
      }
    } else if (type === CONSTRAINT_TYPE.TARGET_LOCK) {
      if (!this._isAlive(a)) {
        return;
      }

      const ao = a * 3;
      const alpha = clamp(p[2] * 0.1, 0, 1);

      pos[ao] += (p[0] - pos[ao]) * alpha;
      pos[ao + 1] += (p[1] - pos[ao + 1]) * alpha;
      pos[ao + 2] += (p[2] - pos[ao + 2]) * alpha;
    } else if (type === CONSTRAINT_TYPE.VEL_ALIGN) {
      if (!this._isAlive(a)) {
        return;
      }

      const ao = a * 3;
      const len = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);

      if (len > EPS) {
        const inv = p[10] / len;
        const tx = p[0] * inv;
        const ty = p[1] * inv;
        const tz = p[2] * inv;
        const alpha = clamp(p[2 + 2] * 0.1, 0, 1);

        vel[ao] += (tx - vel[ao]) * alpha;
        vel[ao + 1] += (ty - vel[ao + 1]) * alpha;
        vel[ao + 2] += (tz - vel[ao + 2]) * alpha;
      }
    } else if (type === CONSTRAINT_TYPE.ORIENTATION) {
      if (!this._isAlive(a) || !this.core.quat || !this.core.setQuaternion) {
        return;
      }

      const ao = a * 3;
      const qo = a * 4;

      let fx = p[0] - this.core.pos[ao];
      let fy = p[1] - this.core.pos[ao + 1];
      let fz = p[2] - this.core.pos[ao + 2];

      const flen = Math.sqrt(fx * fx + fy * fy + fz * fz);

      if (flen > EPS) {
        fx /= flen;
        fy /= flen;
        fz /= flen;

        let rx = p[7] * fz - p[8] * fy;
        let ry = p[8] * fx - p[6] * fz;
        let rz = p[6] * fy - p[7] * fx;

        const rlen = Math.sqrt(rx * rx + ry * ry + rz * rz);

        if (rlen > EPS) {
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
          let x = 0;
          let y = 0;
          let z = 0;
          let w = 1;

          if (trace > 0) {
            const s = Math.sqrt(trace + 1) * 2;
            w = 0.25 * s;
            x = (m21 - m12) / s;
            y = (m02 - m20) / s;
            z = (m10 - m01) / s;
          } else if (m00 > m11 && m00 > m22) {
            const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
            w = (m21 - m12) / s;
            x = 0.25 * s;
            y = (m01 + m10) / s;
            z = (m02 + m20) / s;
          } else if (m11 > m22) {
            const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
            w = (m02 - m20) / s;
            x = (m01 + m10) / s;
            y = 0.25 * s;
            z = (m12 + m21) / s;
          } else {
            const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
            w = (m10 - m01) / s;
            x = (m02 + m20) / s;
            y = (m12 + m21) / s;
            z = 0.25 * s;
          }

          const alpha = clamp(p[2] * 0.1, 0, 1);

          this.core.quat[qo] += (x - this.core.quat[qo]) * alpha;
          this.core.quat[qo + 1] += (y - this.core.quat[qo + 1]) * alpha;
          this.core.quat[qo + 2] += (z - this.core.quat[qo + 2]) * alpha;
          this.core.quat[qo + 3] += (w - this.core.quat[qo + 3]) * alpha;

          if (MotionCore.quatNormalizeInto) {
            MotionCore.quatNormalizeInto(this.core.quat, qo);
          }
        }
      }
    }
  }

  _solveConstraintsChunked(budgetMs, startTime) {
    const list = this.constraints;
    const n = list.length;

    if (n === 0) {
      this.constraintCursor = 0;
      return true;
    }

    let i = this.constraintCursor;

    while (i < n) {
      const end = Math.min(i + this.chunkSize, n);

      for (let c = i; c < end; ++c) {
        const constraint = list[c];

        if (!constraint || !constraint.alive) {
          continue;
        }

        const iterations = constraint.iterations | 0;

        for (let it = 0; it < iterations; ++it) {
          this._solveConstraint(constraint);
        }
      }

      i = end;

      if (budgetMs > 0 && NOW() - startTime > budgetMs) {
        this.constraintCursor = i;
        return false;
      }
    }

    this.constraintCursor = 0;
    return true;
  }

  _buildSpatialHash() {
    if (!this.spatial) {
      return false;
    }

    this.spatial.build(this.core.pos, this.core.count, this.extFlags);
    return true;
  }

  _resolveAutoCollisionsChunked(budgetMs, startTime) {
    if (!this.autoCollision || !this.spatial) {
      return true;
    }

    if (!this._buildSpatialHash()) {
      return true;
    }

    const count = this.core.count;
    const pos = this.core.pos;
    const radius = this.radius;
    const extFlags = this.extFlags;
    const heads = this.spatial.heads;
    const next = this.spatial.next;
    const mask = this.spatial.mask;
    const cs = this.spatial.cellSize;
    const maxChecks = this.maxAutoCollisionChecks;

    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);

      for (let id = i; id < end; ++id) {
        if ((extFlags[id] & (EXT_FLAGS.ALIVE | EXT_FLAGS.COLLIDABLE)) === 0) {
          continue;
        }

        const o = id * 3;
        const ix = Math.floor(pos[o] / cs);
        const iy = Math.floor(pos[o + 1] / cs);
        const iz = Math.floor(pos[o + 2] / cs);

        let h = Math.imul(ix, 0x27d4eb2d);
        h ^= Math.imul(iy, 0x165667b1);
        h ^= Math.imul(iz, 0x9e3779b1);
        h ^= h >>> 15;
        h = Math.imul(h, 0x2545f491);
        h ^= h >>> 13;

        const cell = h & mask;
        let j = heads[cell];
        let checks = 0;

        while (j !== -1 && checks < maxChecks) {
          if (j > id && (extFlags[j] & (EXT_FLAGS.ALIVE | EXT_FLAGS.COLLIDABLE)) !== 0) {
            const jo = j * 3;

            const dx = pos[jo] - pos[o];
            const dy = pos[jo + 1] - pos[o + 1];
            const dz = pos[jo + 2] - pos[o + 2];

            const dist2 = dx * dx + dy * dy + dz * dz;
            const minDist = radius[id] + radius[j];

            if (dist2 < minDist * minDist && dist2 > EPS) {
              const dist = Math.sqrt(dist2);
              const overlap = (minDist - dist) * 0.5;
              const inv = overlap / dist;

              pos[o] -= dx * inv;
              pos[o + 1] -= dy * inv;
              pos[o + 2] -= dz * inv;

              pos[jo] += dx * inv;
              pos[jo + 1] += dy * inv;
              pos[jo + 2] += dz * inv;

              this._pushEvent(EVENT_TYPE.COLLISION, id, j, dist, minDist);
            }

            ++checks;
          }

          j = next[j];
        }
      }

      i = end;

      if (budgetMs > 0 && NOW() - startTime > budgetMs) {
        this.cursor = i;
        return false;
      }
    }

    return true;
  }

  _updateEmittersChunked(dt, budgetMs, startTime) {
    const list = this.emitters;
    const n = list.length;

    if (n === 0) {
      this.emitterCursor = 0;
      return true;
    }

    const scratch = this.scratch.acquire(3);
    let i = this.emitterCursor;

    while (i < n) {
      const end = Math.min(i + 64, n);

      for (let e = i; e < end; ++e) {
        const emitter = list[e];

        if (!emitter || !emitter.alive) {
          continue;
        }

        const p = emitter.params;
        const rate = p[0];
        const maxActive = p[14];

        emitter.accum += rate * dt;

        let spawns = 0;
        const spawnBudget = this.emitterSpawnBudget > 0 ? this.emitterSpawnBudget : this.chunkSize;

        while (spawns < spawnBudget && (emitter.burstRemaining > 0 || emitter.accum >= 1)) {
          if (maxActive > 0 && this.core.count >= maxActive) {
            break;
          }

          if (emitter.burstRemaining > 0) {
            --emitter.burstRemaining;
          } else {
            emitter.accum -= 1;
          }

          const id = this.create();

          this.setPosition(id, p[2], p[3], p[4]);

          randomUnitVector(emitter.random, scratch, 0);

          const vx = p[5] * p[8] + scratch[0] * p[9] * p[8];
          const vy = p[6] * p[8] + scratch[1] * p[9] * p[8];
          const vz = p[7] * p[8] + scratch[2] * p[9] * p[8];

          this.setVelocity(id, vx, vy, vz);
          this.setLayer(id, p[11]);
          this.setLifetime(id, p[10]);
          this.emitterId[id] = e;
          this.extFlags[id] |= EXT_FLAGS.EMITTER_OWNER;

          if (p[12] >= 0) {
            this.setState(id, p[12] | 0);
          }

          this._pushEvent(EVENT_TYPE.SPAWNED, id, e, p[12], p[10]);
          ++spawns;
        }
      }

      i = end;

      if (budgetMs > 0 && NOW() - startTime > budgetMs) {
        this.emitterCursor = i;
        this.scratch.release(scratch);
        return false;
      }
    }

    this.emitterCursor = 0;
    this.scratch.release(scratch);
    return true;
  }

  _updateExtensions(dt, budgetMs, startTime) {
    const count = this.core.count;

    if (count === 0) {
      this.cursor = 0;
      return true;
    }

    this._updateLayerClock(dt);

    let i = this.cursor;

    while (i < count) {
      const end = Math.min(i + this.chunkSize, count);
      this._processEntityRange(i, end, dt);
      i = end;

      if (budgetMs > 0 && NOW() - startTime > budgetMs) {
        this.cursor = i;
        return false;
      }
    }

    this.cursor = 0;

    if (!this._solveConstraintsChunked(budgetMs, startTime)) {
      return false;
    }

    if (!this._resolveAutoCollisionsChunked(budgetMs, startTime)) {
      return false;
    }

    if (!this._updateEmittersChunked(dt, budgetMs, startTime)) {
      return false;
    }

    return true;
  }

  update(dt, budgetMs) {
    dt = safeNumber(dt, 0);

    if (dt <= 0) {
      return true;
    }

    this._ensureCapacity(this.core.count);

    if (this.onBeforeUpdate) {
      this.onBeforeUpdate(this, dt, this.context);
    }

    const startTime = NOW();
    this.simTime += dt;

    let ok = true;

    if (this.core.update) {
      ok = this.core.update(dt, budgetMs === undefined ? this.budgetMs : budgetMs);
    }

    if (!ok) {
      if (this.onAfterUpdate) {
        this.onAfterUpdate(this, dt, false, this.context);
      }

      return false;
    }

    ok = this._updateExtensions(dt, budgetMs === undefined ? this.budgetMs : budgetMs, startTime);

    if (this.onAfterUpdate) {
      this.onAfterUpdate(this, dt, ok, this.context);
    }

    return ok;
  }

  async updateAsync(dt, budgetMs) {
    dt = safeNumber(dt, 0);

    if (dt <= 0) {
      return true;
    }

    this._ensureCapacity(this.core.count);

    if (this.onBeforeUpdate) {
      this.onBeforeUpdate(this, dt, this.context);
    }

    const startTime = NOW();
    this.simTime += dt;

    let ok = true;

    if (this.core.updateAsync) {
      ok = await this.core.updateAsync(dt, budgetMs === undefined ? this.budgetMs : budgetMs);
    } else if (this.core.update) {
      ok = this.core.update(dt, budgetMs === undefined ? this.budgetMs : budgetMs);
    }

    if (!ok) {
      if (this.onAfterUpdate) {
        this.onAfterUpdate(this, dt, false, this.context);
      }

      return false;
    }

    const count = this.core.count;
    const budget = budgetMs === undefined ? this.budgetMs : budgetMs;

    if (count > 0) {
      this._updateLayerClock(dt);

      let i = this.cursor;

      while (i < count) {
        const end = Math.min(i + this.chunkSize, count);
        this._processEntityRange(i, end, dt);
        i = end;

        if (budget > 0 && NOW() - startTime > budget) {
          this.cursor = i;
          await _yieldFrame();

          if (this.onAfterUpdate) {
            this.onAfterUpdate(this, dt, false, this.context);
          }

          return false;
        }
      }

      this.cursor = 0;
    }

    if (!this._solveConstraintsChunked(budget, startTime)) {
      await _yieldFrame();

      if (this.onAfterUpdate) {
        this.onAfterUpdate(this, dt, false, this.context);
      }

      return false;
    }

    if (!this._resolveAutoCollisionsChunked(budget, startTime)) {
      await _yieldFrame();

      if (this.onAfterUpdate) {
        this.onAfterUpdate(this, dt, false, this.context);
      }

      return false;
    }

    if (!this._updateEmittersChunked(dt, budget, startTime)) {
      await _yieldFrame();

      if (this.onAfterUpdate) {
        this.onAfterUpdate(this, dt, false, this.context);
      }

      return false;
    }

    if (this.onAfterUpdate) {
      this.onAfterUpdate(this, dt, true, this.context);
    }

    return true;
  }

  applyToObject3D(id, object) {
    if (this.core.applyToObject3D) {
      this.core.applyToObject3D(id, object);
    }

    return this;
  }

  writeInstanceMatrix(id, array, offset) {
    if (this.core.writeInstanceMatrix) {
      this.core.writeInstanceMatrix(id, array, offset);
    }

    return this;
  }

  writePositionAttribute(attribute, first, count) {
    if (this.core.writePositionAttribute) {
      this.core.writePositionAttribute(attribute, first, count);
    }

    return this;
  }

  writeQuaternionAttribute(attribute, first, count) {
    if (this.core.writeQuaternionAttribute) {
      this.core.writeQuaternionAttribute(attribute, first, count);
    }

    return this;
  }

  writeScaleAttribute(attribute, first, count) {
    if (this.core.writeScaleAttribute) {
      this.core.writeScaleAttribute(attribute, first, count);
    }

    return this;
  }

  writeMatrixAttribute(attribute, first, count) {
    if (this.core.writeMatrixAttribute) {
      this.core.writeMatrixAttribute(attribute, first, count);
    }

    return this;
  }

  _writeScalarAttribute(attribute, source, first, count) {
    if (!attribute || !attribute.array || !source) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 1;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined ? Math.min(attribute.count, this.core.count) : Math.min(start + count, this.core.count);

    for (let i = start; i < end; ++i) {
      array[i * itemSize] = source[i];
    }

    if (typeof attribute.addUpdateRange === "function") {
      attribute.addUpdateRange(start * itemSize, (end - start) * itemSize);
    }

    if (attribute.needsUpdate !== undefined) {
      attribute.needsUpdate = true;
    }

    return this;
  }

  writeSpeedAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.speed, first, count);
  }

  writeAgeAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.age, first, count);
  }

  writeEnergyAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.energy, first, count);
  }

  writeNoiseAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.noise, first, count);
  }

  writeStressAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.stress, first, count);
  }

  writeRadiusAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.radius, first, count);
  }

  writeLayerAttribute(attribute, first, count) {
    return this._writeScalarAttribute(attribute, this.layer, first, count);
  }

  writeStateAttribute(attribute, first, count) {
    if (!attribute || !attribute.array) {
      return this;
    }

    const array = attribute.array;
    const itemSize = attribute.itemSize || 2;
    const start = first === undefined ? 0 : first | 0;
    const end = count === undefined ? Math.min(attribute.count, this.core.count) : Math.min(start + count, this.core.count);

    for (let i = start; i < end; ++i) {
      const o = i * itemSize;
      array[o] = this.stateId[i];
      array[o + 1] = this.stateBlend[i];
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
    if (this.core.syncGeometry) {
      this.core.syncGeometry(geometry, options);
    }

    if (!geometry || !geometry.attributes) {
      return this;
    }

    options = options || {};

    const first = options.first === undefined ? 0 : options.first | 0;
    const count = options.count === undefined ? this.core.count : Math.min(options.count | 0, this.core.count);

    if (options.speed !== false && geometry.attributes.speed) {
      this.writeSpeedAttribute(geometry.attributes.speed, first, count);
    }

    if (options.age !== false && geometry.attributes.age) {
      this.writeAgeAttribute(geometry.attributes.age, first, count);
    }

    if (options.energy !== false && geometry.attributes.energy) {
      this.writeEnergyAttribute(geometry.attributes.energy, first, count);
    }

    if (options.noise !== false && geometry.attributes.noise) {
      this.writeNoiseAttribute(geometry.attributes.noise, first, count);
    }

    if (options.stress !== false && geometry.attributes.stress) {
      this.writeStressAttribute(geometry.attributes.stress, first, count);
    }

    if (options.radius !== false && geometry.attributes.radius) {
      this.writeRadiusAttribute(geometry.attributes.radius, first, count);
    }

    if (options.layer !== false && geometry.attributes.layer) {
      this.writeLayerAttribute(geometry.attributes.layer, first, count);
    }

    if (options.state !== false && geometry.attributes.state) {
      this.writeStateAttribute(geometry.attributes.state, first, count);
    }

    return this;
  }

  pollEvents(callback) {
    this.events.drain(callback);
    return this;
  }

  stats() {
    const coreStats = this.core.stats ? this.core.stats() : {};

    let alive = 0;
    let collidable = 0;
    let emitting = 0;
    let stateActive = 0;

    for (let i = 0; i < this.core.count; ++i) {
      const f = this.extFlags[i];

      if ((f & EXT_FLAGS.ALIVE) !== 0) {
        ++alive;

        if ((f & EXT_FLAGS.COLLIDABLE) !== 0) {
          ++collidable;
        }

        if ((f & EXT_FLAGS.EMITTER_OWNER) !== 0) {
          ++emitting;
        }

        if ((f & EXT_FLAGS.STATE_ACTIVE) !== 0) {
          ++stateActive;
        }
      }
    }

    let fieldsAlive = 0;
    for (let i = 0; i < this.fields.length; ++i) {
      if (this.fields[i] && this.fields[i].alive) ++fieldsAlive;
    }

    let constraintsAlive = 0;
    for (let i = 0; i < this.constraints.length; ++i) {
      if (this.constraints[i] && this.constraints[i].alive) ++constraintsAlive;
    }

    let statesAlive = 0;
    for (let i = 0; i < this.states.length; ++i) {
      if (this.states[i] && this.states[i].alive) ++statesAlive;
    }

    let emittersAlive = 0;
    for (let i = 0; i < this.emitters.length; ++i) {
      if (this.emitters[i] && this.emitters[i].alive) ++emittersAlive;
    }

    return {
      core: coreStats,
      capacity: this.capacity,
      alive: alive,
      collidable: collidable,
      emitting: emitting,
      stateActive: stateActive,
      fields: fieldsAlive,
      constraints: constraintsAlive,
      states: statesAlive,
      emitters: emittersAlive,
      events: this.events.size,
      simTime: this.simTime,
      cursor: this.cursor,
      constraintCursor: this.constraintCursor,
      emitterCursor: this.emitterCursor,
      autoCollision: this.autoCollision,
      precision: this.precision,
      chunkSize: this.chunkSize,
      budgetMs: this.budgetMs
    };
  }
}

function createMotionEngineExtended(options) {
  return new MotionEngineExtended(options);
}

export {
  MotionEngineExtended,
  createMotionEngineExtended,
  EXT_FLAGS,
  FORCE_TYPE,
  CONSTRAINT_TYPE,
  EVENT_TYPE,
  ForceFieldResource,
  ConstraintResource,
  StateResource,
  EmitterResource,
  SpatialHash,
  RingEventBuffer,
  ScratchPool
};

export default MotionEngineExtended;
