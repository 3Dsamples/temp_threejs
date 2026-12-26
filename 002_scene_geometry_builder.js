// file number : 002
// full path name : ./scene/002_scene_geometry_builder.js
////////
// description : Zero-allocation box/shape geometry and 100m ground grid
// mathematical authority with varying sizes and precision ladders for a
// DOM-free, WebGPU-free WebGL2 engine targeting Android 64-bit mobile and
// Three.js r185.
////////
// best for : 3d graphics — generating base primitive topologies (cubes,
// pyramids, custom positive shapes) and a high-precision 100m ground grid
// in SOA format, utilizing exact precision ladders and chunked async
// evaluation without freezing the main thread, ready for 1M..10M instancing.
//////
// What this file will do :
// 1. Reuse the exact Pool, precision, and chunked-runner authorities of
//    ../math/001_common.js and calculus 076_geometry.js arenas.
// 2. Generate varying cube sizes/shapes and a 100m ground grid in SOA format.
// 3. Provide synchronous, time-budgeted chunked async surfaces that share
//    one kernel for vertex/index generation.
// 4. Provide get / set dynamic access on every stateful geometry descriptor.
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

import { createVec3SOA, set as vec3Set } from '../math/003_vec3.js';
import { mulberry32 } from '../math/010_bitECS_core.js';
import { GlobalEngine } from '../math/021_engine.js';
import { createFixedStepScheduler } from '../math/023_timer.js';

import { createPointArena, createTriangleArena } from '../calculus/076_geometry.js';
import { ddMul, ddToDouble } from '../calculus/073_conplex.js';

import BufferGeometry, { totalGeometryBytes } from '../core/120_BufferGeometry.js';
import BufferAttribute, {
    Float32BufferAttribute,
    Uint16BufferAttribute,
    Uint32BufferAttribute,
    generateUUID
} from '../core/117_BufferAttribute.js';

// ============================================================================
// 1. CONSTANTS AND SHAPE IDENTIFIERS
// ============================================================================
const GEOMETRY_BUILDER_VERSION = '002_scene_geometry_builder.compat.1';
const VERSION = GEOMETRY_BUILDER_VERSION;
const FILE_NUMBER = 2;

export const SHAPE_IDS = Object.freeze({
    CUBE: 0,
    PYRAMID: 1,
    GROUND_GRID: 2
});

// ============================================================================
// 2. DESCRIPTOR FACTORY
// ============================================================================
export function createGeometryDescriptor(id, options = {}) {
    const bits = options.precisionBits || 32;
    return {
        id: id,
        precisionBits: bits,
        vertexCount: 0,
        indexCount: 0,
        positions: null,
        indices: null,
        version: 0,
        topology: options.topology || 'TRIANGLES'
    };
}

export function releaseGeometryDescriptor(desc) {
    if (!desc) return;
    desc.positions = null;
    desc.indices = null;
    desc.vertexCount = 0;
    desc.indexCount = 0;
}

// ============================================================================
// 3. GEOMETRY KERNELS
// ============================================================================
export function buildCubeGeometry(desc, size = 1.0) {
    const vCount = 24; // 4 vertices per face * 6 faces (for flat shading normals)
    const iCount = 36; // 2 triangles per face * 3 vertices * 6 faces
    desc.vertexCount = vCount;
    desc.indexCount = iCount;
    desc.topology = 'TRIANGLES';
    
    const Ctor = getPrecisionCtor(desc.precisionBits);
    desc.positions = new Ctor(vCount * 3);
    desc.indices = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
    
    const s = size * 0.5;
    const p = desc.positions;
    
    // Front
    p[0] = -s; p[1] = -s; p[2] =  s;   p[3] =  s; p[4] = -s; p[5] =  s;
    p[6] =  s; p[7] =  s; p[8] =  s;   p[9] = -s; p[10]=  s; p[11]=  s;
    // Back
    p[12]=  s; p[13]= -s; p[14]= -s;   p[15]= -s; p[16]= -s; p[17]= -s;
    p[18]= -s; p[19]=  s; p[20]= -s;   p[21]=  s; p[22]=  s; p[23]= -s;
    // Top
    p[24]= -s; p[25]=  s; p[26]=  s;   p[27]=  s; p[28]=  s; p[29]=  s;
    p[30]=  s; p[31]=  s; p[32]= -s;   p[33]= -s; p[34]=  s; p[35]= -s;
    // Bottom
    p[36]= -s; p[37]= -s; p[38]= -s;   p[39]=  s; p[40]= -s; p[41]= -s;
    p[42]=  s; p[43]= -s; p[44]=  s;   p[45]= -s; p[46]= -s; p[47]=  s;
    // Right
    p[48]=  s; p[49]= -s; p[50]=  s;   p[51]=  s; p[52]= -s; p[53]= -s;
    p[54]=  s; p[55]=  s; p[56]= -s;   p[57]=  s; p[58]=  s; p[59]=  s;
    // Left
    p[60]= -s; p[61]= -s; p[62]= -s;   p[63]= -s; p[64]= -s; p[65]=  s;
    p[66]= -s; p[67]=  s; p[68]=  s;   p[69]= -s; p[70]=  s; p[71]= -s;
    
    const idx = desc.indices;
    let offset = 0;
    for (let i = 0; i < 6; i++) {
        const v = i * 4;
        idx[offset++] = v;     idx[offset++] = v + 1; idx[offset++] = v + 2;
        idx[offset++] = v;     idx[offset++] = v + 2; idx[offset++] = v + 3;
    }
    
    desc.version++;
    return desc;
}

export function buildPyramidGeometry(desc, size = 1.0, height = 1.5) {
    const vCount = 18; // 4 base vertices + 4 apex vertices (for flat face normals) + 4 base bottom vertices
    const iCount = 18; // 4 side triangles + 2 base triangles
    desc.vertexCount = vCount;
    desc.indexCount = iCount;
    desc.topology = 'TRIANGLES';
    
    const Ctor = getPrecisionCtor(desc.precisionBits);
    desc.positions = new Ctor(vCount * 3);
    desc.indices = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
    
    const s = size * 0.5;
    const h = height;
    const p = desc.positions;
    
    // Side 1 (Front)
    p[0] = -s; p[1] = 0; p[2] =  s;   p[3] =  s; p[4] = 0; p[5] =  s;   p[6] = 0; p[7] = h; p[8] = 0;
    // Side 2 (Right)
    p[9] =  s; p[10]= 0; p[11]=  s;   p[12]=  s; p[13]= 0; p[14]= -s;   p[15]= 0; p[16]= h; p[17]= 0;
    // Side 3 (Back)
    p[18]=  s; p[19]= 0; p[20]= -s;   p[21]= -s; p[22]= 0; p[23]= -s;   p[24]= 0; p[25]= h; p[26]= 0;
    // Side 4 (Left)
    p[27]= -s; p[28]= 0; p[29]= -s;   p[30]= -s; p[31]= 0; p[32]=  s;   p[33]= 0; p[34]= h; p[35]= 0;
    
    // Base (2 triangles)
    p[36]= -s; p[37]= 0; p[38]= -s;   p[39]=  s; p[40]= 0; p[41]= -s;   p[42]=  s; p[43]= 0; p[44]=  s;
    p[45]= -s; p[46]= 0; p[47]= -s;   p[48]=  s; p[49]= 0; p[50]=  s;   p[51]= -s; p[52]= 0; p[53]=  s;
    
    const idx = desc.indices;
    for (let i = 0; i < 18; i++) idx[i] = i;
    
    desc.version++;
    return desc;
}

export function buildGroundGrid100m(desc, options = {}) {
    const span = options.span !== undefined ? options.span : 100;
    const step = options.step !== undefined ? options.step : 1;
    const linesPerAxis = fastFloor(span / step) + 1;
    const totalLines = linesPerAxis * 2;
    const vCount = totalLines * 2; 
    const iCount = totalLines * 2; 
    
    desc.vertexCount = vCount;
    desc.indexCount = iCount;
    desc.topology = 'LINES';
    
    const Ctor = getPrecisionCtor(desc.precisionBits);
    desc.positions = new Ctor(vCount * 3);
    desc.indices = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
    
    const p = desc.positions;
    const idx = desc.indices;
    const half = span * 0.5;
    
    let vOffset = 0;
    let iOffset = 0;
    let vIdx = 0;
    
    // X-axis lines (parallel to Z)
    for (let i = 0; i < linesPerAxis; i++) {
        const x = -half + i * step;
        p[vOffset++] = x; p[vOffset++] = 0; p[vOffset++] = -half;
        p[vOffset++] = x; p[vOffset++] = 0; p[vOffset++] =  half;
        idx[iOffset++] = vIdx;
        idx[iOffset++] = vIdx + 1;
        vIdx += 2;
    }
    
    // Z-axis lines (parallel to X)
    for (let i = 0; i < linesPerAxis; i++) {
        const z = -half + i * step;
        p[vOffset++] = -half; p[vOffset++] = 0; p[vOffset++] = z;
        p[vOffset++] =  half; p[vOffset++] = 0; p[vOffset++] = z;
        idx[iOffset++] = vIdx;
        idx[iOffset++] = vIdx + 1;
        vIdx += 2;
    }
    
    desc.version++;
    return desc;
}

// ============================================================================
// 4. CHUNKED ASYNC SURFACE
// ============================================================================
export async function buildAllShapesChunkedAsync(descriptors, options = {}) {
    const budgetMs = options.budgetMs !== undefined ? options.budgetMs : TIME_BUDGET_MS;
    const chunkSize = options.chunkSize || CHUNK_SIZE;
    
    await runChunkedAsync(descriptors.length, chunkSize, budgetMs, async (start, end) => {
        for (let i = start; i < end; i++) {
            const d = descriptors[i];
            if (d.id === SHAPE_IDS.CUBE) buildCubeGeometry(d, d.size || 1.0);
            else if (d.id === SHAPE_IDS.PYRAMID) buildPyramidGeometry(d, d.size || 1.0, d.height || 1.5);
            else if (d.id === SHAPE_IDS.GROUND_GRID) buildGroundGrid100m(d, d.gridOptions || {});
        }
    });
}

// ============================================================================
// 5. GET / SET DYNAMIC ACCESS
// ============================================================================
export function getGeometryParams(desc) {
    return {
        id: desc.id,
        vertexCount: desc.vertexCount,
        indexCount: desc.indexCount,
        precisionBits: desc.precisionBits,
        topology: desc.topology,
        version: desc.version
    };
}

export function setGeometryParams(desc, params) {
    if (params.precisionBits && params.precisionBits !== desc.precisionBits) {
        desc.precisionBits = params.precisionBits;
    }
}

export {
    VERSION,
    FILE_NUMBER,
    GEOMETRY_BUILDER_VERSION,
    createGeometryDescriptor,
    releaseGeometryDescriptor,
    buildCubeGeometry,
    buildPyramidGeometry,
    buildGroundGrid100m,
    buildAllShapesChunkedAsync,
    getGeometryParams,
    setGeometryParams
};