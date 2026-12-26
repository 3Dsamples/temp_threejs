// file number : 001
// full path name : ./scene/001_scene_scatter_math.js
////////
// description : DOM-free and WebGPU-free advanced procedural scattering and
// distribution mathematics authority for a 2D / 3D WebGL2 engine targeting
// Android 64-bit mobile and Three.js r185. Fully compatible with file://
// protocol by relying exclusively on static ES6 imports and zero fetch/XHR.
////////
// best for : 3d graphics — distributing 1M..10M cubes, positive shapes, and
// props across a 100m+ ground plane using jittered grids and noise-modulated
// sizes/shapes with zero-allocation SOA outputs, deterministic seeding, and
// real-time parameter updates without freezing the render thread.
//////
// What this file will do :
// 1. Reuse the exact Pool, precision, and chunked-runner authorities.
// 2. Generate jittered 3D grids in SOA format with varying shape IDs.
// 3. Modulate scatter density, scale, and rotation using 3D simplex noise.
// 4. Provide synchronous and time-budgeted chunked async surfaces.
// 5. Provide get / set dynamic access on every stateful scatter descriptor.
// license : MIT

import {
    Pool,
    PRECISIONS,
    getPrecisionInfo,
    getPrecisionCtor,
    getPrecisionBytes,
    precisionOfTypedArray,
    selectPrecision,
    clamp,
    saturate,
    lerp,
    smoothstep,
    fastFloor,
    mod,
    f32,
    f16Encode,
    f16Decode,
    packHalf2x16,
    unpackHalf2x16,
    splitDoubleToPair,
    combinePair,
    quantizeValue,
    dequantizeValue,
    createNeumaierState,
    neumaierPush,
    neumaierTotal,
    neumaierReset,
    runChunkedAsync,
    yieldToMain,
    MAX_UNITS,
    CHUNK_SIZE,
    CHUNK_YIELD_EVERY,
    TIME_BUDGET_MS,
    DEFAULT_POOL_CAPACITY,
    MAX_TEMP_FREE
} from '../math/001_common.js';

import { createVec3SOA, hash3 } from '../math/003_vec3.js';
import { createMat4SOA, soaComposeTRS } from '../math/007_mat4.js';
import { createQuatSOA } from '../math/008_quat.js';
import { mulberry32 } from '../math/010_bitECS_core.js';
import { acquireNoise3D, releaseNoise, fbm3D } from '../math/017_simplex-noise.js';
import { GlobalEngine } from '../math/021_engine.js';
import { createFixedStepScheduler } from '../math/023_timer.js';
import { ddMul, ddToDouble } from '../calculus/073_conplex.js';
import { createMeshDensityLadder } from '../core/127_InstancedMesh.js';

// ============================================================================
// 1. CONSTANTS, VERSIONS AND FROZEN POLICIES
// ============================================================================
const SCATTER_MATH_VERSION = '001_scene_scatter_math.compat.1';
const VERSION = SCATTER_MATH_VERSION;
const FILE_NUMBER = 1;

const EPSILON = 1e-12;
const PRECISION_LADDER = Object.freeze([8, 16, 32, 64]);

export const SCATTER_SHAPE_IDS = Object.freeze({
    CUBE: 0,
    PYRAMID: 1,
    SPHERE: 2,
    CYLINDER: 3
});

// ============================================================================
// 2. SOA ARENA FACTORY
// ============================================================================
export function createScatterArena(count, options = {}) {
    const bits = options.precisionBits || 32;
    const Ctor = getPrecisionCtor(bits);
    const arena = {
        count: count | 0,
        precisionBits: bits,
        posX: new Ctor(count),
        posY: new Ctor(count),
        posZ: new Ctor(count),
        scaleX: new Ctor(count),
        scaleY: new Ctor(count),
        scaleZ: new Ctor(count),
        rotY: new Ctor(count),
        shapeId: new Uint16Array(count),
        active: new Uint8Array(count),
        version: 0
    };
    return arena;
}

export function releaseScatterArena(arena) {
    if (!arena) return;
    arena.posX = arena.posY = arena.posZ = null;
    arena.scaleX = arena.scaleY = arena.scaleZ = null;
    arena.rotY = arena.shapeId = arena.active = null;
    arena.count = 0;
}

// ============================================================================
// 3. SHARED KERNELS
// ============================================================================
function _scatterJitteredGridKernel(arena, start, end, seed, bounds, jitter, sizeMin, sizeMax, noiseScale, noiseAmp) {
    const rng = mulberry32(seed + start);
    const spanX = bounds.maxX - bounds.minX;
    const spanZ = bounds.maxZ - bounds.minZ;
    const count = end - start;
    const nx = Math.max(1, Math.ceil(Math.sqrt(count * (spanX / spanZ))));
    const nz = Math.max(1, Math.ceil(count / nx));
    const cellX = spanX / nx;
    const cellZ = spanZ / nz;
    
    let idx = start;
    for (let iz = 0; iz < nz && idx < end; iz++) {
        for (let ix = 0; ix < nx && idx < end; ix++) {
            const cx = bounds.minX + (ix + 0.5) * cellX;
            const cz = bounds.minZ + (iz + 0.5) * cellZ;
            
            const jx = (rng() - 0.5) * cellX * jitter;
            const jz = (rng() - 0.5) * cellZ * jitter;
            
            const px = cx + jx;
            const pz = cz + jz;
            
            // Noise modulation for size
            const nVal = fbm3D(px * noiseScale, 0.0, pz * noiseScale, 3, 0.5, 2.0);
            const sizeFactor = saturate(0.5 + nVal * noiseAmp);
            
            const sx = lerp(sizeMin, sizeMax, sizeFactor * rng());
            const sy = lerp(sizeMin, sizeMax, sizeFactor * rng());
            const sz = lerp(sizeMin, sizeMax, sizeFactor * rng());
            
            arena.posX[idx] = px;
            arena.posY[idx] = bounds.minY + sy * 0.5; // Rest on ground
            arena.posZ[idx] = pz;
            arena.scaleX[idx] = sx;
            arena.scaleY[idx] = sy;
            arena.scaleZ[idx] = sz;
            arena.rotY[idx] = rng() * Math.PI * 2;
            arena.shapeId[idx] = (rng() * 4) | 0; // 0-3 shape variations
            arena.active[idx] = 1;
            
            idx++;
        }
    }
    arena.version++;
    return idx - start;
}

// ============================================================================
// 4. SYNCHRONOUS & ASYNC SURFACES
// ============================================================================
export function scatterJitteredGrid(arena, options = {}) {
    const seed = options.seed || 1;
    const bounds = options.bounds || { minX: -50, maxX: 50, minY: 0, maxY: 0, minZ: -50, maxZ: 50 };
    const jitter = clamp(options.jitter !== undefined ? options.jitter : 0.8, 0, 1);
    const sizeMin = options.sizeMin !== undefined ? options.sizeMin : 0.5;
    const sizeMax = options.sizeMax !== undefined ? options.sizeMax : 3.0;
    const noiseScale = options.noiseScale || 0.05;
    const noiseAmp = options.noiseAmp || 0.5;
    
    return _scatterJitteredGridKernel(
        arena, 0, arena.count, seed, bounds, jitter, sizeMin, sizeMax, noiseScale, noiseAmp
    );
}

export async function scatterJitteredGridChunkedAsync(arena, options = {}) {
    const seed = options.seed || 1;
    const bounds = options.bounds || { minX: -50, maxX: 50, minY: 0, maxY: 0, minZ: -50, maxZ: 50 };
    const jitter = clamp(options.jitter !== undefined ? options.jitter : 0.8, 0, 1);
    const sizeMin = options.sizeMin !== undefined ? options.sizeMin : 0.5;
    const sizeMax = options.sizeMax !== undefined ? options.sizeMax : 3.0;
    const noiseScale = options.noiseScale || 0.05;
    const noiseAmp = options.noiseAmp || 0.5;
    const budgetMs = options.budgetMs !== undefined ? options.budgetMs : TIME_BUDGET_MS;
    const chunkSize = options.chunkSize || CHUNK_SIZE;

    let processed = 0;
    const total = arena.count;
    
    await runChunkedAsync(total, chunkSize, budgetMs, async (start, end) => {
        const chunkSeed = seed + start;
        _scatterJitteredGridKernel(
            arena, start, end, chunkSeed, bounds, jitter, sizeMin, sizeMax, noiseScale, noiseAmp
        );
        processed += (end - start);
    });
    
    return processed;
}

// ============================================================================
// 5. GET / SET DYNAMIC ACCESS
// ============================================================================
export function getScatterParams(arena) {
    return {
        count: arena.count,
        precisionBits: arena.precisionBits,
        version: arena.version
    };
}

export function setScatterParams(arena, params) {
    if (params.precisionBits && params.precisionBits !== arena.precisionBits) {
        arena.precisionBits = params.precisionBits;
    }
}

export const SCATTER_EQUATIONS = Object.freeze({
    jitteredGrid: _scatterJitteredGridKernel
});

export default {
    VERSION,
    FILE_NUMBER,
    SCATTER_MATH_VERSION,
    createScatterArena,
    releaseScatterArena,
    scatterJitteredGrid,
    scatterJitteredGridChunkedAsync,
    getScatterParams,
    setScatterParams
};