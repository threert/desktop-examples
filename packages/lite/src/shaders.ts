// WGSL for lite. The standard material mirrors, expression for expression, what three.js r187's
// node system generates for MeshStandardMaterial (metal/roughness PBR, IBL from a PMREM cube, the
// DFG lookup table, multi-scattering compensation, specular occlusion, directional lights): the
// same operations in the same order, so the two renderers can agree to the bit. Variants switch
// the texture maps on and off and set the number of lights; nothing is generated per frame.
// three.js is MIT licensed (Copyright © 2010-2026 three.js authors); the mipmap shader is its own.

export interface StandardFeatures {
  baseMap: boolean;
  aoMap: boolean;
  metalRoughMap: boolean;
  normalMap: boolean;
  emissiveMap: boolean;
  /** "opaque" | "mask" | "blend" */
  alpha: "opaque" | "mask" | "blend";
  lights: number;
}

export const featureKey = (f: StandardFeatures) =>
  `${+f.baseMap}${+f.aoMap}${+f.metalRoughMap}${+f.normalMap}${+f.emissiveMap}${f.alpha[0]}${f.lights}`;

/** Group 0: the frame. Byte layout is mirrored by Renderer.writeFrame. */
const frameStruct = (lights: number) => `
struct Light {
  color : vec3<f32>,
  position : vec3<f32>,
  aim : vec3<f32>,
};
struct Frame {
  projection : mat4x4<f32>,
  view : mat4x4<f32>,
  cameraWorld : mat4x4<f32>,
  lights : array<Light, ${Math.max(1, lights)}>,
};
@group( 0 ) @binding( 0 ) var<uniform> frame : Frame;
`;

/** Group 1: the mesh (transform + material). Byte layout is mirrored by Renderer.writeObject. */
const objectStruct = `
struct Object {
  model : mat4x4<f32>,
  envRotation : mat4x4<f32>,
  normalMatrix : mat3x3<f32>,
  color : vec3<f32>,
  opacity : f32,
  emissive : vec3<f32>,
  emissiveIntensity : f32,
  normalScale : vec2<f32>,
  metalness : f32,
  roughness : f32,
  aoIntensity : f32,
  envMaxMip : f32,
  envIntensity : f32,
  alphaCutoff : f32,
};
@group( 1 ) @binding( 0 ) var<uniform> object : Object;
@group( 1 ) @binding( 1 ) var dfgSampler : sampler;
@group( 1 ) @binding( 2 ) var dfgMap : texture_2d<f32>;
@group( 1 ) @binding( 3 ) var envSampler : sampler;
@group( 1 ) @binding( 4 ) var envMap : texture_cube<f32>;
@group( 1 ) @binding( 5 ) var mapSampler : sampler;
`;

/** Binding slots of the optional maps (group 1). */
export const MAP_BINDINGS = { baseMap: 6, aoMap: 7, metalRoughMap: 8, normalMap: 9, emissiveMap: 10 } as const;

export function standardShader(f: StandardFeatures): string {
  const uv = f.baseMap || f.aoMap || f.metalRoughMap || f.normalMap || f.emissiveMap;
  const maps = (Object.keys(MAP_BINDINGS) as (keyof typeof MAP_BINDINGS)[])
    .filter((k) => f[k])
    .map((k) => `@group( 1 ) @binding( ${MAP_BINDINGS[k]} ) var ${k} : texture_2d<f32>;`)
    .join("\n");
  // varyings: the textured variant needs the view position (normal-map derivatives) and the UV
  const vary = uv
    ? `struct Varyings {
  @location( 0 ) positionView : vec3<f32>,
  @location( 1 ) normalViewGeometry : vec3<f32>,
  @location( 2 ) positionViewDirection : vec3<f32>,
  @location( 3 ) uv : vec2<f32>,
  @builtin( position ) clip : vec4<f32>,
};`
    : `struct Varyings {
  @location( 0 ) normalViewGeometry : vec3<f32>,
  @location( 1 ) positionViewDirection : vec3<f32>,
  @builtin( position ) clip : vec4<f32>,
};`;

  const vertex = `
@vertex
fn vs( ${uv ? "@location( 0 ) uv : vec2<f32>, @location( 1 ) normal : vec3<f32>, @location( 2 ) position : vec3<f32>" : "@location( 0 ) normal : vec3<f32>, @location( 1 ) position : vec3<f32>"} ) -> Varyings {
  var v : Varyings;
  ${uv ? "v.uv = uv;" : ""}
  v.normalViewGeometry = normalize( ( frame.view * vec4<f32>( ( object.normalMatrix * normal ), 0.0 ) ).xyz );
  let modelViewMatrix = ( frame.view * object.model );
  let positionView = ( modelViewMatrix * vec4<f32>( position, 1.0 ) ).xyz;
  ${uv ? "v.positionView = positionView;" : ""}
  v.positionViewDirection = ( - positionView );
  v.clip = ( frame.projection * vec4<f32>( positionView, 1.0 ) );
  return v;
}`;

  // ---- fragment: mirrors three's generated code (see packages/lite/README.md)
  const s: string[] = [];
  const P = (line: string) => s.push("  " + line);
  if (f.baseMap) {
    P(`let baseTexel = textureSample( baseMap, mapSampler, v.uv );`);
    P(`var DiffuseColor = ( vec4<f32>( object.color, 1.0 ) * baseTexel );`);
  } else P(`var DiffuseColor = vec4<f32>( object.color, 1.0 );`);
  P(`DiffuseColor.w = ( DiffuseColor.w * object.opacity );`);
  if (f.alpha === "mask") P(`if ( DiffuseColor.w <= object.alphaCutoff ) { discard; }`);
  if (f.alpha !== "blend") P(`DiffuseColor.w = 1.0;`);
  if (f.aoMap) {
    P(`let aoTexel = textureSample( aoMap, mapSampler, v.uv );`);
    P(`let AmbientOcclusion = ( ( ( aoTexel.x - 1.0 ) * object.aoIntensity ) + 1.0 );`);
  }
  if (f.metalRoughMap) {
    P(`let mrTexel = textureSample( metalRoughMap, mapSampler, v.uv );`);
    P(`let Metalness = ( object.metalness * mrTexel.z );`);
    P(`let mrTexel2 = textureSample( metalRoughMap, mapSampler, v.uv );`);
  } else P(`let Metalness = object.metalness;`);
  P(`let normalViewGeometry = normalize( v.normalViewGeometry );`);
  P(`let geometryRoughness = max( abs( dpdx( normalViewGeometry ) ), abs( - dpdy( normalViewGeometry ) ) );`);
  P(f.metalRoughMap
    ? `let Roughness = min( ( max( ( object.roughness * mrTexel2.y ), 0.045 ) + max( max( geometryRoughness.x, geometryRoughness.y ), geometryRoughness.z ) ), 1.0 );`
    : `let Roughness = min( ( max( object.roughness, 0.045 ) + max( max( geometryRoughness.x, geometryRoughness.y ), geometryRoughness.z ) ), 1.0 );`);
  P(`let SpecularColor = vec3<f32>( 0.04, 0.04, 0.04 );`);
  P(`let SpecularColorBlended = mix( vec3<f32>( 0.04, 0.04, 0.04 ), DiffuseColor.xyz, Metalness );`);
  P(`let SpecularF90 = 1.0;`);
  P(f.metalRoughMap
    ? `let DiffuseContribution = ( DiffuseColor.xyz * vec3<f32>( ( 1.0 - ( object.metalness * mrTexel.z ) ) ) );`
    : `let DiffuseContribution = ( DiffuseColor.xyz * vec3<f32>( ( 1.0 - object.metalness ) ) );`);
  if (f.emissiveMap) {
    P(`let emissiveTexel = textureSample( emissiveMap, mapSampler, v.uv );`);
    P(`let EmissiveColor = ( vec4<f32>( ( object.emissive * vec3<f32>( object.emissiveIntensity ) ), 1.0 ) * emissiveTexel ).xyz;`);
  } else P(`let EmissiveColor = ( object.emissive * vec3<f32>( object.emissiveIntensity ) );`);
  if (f.normalMap) {
    // cotangent frame from screen-space derivatives (no tangents needed)
    P(`let q0 = cross( - dpdy( v.positionView ), normalViewGeometry );`);
    P(`let st0 = dpdx( v.uv );`);
    P(`let q1 = cross( normalViewGeometry, dpdx( v.positionView ) );`);
    P(`let st1 = - dpdy( v.uv );`);
    P(`let T = ( ( q0 * vec3<f32>( st0.x ) ) + ( q1 * vec3<f32>( st1.x ) ) );`);
    P(`let B = ( ( q0 * vec3<f32>( st0.y ) ) + ( q1 * vec3<f32>( st1.y ) ) );`);
    P(`let det = max( dot( T, T ), dot( B, B ) );`);
    P(`var scale : f32;`);
    P(`if ( ( det == 0.0 ) ) { scale = 0.0; } else { scale = inverseSqrt( det ); }`);
    P(`let TBN = mat3x3<f32>( ( T * vec3<f32>( scale ) ), ( B * vec3<f32>( scale ) ), normalViewGeometry );`);
    P(`let normalTexel = textureSample( normalMap, mapSampler, v.uv );`);
    P(`let mapN = ( ( normalTexel * vec4<f32>( 2.0 ) ) - vec4<f32>( 1.0 ) );`);
    P(`let normalView = normalize( ( TBN * vec3<f32>( ( mapN.xy * object.normalScale ), mapN.z ) ) );`);
  } else P(`let normalView = normalViewGeometry;`);
  P(`let positionViewDirection = normalize( v.positionViewDirection );`);
  P(`let dfg = textureSample( dfgMap, dfgSampler, vec2<f32>( Roughness, clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) ).xy;`);
  P(`let multiScatteringCompensation = ( ( SpecularColorBlended * vec3<f32>( ( ( 1.0 / ( dfg.x + dfg.y ) ) - 1.0 ) ) ) + vec3<f32>( 1.0 ) );`);
  P(`var singleScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`var multiScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`let ssd = ( ( SpecularColor * vec3<f32>( dfg.x ) ) + vec3<f32>( ( SpecularF90 * dfg.y ) ) );`);
  P(`singleScatteringDielectric = ( singleScatteringDielectric + ssd );`);
  P(`let favgD = ( SpecularColor + ( ( vec3<f32>( 1.0 ) - SpecularColor ) * vec3<f32>( 0.047619 ) ) );`);
  P(`let emsD = ( 1.0 - ( dfg.x + dfg.y ) );`);
  P(`multiScatteringDielectric = ( multiScatteringDielectric + ( ( ( ssd * favgD ) / ( vec3<f32>( 1.0 ) - ( vec3<f32>( emsD ) * favgD ) ) ) * vec3<f32>( emsD ) ) );`);
  P(`var directDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`var directSpecular = vec3<f32>( 0.0, 0.0, 0.0 );`);
  for (let i = 0; i < f.lights; i++) {
    P(`{`);
    P(`  let L = normalize( ( frame.view * vec4<f32>( ( frame.lights[ ${i} ].position - frame.lights[ ${i} ].aim ), 0.0 ) ).xyz );`);
    P(`  let irradianceL = ( vec3<f32>( clamp( dot( normalView, L ), 0.0, 1.0 ) ) * frame.lights[ ${i} ].color );`);
    P(`  let dotVH0 = clamp( dot( positionViewDirection, normalize( ( L + positionViewDirection ) ) ), 0.0, 1.0 );`);
    P(`  let fresnel0 = exp2( ( ( ( dotVH0 * -5.55473 ) - 6.98316 ) * dotVH0 ) );`);
    P(`  directDiffuse = ( directDiffuse + ( ( irradianceL * ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) ) ) * ( vec3<f32>( 1.0 ) - ( ( SpecularColor * vec3<f32>( ( 1.0 - fresnel0 ) ) ) + vec3<f32>( ( SpecularF90 * fresnel0 ) ) ) ) ) );`);
    P(`  let H = normalize( ( L + positionViewDirection ) );`);
    P(`  let dotVH = clamp( dot( positionViewDirection, H ), 0.0, 1.0 );`);
    P(`  let fresnel = exp2( ( ( ( dotVH * -5.55473 ) - 6.98316 ) * dotVH ) );`);
    P(`  let alphaR = max( Roughness, 0.045 );`);
    P(`  let alpha = ( alphaR * alphaR );`);
    P(`  directSpecular = ( directSpecular + ( ( irradianceL * ( ( ( ( SpecularColorBlended * vec3<f32>( ( 1.0 - fresnel ) ) ) + vec3<f32>( ( SpecularF90 * fresnel ) ) ) * vec3<f32>( V_GGX_SmithCorrelated( alpha, clamp( dot( normalView, L ), 0.0, 1.0 ), clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) ) ) * vec3<f32>( D_GGX( alpha, clamp( dot( normalView, H ), 0.0, 1.0 ) ) ) ) ) * multiScatteringCompensation ) );`);
    P(`}`);
  }
  P(`var radiance = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`let reflectWorld = normalize( ( frame.cameraWorld * vec4<f32>( normalize( mix( reflect( ( - positionViewDirection ), normalView ), normalView, ( ( ( Roughness * Roughness ) * Roughness ) * Roughness ) ) ), 0.0 ) ).xyz );`);
  P(`let envDir = ( object.envRotation * vec4<f32>( reflectWorld, 1.0 ) );`);
  P(`let roughnessC = clamp( Roughness, 0.0, 1.0 );`);
  P(`let radianceTexel = textureSampleLevel( envMap, envSampler, vec3<f32>( ( - envDir.x ), envDir.yz ), ( ( object.envMaxMip * roughnessC ) * ( 2.0 - roughnessC ) ) );`);
  P(`radiance = ( radiance + ( radianceTexel.xyz * vec3<f32>( object.envIntensity ) ) );`);
  P(`var iblIrradiance = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`let normalWorld = normalize( ( vec4<f32>( normalView, 0.0 ) * frame.view ).xyz );`);
  P(`let envDirN = ( object.envRotation * vec4<f32>( normalWorld, 1.0 ) );`);
  P(`let one = clamp( 1.0, 0.0, 1.0 );`);
  P(`let irradianceTexel = textureSampleLevel( envMap, envSampler, vec3<f32>( ( - envDirN.x ), envDirN.yz ), ( ( object.envMaxMip * one ) * ( 2.0 - one ) ) );`);
  P(`iblIrradiance = ( iblIrradiance + ( ( irradianceTexel.xyz * vec3<f32>( 3.141592653589793 ) ) * vec3<f32>( object.envIntensity ) ) );`);
  if (f.aoMap) {
    P(`var ambientOcclusion = 1.0;`);
    P(`ambientOcclusion = ( ambientOcclusion * AmbientOcclusion );`);
  }
  P(`let irradiance = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`var indirectDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`indirectDiffuse = ( indirectDiffuse + ( ( irradiance * ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) ) ) * ( vec3<f32>( 1.0 ) - ( singleScatteringDielectric + multiScatteringDielectric ) ) ) );`);
  P(`var singleScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`var multiScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`let ssm = ( ( DiffuseColor.xyz * vec3<f32>( dfg.x ) ) + vec3<f32>( ( SpecularF90 * dfg.y ) ) );`);
  P(`singleScatteringMetallic = ( singleScatteringMetallic + ssm );`);
  P(`let favgM = ( DiffuseColor.xyz + ( ( vec3<f32>( 1.0 ) - DiffuseColor.xyz ) * vec3<f32>( 0.047619 ) ) );`);
  P(`let emsM = ( 1.0 - ( dfg.x + dfg.y ) );`);
  P(`multiScatteringMetallic = ( multiScatteringMetallic + ( ( ( ssm * favgM ) / ( vec3<f32>( 1.0 ) - ( vec3<f32>( emsM ) * favgM ) ) ) * vec3<f32>( emsM ) ) );`);
  P(`let cosineWeightedIrradiance = ( iblIrradiance * vec3<f32>( 0.3183098861837907 ) );`);
  P(`let specularIBL = ( ( radiance * mix( singleScatteringDielectric, singleScatteringMetallic, Metalness ) ) + ( mix( multiScatteringDielectric, multiScatteringMetallic, Metalness ) * cosineWeightedIrradiance ) );`);
  P(`let diffuseIBL = ( ( DiffuseContribution * ( vec3<f32>( 1.0 ) - ( singleScatteringDielectric + multiScatteringDielectric ) ) ) * cosineWeightedIrradiance );`);
  P(`var indirectSpecular = vec3<f32>( 0.0, 0.0, 0.0 );`);
  P(`indirectSpecular = ( indirectSpecular + specularIBL );`);
  P(`indirectDiffuse = ( indirectDiffuse + diffuseIBL );`);
  if (!f.aoMap) P(`let ambientOcclusion = 1.0;`);
  P(`indirectDiffuse = ( indirectDiffuse * vec3<f32>( ambientOcclusion ) );`);
  P(`indirectSpecular = ( indirectSpecular * vec3<f32>( clamp( ( ambientOcclusion - ( 1.0 - pow( ( clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) + ambientOcclusion ), exp2( ( - ( 1.0 - ( Roughness * -16.0 ) ) ) ) ) ) ), 0.0, 1.0 ) ) );`);
  P(`let totalDiffuse = ( directDiffuse + indirectDiffuse );`);
  P(`let totalSpecular = ( directSpecular + indirectSpecular );`);
  P(`let outgoingLight = ( totalDiffuse + totalSpecular );`);
  P(`return max( vec4<f32>( ( outgoingLight + EmissiveColor ), DiffuseColor.w ), vec4<f32>( 0.0 ) );`);

  return `diagnostic( off, derivative_uniformity );
${frameStruct(f.lights)}
${objectStruct}
${maps}
${vary}

fn V_GGX_SmithCorrelated( alpha : f32, dotNL : f32, dotNV : f32 ) -> f32 {
  let a2 = ( alpha * alpha );
  return ( 0.5 / max( ( ( dotNL * sqrt( ( a2 + ( ( 1.0 - a2 ) * ( dotNV * dotNV ) ) ) ) ) + ( dotNV * sqrt( ( a2 + ( ( 1.0 - a2 ) * ( dotNL * dotNL ) ) ) ) ) ), 0.000001 ) );
}

fn D_GGX( alpha : f32, dotNH : f32 ) -> f32 {
  let a2 = ( alpha * alpha );
  let denom = ( 1.0 - ( ( dotNH * dotNH ) * ( 1.0 - a2 ) ) );
  return ( ( a2 / ( denom * denom ) ) * 0.3183098861837907 );
}
${vertex}

@fragment
fn fs( v : Varyings ) -> @location( 0 ) vec4<f32> {
${s.join("\n")}
}
`;
}

/** Output pass: the resolved HDR image → tone mapping (three's ACES fit) → sRGB → premultiplied. */
export const outputShader = (toneMapping: "aces" | "none") => `
struct Output { resolution : vec2<f32>, exposure : f32, _pad : f32 };
@group( 0 ) @binding( 0 ) var hdrSampler : sampler;
@group( 0 ) @binding( 1 ) var hdr : texture_2d<f32>;
@group( 0 ) @binding( 2 ) var<uniform> out : Output;

@vertex
fn vs( @builtin( vertex_index ) i : u32 ) -> @builtin( position ) vec4<f32> {
  var p = array( vec2<f32>( -1.0, -1.0 ), vec2<f32>( 3.0, -1.0 ), vec2<f32>( -1.0, 3.0 ) );
  return vec4<f32>( p[ i ], 0.0, 1.0 );
}

fn rrtAndOdtFit( color : vec3<f32> ) -> vec3<f32> {
  return ( ( ( color * ( color + vec3<f32>( 0.0245786 ) ) ) - vec3<f32>( 0.000090537 ) ) / ( ( color * ( ( color * vec3<f32>( 0.983729 ) ) + vec3<f32>( 0.432951 ) ) ) + vec3<f32>( 0.238081 ) ) );
}
fn unpremultiply( color : vec4<f32> ) -> vec4<f32> {
  var c : vec4<f32>;
  if ( ( color.w == 0.0 ) ) { c = vec4<f32>( 0.0, 0.0, 0.0, 0.0 ); } else { c = vec4<f32>( ( color.xyz / vec3<f32>( color.w ) ), color.w ); }
  return c;
}
fn acesFilmic( color : vec3<f32>, exposure : f32 ) -> vec3<f32> {
  return clamp( ( mat3x3<f32>( 1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602 ) * rrtAndOdtFit( ( mat3x3<f32>( 0.59719, 0.076, 0.0284, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777 ) * ( ( color * vec3<f32>( exposure ) ) / vec3<f32>( 0.6 ) ) ) ) ), vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
}
fn sRGBTransferOETF( color : vec3<f32> ) -> vec3<f32> {
  return mix( ( ( pow( color, vec3<f32>( 0.41666 ) ) * vec3<f32>( 1.055 ) ) - vec3<f32>( 0.055 ) ), ( color * vec3<f32>( 12.92 ) ), vec3<f32>( ( color <= vec3<f32>( 0.0031308 ) ) ) );
}
fn premultiply( color : vec4<f32> ) -> vec4<f32> {
  return vec4<f32>( ( color.xyz * vec3<f32>( color.w ) ), color.w );
}

@fragment
fn fs( @builtin( position ) fragCoord : vec4<f32> ) -> @location( 0 ) vec4<f32> {
  let texel = textureSample( hdr, hdrSampler, ( fragCoord.xy / out.resolution ) );
  let c = unpremultiply( vec4<f32>( texel.xyz, clamp( texel.w, 0.0, 1.0 ) ) );
  let mapped = vec4<f32>( ${toneMapping === "aces" ? "acesFilmic( c.xyz, out.exposure )" : "c.xyz"}, c.w );
  return premultiply( vec4<f32>( sRGBTransferOETF( mapped.xyz ), mapped.w ) );
}
`;

/** Sprites (UI quads in window pixels): a texture times a colour and an opacity, blended over. */
export const spriteShader = `
struct Sprite { rect : vec4<f32>, viewport : vec2<f32>, opacity : f32, _pad : f32 };
@group( 0 ) @binding( 0 ) var<uniform> sprite : Sprite;
@group( 0 ) @binding( 1 ) var spriteSampler : sampler;
@group( 0 ) @binding( 2 ) var spriteMap : texture_2d<f32>;
struct V { @location( 0 ) uv : vec2<f32>, @builtin( position ) clip : vec4<f32> };
@vertex
fn vs( @builtin( vertex_index ) i : u32 ) -> V {
  var c = array( vec2<f32>( 0.0, 0.0 ), vec2<f32>( 1.0, 0.0 ), vec2<f32>( 0.0, 1.0 ), vec2<f32>( 1.0, 1.0 ) );
  let q = c[ i ];
  let px = sprite.rect.xy + q * sprite.rect.zw;
  var v : V;
  v.uv = q;
  v.clip = vec4<f32>( ( px.x / sprite.viewport.x ) * 2.0 - 1.0, 1.0 - ( px.y / sprite.viewport.y ) * 2.0, 0.0, 1.0 );
  return v;
}
@fragment
fn fs( v : V ) -> @location( 0 ) vec4<f32> {
  let t = textureSample( spriteMap, spriteSampler, v.uv );
  return vec4<f32>( t.xyz, t.w * sprite.opacity );
}
`;

/** three.js's mipmap shader (WebGPUTexturePassUtils), used the same way so the mips match. */
export const mipmapShader = `
struct VarysStruct {
	@builtin( position ) Position: vec4f,
	@location( 0 ) vTex : vec2f,
	@location( 1 ) @interpolate(flat, either) vBaseArrayLayer: u32,
};

@group( 0 ) @binding ( 2 )
var<uniform> flipY: u32;

@vertex
fn mainVS(
		@builtin( vertex_index ) vertexIndex : u32,
		@builtin( instance_index ) instanceIndex : u32 ) -> VarysStruct {

	var Varys : VarysStruct;

	var pos = array(
		vec2f( -1, -1 ),
		vec2f( -1,  3 ),
		vec2f(  3, -1 ),
	);

	let p = pos[ vertexIndex ];
	let mult = select( vec2f( 0.5, -0.5 ), vec2f( 0.5, 0.5 ), flipY != 0 );
	Varys.vTex = p * mult + vec2f( 0.5 );
	Varys.Position = vec4f( p, 0, 1 );
	Varys.vBaseArrayLayer = instanceIndex;

	return Varys;

}

@group( 0 ) @binding( 0 )
var imgSampler : sampler;

@group( 0 ) @binding( 1 )
var img2dArray : texture_2d_array<f32>;

@fragment
fn main_2d_array( Varys: VarysStruct ) -> @location( 0 ) vec4<f32> {

	return textureSample( img2dArray, imgSampler, Varys.vTex, Varys.vBaseArrayLayer );

}
`;
