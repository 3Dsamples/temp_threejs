// file number : 005
// full path name : ./scene/005_scene_world_assembler.js
////////
// description : Main entry point, get/set living dynamic world access,
// real-time parameter tweaking, final renderable integration, and the
// definitive Three.js r185 bridge for HTML deployment.
////////
// best for : 3d graphics — orchestrating the scatter, geometry, instance,
// and culling systems into a single cohesive world descriptor, providing
// real-time parameter tweaking, and seamlessly bridging the SOA data to
// Three.js r185 InstancedMesh and WebGLRenderer without blocking the main
// thread or requiring a build step.
//////
// What this file will do :
// 1. Aggregate all scene subsystems (scatter, geometry, composer, culler).
// 2. Provide get/set living dynamic world access for real-time tweaking.
// 3. Bridge the SOA instance matrices to Three.js r185 InstancedMesh.
// 4. Manage the Three.js r185 WebGLRenderer, Scene, Camera, and render loop.
// license : MIT

import {
    Pool,
    runChunkedAsync,
    yieldToMain,
    TIME_BUDGET_MS,
    CHUNK_SIZE
} from '../math/001_common.js';

import {
    createScatterArena,
    scatterJitteredGrid,
    scatterJitteredGridChunkedAsync,
    getScatterParams,
    setScatterParams
} from './001_scene_scatter_math.js';

import {
    createGeometryDescriptor,
    buildCubeGeometry,
    buildGroundGrid100m,
    SHAPE_IDS
} from './002_scene_geometry_builder.js';

import {
    createInstanceComposer,
    composeInstancesSync,
    updateDensityLOD,
    getComposerParams,
    setComposerParams
} from './003_scene_instance_composer.js';

import {
    createCameraCuller,
    updateCameraProjection,
    updateCameraView,
    cullInstancesSync,
    getCameraParams,
    setCameraParams
} from './004_scene_camera_culler.js';

// ============================================================================
// 1. CONSTANTS AND VERSIONING
// ============================================================================
const WORLD_ASSEMBLER_VERSION = '005_scene_world_assembler.compat.1';
const VERSION = WORLD_ASSEMBLER_VERSION;
const FILE_NUMBER = 5;

// ============================================================================
// 2. WORLD DESCRIPTOR FACTORY
// ============================================================================
export function createWorld(options = {}) {
    const count = options.count !== undefined ? options.count : 100000;
    const precisionBits = options.precisionBits || 32;
    
    const scatterArena = createScatterArena(count, { precisionBits });
    const cubeDesc = createGeometryDescriptor(SHAPE_IDS.CUBE, { precisionBits });
    const gridDesc = createGeometryDescriptor(SHAPE_IDS.GROUND_GRID, { precisionBits });
    const composer = createInstanceComposer(count, { precisionBits });
    const culler = createCameraCuller(count, { precisionBits });

    return {
        scatterArena,
        cubeDesc,
        gridDesc,
        composer,
        culler,
        three: null, 
        running: false,
        version: 0
    };
}

export function releaseWorld(world) {
    if (!world) return;
    if (world.three && world.three.renderer) {
        world.three.renderer.dispose();
    }
    world.scatterArena = null;
    world.cubeDesc = null;
    world.gridDesc = null;
    world.composer = null;
    world.culler = null;
    world.three = null;
}

// ============================================================================
// 3. GENERATION & COMPOSITION
// ============================================================================
export function generateWorldSync(world, scatterOptions = {}) {
    scatterJitteredGrid(world.scatterArena, scatterOptions);
    buildCubeGeometry(world.cubeDesc, 1.0);
    buildGroundGrid100m(world.gridDesc, { span: 100, step: 10 });
    composeInstancesSync(world.composer, world.scatterArena);
    world.version++;
}

export async function generateWorldChunkedAsync(world, scatterOptions = {}) {
    await scatterJitteredGridChunkedAsync(world.scatterArena, scatterOptions);
    buildCubeGeometry(world.cubeDesc, 1.0);
    buildGroundGrid100m(world.gridDesc, { span: 100, step: 10 });
    await composeInstancesChunkedAsync(world.composer, world.scatterArena);
    world.version++;
}

// ============================================================================
// 4. THREE.JS r185 BRIDGE (DOM & CDN INTEGRATION)
// ============================================================================
export async function initThreeJSBridge(world, canvas) {
    // Dynamic import from CDN (allowed by architecture, avoids bundlers)
    const THREE = await import('https://unpkg.com/three@0.185.0/build/three.module.js');
    
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x87ceeb);
    
    const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
    camera.position.set(0, 30, 60);
    camera.lookAt(0, 0, 0);
    
    // Map SOA Geometry to Three.js BufferGeometry
    const cubeGeo = new THREE.BufferGeometry();
    cubeGeo.setAttribute('position', new THREE.BufferAttribute(world.cubeDesc.positions, 3));
    cubeGeo.setIndex(new THREE.BufferAttribute(world.cubeDesc.indices, 1));
    cubeGeo.computeVertexNormals(); // Required for standard material lighting
    
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute('position', new THREE.BufferAttribute(world.gridDesc.positions, 3));
    gridGeo.setIndex(new THREE.BufferAttribute(world.gridDesc.indices, 1));
    
    // PBR Material
    const cubeMat = new THREE.MeshStandardMaterial({ 
        color: 0x22aa88, 
        roughness: 0.6, 
        metalness: 0.2 
    });
    const gridMat = new THREE.LineBasicMaterial({ color: 0x333333 });
    
    // Instanced Mesh setup
    const instancedMesh = new THREE.InstancedMesh(cubeGeo, cubeMat, world.scatterArena.count);
    instancedMesh.frustumCulled = false; // We handle culling manually via SOA
    
    const gridMesh = new THREE.LineSegments(gridGeo, gridMat);
    
    scene.add(instancedMesh);
    scene.add(gridMesh);
    
    // Lighting
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.5);
    dirLight.position.set(50, 100, 50);
    scene.add(dirLight);
    scene.add(new THREE.AmbientLight(0xffffff, 0.4));
    
    world.three = {
        THREE,
        renderer,
        scene,
        camera,
        instancedMesh,
        gridMesh
    };
    
    // Handle Resize
    const onResize = () => {
        if (!world.three) return;
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', onResize);
    
    return world.three;
}

// ============================================================================
// 5. RENDER LOOP & REAL-TIME UPDATES
// ============================================================================
export function updateAndRender(world) {
    if (!world.three) return;
    
    const { camera, instancedMesh, renderer, scene } = world.three;
    
    // 1. Update Camera Culler Frustum Planes
    updateCameraView(world.culler, 
        [camera.position.x, camera.position.y, camera.position.z],
        [0, 0, 0],
        [0, 1, 0]
    );
    
    // 2. Apply Dynamic Density LOD & Culling
    updateDensityLOD(world.composer, world.scatterArena, camera.position);
    cullInstancesSync(world.culler, world.scatterArena);
    
    // 3. Compose TRS into Matrices (SOA)
    composeInstancesSync(world.composer, world.scatterArena);
    
    // 4. Zero-Allocation Upload to Three.js r185
    // Direct memory copy from SOA Float32Array to Three.js InstanceMatrix
    instancedMesh.instanceMatrix.array.set(world.composer.matrices);
    instancedMesh.instanceMatrix.needsUpdate = true;
    
    // Limit draw call to only visible/culled instances
    instancedMesh.count = world.composer.visibleCount; 
    
    // 5. Render
    renderer.render(scene, camera);
}

export function startRenderLoop(world) {
    if (!world.three || world.running) return;
    world.running = true;
    
    const { renderer } = world.three;
    renderer.setAnimationLoop(() => {
        updateAndRender(world);
    });
}

export function stopRenderLoop(world) {
    if (!world.three || !world.running) return;
    world.running = false;
    world.three.renderer.setAnimationLoop(null);
}

// ============================================================================
// 6. GET / SET DYNAMIC ACCESS
// ============================================================================
export function getWorldParams(world) {
    return {
        count: world.scatterArena.count,
        visibleCount: world.composer.visibleCount,
        precisionBits: world.scatterArena.precisionBits,
        version: world.version
    };
}

export function setWorldParams(world, params) {
    if (params.scatterOptions) {
        scatterJitteredGrid(world.scatterArena, params.scatterOptions);
        composeInstancesSync(world.composer, world.scatterArena);
        world.version++;
    }
}

export {
    VERSION,
    FILE_NUMBER,
    WORLD_ASSEMBLER_VERSION,
    createWorld,
    releaseWorld,
    generateWorldSync,
    generateWorldChunkedAsync,
    initThreeJSBridge,
    updateAndRender,
    startRenderLoop,
    stopRenderLoop,
    getWorldParams,
    setWorldParams
};