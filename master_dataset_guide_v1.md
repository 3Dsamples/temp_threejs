# MASTER TOPOLOGICAL FILE CATEGORY MAP
# Reordered from:
#   - BATCH 1 — CONFIRMED FILE CATEGORIES / LIBRARY NAMES / SHORT USE DATASET
#   - CALCULUS DATABASE — FEATURE CATEGORY MAP
#   - 03_core_folder_database_v5.md categorized map
#   - 04_special_folder_database_v2.md categorized map
#   - 04_special_folder_database_v2.md completion audit continuation
#
# Rules preserved:
#   - Duplicate numeric prefixes are preserved exactly as found.
#   - Case variants and spelling variants are preserved exactly as found.
#   - Alias / referenced-only identities are preserved in the final audit section.
#   - Categories are ordered by topological dependency hierarchy:
#     foundation -> math -> spatial -> ECS -> GPU -> procedural -> simulation ->
#     calculus -> tensors -> indexing -> scene -> geometry -> streaming ->
#     animation -> vertex processing -> physics -> compression -> validation ->
#     post-processing -> screen-space lighting -> aliases.

[01_HIGH_PERFORMANCE_FOUNDATION_POOL_PRECISION_SCHEDULING]
LIBRARY: PERF-CORE
USE: zero-GC pools, SOA foundation, 8/16/32/64-bit precision ladder, chunked scheduling, time budget, temporary pools, exact compensation, floating-origin support
FILES:
001_common.js — Pool authority, precision ladder, SOA helpers, Neumaier summation, chunked async, time budget, temporary pools
016_double.js — Distance-based precision selection, floating-origin support, high-precision coordinate transitions
073_conplex.js — Double-double exact accounting, byte/math precision compensation, >2^53 safe accumulation
078_Numeric.js — High-performance numeric core, scalar numeric kernels, stable numeric base
081_Precision.js — Precision registry, precision ladder control, dtype selection
083_Scalar.js — Scalar kernel authority, low-level math primitives, chunked/striped scalar surfaces

[02_2D_3D_LINEAR_ALGEBRA_VECTORS_MATRICES_TRANSFORMS]
LIBRARY: MATH-2D3D
USE: vectors, matrices, transforms, instance math, sprite/2D facing, 3D basis ops, batched transform math, matrix inspection
FILES:
002_vec2.js — 2D vector math, hash/noise primitives, lightweight geometry math foundation
003_vec3.js — 3D vector math, transform kernels, distance/normalize/cross/dot authority
004_vec4.js — 4D vector math, color/transform lanes, sRGB/linear transfer support
005_mat2.js — 2D matrix math, planar transforms, sprite/2D basis operations
007_mat4.js — 4D matrix math, world/view/projection transforms, TRS composition, SOA matrix lanes
077_LinearAlgebra.js — General linear-algebra API, vector/matrix operations, decomposition entry points
087_LinearAlgebra.js — Extended linear-algebra API, batched ops, matrix utilities
101_MatrixSymmetric.js — Symmetric matrix structures, SPD support, metric/strain/inertia helpers
104_MatrixMathOps.js — Element-wise matrix math, broadcast ops, SOA matrix arithmetic
105_MatrixInspect.js — Matrix inspection, shape/dtype/range diagnostics, debug/validation helpers

[03_SPATIAL_GEOMETRY_BOUNDING_PRIMITIVES_HIT_TEST_BASES]
LIBRARY: GEO-SPATIAL
USE: planes, AABB/Box3, oriented boxes, line segments, rays, bounds, hit-test bases, picking primitives
FILES:
010_Plane.js — Plane mathematics, half-space tests, clipping/reflection primitives
012_Box3.js — Axis-aligned bounding box authority, AABB merge/transform/containment tests
057_Box3.js — Alternate Box3 identity retained as found, AABB geometry helper variant
059_OBB.js — Oriented bounding box authority, Jacobi eigen decomposition, OBB fit/collision helpers
062_Line3.js — 3D line segment math, closest-point/intersection primitives
064_Ray.js — Ray mathematics, origin/direction lanes, ray-sphere/ray-box/ray-triangle bases

[04_ECS_LIVING_WORLD_STRUCTURE_WORKER_PARALLELISM]
LIBRARY: ECS-WORLD
USE: components, queries, relationships, advanced world logic, serialization, worker ECS, deterministic parallel offload
FILES:
010_bitECS_core.js — Core ECS registry, component storage, deterministic mulberry32, SoA entity foundation
011_bitECS_adv_world.js — Advanced world logic, relationships, queries, systems, living-world context
011_bitECS_serialization.js — ECS serialization/deserialization, deterministic replay, world snapshot lanes
013_bitECS_worker_pool.js — Worker availability, worker-pool warm-up, drain, parallel offload control

[05_GPU_BRIDGE_RENDER_STREAMING_BACKEND_RUNTIME]
LIBRARY: GPU-STREAM
USE: WebGL2 bridge, instance streams, packed attributes, material params, partial uploads, backend hooks, computation runtime
FILES:
014_bitECS_gpu_bridge.js — WebGL2 backend bridge, GPU update ranges, excluded-feature guards, partial upload authority
070_Backend.js — Backend hooks, render/compute backend abstraction, engine-side GPU attachment
074_Computation.js — Computation runtime, GPU/CPU task dispatch, attribute packaging, DataTexture upload planning
108_GLBufferAttribute.js — Raw GPU buffer binding metadata, WebGL2 attribute binding descriptors

[06_PROCEDURAL_NOISE_FRACTAL_SPECIAL_FUNCTION_FIELD_GENERATION]
LIBRARY: NOISE-PROC
USE: simplex, fBm, curl, fractals, density curves, terrain/cloud/nebula/flow fields, special procedural math kernels
FILES:
017_simplex-noise.js — Simplex/FBM noise, octave selection, procedural displacement fields
039_fractals.js — Fractal generation, recursive/iterative field synthesis, procedural detail lanes
040_noise-family.js — Noise family authority, value/gradient/perlin/curl-style procedural kernels
084_Special.js — Special functions, gamma/beta/erf-class helpers, procedural/material sampling support

[07_SIMULATION_SOLVERS_NUMERICAL_STABILITY_SYSTEMS]
LIBRARY: SIM-SOLVE
USE: sparse/dense systems, CG solves, stable reductions, Neumaier accumulation, robust clocks, solver diagnostics
FILES:
036_sparse-systems.js — Sparse linear system assembly, CSR/COO-style lanes, iterative solve support
037_dense-systems.js — Dense linear system assembly, batched solve support, small-system kernels
038_numerical-stability.js — Approximate equality, stable hypot, compensated accumulators, robust numeric guards

[08_ANIMATION_ENGINE_LOOP_TIMING_EVENT_RUNTIME]
LIBRARY: ANIM-ENGINE
USE: easing, springs, timelines, fixed-step engine, timers, scroll-linked sources, DOM-free text utils, event dispatch, clocking
FILES:
020_animation.js — Easing functions, springs, tweens, animation curves, timeline helpers
021_engine.js — GlobalEngine attachment, system registration, frame-phase orchestration
022_text.js — DOM-free text utilities, glyph/metrics descriptors, debug/UI text data lanes
023_timer.js — Fixed-step scheduler, accumulator timing, simulation/animation step control
024_scroll.js — Scroll-linked source math, camera/path scroll parameters, DOM-free timeline input
107_EventDispatcher.js — DOM-free/WebGPU-free event dispatch, listener pools, deterministic notification
123_Clock.js — Time tracking, delta accumulation, animation/simulation stepping input

[09_COLOR_MATERIAL_DATA_PIPELINE_PERCEPTUAL_COLOR]
LIBRARY: COLOR-MAT
USE: color spaces, tone mapping, LUTs, palettes, gradients, PBR/anime/semi-real material parameters, perceptual color pipelines
FILES:
032_color-system.js — Color system authority, palettes, gradients, material color routing
058_ColorSpace.js — Color-space conversions, primaries/transfer functions, working-space management
070_PerceptualColor.js — Perceptual color conversion, OKLab/OKLCH, tinting, chromatization, color attribute packing

[10_NUMERICAL_CALCULUS_INTEGRATION_DIFFERENTIAL_OPERATORS]
LIBRARY: NUM-CALC
USE: derivatives, quadrature, ODE/RK steps, limits, Taylor, complex-step math, calculus kernels
FILES:
069_integrate_ext.js — Integration extensions, quadrature rules, definite/indefinite integral kernels
071_Calculus.js — Core calculus API, derivative/integral composition, numerical calculus helpers
073_Complex.js — Complex-step mathematics, analytic derivative support, complex numeric lanes

[11_AUTODIFF_OPTIMIZATION_VARIATIONAL_DUAL_NUMBERS]
LIBRARY: AD-OPT
USE: gradients, Jacobians, Hessians, optimizers, energy minimization, parameter solving, forward-mode autodiff
FILES:
069_Autodiff.js — Automatic differentiation API, gradient/Jacobian/Hessian assembly
069_variational_ext.js — Variational extensions, functional derivatives, energy variational kernels
079_Optimization.js — Optimizers, line search, Newton/gradient descent variants, parameter solving
180_dual-numbers.js — Forward-mode automatic differentiation, dual-number SOA lanes, derivative/Jacobian propagation

[12_MATRIX_API_ML_MATRIX_STATISTICAL_MATRIX]
LIBRARY: LIN-ALG-ML
USE: machine-learning matrix helpers, matrix statistics, covariance-style summaries, batched matrix analytics
FILES:
088_MatrixML.js — Matrix ML helpers, feature/target lanes, learning-oriented matrix utilities
104_MatrixStat.js — Matrix statistics, covariance/correlation summaries, batched statistical lanes

[13_MATRIX_DECOMPOSITIONS_LINEAR_SOLVERS_FACTORIZATIONS]
LIBRARY: MAT-SOLVE
USE: LU, QR, Cholesky, SVD, EVD, NIPALS, determinant, rank/null-space, pseudo-inverse, sparse linear dependencies
FILES:
079_sparse_ext.js — Sparse extension kernels, sparse factorization support, solver utilities
090_MatrixLU.js — LU decomposition, pivot lanes, triangular solve support
091_MatrixQR.js — Householder QR, orthogonalization, least-squares preparation, basis extraction
092_MatrixCholesky.js — Cholesky decomposition, SPD solves, covariance/metric factorization
093_MatrixSVD.js — Singular value decomposition, low-rank approximation, pseudoinverse support
094_MatrixEVD.js — Eigenvalue decomposition, symmetric eigen routines, spectral analysis
095_MatrixNIPALS.js — NIPALS partial SVD/PCA style iteration, large sparse matrix approximation
095_matrixDCUtil.js — Divide-and-conquer utilities, decomposition helper lanes
096_MatrixDecompositions.js — Unified decomposition registry, factorization dispatch, solver contracts
100_MatrixDeterminant.js — Determinant computation, stability-aware product/trace methods
102_MatrixPseudoInverse.js — Moore-Penrose inverse, constrained least squares, IK/projection support
103_MatrixLinearDependencies.js — Rank detection, null-space basis, linear dependency analysis

[14_STATISTICS_PROBABILITY_DISTRIBUTIONS_UNCERTAINTY]
LIBRARY: STAT-PROB
USE: sampling, PDF/CDF, moments, regression, covariance, KDE, stochastic material support, uncertainty propagation
FILES:
075_Distribution.js — Probability distributions, sampling lanes, PDF/CDF/quantile helpers
082_Probability.js — Probability utilities, Bayes/rule helpers, stochastic event lanes
085_Statistics.js — Statistical estimators, moments, regression helpers, sample summaries
086_Uncertainty.js — Uncertainty propagation, confidence bounds, measurement-noise modeling
181_statistics.js — Descriptive statistics, mean/variance/std-dev/median/min/max, histograms, outliers, moving stats

[15_SIGNAL_PROCESSING_CONVOLUTION_FFT_MULTIRESOLUTION]
LIBRARY: SIG-FFT
USE: 1D/2D/ND convolution, separable blur, FFT filters, sobel/laplacian, wavelets, spectral analysis, image-kernel math
FILES:
089_MatrixConvolution.js — Matrix convolution kernels, separable/non-separable filters, image/mesh signal ops
106_ConvolutionFFT.js — FFT-based convolution, spectral filtering, circular/linear convolution planning
181_fft.js — FFT/DFT/IFFT/2D transform authority, window functions, spectral bins, bulk SOA transform planning
182_wavelets.js — Wavelet/multiresolution authority; supplied excerpt also embeds procedural tree-assembler heading, retained as alias until source separation is confirmed

[16_LIGHTING_SHADING_ARCHVIZ_NPR_IESS_RADIOMETRY_LTC]
LIBRARY: LIGHT-SHADE
USE: PBR/anime/NPR shading, archviz lighting, daylighting, radiometry, IES profiles, LTC area-light math, spectral light parameters
FILES:
071_IESLighting.js — IES profile handling, luminous intensity distributions, practical fixture datasets
072_ArchvizLighting.js — Archviz lighting models, studio/daylight presets, exposure/white-balance parameters
072_radiometric_ext.js — Radiometric extensions, physical light units, luminance/illuminance conversions
073_daylighting_ext.js — Daylighting models, sun/sky parameters, time-zone/season solar math
073_ltc_ext.js — Linearly transformed cosine area-light math, rectangular light integration kernels
089_shading_ext.js — Shading extensions, BRDF/BSDF helpers, NPR/semi-real/PBR blend controls

[17_VOLUMETRIC_SSS_PARTICIPATING_MEDIA]
LIBRARY: VOL-SSS
USE: volume marching, absorption/scattering, skin SSS, screen-space SSS, participating media, fog/cloud/volume descriptors
FILES:
074_sss_ext.js — Subsurface scattering extensions, dipole/approximation kernels, skin/material SSS parameters
075_volumetric_ext.js — Volumetric rendering math, phase functions, extinction/scattering lanes
076_sss_ext.js — Alternate SSS extension identity retained as found, screen-space/material SSS variant

[18_TENSOR_CORE_EINSUM_TRANSFORM_STRUCTURE_RIEMANNIAN_METRIC_LOD]
LIBRARY: TENSOR-LOD
USE: tensor contraction, einsum-style operations, batched transforms, terrain relief/curvature, SPD metrics, adaptive mesh LOD density
FILES:
088_tensor_ext.js — Tensor extension authority, einsum-style contraction, spectral/lighting tensor math
196_transform-tensors.js — Batched transform and normal tensor engine, world-matrix composition, non-uniform-scale normal correction
197_structure-tensors.js — Terrain relief/curvature structure-tensor engine, ridge/valley/flow/anisotropic LOD fields
202_riemannian-metric-tensors.js — Riemannian/SPD metric tensor engine, adaptive mesh LOD sizing, metric interpolation/curvature fields

[19_3D_GEOMETRY_ANALYSIS_SPATIAL_FITTING_INDEXING_BVH_KD_DYNAMIC_GRID]
LIBRARY: GEO-3D-INDEX
USE: 3D geometry kernels, covariance ellipsoids, spatial fitting, BVH, dynamic BVH, KD-tree, dynamic grid, broad-phase queries
FILES:
076_Geometry.js — 3D geometry kernels, spatial fitting, covariance ellipsoids, geometry analysis helpers
186_bvh.js — Bounding-volume hierarchy authority, AABB node/leaf construction, split heuristics, ray/collision/culling descriptors
187_dynamic-bvh.js — Dynamic BVH/hierarchical spatial partition authority, adaptive refit, moving-object insertion/removal/update
188_dynamic-grid.js — Dynamic uniform/spatial-hash/octree grid authority, adaptive cell partitioning, broad-phase queries
189_kd-tree.js — KD-tree spatial indexing, axis-split trees, nearest-neighbor/range/ray queries, dynamic point updates

[20_HASHING_GALACTIC_SCALE_COORDINATE_FRAMES]
LIBRARY: SCALE-HASH
USE: deterministic hashing, spatial 3D hashing, galactic coordinate frames, scale bands, origin modes, camera-relative packing, origin-drift correction
FILES:
183_hash-functions.js — Deterministic hash authority, FNV/Murmur/XXHash/CRC/City/SipHash variants, bulk SOA hash lanes
184_galactic-scale.js — Galactic coordinate frames, scale bands, double-double position storage, small-to-galactic precision transitions

[21_SCENE_GRAPH_DRAWABLES_INSTANCING]
LIBRARY: SCENE-DRAW
USE: scene-graph nodes, drawable meshes, instanced drawables, repeated mesh aggregation, instance SOA publication, draw scheduling
FILES:
126_Object3D.js — Scene-graph node, transform hierarchy, pooled entity lifecycle, world-matrix propagation
126_Mesh.js — Drawable mesh node, geometry/material binding, draw scheduling, density-ladder hooks
127_InstancedMesh.js — GPU instanced drawable, 1M..10M instance batches, TRS/matrix lanes, density LOD
166_VertexInstancingBridge.js — Instance-source bridge, repeated mesh aggregation, instance SOA publication

[22_GEOMETRY_ATTRIBUTES_BUFFERS_INTERLEAVED_INSTANCED_GEOMETRY_MEMORY_POOLS]
LIBRARY: GEO-BUF-POOL
USE: vertex attributes, instanced attributes, interleaved buffers, buffer geometry, instanced buffer geometry, byte estimation, geometry pooling, SOA streams
FILES:
117_BufferAttribute.js — Vertex attribute engine, typed arrays, normalized flags, usage hints, precision metadata
118_InstancedBufferAttribute.js — Per-instance attribute storage, divisor handling, instanced upload lanes
119_InstancedInterleavedBuffer.js — Instanced interleaved buffer, compact multi-attribute instance layout
120_BufferGeometry.js — Buffer geometry container, attribute/index registry, bounds, draw ranges, morph/skin hooks
121_InterleavedBufferAttribute.js — Interleaved attribute view, stride/offset access, compact vertex layout
122_InstancedBufferGeometry.js — Instanced buffer geometry container, per-instance attribute registry, instanced draw ranges
132_BufferMemory.js — Buffer byte estimation, attribute packing, memory accounting, upload-size planning
133_GeometryPool.js — Pooled geometry/attribute recycling, lease management, zero-GC geometry reuse
135_AttributeStream.js — SOA attribute streaming, channel semantics, dirty ranges, precision switching, shader descriptors
136_IndexStream.js — SOA index streaming, topology lanes, index precision ladder, degenerate clearing, draw descriptors

[23_CONTEXT_LAYERS_RENDER_TARGETS_UNIFORMS_MATERIAL_PARAM_CONTAINERS]
LIBRARY: RT-UNIFORM
USE: visibility layers, shader uniforms, uniform groups, 2D/3D/array render targets, atlas/batch targets, volume/GI/fog buffers
FILES:
109_Layers.js — 32-bit visibility layer masks, render/physics/culling context filtering
111_Uniform.js — Shader uniform holder, typed value storage, precision-aware uniform updates
112_UniformsGroup.js — Uniform buffer group, structured shader parameter packing
113_RenderTarget.js — 2D render target descriptor, color/depth attachment metadata
114_RenderTarget3D.js — Volumetric 3D render target, TEXTURE_3D descriptors, fog/volume/GI buffers
115_RenderTargetArray.js — Array-layer render target, TEXTURE_2D_ARRAY descriptors, atlas/batch targets

[24_STREAMING_LOD_CULLING_MESHLETS_CLIPMAPS_TILE_STREAMERS_OVERDRAW_SORTING]
LIBRARY: STREAM-LOD-CULL
USE: asset streaming, LOD selection, progressive meshes, PVS, frustum culling, hierarchical Z, 2D/3D tile streaming, chunk grids, meshlets, vertex cache optimization, clipmaps, decimation, streaming priority, culling prepass, overdraw sorting
FILES:
137_AssetStreamScheduler.js — Priority asset scheduler, dependency chains, MinHeap jobs, cache eviction, streaming state
138_LOD.js — Level-of-detail selection, density bands, camera-driven LOD transitions
138_ProgressiveMeshStream.js — Progressive mesh streaming, screen-space error, refinement/coarsening control
139_PVSOcclusionCuller.js — Potentially visible set, occlusion hints, visibility bytes, draw-candidate lanes
140_FrustumCull.js — Frustum plane classification, AABB/sphere/OBB rejection, visible-item compaction
141_HierarchicalZBuffer.js — Hierarchical depth occupancy, occlusion pyramid, conservative hidden-region tests
142_Tile2DStreamer.js — 2D tile streaming, Morton/Hilbert keys, camera-driven tile residency, sprite/tile batches
143_Tile3DStreamer.js — 3D tile/voxel streaming, sparse bricks, density atlases, volume tile residency
144_ChunkGrid.js — World chunk grid, floating-origin chunks, streaming boundaries, spatial indexing
149_MeshletCluster.js — Meshlet clustering, cone/frustum culling, GPU-driven draw descriptors, cluster residency
150_VertexCacheOptimizer.js — Vertex/index cache optimization, FIFO/LRUV-like ordering, overdraw-aware sorting
152_GeometryClipmap.js — Losasso-Hoppe style geometry clipmaps, crack-free terrain/surface LOD, camera-centered rings
165_VertexDecimationLOD.js — Continuous vertex decimation, QEM-style reduction, LOD chain generation, weld-safe simplification
166_VertexClusterMeshlet.js — Vertex-cluster/meshlet partitioning, centroids, bounding spheres, normal cones, adjacency graphs
167_VertexStreamingPriority.js — Camera-aware streaming priority, prefetch/eviction ranking, residency queues, bandwidth control
174_VertexCullingPrepass.js — CPU culling prepass, frustum/small-triangle/backface/LOD/material/physics rejection
175_VertexOverdrawSorter.js — Front-to-back opaque sorting, back-to-front transparency sorting, depth bucketing, pass-aware ordering

[25_ANIMATION_SKINNING_MORPH_VERTEX_TRANSFORM]
LIBRARY: ANIM-SKIN-MORPH
USE: animation curve sampling, vertex transform pipelines, skeletal palettes, dual-quaternion blending, sparse morph deltas, skinning-compatible morph evaluation
FILES:
129_VertexTransform.js — Vertex transform authority, position/normal/tangent lane transforms, deformation pipeline bridge
153_AnimationCurveSampler.js — Animation curve sampling, keyframe interpolation, tween/spring modes, track stepping
170_VertexSkinningPalette.js — Skeletal animation palette, dual-quaternion blending, influence compression, bone-texture descriptors
171_VertexMorphDeltaStream.js — Sparse morph delta streaming, target blending, LOD activation, skinning-compatible morph evaluation

[26_PROCEDURAL_VERTEX_PROCESSING_NORMALS_TANGENTS_WELDING_DISPLACEMENT_OUTLINES_PRIMITIVES]
LIBRARY: PROC-VERTEX
USE: NPR outlines, smooth/sharp normals, MikkTSpace tangents, procedural primitives, vertex welding, topology repair, density/noise/SDF/grid displacement
FILES:
147_OutlineNormals.js — NPR outline geometry, constant pixel-width outlines, curvature-aware thickness, silhouette support
153_VertexNormalTangentAuthority.js — Smooth/sharp normals, MikkTSpace-compatible tangents, UV-gradient tangent solve, bitangent generation
155_ProceduralPrimitives.js — Procedural primitive generation, parametric meshes, terrain/voxel/surface seeds, bounded output lanes
163_VertexWeldingDeduplication.js — Vertex welding, duplicate removal, attribute consistency, deterministic remap tables, topology repair
173_VertexDisplacementField.js — Density/noise/SDF/grid displacement, normal/gradient/SDF projection, procedural terrain and organic deformation

[27_SIMULATION_PHYSICS_COLLISION_AI_INTERACTION]
LIBRARY: PHYS-AI
USE: raycasting, picking, AI sensing, ballistics, soft-body/cloth/ragdoll, hair/fur grooming, vertex-derived colliders, convex hulls, triangle-mesh BVH physics lanes
FILES:
124_Raycaster.js — Ray casting, picking, AI sensing, projectile intersection, spatial query entry point
125_ballistisc_AI_sensors.js — Unified AI perception, ballistics, sensor rays, target acquisition, context-aware gameplay queries
160_SoftBodySolver.js — Soft-body/cloth/jelly/ragdoll solving, constraint projection, external physics binding, per-vertex simulation
161_HairFurGrooming.js — Hair/fur grooming and dynamics, strand SOA lanes, root/segment physics, LOD-aware strand reduction
178_VertexPhysicsCollider.js — Vertex-derived colliders, AABB/OBB/sphere/capsule/convex hull/triangle-mesh BVH lanes, physics-role tagging

[28_PRECISION_QUANTIZATION_COMPRESSION_UPLOAD_PLANNING]
LIBRARY: PREC-COMP-UPLOAD
USE: vertex compression, adaptive precision governance, attribute quantization, dirty-range upload planning, bandwidth reduction, data-texture descriptors
FILES:
133_VertexCompressor.js — Vertex/index/instance compression, quantized codecs, data-texture descriptors, lossy/lossless lanes
168_VertexAdaptivePrecision.js — Real-time 8/16/32/64-bit adaptive precision governor, hysteresis, galactic/tiny-detail switching
169_VertexAttributeQuantizer.js — Advanced attribute quantization, UNORM8/16, oct encoding, hi-lo pairs, PBR/anime quality preservation
176_VertexUploadPlanner.js — Dirty-range coalescing, alignment-aware upload packets, partial GPU upload planning, bandwidth reduction

[29_VALIDATION_DIAGNOSTICS_REGRESSION_QA]
LIBRARY: QA-VALIDATE
USE: deterministic validation, precision stability, topology repair checks, LOD/stream/skin/morph/physics regression gates
FILES:
179_VertexValidationSuite.js — Deterministic validation, precision stability, topology repair checks, LOD/stream/skin/morph/physics regression gates

[30_BLOOM_HDR_VECTOR_VFX_POSTPROCESSING]
LIBRARY: BLOOM-VFX
USE: vector bloom paths, point/particle bloom, species packs, unified bloom orchestration, HDR glow, tone mapping, mip chains, composite descriptors
FILES:
188_vector-bloom-path.js — Vector bloom path authority, HDR glow, SDF segment distance, blur kernels, mip chains, tone mapping, path-source bloom descriptors
190_vector-bloom-point.js — Point/particle bloom source authority, radius/intensity/threshold/softness lanes, HDR point emission, species-ready point descriptors
191_vector-bloom-species-pack.js — Bloom species-pack authority, fire/water/energy/etc. species profiles, falloff curves, spectral emission, multi-species blending
192_vector-bloom.js — Unified vector bloom orchestration, path/point/species/emissive-mesh/particle/custom sources, quality tiers, blend modes, final bloom output publication

[31_SCREEN_SPACE_REFLECTION_GLOBAL_ILLUMINATION_FORMULA_CONTRACTS]
LIBRARY: SSR-SSGI
USE: formula-only SSR/SSGI mathematics, BRDF/GGX terms, Hi-Z traversal, DDA stepping, temporal reprojection, cone/ray sampling, irradiance accumulation, denoise parameter blocks
FILES:
203_ssr.js — Formula-only screen-space reflection mathematics, specular BRDF/GGX terms, roughness-to-mip, Hi-Z traversal, DDA stepping, hit refinement, temporal denoise inputs
204_ssgi.js — Formula-only screen-space global illumination mathematics, cone/ray sampling, visibility, irradiance accumulation, denoise/reprojection parameter blocks

[32_SOURCE_DUPLICATE_ALIAS_REFERENCED_ONLY_IDS_RETAINED_AS_FOUND]
NOTE: These entries are not new primary categories; they preserve inconsistencies, duplicate numeric prefixes, case variants, alias identities, and referenced-only authorities exactly as found in the supplied databases/excerpts.
FILES:
010_Plane.js — Duplicate numeric prefix with 010_bitECS_core.js; spatial-plane authority
010_bitECS_core.js — Duplicate numeric prefix with 010_Plane.js; ECS core authority
011_bitECS_adv_world.js — Duplicate numeric prefix with 011_bitECS_serialization.js; advanced ECS world authority
011_bitECS_serialization.js — Duplicate numeric prefix with 011_bitECS_adv_world.js; ECS serialization authority
057_Box3.js — Feature alias/inconsistent id with 012_Box3.js; alternate Box3 identity
069_integrate_ext.js — Duplicate numeric prefix with 069_Autodiff.js and 069_variational_ext.js; integration extension authority
069_Autodiff.js — Duplicate numeric prefix with 069_integrate_ext.js and 069_variational_ext.js; autodiff authority
069_variational_ext.js — Duplicate numeric prefix with 069_integrate_ext.js and 069_Autodiff.js; variational extension authority
070_Backend.js — Duplicate numeric prefix with 070_PerceptualColor.js; backend authority
070_PerceptualColor.js — Duplicate numeric prefix with 070_Backend.js; perceptual color authority
071_Calculus.js — Duplicate numeric prefix with 071_IESLighting.js; calculus authority
071_IESLighting.js — Duplicate numeric prefix with 071_Calculus.js; IES lighting authority
072_ArchvizLighting.js — Duplicate numeric prefix with 072_radiometric_ext.js; archviz lighting authority
072_radiometric_ext.js — Duplicate numeric prefix with 072_ArchvizLighting.js; radiometric extension authority
073_Complex.js — Case/spelling variant and duplicate numeric prefix with 073_conplex.js, 073_daylighting_ext.js, 073_ltc_ext.js; complex-step calculus authority
073_conplex.js — Case/spelling variant and duplicate numeric prefix with 073_Complex.js, 073_daylighting_ext.js, 073_ltc_ext.js; double-double exact accounting authority
073_daylighting_ext.js — Duplicate numeric prefix with 073_Complex.js, 073_conplex.js, 073_ltc_ext.js; daylighting extension authority
073_ltc_ext.js — Duplicate numeric prefix with 073_Complex.js, 073_conplex.js, 073_daylighting_ext.js; LTC area-light extension authority
074_Computation.js — Duplicate numeric prefix with 074_sss_ext.js; computation runtime authority
074_sss_ext.js — Duplicate numeric prefix with 074_Computation.js; SSS extension authority
075_Distribution.js — Duplicate numeric prefix with 075_volumetric_ext.js; distribution authority
075_volumetric_ext.js — Duplicate numeric prefix with 075_Distribution.js; volumetric extension authority
076_Geometry.js — Duplicate numeric prefix with 076_sss_ext.js; 3D geometry authority
076_sss_ext.js — Duplicate numeric prefix with 076_Geometry.js; alternate SSS extension authority
079_sparse_ext.js — Duplicate numeric prefix with 079_Optimization.js; sparse extension authority
079_Optimization.js — Duplicate numeric prefix with 079_sparse_ext.js; optimization authority
088_MatrixML.js — Duplicate numeric prefix with 088_tensor_ext.js; matrix ML authority
088_tensor_ext.js — Duplicate numeric prefix with 088_MatrixML.js; tensor extension authority
089_shading_ext.js — Duplicate numeric prefix with 089_MatrixConvolution.js; shading extension authority
089_MatrixConvolution.js — Duplicate numeric prefix with 089_shading_ext.js; matrix convolution authority
095_MatrixNIPALS.js — Duplicate numeric prefix with 095_matrixDCUtil.js; NIPALS authority
095_matrixDCUtil.js — Duplicate numeric prefix with 095_MatrixNIPALS.js; divide-and-conquer utility authority
104_MatrixMathOps.js — Duplicate numeric prefix with 104_MatrixStat.js; matrix math ops authority
104_MatrixStat.js — Duplicate numeric prefix with 104_MatrixMathOps.js; matrix statistics authority
126_Object3D.js — Duplicate numeric prefix with 126_Mesh.js; scene-graph node authority
126_Mesh.js — Duplicate numeric prefix with 126_Object3D.js; drawable mesh authority
133_GeometryPool.js — Duplicate numeric prefix with 133_VertexCompressor.js; geometry recycling authority
133_VertexCompressor.js — Duplicate numeric prefix with 133_GeometryPool.js; compression authority
138_LOD.js — Duplicate numeric prefix with 138_ProgressiveMeshStream.js; LOD selection authority
138_ProgressiveMeshStream.js — Duplicate numeric prefix with 138_LOD.js; progressive streaming authority
153_AnimationCurveSampler.js — Duplicate numeric prefix with 153_VertexNormalTangentAuthority.js; animation sampling authority
153_VertexNormalTangentAuthority.js — Duplicate numeric prefix with 153_AnimationCurveSampler.js; normal/tangent authority
154_VertexDecimationLOD.js — Alias/reference inconsistency with 165_VertexDecimationLOD.js; decimation LOD alias
155_ProceduralPrimitives.js — Duplicate numeric prefix with 155_VertexClusterMeshlet.js; procedural primitive authority
155_VertexClusterMeshlet.js — Duplicate numeric prefix with 155_ProceduralPrimitives.js; alias/reference inconsistency with 166_VertexClusterMeshlet.js
162_VertexDisplacementField.js — Alias/reference inconsistency with 173_VertexDisplacementField.js; displacement field alias
166_VertexInstancingBridge.js — Duplicate numeric prefix with 166_VertexClusterMeshlet.js; instancing bridge authority
166_VertexClusterMeshlet.js — Duplicate numeric prefix with 166_VertexInstancingBridge.js; meshlet partitioning authority
177_VertexInstancingBridge.js — Alias/reference inconsistency with 166_VertexInstancingBridge.js; instancing bridge alias
181_fft.js — Duplicate numeric prefix with 181_statistics.js; FFT/signal authority
181_statistics.js — Duplicate numeric prefix with 181_fft.js; statistics authority
186_bvh.js — Explicit/referenced BVH authority retained as found; static BVH construction/refit/traversal
187_dynamic-bvh.js — Canonical path identity found under numeric header 188 in supplied excerpt; dynamic BVH/grid authority
188_dynamic-grid.js — Numeric-header alias retained; same source region as 187_dynamic-bvh.js; dynamic grid authority
188_vector-bloom-path.js — Duplicate numeric prefix with 188_dynamic-grid.js; vector bloom path authority
190_vector-bloom-point.js — Explicit/referenced point-bloom authority retained as found
195 — Referenced-only entity-innermost SOA tensor core authority; exact filename not evidenced in supplied excerpt
198 — Referenced-only real spherical-harmonic basis authority; exact filename not evidenced in supplied excerpt
201 — Referenced-only Rec.709 luminance / exact sRGB transfer authority; exact filename not evidenced in supplied excerpt

[33_VERY_SHORT_DATASET_MASTER_LIBRARY_RECOMMENDATION]
LIBRARY_NAME: MicroMasterStaticSceneCore
PURPOSE: Smallest practical master subset for tiny static 2D/3D datasets across math, core scene geometry, and minimal spatial/query support, without streaming, physics, animation, galactic scale, bloom, SSR, SSGI, tensor, FFT, or volumetric overhead.
USE_FOR: Very short datasets, tiny prop sets, simple 2D/3D test scenes, minimal mesh inspection, static collision/query prototypes, low-memory Android 64-bit prototypes.
FILES:
001_common.js
002_vec2.js
003_vec3.js
004_vec4.js
005_mat2.js
007_mat4.js
010_Plane.js
012_Box3.js
064_Ray.js
010_bitECS_core.js
013_bitECS_worker_pool.js
014_bitECS_gpu_bridge.js
109_Layers.js
117_BufferAttribute.js
120_BufferGeometry.js
126_Object3D.js
126_Mesh.js
132_BufferMemory.js
135_AttributeStream.js
136_IndexStream.js