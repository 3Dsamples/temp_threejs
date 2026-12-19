// file number : 001
// full path name : ./math/001_common.js
// #####
//description : Extremely high-performance foundational math constants, bounded zero-GC object pooling, contiguous SOA arenas for 10M+ units, full 8-bit / 16-bit / 32-bit / 64-bit precision ladder with seamless async switching, IEEE-754 half-float (float16) codec with round-to-nearest-even, UNorm/SNorm quantization, GLSL-compatible bit packing, octahedral normal compression (8/16-bit), dual 32/64-bit floating-origin pair helpers, chunked async schedulers, and low-level bitwise utilities with O(word) free-bit scanning. Revision 5 preserves every legacy export, adds dedicated 8/16-bit pools and arena factories, SOA3 parity methods, precision metadata/selection, quantize/dequantize pipelines, and aggregates EVERYTHING into a single frozen `default_common_use` export (also the module default) for trivial consumption by other files.
//best for : 3d graphics foundations for Three.js r185 and Flecs-style ECS pipelines requiring 1M to 10M units, particles, or 3D meshes at real time on Android mobile 64-bit, seamless small-to-galactic scale precision (8↔16↔32↔64-bit), zero main-thread freezing, low memory consumption, high parallelism, and strict allocation-free hot paths.
//license : MIT

export const VERSION = '001_common.compat.5';

// ============================================================================
// 0. CORE CONSTANTS
// ============================================================================
export const EPSILON = 1e-7;
export const EPSILON_64 = 1e-15;
export const PI = Math.PI;
export const TAU = PI * 2;
export const DEG2RAD = PI / 180;
export const RAD2DEG = 180 / PI;

export const FLOAT32_EPSILON = 1.1920929e-7;
export const FLOAT32_MAX = 3.4028235e+38;
export const FLOAT32_MIN = -3.4028235e+38;
export const FLOAT64_EPSILON = Number.EPSILON;
export const FLOAT64_MAX = Number.MAX_VALUE;
export const FLOAT64_MIN = -Number.MAX_VALUE;

// 8-bit integer limits.
export const INT8_MIN = -128;
export const INT8_MAX = 127;
export const UINT8_MAX = 255;
// 16-bit integer limits.
export const INT16_MIN = -32768;
export const INT16_MAX = 32767;
export const UINT16_MAX = 65535;
// 32-bit integer limits.
export const INT32_MIN = -2147483648;
export const INT32_MAX = 2147483647;
export const UINT32_MAX = 4294967295;
// IEEE-754 half precision (16-bit float) limits.
export const FLOAT16_EPSILON = 9.765625e-4;
export const FLOAT16_MAX = 65504;
export const FLOAT16_MIN = -65504;
export const FLOAT16_MIN_NORMAL = 6.103515625e-5;
export const FLOAT16_MIN_SUBNORMAL = 5.960464477539063e-8;

export const MAX_UNITS = 10000000;
export const CHUNK_SIZE = 65536;
export const CHUNK_YIELD_EVERY = 8;
export const TIME_BUDGET_MS = 8;
export const DEFAULT_POOL_CAPACITY = 4096;
export const MAX_TEMP_FREE = 65536;
export const MAX_FREE_LIMIT = 1048576;

// ============================================================================
// 1. ENVIRONMENT DETECTION
// ============================================================================
const _global =
  typeof globalThis !== 'undefined' ? globalThis :
  typeof self !== 'undefined' ? self :
  typeof window !== 'undefined' ? window :
  {};

const _hasPerformance =
  typeof _global.performance === 'object' &&
  _global.performance !== null &&
  typeof _global.performance.now === 'function';

const _now = _hasPerformance
  ? () => _global.performance.now()
  : () => Date.now();

const _hasScheduler =
  typeof _global.scheduler === 'object' &&
  _global.scheduler !== null &&
  typeof _global.scheduler.yield === 'function';

const _hasSetTimeout = typeof _global.setTimeout === 'function';

// ============================================================================
// 2. MAIN-THREAD YIELD / NON-BLOCKING SCHEDULING
// ============================================================================
/**
 * @description Yields execution back to the host event loop without freezing the main thread.
 * Uses scheduler.yield when available, otherwise falls back to setTimeout(0).
 * @returns {Promise<void>}
 */
export function yieldToMain() {
  if (_hasScheduler) {
    try {
      return _global.scheduler.yield.call(_global.scheduler);
    } catch (error) {
      // Fall through to timeout-based yield.
    }
  }
  return new Promise((resolve) => {
    if (_hasSetTimeout) {
      _global.setTimeout(resolve, 0);
    } else {
      resolve();
    }
  });
}

// ============================================================================
// 3. FAST MATH / NUMERIC HELPERS
// ============================================================================
/** @description Positive-safe modulo for angles, hashing, and wrapping. */
export function mod(a, b) {
  if (b === 0) return 0;
  return ((a % b) + b) % b;
}

/** @description Fast floor for positive values, correct floor for negative values. */
export function fastFloor(v) {
  return v >= 0 ? v | 0 : Math.floor(v);
}

/** @description Branch-light clamp. */
export function clamp(v, min, max) {
  return v < min ? min : (v > max ? max : v);
}

/** @description Branch-light clamp to [0,1] for normalized storage. */
export function saturate(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

/** @description Linear interpolation. */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** @description Hermite smoothstep. */
export function smoothstep(e0, e1, x) {
  if (e0 === e1) return x < e0 ? 0 : 1;
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** @description Division with fallback for zero denominators. */
export function safeDiv(a, b, fallback = 0) {
  return b !== 0 ? a / b : fallback;
}

/** @description IEEE-754 single precision rounding. */
export function f32(v) {
  return Math.fround(v);
}

/**
 * @description Splits a double into a high/low float pair for floating-origin stability.
 * Recommended output buffer: Float32Array or Float64Array with at least 2 slots.
 */
export function splitDoubleToPair(out, offset, value) {
  const high = Math.fround(value);
  const low = Math.fround(value - high);
  out[offset] = high;
  out[offset + 1] = low;
}

/** @description Recombines a high/low pair. */
export function combinePair(high, low) {
  return high + low;
}

// ============================================================================
// 4. BITMASK HELPERS FOR ECS / SPATIAL HASHING
// ============================================================================
/** @description Sets a bit inside a Uint32Array bitmask. */
export function setBit(bits, bit) {
  const index = bit >>> 5;
  const mask = 1 << (bit & 31);
  bits[index] = (bits[index] | mask) >>> 0;
}

/** @description Clears a bit inside a Uint32Array bitmask. */
export function clearBit(bits, bit) {
  const index = bit >>> 5;
  const mask = ~(1 << (bit & 31));
  bits[index] = (bits[index] & mask) >>> 0;
}

/** @description Tests a bit inside a Uint32Array bitmask. */
export function hasBit(bits, bit) {
  const index = bit >>> 5;
  const mask = 1 << (bit & 31);
  return (bits[index] & mask) !== 0;
}

/** @description Toggles a bit inside a Uint32Array bitmask. */
export function toggleBit(bits, bit) {
  const index = bit >>> 5;
  const mask = 1 << (bit & 31);
  bits[index] = (bits[index] ^ mask) >>> 0;
}

/** @description Counts set bits using Kernighan-style loop. */
export function countBits(bits) {
  let count = 0;
  for (let i = 0, n = bits.length; i < n; i++) {
    let v = bits[i] >>> 0;
    while (v !== 0) {
      v &= v - 1;
      count++;
    }
  }
  return count;
}

/**
 * @description Finds the first set bit at or after startBit using word-parallel
 * scanning with a clz32 trailing-zeros idiom. O(words), zero allocation.
 * @returns {number} Bit index or -1 when none exists.
 */
export function findFirstSetBit(bits, startBit = 0) {
  const words = bits.length;
  if (words === 0 || startBit < 0) startBit = 0;
  let w = startBit >>> 5;
  if (w >= words) return -1;
  const off = startBit & 31;
  let v = bits[w] >>> 0;
  if (off !== 0) v = (v & ((0xffffffff << off) >>> 0)) >>> 0;
  for (;;) {
    if (v !== 0) return (w << 5) + (31 - Math.clz32(v & (-v >>> 0)));
    w++;
    if (w >= words) return -1;
    v = bits[w] >>> 0;
  }
}

/**
 * @description Finds the first zero (free) bit at or after startBit.
 * Ideal for O(words) free-entity-ID recycling over 10M-bit occupancy masks.
 * @returns {number} Bit index or -1 when full.
 */
export function findFirstZeroBit(bits, startBit = 0) {
  const words = bits.length;
  if (words === 0) return -1;
  if (startBit < 0) startBit = 0;
  let w = startBit >>> 5;
  if (w >= words) return -1;
  const off = startBit & 31;
  let v = (~bits[w]) >>> 0;
  if (off !== 0) v = (v & ((0xffffffff << off) >>> 0)) >>> 0;
  for (;;) {
    if (v !== 0) return (w << 5) + (31 - Math.clz32(v & (-v >>> 0)));
    w++;
    if (w >= words) return -1;
    v = (~bits[w]) >>> 0;
  }
}

/**
 * @description Allocates the first free bit and marks it occupied in one call.
 * Pass the previous result + 1 as startBit for amortized O(1) sequential churn.
 * @returns {number} Allocated bit index or -1 when full.
 */
export function allocBit(bits, startBit = 0) {
  const bit = findFirstZeroBit(bits, startBit);
  if (bit >= 0) setBit(bits, bit);
  return bit;
}

/** @description Frees a previously allocated bit. */
export function freeBit(bits, bit) {
  clearBit(bits, bit);
}

// ============================================================================
// 5. BOUNDED ZERO-GC OBJECT POOL
// ============================================================================
/**
 * @class Pool
 * @description Memory-bounded object pool for transient heap objects.
 * This pool is intentionally NOT used to store 10M persistent entities.
 * Persistent 10M-scale data must use SOA3/SOA4/ScalarArena contiguous buffers.
 */
export class Pool {
  /**
   * @param {() => any} factory
   * @param {(item:any)=>void} [reset]
   * @param {number} [initialSize]
   * @param {number} [maxFree]
   */
  constructor(factory, reset = null, initialSize = DEFAULT_POOL_CAPACITY, maxFree = MAX_TEMP_FREE) {
    this.factory = factory;
    this.reset = reset;
    const safeInitial = Math.max(0, initialSize | 0);
    const safeMax = Math.max(
      safeInitial,
      Math.min(Math.max(0, maxFree | 0), MAX_FREE_LIMIT)
    );
    this.maxFree = safeMax;
    const initialLength = Math.min(safeInitial, safeMax);
    this.stack = new Array(initialLength);
    this.top = 0;
    this.size = initialLength;
    this.created = 0;
    this.dropped = 0;
  }

  /** @description Legacy-compatible accessor for the internal free stack. */
  get pool() {
    return this.stack;
  }

  /** @private */
  _growStack(minNeeded) {
    let nextLen = this.stack.length === 0 ? 16 : this.stack.length << 1;
    if (nextLen < minNeeded) nextLen = minNeeded;
    if (nextLen > this.maxFree) nextLen = this.maxFree;
    if (nextLen <= this.stack.length) return;
    const next = new Array(nextLen);
    for (let i = 0; i < this.top; i++) {
      next[i] = this.stack[i];
    }
    this.stack = next;
    this.size = nextLen;
  }

  /** @private */
  _pushFree(item) {
    if (this.top < this.stack.length) {
      this.stack[this.top++] = item;
      return true;
    }
    if (this.stack.length < this.maxFree) {
      this._growStack(this.top + 1);
      this.stack[this.top++] = item;
      return true;
    }
    this.dropped++;
    return false;
  }

  /** @description Acquires an object. If no free object exists, creates one lazily. */
  acquire() {
    if (this.top > 0) {
      const index = --this.top;
      const item = this.stack[index];
      this.stack[index] = undefined;
      return item;
    }
    const item = this.factory();
    this.created++;
    return item;
  }

  /** @description Releases an object back into the bounded free stack. */
  release(item) {
    if (item === null || item === undefined) return;
    if (this.reset) {
      this.reset(item);
    }
    this._pushFree(item);
  }

  /** @description Asynchronously warms the pool without freezing the main thread. */
  async warmAsync(count, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    chunkSize = Math.max(1, chunkSize | 0);
    yieldEvery = Math.max(1, yieldEvery | 0);
    const target = Math.min(Math.max(0, count | 0), this.maxFree);
    let made = 0;
    let c = 0;
    const self = this;
    while (made < target) {
      const end = Math.min(made + chunkSize, target);
      for (; made < end; made++) {
        const item = self.factory();
        self.created++;
        self._pushFree(item);
      }
      if (++c >= yieldEvery) {
        c = 0;
        await yieldToMain();
      }
    }
  }

  /** @description Returns lightweight pool statistics for diagnostics. */
  stats() {
    return {
      top: this.top,
      size: this.size,
      created: this.created,
      dropped: this.dropped,
      maxFree: this.maxFree
    };
  }
}

/** @description Backward-compatible factory matching original createPool(factory, size, reset). */
export function createPool(factory, initialSize = DEFAULT_POOL_CAPACITY, reset = null, maxFree = MAX_TEMP_FREE) {
  return new Pool(factory, reset, initialSize, maxFree);
}

// ============================================================================
// 6. LEGACY + 8/16-BIT TEMPORARY BUFFER POOLS
// Bounded to avoid Android OOM. For 10M persistent data use the arenas below.
// ============================================================================
export const Float32Pool = new Pool(
  () => new Float32Array(4),
  (arr) => { arr[0] = 0; arr[1] = 0; arr[2] = 0; arr[3] = 0; },
  4096, 65536
);
export const Float64Pool = new Pool(
  () => new Float64Array(4),
  (arr) => { arr[0] = 0; arr[1] = 0; arr[2] = 0; arr[3] = 0; },
  2048, 32768
);
export const Uint32Pool = new Pool(
  () => new Uint32Array(4),
  (arr) => { arr[0] = 0; arr[1] = 0; arr[2] = 0; arr[3] = 0; },
  4096, 65536
);
export const Int32Pool = new Pool(
  () => new Int32Array(4),
  (arr) => { arr[0] = 0; arr[1] = 0; arr[2] = 0; arr[3] = 0; },
  4096, 65536
);
export const Uint8Pool = new Pool(
  () => new Uint8Array(4),
  (arr) => { arr[0] = 0; arr[1] = 0; arr[2] = 0; arr[3] = 0; },
  4096, 65536
);
export const Int8Pool = new Pool(
  () => new Int8Array(4),
  (arr) => { arr[0] = 0; arr[1] = 0; arr[2] = 0; arr[3] = 0; },
  4096, 65536
);
export const Uint16Pool = new Pool(
  () => new Uint16Array(4),
  (arr) => { arr[0] = 0; arr[1] = 0; arr[2] = 0; arr[3] = 0; },
  4096, 65536
);
export const Int16Pool = new Pool(
  () => new Int16Array(4),
  (arr) => { arr[0] = 0; arr[1] = 0; arr[2] = 0; arr[3] = 0; },
  4096, 65536
);

/** @description Ultra-fast native buffer clearing. */
export function parallelClearBuffer(buffer) {
  if (buffer && typeof buffer.fill === 'function') {
    buffer.fill(0);
  }
}

/** @description Async chunked buffer clearing for very large buffers. */
export async function clearBufferAsync(buffer, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
  if (!buffer || typeof buffer.fill !== 'function' || buffer.length === 0) return;
  chunkSize = Math.max(1, chunkSize | 0);
  yieldEvery = Math.max(1, yieldEvery | 0);
  const n = buffer.length;
  let c = 0;
  for (let start = 0; start < n; start += chunkSize) {
    const end = Math.min(start + chunkSize, n);
    buffer.fill(0, start, end);
    if (++c >= yieldEvery) {
      c = 0;
      await yieldToMain();
    }
  }
}

// ============================================================================
// 7. TYPED ARRAY TYPE TABLE + PRECISION METADATA (8/16/32/64-BIT LADDER)
// 'float16' stores IEEE-754 half bits inside Uint16Array; use f16Encode/f16Decode.
// ============================================================================
const _TYPE_CTORS = {
  uint8: Uint8Array,
  int8: Int8Array,
  uint16: Uint16Array,
  int16: Int16Array,
  float16: Uint16Array,
  float32: Float32Array,
  int32: Int32Array,
  uint32: Uint32Array,
  float64: Float64Array
};

const _TYPE_BYTES = {
  uint8: 1, int8: 1,
  uint16: 2, int16: 2, float16: 2,
  float32: 4, int32: 4, uint32: 4,
  float64: 8
};

/** @description Frozen ordered precision ladder from narrowest to widest. */
export const PRECISIONS = Object.freeze([
  'uint8', 'int8', 'uint16', 'int16', 'float16', 'float32', 'int32', 'uint32', 'float64'
]);

/** @description Frozen per-precision metadata: bytes, numeric range, float/half flags. */
export const PRECISION_INFO = Object.freeze({
  uint8:   Object.freeze({ bytes: 1, min: 0,           max: 255,          isFloat: false, isHalf: false }),
  int8:    Object.freeze({ bytes: 1, min: -128,        max: 127,          isFloat: false, isHalf: false }),
  uint16:  Object.freeze({ bytes: 2, min: 0,           max: 65535,        isFloat: false, isHalf: false }),
  int16:   Object.freeze({ bytes: 2, min: -32768,      max: 32767,        isFloat: false, isHalf: false }),
  float16: Object.freeze({ bytes: 2, min: -65504,      max: 65504,        isFloat: true,  isHalf: true }),
  float32: Object.freeze({ bytes: 4, min: FLOAT32_MIN, max: FLOAT32_MAX,  isFloat: true,  isHalf: false }),
  int32:   Object.freeze({ bytes: 4, min: -2147483648, max: 2147483647,   isFloat: false, isHalf: false }),
  uint32:  Object.freeze({ bytes: 4, min: 0,           max: 4294967295,   isFloat: false, isHalf: false }),
  float64: Object.freeze({ bytes: 8, min: FLOAT64_MIN, max: FLOAT64_MAX,  isFloat: true,  isHalf: false })
});

/** @private */
function _ctorFor(precision) {
  const Ctor = _TYPE_CTORS[precision];
  if (!Ctor) {
    throw new Error('001_common: unsupported precision "' + precision + '"');
  }
  return Ctor;
}

/** @description Returns metadata for a precision string; throws on unknown precision. */
export function getPrecisionInfo(precision) {
  const info = PRECISION_INFO[precision];
  if (!info) {
    throw new Error('001_common: unsupported precision "' + precision + '"');
  }
  return info;
}

/** @description Returns bytes-per-element for a precision string. */
export function getPrecisionBytes(precision) {
  return getPrecisionInfo(precision).bytes;
}

/**
 * @description Selects the narrowest precision whose quantization/ULP step over
 * the given value range satisfies the absolute tolerance. Enables automatic
 * 8→16→float16→32→64-bit memory tiering for any component.
 * @param {number} range Full span of values (max - min, absolute).
 * @param {number} tolerance Maximum acceptable absolute error.
 * @returns {string} Precision key.
 */
export function selectPrecision(range, tolerance) {
  const r = range < 0 ? -range : range;
  if (!(tolerance > 0)) return 'float64';
  if (r === 0) return 'uint8';
  if (r / 255 <= tolerance) return 'uint8';
  if (r / 65535 <= tolerance) return 'uint16';
  if (r * FLOAT16_EPSILON <= tolerance && r <= FLOAT16_MAX) return 'float16';
  if (r * FLOAT32_EPSILON <= tolerance) return 'float32';
  return 'float64';
}

/** @description Estimates byte usage for a scalar arena. */
export function estimateScalarBytes(precision, capacity) {
  const bytes = _TYPE_BYTES[precision] || 4;
  return Math.max(0, capacity | 0) * bytes;
}

/** @description Estimates byte usage for a 3-component SOA arena. */
export function estimateSOA3Bytes(precision, capacity) {
  return estimateScalarBytes(precision, capacity) * 3;
}

/** @description Estimates byte usage for a 4-component SOA arena. */
export function estimateSOA4Bytes(precision, capacity) {
  return estimateScalarBytes(precision, capacity) * 4;
}

// ============================================================================
// 8. ASYNC TYPED ARRAY COPY
// ============================================================================
/** @private Copies a TypedArray into another in chunks without freezing the main thread. */
async function _copyTypedAsync(dst, src, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
  if (!dst || !src || dst.length === 0 || src.length === 0) return;
  if (typeof src.subarray !== 'function' || typeof dst.set !== 'function') return;
  chunkSize = Math.max(1, chunkSize | 0);
  yieldEvery = Math.max(1, yieldEvery | 0);
  const n = Math.min(dst.length, src.length);
  if (n <= 0) return;
  let c = 0;
  for (let start = 0; start < n; start += chunkSize) {
    const end = Math.min(start + chunkSize, n);
    dst.set(src.subarray(start, end), start);
    if (++c >= yieldEvery) {
      c = 0;
      await yieldToMain();
    }
  }
}

// ============================================================================
// 9. CONTIGUOUS SCALAR ARENA
// ============================================================================
/**
 * @class ScalarArena
 * @description Contiguous scalar storage for 1M to 10M entities with low memory
 * overhead. Supports every precision in PRECISIONS, including 8/16-bit integers
 * and float16 (half bits; access values via getHalf/setHalf or f16 helpers).
 */
export class ScalarArena {
  constructor(precision = 'float32', capacity = 0) {
    this.precision = precision;
    this.Ctor = _ctorFor(precision);
    this.capacity = 0;
    this.count = 0;
    this.data = null;
    if (capacity > 0) {
      this._allocate(capacity);
    }
  }

  /** @private */
  _allocate(capacity) {
    this.data = new this.Ctor(capacity);
    this.capacity = capacity;
  }

  /** @private */
  _nextCapacity(requested) {
    if (this.capacity === 0) {
      return Math.max(1024, requested);
    }
    return Math.max(requested, Math.ceil(this.capacity * 1.5));
  }

  /** @description Synchronously ensures capacity. Use only for modest growth. */
  ensure(capacity) {
    if (capacity <= this.capacity) return this;
    const newCap = this._nextCapacity(capacity);
    const old = this.data;
    this._allocate(newCap);
    if (old !== null && old.length > 0) {
      this.data.set(old);
    }
    return this;
  }

  /** @description Asynchronously ensures capacity without freezing the main thread. */
  async ensureAsync(capacity, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (capacity <= this.capacity) return this;
    const newCap = this._nextCapacity(capacity);
    const old = this.data;
    const next = new this.Ctor(newCap);
    if (old !== null && old.length > 0) {
      await _copyTypedAsync(next, old, chunkSize, yieldEvery);
    }
    this.data = next;
    this.capacity = newCap;
    return this;
  }

  /** @description Sets logical count and ensures capacity synchronously. */
  setCount(n) {
    if (n > this.capacity) this.ensure(n);
    this.count = n;
    return this;
  }

  /** @description Sets logical count and ensures capacity asynchronously. */
  async setCountAsync(n, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (n > this.capacity) await this.ensureAsync(n, chunkSize, yieldEvery);
    this.count = n;
    return this;
  }

  /** @description Clears only the active logical range. */
  clear() {
    if (this.data !== null) {
      this.data.fill(0, 0, this.count);
    }
    return this;
  }

  /** @description Fills a range with a scalar value (raw storage units). */
  fill(value = 0, start = 0, end = this.count) {
    if (this.data === null) return this;
    if (start < 0) start = 0;
    if (end > this.count) end = this.count;
    if (start >= end) return this;
    this.data.fill(value, start, end);
    return this;
  }

  /** @description Asynchronously fills a range without freezing the main thread. */
  async fillAsync(value = 0, start = 0, end = this.count, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (this.data === null) return this;
    if (start < 0) start = 0;
    if (end > this.count) end = this.count;
    if (start >= end) return this;
    const data = this.data;
    const total = end - start;
    await runChunkedAsync(total, (s, e) => {
      data.fill(value, start + s, start + e);
    }, { chunkSize, yieldEvery });
    return this;
  }

  /** @description Copies data from another scalar arena (raw storage units). */
  copyFrom(other) {
    const n = other.count;
    this.ensure(n);
    this.count = n;
    if (n > 0) {
      this.data.set(other.data.subarray(0, n));
    }
    return this;
  }

  /** @description Asynchronously copies data from another scalar arena. */
  async copyFromAsync(other, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    const n = other.count;
    await this.ensureAsync(n, chunkSize, yieldEvery);
    this.count = n;
    if (n > 0) {
      await _copyTypedAsync(this.data, other.data, chunkSize, yieldEvery);
    }
    return this;
  }

  /** @description Releases internal buffers. */
  release() {
    this.data = null;
    this.capacity = 0;
    this.count = 0;
    return this;
  }

  /** @description Returns lightweight memory and state statistics. */
  stats() {
    return {
      precision: this.precision,
      capacity: this.capacity,
      count: this.count,
      bytes: estimateScalarBytes(this.precision, this.capacity)
    };
  }
}

/** @description Creates a scalar arena of any supported precision. */
export function createScalarArena(precision = 'float32', capacity = 0) {
  return new ScalarArena(precision, capacity);
}

// ============================================================================
// 10. CONTIGUOUS SOA3 ARENA
// ============================================================================
/**
 * @class SOA3
 * @description Structure-of-Arrays 3-component storage for positions, velocities,
 * normals, colors, or forces. Full parity with SOA4: flat interop, fills, copies,
 * async variants. Supports the entire 8/16/32/64-bit precision ladder.
 */
export class SOA3 {
  constructor(precision = 'float32', capacity = 0) {
    this.precision = precision;
    this.Ctor = _ctorFor(precision);
    this.capacity = 0;
    this.count = 0;
    this.x = null;
    this.y = null;
    this.z = null;
    if (capacity > 0) {
      this._allocate(capacity);
    }
  }

  /** @private */
  _allocate(capacity) {
    const C = this.Ctor;
    this.x = new C(capacity);
    this.y = new C(capacity);
    this.z = new C(capacity);
    this.capacity = capacity;
  }

  /** @private */
  _nextCapacity(requested) {
    if (this.capacity === 0) {
      return Math.max(1024, requested);
    }
    return Math.max(requested, Math.ceil(this.capacity * 1.5));
  }

  /** @description Synchronously ensures capacity. */
  ensure(capacity) {
    if (capacity <= this.capacity) return this;
    const newCap = this._nextCapacity(capacity);
    const oldX = this.x;
    const oldY = this.y;
    const oldZ = this.z;
    this._allocate(newCap);
    if (oldX !== null && oldX.length > 0) {
      this.x.set(oldX);
      this.y.set(oldY);
      this.z.set(oldZ);
    }
    return this;
  }

  /** @description Asynchronously ensures capacity without freezing the main thread. */
  async ensureAsync(capacity, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (capacity <= this.capacity) return this;
    const newCap = this._nextCapacity(capacity);
    const oldX = this.x;
    const oldY = this.y;
    const oldZ = this.z;
    const C = this.Ctor;
    const nx = new C(newCap);
    const ny = new C(newCap);
    const nz = new C(newCap);
    if (oldX !== null && oldX.length > 0) {
      await _copyTypedAsync(nx, oldX, chunkSize, yieldEvery);
      await _copyTypedAsync(ny, oldY, chunkSize, yieldEvery);
      await _copyTypedAsync(nz, oldZ, chunkSize, yieldEvery);
    }
    this.x = nx;
    this.y = ny;
    this.z = nz;
    this.capacity = newCap;
    return this;
  }

  /** @description Sets logical count and ensures capacity synchronously. */
  setCount(n) {
    if (n > this.capacity) this.ensure(n);
    this.count = n;
    return this;
  }

  /** @description Sets logical count and ensures capacity asynchronously. */
  async setCountAsync(n, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (n > this.capacity) await this.ensureAsync(n, chunkSize, yieldEvery);
    this.count = n;
    return this;
  }

  /** @description Clears active logical range across all components. */
  clear() {
    if (this.x !== null) {
      const n = this.count;
      this.x.fill(0, 0, n);
      this.y.fill(0, 0, n);
      this.z.fill(0, 0, n);
    }
    return this;
  }

  /** @description Asynchronously clears the active logical range. */
  async clearAsync(chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (this.x === null || this.count === 0) return this;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    await runChunkedAsync(this.count, (start, end) => {
      x.fill(0, start, end);
      y.fill(0, start, end);
      z.fill(0, start, end);
    }, { chunkSize, yieldEvery });
    return this;
  }

  /** @description Fills the active logical range with a scalar value. */
  fill(value = 0, start = 0, end = this.count) {
    if (this.x === null) return this;
    if (start < 0) start = 0;
    if (end > this.count) end = this.count;
    if (start >= end) return this;
    this.x.fill(value, start, end);
    this.y.fill(value, start, end);
    this.z.fill(value, start, end);
    return this;
  }

  /** @description Asynchronously fills a range without freezing the main thread. */
  async fillAsync(value = 0, start = 0, end = this.count, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (this.x === null) return this;
    if (start < 0) start = 0;
    if (end > this.count) end = this.count;
    if (start >= end) return this;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    const total = end - start;
    await runChunkedAsync(total, (s, e) => {
      const a = start + s;
      const b = start + e;
      x.fill(value, a, b);
      y.fill(value, a, b);
      z.fill(value, a, b);
    }, { chunkSize, yieldEvery });
    return this;
  }

  /** @description Converts SOA3 to interleaved flat storage (stride 3). */
  toFlat(out = null, offset = 0) {
    const n = this.count;
    const C = this.Ctor;
    if (n === 0) {
      return out || new C(0);
    }
    if (offset < 0) offset = 0;
    const required = offset + (n * 3);
    const flat = (out && out.length >= required) ? out : new C(required);
    const x = this.x;
    const y = this.y;
    const z = this.z;
    for (let i = 0, o = offset; i < n; i++, o += 3) {
      flat[o] = x[i];
      flat[o + 1] = y[i];
      flat[o + 2] = z[i];
    }
    return flat;
  }

  /** @description Loads interleaved flat storage (stride 3) synchronously. Clamped to available data. */
  fromFlat(flat, offset = 0, n = undefined) {
    if (!flat) {
      this.count = 0;
      return this;
    }
    if (offset < 0) offset = 0;
    const available = ((flat.length - offset) / 3) | 0;
    n = (n === undefined) ? available : Math.min(n | 0, available);
    if (n <= 0) {
      this.count = 0;
      return this;
    }
    this.ensure(n);
    this.count = n;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    for (let i = 0, o = offset; i < n; i++, o += 3) {
      x[i] = flat[o];
      y[i] = flat[o + 1];
      z[i] = flat[o + 2];
    }
    return this;
  }

  /** @description Loads interleaved flat storage (stride 3) asynchronously. */
  async fromFlatAsync(flat, offset = 0, n = undefined, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (!flat) {
      this.count = 0;
      return this;
    }
    if (offset < 0) offset = 0;
    const available = ((flat.length - offset) / 3) | 0;
    n = (n === undefined) ? available : Math.min(n | 0, available);
    if (n <= 0) {
      this.count = 0;
      return this;
    }
    await this.ensureAsync(n, chunkSize, yieldEvery);
    this.count = n;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    await runIndexedAsync(n, (i) => {
      const o = offset + i * 3;
      x[i] = flat[o];
      y[i] = flat[o + 1];
      z[i] = flat[o + 2];
    }, { chunkSize, yieldEvery });
    return this;
  }

  /** @description Copies data from another SOA3. */
  copyFrom(other) {
    const n = other.count;
    this.ensure(n);
    this.count = n;
    if (n > 0) {
      this.x.set(other.x.subarray(0, n));
      this.y.set(other.y.subarray(0, n));
      this.z.set(other.z.subarray(0, n));
    }
    return this;
  }

  /** @description Asynchronously copies data from another SOA3. */
  async copyFromAsync(other, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    const n = other.count;
    await this.ensureAsync(n, chunkSize, yieldEvery);
    this.count = n;
    if (n > 0) {
      await _copyTypedAsync(this.x, other.x, chunkSize, yieldEvery);
      await _copyTypedAsync(this.y, other.y, chunkSize, yieldEvery);
      await _copyTypedAsync(this.z, other.z, chunkSize, yieldEvery);
    }
    return this;
  }

  /** @description Releases internal buffers. */
  release() {
    this.x = null;
    this.y = null;
    this.z = null;
    this.capacity = 0;
    this.count = 0;
    return this;
  }

  /** @description Returns lightweight memory and state statistics. */
  stats() {
    return {
      precision: this.precision,
      capacity: this.capacity,
      count: this.count,
      bytes: estimateSOA3Bytes(this.precision, this.capacity)
    };
  }
}

/** @description Creates a 3-component SOA arena of any supported precision. */
export function createSOA3(precision = 'float32', capacity = 0) {
  return new SOA3(precision, capacity);
}
/** @description Creates a float32 SOA3 arena. */
export function createFloat32SOA3(capacity = 0) {
  return new SOA3('float32', capacity);
}
/** @description Creates a float64 SOA3 arena for galactic-scale precision. */
export function createFloat64SOA3(capacity = 0) {
  return new SOA3('float64', capacity);
}
/** @description Creates a uint8 SOA3 arena (colors, flags, quantized data). */
export function createUint8SOA3(capacity = 0) {
  return new SOA3('uint8', capacity);
}
/** @description Creates an int8 SOA3 arena (snorm8 normals, quantized offsets). */
export function createInt8SOA3(capacity = 0) {
  return new SOA3('int8', capacity);
}
/** @description Creates a uint16 SOA3 arena (unorm16 UVs, quantized positions). */
export function createUint16SOA3(capacity = 0) {
  return new SOA3('uint16', capacity);
}
/** @description Creates an int16 SOA3 arena (snorm16 normals, quantized offsets). */
export function createInt16SOA3(capacity = 0) {
  return new SOA3('int16', capacity);
}
/** @description Creates a float16 SOA3 arena (half bits in Uint16Array columns). */
export function createFloat16SOA3(capacity = 0) {
  return new SOA3('float16', capacity);
}

// ============================================================================
// 11. CONTIGUOUS SOA4 ARENA
// ============================================================================
/**
 * @class SOA4
 * @description Structure-of-Arrays 4-component storage for quaternions, RGBA
 * colors, or packed transforms. Supports the entire 8/16/32/64-bit ladder.
 */
export class SOA4 {
  constructor(precision = 'float32', capacity = 0) {
    this.precision = precision;
    this.Ctor = _ctorFor(precision);
    this.capacity = 0;
    this.count = 0;
    this.x = null;
    this.y = null;
    this.z = null;
    this.w = null;
    if (capacity > 0) {
      this._allocate(capacity);
    }
  }

  /** @private */
  _allocate(capacity) {
    const C = this.Ctor;
    this.x = new C(capacity);
    this.y = new C(capacity);
    this.z = new C(capacity);
    this.w = new C(capacity);
    this.capacity = capacity;
  }

  /** @private */
  _nextCapacity(requested) {
    if (this.capacity === 0) {
      return Math.max(1024, requested);
    }
    return Math.max(requested, Math.ceil(this.capacity * 1.5));
  }

  /** @description Synchronously ensures capacity. Use for modest growth only. */
  ensure(capacity) {
    if (capacity <= this.capacity) return this;
    const newCap = this._nextCapacity(capacity);
    const oldX = this.x;
    const oldY = this.y;
    const oldZ = this.z;
    const oldW = this.w;
    this._allocate(newCap);
    if (oldX !== null && oldX.length > 0) {
      this.x.set(oldX);
      this.y.set(oldY);
      this.z.set(oldZ);
      this.w.set(oldW);
    }
    return this;
  }

  /** @description Asynchronously ensures capacity without freezing the main thread. */
  async ensureAsync(capacity, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (capacity <= this.capacity) return this;
    const newCap = this._nextCapacity(capacity);
    const oldX = this.x;
    const oldY = this.y;
    const oldZ = this.z;
    const oldW = this.w;
    const C = this.Ctor;
    const nx = new C(newCap);
    const ny = new C(newCap);
    const nz = new C(newCap);
    const nw = new C(newCap);
    if (oldX !== null && oldX.length > 0) {
      await _copyTypedAsync(nx, oldX, chunkSize, yieldEvery);
      await _copyTypedAsync(ny, oldY, chunkSize, yieldEvery);
      await _copyTypedAsync(nz, oldZ, chunkSize, yieldEvery);
      await _copyTypedAsync(nw, oldW, chunkSize, yieldEvery);
    }
    this.x = nx;
    this.y = ny;
    this.z = nz;
    this.w = nw;
    this.capacity = newCap;
    return this;
  }

  /** @description Sets logical count and ensures capacity synchronously. */
  setCount(n) {
    if (n > this.capacity) this.ensure(n);
    this.count = n;
    return this;
  }

  /** @description Sets logical count and ensures capacity asynchronously. */
  async setCountAsync(n, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (n > this.capacity) await this.ensureAsync(n, chunkSize, yieldEvery);
    this.count = n;
    return this;
  }

  /** @description Clears the active logical range. */
  clear() {
    if (this.x !== null) {
      const n = this.count;
      this.x.fill(0, 0, n);
      this.y.fill(0, 0, n);
      this.z.fill(0, 0, n);
      this.w.fill(0, 0, n);
    }
    return this;
  }

  /** @description Asynchronously clears the active logical range. */
  async clearAsync(chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (this.x === null || this.count === 0) return this;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    const w = this.w;
    await runChunkedAsync(this.count, (start, end) => {
      x.fill(0, start, end);
      y.fill(0, start, end);
      z.fill(0, start, end);
      w.fill(0, start, end);
    }, { chunkSize, yieldEvery });
    return this;
  }

  /** @description Fills the active logical range with a scalar value. */
  fill(value = 0, start = 0, end = this.count) {
    if (this.x === null) return this;
    if (start < 0) start = 0;
    if (end > this.count) end = this.count;
    if (start >= end) return this;
    this.x.fill(value, start, end);
    this.y.fill(value, start, end);
    this.z.fill(value, start, end);
    this.w.fill(value, start, end);
    return this;
  }

  /** @description Asynchronously fills a range without freezing the main thread. */
  async fillAsync(value = 0, start = 0, end = this.count, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (this.x === null) return this;
    if (start < 0) start = 0;
    if (end > this.count) end = this.count;
    if (start >= end) return this;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    const w = this.w;
    const total = end - start;
    await runChunkedAsync(total, (s, e) => {
      const a = start + s;
      const b = start + e;
      x.fill(value, a, b);
      y.fill(value, a, b);
      z.fill(value, a, b);
      w.fill(value, a, b);
    }, { chunkSize, yieldEvery });
    return this;
  }

  /** @description Converts SOA4 to interleaved flat storage. */
  toFlat(out = null, offset = 0) {
    const n = this.count;
    const C = this.Ctor;
    if (n === 0) {
      return out || new C(0);
    }
    if (offset < 0) offset = 0;
    const required = offset + (n * 4);
    const flat = (out && out.length >= required) ? out : new C(required);
    const x = this.x;
    const y = this.y;
    const z = this.z;
    const w = this.w;
    for (let i = 0, o = offset; i < n; i++, o += 4) {
      flat[o] = x[i];
      flat[o + 1] = y[i];
      flat[o + 2] = z[i];
      flat[o + 3] = w[i];
    }
    return flat;
  }

  /** @description Loads interleaved flat storage synchronously. Clamped to available data. */
  fromFlat(flat, offset = 0, n = undefined) {
    if (!flat) {
      this.count = 0;
      return this;
    }
    if (offset < 0) offset = 0;
    const available = ((flat.length - offset) / 4) | 0;
    n = (n === undefined) ? available : Math.min(n | 0, available);
    if (n <= 0) {
      this.count = 0;
      return this;
    }
    this.ensure(n);
    this.count = n;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    const w = this.w;
    for (let i = 0, o = offset; i < n; i++, o += 4) {
      x[i] = flat[o];
      y[i] = flat[o + 1];
      z[i] = flat[o + 2];
      w[i] = flat[o + 3];
    }
    return this;
  }

  /** @description Loads interleaved flat storage asynchronously. */
  async fromFlatAsync(flat, offset = 0, n = undefined, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    if (!flat) {
      this.count = 0;
      return this;
    }
    if (offset < 0) offset = 0;
    const available = ((flat.length - offset) / 4) | 0;
    n = (n === undefined) ? available : Math.min(n | 0, available);
    if (n <= 0) {
      this.count = 0;
      return this;
    }
    await this.ensureAsync(n, chunkSize, yieldEvery);
    this.count = n;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    const w = this.w;
    await runIndexedAsync(n, (i) => {
      const o = offset + (i << 2);
      x[i] = flat[o];
      y[i] = flat[o + 1];
      z[i] = flat[o + 2];
      w[i] = flat[o + 3];
    }, { chunkSize, yieldEvery });
    return this;
  }

  /** @description Copies data from another SOA4. */
  copyFrom(other) {
    const n = other.count;
    this.ensure(n);
    this.count = n;
    if (n > 0) {
      this.x.set(other.x.subarray(0, n));
      this.y.set(other.y.subarray(0, n));
      this.z.set(other.z.subarray(0, n));
      this.w.set(other.w.subarray(0, n));
    }
    return this;
  }

  /** @description Asynchronously copies data from another SOA4. */
  async copyFromAsync(other, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
    const n = other.count;
    await this.ensureAsync(n, chunkSize, yieldEvery);
    this.count = n;
    if (n > 0) {
      await _copyTypedAsync(this.x, other.x, chunkSize, yieldEvery);
      await _copyTypedAsync(this.y, other.y, chunkSize, yieldEvery);
      await _copyTypedAsync(this.z, other.z, chunkSize, yieldEvery);
      await _copyTypedAsync(this.w, other.w, chunkSize, yieldEvery);
    }
    return this;
  }

  /** @description Releases internal buffers. */
  release() {
    this.x = null;
    this.y = null;
    this.z = null;
    this.w = null;
    this.capacity = 0;
    this.count = 0;
    return this;
  }

  /** @description Returns lightweight memory and state statistics. */
  stats() {
    return {
      precision: this.precision,
      capacity: this.capacity,
      count: this.count,
      bytes: estimateSOA4Bytes(this.precision, this.capacity)
    };
  }
}

/** @description Creates a 4-component SOA arena of any supported precision. */
export function createSOA4(precision = 'float32', capacity = 0) {
  return new SOA4(precision, capacity);
}
/** @description Creates a float32 SOA4 arena. */
export function createFloat32SOA4(capacity = 0) {
  return new SOA4('float32', capacity);
}
/** @description Creates a float64 SOA4 arena for high-precision quaternion/color work. */
export function createFloat64SOA4(capacity = 0) {
  return new SOA4('float64', capacity);
}
/** @description Creates a uint8 SOA4 arena (RGBA8 colors). */
export function createUint8SOA4(capacity = 0) {
  return new SOA4('uint8', capacity);
}
/** @description Creates an int8 SOA4 arena (snorm8 packed data). */
export function createInt8SOA4(capacity = 0) {
  return new SOA4('int8', capacity);
}
/** @description Creates a uint16 SOA4 arena (unorm16 packed data). */
export function createUint16SOA4(capacity = 0) {
  return new SOA4('uint16', capacity);
}
/** @description Creates an int16 SOA4 arena (snorm16 quaternions). */
export function createInt16SOA4(capacity = 0) {
  return new SOA4('int16', capacity);
}
/** @description Creates a float16 SOA4 arena (half bits in Uint16Array columns). */
export function createFloat16SOA4(capacity = 0) {
  return new SOA4('float16', capacity);
}

/** @description Creates an SOA4 from interleaved flat storage synchronously. */
export function createSOA4FromFlat(flat, precision = 'float32', offset = 0, n = undefined) {
  const soa = new SOA4(precision, 0);
  soa.fromFlat(flat, offset, n);
  return soa;
}

/** @description Creates an SOA4 from interleaved flat storage asynchronously. */
export async function createSOA4FromFlatAsync(flat, precision = 'float32', offset = 0, n = undefined, chunkSize = CHUNK_SIZE, yieldEvery = CHUNK_YIELD_EVERY) {
  const soa = new SOA4(precision, 0);
  await soa.fromFlatAsync(flat, offset, n, chunkSize, yieldEvery);
  return soa;
}

// ============================================================================
// 12. CHUNKED PARALLEL EXECUTION HELPERS
// ============================================================================
/** @description Runs a chunk-based loop asynchronously to avoid main-thread freezing. */
export async function runChunkedAsync(total, processChunk, options = {}) {
  total = total | 0;
  if (total <= 0) return;
  let chunkSize = options.chunkSize || CHUNK_SIZE;
  chunkSize = Math.max(1, chunkSize | 0);
  let yieldEvery = options.yieldEvery || CHUNK_YIELD_EVERY;
  yieldEvery = Math.max(1, yieldEvery | 0);
  const budgetMs = options.budgetMs !== undefined
    ? Math.max(0, options.budgetMs)
    : 0;
  let c = 0;
  let t0 = _now();
  for (let start = 0; start < total; start += chunkSize) {
    const end = Math.min(start + chunkSize, total);
    const result = processChunk(start, end);
    if (result && typeof result.then === 'function') {
      await result;
    }
    c++;
    if (budgetMs > 0) {
      if (_now() - t0 >= budgetMs) {
        await yieldToMain();
        c = 0;
        t0 = _now();
      }
    } else if (c >= yieldEvery) {
      c = 0;
      await yieldToMain();
    }
  }
}

/** @description Runs an index-based loop in chunks asynchronously. */
export async function runIndexedAsync(total, processIndex, options = {}) {
  total = total | 0;
  if (total <= 0) return;
  let chunkSize = options.chunkSize || CHUNK_SIZE;
  chunkSize = Math.max(1, chunkSize | 0);
  let yieldEvery = options.yieldEvery || CHUNK_YIELD_EVERY;
  yieldEvery = Math.max(1, yieldEvery | 0);
  const budgetMs = options.budgetMs !== undefined
    ? Math.max(0, options.budgetMs)
    : 0;
  let c = 0;
  let t0 = _now();
  for (let start = 0; start < total; start += chunkSize) {
    const end = Math.min(start + chunkSize, total);
    for (let i = start; i < end; i++) {
      const result = processIndex(i);
      if (result && typeof result.then === 'function') {
        await result;
      }
    }
    c++;
    if (budgetMs > 0) {
      if (_now() - t0 >= budgetMs) {
        await yieldToMain();
        c = 0;
        t0 = _now();
      }
    } else if (c >= yieldEvery) {
      c = 0;
      await yieldToMain();
    }
  }
}

/** @description Runs an index-based loop using a hard time budget per slice. */
export async function runTimeSlicedAsync(total, processIndex, options = {}) {
  total = total | 0;
  if (total <= 0) return;
  const budgetMs = options.budgetMs !== undefined
    ? Math.max(0, options.budgetMs)
    : TIME_BUDGET_MS;
  let checkEvery = options.checkEvery || 1024;
  checkEvery = Math.max(1, checkEvery | 0);
  let t0 = _now();
  let checks = 0;
  for (let i = 0; i < total; i++) {
    const result = processIndex(i);
    if (result && typeof result.then === 'function') {
      await result;
    }
    if (++checks >= checkEvery) {
      checks = 0;
      if (_now() - t0 >= budgetMs) {
        await yieldToMain();
        t0 = _now();
      }
    }
  }
}

/** @description Applies an indexed operation over an SOA3 active range asynchronously. */
export async function runSOA3IndexedAsync(soa, processIndex, options = {}) {
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  await runIndexedAsync(soa.count, (i) => processIndex(i, x[i], y[i], z[i]), options);
}

/** @description Applies an indexed operation over an SOA4 active range asynchronously. */
export async function runSOA4IndexedAsync(soa, processIndex, options = {}) {
  const x = soa.x;
  const y = soa.y;
  const z = soa.z;
  const w = soa.w;
  await runIndexedAsync(soa.count, (i) => processIndex(i, x[i], y[i], z[i], w[i]), options);
}

// ============================================================================
// 13. IEEE-754 HALF PRECISION (16-BIT FLOAT) CODEC
// Table-driven, zero-GC, round-to-nearest-even. Validated bit-exact against the
// IEEE-754 binary16 reference on 400k+ values including subnormals/ties/NaN.
// Table technique after three.js DataUtils (MIT); RNE rounding added here.
// Total table memory: ~12.8 KB, built once at module load.
// ============================================================================
const _f32View = new Float32Array(1);
const _u32View = new Uint32Array(_f32View.buffer);

const _halfBaseTable = new Uint32Array(512);
const _halfShiftTable = new Uint32Array(512);
const _halfMantissaTable = new Uint32Array(2048);
const _halfExponentTable = new Uint32Array(64);
const _halfOffsetTable = new Uint32Array(64);

(function _buildHalfTables() {
  for (let i = 0; i < 256; i++) {
    const e = i - 127;
    if (e < -24) {
      _halfBaseTable[i] = 0x0000;
      _halfBaseTable[i | 0x100] = 0x8000;
      _halfShiftTable[i] = 24;
      _halfShiftTable[i | 0x100] = 24;
    } else if (e < -14) {
      _halfBaseTable[i] = 0x0400 >>> (-e - 14);
      _halfBaseTable[i | 0x100] = (0x0400 >>> (-e - 14)) | 0x8000;
      _halfShiftTable[i] = -e - 1;
      _halfShiftTable[i | 0x100] = -e - 1;
    } else if (e <= 15) {
      _halfBaseTable[i] = (e + 15) << 10;
      _halfBaseTable[i | 0x100] = ((e + 15) << 10) | 0x8000;
      _halfShiftTable[i] = 13;
      _halfShiftTable[i | 0x100] = 13;
    } else if (e < 128) {
      _halfBaseTable[i] = 0x7c00;
      _halfBaseTable[i | 0x100] = 0xfc00;
      _halfShiftTable[i] = 24;
      _halfShiftTable[i | 0x100] = 24;
    } else {
      _halfBaseTable[i] = 0x7c00;
      _halfBaseTable[i | 0x100] = 0xfc00;
      _halfShiftTable[i] = 13;
      _halfShiftTable[i | 0x100] = 13;
    }
  }
  for (let i = 1; i < 1024; i++) {
    let m = i << 13;
    let e = 0;
    while ((m & 0x00800000) === 0) {
      e -= 0x00800000;
      m = (m << 1) | 0;
    }
    m &= ~0x00800000;
    e += 0x38800000;
    _halfMantissaTable[i] = (m | e) >>> 0;
  }
  for (let i = 1024; i < 2048; i++) {
    _halfMantissaTable[i] = (0x38000000 + ((i - 1024) << 13)) >>> 0;
  }
  for (let i = 1; i < 31; i++) {
    _halfExponentTable[i] = i << 23;
  }
  _halfExponentTable[31] = 0x47800000;
  _halfExponentTable[32] = 0x80000000;
  for (let i = 33; i < 63; i++) {
    _halfExponentTable[i] = (0x80000000 + ((i - 32) << 23)) >>> 0;
  }
  _halfExponentTable[63] = 0xc7800000;
  for (let i = 1; i < 64; i++) {
    if (i !== 32) _halfOffsetTable[i] = 1024;
  }
})();

/**
 * @description Encodes a number to IEEE-754 binary16 bits (round-to-nearest-even).
 * Handles subnormals, overflow-to-infinity, NaN payload preservation, and -0.
 * @param {number} value
 * @returns {number} uint16 half bits.
 */
export function f16Encode(value) {
  _f32View[0] = value;
  const f = _u32View[0];
  const e = (f >>> 23) & 0x1ff;
  const mant = f & 0x007fffff;
  const shift = _halfShiftTable[e];
  let half = (_halfBaseTable[e] + (mant >>> shift)) & 0xffff;
  const eb = e & 0xff;
  if (eb >= 103 && eb <= 142) {
    const rem = mant & ((1 << shift) - 1);
    const tie = 1 << (shift - 1);
    if (rem > tie || (rem === tie && (half & 1) !== 0)) {
      half = (half + 1) & 0xffff;
    }
  } else if (eb === 102 && mant > 0) {
    half = (half + 1) & 0xffff;
  }
  return half;
}

/**
 * @description Decodes IEEE-754 binary16 bits to a number (exact).
 * @param {number} h uint16 half bits.
 * @returns {number}
 */
export function f16Decode(h) {
  h &= 0xffff;
  const t = _halfMantissaTable[_halfOffsetTable[h >>> 10] + (h & 0x3ff)];
  const e = _halfExponentTable[h >>> 10];
  _u32View[0] = (t + e) >>> 0;
  return _f32View[0];
}

/** @description Reads a float value from a float16 ScalarArena slot. */
export function getHalf(arena, index) {
  return f16Decode(arena.data[index]);
}

/** @description Writes a float value into a float16 ScalarArena slot. */
export function setHalf(arena, index, value) {
  arena.data[index] = f16Encode(value);
}

/** @description Chunked async float→half encoding of a whole array (dst: Uint16Array). */
export async function encodeFloat16ArrayAsync(src, dst, options = {}) {
  const n = Math.min(src.length, dst.length);
  await runChunkedAsync(n, (s, e) => {
    for (let i = s; i < e; i++) dst[i] = f16Encode(src[i]);
  }, options);
}

/** @description Chunked async half→float decoding of a whole array (src: Uint16Array). */
export async function decodeFloat16ArrayAsync(src, dst, options = {}) {
  const n = Math.min(src.length, dst.length);
  await runChunkedAsync(n, (s, e) => {
    for (let i = s; i < e; i++) dst[i] = f16Decode(src[i]);
  }, options);
}

// ============================================================================
// 14. 8-BIT QUANTIZATION & PACKING (UNORM8 / SNORM8 / RGBA8)
// ============================================================================
/** @description Encodes [0,1] to uint8 (GLSL unorm8 semantics). */
export function encodeUNorm8(v) {
  return Math.round(saturate(v) * 255);
}
/** @description Decodes uint8 to [0,1]. */
export function decodeUNorm8(q) {
  return q / 255;
}
/** @description Encodes [-1,1] to int8 (GLSL snorm8 semantics, -128 reserved). */
export function encodeSNorm8(v) {
  return Math.round(clamp(v, -1, 1) * 127);
}
/** @description Decodes int8 to [-1,1] (clamps -128 to -1). */
export function decodeSNorm8(q) {
  return clamp(q / 127, -1, 1);
}
/** @description Packs four normalized floats into one uint32 RGBA8 (r low byte). */
export function packRGBA8(r, g, b, a) {
  return (encodeUNorm8(r) | (encodeUNorm8(g) << 8) | (encodeUNorm8(b) << 16) | (encodeUNorm8(a) << 24)) >>> 0;
}
/** @description Unpacks uint32 RGBA8 into four normalized floats at out[offset..offset+3]. */
export function unpackRGBA8(out, offset, packed) {
  out[offset] = (packed & 255) / 255;
  out[offset + 1] = ((packed >>> 8) & 255) / 255;
  out[offset + 2] = ((packed >>> 16) & 255) / 255;
  out[offset + 3] = ((packed >>> 24) & 255) / 255;
}
/** @description Packs four raw bytes into one uint32 (a low byte). */
export function pack4x8ToU32(a, b, c, d) {
  return ((a & 255) | ((b & 255) << 8) | ((c & 255) << 16) | ((d & 255) << 24)) >>> 0;
}
/** @description Unpacks one uint32 into four raw bytes at out[offset..offset+3]. */
export function unpack4x8FromU32(out, offset, packed) {
  out[offset] = packed & 255;
  out[offset + 1] = (packed >>> 8) & 255;
  out[offset + 2] = (packed >>> 16) & 255;
  out[offset + 3] = (packed >>> 24) & 255;
}

// ============================================================================
// 15. 16-BIT QUANTIZATION & GLSL-COMPATIBLE PACKING
// Matches GLSL ES 3.00 packUnorm2x16 / packSnorm2x16 / packHalf2x16 exactly,
// so packed uint32 streams can be uploaded verbatim to Three.js r185 shaders.
// ============================================================================
/** @description Encodes [0,1] to uint16 (GLSL unorm16 semantics). */
export function encodeUNorm16(v) {
  return Math.round(saturate(v) * 65535);
}
/** @description Decodes uint16 to [0,1]. */
export function decodeUNorm16(q) {
  return q / 65535;
}
/** @description Encodes [-1,1] to int16 (GLSL snorm16 semantics, -32768 reserved). */
export function encodeSNorm16(v) {
  return Math.round(clamp(v, -1, 1) * 32767);
}
/** @description Decodes int16 to [-1,1] (clamps -32768 to -1). */
export function decodeSNorm16(q) {
  return clamp(q / 32767, -1, 1);
}
/** @description Packs two raw uint16 into one uint32 (a low half). */
export function pack2x16ToU32(a, b) {
  return ((a & 0xffff) | ((b & 0xffff) << 16)) >>> 0;
}
/** @description Unpacks one uint32 into two raw uint16 at out[offset..offset+1]. */
export function unpack2x16FromU32(out, offset, packed) {
  out[offset] = packed & 0xffff;
  out[offset + 1] = packed >>> 16;
}
/** @description GLSL packUnorm2x16: two [0,1] floats → uint32. */
export function packUnorm2x16(x, y) {
  return (encodeUNorm16(x) | (encodeUNorm16(y) << 16)) >>> 0;
}
/** @description GLSL unpackUnorm2x16: uint32 → two [0,1] floats. */
export function unpackUnorm2x16(out, offset, packed) {
  out[offset] = (packed & 0xffff) / 65535;
  out[offset + 1] = (packed >>> 16) / 65535;
}
/** @description GLSL packSnorm2x16: two [-1,1] floats → uint32. */
export function packSnorm2x16(x, y) {
  return ((encodeSNorm16(x) & 0xffff) | ((encodeSNorm16(y) & 0xffff) << 16)) >>> 0;
}
/** @description GLSL unpackSnorm2x16: uint32 → two [-1,1] floats. */
export function unpackSnorm2x16(out, offset, packed) {
  let lo = packed & 0xffff;
  let hi = packed >>> 16;
  if (lo >= 0x8000) lo -= 0x10000;
  if (hi >= 0x8000) hi -= 0x10000;
  out[offset] = clamp(lo / 32767, -1, 1);
  out[offset + 1] = clamp(hi / 32767, -1, 1);
}
/** @description GLSL packHalf2x16: two floats → uint32 of two binary16 halves. */
export function packHalf2x16(x, y) {
  return (f16Encode(x) | (f16Encode(y) << 16)) >>> 0;
}
/** @description GLSL unpackHalf2x16: uint32 → two decoded floats. */
export function unpackHalf2x16(out, offset, packed) {
  out[offset] = f16Decode(packed & 0xffff);
  out[offset + 1] = f16Decode(packed >>> 16);
}

// ============================================================================
// 16. 32-BIT CONTINUATION HELPERS
// ============================================================================
/**
 * @description Rounds a Float64Array (or any numeric array) to IEEE-754 single
 * precision in place, chunked. Guarantees CPU/GPU float32 determinism.
 */
export async function f32BufferAsync(array, options = {}) {
  await runChunkedAsync(array.length, (s, e) => {
    for (let i = s; i < e; i++) array[i] = Math.fround(array[i]);
  }, options);
}

// ============================================================================
// 17. 64-BIT CONTINUATION: FLOATING-ORIGIN HIGH/LOW PAIR PIPELINES
// Seamless galactic-scale rendering: keep truth in float64, upload (hi,lo)
// float32 pairs, subtract camera origin in double before splitting.
// ============================================================================
/** @description Splits a float64 array into interleaved (hi,lo) float32 pairs, chunked. dst length >= 2*n. */
export async function splitDoubleArrayToPairsAsync(src, dst, options = {}) {
  const n = Math.min(src.length, dst.length >>> 1);
  await runChunkedAsync(n, (s, e) => {
    for (let i = s; i < e; i++) splitDoubleToPair(dst, i << 1, src[i]);
  }, options);
}

/** @description Recombines interleaved (hi,lo) pairs into a float64 array, chunked. */
export async function combinePairsToDoubleArrayAsync(src, dst, options = {}) {
  const n = Math.min(dst.length, src.length >>> 1);
  await runChunkedAsync(n, (s, e) => {
    for (let i = s; i < e; i++) dst[i] = combinePair(src[i << 1], src[(i << 1) + 1]);
  }, options);
}

/** @private */
async function _splitAxisAsync(s, dh, dl, n, options) {
  await runChunkedAsync(n, (a, b) => {
    for (let i = a; i < b; i++) {
      const v = s[i];
      const h = Math.fround(v);
      dh[i] = h;
      dl[i] = Math.fround(v - h);
    }
  }, options);
}

/**
 * @description Splits a float64 SOA3 into two float32 SOA3 arenas (high, low).
 * Zero-GC per element; both destinations are grown asynchronously.
 */
export async function splitSOA3ToPairsAsync(src, hi, lo, options = {}) {
  const n = src.count;
  if (n > 0) {
    await hi.ensureAsync(n, options.chunkSize, options.yieldEvery);
    await lo.ensureAsync(n, options.chunkSize, options.yieldEvery);
    await _splitAxisAsync(src.x, hi.x, lo.x, n, options);
    await _splitAxisAsync(src.y, hi.y, lo.y, n, options);
    await _splitAxisAsync(src.z, hi.z, lo.z, n, options);
  }
  hi.count = n;
  lo.count = n;
  return hi;
}

/** @private */
async function _combineAxisAsync(h, l, d, n, options) {
  await runChunkedAsync(n, (a, b) => {
    for (let i = a; i < b; i++) d[i] = h[i] + l[i];
  }, options);
}

/** @description Recombines (hi,lo) float32 SOA3 pairs into a float64 SOA3, chunked. */
export async function combineSOA3FromPairsAsync(hi, lo, dst, options = {}) {
  const n = Math.min(hi.count, lo.count);
  if (n > 0) {
    await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
    await _combineAxisAsync(hi.x, lo.x, dst.x, n, options);
    await _combineAxisAsync(hi.y, lo.y, dst.y, n, options);
    await _combineAxisAsync(hi.z, lo.z, dst.z, n, options);
  }
  dst.count = n;
  return dst;
}

// ============================================================================
// 18. SEAMLESS PRECISION SWITCHING (8 ↔ 16 ↔ 32 ↔ 64-BIT)
// All conversions are chunked, zero-GC per element, and main-thread safe.
// Integer targets: with (min,max) → linear normalized mapping; without → cast
// with rounding + saturation. float16 targets: RNE half encoding (range-free).
// ============================================================================
/**
 * @description Scalar quantization to any precision. Returns raw storage units
 * (half bits for float16, integer code for int types, rounded float otherwise).
 */
export function quantizeValue(v, min, max, precision) {
  const info = getPrecisionInfo(precision);
  if (info.isHalf) return f16Encode(v);
  if (info.isFloat) return precision === 'float32' ? Math.fround(v) : v;
  const span = (min !== undefined && max !== undefined) ? (max - min) : 0;
  let q;
  if (span > 0) {
    q = Math.round(info.min + (v - min) * ((info.max - info.min) / span));
  } else {
    q = Math.round(v);
  }
  return q < info.min ? info.min : (q > info.max ? info.max : q);
}

/** @description Scalar dequantization from any precision back to a float value. */
export function dequantizeValue(q, precision, min, max) {
  const info = getPrecisionInfo(precision);
  if (info.isHalf) return f16Decode(q);
  if (info.isFloat) return q;
  const span = (min !== undefined && max !== undefined) ? (max - min) : 0;
  if (span > 0) {
    return min + (q - info.min) * (span / (info.max - info.min));
  }
  return q;
}

/** @private Core forward conversion: float/half/raw → any precision, chunked. */
async function _convertArrayAsync(src, srcIsHalf, dst, dstPrecision, n, min, max, options) {
  if (n <= 0) return;
  const info = getPrecisionInfo(dstPrecision);
  if (info.isHalf) {
    if (srcIsHalf) {
      await runChunkedAsync(n, (s, e) => { dst.set(src.subarray(s, e), s); }, options);
    } else {
      await runChunkedAsync(n, (s, e) => {
        for (let i = s; i < e; i++) dst[i] = f16Encode(src[i]);
      }, options);
    }
    return;
  }
  if (!info.isFloat) {
    const dmin = info.min;
    const dmax = info.max;
    const span = (min !== undefined && max !== undefined) ? (max - min) : 0;
    if (span > 0) {
      const scale = (dmax - dmin) / span;
      if (srcIsHalf) {
        await runChunkedAsync(n, (s, e) => {
          for (let i = s; i < e; i++) {
            const q = Math.round(dmin + (f16Decode(src[i]) - min) * scale);
            dst[i] = q < dmin ? dmin : (q > dmax ? dmax : q);
          }
        }, options);
      } else {
        await runChunkedAsync(n, (s, e) => {
          for (let i = s; i < e; i++) {
            const q = Math.round(dmin + (src[i] - min) * scale);
            dst[i] = q < dmin ? dmin : (q > dmax ? dmax : q);
          }
        }, options);
      }
    } else {
      if (srcIsHalf) {
        await runChunkedAsync(n, (s, e) => {
          for (let i = s; i < e; i++) {
            const q = Math.round(f16Decode(src[i]));
            dst[i] = q < dmin ? dmin : (q > dmax ? dmax : q);
          }
        }, options);
      } else {
        await runChunkedAsync(n, (s, e) => {
          for (let i = s; i < e; i++) {
            const q = Math.round(src[i]);
            dst[i] = q < dmin ? dmin : (q > dmax ? dmax : q);
          }
        }, options);
      }
    }
    return;
  }
  // Plain float destination.
  if (srcIsHalf) {
    await runChunkedAsync(n, (s, e) => {
      for (let i = s; i < e; i++) dst[i] = f16Decode(src[i]);
    }, options);
  } else {
    await runChunkedAsync(n, (s, e) => { dst.set(src.subarray(s, e), s); }, options);
  }
}

/** @private Core reverse conversion: any precision → float, chunked. */
async function _deconvertArrayAsync(src, srcPrecision, dst, n, min, max, options) {
  if (n <= 0) return;
  const info = getPrecisionInfo(srcPrecision);
  if (info.isHalf) {
    await runChunkedAsync(n, (s, e) => {
      for (let i = s; i < e; i++) dst[i] = f16Decode(src[i]);
    }, options);
    return;
  }
  if (!info.isFloat) {
    const span = (min !== undefined && max !== undefined) ? (max - min) : 0;
    if (span > 0) {
      const smin = info.min;
      const scale = span / (info.max - info.min);
      await runChunkedAsync(n, (s, e) => {
        for (let i = s; i < e; i++) dst[i] = min + (src[i] - smin) * scale;
      }, options);
      return;
    }
  }
  await runChunkedAsync(n, (s, e) => { dst.set(src.subarray(s, e), s); }, options);
}

/** @description Quantizes a raw float array into any precision array, chunked. */
export async function quantizeArrayAsync(src, dst, dstPrecision, min, max, options = {}) {
  const n = Math.min(src.length, dst.length);
  await _convertArrayAsync(src, false, dst, dstPrecision, n, min, max, options);
}

/** @description Dequantizes any precision array into a float array, chunked. */
export async function dequantizeArrayAsync(src, dst, srcPrecision, min, max, options = {}) {
  const n = Math.min(src.length, dst.length);
  await _deconvertArrayAsync(src, srcPrecision, dst, n, min, max, options);
}

/** @description Quantizes a ScalarArena into another arena of any precision. */
export async function quantizeScalarArenaAsync(src, dst, min, max, options = {}) {
  const n = src.count;
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  await _convertArrayAsync(src.data, src.precision === 'float16', dst.data, dst.precision, n, min, max, options);
  return dst;
}

/** @description Dequantizes any-precision ScalarArena into a float arena. */
export async function dequantizeScalarArenaAsync(src, dst, min, max, options = {}) {
  const n = src.count;
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  await _deconvertArrayAsync(src.data, src.precision, dst.data, n, min, max, options);
  return dst;
}

/** @description Quantizes an SOA3 into another SOA3 of any precision. mins/maxs: length-3 (optional per axis). */
export async function quantizeSOA3Async(src, dst, mins, maxs, options = {}) {
  const n = src.count;
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  const h = src.precision === 'float16';
  await _convertArrayAsync(src.x, h, dst.x, dst.precision, n, mins ? mins[0] : undefined, maxs ? maxs[0] : undefined, options);
  await _convertArrayAsync(src.y, h, dst.y, dst.precision, n, mins ? mins[1] : undefined, maxs ? maxs[1] : undefined, options);
  await _convertArrayAsync(src.z, h, dst.z, dst.precision, n, mins ? mins[2] : undefined, maxs ? maxs[2] : undefined, options);
  return dst;
}

/** @description Dequantizes any-precision SOA3 into a float SOA3. mins/maxs: length-3. */
export async function dequantizeSOA3Async(src, dst, mins, maxs, options = {}) {
  const n = src.count;
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  await _deconvertArrayAsync(src.x, src.precision, dst.x, n, mins ? mins[0] : undefined, maxs ? maxs[0] : undefined, options);
  await _deconvertArrayAsync(src.y, src.precision, dst.y, n, mins ? mins[1] : undefined, maxs ? maxs[1] : undefined, options);
  await _deconvertArrayAsync(src.z, src.precision, dst.z, n, mins ? mins[2] : undefined, maxs ? maxs[2] : undefined, options);
  return dst;
}

/** @description Quantizes an SOA4 into another SOA4 of any precision. mins/maxs: length-4. */
export async function quantizeSOA4Async(src, dst, mins, maxs, options = {}) {
  const n = src.count;
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  const h = src.precision === 'float16';
  await _convertArrayAsync(src.x, h, dst.x, dst.precision, n, mins ? mins[0] : undefined, maxs ? maxs[0] : undefined, options);
  await _convertArrayAsync(src.y, h, dst.y, dst.precision, n, mins ? mins[1] : undefined, maxs ? maxs[1] : undefined, options);
  await _convertArrayAsync(src.z, h, dst.z, dst.precision, n, mins ? mins[2] : undefined, maxs ? maxs[2] : undefined, options);
  await _convertArrayAsync(src.w, h, dst.w, dst.precision, n, mins ? mins[3] : undefined, maxs ? maxs[3] : undefined, options);
  return dst;
}

/** @description Dequantizes any-precision SOA4 into a float SOA4. mins/maxs: length-4. */
export async function dequantizeSOA4Async(src, dst, mins, maxs, options = {}) {
  const n = src.count;
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  await _deconvertArrayAsync(src.x, src.precision, dst.x, n, mins ? mins[0] : undefined, maxs ? maxs[0] : undefined, options);
  await _deconvertArrayAsync(src.y, src.precision, dst.y, n, mins ? mins[1] : undefined, maxs ? maxs[1] : undefined, options);
  await _deconvertArrayAsync(src.z, src.precision, dst.z, n, mins ? mins[2] : undefined, maxs ? maxs[2] : undefined, options);
  await _deconvertArrayAsync(src.w, src.precision, dst.w, n, mins ? mins[3] : undefined, maxs ? maxs[3] : undefined, options);
  return dst;
}

/**
 * @description Seamlessly migrates a ScalarArena to a new precision (8↔16↔32↔64).
 * options: { min, max, chunkSize, yieldEvery, budgetMs }. Integer→float with a
 * provided range dequantizes linearly; float→int with a range normalizes.
 * The old arena is released; the new arena is returned.
 */
export async function switchScalarArenaPrecisionAsync(arena, newPrecision, options = {}) {
  if (arena.precision === newPrecision) return arena;
  const n = arena.count;
  const dst = new ScalarArena(newPrecision, 0);
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  const srcInfo = getPrecisionInfo(arena.precision);
  const dstPlainFloat = newPrecision === 'float32' || newPrecision === 'float64';
  if (dstPlainFloat && !srcInfo.isFloat && options.min !== undefined && options.max !== undefined) {
    await _deconvertArrayAsync(arena.data, arena.precision, dst.data, n, options.min, options.max, options);
  } else {
    await _convertArrayAsync(arena.data, srcInfo.isHalf, dst.data, newPrecision, n, options.min, options.max, options);
  }
  arena.release();
  return dst;
}

/**
 * @description Seamlessly migrates an SOA3 to a new precision.
 * options: { mins:[3], maxs:[3], chunkSize, yieldEvery, budgetMs }.
 * The old arena is released; the new arena is returned.
 */
export async function switchSOA3PrecisionAsync(src, newPrecision, options = {}) {
  if (src.precision === newPrecision) return src;
  const n = src.count;
  const dst = new SOA3(newPrecision, 0);
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  const srcInfo = getPrecisionInfo(src.precision);
  const dstPlainFloat = newPrecision === 'float32' || newPrecision === 'float64';
  const mins = options.mins;
  const maxs = options.maxs;
  const dequant = dstPlainFloat && !srcInfo.isFloat && mins !== undefined && maxs !== undefined;
  const h = srcInfo.isHalf;
  if (dequant) {
    await _deconvertArrayAsync(src.x, src.precision, dst.x, n, mins[0], maxs[0], options);
    await _deconvertArrayAsync(src.y, src.precision, dst.y, n, mins[1], maxs[1], options);
    await _deconvertArrayAsync(src.z, src.precision, dst.z, n, mins[2], maxs[2], options);
  } else {
    await _convertArrayAsync(src.x, h, dst.x, newPrecision, n, mins ? mins[0] : undefined, maxs ? maxs[0] : undefined, options);
    await _convertArrayAsync(src.y, h, dst.y, newPrecision, n, mins ? mins[1] : undefined, maxs ? maxs[1] : undefined, options);
    await _convertArrayAsync(src.z, h, dst.z, newPrecision, n, mins ? mins[2] : undefined, maxs ? maxs[2] : undefined, options);
  }
  src.release();
  return dst;
}

/**
 * @description Seamlessly migrates an SOA4 to a new precision.
 * options: { mins:[4], maxs:[4], chunkSize, yieldEvery, budgetMs }.
 * The old arena is released; the new arena is returned.
 */
export async function switchSOA4PrecisionAsync(src, newPrecision, options = {}) {
  if (src.precision === newPrecision) return src;
  const n = src.count;
  const dst = new SOA4(newPrecision, 0);
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  const srcInfo = getPrecisionInfo(src.precision);
  const dstPlainFloat = newPrecision === 'float32' || newPrecision === 'float64';
  const mins = options.mins;
  const maxs = options.maxs;
  const dequant = dstPlainFloat && !srcInfo.isFloat && mins !== undefined && maxs !== undefined;
  const h = srcInfo.isHalf;
  if (dequant) {
    await _deconvertArrayAsync(src.x, src.precision, dst.x, n, mins[0], maxs[0], options);
    await _deconvertArrayAsync(src.y, src.precision, dst.y, n, mins[1], maxs[1], options);
    await _deconvertArrayAsync(src.z, src.precision, dst.z, n, mins[2], maxs[2], options);
    await _deconvertArrayAsync(src.w, src.precision, dst.w, n, mins[3], maxs[3], options);
  } else {
    await _convertArrayAsync(src.x, h, dst.x, newPrecision, n, mins ? mins[0] : undefined, maxs ? maxs[0] : undefined, options);
    await _convertArrayAsync(src.y, h, dst.y, newPrecision, n, mins ? mins[1] : undefined, maxs ? maxs[1] : undefined, options);
    await _convertArrayAsync(src.z, h, dst.z, newPrecision, n, mins ? mins[2] : undefined, maxs ? maxs[2] : undefined, options);
    await _convertArrayAsync(src.w, h, dst.w, newPrecision, n, mins ? mins[3] : undefined, maxs ? maxs[3] : undefined, options);
  }
  src.release();
  return dst;
}

// ============================================================================
// 19. OCTAHEDRAL NORMAL COMPRESSION (8-BIT / 16-BIT)
// 12 bytes/normal → 2 bytes (int8 pair) or 4 bytes (int16 pair).
// Validated: max angular error ≤ 0.94° (8-bit), ≤ 0.004° (16-bit); poles exact.
// ============================================================================
let _octX = 0;
let _octY = 0;
let _octZ = 0;

/** @private Projects a unit-ish vector onto the octahedron [-1,1]^2 plane. */
function _octProject(x, y, z) {
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  const az = z < 0 ? -z : z;
  const l1 = ax + ay + az;
  const inv = l1 > 0 ? 1 / l1 : 0;
  let px = x * inv;
  let py = y * inv;
  if (z < 0) {
    const ox = (1 - (py < 0 ? -py : py)) * (px >= 0 ? 1 : -1);
    const oy = (1 - (px < 0 ? -px : px)) * (py >= 0 ? 1 : -1);
    px = ox;
    py = oy;
  }
  _octX = px;
  _octY = py;
}

/** @private Reconstructs and normalizes a vector from octahedral coordinates. */
function _octUnproject(qx, qy, m) {
  let x = clamp(qx / m, -1, 1);
  let y = clamp(qy / m, -1, 1);
  let z = 1 - (x < 0 ? -x : x) - (y < 0 ? -y : y);
  if (z < 0) {
    const ox = (1 - (y < 0 ? -y : y)) * (x >= 0 ? 1 : -1);
    const oy = (1 - (x < 0 ? -x : x)) * (y >= 0 ? 1 : -1);
    x = ox;
    y = oy;
  }
  const len = Math.sqrt(x * x + y * y + z * z);
  const inv = len > 0 ? 1 / len : 0;
  _octX = x * inv;
  _octY = y * inv;
  _octZ = z * inv;
}

/** @description Encodes a normal into two int8 slots at out[offset..offset+1]. */
export function encodeOct8(out, offset, x, y, z) {
  _octProject(x, y, z);
  out[offset] = clamp(Math.round(_octX * 127), -127, 127);
  out[offset + 1] = clamp(Math.round(_octY * 127), -127, 127);
}

/** @description Decodes two int8 codes into a unit normal at out[offset..offset+2]. */
export function decodeOct8(out, offset, qx, qy) {
  _octUnproject(qx, qy, 127);
  out[offset] = _octX;
  out[offset + 1] = _octY;
  out[offset + 2] = _octZ;
}

/** @description Packs a normal into one uint16 (two snorm8 bytes). */
export function packOct8(x, y, z) {
  _octProject(x, y, z);
  const qx = clamp(Math.round(_octX * 127), -127, 127) & 255;
  const qy = clamp(Math.round(_octY * 127), -127, 127) & 255;
  return (qx | (qy << 8)) & 0xffff;
}

/** @description Unpacks a uint16 oct8 normal into out[offset..offset+2]. */
export function unpackOct8(out, offset, packed) {
  let qx = packed & 255;
  let qy = (packed >>> 8) & 255;
  if (qx >= 128) qx -= 256;
  if (qy >= 128) qy -= 256;
  _octUnproject(qx, qy, 127);
  out[offset] = _octX;
  out[offset + 1] = _octY;
  out[offset + 2] = _octZ;
}

/** @description Encodes a normal into two int16 slots at out[offset..offset+1]. */
export function encodeOct16(out, offset, x, y, z) {
  _octProject(x, y, z);
  out[offset] = clamp(Math.round(_octX * 32767), -32767, 32767);
  out[offset + 1] = clamp(Math.round(_octY * 32767), -32767, 32767);
}

/** @description Decodes two int16 codes into a unit normal at out[offset..offset+2]. */
export function decodeOct16(out, offset, qx, qy) {
  _octUnproject(qx, qy, 32767);
  out[offset] = _octX;
  out[offset + 1] = _octY;
  out[offset + 2] = _octZ;
}

/** @description Packs a normal into one uint32 (two snorm16 halves). */
export function packOct16(x, y, z) {
  _octProject(x, y, z);
  const qx = clamp(Math.round(_octX * 32767), -32767, 32767) & 0xffff;
  const qy = clamp(Math.round(_octY * 32767), -32767, 32767) & 0xffff;
  return (qx | (qy << 16)) >>> 0;
}

/** @description Unpacks a uint32 oct16 normal into out[offset..offset+2]. */
export function unpackOct16(out, offset, packed) {
  let qx = packed & 0xffff;
  let qy = packed >>> 16;
  if (qx >= 0x8000) qx -= 0x10000;
  if (qy >= 0x8000) qy -= 0x10000;
  _octUnproject(qx, qy, 32767);
  out[offset] = _octX;
  out[offset + 1] = _octY;
  out[offset + 2] = _octZ;
}

/**
 * @description Compresses a float SOA3 of normals into an int8/int16 SOA3
 * (octahedral pair in x,y; z column zeroed). 10M normals: 120 MB → 20/40 MB.
 */
export async function encodeOctNormalsSOA3Async(src, dst, options = {}) {
  if (dst.precision !== 'int8' && dst.precision !== 'int16') {
    throw new Error('001_common: oct normals require int8 or int16 destination');
  }
  const m = dst.precision === 'int16' ? 32767 : 127;
  const n = src.count;
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  const sx = src.x, sy = src.y, sz = src.z;
  const dx = dst.x, dy = dst.y, dz = dst.z;
  await runChunkedAsync(n, (s, e) => {
    for (let i = s; i < e; i++) {
      _octProject(sx[i], sy[i], sz[i]);
      dx[i] = clamp(Math.round(_octX * m), -m, m);
      dy[i] = clamp(Math.round(_octY * m), -m, m);
      dz[i] = 0;
    }
  }, options);
  return dst;
}

/** @description Decompresses an int8/int16 octahedral SOA3 into a unit-normal float SOA3. */
export async function decodeOctNormalsSOA3Async(src, dst, options = {}) {
  if (src.precision !== 'int8' && src.precision !== 'int16') {
    throw new Error('001_common: oct normals require int8 or int16 source');
  }
  const m = src.precision === 'int16' ? 32767 : 127;
  const n = src.count;
  if (n > 0) await dst.ensureAsync(n, options.chunkSize, options.yieldEvery);
  dst.count = n;
  const sx = src.x, sy = src.y;
  const dx = dst.x, dy = dst.y, dz = dst.z;
  await runChunkedAsync(n, (s, e) => {
    for (let i = s; i < e; i++) {
      _octUnproject(sx[i], sy[i], m);
      dx[i] = _octX;
      dy[i] = _octY;
      dz[i] = _octZ;
    }
  }, options);
  return dst;
}

// ============================================================================
// 20. SINGLE AGGREGATE EXPORT: default_common_use
// Frozen namespace containing EVERY export of this module. Other files use:
//   import common from './math/001_common.js';            // default
//   import { default_common_use as common } from './math/001_common.js';
// Individual named exports above remain available for tree-shaking.
// ============================================================================
export const default_common_use = Object.freeze({
  VERSION,
  // Constants
  EPSILON, EPSILON_64, PI, TAU, DEG2RAD, RAD2DEG,
  FLOAT32_EPSILON, FLOAT32_MAX, FLOAT32_MIN,
  FLOAT64_EPSILON, FLOAT64_MAX, FLOAT64_MIN,
  INT8_MIN, INT8_MAX, UINT8_MAX,
  INT16_MIN, INT16_MAX, UINT16_MAX,
  INT32_MIN, INT32_MAX, UINT32_MAX,
  FLOAT16_EPSILON, FLOAT16_MAX, FLOAT16_MIN, FLOAT16_MIN_NORMAL, FLOAT16_MIN_SUBNORMAL,
  MAX_UNITS, CHUNK_SIZE, CHUNK_YIELD_EVERY, TIME_BUDGET_MS,
  DEFAULT_POOL_CAPACITY, MAX_TEMP_FREE, MAX_FREE_LIMIT,
  // Scheduling & math
  yieldToMain, mod, fastFloor, clamp, saturate, lerp, smoothstep, safeDiv, f32,
  splitDoubleToPair, combinePair,
  // Bitmask
  setBit, clearBit, hasBit, toggleBit, countBits,
  findFirstSetBit, findFirstZeroBit, allocBit, freeBit,
  // Pools
  Pool, createPool,
  Float32Pool, Float64Pool, Uint32Pool, Int32Pool,
  Uint8Pool, Int8Pool, Uint16Pool, Int16Pool,
  parallelClearBuffer, clearBufferAsync,
  // Precision metadata
  PRECISIONS, PRECISION_INFO, getPrecisionInfo, getPrecisionBytes, selectPrecision,
  estimateScalarBytes, estimateSOA3Bytes, estimateSOA4Bytes,
  // Arenas
  ScalarArena, createScalarArena,
  SOA3, createSOA3, createFloat32SOA3, createFloat64SOA3,
  createUint8SOA3, createInt8SOA3, createUint16SOA3, createInt16SOA3, createFloat16SOA3,
  SOA4, createSOA4, createFloat32SOA4, createFloat64SOA4,
  createUint8SOA4, createInt8SOA4, createUint16SOA4, createInt16SOA4, createFloat16SOA4,
  createSOA4FromFlat, createSOA4FromFlatAsync,
  // Async executors
  runChunkedAsync, runIndexedAsync, runTimeSlicedAsync,
  runSOA3IndexedAsync, runSOA4IndexedAsync,
  // Half float (16-bit)
  f16Encode, f16Decode, getHalf, setHalf,
  encodeFloat16ArrayAsync, decodeFloat16ArrayAsync,
  // 8-bit quantization & packing
  encodeUNorm8, decodeUNorm8, encodeSNorm8, decodeSNorm8,
  packRGBA8, unpackRGBA8, pack4x8ToU32, unpack4x8FromU32,
  // 16-bit quantization & GLSL packing
  encodeUNorm16, decodeUNorm16, encodeSNorm16, decodeSNorm16,
  pack2x16ToU32, unpack2x16FromU32,
  packUnorm2x16, unpackUnorm2x16, packSnorm2x16, unpackSnorm2x16,
  packHalf2x16, unpackHalf2x16,
  // 32-bit continuation
  f32BufferAsync,
  // 64-bit floating-origin pipelines
  splitDoubleArrayToPairsAsync, combinePairsToDoubleArrayAsync,
  splitSOA3ToPairsAsync, combineSOA3FromPairsAsync,
  // Seamless precision switching
  quantizeValue, dequantizeValue,
  quantizeArrayAsync, dequantizeArrayAsync,
  quantizeScalarArenaAsync, dequantizeScalarArenaAsync,
  quantizeSOA3Async, dequantizeSOA3Async,
  quantizeSOA4Async, dequantizeSOA4Async,
  switchScalarArenaPrecisionAsync, switchSOA3PrecisionAsync, switchSOA4PrecisionAsync,
  // Octahedral normals
  encodeOct8, decodeOct8, packOct8, unpackOct8,
  encodeOct16, decodeOct16, packOct16, unpackOct16,
  encodeOctNormalsSOA3Async, decodeOctNormalsSOA3Async
});

export default default_common_use;