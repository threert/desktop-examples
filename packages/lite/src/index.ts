// lite: a small, fast WebGPU renderer for desktop pets (see README.md).
export { Renderer, Mesh, type DirectionalLight, type Environment, type Geometry, type Material, type MaterialParams, type RendererOptions, type Sprite, type Texture, type TextureOptions } from "./renderer.ts";
export { parseGlb, decodeImage, type Gltf, type GltfMaterial, type GltfNode, type GltfPrimitive } from "./gltf.ts";
export { normalMatrix, multiply } from "./math.ts";
