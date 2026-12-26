// file number : 003
// full path name : ./scene/003_scene_instance_composer.js
////////
// description : Scene graph aggregation, TRS composition, and InstancedMesh
// SOA pipelines for 1M..10M renderable descriptors. Translates scattered
// entity data into GPU-ready instance matrices with dynamic density LOD.
////////
// best for : 3d graphics — composing position, rotation, and scale into
// instance matrices using SOA, handling dynamic density LOD based on camera
// distance, and preparing zero-allocation GPU upload descriptors for massive
// instanced rendering without freezing the main thread.
//////
// What this file will do :
// 1. Reuse the exact Pool, precision, and chunked-runner authorities.
// 2. Compose TRS into 4x4 matrices using an optimized inline Y-axis kernel.
// 3. Evaluate camera distance to apply dynamic density LOD culling.
// 4. Provide get / set dynamic access on every stateful composer descriptor.
// license : MIT

import {
    Pool,
    getPrecisionCtor,
    clamp,
    fastFloor,
    runChunkedAsync,
    yieldToMain,
    MAX_UNITS,
    CHUNK_SIZE,
    TIME_BUDGET_MS
} from '../math/001_common.js';

import { createMat4SOA } from '../math/007_mat4.js';
import { createQuatSOA } from '../math/008_quat.js';
import { applyUpdateRanges } from '../math/014_bitECS_gpu_bridge.js';
import { precisionForDistance } from '../math/016_double.js';
import { GlobalEngine } from '../math/021_engine.js';
import { createMeshDensityLadder, applyMeshDensity } from '../core/127_InstancedMesh.js';

// ============================================================================
// 1. CONSTANTS AND VERSIONING
// ============================================================================
const INSTANCE_COMPOSER_VERSION = '003_scene_instance_composer.compat.1';
const VERSION = INSTANCE_COMPOSER_VERSION;
const FILE_NUMBER = 3;

// ============================================================================
// 2. DESCRIPTOR FACTORY
// ============================================================================
export function createInstanceComposer(count, options = {}) {
    const bits = options.precisionBits || 32;
    const Ctor = getPrecisionCtor(bits);
    return {
        count: count | 0,
        precisionBits: bits,
        matrices: new Ctor(count * 16),
        visibleCount: count | 0,
        lodDistances: options.lodDistances || [20, 50, 100, 200],
        densityLadder: createMeshDensityLadder({ bands: 4 }),
        version: 0
    };
}

export function releaseInstanceComposer(composer) {
    if (!composer) return;
    composer.matrices = null;
    composer.densityLadder = null;
    composer.count = 0;
}

// ============================================================================
// 3. SHARED KERNELS
// ============================================================================
function _composeTRSYAxisKernel(matrices, px, py, pz, sx, sy, sz, rotY, start, end) {
    for (let i = start; i < end; i++) {
        const halfAngle = rotY[i] * 0.5;
        const sinA = Math.sin(halfAngle);
        const cosA = Math.cos(halfAngle);
        
        const base = i * 16;
        const scX = sx[i], scY = sy[i], scZ = sz[i];
        
        // Column-major 4x4 matrix for Y-axis rotation + scale + translation
        matrices[base + 0] = cosA * scX;
        matrices[base + 1] = 0;
        matrices[base + 2] = -sinA * scZ;
        matrices[base + 3] = 0;
        
        matrices[base + 4] = 0;
        matrices[base + 5] = scY;
        matrices[base + 6] = 0;
        matrices[base + 7] = 0;
        
        matrices[base + 8] = sinA * scX;
        matrices[base + 9] = 0;
        matrices[base + 10] = cosA * scZ;
        matrices[base + 11] = 0;
        
        matrices[base + 12] = px[i];
        matrices[base + 13] = py[i];
        matrices[base + 14] = pz[i];
        matrices[base + 15] = 1;
    }
}

function _updateLODCullingKernel(composer, px, py, pz, camX, camY, camZ, active, start, end) {
    const lod = composer.lodDistances;
    const maxDistSq = lod[3] * lod[3];
    let visible = 0;
    
    for (let i = start; i < end; i++) {
        if (active[i] === 0) continue;
        
        const dx = px[i] - camX;
        const dy = py[i] - camY;
        const dz = pz[i] - camZ;
        const distSq = dx * dx + dy * dy + dz * dz;
        
        if (distSq > maxDistSq) {
            active[i] = 0; // Cull beyond max LOD distance
        } else {
            visible++;
        }
    }
    return visible;
}

// ============================================================================
// 4. SYNCHRONOUS & ASYNC SURFACES
// ============================================================================
export function composeInstancesSync(composer, scatterArena) {
    _composeTRSYAxisKernel(
        composer.matrices,
        scatterArena.posX, scatterArena.posY, scatterArena.posZ,
        scatterArena.scaleX, scatterArena.scaleY, scatterArena.scaleZ,
        scatterArena.rotY,
        0, scatterArena.count
    );
    composer.version++;
    return composer.count;
}

export async function composeInstancesChunkedAsync(composer, scatterArena, options = {}) {
    const budgetMs = options.budgetMs !== undefined ? options.budgetMs : TIME_BUDGET_MS;
    const chunkSize = options.chunkSize || CHUNK_SIZE;
    const total = scatterArena.count;
    
    await runChunkedAsync(total, chunkSize, budgetMs, async (start, end) => {
        _composeTRSYAxisKernel(
            composer.matrices,
            scatterArena.posX, scatterArena.posY, scatterArena.posZ,
            scatterArena.scaleX, scatterArena.scaleY, scatterArena.scaleZ,
            scatterArena.rotY,
            start, end
        );
    });
    composer.version++;
    return total;
}

export function updateDensityLOD(composer, scatterArena, cameraPos) {
    const cx = cameraPos.x || 0;
    const cy = cameraPos.y || 0;
    const cz = cameraPos.z || 0;
    
    composer.visibleCount = _updateLODCullingKernel(
        composer,
        scatterArena.posX, scatterArena.posY, scatterArena.posZ,
        cx, cy, cz,
        scatterArena.active,
        0, scatterArena.count
    );
    return composer.visibleCount;
}

// ============================================================================
// 5. GET / SET DYNAMIC ACCESS
// ============================================================================
export function getComposerParams(composer) {
    return {
        count: composer.count,
        visibleCount: composer.visibleCount,
        precisionBits: composer.precisionBits,
        version: composer.version
    };
}

export function setComposerParams(composer, params) {
    if (params.lodDistances) composer.lodDistances = params.lodDistances;
    if (params.precisionBits && params.precisionBits !== composer.precisionBits) {
        composer.precisionBits = params.precisionBits;
    }
}

export {
    VERSION,
    FILE_NUMBER,
    INSTANCE_COMPOSER_VERSION,
    createInstanceComposer,
    releaseInstanceComposer,
    composeInstancesSync,
    composeInstancesChunkedAsync,
    updateDensityLOD,
    getComposerParams,
    setComposerParams
};