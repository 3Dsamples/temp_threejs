// file number : 056
// full path name : src/math/055_0_pbr-material-fields.js
// description : Complete procedural PBR material-field generation system (native ESM) —
//               albedo, normal, roughness, metalness, AO, curvature, height/displacement,
//               ID masks, splat masks, emissive, opacity/alpha-cutout, clearcoat,
//               clearcoat roughness, sheen, sheen roughness, sheen color, transmission,
//               thickness, IOR, iridescence, iridescence IOR, anisotropy, anisotropy
//               rotation, specular intensity/color, subsurface, subsurface radius,
//               outline width, tangent/bitangent basis support, blue-noise dithering,
//               anime-flat / semi-realistic / realistic-PBR / full-PBR preset blending,
//               full shader/material parameter schema, SOA batch generation for 1M+
//               texels / instances / mesh vertices, chunked async non-blocking
//               generation, zero-GC pooled scratch, live Float16 / Float32 / Float64
//               precision migration, dirty-range three.js r185 BufferAttribute /
//               InstancedBufferAttribute upload, DataTexture authoring, zero-copy
//               transferable worker packets, and deterministic fixed-step progressive
//               material-field streams. Rewritten in the three.js r185 JSM addon style:
//               no strict-mode directive, no CommonJS, no Vite, no Vue, no client
//               bundler, no static-server requirement, and no CDN request. The provided
//               ./math/002..014 SOA stack is imported as the default vector / matrix /
//               quaternion / noise / utility tier, with ./math/044_noise-family.js and
//               ./math/046_blue-noise.js used for high-quality procedural fields and
//               blue-noise dithering.
// best for : 3d graphics — real-time procedural PBR terrain / rock / skin / fabric /
//            metal / plastic / glass / foliage material fields, 1M+ instanced material
//            modulation, texture-splat mask generation, normal / height / curvature /
//            AO field baking, anime flat-shaded to fully realistic PBR blending,
//            Android 64-bit non-blocking material generation, galactic-scale
//            floating-origin-safe world-space field sampling, three.js r185
//            DataTexture / InstancedBufferAttribute streaming, worker offload via
//            transferable packets, and seamless integration with noise, fractal,
//            sampling, blue-noise, and special-function math stacks.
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
import * as noiseFamily from "./math/044_noise-family.js";
import * as blueNoise from "./math/046_blue-noise.js";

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
const UINT32_SCALE = 4294967296;

const CHUNK_SIZE = 32768;
const CHUNK_YIELD_EVERY = 4;
const BUDGET_MS = 6;

const PBR_MAGIC = 0x50425246; // "PBRF"
const PBR_VERSION = 1;
const PBR_HEADER_INTS = 8;
const PBR_HEADER_BYTES = PBR_HEADER_INTS * 4;

const VT_F32 = 0;
const VT_F64 = 1;
const VT_F16 = 2;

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

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function saturate(v) {
  return clamp01(v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const denom = edge1 - edge0;

  if (denom === 0) {
    return x < edge0 ? 0 : 1;
  }

  const t = clamp01((x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

function smootherstep(edge0, edge1, x) {
  const denom = edge1 - edge0;

  if (denom === 0) {
    return x < edge0 ? 0 : 1;
  }

  const t = clamp01((x - edge0) / denom);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function mod1(v) {
  v = v % 1;
  return v < 0 ? v + 1 : v;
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
const _trackedPBRStates = [];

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
      console.error("[056_pbr-material-fields] precision listener failed", error);
    }
  }

  migrateAllPBRStates(precision);
  PBRMaterialScratch.resetWarmPool();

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

function trackPBR(state) {
  if (!state) {
    return state;
  }

  if (_trackedPBRStates.indexOf(state) === -1) {
    _trackedPBRStates.push(state);
  }

  return state;
}

function untrackPBR(state) {
  const index = _trackedPBRStates.indexOf(state);

  if (index !== -1) {
    _trackedPBRStates.splice(index, 1);
  }

  return state;
}

function clearTrackedPBR() {
  _trackedPBRStates.length = 0;
}

function getTrackedPBR() {
  return _trackedPBRStates;
}

function migratePBR(state, targetPrecision) {
  if (!state || typeof state.migrate !== "function") {
    return state;
  }

  state.migrate(targetPrecision);
  return state;
}

function migrateAllPBRStates(targetPrecision) {
  for (let i = 0; i < _trackedPBRStates.length; i++) {
    try {
      _trackedPBRStates[i].migrate(targetPrecision);
    } catch (error) {
      console.error("[056_pbr-material-fields] migration failed for one state", error);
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
// 1. FIELD IDS / NAMES / CHANNELS
// ============================================================================
export const FIELD_ALBEDO = 0;
export const FIELD_NORMAL = 1;
export const FIELD_ROUGHNESS = 2;
export const FIELD_METALNESS = 3;
export const FIELD_AO = 4;
export const FIELD_CURVATURE = 5;
export const FIELD_ID = 6;
export const FIELD_HEIGHT = 7;
export const FIELD_EMISSIVE = 8;
export const FIELD_OPACITY = 9;
export const FIELD_CLEARCOAT = 10;
export const FIELD_CLEARCOAT_ROUGHNESS = 11;
export const FIELD_SHEEN = 12;
export const FIELD_SHEEN_ROUGHNESS = 13;
export const FIELD_SHEEN_COLOR = 14;
export const FIELD_TRANSMISSION = 15;
export const FIELD_THICKNESS = 16;
export const FIELD_IOR = 17;
export const FIELD_IRIDESCENCE = 18;
export const FIELD_IRIDESCENCE_IOR = 19;
export const FIELD_ANISOTROPY = 20;
export const FIELD_ANISOTROPY_ROTATION = 21;
export const FIELD_SPECULAR_INTENSITY = 22;
export const FIELD_SPECULAR_COLOR = 23;
export const FIELD_SUBSURFACE = 24;
export const FIELD_SUBSURFACE_RADIUS = 25;
export const FIELD_MASKS = 26;
export const FIELD_OUTLINE = 27;
export const FIELD_TANGENT = 28;
export const FIELD_BITANGENT = 29;
export const FIELD_COUNT = 30;

export const FIELD_NAMES = [
  "albedo",
  "normal",
  "roughness",
  "metalness",
  "ao",
  "curvature",
  "id",
  "height",
  "emissive",
  "opacity",
  "clearcoat",
  "clearcoatRoughness",
  "sheen",
  "sheenRoughness",
  "sheenColor",
  "transmission",
  "thickness",
  "ior",
  "iridescence",
  "iridescenceIOR",
  "anisotropy",
  "anisotropyRotation",
  "specularIntensity",
  "specularColor",
  "subsurface",
  "subsurfaceRadius",
  "masks",
  "outline",
  "tangent",
  "bitangent"
];

export const FIELD_CHANNELS = [
  3, // albedo
  3, // normal
  1, // roughness
  1, // metalness
  1, // ao
  1, // curvature
  1, // id
  1, // height
  3, // emissive
  1, // opacity
  1, // clearcoat
  1, // clearcoatRoughness
  1, // sheen
  1, // sheenRoughness
  3, // sheenColor
  1, // transmission
  1, // thickness
  1, // ior
  1, // iridescence
  1, // iridescenceIOR
  1, // anisotropy
  1, // anisotropyRotation
  1, // specularIntensity
  3, // specularColor
  1, // subsurface
  3, // subsurfaceRadius
  4, // masks
  1, // outline
  3, // tangent
  3  // bitangent
];

const _FIELD_ID_LOOKUP = {};

(function buildFieldLookup() {
  for (let i = 0; i < FIELD_NAMES.length; i++) {
    _FIELD_ID_LOOKUP[FIELD_NAMES[i]] = i;
  }
})();

function _fieldId(name) {
  const id = _FIELD_ID_LOOKUP[name];
  return id === undefined ? -1 : id;
}

function _fieldName(id) {
  return FIELD_NAMES[id] || "unknown";
}

function _fieldChannels(nameOrId) {
  const id = typeof nameOrId === "number" ? nameOrId : _fieldId(nameOrId);
  return id >= 0 && id < FIELD_CHANNELS.length ? FIELD_CHANNELS[id] : 1;
}

// ============================================================================
// 2. SHADER MODES / MATERIAL PARAMETER SCHEMA / PRESETS
// ============================================================================
export const SHADER_REALISTIC_PBR = 0;
export const SHADER_ANIME_FLAT = 1;
export const SHADER_SEMI_REALISTIC = 2;
export const SHADER_FULL_PBR = 3;
export const SHADER_CUSTOM = 4;

export function resolveShaderMode(mode) {
  if (typeof mode === "number") {
    return mode < SHADER_REALISTIC_PBR ? SHADER_REALISTIC_PBR : (mode > SHADER_CUSTOM ? SHADER_CUSTOM : mode | 0);
  }

  switch (String(mode || "realistic")) {
    case "anime":
    case "animeFlat":
    case "flat":
      return SHADER_ANIME_FLAT;
    case "semi":
    case "semiRealistic":
      return SHADER_SEMI_REALISTIC;
    case "full":
    case "fullPBR":
    case "advanced":
      return SHADER_FULL_PBR;
    case "custom":
      return SHADER_CUSTOM;
    default:
      return SHADER_REALISTIC_PBR;
  }
}

export const PARAM_KEYS = [
  "shaderMode",
  "baseColor",
  "roughness",
  "metalness",
  "aoStrength",
  "normalScale",
  "curvatureScale",
  "displacementScale",
  "emissive",
  "emissiveIntensity",
  "opacity",
  "alphaCutout",
  "clearcoat",
  "clearcoatRoughness",
  "sheen",
  "sheenRoughness",
  "sheenColor",
  "transmission",
  "thickness",
  "ior",
  "iridescence",
  "iridescenceIOR",
  "anisotropy",
  "anisotropyRotation",
  "specularIntensity",
  "specularColor",
  "subsurface",
  "subsurfaceRadius",
  "outlineWidth",
  "macroDetail",
  "ridgeDetail",
  "microDetail",
  "albedoNoise",
  "roughnessVariation",
  "cavityRoughness",
  "edgeRoughnessDrop",
  "edgeTint",
  "cavityTint",
  "posterize",
  "flatNormalQuantization",
  "dither",
  "maskSharpness",
  "regionCount",
  "subregionCount",
  "worleyScale",
  "emissiveCrackThreshold",
  "emissiveCrackWidth",
  "emissiveEdge",
  "cutoutThreshold",
  "heightMin",
  "heightMax"
];

const _PARAM_KEY_LOOKUP = {};

(function buildParamLookup() {
  for (let i = 0; i < PARAM_KEYS.length; i++) {
    _PARAM_KEY_LOOKUP[PARAM_KEYS[i]] = 1;
  }
})();

export const PBR_PARAMETER_SCHEMA = [
  { name: "shaderMode", type: "integer", min: 0, max: 4, def: SHADER_REALISTIC_PBR, group: "surface", description: "Realistic PBR, anime flat, semi-realistic, full advanced PBR, or custom." },
  { name: "baseColor", type: "vec3", min: 0, max: 1, def: [0.5, 0.5, 0.5], group: "albedo", description: "Linear base albedo color." },
  { name: "roughness", type: "float", min: 0, max: 1, def: 0.55, group: "pbr", description: "Base microfacet roughness." },
  { name: "metalness", type: "float", min: 0, max: 1, def: 0.0, group: "pbr", description: "Base metalness mask." },
  { name: "aoStrength", type: "float", min: 0, max: 1, def: 1.0, group: "lighting", description: "Ambient occlusion influence." },
  { name: "normalScale", type: "float", min: 0, max: 8, def: 1.0, group: "normal", description: "Tangent-space normal perturbation strength." },
  { name: "curvatureScale", type: "float", min: 0, max: 16, def: 1.0, group: "geometry", description: "Signed curvature normalization scale." },
  { name: "displacementScale", type: "float", min: -16, max: 16, def: 0.0, group: "geometry", description: "Height field displacement multiplier." },
  { name: "emissive", type: "vec3", min: 0, max: 16, def: [0, 0, 0], group: "emission", description: "Base emissive color." },
  { name: "emissiveIntensity", type: "float", min: 0, max: 64, def: 1.0, group: "emission", description: "Emissive multiplier." },
  { name: "opacity", type: "float", min: 0, max: 1, def: 1.0, group: "alpha", description: "Base opacity." },
  { name: "alphaCutout", type: "boolean", def: false, group: "alpha", description: "Use hard alpha-test cutout instead of blended opacity." },
  { name: "clearcoat", type: "float", min: 0, max: 1, def: 0.0, group: "advanced", description: "Clearcoat layer weight." },
  { name: "clearcoatRoughness", type: "float", min: 0, max: 1, def: 0.1, group: "advanced", description: "Clearcoat roughness." },
  { name: "sheen", type: "float", min: 0, max: 1, def: 0.0, group: "advanced", description: "Fabric sheen layer weight." },
  { name: "sheenRoughness", type: "float", min: 0, max: 1, def: 0.5, group: "advanced", description: "Sheen roughness." },
  { name: "sheenColor", type: "vec3", min: 0, max: 1, def: [1, 1, 1], group: "advanced", description: "Sheen tint color." },
  { name: "transmission", type: "float", min: 0, max: 1, def: 0.0, group: "advanced", description: "Thin-film / glass transmission weight." },
  { name: "thickness", type: "float", min: 0, max: 16, def: 0.01, group: "advanced", description: "Transmission / subsurface thickness." },
  { name: "ior", type: "float", min: 1, max: 3, def: 1.5, group: "advanced", description: "Index of refraction." },
  { name: "iridescence", type: "float", min: 0, max: 1, def: 0.0, group: "advanced", description: "Iridescence layer weight." },
  { name: "iridescenceIOR", type: "float", min: 1, max: 3, def: 1.3, group: "advanced", description: "Iridescence thin-film IOR." },
  { name: "anisotropy", type: "float", min: 0, max: 1, def: 0.0, group: "advanced", description: "Anisotropic BRDF strength." },
  { name: "anisotropyRotation", type: "float", min: 0, max: 1, def: 0.0, group: "advanced", description: "Anisotropy tangent rotation in turns." },
  { name: "specularIntensity", type: "float", min: 0, max: 2, def: 1.0, group: "pbr", description: "Dielectric specular intensity." },
  { name: "specularColor", type: "vec3", min: 0, max: 2, def: [1, 1, 1], group: "pbr", description: "Specular F0 tint." },
  { name: "subsurface", type: "float", min: 0, max: 1, def: 0.0, group: "advanced", description: "Subsurface scattering weight." },
  { name: "subsurfaceRadius", type: "vec3", min: 0, max: 16, def: [0.01, 0.01, 0.01], group: "advanced", description: "RGB subsurface diffusion radius." },
  { name: "outlineWidth", type: "float", min: 0, max: 1, def: 0.0, group: "stylized", description: "Ink / silhouette outline width field." },
  { name: "macroDetail", type: "float", min: 0, max: 4, def: 1.0, group: "noise", description: "Large fBm contribution." },
  { name: "ridgeDetail", type: "float", min: 0, max: 4, def: 0.5, group: "noise", description: "Ridged multifractal contribution." },
  { name: "microDetail", type: "float", min: 0, max: 4, def: 0.25, group: "noise", description: "Micro value / gradient contribution." },
  { name: "albedoNoise", type: "float", min: 0, max: 1, def: 0.1, group: "albedo", description: "High-frequency albedo speckle." },
  { name: "roughnessVariation", type: "float", min: 0, max: 1, def: 0.2, group: "roughness", description: "Micro roughness variation." },
  { name: "cavityRoughness", type: "float", min: 0, max: 1, def: 0.3, group: "roughness", description: "Cavity roughness increase." },
  { name: "edgeRoughnessDrop", type: "float", min: 0, max: 1, def: 0.2, group: "roughness", description: "Edge roughness decrease." },
  { name: "edgeTint", type: "float", min: 0, max: 1, def: 0.2, group: "albedo", description: "Edge highlight tint amount." },
  { name: "cavityTint", type: "float", min: 0, max: 1, def: 0.3, group: "albedo", description: "Cavity darkening amount." },
  { name: "posterize", type: "float", min: 0, max: 32, def: 0, group: "stylized", description: "Albedo / roughness posterize bands. 0 disables." },
  { name: "flatNormalQuantization", type: "float", min: 0, max: 1, def: 0, group: "stylized", description: "Blend toward quantized flat-shading normals." },
  { name: "dither", type: "float", min: 0, max: 1, def: 1, group: "quality", description: "Blue-noise dither amount for quantization / alpha." },
  { name: "maskSharpness", type: "float", min: 0, max: 16, def: 4, group: "masks", description: "Softmax sharpness for 4-channel splat masks." },
  { name: "regionCount", type: "integer", min: 1, max: 256, def: 4, group: "masks", description: "Number of logical material regions." },
  { name: "subregionCount", type: "integer", min: 1, max: 64, def: 1, group: "masks", description: "Subdivision count inside each region for ID variety." },
  { name: "worleyScale", type: "float", min: 0, max: 128, def: 4, group: "noise", description: "Cellular / crack scale." },
  { name: "emissiveCrackThreshold", type: "float", min: 0, max: 1, def: 0.08, group: "emission", description: "Worley boundary threshold for emissive cracks." },
  { name: "emissiveCrackWidth", type: "float", min: 0.001, max: 1, def: 0.04, group: "emission", description: "Crack falloff width." },
  { name: "emissiveEdge", type: "float", min: 0, max: 1, def: 0.0, group: "emission", description: "Curvature-edge emissive boost." },
  { name: "cutoutThreshold", type: "float", min: 0, max: 1, def: 0.0, group: "alpha", description: "Alpha cutout threshold. 0 disables cutout." },
  { name: "heightMin", type: "float", min: -16, max: 16, def: 0, group: "geometry", description: "Output height range minimum." },
  { name: "heightMax", type: "float", min: -16, max: 16, def: 1, group: "geometry", description: "Output height range maximum." }
];

const REALISTIC_PBR = {
  shaderMode: SHADER_REALISTIC_PBR,
  baseColor: [0.52, 0.50, 0.47],
  roughness: 0.58,
  metalness: 0.0,
  aoStrength: 1.0,
  normalScale: 1.0,
  curvatureScale: 1.0,
  displacementScale: 0.0,
  emissive: [0, 0, 0],
  emissiveIntensity: 1.0,
  opacity: 1.0,
  alphaCutout: false,
  clearcoat: 0.0,
  clearcoatRoughness: 0.1,
  sheen: 0.0,
  sheenRoughness: 0.5,
  sheenColor: [1, 1, 1],
  transmission: 0.0,
  thickness: 0.01,
  ior: 1.5,
  iridescence: 0.0,
  iridescenceIOR: 1.3,
  anisotropy: 0.0,
  anisotropyRotation: 0.0,
  specularIntensity: 1.0,
  specularColor: [1, 1, 1],
  subsurface: 0.0,
  subsurfaceRadius: [0.01, 0.01, 0.01],
  outlineWidth: 0.0,
  macroDetail: 1.0,
  ridgeDetail: 0.45,
  microDetail: 0.22,
  albedoNoise: 0.10,
  roughnessVariation: 0.22,
  cavityRoughness: 0.30,
  edgeRoughnessDrop: 0.20,
  edgeTint: 0.18,
  cavityTint: 0.30,
  posterize: 0,
  flatNormalQuantization: 0,
  dither: 1.0,
  maskSharpness: 4.0,
  regionCount: 4,
  subregionCount: 1,
  worleyScale: 4.0,
  emissiveCrackThreshold: 0.08,
  emissiveCrackWidth: 0.04,
  emissiveEdge: 0.0,
  cutoutThreshold: 0.0,
  heightMin: 0.0,
  heightMax: 1.0
};

const ANIME_FLAT = {
  shaderMode: SHADER_ANIME_FLAT,
  baseColor: [0.72, 0.54, 0.42],
  roughness: 0.78,
  metalness: 0.0,
  aoStrength: 0.55,
  normalScale: 0.35,
  curvatureScale: 1.4,
  displacementScale: 0.0,
  emissive: [0, 0, 0],
  emissiveIntensity: 1.0,
  opacity: 1.0,
  alphaCutout: false,
  clearcoat: 0.08,
  clearcoatRoughness: 0.18,
  sheen: 0.18,
  sheenRoughness: 0.62,
  sheenColor: [1, 0.95, 0.88],
  transmission: 0.0,
  thickness: 0.01,
  ior: 1.45,
  iridescence: 0.0,
  iridescenceIOR: 1.25,
  anisotropy: 0.0,
  anisotropyRotation: 0.0,
  specularIntensity: 0.22,
  specularColor: [1, 1, 1],
  subsurface: 0.0,
  subsurfaceRadius: [0.01, 0.01, 0.01],
  outlineWidth: 0.035,
  macroDetail: 0.75,
  ridgeDetail: 0.18,
  microDetail: 0.08,
  albedoNoise: 0.04,
  roughnessVariation: 0.08,
  cavityRoughness: 0.10,
  edgeRoughnessDrop: 0.05,
  edgeTint: 0.35,
  cavityTint: 0.22,
  posterize: 4,
  flatNormalQuantization: 0.72,
  dither: 1.0,
  maskSharpness: 8.0,
  regionCount: 4,
  subregionCount: 1,
  worleyScale: 3.0,
  emissiveCrackThreshold: 0.05,
  emissiveCrackWidth: 0.025,
  emissiveEdge: 0.12,
  cutoutThreshold: 0.0,
  heightMin: 0.0,
  heightMax: 1.0
};

const SEMI_REALISTIC = {
  shaderMode: SHADER_SEMI_REALISTIC,
  baseColor: [0.58, 0.55, 0.50],
  roughness: 0.62,
  metalness: 0.02,
  aoStrength: 0.85,
  normalScale: 0.85,
  curvatureScale: 1.1,
  displacementScale: 0.0,
  emissive: [0, 0, 0],
  emissiveIntensity: 1.0,
  opacity: 1.0,
  alphaCutout: false,
  clearcoat: 0.03,
  clearcoatRoughness: 0.22,
  sheen: 0.06,
  sheenRoughness: 0.58,
  sheenColor: [1, 0.98, 0.94],
  transmission: 0.0,
  thickness: 0.012,
  ior: 1.48,
  iridescence: 0.0,
  iridescenceIOR: 1.28,
  anisotropy: 0.02,
  anisotropyRotation: 0.0,
  specularIntensity: 0.75,
  specularColor: [1, 1, 1],
  subsurface: 0.02,
  subsurfaceRadius: [0.012, 0.010, 0.008],
  outlineWidth: 0.008,
  macroDetail: 0.95,
  ridgeDetail: 0.35,
  microDetail: 0.16,
  albedoNoise: 0.08,
  roughnessVariation: 0.16,
  cavityRoughness: 0.22,
  edgeRoughnessDrop: 0.14,
  edgeTint: 0.24,
  cavityTint: 0.26,
  posterize: 2,
  flatNormalQuantization: 0.28,
  dither: 1.0,
  maskSharpness: 5.5,
  regionCount: 4,
  subregionCount: 1,
  worleyScale: 4.0,
  emissiveCrackThreshold: 0.07,
  emissiveCrackWidth: 0.035,
  emissiveEdge: 0.04,
  cutoutThreshold: 0.0,
  heightMin: 0.0,
  heightMax: 1.0
};

const FULL_PBR_ADVANCED = {
  shaderMode: SHADER_FULL_PBR,
  baseColor: [0.50, 0.50, 0.50],
  roughness: 0.42,
  metalness: 0.15,
  aoStrength: 1.0,
  normalScale: 1.25,
  curvatureScale: 1.35,
  displacementScale: 0.02,
  emissive: [0.02, 0.015, 0.01],
  emissiveIntensity: 1.0,
  opacity: 1.0,
  alphaCutout: false,
  clearcoat: 0.35,
  clearcoatRoughness: 0.08,
  sheen: 0.12,
  sheenRoughness: 0.45,
  sheenColor: [0.95, 0.98, 1.0],
  transmission: 0.08,
  thickness: 0.035,
  ior: 1.52,
  iridescence: 0.18,
  iridescenceIOR: 1.35,
  anisotropy: 0.12,
  anisotropyRotation: 0.12,
  specularIntensity: 1.0,
  specularColor: [1, 1, 1],
  subsurface: 0.08,
  subsurfaceRadius: [0.025, 0.018, 0.012],
  outlineWidth: 0.0,
  macroDetail: 1.0,
  ridgeDetail: 0.65,
  microDetail: 0.35,
  albedoNoise: 0.14,
  roughnessVariation: 0.30,
  cavityRoughness: 0.38,
  edgeRoughnessDrop: 0.28,
  edgeTint: 0.22,
  cavityTint: 0.36,
  posterize: 0,
  flatNormalQuantization: 0,
  dither: 1.0,
  maskSharpness: 6.0,
  regionCount: 4,
  subregionCount: 2,
  worleyScale: 6.0,
  emissiveCrackThreshold: 0.06,
  emissiveCrackWidth: 0.03,
  emissiveEdge: 0.08,
  cutoutThreshold: 0.0,
  heightMin: 0.0,
  heightMax: 1.0
};

export const MATERIAL_PRESETS = {
  realisticPBR: REALISTIC_PBR,
  animeFlat: ANIME_FLAT,
  semiRealistic: SEMI_REALISTIC,
  fullPBR: FULL_PBR_ADVANCED,
  custom: REALISTIC_PBR
};

function _cloneParamValue(v) {
  if (_isArr(v)) {
    const out = new Array(v.length);

    for (let i = 0; i < v.length; i++) {
      out[i] = safeNumber(v[i], 0);
    }

    return out;
  }

  if (typeof v === "boolean") {
    return v;
  }

  if (typeof v === "string") {
    return v;
  }

  return safeNumber(v, 0);
}

function _cloneParams(src) {
  const out = {};

  for (let i = 0; i < PARAM_KEYS.length; i++) {
    const key = PARAM_KEYS[i];
    out[key] = _cloneParamValue(src[key]);
  }

  return out;
}

function _assignParams(dst, src) {
  if (!dst || !src) {
    return dst;
  }

  for (const key in src) {
    if (!_PARAM_KEY_LOOKUP[key]) {
      continue;
    }

    dst[key] = _cloneParamValue(src[key]);
  }

  return dst;
}

function _resolvePreset(options) {
  options = options || {};

  if (options.preset && typeof options.preset === "object") {
    return options.preset;
  }

  if (typeof options.preset === "string" && MATERIAL_PRESETS[options.preset]) {
    return MATERIAL_PRESETS[options.preset];
  }

  const mode = resolveShaderMode(options.shaderMode);

  if (mode === SHADER_ANIME_FLAT) {
    return ANIME_FLAT;
  }

  if (mode === SHADER_SEMI_REALISTIC) {
    return SEMI_REALISTIC;
  }

  if (mode === SHADER_FULL_PBR) {
    return FULL_PBR_ADVANCED;
  }

  return REALISTIC_PBR;
}

export function createMaterialParameters(options) {
  options = options || {};
  const preset = _resolvePreset(options);
  const out = _cloneParams(preset);

  if (options.material) {
    _assignParams(out, options.material);
  }

  if (options.params) {
    _assignParams(out, options.params);
  }

  _assignParams(out, options);

  out.shaderMode = resolveShaderMode(out.shaderMode);
  out.regionCount = Math.max(1, safeNumber(out.regionCount, 4) | 0);
  out.subregionCount = Math.max(1, safeNumber(out.subregionCount, 1) | 0);
  out.posterize = Math.max(0, safeNumber(out.posterize, 0));
  out.dither = clamp01(safeNumber(out.dither, 1));

  return out;
}

export function blendMaterialParameters(a, b, t) {
  const pa = a || REALISTIC_PBR;
  const pb = b || REALISTIC_PBR;
  const tt = clamp01(safeNumber(t, 0.5));
  const out = {};

  for (let i = 0; i < PARAM_KEYS.length; i++) {
    const key = PARAM_KEYS[i];
    const va = pa[key];
    const vb = pb[key];

    if (_isArr(va) && _isArr(vb)) {
      const n = Math.max(va.length, vb.length);
      const arr = new Array(n);

      for (let j = 0; j < n; j++) {
        arr[j] = lerp(safeNumber(va[j], 0), safeNumber(vb[j], 0), tt);
      }

      out[key] = arr;
      continue;
    }

    if (typeof va === "boolean" || typeof vb === "boolean") {
      out[key] = tt < 0.5 ? !!va : !!vb;
      continue;
    }

    if (key === "shaderMode") {
      out[key] = tt < 0.33 ? resolveShaderMode(va) : (tt < 0.66 ? resolveShaderMode(vb) : SHADER_CUSTOM);
      continue;
    }

    out[key] = lerp(safeNumber(va, 0), safeNumber(vb, 0), tt);
  }

  out.shaderMode = resolveShaderMode(out.shaderMode);
  return out;
}

export function blendMaterialPresetWeights(weights) {
  weights = weights || {};

  const wr = clamp01(safeNumber(weights.realistic, 0));
  const wa = clamp01(safeNumber(weights.anime, 0));
  const ws = clamp01(safeNumber(weights.semi, 0));
  const wf = clamp01(safeNumber(weights.full, 0));
  const sum = wr + wa + ws + wf;

  if (sum <= EPS) {
    return _cloneParams(REALISTIC_PBR);
  }

  const nr = wr / sum;
  const na = wa / sum;
  const ns = ws / sum;
  const nf = wf / sum;

  let out = _cloneParams(REALISTIC_PBR);
  out = blendMaterialParameters(out, ANIME_FLAT, na / Math.max(EPS, na + nr));
  out = blendMaterialParameters(out, SEMI_REALISTIC, ns / Math.max(EPS, ns + 1));
  out = blendMaterialParameters(out, FULL_PBR_ADVANCED, nf / Math.max(EPS, nf + 1));

  out.shaderMode = resolveShaderMode(weights.shaderMode || (na > 0.5 ? SHADER_ANIME_FLAT : (ns > 0.5 ? SHADER_SEMI_REALISTIC : (nf > 0.5 ? SHADER_FULL_PBR : SHADER_REALISTIC_PBR))));
  return out;
}

// ============================================================================
// 3. MODULE SCRATCH
// ============================================================================
const _pos3 = new Float64Array(3);
const _nrm3 = new Float64Array(3);
const _tan3 = new Float64Array(3);
const _uv2 = new Float64Array(2);
const _warp3 = new Float64Array(3);
const _color3 = new Float64Array(3);
const _normalWorld3 = new Float64Array(3);
const _tbn9 = new Float64Array(9);
const _mask4 = new Float64Array(4);
const _worleyOut4 = new Float64Array(4);
const _worleyScratch7 = new Float64Array(7);
const _ds2 = new Float64Array(2);
const _tmp3 = new Float64Array(3);

// ============================================================================
// 4. HASH / FALLBACK NOISE
// ============================================================================
function hashUint32(x) {
  x = (x >>> 0) ^ 61;
  x ^= x >>> 16;
  x = Math.imul(x, 9);
  x ^= x >>> 4;
  x = Math.imul(x, 0x27d4eb2d);
  x ^= x >>> 15;
  return x >>> 0;
}

function hash3(x, y, z, seed) {
  let h = Math.imul(x | 0, 0x27d4eb2d);
  h ^= Math.imul(y | 0, 0x165667b1);
  h ^= Math.imul(z | 0, 0x9e3779b1);
  h ^= Math.imul(seed | 0, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return h >>> 0;
}

function hash01_3(x, y, z, seed) {
  return (hash3(x, y, z, seed) >>> 0) / UINT32_SCALE;
}

function hashSalt(x, y, z, salt) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^
          Math.imul(z | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / UINT32_SCALE;
}

function cellId3(x, y, z) {
  return ((Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791)) >>> 0);
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function _valueNoise3Fallback(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = fade(xf), v = fade(yf), w = fade(zf);

  const c000 = hash01_3(xi, yi, zi, 0);
  const c100 = hash01_3(xi + 1, yi, zi, 0);
  const c010 = hash01_3(xi, yi + 1, zi, 0);
  const c110 = hash01_3(xi + 1, yi + 1, zi, 0);
  const c001 = hash01_3(xi, yi, zi + 1, 0);
  const c101 = hash01_3(xi + 1, yi, zi + 1, 0);
  const c011 = hash01_3(xi, yi + 1, zi + 1, 0);
  const c111 = hash01_3(xi + 1, yi + 1, zi + 1, 0);

  const x00 = lerp(c000, c100, u);
  const x10 = lerp(c010, c110, u);
  const x01 = lerp(c001, c101, u);
  const x11 = lerp(c011, c111, u);

  return (lerp(lerp(x00, x10, v), lerp(x01, x11, v), w) * 2 - 1);
}

function _fbm3Fallback(x, y, z, octaves, lacunarity, gain) {
  const oct = Math.max(1, safeNumber(octaves, 4) | 0);
  const lac = safeNumber(lacunarity, 2);
  const g = safeNumber(gain, 0.5);

  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;

  for (let i = 0; i < oct; i++) {
    sum += amp * _valueNoise3Fallback(x * freq, y * freq, z * freq);
    norm += amp;
    freq *= lac;
    amp *= g;
  }

  return norm > EPS ? sum / norm : 0;
}

function _ridged3Fallback(x, y, z, octaves, lacunarity, gain) {
  const oct = Math.max(1, safeNumber(octaves, 4) | 0);
  const lac = safeNumber(lacunarity, 2);
  const g = safeNumber(gain, 0.5);

  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;

  for (let i = 0; i < oct; i++) {
    const n = _valueNoise3Fallback(x * freq, y * freq, z * freq);
    const r = 1 - (n < 0 ? -n : n);
    sum += amp * r * r;
    norm += amp;
    freq *= lac;
    amp *= g;
  }

  return norm > EPS ? sum / norm : 0;
}

function _worley3FallbackInto(out4, x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let f1 = Infinity;
  let f2 = Infinity;
  let id = 0;

  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = xi + dx, cy = yi + dy, cz = zi + dz;
        const fx = cx + hashSalt(cx, cy, cz, 0x1b873593);
        const fy = cy + hashSalt(cx, cy, cz, 0x85ebca6b);
        const fz = cz + hashSalt(cx, cy, cz, 0xc2b2ae35);
        const ddx = x - fx, ddy = y - fy, ddz = z - fz;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;

        if (d2 < f1) {
          f2 = f1;
          f1 = d2;
          id = cellId3(cx, cy, cz);
        } else if (d2 < f2) {
          f2 = d2;
        }
      }
    }
  }

  const d1 = f1 === Infinity ? 0 : Math.sqrt(f1);
  const d2 = f2 === Infinity ? d1 : Math.sqrt(f2);

  out4[0] = d1;
  out4[1] = d2;
  out4[2] = d2 - d1;
  out4[3] = id;
  return out4;
}

const NF = noiseFamily || {};

const _nfFbm3D = typeof NF.fbm3D === "function" ? NF.fbm3D : _fbm3Fallback;
const _nfRidged3D = typeof NF.ridged3D === "function" ? NF.ridged3D : _ridged3Fallback;
const _nfValue3D = typeof NF.value3D === "function" ? NF.value3D : _valueNoise3Fallback;
const _nfPerlin3D = typeof NF.perlin3D === "function" ? NF.perlin3D : _valueNoise3Fallback;
const _nfWorley3DInfoInto = typeof NF.worley3DInfoInto === "function" ? NF.worley3DInfoInto : null;

function _fbm3(x, y, z, octaves, lacunarity, gain) {
  return _nfFbm3D(x, y, z, octaves, lacunarity, gain);
}

function _ridged3(x, y, z, octaves, lacunarity, gain) {
  return _nfRidged3D(x, y, z, octaves, lacunarity, gain);
}

function _value3(x, y, z) {
  return _nfValue3D(x, y, z);
}

function _perlin3(x, y, z) {
  return _nfPerlin3D(x, y, z);
}

function _worleyInfoInto(out4, x, y, z) {
  if (_nfWorley3DInfoInto) {
    _nfWorley3DInfoInto(_worleyScratch7, x, y, z);
    out4[0] = _worleyScratch7[0];
    out4[1] = _worleyScratch7[1];
    out4[2] = _worleyScratch7[1] - _worleyScratch7[0];
    out4[3] = _worleyScratch7[3];
    return out4;
  }

  return _worley3FallbackInto(out4, x, y, z);
}

function _warpVectorInto(out3, x, y, z, strength, octaves, lacunarity, gain, seed) {
  const s = safeNumber(strength, 0);

  if (s <= EPS) {
    out3[0] = 0;
    out3[1] = 0;
    out3[2] = 0;
    return out3;
  }

  const sx = x + 5.2 + seed * 0.001;
  const sy = y + 1.3;
  const sz = z + 2.9;

  out3[0] = s * _fbm3(sx, sy, sz, octaves, lacunarity, gain);
  out3[1] = s * _fbm3(x - 3.7, y + 7.9, z - 1.1 + seed * 0.002, octaves, lacunarity, gain);
  out3[2] = s * _fbm3(x + 1.1, y - 2.3, z + 8.7 + seed * 0.003, octaves, lacunarity, gain);

  return out3;
}

// ============================================================================
// 5. DOUBLE-SINGLE COORD BRIDGE
// ============================================================================
function _dsAddInto(out2, a, b) {
  const s = a + b;
  const bb = s - a;
  out2[0] = s;
  out2[1] = (a - (s - bb)) + (b - bb);
  return out2;
}

function _dsSubInto(out2, aHi, aLo, bHi, bLo) {
  const b = -bHi;
  const s = aHi + b;
  const bb = s - aHi;
  const e = (aHi - (s - bb)) + (b - bb);
  const lo = e + (aLo - bLo);
  const hi = s + lo;
  const v = hi - s;
  out2[0] = hi;
  out2[1] = (s - (hi - v)) + (lo - v);
  return out2;
}

function _coordFromPosition(access, i, gen, out3) {
  let px = 0;
  let py = 0;
  let pz = 0;

  if (access.posSOA) {
    px = access.positions.x[i];
    py = access.positions.y[i];
    pz = access.positions.z[i];
  } else if (access.positions) {
    const o = i * access.posStride;
    px = access.positions[o];
    py = access.positions[o + 1];
    pz = access.posStride > 2 ? access.positions[o + 2] : 0;
  }

  if (gen.useDoubleCoordinates && gen.originHi && gen.originLo) {
    _dsSubInto(_ds2, px, 0, gen.originHi[0], gen.originLo[0]);
    out3[0] = (_ds2[0] + _ds2[1]) * gen.coordScale;

    _dsSubInto(_ds2, py, 0, gen.originHi[1], gen.originLo[1]);
    out3[1] = (_ds2[0] + _ds2[1]) * gen.coordScale;

    _dsSubInto(_ds2, pz, 0, gen.originHi[2], gen.originLo[2]);
    out3[2] = (_ds2[0] + _ds2[1]) * gen.coordScale;

    return out3;
  }

  out3[0] = (px - gen.originX) * gen.coordScale;
  out3[1] = (py - gen.originY) * gen.coordScale;
  out3[2] = (pz - gen.originZ) * gen.coordScale;

  return out3;
}

// ============================================================================
// 6. BLUE-NOISE DITHER
// ============================================================================
const BN = blueNoise || {};
const _bnVanDerCorput = typeof BN.vanDerCorput === "function" ? BN.vanDerCorput : null;
const DITHER_SIZE = 256;

function _blueNoiseScalar(ix, iy, seed) {
  const idx = ((iy & (DITHER_SIZE - 1)) << 8) | (ix & (DITHER_SIZE - 1));

  if (_bnVanDerCorput) {
    return _bnVanDerCorput(idx, 2, seed);
  }

  return hash01_3(ix, iy, seed | 0, 0);
}

function _quantize(v, bands, ditherValue, ditherAmount) {
  if (bands <= 1) {
    return v;
  }

  const scaled = v * bands + (ditherValue - 0.5) * ditherAmount;
  return clamp01(Math.round(scaled) / bands);
}

// ============================================================================
// 7. TBN / NORMAL HELPERS
// ============================================================================
function _normalize3(out, x, y, z) {
  const l = Math.sqrt(x * x + y * y + z * z);

  if (l < EPS) {
    out[0] = 0;
    out[1] = 1;
    out[2] = 0;
    return out;
  }

  const inv = 1 / l;
  out[0] = x * inv;
  out[1] = y * inv;
  out[2] = z * inv;
  return out;
}

function _basisFromNormalInto(out9, nx, ny, nz) {
  let len = Math.sqrt(nx * nx + ny * ny + nz * nz);

  if (len < EPS) {
    nx = 0;
    ny = 1;
    nz = 0;
    len = 1;
  }

  const inv = 1 / len;
  nx *= inv;
  ny *= inv;
  nz *= inv;

  let ux = 0;
  let uy = 0;
  let uz = 1;

  if (Math.abs(nz) > 0.999) {
    ux = 1;
    uy = 0;
    uz = 0;
  }

  let tx = ny * uz - nz * uy;
  let ty = nz * ux - nx * uz;
  let tz = nx * uy - ny * ux;
  let tl = Math.sqrt(tx * tx + ty * ty + tz * tz);

  if (tl < EPS) {
    tx = 1;
    ty = 0;
    tz = 0;
    tl = 1;
  }

  const tinv = 1 / tl;
  tx *= tinv;
  ty *= tinv;
  tz *= tinv;

  const bx = ny * tz - nz * ty;
  const by = nz * tx - nx * tz;
  const bz = nx * ty - ny * tx;

  out9[0] = tx;
  out9[1] = ty;
  out9[2] = tz;
  out9[3] = bx;
  out9[4] = by;
  out9[5] = bz;
  out9[6] = nx;
  out9[7] = ny;
  out9[8] = nz;

  return out9;
}

function _tbnFromTangentInto(out9, nx, ny, nz, tx, ty, tz) {
  let nlen = Math.sqrt(nx * nx + ny * ny + nz * nz);

  if (nlen < EPS) {
    return _basisFromNormalInto(out9, 0, 1, 0);
  }

  const ninv = 1 / nlen;
  nx *= ninv;
  ny *= ninv;
  nz *= ninv;

  let tlen = Math.sqrt(tx * tx + ty * ty + tz * tz);

  if (tlen < EPS) {
    return _basisFromNormalInto(out9, nx, ny, nz);
  }

  const tinv = 1 / tlen;
  tx *= tinv;
  ty *= tinv;
  tz *= tinv;

  const dot = tx * nx + ty * ny + tz * nz;
  tx -= nx * dot;
  ty -= ny * dot;
  tz -= nz * dot;

  tlen = Math.sqrt(tx * tx + ty * ty + tz * tz);

  if (tlen < EPS) {
    return _basisFromNormalInto(out9, nx, ny, nz);
  }

  const reinvt = 1 / tlen;
  tx *= reinvt;
  ty *= reinvt;
  tz *= reinvt;

  const bx = ny * tz - nz * ty;
  const by = nz * tx - nx * tz;
  const bz = nx * ty - ny * tx;

  out9[0] = tx;
  out9[1] = ty;
  out9[2] = tz;
  out9[3] = bx;
  out9[4] = by;
  out9[5] = bz;
  out9[6] = nx;
  out9[7] = ny;
  out9[8] = nz;

  return out9;
}

function _getTBN(access, i, out9) {
  let nx = 0;
  let ny = 1;
  let nz = 0;

  if (access.normalSOA) {
    nx = access.normals.x[i];
    ny = access.normals.y[i];
    nz = access.normals.z[i];
  } else if (access.normals) {
    const o = i * access.normalStride;
    nx = access.normals[o];
    ny = access.normals[o + 1];
    nz = access.normalStride > 2 ? access.normals[o + 2] : 0;
  }

  _nrm3[0] = nx;
  _nrm3[1] = ny;
  _nrm3[2] = nz;

  if (access.tangentSOA) {
    _tan3[0] = access.tangents.x[i];
    _tan3[1] = access.tangents.y[i];
    _tan3[2] = access.tangents.z[i];
    return _tbnFromTangentInto(out9, nx, ny, nz, _tan3[0], _tan3[1], _tan3[2]);
  }

  if (access.tangents) {
    const o = i * access.tangentStride;
    _tan3[0] = access.tangents[o];
    _tan3[1] = access.tangents[o + 1];
    _tan3[2] = access.tangentStride > 2 ? access.tangents[o + 2] : 0;
    return _tbnFromTangentInto(out9, nx, ny, nz, _tan3[0], _tan3[1], _tan3[2]);
  }

  return _basisFromNormalInto(out9, nx, ny, nz);
}

function _transformTangentNormalToWorld(out3, tbn9, dx, dy, dz) {
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);

  if (len < EPS) {
    out3[0] = tbn9[6];
    out3[1] = tbn9[7];
    out3[2] = tbn9[8];
    return out3;
  }

  const inv = 1 / len;
  dx *= inv;
  dy *= inv;
  dz *= inv;

  out3[0] = tbn9[0] * dx + tbn9[3] * dy + tbn9[6] * dz;
  out3[1] = tbn9[1] * dx + tbn9[4] * dy + tbn9[7] * dz;
  out3[2] = tbn9[2] * dx + tbn9[5] * dy + tbn9[8] * dz;

  return _normalize3(out3, out3[0], out3[1], out3[2]);
}

// ============================================================================
// 8. HEIGHT / MASK / COLOR HELPERS
// ============================================================================
function _heightAt(x, y, z, params, gen) {
  _warp3[0] = 0;
  _warp3[1] = 0;
  _warp3[2] = 0;

  if (gen.warpStrength > EPS) {
    _warpVectorInto(_warp3, x, y, z, gen.warpStrength, gen.warpOctaves, gen.lacunarity, gen.gain, gen.seed);
  }

  const wx = x + _warp3[0];
  const wy = y + _warp3[1];
  const wz = z + _warp3[2];

  const macro = _fbm3(wx * gen.macroScale, wy * gen.macroScale, wz * gen.macroScale, gen.macroOctaves, gen.lacunarity, gen.gain);
  const ridge = _ridged3(wx * gen.ridgeScale, wy * gen.ridgeScale, wz * gen.ridgeScale, gen.ridgeOctaves, gen.lacunarity, gen.gain);
  const micro = _value3(wx * gen.microScale + gen.seed * 0.017, wy * gen.microScale, wz * gen.microScale);

  const dm = Math.max(0, safeNumber(params.macroDetail, 1));
  const dr = Math.max(0, safeNumber(params.ridgeDetail, 0.5));
  const dg = Math.max(0, safeNumber(params.microDetail, 0.25));
  const sum = dm + dr + dg;

  let h = (clamp01(macro * 0.5 + 0.5) * dm) + (clamp01(ridge) * dr) + (clamp01(micro * 0.5 + 0.5) * dg);

  if (sum > EPS) {
    h /= sum;
  }

  return clamp01(h);
}

function _regionMasksInto(out4, x, y, z, gen) {
  const s = gen.seed;
  const sharp = Math.max(0.001, gen.maskSharpness);

  const n0 = _fbm3(x * gen.regionScale + 11.1 + s * 0.001, y * gen.regionScale, z * gen.regionScale, gen.regionOctaves, gen.lacunarity, gen.gain);
  const n1 = _fbm3(x * gen.regionScale + 37.7 + s * 0.002, y * gen.regionScale + 19.3, z * gen.regionScale, gen.regionOctaves, gen.lacunarity, gen.gain);
  const n2 = _fbm3(x * gen.regionScale + 73.1 + s * 0.003, y * gen.regionScale + 41.9, z * gen.regionScale + 13.7, gen.regionOctaves, gen.lacunarity, gen.gain);
  const n3 = _fbm3(x * gen.regionScale + 91.3 + s * 0.004, y * gen.regionScale + 67.1, z * gen.regionScale + 29.3, gen.regionOctaves, gen.lacunarity, gen.gain);

  const v0 = Math.exp(sharp * (clamp01(n0 * 0.5 + 0.5) - 0.5));
  const v1 = Math.exp(sharp * (clamp01(n1 * 0.5 + 0.5) - 0.5));
  const v2 = Math.exp(sharp * (clamp01(n2 * 0.5 + 0.5) - 0.5));
  const v3 = Math.exp(sharp * (clamp01(n3 * 0.5 + 0.5) - 0.5));

  const sum = v0 + v1 + v2 + v3;

  if (sum <= EPS) {
    out4[0] = 0.25;
    out4[1] = 0.25;
    out4[2] = 0.25;
    out4[3] = 0.25;
    return out4;
  }

  out4[0] = v0 / sum;
  out4[1] = v1 / sum;
  out4[2] = v2 / sum;
  out4[3] = v3 / sum;

  return out4;
}

function _regionId(x, y, z, masks, gen, i) {
  let best = 0;
  let bestV = masks[0];

  for (let k = 1; k < 4; k++) {
    if (masks[k] > bestV) {
      bestV = masks[k];
      best = k;
    }
  }

  const regionCount = Math.max(1, gen.regionCount | 0);
  const subCount = Math.max(1, gen.subregionCount | 0);

  if (regionCount <= 4 && subCount <= 1) {
    return best % regionCount;
  }

  const subNoise = clamp01(_value3(x * gen.subregionScale + 101.7, y * gen.subregionScale + 211.3, z * gen.subregionScale + 307.1) * 0.5 + 0.5);
  const sub = Math.min(subCount - 1, (subNoise * subCount) | 0);

  return ((best * subCount + sub) % regionCount) | 0;
}

function _derivePalette(params, options) {
  const pal = options && options.palette ? options.palette : null;
  const base = params.baseColor;

  const low = pal && pal.low ? pal.low : [base[0] * 0.32, base[1] * 0.30, base[2] * 0.28];
  const mid = pal && pal.mid ? pal.mid : [base[0], base[1], base[2]];
  const high = pal && pal.high ? pal.high : [Math.min(1, base[0] * 1.35), Math.min(1, base[1] * 1.32), Math.min(1, base[2] * 1.28)];
  const cavity = pal && pal.cavity ? pal.cavity : [base[0] * 0.18, base[1] * 0.17, base[2] * 0.16];
  const edge = pal && pal.edge ? pal.edge : [Math.min(1, base[0] * 1.55), Math.min(1, base[1] * 1.48), Math.min(1, base[2] * 1.42)];
  const emissive = pal && pal.emissive ? pal.emissive : [1.0, 0.55, 0.18];

  const maskColors = pal && pal.maskColors ? pal.maskColors : [
    [base[0] * 0.85, base[1] * 0.82, base[2] * 0.78],
    [base[0] * 1.08, base[1] * 1.02, base[2] * 0.94],
    [base[0] * 0.72, base[1] * 0.78, base[2] * 0.86],
    [base[0] * 1.18, base[1] * 1.10, base[2] * 0.92]
  ];

  return { low: low, mid: mid, high: high, cavity: cavity, edge: edge, emissive: emissive, maskColors: maskColors };
}

function _mix3(out, a, b, t) {
  out[0] = lerp(safeNumber(a[0], 0), safeNumber(b[0], 0), t);
  out[1] = lerp(safeNumber(a[1], 0), safeNumber(b[1], 0), t);
  out[2] = lerp(safeNumber(a[2], 0), safeNumber(b[2], 0), t);
  return out;
}

function _addScaled3(out, a, s) {
  out[0] += safeNumber(a[0], 0) * s;
  out[1] += safeNumber(a[1], 0) * s;
  out[2] += safeNumber(a[2], 0) * s;
  return out;
}

function _mul3Scalar(out, s) {
  out[0] *= s;
  out[1] *= s;
  out[2] *= s;
  return out;
}

function _clampColor3(out) {
  out[0] = clamp(out[0], 0, 1);
  out[1] = clamp(out[1], 0, 1);
  out[2] = clamp(out[2], 0, 1);
  return out;
}

function _computeAlbedoInto(out3, h, curvature, ao, masks, micro, params, gen, palette, ditherValue) {
  const t = clamp01(h);
  const lowMid = smoothstep(0.0, 0.5, t);
  const midHigh = smoothstep(0.5, 1.0, t);

  _mix3(out3, palette.low, palette.mid, lowMid);
  _mix3(out3, out3, palette.high, midHigh);

  for (let k = 0; k < 4; k++) {
    const mc = palette.maskColors[k] || params.baseColor;
    _addScaled3(out3, mc, masks[k] * 0.35);
  }

  const edge = Math.max(0, curvature);
  const cavity = Math.max(0, -curvature);

  _addScaled3(out3, palette.edge, edge * params.edgeTint);
  _addScaled3(out3, palette.cavity, -cavity * params.cavityTint);

  const aoMul = lerp(1, clamp01(ao), params.aoStrength);
  _mul3Scalar(out3, aoMul);

  const speckle = 1 + micro * params.albedoNoise * 0.5;
  _mul3Scalar(out3, speckle);

  if (params.posterize > 1) {
    out3[0] = _quantize(out3[0], params.posterize, ditherValue, params.dither);
    out3[1] = _quantize(out3[1], params.posterize, ditherValue, params.dither);
    out3[2] = _quantize(out3[2], params.posterize, ditherValue, params.dither);
  }

  return _clampColor3(out3);
}

function _computeNormalWorldInto(out3, tbn9, dhdx, dhdy, params, gen, ditherValue) {
  const scale = safeNumber(params.normalScale, 1);
  _transformTangentNormalToWorld(out3, tbn9, -dhdx * scale, -dhdy * scale, 1);

  const q = clamp01(safeNumber(params.flatNormalQuantization, 0));

  if (q > EPS && gen.normalQuantizationBands > 1) {
    const qx = _quantize(out3[0] * 0.5 + 0.5, gen.normalQuantizationBands, ditherValue, params.dither) * 2 - 1;
    const qy = _quantize(out3[1] * 0.5 + 0.5, gen.normalQuantizationBands, ditherValue + 0.31, params.dither) * 2 - 1;
    const qz = _quantize(out3[2] * 0.5 + 0.5, gen.normalQuantizationBands, ditherValue + 0.67, params.dither) * 2 - 1;

    _normalize3(_tmp3, qx, qy, qz);

    out3[0] = lerp(out3[0], _tmp3[0], q);
    out3[1] = lerp(out3[1], _tmp3[1], q);
    out3[2] = lerp(out3[2], _tmp3[2], q);

    _normalize3(out3, out3[0], out3[1], out3[2]);
  }

  return out3;
}

function _computeRoughness(h, curvature, ao, masks, micro, params, gen, ditherValue) {
  const edge = Math.max(0, curvature);
  const cavity = Math.max(0, -curvature);

  let r = safeNumber(params.roughness, 0.5);
  r += micro * params.roughnessVariation * 0.5;
  r += cavity * params.cavityRoughness;
  r -= edge * params.edgeRoughnessDrop;
  r += (masks[0] - masks[2]) * 0.06;
  r = lerp(r, r * (0.65 + 0.35 * clamp01(ao)), params.aoStrength * 0.35);

  if (params.posterize > 1) {
    r = _quantize(clamp01(r), params.posterize, ditherValue, params.dither);
  }

  return clamp01(r);
}

function _computeMetalness(curvature, masks, micro, cellId, params, gen) {
  let m = safeNumber(params.metalness, 0);
  m += (masks[1] - masks[3]) * 0.25;
  m += micro * 0.08;
  m += Math.max(0, curvature) * 0.08;
  m += ((cellId & 255) / 255) * 0.03;
  return clamp01(m);
}

function _computeAO(h, curvature, worleyF1, micro, params, gen, ditherValue) {
  const cavity = Math.max(0, -curvature);
  const heightCavity = 1 - clamp01(h);
  let ao = 1 - cavity * params.aoStrength * 0.85 - heightCavity * gen.aoHeightStrength - (1 - clamp01(worleyF1 * 2)) * gen.aoWorleyStrength;
  ao += micro * 0.03;
  ao += (ditherValue - 0.5) * gen.ditherStrength * 0.015;
  return clamp01(ao);
}

function _computeEmissiveInto(out3, curvature, worleyBoundary, masks, params, gen, palette) {
  const crack = 1 - smoothstep(gen.emissiveCrackThreshold, gen.emissiveCrackThreshold + gen.emissiveCrackWidth, worleyBoundary);
  const edge = Math.max(0, curvature);

  out3[0] = safeNumber(params.emissive[0], 0) * safeNumber(params.emissiveIntensity, 1);
  out3[1] = safeNumber(params.emissive[1], 0) * safeNumber(params.emissiveIntensity, 1);
  out3[2] = safeNumber(params.emissive[2], 0) * safeNumber(params.emissiveIntensity, 1);

  _addScaled3(out3, palette.emissive, crack * gen.emissiveCrackStrength);
  _addScaled3(out3, palette.emissive, edge * params.emissiveEdge);

  for (let k = 0; k < 4; k++) {
    const mc = palette.maskColors[k] || params.baseColor;
    out3[0] += mc[0] * masks[k] * gen.emissiveMaskStrength * 0.08;
    out3[1] += mc[1] * masks[k] * gen.emissiveMaskStrength * 0.08;
    out3[2] += mc[2] * masks[k] * gen.emissiveMaskStrength * 0.08;
  }

  out3[0] = clamp(out3[0], 0, 64);
  out3[1] = clamp(out3[1], 0, 64);
  out3[2] = clamp(out3[2], 0, 64);

  return out3;
}

function _computeOpacity(micro, masks, params, gen, ditherValue) {
  let a = clamp01(safeNumber(params.opacity, 1));

  if (gen.cutoutThreshold > EPS) {
    const n = clamp01(micro * 0.5 + 0.5);
    const cut = n + (ditherValue - 0.5) * gen.ditherStrength * 0.25;
    a *= cut > gen.cutoutThreshold ? 1 : 0;
  } else {
    a *= 1 + (ditherValue - 0.5) * gen.ditherStrength * 0.02;
  }

  a *= lerp(1, 0.85 + masks[0] * 0.3, 0.25);
  return clamp01(a);
}

function _computeOutline(curvature, gradientMag, masks, params, gen, ditherValue) {
  const edge = Math.max(0, curvature);
  const silhouette = smoothstep(gen.outlineEdgeThreshold, gen.outlineEdgeThreshold + gen.outlineEdgeWidth, edge + gradientMag * gen.outlineGradientStrength);
  let w = safeNumber(params.outlineWidth, 0) * silhouette;
  w += (masks[0] - masks[3]) * 0.002;
  w += (ditherValue - 0.5) * gen.ditherStrength * 0.001;
  return clamp(w, 0, 1);
}

function _modulateScalar(base, noise, variation, maskWeight, maskOffset) {
  let v = safeNumber(base, 0);
  v += noise * variation;
  v += maskWeight * maskOffset;
  return clamp01(v);
}

// ============================================================================
// 9. INPUT ACCESS
// ============================================================================
function _makeInputAccess(inputs, options) {
  inputs = inputs || {};
  options = options || {};

  const access = {
    count: 0,
    positions: null,
    posSOA: false,
    posStride: 3,
    normals: null,
    normalSOA: false,
    normalStride: 3,
    tangents: null,
    tangentSOA: false,
    tangentStride: 3,
    uvs: null,
    uvSOA: false,
    uvStride: 2,
    ids: null
  };

  const positions = inputs.positions;

  if (positions) {
    if (positions.x && positions.count !== undefined) {
      access.positions = positions;
      access.posSOA = true;
      access.count = positions.count | 0;
    } else if (_isArr(positions)) {
      access.positions = positions;
      access.posSOA = false;
      access.posStride = Math.max(2, safeNumber(options.positionStride, 3) | 0);
      access.count = (positions.length / access.posStride) | 0;
    }
  }

  const normals = inputs.normals;

  if (normals) {
    if (normals.x && normals.count !== undefined) {
      access.normals = normals;
      access.normalSOA = true;
    } else if (_isArr(normals)) {
      access.normals = normals;
      access.normalSOA = false;
      access.normalStride = Math.max(2, safeNumber(options.normalStride, 3) | 0);
    }
  }

  const tangents = inputs.tangents;

  if (tangents) {
    if (tangents.x && tangents.count !== undefined) {
      access.tangents = tangents;
      access.tangentSOA = true;
    } else if (_isArr(tangents)) {
      access.tangents = tangents;
      access.tangentSOA = false;
      access.tangentStride = Math.max(2, safeNumber(options.tangentStride, 3) | 0);
    }
  }

  const uvs = inputs.uvs;

  if (uvs) {
    if (uvs.x && uvs.count !== undefined) {
      access.uvs = uvs;
      access.uvSOA = true;
    } else if (_isArr(uvs)) {
      access.uvs = uvs;
      access.uvSOA = false;
      access.uvStride = Math.max(1, safeNumber(options.uvStride, 2) | 0);
    }
  }

  if (_isArr(inputs.ids)) {
    access.ids = inputs.ids;
  } else if (inputs.ids && inputs.ids.count !== undefined) {
    access.ids = inputs.ids;
  }

  return access;
}

function _getUV(access, i, out2) {
  if (access.uvSOA) {
    out2[0] = access.uvs.x[i];
    out2[1] = access.uvs.y[i];
    return out2;
  }

  if (access.uvs) {
    const o = i * access.uvStride;
    out2[0] = access.uvs[o];
    out2[1] = access.uvStride > 1 ? access.uvs[o + 1] : 0;
    return out2;
  }

  out2[0] = mod1(_pos3[0] * 0.5);
  out2[1] = mod1(_pos3[1] * 0.5);
  return out2;
}

function _getInstanceId(access, i, fallback) {
  if (!access.ids) {
    return fallback;
  }

  if (access.ids.count !== undefined && access.ids.x === undefined) {
    return safeNumber(access.ids[i], fallback);
  }

  return safeNumber(access.ids[i], fallback);
}

// ============================================================================
// 10. GENERATION CONTEXT
// ============================================================================
const DEFAULT_FIELDS = [
  "albedo",
  "normal",
  "roughness",
  "metalness",
  "ao",
  "curvature",
  "id",
  "height",
  "masks",
  "opacity",
  "emissive"
];

function _hasField(fields, name) {
  if (!fields) {
    return false;
  }

  for (let i = 0; i < fields.length; i++) {
    if (fields[i] === name) {
      return true;
    }
  }

  return false;
}

function _resolveGenerationOptions(options, params, fields) {
  options = options || {};

  const seed = safeNumber(options.seed, params.seed || 1337) | 0;
  const coordinateMode = options.coordinateMode || "world";
  const coordScale = safeNumber(options.scale, safeNumber(params.scale, 1));
  const origin = options.origin || [0, 0, 0];

  const gen = {
    seed: seed,
    coordinateMode: coordinateMode,
    coordScale: coordScale,
    originX: safeNumber(origin[0], 0),
    originY: safeNumber(origin[1], 0),
    originZ: safeNumber(origin[2], 0),
    originHi: options.originHi || null,
    originLo: options.originLo || null,
    useDoubleCoordinates: !!options.useDoubleCoordinates,

    macroScale: safeNumber(options.macroScale, 1.0),
    ridgeScale: safeNumber(options.ridgeScale, 2.3),
    microScale: safeNumber(options.microScale, 8.0),
    regionScale: safeNumber(options.regionScale, 0.75),
    subregionScale: safeNumber(options.subregionScale, 3.1),
    worleyScale: safeNumber(options.worleyScale, params.worleyScale),

    macroOctaves: Math.max(1, safeNumber(options.macroOctaves, 5) | 0),
    ridgeOctaves: Math.max(1, safeNumber(options.ridgeOctaves, 4) | 0),
    regionOctaves: Math.max(1, safeNumber(options.regionOctaves, 3) | 0),
    warpOctaves: Math.max(1, safeNumber(options.warpOctaves, 3) | 0),

    lacunarity: safeNumber(options.lacunarity, 2.0),
    gain: safeNumber(options.gain, 0.5),
    warpStrength: safeNumber(options.warpStrength, 0.35),

    derivativeEpsilon: safeNumber(options.derivativeEpsilon, 0.015),
    curvatureNorm: safeNumber(options.curvatureNorm, 64.0),

    ditherStrength: clamp01(safeNumber(options.dither, params.dither)),
    posterizeBands: Math.max(0, safeNumber(params.posterize, 0)),
    normalQuantizationBands: Math.max(1, Math.round(safeNumber(options.normalQuantizationBands, 8))),

    maskSharpness: Math.max(0.001, safeNumber(params.maskSharpness, 4)),
    regionCount: Math.max(1, safeNumber(params.regionCount, 4) | 0),
    subregionCount: Math.max(1, safeNumber(params.subregionCount, 1) | 0),

    aoHeightStrength: safeNumber(options.aoHeightStrength, 0.18),
    aoWorleyStrength: safeNumber(options.aoWorleyStrength, 0.12),

    emissiveCrackThreshold: safeNumber(params.emissiveCrackThreshold, 0.08),
    emissiveCrackWidth: Math.max(0.001, safeNumber(params.emissiveCrackWidth, 0.04)),
    emissiveCrackStrength: safeNumber(options.emissiveCrackStrength, 1.0),
    emissiveMaskStrength: safeNumber(options.emissiveMaskStrength, 1.0),

    cutoutThreshold: clamp01(safeNumber(params.cutoutThreshold, 0)),

    outlineEdgeThreshold: safeNumber(options.outlineEdgeThreshold, 0.18),
    outlineEdgeWidth: Math.max(0.001, safeNumber(options.outlineEdgeWidth, 0.12)),
    outlineGradientStrength: safeNumber(options.outlineGradientStrength, 0.35),

    uvScale: safeNumber(options.uvScale, 4.0),
    uvZ: safeNumber(options.uvZ, 0.0),

    palette: _derivePalette(params, options),

    needDerivative: _hasField(fields, "normal") || _hasField(fields, "curvature") || _hasField(fields, "outline"),
    needWorley: _hasField(fields, "roughness") || _hasField(fields, "emissive") || _hasField(fields, "ao") || _hasField(fields, "masks") || _hasField(fields, "id"),
    needMasks: _hasField(fields, "masks") || _hasField(fields, "id") || _hasField(fields, "albedo") || _hasField(fields, "roughness") || _hasField(fields, "metalness") || _hasField(fields, "emissive") || _hasField(fields, "opacity") || _hasField(fields, "outline") || _hasField(fields, "clearcoat") || _hasField(fields, "sheen") || _hasField(fields, "transmission") || _hasField(fields, "iridescence") || _hasField(fields, "anisotropy") || _hasField(fields, "subsurface"),
    needTangentOutput: _hasField(fields, "tangent") || _hasField(fields, "bitangent")
  };

  return gen;
}

function _makeGenerationContext(batch, inputs, options) {
  options = options || {};

  const fields = options.fields && options.fields.length ? options.fields : (batch.activeFields.length ? batch.activeFields : DEFAULT_FIELDS);
  batch.requestFields(fields);

  const access = _makeInputAccess(inputs, options);
  const params = batch.params;
  const gen = _resolveGenerationOptions(options, params, fields);
  const count = Math.min(batch.count, access.count || batch.count);

  return {
    batch: batch,
    access: access,
    params: params,
    gen: gen,
    fields: fields,
    count: count
  };
}

// ============================================================================
// 11. SCRATCH POOL
// ============================================================================
export class PBRMaterialScratch {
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
    const pool = PBRMaterialScratch._warm;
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
      s = new PBRMaterialScratch(0);
    }

    s.ensure(size || 0, floats || 2, ints || 2);
    return s;
  }

  static release(s) {
    if (!s) {
      return;
    }

    const pool = PBRMaterialScratch._warm;

    if (pool.length < PBRMaterialScratch.MAX_POOLED) {
      pool.push(s);
    }
  }

  static resetWarmPool() {
    PBRMaterialScratch._warm.length = 0;

    for (let i = 0; i < 4; i++) {
      PBRMaterialScratch._warm.push(new PBRMaterialScratch(256));
    }
  }
}

PBRMaterialScratch._warm = [];
PBRMaterialScratch.MAX_POOLED = 16;

(function warmPBRMaterialScratch() {
  for (let i = 0; i < 4; i++) {
    PBRMaterialScratch._warm.push(new PBRMaterialScratch(256));
  }
})();

export function createPBRMaterialScratchPool(capacity) {
  return createPool(
    function createPBRMaterialScratchFactory() {
      return new PBRMaterialScratch(0);
    },
    capacity || 16,
    function resetPBRMaterialScratch(s) {
      s.reset();
    }
  );
}

const _pbrScratchPool = createPBRMaterialScratchPool(16);

export function acquirePBRMaterialScratch(size, floats, ints) {
  const s = _pbrScratchPool.acquire();
  s.ensure(size || 0, floats || 2, ints || 2);
  return s;
}

export function releasePBRMaterialScratch(s) {
  if (s) {
    _pbrScratchPool.release(s);
  }
}

// ============================================================================
// 12. SOA HELPERS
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

// ============================================================================
// 13. BATCH STATE
// ============================================================================
export class PBRFieldBatchState {
  constructor(count, options) {
    options = options || {};
    this.count = count > 0 ? count | 0 : 0;
    this._dtype = options.ArrayType || getArrayType();
    this.params = createMaterialParameters(options.material || options);
    this.fields = {};
    this.activeFields = [];
    this._tracked = options.track !== false;

    if (this._tracked) {
      trackPBR(this);
    }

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

  ensureField(name) {
    const id = _fieldId(name);

    if (id < 0) {
      return null;
    }

    if (this.fields[name]) {
      return this.fields[name];
    }

    const channels = FIELD_CHANNELS[id];
    const T = this._dtype;
    let ref;

    if (channels === 1) {
      ref = new T(this.count);
      ref.channels = 1;
      ref.field = name;
      ref.id = id;
    } else if (channels === 3) {
      ref = _tryCreateVec3SOA(this.count, T);
      ref.channels = 3;
      ref.field = name;
      ref.id = id;
    } else {
      ref = _tryCreateVec4SOA(this.count, T);
      ref.channels = 4;
      ref.field = name;
      ref.id = id;
    }

    this.fields[name] = ref;
    this.activeFields.push(name);
    return ref;
  }

  getField(name) {
    return this.fields[name] || null;
  }

  generate(inputs, options) {
    const ctx = _makeGenerationContext(this, inputs, options);
    _generateRange(ctx, 0, ctx.count);
    return this;
  }

  async generateChunked(inputs, options, cs, ye, budget) {
    const ctx = _makeGenerationContext(this, inputs, options);
    await _chunkedBudget(ctx.count, cs, ye, budget, function pbrGenerateChunk(start, end) {
      _generateRange(ctx, start, end);
    });
    return this;
  }

  uploadTo(attr, field, options) {
    return syncPBRFieldToAttribute(attr, this, field, this.count, options);
  }

  reset() {
    for (let i = 0; i < this.activeFields.length; i++) {
      const ref = this.fields[this.activeFields[i]];

      if (!ref) {
        continue;
      }

      if (ref.channels === 1) {
        ref.fill(0);
      } else {
        ref.x.fill(0);
        ref.y.fill(0);
        ref.z.fill(0);

        if (ref.w) {
          ref.w.fill(0);
        }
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

      if (old.channels === 1) {
        const next = new T(n);
        next.set(old);
        next.channels = 1;
        next.field = name;
        next.id = old.id;
        this.fields[name] = next;
      } else if (old.channels === 3) {
        const x = new T(n);
        const y = new T(n);
        const z = new T(n);
        x.set(old.x);
        y.set(old.y);
        z.set(old.z);
        old.x = x;
        old.y = y;
        old.z = z;
        old.arrays[0] = x;
        old.arrays[1] = y;
        old.arrays[2] = z;
      } else {
        const x = new T(n);
        const y = new T(n);
        const z = new T(n);
        const w = new T(n);
        x.set(old.x);
        y.set(old.y);
        z.set(old.z);

        if (old.w) {
          w.set(old.w);
        }

        old.x = x;
        old.y = y;
        old.z = z;
        old.w = w;
        old.arrays[0] = x;
        old.arrays[1] = y;
        old.arrays[2] = z;
        old.arrays[3] = w;
      }
    }

    this._dtype = T;
    return this;
  }

  toTransferable(fields, options) {
    return pbrBatchToTransferable(this, fields, options);
  }

  stats() {
    return {
      count: this.count,
      activeFields: this.activeFields.slice(0),
      precision: this._dtype === Float64Array
        ? "f64"
        : (this._dtype === Float16Array ? "f16" : "f32"),
      shaderMode: this.params.shaderMode
    };
  }

  dispose() {
    if (this._tracked) {
      untrackPBR(this);
      this._tracked = false;
    }

    return this;
  }
}

export function createPBRBatch(count, options) {
  return new PBRFieldBatchState(count, options);
}

export function generatePBRFields(count, inputs, options) {
  const batch = createPBRBatch(count, options);
  batch.generate(inputs, options);
  return batch;
}

export async function generatePBRFieldsChunked(count, inputs, options, cs, ye, budget) {
  const batch = createPBRBatch(count, options);
  await batch.generateChunked(inputs, options, cs, ye, budget);
  return batch;
}

// ============================================================================
// 14. CORE POINT GENERATION
// ============================================================================
function _setScalar(batch, name, i, v) {
  const ref = batch.fields[name];

  if (ref) {
    ref[i] = v;
  }
}

function _setVec3(batch, name, i, x, y, z) {
  const ref = batch.fields[name];

  if (ref) {
    ref.x[i] = x;
    ref.y[i] = y;
    ref.z[i] = z;
  }
}

function _setVec4(batch, name, i, x, y, z, w) {
  const ref = batch.fields[name];

  if (ref) {
    ref.x[i] = x;
    ref.y[i] = y;
    ref.z[i] = z;

    if (ref.w) {
      ref.w[i] = w;
    }
  }
}

function _generatePoint(ctx, i) {
  const batch = ctx.batch;
  const access = ctx.access;
  const params = ctx.params;
  const gen = ctx.gen;

  _coordFromPosition(access, i, gen, _pos3);

  let x = _pos3[0];
  let y = _pos3[1];
  let z = _pos3[2];

  if (gen.coordinateMode === "uv") {
    _getUV(access, i, _uv2);
    x = _uv2[0] * gen.uvScale;
    y = _uv2[1] * gen.uvScale;
    z = gen.uvZ;
  }

  const tbn9 = _getTBN(access, i, _tbn9);

  if (gen.needTangentOutput) {
    _setVec3(batch, "tangent", i, tbn9[0], tbn9[1], tbn9[2]);
    _setVec3(batch, "bitangent", i, tbn9[3], tbn9[4], tbn9[5]);
  }

  const h = _heightAt(x, y, z, params, gen);

  let dhdx = 0;
  let dhdy = 0;
  let curvature = 0;
  let gradientMag = 0;

  if (gen.needDerivative) {
    const e = Math.max(1e-5, gen.derivativeEpsilon);
    const tx = tbn9[0];
    const ty = tbn9[1];
    const tz = tbn9[2];
    const bx = tbn9[3];
    const by = tbn9[4];
    const bz = tbn9[5];

    const hxp = _heightAt(x + tx * e, y + ty * e, z + tz * e, params, gen);
    const hxm = _heightAt(x - tx * e, y - ty * e, z - tz * e, params, gen);
    const hyp = _heightAt(x + bx * e, y + by * e, z + bz * e, params, gen);
    const hym = _heightAt(x - bx * e, y - by * e, z - bz * e, params, gen);

    dhdx = (hxp - hxm) / (2 * e);
    dhdy = (hyp - hym) / (2 * e);
    curvature = (hxp + hxm + hyp + hym - 4 * h) / (e * e);
    curvature = clamp(curvature * gen.curvatureNorm * params.curvatureScale, -1, 1);
    gradientMag = Math.sqrt(dhdx * dhdx + dhdy * dhdy);
  }

  let worleyF1 = 0;
  let worleyBoundary = 1;
  let cellId = 0;

  if (gen.needWorley) {
    _worleyInfoInto(_worleyOut4, x * gen.worleyScale, y * gen.worleyScale, z * gen.worleyScale);
    worleyF1 = _worleyOut4[0];
    worleyBoundary = _worleyOut4[2];
    cellId = _worleyOut4[3] | 0;
  } else {
    cellId = hash3(Math.floor(x * 10), Math.floor(y * 10), Math.floor(z * 10), gen.seed) | 0;
  }

  if (gen.needMasks) {
    _regionMasksInto(_mask4, x, y, z, gen);
  } else {
    _mask4[0] = 1;
    _mask4[1] = 0;
    _mask4[2] = 0;
    _mask4[3] = 0;
  }

  const micro = _perlin3(x * gen.microScale + gen.seed * 0.013, y * gen.microScale, z * gen.microScale);
  const ix = (i * 37 + gen.seed) & 255;
  const iy = (i * 91 + (gen.seed >> 3)) & 255;
  const ditherValue = _blueNoiseScalar(ix, iy, gen.seed);

  const ao = _computeAO(h, curvature, worleyF1, micro, params, gen, ditherValue);
  const id = _regionId(x, y, z, _mask4, gen, i);

  _computeAlbedoInto(_color3, h, curvature, ao, _mask4, micro, params, gen, gen.palette, ditherValue);
  _setVec3(batch, "albedo", i, _color3[0], _color3[1], _color3[2]);

  _computeNormalWorldInto(_normalWorld3, tbn9, dhdx, dhdy, params, gen, ditherValue);
  _setVec3(batch, "normal", i, _normalWorld3[0], _normalWorld3[1], _normalWorld3[2]);

  _setScalar(batch, "roughness", i, _computeRoughness(h, curvature, ao, _mask4, micro, params, gen, ditherValue));
  _setScalar(batch, "metalness", i, _computeMetalness(curvature, _mask4, micro, cellId, params, gen));
  _setScalar(batch, "ao", i, ao);
  _setScalar(batch, "curvature", i, curvature);
  _setScalar(batch, "id", i, id);
  _setScalar(batch, "height", i, lerp(params.heightMin, params.heightMax, h));
  _setVec4(batch, "masks", i, _mask4[0], _mask4[1], _mask4[2], _mask4[3]);
  _setScalar(batch, "opacity", i, _computeOpacity(micro, _mask4, params, gen, ditherValue));
  _setScalar(batch, "outline", i, _computeOutline(curvature, gradientMag, _mask4, params, gen, ditherValue));

  _computeEmissiveInto(_color3, curvature, worleyBoundary, _mask4, params, gen, gen.palette);
  _setVec3(batch, "emissive", i, _color3[0], _color3[1], _color3[2]);

  const mask0 = _mask4[0];
  const mask1 = _mask4[1];
  const mask2 = _mask4[2];
  const mask3 = _mask4[3];

  _setScalar(batch, "clearcoat", i, _modulateScalar(params.clearcoat, micro, 0.08, mask0, 0.12));
  _setScalar(batch, "clearcoatRoughness", i, _modulateScalar(params.clearcoatRoughness, micro, 0.06, mask1, 0.04));

  _setScalar(batch, "sheen", i, _modulateScalar(params.sheen, micro, 0.05, mask2, 0.08));
  _setScalar(batch, "sheenRoughness", i, _modulateScalar(params.sheenRoughness, micro, 0.08, mask3, 0.04));

  _color3[0] = clamp01(params.sheenColor[0] + micro * 0.04 + mask0 * 0.05);
  _color3[1] = clamp01(params.sheenColor[1] + micro * 0.03 + mask1 * 0.05);
  _color3[2] = clamp01(params.sheenColor[2] + micro * 0.02 + mask2 * 0.05);
  _setVec3(batch, "sheenColor", i, _color3[0], _color3[1], _color3[2]);

  _setScalar(batch, "transmission", i, _modulateScalar(params.transmission, micro, 0.04, mask3, 0.10));
  _setScalar(batch, "thickness", i, clamp(safeNumber(params.thickness, 0.01) + micro * 0.01 + (1 - h) * 0.02, 0, 16));
  _setScalar(batch, "ior", i, clamp(safeNumber(params.ior, 1.5) + micro * 0.02 + mask0 * 0.03, 1, 3));

  _setScalar(batch, "iridescence", i, _modulateScalar(params.iridescence, micro, 0.08, mask1, 0.12));
  _setScalar(batch, "iridescenceIOR", i, clamp(safeNumber(params.iridescenceIOR, 1.3) + micro * 0.03, 1, 3));

  _setScalar(batch, "anisotropy", i, _modulateScalar(params.anisotropy, dhdx * 0.25 + dhdy * 0.25, 0.08, mask2, 0.10));
  _setScalar(batch, "anisotropyRotation", i, mod1(safeNumber(params.anisotropyRotation, 0) + micro * 0.05 + Math.atan2(dhdy, dhdx) / TAU));

  _setScalar(batch, "specularIntensity", i, clamp(safeNumber(params.specularIntensity, 1) + micro * 0.05 - curvature * 0.05, 0, 2));

  _color3[0] = clamp(params.specularColor[0] + micro * 0.02, 0, 2);
  _color3[1] = clamp(params.specularColor[1] + micro * 0.02, 0, 2);
  _color3[2] = clamp(params.specularColor[2] + micro * 0.02, 0, 2);
  _setVec3(batch, "specularColor", i, _color3[0], _color3[1], _color3[2]);

  _setScalar(batch, "subsurface", i, _modulateScalar(params.subsurface, micro, 0.04, mask0, 0.08));

  _color3[0] = clamp(safeNumber(params.subsurfaceRadius[0], 0.01) + micro * 0.004 + mask0 * 0.006, 0, 16);
  _color3[1] = clamp(safeNumber(params.subsurfaceRadius[1], 0.01) + micro * 0.003 + mask1 * 0.005, 0, 16);
  _color3[2] = clamp(safeNumber(params.subsurfaceRadius[2], 0.01) + micro * 0.002 + mask2 * 0.004, 0, 16);
  _setVec3(batch, "subsurfaceRadius", i, _color3[0], _color3[1], _color3[2]);
}

function _generateRange(ctx, start, end) {
  for (let i = start; i < end; i++) {
    _generatePoint(ctx, i);
  }
}

// ============================================================================
// 15. TEXTURE AUTHORING
// ============================================================================
function _readScalarField(ref, i) {
  if (!ref) {
    return 0;
  }

  if (ref.channels === 1) {
    return safeNumber(ref[i], 0);
  }

  return safeNumber(ref.x[i], 0);
}

function _encodeNormalComponent(v) {
  return clamp01(v * 0.5 + 0.5);
}

export function buildPBRTexture(batch, field, width, height, options) {
  options = options || {};

  const count = Math.max(0, (width | 0) * (height | 0));
  const ref = batch.fields[field];
  const channels = ref ? ref.channels : _fieldChannels(field);
  const type = options.type || "float32";
  const encodeNormal = field === "normal" && options.encodeNormal !== false;

  let data;

  if (type === "uint8") {
    data = new Uint8Array(count * channels);
  } else if (type === "float16" && typeof Float16Array !== "undefined") {
    data = new Float16Array(count * channels);
  } else {
    data = new Float32Array(count * channels);
  }

  const n = Math.min(count, batch.count);

  for (let i = 0; i < n; i++) {
    const o = i * channels;

    if (channels === 1) {
      let v = _readScalarField(ref, i);

      if (field === "id" && type === "uint8") {
        v = ((v | 0) & 255) / 255;
      }

      if (type === "uint8") {
        data[o] = Math.round(clamp01(v) * 255);
      } else {
        data[o] = v;
      }

      continue;
    }

    if (channels === 3) {
      let x = ref ? ref.x[i] : 0;
      let y = ref ? ref.y[i] : 0;
      let z = ref ? ref.z[i] : 0;

      if (encodeNormal) {
        x = _encodeNormalComponent(x);
        y = _encodeNormalComponent(y);
        z = _encodeNormalComponent(z);
      }

      if (type === "uint8") {
        data[o] = Math.round(clamp01(x) * 255);
        data[o + 1] = Math.round(clamp01(y) * 255);
        data[o + 2] = Math.round(clamp01(z) * 255);
      } else {
        data[o] = x;
        data[o + 1] = y;
        data[o + 2] = z;
      }

      continue;
    }

    let x = ref ? ref.x[i] : 0;
    let y = ref ? ref.y[i] : 0;
    let z = ref ? ref.z[i] : 0;
    let w = ref && ref.w ? ref.w[i] : 0;

    if (type === "uint8") {
      data[o] = Math.round(clamp01(x) * 255);
      data[o + 1] = Math.round(clamp01(y) * 255);
      data[o + 2] = Math.round(clamp01(z) * 255);
      data[o + 3] = Math.round(clamp01(w) * 255);
    } else {
      data[o] = x;
      data[o + 1] = y;
      data[o + 2] = z;
      data[o + 3] = w;
    }
  }

  return {
    width: width | 0,
    height: height | 0,
    channels: channels,
    data: data,
    type: type,
    format: channels === 1 ? "red" : (channels === 3 ? "rgb" : "rgba"),
    field: field
  };
}

export async function buildPBRTextureChunked(batch, field, width, height, options, cs, ye, budget) {
  const tex = buildPBRTexture(batch, field, width, height, options);
  await _chunkedBudget(Math.min(batch.count, width * height), cs, ye, budget, function textureNoop() {});
  return tex;
}

export function writePBRTextureToDataTexture(dataTexture, texture) {
  if (!dataTexture || !texture) {
    return dataTexture;
  }

  dataTexture.image = {
    data: texture.data,
    width: texture.width,
    height: texture.height
  };

  dataTexture.format = texture.format;
  dataTexture.type = texture.type === "uint8" ? "unsigned-byte" : (texture.type === "float16" ? "half-float" : "float");
  dataTexture.needsUpdate = true;

  return dataTexture;
}

// ============================================================================
// 16. GPU ATTRIBUTE BRIDGE (three.js r185 duck-typed)
// ============================================================================
export function flagPBRUpload(attr, count, itemSize) {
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

export function syncPBRFieldToAttribute(attr, batch, field, count, options) {
  if (!attr || !attr.array) {
    return 0;
  }

  options = options || {};

  const ref = batch.fields[field];

  if (!ref) {
    return 0;
  }

  const channels = ref.channels;
  count = count === undefined ? batch.count : Math.min(count | 0, batch.count);

  const st = options.stride !== undefined ? options.stride | 0 : (attr.itemSize || channels);
  const off = options.offset === undefined ? 0 : options.offset | 0;
  const scale = options.scale === undefined ? 1 : options.scale;
  const bias = options.bias === undefined ? 0 : options.bias;
  const encodeNormal = field === "normal" && options.encodeNormal !== false;
  const flat = attr.array;

  if (channels === 1) {
    for (let i = 0, o = off; i < count; i++, o += st) {
      flat[o] = ref[i] * scale + bias;
    }
  } else if (channels === 3) {
    for (let i = 0, o = off; i < count; i++, o += st) {
      let x = ref.x[i];
      let y = ref.y[i];
      let z = ref.z[i];

      if (encodeNormal) {
        x = _encodeNormalComponent(x);
        y = _encodeNormalComponent(y);
        z = _encodeNormalComponent(z);
      }

      flat[o] = x * scale + bias;

      if (st > 1) {
        flat[o + 1] = y * scale + bias;
      }

      if (st > 2) {
        flat[o + 2] = z * scale + bias;
      }

      if (st > 3) {
        flat[o + 3] = 1;
      }
    }
  } else {
    for (let i = 0, o = off; i < count; i++, o += st) {
      flat[o] = ref.x[i] * scale + bias;

      if (st > 1) {
        flat[o + 1] = ref.y[i] * scale + bias;
      }

      if (st > 2) {
        flat[o + 2] = ref.z[i] * scale + bias;
      }

      if (st > 3 && ref.w) {
        flat[o + 3] = ref.w[i] * scale + bias;
      }
    }
  }

  flagPBRUpload(attr, count, st);
  return count;
}

// ============================================================================
// 17. TRANSFERABLE WORKER PACKETS
// ============================================================================
function _alignOffset(offset, alignment) {
  while ((offset % alignment) !== 0) {
    offset++;
  }

  return offset;
}

export function pbrBatchToTransferable(batch, fields, options) {
  options = options || {};
  fields = fields && fields.length ? fields : batch.activeFields;

  const n = batch.count | 0;
  const code = _valueTypeCode(batch._dtype === Float64Array ? new Float64Array(1) : (batch._dtype === Float16Array ? new Float16Array(1) : new Float32Array(1)));
  const bpe = _bytesForCode(code);
  const T = _ctorForCode(code);

  let total = PBR_HEADER_BYTES;
  const packed = [];

  for (let i = 0; i < fields.length; i++) {
    const name = fields[i];
    const id = _fieldId(name);

    if (id < 0) {
      continue;
    }

    const ref = batch.fields[name];

    if (!ref) {
      continue;
    }

    const channels = ref.channels;
    const metaOffset = _alignOffset(total, 4);
    total = metaOffset + 8;
    const dataOffset = _alignOffset(total, bpe);
    total = dataOffset + n * channels * bpe;
    total = _alignOffset(total, 8);

    packed.push({
      name: name,
      id: id,
      channels: channels,
      ref: ref,
      metaOffset: metaOffset,
      dataOffset: dataOffset
    });
  }

  const buffer = new ArrayBuffer(total);
  const header = new Int32Array(buffer, 0, PBR_HEADER_INTS);

  header[0] = PBR_MAGIC;
  header[1] = PBR_VERSION;
  header[2] = n;
  header[3] = packed.length;
  header[4] = code;
  header[5] = batch.params.shaderMode | 0;
  header[6] = 0;
  header[7] = 0;

  for (let i = 0; i < packed.length; i++) {
    const p = packed[i];
    const meta = new Int32Array(buffer, p.metaOffset, 2);
    meta[0] = p.id;
    meta[1] = p.channels;

    const countValues = n * p.channels;

    if (p.channels === 1) {
      new T(buffer, p.dataOffset, countValues).set(p.ref);
    } else if (p.channels === 3) {
      const view = new T(buffer, p.dataOffset, countValues);

      for (let j = 0; j < n; j++) {
        const o = j * 3;
        view[o] = p.ref.x[j];
        view[o + 1] = p.ref.y[j];
        view[o + 2] = p.ref.z[j];
      }
    } else {
      const view = new T(buffer, p.dataOffset, countValues);

      for (let j = 0; j < n; j++) {
        const o = j * 4;
        view[o] = p.ref.x[j];
        view[o + 1] = p.ref.y[j];
        view[o + 2] = p.ref.z[j];
        view[o + 3] = p.ref.w ? p.ref.w[j] : 0;
      }
    }
  }

  return {
    buffer: buffer,
    count: n,
    fieldCount: packed.length,
    valueType: code,
    fields: packed.map(function packedFieldName(p) { return p.name; }),
    transferable: [buffer]
  };
}

export function pbrBatchFromTransferable(packet, options) {
  const buffer = packet.buffer || packet;
  const header = new Int32Array(buffer, 0, PBR_HEADER_INTS);

  if (header[0] !== PBR_MAGIC) {
    throw new Error("pbrBatchFromTransferable: bad magic");
  }

  if (header[1] !== PBR_VERSION) {
    throw new Error("pbrBatchFromTransferable: unsupported version " + header[1]);
  }

  const n = header[2];
  const fieldCount = header[3];
  const code = header[4];
  const shaderMode = header[5];
  const T = _ctorForCode(code);
  const bpe = _bytesForCode(code);
  const opts = options || {};

  opts.ArrayType = T;
  opts.material = opts.material || {};
  opts.material.shaderMode = shaderMode;

  const batch = new PBRFieldBatchState(n, opts);
  let offset = PBR_HEADER_BYTES;

  for (let i = 0; i < fieldCount; i++) {
    offset = _alignOffset(offset, 4);
    const meta = new Int32Array(buffer, offset, 2);
    const id = meta[0];
    const channels = meta[1];
    offset += 8;

    const name = _fieldName(id);
    const ref = batch.ensureField(name);
    offset = _alignOffset(offset, bpe);

    const countValues = n * channels;

    if (channels === 1) {
      ref.set(new T(buffer, offset, countValues));
    } else if (channels === 3) {
      const view = new T(buffer, offset, countValues);

      for (let j = 0; j < n; j++) {
        const o = j * 3;
        ref.x[j] = view[o];
        ref.y[j] = view[o + 1];
        ref.z[j] = view[o + 2];
      }
    } else {
      const view = new T(buffer, offset, countValues);

      for (let j = 0; j < n; j++) {
        const o = j * 4;
        ref.x[j] = view[o];
        ref.y[j] = view[o + 1];
        ref.z[j] = view[o + 2];

        if (ref.w) {
          ref.w[j] = view[o + 3];
        }
      }
    }

    offset += countValues * bpe;
    offset = _alignOffset(offset, 8);
  }

  return batch;
}

// ============================================================================
// 18. PROGRESSIVE STREAMS
// ============================================================================
export function createPBRFieldStream(batch, inputs, options) {
  options = options || {};
  const ctx = _makeGenerationContext(batch, inputs, options);
  const chunkSize = options.chunkSize || 4096;
  let cursor = 0;

  const scheduler = createFixedStepScheduler(options.hz || 60, function pbrStreamFixedStep() {
    if (cursor >= ctx.count) {
      return;
    }

    const end = Math.min(cursor + chunkSize, ctx.count);
    _generateRange(ctx, cursor, end);
    cursor = end;
  }, options.maxSteps || 8);

  return {
    batch: batch,
    context: ctx,
    scheduler: scheduler,
    step: function pbrStreamStep(dtMs) {
      scheduler.step(dtMs);
      return batch;
    },
    stepChunk: function pbrStreamStepChunk(n) {
      if (cursor >= ctx.count) {
        return batch;
      }

      const end = Math.min(cursor + (n || chunkSize), ctx.count);
      _generateRange(ctx, cursor, end);
      cursor = end;
      return batch;
    },
    isDone: function pbrStreamIsDone() {
      return cursor >= ctx.count;
    },
    reset: function pbrStreamReset() {
      cursor = 0;
      batch.reset();
      scheduler.reset();
      return this;
    }
  };
}

// ============================================================================
// 19. NAMESPACES / EXPORTS
// ============================================================================
export const fields = {
  ALBEDO: FIELD_ALBEDO,
  NORMAL: FIELD_NORMAL,
  ROUGHNESS: FIELD_ROUGHNESS,
  METALNESS: FIELD_METALNESS,
  AO: FIELD_AO,
  CURVATURE: FIELD_CURVATURE,
  ID: FIELD_ID,
  HEIGHT: FIELD_HEIGHT,
  EMISSIVE: FIELD_EMISSIVE,
  OPACITY: FIELD_OPACITY,
  CLEARCOAT: FIELD_CLEARCOAT,
  CLEARCOAT_ROUGHNESS: FIELD_CLEARCOAT_ROUGHNESS,
  SHEEN: FIELD_SHEEN,
  SHEEN_ROUGHNESS: FIELD_SHEEN_ROUGHNESS,
  SHEEN_COLOR: FIELD_SHEEN_COLOR,
  TRANSMISSION: FIELD_TRANSMISSION,
  THICKNESS: FIELD_THICKNESS,
  IOR: FIELD_IOR,
  IRIDESCENCE: FIELD_IRIDESCENCE,
  IRIDESCENCE_IOR: FIELD_IRIDESCENCE_IOR,
  ANISOTROPY: FIELD_ANISOTROPY,
  ANISOTROPY_ROTATION: FIELD_ANISOTROPY_ROTATION,
  SPECULAR_INTENSITY: FIELD_SPECULAR_INTENSITY,
  SPECULAR_COLOR: FIELD_SPECULAR_COLOR,
  SUBSURFACE: FIELD_SUBSURFACE,
  SUBSURFACE_RADIUS: FIELD_SUBSURFACE_RADIUS,
  MASKS: FIELD_MASKS,
  OUTLINE: FIELD_OUTLINE,
  TANGENT: FIELD_TANGENT,
  BITANGENT: FIELD_BITANGENT,
  NAMES: FIELD_NAMES,
  CHANNELS: FIELD_CHANNELS,
  id: _fieldId,
  name: _fieldName,
  channels: _fieldChannels
};

export const materials = {
  SHADER_REALISTIC_PBR: SHADER_REALISTIC_PBR,
  SHADER_ANIME_FLAT: SHADER_ANIME_FLAT,
  SHADER_SEMI_REALISTIC: SHADER_SEMI_REALISTIC,
  SHADER_FULL_PBR: SHADER_FULL_PBR,
  SHADER_CUSTOM: SHADER_CUSTOM,
  resolveShaderMode: resolveShaderMode,
  createParameters: createMaterialParameters,
  blendParameters: blendMaterialParameters,
  blendPresetWeights: blendMaterialPresetWeights,
  presets: MATERIAL_PRESETS,
  schema: PBR_PARAMETER_SCHEMA,
  paramKeys: PARAM_KEYS
};

export const generation = {
  Batch: PBRFieldBatchState,
  createBatch: createPBRBatch,
  generate: generatePBRFields,
  generateChunked: generatePBRFieldsChunked,
  defaultFields: DEFAULT_FIELDS
};

export const textures = {
  build: buildPBRTexture,
  buildChunked: buildPBRTextureChunked,
  writeToDataTexture: writePBRTextureToDataTexture
};

export const gpu = {
  flagUpload: flagPBRUpload,
  syncField: syncPBRFieldToAttribute
};

export const transfer = {
  toTransferable: pbrBatchToTransferable,
  fromTransferable: pbrBatchFromTransferable
};

export const pools = {
  Scratch: PBRMaterialScratch,
  createScratchPool: createPBRMaterialScratchPool,
  acquireScratch: acquirePBRMaterialScratch,
  releaseScratch: releasePBRMaterialScratch
};

export const states = {
  track: trackPBR,
  untrack: untrackPBR,
  clearTracked: clearTrackedPBR,
  getTracked: getTrackedPBR,
  migrate: migratePBR,
  migrateAll: migrateAllPBRStates
};

export const precision = {
  getPrecision: getPrecision,
  setPrecision: setPrecision,
  getArrayType: getArrayType,
  onPrecisionChange: onPrecisionChange
};

export const animation = {
  createFixedStepScheduler: createFixedStepScheduler,
  createFieldStream: createPBRFieldStream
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
  noiseFamily: noiseFamily,
  blueNoise: blueNoise
};

export const namespace = {
  fields: fields,
  materials: materials,
  generation: generation,
  textures: textures,
  gpu: gpu,
  transfer: transfer,
  pools: pools,
  states: states,
  precision: precision,
  animation: animation,
  math: math
};

export default {
  VERSION,
  fields,
  materials,
  generation,
  textures,
  gpu,
  transfer,
  pools,
  states,
  precision,
  animation,
  math,
  namespace,
  PBRMaterialScratch,
  PBRFieldBatchState,
  createPBRBatch,
  createPBRMaterialScratchPool,
  acquirePBRMaterialScratch,
  releasePBRMaterialScratch,
  createPBRFieldStream,
  createFixedStepScheduler,
  getPrecision,
  setPrecision,
  getArrayType,
  onPrecisionChange,
  trackPBR,
  untrackPBR,
  clearTrackedPBR,
  getTrackedPBR,
  migratePBR,
  migrateAllPBRStates,
  pbrBatchToTransferable,
  pbrBatchFromTransferable,
  flagPBRUpload,
  syncPBRFieldToAttribute,
  buildPBRTexture,
  buildPBRTextureChunked,
  writePBRTextureToDataTexture,
  generatePBRFields,
  generatePBRFieldsChunked,
  createMaterialParameters,
  blendMaterialParameters,
  blendMaterialPresetWeights,
  resolveShaderMode,
  MATERIAL_PRESETS,
  PBR_PARAMETER_SCHEMA,
  PARAM_KEYS,
  FIELD_NAMES,
  FIELD_CHANNELS
};

