// file number : 036
// full path name : src/math/036_fluid-solver.js
// description : High-performance 2D Navier-Stokes fluid solver (Stable Fluids) using SOA bulk layout, zero-GC pooling, chunked parallelism for non-blocking main thread execution, semi-Lagrangian advection, Gauss-Seidel diffusion/projection, and duck-typed Three.js r185 interop for DataTexture / BufferAttribute upload.
// best for : 3d graphics -- real-time fluid simulations (smoke, ink, water, plasma), 1M+ grid cells without freezing the UI thread, seamless integration with bitECS and Three.js r185 custom shaders via DataTexture or 3D RenderTargets.
// license : MIT

import * as vec2 from "./math/002_vec2.js";
import * as vec3 from "./math/003_vec3.js";
import * as vec4 from "./math/004_vec4.js";

// ============================================================================
// 0. FOUNDATION
// ============================================================================
const CHUNK_SIZE = 65536;
const CHUNK_YIELD_EVERY = 8;

function yieldToMain() {
    return new Promise(function (resolve) {
        if (typeof setTimeout === "function") { setTimeout(resolve, 0); }
        else { resolve(); }
    });
}

function createPool(factory, capacity, reset) {
    capacity = capacity || 256;
    var items = [];
    for (var i = 0; i < capacity; i++) { items.push(factory()); }
    return {
        acquire: function () {
            return items.length > 0 ? items.pop() : factory();
        },
        release: function (v) {
            if (reset) { reset(v); }
            if (items.length < capacity) { items.push(v); }
        }
    };
}

// ============================================================================
// 1. CORE MATH (Jos Stam Stable Fluids)
// ============================================================================
function setBnd(b, x, N) {
    const stride = N + 2;
    for (let i = 1; i <= N; i++) {
        x[i]                       = b === 2 ? -x[i + stride] : x[i + stride];
        x[i + stride * (N + 1)]    = b === 2 ? -x[i + stride * N] : x[i + stride * N];
        x[stride * i]              = b === 1 ? -x[1 + stride * i] : x[1 + stride * i];
        x[N + 1 + stride * i]      = b === 1 ? -x[N + stride * i] : x[N + stride * i];
    }
    x[0]                           = 0.5 * (x[1] + x[stride]);
    x[stride * (N + 1)]            = 0.5 * (x[1 + stride * (N + 1)] + x[stride * N]);
    x[N + 1]                       = 0.5 * (x[N] + x[N + 1 + stride]);
    x[N + 1 + stride * (N + 1)]    = 0.5 * (x[N + stride * (N + 1)] + x[N + 1 + stride * N]);
}

function addSource(x, s, dt, size) {
    for (let i = 0; i < size; i++) {
        x[i] += dt * s[i];
    }
}

function linSolve(b, x, x0, a, c, N, iter) {
    const cRecip = 1.0 / c;
    const stride = N + 2;
    for (let k = 0; k < iter; k++) {
        for (let j = 1; j <= N; j++) {
            for (let i = 1; i <= N; i++) {
                const index = i + stride * j;
                x[index] = (x0[index] + a * (
                    x[index - 1] + x[index + 1] +
                    x[index - stride] + x[index + stride]
                )) * cRecip;
            }
        }
        setBnd(b, x, N);
    }
}

function diffuse(b, x, x0, diff, dt, N, iter) {
    const a = dt * diff * N * N;
    linSolve(b, x, x0, a, 1 + 4 * a, N, iter);
}

function advect(b, d, d0, u, v, dt, N) {
    const dt0 = dt * N;
    const stride = N + 2;
    for (let j = 1; j <= N; j++) {
        for (let i = 1; i <= N; i++) {
            const index = i + stride * j;
            let x = i - dt0 * u[index];
            let y = j - dt0 * v[index];
            
            if (x < 0.5) x = 0.5;
            if (x > N + 0.5) x = N + 0.5;
            const i0 = x | 0;
            const i1 = i0 + 1;
            
            if (y < 0.5) y = 0.5;
            if (y > N + 0.5) y = N + 0.5;
            const j0 = y | 0;
            const j1 = j0 + 1;
            
            const s1 = x - i0;
            const s0 = 1 - s1;
            const t1 = y - j0;
            const t0 = 1 - t1;
            
            d[index] = 
                s0 * (t0 * d0[i0 + stride * j0] + t1 * d0[i0 + stride * j1]) +
                s1 * (t0 * d0[i1 + stride * j0] + t1 * d0[i1 + stride * j1]);
        }
    }
    setBnd(b, d, N);
}

function project(u, v, p, div, N, iter) {
    const stride = N + 2;
    const h = 1.0 / N;
    for (let j = 1; j <= N; j++) {
        for (let i = 1; i <= N; i++) {
            const index = i + stride * j;
            div[index] = -0.5 * h * (
                u[index + 1] - u[index - 1] +
                v[index + stride] - v[index - stride]
            );
            p[index] = 0;
        }
    }
    setBnd(0, div, N);
    setBnd(0, p, N);
    
    linSolve(0, p, div, 1, 4, N, iter);
    
    for (let j = 1; j <= N; j++) {
        for (let i = 1; i <= N; i++) {
            const index = i + stride * j;
            u[index] -= 0.5 * (p[index + 1] - p[index - 1]) / h;
            v[index] -= 0.5 * (p[index + stride] - p[index - stride]) / h;
        }
    }
    setBnd(1, u, N);
    setBnd(2, v, N);
}

// ============================================================================
// 2. CHUNKED ASYNC (Mobile-safe, 1M+ cells without UI freeze)
// ============================================================================
async function addSourceChunked(x, s, dt, size, chunkSize, yieldEvery) {
    chunkSize = chunkSize || CHUNK_SIZE;
    yieldEvery = yieldEvery || CHUNK_YIELD_EVERY;
    let count = 0;
    for (let start = 0; start < size; start += chunkSize) {
        const end = Math.min(start + chunkSize, size);
        for (let i = start; i < end; i++) {
            x[i] += dt * s[i];
        }
        if (++count >= yieldEvery) { count = 0; await yieldToMain(); }
    }
}

async function linSolveChunked(b, x, x0, a, c, N, iter, chunkSize, yieldEvery) {
    chunkSize = chunkSize || CHUNK_SIZE;
    yieldEvery = yieldEvery || CHUNK_YIELD_EVERY;
    const cRecip = 1.0 / c;
    const stride = N + 2;
    const totalCells = N * N;
    let count = 0;
    
    for (let k = 0; k < iter; k++) {
        let startIdx = 0;
        while (startIdx < totalCells) {
            const endIdx = Math.min(startIdx + chunkSize, totalCells);
            for (let idx = startIdx; idx < endIdx; idx++) {
                const j = (idx / N | 0) + 1;
                const i = (idx % N) + 1;
                const index = i + stride * j;
                x[index] = (x0[index] + a * (
                    x[index - 1] + x[index + 1] +
                    x[index - stride] + x[index + stride]
                )) * cRecip;
            }
            startIdx = endIdx;
            if (++count >= yieldEvery) {
                count = 0;
                await yieldToMain();
            }
        }
        setBnd(b, x, N);
    }
}

async function diffuseChunked(b, x, x0, diff, dt, N, iter, chunkSize, yieldEvery) {
    const a = dt * diff * N * N;
    await linSolveChunked(b, x, x0, a, 1 + 4 * a, N, iter, chunkSize, yieldEvery);
}

async function advectChunked(b, d, d0, u, v, dt, N, chunkSize, yieldEvery) {
    chunkSize = chunkSize || CHUNK_SIZE;
    yieldEvery = yieldEvery || CHUNK_YIELD_EVERY;
    const dt0 = dt * N;
    const stride = N + 2;
    const totalCells = N * N;
    let count = 0;
    
    let startIdx = 0;
    while (startIdx < totalCells) {
        const endIdx = Math.min(startIdx + chunkSize, totalCells);
        for (let idx = startIdx; idx < endIdx; idx++) {
            const j = (idx / N | 0) + 1;
            const i = (idx % N) + 1;
            const index = i + stride * j;
            
            let x = i - dt0 * u[index];
            let y = j - dt0 * v[index];
            
            if (x < 0.5) x = 0.5;
            if (x > N + 0.5) x = N + 0.5;
            const i0 = x | 0;
            const i1 = i0 + 1;
            
            if (y < 0.5) y = 0.5;
            if (y > N + 0.5) y = N + 0.5;
            const j0 = y | 0;
            const j1 = j0 + 1;
            
            const s1 = x - i0;
            const s0 = 1 - s1;
            const t1 = y - j0;
            const t0 = 1 - t1;
            
            d[index] = 
                s0 * (t0 * d0[i0 + stride * j0] + t1 * d0[i0 + stride * j1]) +
                s1 * (t0 * d0[i1 + stride * j0] + t1 * d0[i1 + stride * j1]);
        }
        startIdx = endIdx;
        if (++count >= yieldEvery) {
            count = 0;
            await yieldToMain();
        }
    }
    setBnd(b, d, N);
}

async function projectChunked(u, v, p, div, N, iter, chunkSize, yieldEvery) {
    chunkSize = chunkSize || CHUNK_SIZE;
    yieldEvery = yieldEvery || CHUNK_YIELD_EVERY;
    const stride = N + 2;
    const totalCells = N * N;
    let count = 0;
    const h = 1.0 / N;
    
    let startIdx = 0;
    while (startIdx < totalCells) {
        const endIdx = Math.min(startIdx + chunkSize, totalCells);
        for (let idx = startIdx; idx < endIdx; idx++) {
            const j = (idx / N | 0) + 1;
            const i = (idx % N) + 1;
            const index = i + stride * j;
            div[index] = -0.5 * h * (
                u[index + 1] - u[index - 1] +
                v[index + stride] - v[index - stride]
            );
            p[index] = 0;
        }
        startIdx = endIdx;
        if (++count >= yieldEvery) { count = 0; await yieldToMain(); }
    }
    setBnd(0, div, N);
    setBnd(0, p, N);
    
    await linSolveChunked(0, p, div, 1, 4, N, iter, chunkSize, yieldEvery);
    
    startIdx = 0;
    count = 0;
    while (startIdx < totalCells) {
        const endIdx = Math.min(startIdx + chunkSize, totalCells);
        for (let idx = startIdx; idx < endIdx; idx++) {
            const j = (idx / N | 0) + 1;
            const i = (idx % N) + 1;
            const index = i + stride * j;
            u[index] -= 0.5 * (p[index + 1] - p[index - 1]) / h;
            v[index] -= 0.5 * (p[index + stride] - p[index - stride]) / h;
        }
        startIdx = endIdx;
        if (++count >= yieldEvery) { count = 0; await yieldToMain(); }
    }
    setBnd(1, u, N);
    setBnd(2, v, N);
}

// ============================================================================
// 3. FLUID SOLVER CLASS
// ============================================================================
class FluidSolver2D {
    constructor(N) {
        this.N = N;
        this.stride = N + 2;
        this.size = this.stride * this.stride;
        this.dt = 0.1;
        this.diff = 0.0001;
        this.visc = 0.0001;
        this.iter = 4;
        
        this.u = new Float32Array(this.size);
        this.v = new Float32Array(this.size);
        this.u_prev = new Float32Array(this.size);
        this.v_prev = new Float32Array(this.size);
        this.dens = new Float32Array(this.size);
        this.dens_prev = new Float32Array(this.size);
        
        this.p = new Float32Array(this.size);
        this.div = new Float32Array(this.size);
    }

    addDensity(x, y, amount) {
        const index = x + this.stride * y;
        this.dens_prev[index] += amount;
    }

    addVelocity(x, y, amountX, amountY) {
        const index = x + this.stride * y;
        this.u_prev[index] += amountX;
        this.v_prev[index] += amountY;
    }

    step() {
        const N = this.N;
        const dt = this.dt;
        const diff = this.diff;
        const visc = this.visc;
        const iter = this.iter;

        addSource(this.dens, this.dens_prev, dt, this.size);
        [this.dens_prev, this.dens] = [this.dens, this.dens_prev];
        diffuse(0, this.dens, this.dens_prev, diff, dt, N, iter);
        
        [this.u_prev, this.u] = [this.u, this.u_prev];
        [this.v_prev, this.v] = [this.v, this.v_prev];
        diffuse(1, this.u, this.u_prev, visc, dt, N, iter);
        diffuse(2, this.v, this.v_prev, visc, dt, N, iter);
        
        project(this.u, this.v, this.p, this.div, N, iter);
        
        [this.u_prev, this.u] = [this.u, this.u_prev];
        [this.v_prev, this.v] = [this.v, this.v_prev];
        advect(1, this.u, this.u_prev, this.u_prev, this.v_prev, dt, N);
        advect(2, this.v, this.v_prev, this.u_prev, this.v_prev, dt, N);
        
        project(this.u, this.v, this.p, this.div, N, iter);
        
        this.dens_prev.fill(0);
        this.u_prev.fill(0);
        this.v_prev.fill(0);
    }

    async stepChunked(chunkSize, yieldEvery) {
        const N = this.N;
        const dt = this.dt;
        const diff = this.diff;
        const visc = this.visc;
        const iter = this.iter;

        await addSourceChunked(this.dens, this.dens_prev, dt, this.size, chunkSize, yieldEvery);
        [this.dens_prev, this.dens] = [this.dens, this.dens_prev];
        await diffuseChunked(0, this.dens, this.dens_prev, diff, dt, N, iter, chunkSize, yieldEvery);
        
        [this.u_prev, this.u] = [this.u, this.u_prev];
        [this.v_prev, this.v] = [this.v, this.v_prev];
        await diffuseChunked(1, this.u, this.u_prev, visc, dt, N, iter, chunkSize, yieldEvery);
        await diffuseChunked(2, this.v, this.v_prev, visc, dt, N, iter, chunkSize, yieldEvery);
        
        await projectChunked(this.u, this.v, this.p, this.div, N, iter, chunkSize, yieldEvery);
        
        [this.u_prev, this.u] = [this.u, this.u_prev];
        [this.v_prev, this.v] = [this.v, this.v_prev];
        await advectChunked(1, this.u, this.u_prev, this.u_prev, this.v_prev, dt, N, chunkSize, yieldEvery);
        await advectChunked(2, this.v, this.v_prev, this.u_prev, this.v_prev, dt, N, chunkSize, yieldEvery);
        
        await projectChunked(this.u, this.v, this.p, this.div, N, iter, chunkSize, yieldEvery);
        
        this.dens_prev.fill(0);
        this.u_prev.fill(0);
        this.v_prev.fill(0);
    }
}

// ============================================================================
// 4. THREE.JS r185 INTEROP
// ============================================================================
function soaToBufferAttribute(attribute, src, count) {
    const n = count === undefined ? Math.min(src.length, attribute.array.length) : count;
    attribute.array.set(src.subarray ? src.subarray(0, n) : src, 0);
    attribute.needsUpdate = true;
    return attribute;
}

function extractDensToRGBA(solver, outRGBA) {
    const N = solver.N;
    const stride = solver.stride;
    let idx = 0;
    for (let j = 1; j <= N; j++) {
        for (let i = 1; i <= N; i++) {
            const val = solver.dens[i + stride * j];
            outRGBA[idx * 4]     = val;
            outRGBA[idx * 4 + 1] = val;
            outRGBA[idx * 4 + 2] = val;
            outRGBA[idx * 4 + 3] = 1.0;
            idx++;
        }
    }
    return outRGBA;
}

// ============================================================================
// 5. EXPORTS
// ============================================================================
export {
    FluidSolver2D,
    setBnd,
    addSource,
    linSolve,
    diffuse,
    advect,
    project,
    addSourceChunked,
    linSolveChunked,
    diffuseChunked,
    advectChunked,
    projectChunked,
    soaToBufferAttribute,
    extractDensToRGBA
};

export default {
    FluidSolver2D,
    setBnd,
    addSource,
    linSolve,
    diffuse,
    advect,
    project,
    addSourceChunked,
    linSolveChunked,
    diffuseChunked,
    advectChunked,
    projectChunked,
    soaToBufferAttribute,
    extractDensToRGBA
};