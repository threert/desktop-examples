// Smart Room RT — A real-time path-traced 3D smart living room built with ThreeRT (zero Blender).
// Controls:
//   1–4   Switch lighting mood (1 Daylight · 2 Reading · 3 Evening · 4 Movie)
//   V     Cycle camera viewpoints (Hero Cutaway · Living Room · Reading Nook · Low Wide)
//   Click Click directly on any device in 3D: Floor Lamp, Pendant, Cove, TV, AC, Speaker, Robot, Curtain
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  Float32BufferAttribute,
  GLTFModel,
  Group,
  LatheGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  RectAreaLight,
  Scene,
  SkyGradient,
  SphereGeometry,
  SpotLight,
  Texture,
  Vector2,
} from "@threert/scene";
import { defineGame, hud, type FrameContext } from "@threert/gameplay";

type Mood = "daylight" | "reading" | "evening" | "movie";

interface State {
  mood: Mood;
  cameraIdx: number;
  floorLamp: boolean;
  pendant: boolean;
  cove: boolean;
  tvMode: 0 | 1 | 2; // 0 off, 1 bias backlight only, 2 cinema screen + bias
  acOn: boolean;
  speakerLevel: 0 | 1 | 2 | 3;
  robotActive: boolean;
  curtainClosed: boolean;
}

const MOOD_PRESETS: Record<
  Mood,
  {
    label: string;
    floorLamp: boolean;
    pendant: boolean;
    cove: boolean;
    tvMode: 0 | 1 | 2;
    sunCandela: number;
    sunPos: [number, number, number];
    sunColor: number;
    exposure: number;
    skyMode: "day" | "sunset" | "night";
  }
> = {
  daylight: {
    label: "Daylight",
    floorLamp: false,
    pendant: false,
    cove: false,
    tvMode: 0,
    sunCandela: 520000,
    sunPos: [7.4, 4.4, -0.45],
    sunColor: 0xfff8ee,
    exposure: 9.0,
    skyMode: "day",
  },
  reading: {
    label: "Reading",
    floorLamp: true,
    pendant: true,
    cove: true,
    tvMode: 0,
    sunCandela: 240000,
    sunPos: [7.6, 3.4, -0.4],
    sunColor: 0xffe4c2,
    exposure: 8.2,
    skyMode: "sunset",
  },
  evening: {
    label: "Evening",
    floorLamp: true,
    pendant: true,
    cove: true,
    tvMode: 1,
    sunCandela: 210000,
    sunPos: [7.6, 2.75, -0.35],
    sunColor: 0xffcf94,
    exposure: 7.85,
    skyMode: "sunset",
  },
  movie: {
    label: "Movie",
    floorLamp: false,
    pendant: false,
    cove: false,
    tvMode: 2,
    sunCandela: 0,
    sunPos: [7.6, 2.75, -0.35],
    sunColor: 0x334466,
    exposure: 7.0,
    skyMode: "night",
  },
};

const CAMERAS: { name: string; pos: [number, number, number]; target: [number, number, number]; fov: number }[] = [
  { name: "Cutaway", pos: [-6.65, 5.1, 7.45], target: [0.1, 0.72, -0.05], fov: 31 },
  { name: "Living Room", pos: [-1.85, 1.48, 2.75], target: [0.35, 0.85, -1.15], fov: 44 },
  { name: "Reading Nook", pos: [-0.35, 1.45, 2.25], target: [1.95, 0.85, 0.05], fov: 42 },
  { name: "Low Wide", pos: [-3.3, 1.82, 3.85], target: [0.25, 0.92, -0.5], fov: 37 },
];

// Room interior dimensions (metres)
const W = 5.4; // x in [-2.7, +2.7]
const D = 4.6; // z in [-2.3, +2.3]
const H = 2.82; // y in [0, 2.82]
const T = 0.24; // outer architectural slab thickness
const HX = W / 2;
const HZ = D / 2;

// Helper: load Poly Haven PBR texture set from local assets/tex/<name>/
function pbrTex(dir: string, suffix: string, repeat: [number, number] = [1, 1]) {
  const make = (map: string, cs: "srgb" | "linear") => {
    const t = new Texture(`assets/tex/${dir}/${dir}_${map}_${suffix}.jpg`, cs);
    t.repeat = repeat;
    return t;
  };
  return {
    map: make("diff", "srgb"),
    normalMap: make("nor_gl", "linear"),
    roughnessMap: make("rough", "linear"),
    aoMap: make("ao", "linear"),
  };
}

// Helper: build a smooth vertical gradient texture (for dusk sky backdrop outside window & TV cinema glow)
function makeGradientTexture(stops: { t: number; rgb: [number, number, number] }[], width = 8, height = 128): DataTexture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1); // 0 = top, 1 = bottom
    let a = stops[0];
    let b = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) {
      if (v >= stops[i].t && v <= stops[i + 1].t) {
        a = stops[i];
        b = stops[i + 1];
        break;
      }
    }
    const u = b.t === a.t ? 0 : (v - a.t) / (b.t - a.t);
    const r = Math.round((a.rgb[0] + (b.rgb[0] - a.rgb[0]) * u) * 255);
    const g = Math.round((a.rgb[1] + (b.rgb[1] - a.rgb[1]) * u) * 255);
    const bl = Math.round((a.rgb[2] + (b.rgb[2] - a.rgb[2]) * u) * 255);
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = bl;
      data[idx + 3] = 255;
    }
  }
  return new DataTexture(width, height, data);
}

// Helper: smooth rounded-stadium (oval pill) prism geometry for the sculpted walnut coffee table
function createOvalSlabGeometry(rx: number, rz: number, height: number, segs = 64): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const yTop = height / 2;
  const yBot = -height / 2;

  const pushVert = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number) => {
    positions.push(x, y, z);
    normals.push(nx, ny, nz);
    uvs.push(u, v);
    return positions.length / 3 - 1;
  };

  // Top cap
  const topCenter = pushVert(0, yTop, 0, 0, 1, 0, 0.5, 0.5);
  const topRing: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const x = Math.cos(a) * rx;
    const z = Math.sin(a) * rz;
    topRing.push(pushVert(x, yTop, z, 0, 1, 0, 0.5 + x / (2 * rx), 0.5 + z / (2 * rz)));
  }
  for (let i = 0; i < segs; i++) indices.push(topCenter, topRing[i + 1], topRing[i]);

  // Bottom cap
  const botCenter = pushVert(0, yBot, 0, 0, -1, 0, 0.5, 0.5);
  const botRing: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const x = Math.cos(a) * rx;
    const z = Math.sin(a) * rz;
    botRing.push(pushVert(x, yBot, z, 0, -1, 0, 0.5 + x / (2 * rx), 0.5 + z / (2 * rz)));
  }
  for (let i = 0; i < segs; i++) indices.push(botCenter, botRing[i], botRing[i + 1]);

  // Side wall
  const sideTop: number[] = [];
  const sideBot: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const x = ca * rx;
    const z = sa * rz;
    const nx0 = ca / rx;
    const nz0 = sa / rz;
    const len = Math.hypot(nx0, nz0) || 1;
    sideTop.push(pushVert(x, yTop, z, nx0 / len, 0, nz0 / len, i / segs, 1));
    sideBot.push(pushVert(x, yBot, z, nx0 / len, 0, nz0 / len, i / segs, 0));
  }
  for (let i = 0; i < segs; i++) {
    indices.push(sideTop[i], sideTop[i + 1], sideBot[i]);
    indices.push(sideBot[i], sideTop[i + 1], sideBot[i + 1]);
  }

  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new Float32BufferAttribute(normals, 3));
  g.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  return g;
}

// Helper: beveled / softly pillowed cushion box (using scaled sphere-blended superellipsoid grid)
function createSoftCushionGeometry(w: number, h: number, d: number, n = 14): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const hx = w / 2;
  const hy = h / 2;
  const hz = d / 2;
  const p = 0.24; // small exponent = crisp rounded box cushion
  const spow = (v: number, e: number) => Math.sign(v) * Math.pow(Math.abs(v), e);

  for (let iy = 0; iy <= n; iy++) {
    const v = iy / n;
    const phi = (v - 0.5) * Math.PI;
    const cphi = Math.cos(phi);
    const sphi = Math.sin(phi);
    for (let ix = 0; ix <= n * 2; ix++) {
      const u = ix / (n * 2);
      const theta = u * Math.PI * 2;
      const cth = Math.cos(theta);
      const sth = Math.sin(theta);

      const sx = spow(cphi, p) * spow(cth, p);
      const sy = spow(sphi, p);
      const sz = spow(cphi, p) * spow(sth, p);

      const x = sx * hx;
      const y = sy * hy;
      const z = sz * hz;
      positions.push(x, y, z);

      const nx = spow(cphi, 2 - p) * spow(cth, 2 - p) / hx;
      const ny = spow(sphi, 2 - p) / hy;
      const nz = spow(cphi, 2 - p) * spow(sth, 2 - p) / hz;
      const nl = Math.hypot(nx, ny, nz) || 1;
      normals.push(nx / nl, ny / nl, nz / nl);
      uvs.push(u * 2, v * 2);
    }
  }
  const stride = n * 2 + 1;
  for (let iy = 0; iy < n; iy++) {
    for (let ix = 0; ix < n * 2; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const e = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, e);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new Float32BufferAttribute(normals, 3));
  g.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  return g;
}

// Helper: rice-paper floor lamp shade with gentle organic barrel taper and horizontal rib profile
function createRicePaperLampGeometry(height: number, maxR: number): LatheGeometry {
  const pts: Vector2[] = [];
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const y = t * height;
    const env = Math.sin(Math.pow(t, 0.85) * Math.PI);
    const rib = 1 + 0.025 * Math.sin(t * 14 * Math.PI * 2);
    const r = Math.max(0.055, (0.09 + (maxR - 0.09) * Math.pow(env, 0.55)) * rib);
    pts.push(new Vector2(r, y));
  }
  return new LatheGeometry(pts, 48);
}

// Autonomous robot patrol waypoints around the open oak floor (clear of sofa, coffee table, chair)
const ROBOT_PATH: [number, number][] = [
  [1.05, -1.96], // dock
  [1.05, -1.25],
  [1.55, -1.05],
  [1.15, -0.35],
  [0.95, 1.15],
  [0.45, 1.72],
  [-1.75, 1.85],
  [-2.18, 0.45],
  [-1.65, -1.15],
  [0.55, -1.35],
  [1.05, -1.96],
];

function sampleRobotPath(t: number): { x: number; z: number; yaw: number } {
  const segs = ROBOT_PATH.length - 1;
  const total = ((t % 1) + 1) % 1;
  const scaled = total * segs;
  const i = Math.min(segs - 1, Math.floor(scaled));
  const f = scaled - i;
  const s = f * f * (3 - 2 * f);
  const [x0, z0] = ROBOT_PATH[i];
  const [x1, z1] = ROBOT_PATH[i + 1];
  const x = x0 + (x1 - x0) * s;
  const z = z0 + (z1 - z0) * s;
  const yaw = Math.atan2(x1 - x0, z1 - z0);
  return { x, z, yaw };
}

let skyTexDay: DataTexture;
let skyTexSunset: DataTexture;
let skyTexNight: DataTexture;
let tvCinemaTex: DataTexture;

function buildScene() {
  const scene = new Scene();

  // Studio backdrop environment: sleek dark charcoal studio dome lifting cutaway concrete edges cleanly
  const env = new SkyGradient({
    zenith: 0x1e2026,
    horizon: 0x262930,
    ground: 0x16171b,
    intensity: 16.0,
  });
  env.skyLightIntensity = 1.0;
  scene.environment = env;

  // Focused sunbeam SpotLight outside the right-wall window: streams crisp golden shafts ONLY through the window!
  const sun = new SpotLight(0xffcf94, 210000, 18, 0.46, 0.28, 2);
  sun.id = "sun";
  sun.radius = 0.14;
  sun.position.set(7.6, 2.75, -0.35);
  if (sun.target) {
    sun.target.position.set(-0.6, 0.2, 0.35);
    scene.add(sun.target);
  }
  scene.add(sun);

  // Soft studio key softbox (front-left-high) so concrete cutaway edges & sofa back have clean architectural modeling
  const studioKey = new RectAreaLight(0xe4e8f0, 165, 9.0, 5.5);
  studioKey.id = "studio_key";
  studioKey.card = false;
  studioKey.distance = 24;
  studioKey.position.set(-5.8, 5.4, 6.4);
  studioKey.lookAt(0, 0.8, 0);
  scene.add(studioKey);

  // Materials (CC0 Poly Haven PBR textures + architectural physical shaders)
  const studioFloorMat = new MeshStandardMaterial({ name: "studio_floor", color: 0x202226, roughness: 0.95, metalness: 0.0 });
  const concreteMat = new MeshStandardMaterial({
    name: "concrete_cutaway",
    color: 0xb6b2aa,
    ...pbrTex("concrete_wall_004", "1k", [2.5, 1.5]),
    roughness: 0.82,
  });
  const plasterBackMat = new MeshStandardMaterial({
    name: "plaster_back",
    color: 0xf6efe4,
    ...pbrTex("beige_wall_001", "1k", [2.6, 1.4]),
    roughness: 0.85,
  });
  const plasterRightMat = new MeshStandardMaterial({
    name: "plaster_right",
    color: 0xf6efe4,
    ...pbrTex("beige_wall_001", "1k", [2.2, 1.4]),
    roughness: 0.85,
  });
  const baseboardMat = new MeshStandardMaterial({ name: "baseboard", color: 0xf5f0e7, roughness: 0.62 });
  const oakFloorMat = new MeshStandardMaterial({
    name: "oak_floor",
    color: 0xedd3b0,
    ...pbrTex("laminate_floor_02", "1k", [3.0, 2.5]),
    roughness: 0.44,
  });
  const walnutMat = new MeshStandardMaterial({
    name: "walnut",
    color: 0xb3845a,
    ...pbrTex("oak_veneer_01", "1k", [1.5, 1.5]),
    roughness: 0.36,
  });
  const oakConsoleMat = new MeshStandardMaterial({
    name: "oak_console",
    color: 0xe2ba8e,
    ...pbrTex("oak_veneer_01", "1k", [2.2, 1.0]),
    roughness: 0.4,
  });
  const boucleMat = new MeshStandardMaterial({
    name: "boucle",
    color: 0xf4eee4,
    ...pbrTex("curly_teddy_natural", "1k", [2.5, 2.5]),
    roughness: 0.94,
  });
  const pillowMatA = new MeshStandardMaterial({
    name: "pillow_linen",
    color: 0xe7dac7,
    ...pbrTex("curly_teddy_natural", "1k", [1.5, 1.5]),
    roughness: 0.92,
  });
  const pillowMatB = new MeshStandardMaterial({
    name: "pillow_taupe",
    color: 0xbaaa96,
    ...pbrTex("poly_wool_herringbone", "1k", [2.0, 2.0]),
    roughness: 0.9,
  });
  const rugMat = new MeshStandardMaterial({
    name: "wool_rug",
    color: 0xeae0ce,
    ...pbrTex("poly_wool_herringbone", "1k", [4.5, 3.6]),
    roughness: 0.96,
  });
  const darkMetalMat = new MeshStandardMaterial({ name: "dark_metal", color: 0x1d1e22, metalness: 0.85, roughness: 0.32 });
  const brassMat = new MeshStandardMaterial({ name: "brass", color: 0xd4b270, metalness: 0.92, roughness: 0.24 });
  const whiteMatteMat = new MeshStandardMaterial({ name: "white_matte", color: 0xf0ede8, roughness: 0.34, metalness: 0.02 });
  const curtainMat = new MeshStandardMaterial({ name: "curtain_linen", color: 0xdfd4c3, roughness: 0.92 });
  const glassMat = new MeshPhysicalMaterial({
    name: "window_glass",
    color: 0xffffff,
    roughness: 0.04,
    metalness: 0.0,
    transmission: 0.92,
    ior: 1.5,
  });
  const planterMat = new MeshStandardMaterial({ name: "ceramic_pot", color: 0xc2b7a6, roughness: 0.72 });

  // Dynamic emissive materials (controlled in frame())
  const coveMat = new MeshStandardMaterial({
    name: "cove_emissive",
    color: 0xfff0d4,
    emissive: new Color(0xffb86b),
    emissiveIntensity: 950,
    roughness: 0.5,
  });
  const floorLampMat = new MeshStandardMaterial({
    name: "rice_paper_lamp",
    color: 0xf7ecd6,
    emissive: new Color(0xffbe73),
    emissiveIntensity: 1850,
    roughness: 0.85,
  });
  const pendantMat = new MeshStandardMaterial({
    name: "pendant_globe",
    color: 0xfff6e8,
    emissive: new Color(0xffc987),
    emissiveIntensity: 2600,
    roughness: 0.2,
  });
  const tvBiasMat = new MeshStandardMaterial({
    name: "tv_bias",
    color: 0xffe4bc,
    emissive: new Color(0xffb464),
    emissiveIntensity: 850,
    roughness: 0.5,
  });
  tvCinemaTex = makeGradientTexture([
    { t: 0.0, rgb: [0.06, 0.09, 0.16] },
    { t: 0.45, rgb: [0.22, 0.16, 0.24] },
    { t: 0.78, rgb: [0.68, 0.34, 0.16] },
    { t: 1.0, rgb: [0.16, 0.11, 0.09] },
  ], 16, 64);
  const tvScreenMat = new MeshStandardMaterial({
    name: "tv_screen",
    color: 0x0b0c0e,
    roughness: 0.09,
    metalness: 0.12,
    emissive: new Color(0xffffff),
    emissiveMap: tvCinemaTex,
    emissiveIntensity: 0,
  });
  const speakerRingMat = new MeshStandardMaterial({
    name: "speaker_ring",
    color: 0xffd089,
    emissive: new Color(0xff9f40),
    emissiveIntensity: 900,
    roughness: 0.2,
  });
  const acLedMat = new MeshStandardMaterial({
    name: "ac_led",
    color: 0xd8fff2,
    emissive: new Color(0x52e5b7),
    emissiveIntensity: 600,
    roughness: 0.2,
  });
  const robotLedMat = new MeshStandardMaterial({
    name: "robot_led",
    color: 0xffffff,
    emissive: new Color(0x8cd2ff),
    emissiveIntensity: 550,
    roughness: 0.2,
  });

  // Sky backdrop textures outside the window (day / sunset dusk / night)
  skyTexDay = makeGradientTexture([
    { t: 0.0, rgb: [0.25, 0.52, 0.88] },
    { t: 0.55, rgb: [0.58, 0.78, 0.96] },
    { t: 0.88, rgb: [0.88, 0.91, 0.92] },
    { t: 1.0, rgb: [0.55, 0.62, 0.66] },
  ]);
  skyTexSunset = makeGradientTexture([
    { t: 0.0, rgb: [0.13, 0.22, 0.42] },
    { t: 0.42, rgb: [0.28, 0.39, 0.58] },
    { t: 0.72, rgb: [0.76, 0.54, 0.42] },
    { t: 0.9, rgb: [0.92, 0.62, 0.38] },
    { t: 1.0, rgb: [0.24, 0.22, 0.25] },
  ]);
  skyTexNight = makeGradientTexture([
    { t: 0.0, rgb: [0.02, 0.04, 0.09] },
    { t: 0.6, rgb: [0.05, 0.08, 0.16] },
    { t: 0.9, rgb: [0.09, 0.12, 0.2] },
    { t: 1.0, rgb: [0.04, 0.05, 0.08] },
  ]);
  const windowSkyMat = new MeshStandardMaterial({
    name: "window_sky",
    color: 0x000000,
    emissive: new Color(0xffffff),
    emissiveMap: skyTexSunset,
    emissiveIntensity: 480,
    roughness: 1.0,
  });

  const addBox = (
    id: string,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: MeshStandardMaterial,
    parent: Group | Scene = scene
  ) => {
    const m = new Mesh(new BoxGeometry(w, h, d), mat);
    m.id = id;
    m.name = id;
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };

  // 1. Studio floor backdrop
  const studioFloor = new Mesh(new PlaneGeometry(80, 80), studioFloorMat);
  studioFloor.id = "studio_floor";
  studioFloor.rotation.x = -Math.PI / 2;
  studioFloor.position.y = -T;
  scene.add(studioFloor);

  // 2. Architectural Cutaway Shell (Plinth + Oak Floor + Two Cutaway Walls + Recessed Ceiling Soffit)
  const arch = new Group();
  arch.id = "architecture";
  scene.add(arch);

  // Concrete cutaway floor slab & outer trim
  addBox("slab_base", W + 2 * T, T - 0.015, D + 2 * T, 0, -T / 2 - 0.0075, 0, concreteMat, arch);
  // Warm oak plank interior floor
  addBox("oak_floor", W + 0.02, 0.03, D + 0.02, 0, -0.015, 0, oakFloorMat, arch);
  // Perimeter cutaway wood lip along front and left edges
  addBox("trim_front", W + 0.08, 0.04, 0.05, 0, -0.02, HZ + 0.025, oakConsoleMat, arch);
  addBox("trim_left", 0.05, 0.04, D + 0.08, -HX - 0.025, -0.02, 0, oakConsoleMat, arch);

  // Back wall (z = -HZ): inner warm plaster + outer concrete backing + left cutaway cap
  addBox("wall_back_inner", W + 0.04, H, 0.04, 0, H / 2, -HZ - 0.02, plasterBackMat, arch);
  addBox("wall_back_outer", W + 2 * T, H, T - 0.04, 0, H / 2, -HZ - 0.04 - (T - 0.04) / 2, concreteMat, arch);
  // Left wall vertical architectural frame stub (matching the crisp cutaway frame on the far left)
  addBox("wall_left_frame", T, H, 0.28, -HX - T / 2, H / 2, -HZ + 0.02, concreteMat, arch);

  // Right wall (x = +HX) with a huge floor-to-ceiling 3-panel window opening (z in [-1.55, +1.55], y in [0.06, 2.48])
  const winZ0 = -1.55;
  const winZ1 = 1.55;
  const winY0 = 0.06;
  const winY1 = 2.48;
  const buildRightSegment = (name: string, h: number, d: number, y: number, z: number) => {
    addBox(`${name}_in`, 0.04, h, d, HX + 0.02, y, z, plasterRightMat, arch);
    addBox(`${name}_out`, T - 0.04, h, d, HX + 0.04 + (T - 0.04) / 2, y, z, concreteMat, arch);
  };
  // Back pillar (z = -HZ .. winZ0)
  buildRightSegment("wall_right_back", H, winZ0 - -HZ, H / 2, (-HZ + winZ0) / 2);
  // Front pillar (z = winZ1 .. +HZ)
  buildRightSegment("wall_right_front", H, HZ - winZ1, H / 2, (winZ1 + HZ) / 2);
  // Window sill (y = 0 .. winY0)
  buildRightSegment("wall_right_sill", winY0, winZ1 - winZ0, winY0 / 2, (winZ0 + winZ1) / 2);
  // Window lintel (y = winY1 .. H)
  buildRightSegment("wall_right_lintel", H - winY1, winZ1 - winZ0, (winY1 + H) / 2, (winZ0 + winZ1) / 2);
  // Front cutaway cap on right wall
  addBox("wall_right_cap", T, H, T, HX + T / 2, H / 2, HZ + T / 2, concreteMat, arch);

  // Baseboards along back wall and right wall pillars
  addBox("baseboard_back", W, 0.09, 0.018, 0, 0.045, -HZ + 0.009, baseboardMat, arch);
  addBox("baseboard_right_a", 0.018, 0.09, winZ0 - -HZ, HX - 0.009, 0.045, (-HZ + winZ0) / 2, baseboardMat, arch);
  addBox("baseboard_right_b", 0.018, 0.09, HZ - winZ1, HX - 0.009, 0.045, (winZ1 + HZ) / 2, baseboardMat, arch);

  // Window dark aluminum frames & mullions + glass panes
  const winX = HX + 0.08;
  const winW = winZ1 - winZ0;
  const winH = winY1 - winY0;
  const winMidZ = (winZ0 + winZ1) / 2;
  const winMidY = (winY0 + winY1) / 2;
  addBox("win_frame_top", 0.09, 0.055, winW + 0.04, winX, winY1 - 0.025, winMidZ, darkMetalMat, arch);
  addBox("win_frame_bot", 0.09, 0.055, winW + 0.04, winX, winY0 + 0.025, winMidZ, darkMetalMat, arch);
  addBox("win_frame_l", 0.09, winH, 0.055, winX, winMidY, winZ0 + 0.025, darkMetalMat, arch);
  addBox("win_frame_r", 0.09, winH, 0.055, winX, winMidY, winZ1 - 0.025, darkMetalMat, arch);
  addBox("win_mullion_1", 0.075, winH, 0.045, winX, winMidY, winZ0 + winW / 3, darkMetalMat, arch);
  addBox("win_mullion_2", 0.075, winH, 0.045, winX, winMidY, winZ0 + (2 * winW) / 3, darkMetalMat, arch);
  // Subtle clear glass (keep thin and clean)
  const winGlass = new Mesh(new PlaneGeometry(winW - 0.1, winH - 0.1), glassMat);
  winGlass.id = "win_glass";
  winGlass.rotation.y = -Math.PI / 2;
  winGlass.position.set(winX + 0.01, winMidY, winMidZ);
  arch.add(winGlass);

  // L-shaped cutaway top ceiling slab & recessed cove channel (matches reference silhouette!)
  const ceilDepth = 0.72;
  // Back top canopy
  addBox("ceil_back_outer", W + 2 * T, 0.18, ceilDepth + T, 0, H + 0.09, -HZ - T + (ceilDepth + T) / 2, concreteMat, arch);
  addBox("ceil_back_soffit", W + 0.02, 0.04, ceilDepth - 0.12, 0, H - 0.02, -HZ + 0.12 + (ceilDepth - 0.12) / 2, plasterBackMat, arch);
  // Right top canopy
  addBox("ceil_right_outer", ceilDepth + T, 0.18, D + 2 * T, HX + T - (ceilDepth + T) / 2, H + 0.09, 0, concreteMat, arch);
  addBox("ceil_right_soffit", ceilDepth - 0.12, 0.04, D + 0.02, HX - 0.12 - (ceilDepth - 0.12) / 2, H - 0.02, 0, plasterRightMat, arch);

  // Recessed LED cove light strips tucked along top of back wall & right wall (interactive!)
  const coveBack = addBox("cove_light_back", W - 0.16, 0.022, 0.045, 0, H - 0.03, -HZ + 0.055, coveMat, arch);
  const coveRight = addBox("cove_light_right", 0.045, 0.022, D - 0.16, HX - 0.055, H - 0.03, 0, coveMat, arch);
  void coveBack;
  void coveRight;

  // Soft downward grazing RectAreaLights right below the cove strips for lush indirect wall wash
  const coveAreaBack = new RectAreaLight(0xffcb8c, 1650, W - 0.3, 0.16);
  coveAreaBack.id = "cove_area_back";
  coveAreaBack.card = false;
  coveAreaBack.distance = 4.5;
  coveAreaBack.position.set(0, H - 0.08, -HZ + 0.16);
  coveAreaBack.rotation.x = -Math.PI / 2.25;
  scene.add(coveAreaBack);

  const coveAreaRight = new RectAreaLight(0xffcb8c, 1250, D - 0.4, 0.16);
  coveAreaRight.id = "cove_area_right";
  coveAreaRight.card = false;
  coveAreaRight.distance = 4.2;
  coveAreaRight.position.set(HX - 0.16, H - 0.08, 0);
  coveAreaRight.rotation.y = -Math.PI / 2;
  coveAreaRight.rotation.x = -Math.PI / 2.25;
  scene.add(coveAreaRight);

  // Exterior balcony terrace outside the right window + sky view panel (tightly framed inside window bounds)
  const terrace = new Group();
  terrace.id = "terrace";
  scene.add(terrace);
  addBox("terrace_deck", 0.95, 0.06, winW + 0.06, HX + T + 0.46, -0.05, winMidZ, oakConsoleMat, terrace);
  addBox("terrace_rail", 0.06, 0.62, winW + 0.06, HX + T + 0.92, 0.28, winMidZ, concreteMat, terrace);
  const outdoorPlant = new GLTFModel("assets/models/potted_plant_01_1k.glb");
  outdoorPlant.id = "outdoor_plant";
  outdoorPlant.position.set(HX + T + 0.44, -0.02, -0.92);
  outdoorPlant.scale.set(0.88, 0.88, 0.88);
  terrace.add(outdoorPlant);

  // Dusk/Day/Night sky backdrop strictly sized to the window opening (castShadow=false so sunbeams pass freely!)
  const skyPanel = new Mesh(new PlaneGeometry(winW + 0.08, winH + 0.08), windowSkyMat);
  skyPanel.id = "window_sky";
  skyPanel.castShadow = false;
  skyPanel.receiveShadow = false;
  skyPanel.rotation.y = -Math.PI / 2;
  skyPanel.position.set(HX + T + 1.02, winMidY, winMidZ);
  terrace.add(skyPanel);

  // 3. Woven Wool Area Rug
  addBox("wool_rug", 3.15, 0.018, 2.48, -0.18, 0.009, 0.25, rugMat);

  // 4. L-Shaped Cream Bouclé Sofa (facing back wall TV, chaise on the left)
  const sofa = new Group();
  sofa.id = "sofa";
  sofa.position.set(-0.78, 0, 0.92);
  scene.add(sofa);
  // Recessed walnut plinth base
  addBox("sofa_plinth_main", 2.18, 0.08, 0.92, 0, 0.04, 0, walnutMat, sofa);
  addBox("sofa_plinth_chaise", 0.86, 0.08, 0.68, -0.66, 0.04, -0.78, walnutMat, sofa);
  // Soft bouclé seat cushions (3-seat span + chaise extension)
  const seatGeo = createSoftCushionGeometry(0.68, 0.28, 0.84, 14);
  for (let i = 0; i < 3; i++) {
    const c = new Mesh(seatGeo, boucleMat);
    c.id = `sofa_seat_${i}`;
    c.position.set(-0.68 + i * 0.68, 0.22, -0.02);
    sofa.add(c);
  }
  const chaiseSeat = new Mesh(createSoftCushionGeometry(0.84, 0.28, 0.78, 14), boucleMat);
  chaiseSeat.id = "sofa_chaise";
  chaiseSeat.position.set(-0.68, 0.22, -0.78);
  sofa.add(chaiseSeat);
  // Thick architectural sofa backrest (on the +Z side so sofa faces the TV on -Z) & right armrest
  const backGeo = createSoftCushionGeometry(0.7, 0.56, 0.24, 14);
  for (let i = 0; i < 3; i++) {
    const b = new Mesh(backGeo, boucleMat);
    b.id = `sofa_back_${i}`;
    b.position.set(-0.68 + i * 0.68, 0.44, 0.37);
    sofa.add(b);
  }
  const armR = new Mesh(createSoftCushionGeometry(0.24, 0.52, 0.98, 14), boucleMat);
  armR.id = "sofa_arm_r";
  armR.position.set(1.04, 0.34, 0.0);
  sofa.add(armR);
  const armL = new Mesh(createSoftCushionGeometry(0.24, 0.52, 1.1, 14), boucleMat);
  armL.id = "sofa_arm_l";
  armL.position.set(-1.08, 0.34, -0.1);
  sofa.add(armL);
  // Soft accent throw pillows
  const pGeo = createSoftCushionGeometry(0.42, 0.36, 0.14, 12);
  const pillow1 = new Mesh(pGeo, pillowMatA);
  pillow1.position.set(-0.78, 0.5, 0.18);
  pillow1.rotation.set(-0.22, 0.35, 0.08);
  sofa.add(pillow1);
  const pillow2 = new Mesh(pGeo, pillowMatB);
  pillow2.position.set(-0.46, 0.48, 0.21);
  pillow2.rotation.set(-0.18, -0.15, -0.06);
  sofa.add(pillow2);
  const pillow3 = new Mesh(pGeo, pillowMatA);
  pillow3.position.set(0.68, 0.5, 0.18);
  pillow3.rotation.set(-0.2, -0.45, -0.08);
  sofa.add(pillow3);

  // 5. Sculpted Walnut Oval Coffee Table + Props + Interactive Smart Speaker
  const coffee = new Group();
  coffee.id = "coffee_table";
  coffee.position.set(-0.08, 0, -0.18);
  scene.add(coffee);
  const tableTop = new Mesh(createOvalSlabGeometry(0.62, 0.38, 0.042, 64), walnutMat);
  tableTop.position.set(0, 0.36, 0);
  coffee.add(tableTop);
  const legGeo = createOvalSlabGeometry(0.08, 0.2, 0.34, 32);
  const legL = new Mesh(legGeo, walnutMat);
  legL.position.set(-0.34, 0.17, 0);
  coffee.add(legL);
  const legR = new Mesh(legGeo, walnutMat);
  legR.position.set(0.34, 0.17, 0);
  coffee.add(legR);

  // CC0 Ceramic Vase on coffee table + sculptural decorative twigs
  const tableVase = new GLTFModel("assets/models/ceramic_vase_02_1k.glb");
  tableVase.id = "table_vase";
  tableVase.position.set(-0.26, 0.38, -0.06);
  tableVase.scale.set(0.85, 0.85, 0.85);
  coffee.add(tableVase);
  for (const [idx, [rx, rz, len, ox, oz]] of [
    [0.24, -0.35, 0.36, -0.25, -0.06],
    [-0.18, 0.28, 0.32, -0.27, -0.05],
    [0.12, 0.14, 0.38, -0.26, -0.07],
    [-0.3, -0.15, 0.28, -0.26, -0.06],
  ].entries()) {
    const twig = new Mesh(new CylinderGeometry(0.0025, 0.0045, len, 8), walnutMat);
    twig.id = `vase_twig_${idx}`;
    twig.position.set(ox, 0.61 + len * 0.28, oz);
    twig.rotation.set(rx, 0, rz);
    coffee.add(twig);
  }

  // Stacked art books on coffee table
  addBox("book_1", 0.28, 0.032, 0.21, 0.0, 0.397, 0.04, pillowMatA, coffee);
  addBox("book_2", 0.24, 0.026, 0.18, 0.01, 0.426, 0.03, darkMetalMat, coffee);

  // Interactive Smart Speaker (matte fabric cylinder + glowing amber ring LED!)
  const speakerGroup = new Group();
  speakerGroup.id = "speaker_group";
  speakerGroup.position.set(0.28, 0.381, -0.04);
  coffee.add(speakerGroup);
  const speakerBody = new Mesh(new CylinderGeometry(0.064, 0.068, 0.185, 36), pillowMatA);
  speakerBody.id = "speaker_body";
  speakerBody.position.set(0, 0.093, 0);
  speakerGroup.add(speakerBody);
  const speakerTop = new Mesh(new CylinderGeometry(0.062, 0.064, 0.012, 36), whiteMatteMat);
  speakerTop.id = "speaker_top";
  speakerTop.position.set(0, 0.188, 0);
  speakerGroup.add(speakerTop);
  const speakerRing = new Mesh(new CylinderGeometry(0.0685, 0.0695, 0.016, 40), speakerRingMat);
  speakerRing.id = "speaker_ring";
  speakerRing.position.set(0, 0.038, 0);
  speakerGroup.add(speakerRing);
  const speakerLight = new PointLight(0xff9f40, 8, 1.4, 2);
  speakerLight.id = "speaker_light";
  speakerLight.radius = 0.06;
  speakerLight.position.set(0, 0.05, 0);
  speakerGroup.add(speakerLight);

  // 6. Floating Oak Media Console on Back Wall
  const consoleGroup = new Group();
  consoleGroup.id = "media_console";
  consoleGroup.position.set(-0.42, 0, -HZ + 0.24);
  scene.add(consoleGroup);
  addBox("console_carcass", 2.32, 0.38, 0.44, 0, 0.42, 0, oakConsoleMat, consoleGroup);
  // 3 drawer faceplates with slim dark shadow gaps
  for (let i = -1; i <= 1; i++) {
    addBox(`console_drawer_${i + 1}`, 0.74, 0.33, 0.022, i * 0.76, 0.42, 0.228, oakConsoleMat, consoleGroup);
  }
  // Subtle support legs tucked underneath
  addBox("console_leg_l", 0.04, 0.23, 0.32, -0.98, 0.115, 0, darkMetalMat, consoleGroup);
  addBox("console_leg_r", 0.04, 0.23, 0.32, 0.98, 0.115, 0, darkMetalMat, consoleGroup);
  // Decor on media console (CC0 vase + succulent)
  const consoleVase = new GLTFModel("assets/models/ceramic_vase_01_1k.glb");
  consoleVase.id = "console_vase";
  consoleVase.position.set(0.86, 0.61, 0.02);
  consoleVase.scale.set(0.68, 0.68, 0.68);
  consoleGroup.add(consoleVase);
  const consolePlant = new GLTFModel("assets/models/potted_plant_04_1k.glb");
  consolePlant.id = "console_plant";
  consolePlant.position.set(-0.92, 0.61, 0.04);
  consolePlant.scale.set(0.82, 0.82, 0.82);
  consoleGroup.add(consolePlant);

  // 7. Interactive 65" Wall-Mounted TV + Warm Bias Backlight
  const tvGroup = new Group();
  tvGroup.id = "tv_group";
  tvGroup.position.set(-0.42, 1.38, -HZ + 0.055);
  scene.add(tvGroup);
  addBox("tv", 1.56, 0.88, 0.028, 0, 0, 0, darkMetalMat, tvGroup);
  const tvScreen = addBox("tv_screen", 1.52, 0.84, 0.008, 0, 0, 0.016, tvScreenMat, tvGroup);
  void tvScreen;
  // Bias light strip tucked behind TV facing the back plaster wall
  addBox("tv_bias", 1.48, 0.8, 0.014, 0, 0, -0.022, tvBiasMat, tvGroup);
  const tvBiasLight = new RectAreaLight(0xffc278, 1600, 1.46, 0.78);
  tvBiasLight.id = "tv_bias_light";
  tvBiasLight.card = false;
  tvBiasLight.distance = 2.6;
  tvBiasLight.position.set(0, 0, -0.028);
  tvBiasLight.rotation.y = Math.PI; // points straight into the plaster wall (-Z)
  tvGroup.add(tvBiasLight);

  // 8. Interactive Rice-Paper Floor Lamp (back-left corner, Akari-style with subtle bamboo rib rings)
  const lampGroup = new Group();
  lampGroup.id = "floor_lamp_group";
  lampGroup.position.set(-2.22, 0, -1.78);
  scene.add(lampGroup);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.4;
    const leg = new Mesh(new CylinderGeometry(0.006, 0.008, 0.24, 12), darkMetalMat);
    leg.position.set(Math.cos(a) * 0.11, 0.11, Math.sin(a) * 0.11);
    leg.rotation.set(Math.sin(a) * 0.24, 0, -Math.cos(a) * 0.24);
    lampGroup.add(leg);
  }
  const shadeMesh = new Mesh(createRicePaperLampGeometry(1.16, 0.205), floorLampMat);
  shadeMesh.id = "floor_lamp";
  shadeMesh.name = "floor_lamp";
  shadeMesh.position.set(0, 0.18, 0);
  lampGroup.add(shadeMesh);
  // Subtle bamboo ring accents around the rice-paper lantern
  const ribMat = new MeshStandardMaterial({ name: "lamp_rib", color: 0x8f6b43, roughness: 0.75 });
  for (let r = 1; r <= 9; r++) {
    const t = r / 10;
    const y = 0.18 + t * 1.16;
    const env = Math.sin(Math.pow(t, 0.85) * Math.PI);
    const rad = Math.max(0.06, 0.09 + (0.205 - 0.09) * Math.pow(env, 0.55)) + 0.003;
    const ring = new Mesh(new CylinderGeometry(rad, rad, 0.004, 36, 1, true), ribMat);
    ring.position.set(0, y, 0);
    lampGroup.add(ring);
  }
  const floorLampPoint = new PointLight(0xffc37a, 270, 6.2, 2);
  floorLampPoint.id = "floor_lamp_light";
  floorLampPoint.radius = 0.24;
  floorLampPoint.position.set(0, 0.82, 0);
  lampGroup.add(floorLampPoint);

  // 9. Interactive Wall-Mounted Minimalist AC Unit (high on back-left wall)
  const acGroup = new Group();
  acGroup.id = "ac_group";
  acGroup.position.set(-1.92, 2.26, -HZ + 0.12);
  scene.add(acGroup);
  addBox("ac_unit", 0.94, 0.28, 0.22, 0, 0, 0, whiteMatteMat, acGroup);
  addBox("ac_vent", 0.82, 0.055, 0.02, 0, -0.095, 0.105, darkMetalMat, acGroup);
  const acVane = addBox("ac_vane", 0.82, 0.042, 0.014, 0, -0.105, 0.118, whiteMatteMat, acGroup);
  void acVane;
  addBox("ac_led", 0.032, 0.008, 0.008, 0.36, -0.075, 0.112, acLedMat, acGroup);

  // 10. Interactive Globe Pendant Lamp (suspended in reading nook near window)
  const pendantGroup = new Group();
  pendantGroup.id = "pendant_group";
  pendantGroup.position.set(1.78, 0, -0.25);
  scene.add(pendantGroup);
  const canopy = new Mesh(new CylinderGeometry(0.06, 0.06, 0.025, 24), brassMat);
  canopy.position.set(0, H - 0.05, 0);
  pendantGroup.add(canopy);
  const rod = new Mesh(new CylinderGeometry(0.006, 0.006, 0.92, 16), brassMat);
  rod.position.set(0, H - 0.52, 0);
  pendantGroup.add(rod);
  const globe = new Mesh(new SphereGeometry(0.155, 48, 36), pendantMat);
  globe.id = "pendant_lamp";
  globe.name = "pendant_lamp";
  globe.position.set(0, H - 1.08, 0);
  pendantGroup.add(globe);
  const pendantPoint = new PointLight(0xffca85, 230, 6.2, 2);
  pendantPoint.id = "pendant_light";
  pendantPoint.radius = 0.16;
  pendantPoint.position.set(0, H - 1.08, 0);
  pendantGroup.add(pendantPoint);

  // 11. Reading Nook (CC0 Lounge Chair + CC0 Side Table + 3 CC0 Potted Plants)
  const loungeChair = new GLTFModel("assets/models/mid_century_lounge_chair_1k.glb");
  loungeChair.id = "lounge_chair";
  loungeChair.position.set(1.62, 0, 0.58);
  loungeChair.rotation.y = -2.28;
  loungeChair.scale.set(0.76, 0.76, 0.76);
  scene.add(loungeChair);

  const sideTable = new GLTFModel("assets/models/side_table_01_1k.glb");
  sideTable.id = "side_table";
  sideTable.position.set(2.12, 0, -0.18);
  sideTable.rotation.y = -0.35;
  sideTable.scale.set(0.9, 0.9, 0.9);
  scene.add(sideTable);

  // Tall indoor plant near front-right of window
  const plantTall = new GLTFModel("assets/models/potted_plant_01_1k.glb");
  plantTall.id = "plant_tall";
  plantTall.position.set(2.2, 0, 1.15);
  plantTall.rotation.y = 0.8;
  plantTall.scale.set(1.08, 1.08, 1.08);
  scene.add(plantTall);

  // Medium potted plant near back-right of window
  const plantMid = new GLTFModel("assets/models/potted_plant_02_1k.glb");
  plantMid.id = "plant_mid";
  plantMid.position.set(2.16, 0, -1.05);
  plantMid.rotation.y = 1.9;
  plantMid.scale.set(1.15, 1.15, 1.15);
  scene.add(plantMid);

  // Lush fern in matte stone pot beside the lounge chair (tightly scaled to sit cleanly in planter)
  const fernGroup = new Group();
  fernGroup.id = "fern_group";
  fernGroup.position.set(1.56, 0, 1.38);
  scene.add(fernGroup);
  const fernPot = new Mesh(new CylinderGeometry(0.185, 0.15, 0.31, 32), planterMat);
  fernPot.position.set(0, 0.155, 0);
  fernGroup.add(fernPot);
  const fernSoil = new Mesh(new CylinderGeometry(0.17, 0.17, 0.02, 24), darkMetalMat);
  fernSoil.position.set(0, 0.305, 0);
  fernGroup.add(fernSoil);
  const fernMesh = new GLTFModel("assets/models/fern_02_1k.glb");
  fernMesh.position.set(0.0, 0.31, 0.0);
  fernMesh.scale.set(0.35, 0.56, 0.35);
  fernGroup.add(fernMesh);

  // 12. Interactive Floor-to-Ceiling Pleated Linen Curtain (back-right corner beside window)
  const curtainGroup = new Group();
  curtainGroup.id = "curtain_group";
  curtainGroup.position.set(HX - 0.12, 0, -1.94);
  scene.add(curtainGroup);
  for (let i = 0; i < 6; i++) {
    const fold = new Mesh(new CylinderGeometry(0.048, 0.056, H - 0.1, 18), curtainMat);
    fold.id = `curtain_${i}`;
    fold.position.set((i % 2) * 0.025, (H - 0.1) / 2 + 0.02, i * 0.082);
    curtainGroup.add(fold);
  }

  // 13. Interactive Robot Vacuum + Wall Charging Dock
  const dockGroup = new Group();
  dockGroup.id = "robot_dock";
  dockGroup.position.set(1.05, 0, -HZ + 0.07);
  scene.add(dockGroup);
  addBox("dock_base", 0.3, 0.024, 0.22, 0, 0.012, 0.04, darkMetalMat, dockGroup);
  addBox("dock_tower", 0.28, 0.24, 0.1, 0, 0.12, -0.02, whiteMatteMat, dockGroup);

  const robotGroup = new Group();
  robotGroup.id = "robot_group";
  robotGroup.position.set(1.05, 0, -1.96);
  scene.add(robotGroup);
  const robotBody = new Mesh(new CylinderGeometry(0.175, 0.175, 0.072, 40), whiteMatteMat);
  robotBody.id = "robot_body";
  robotBody.position.set(0, 0.042, 0);
  robotGroup.add(robotBody);
  const robotBumper = new Mesh(new CylinderGeometry(0.178, 0.178, 0.028, 40), darkMetalMat);
  robotBumper.id = "robot_bumper";
  robotBumper.position.set(0, 0.022, 0);
  robotGroup.add(robotBumper);
  const robotLidar = new Mesh(new CylinderGeometry(0.052, 0.055, 0.032, 28), whiteMatteMat);
  robotLidar.id = "robot_lidar";
  robotLidar.position.set(0, 0.09, -0.025);
  robotGroup.add(robotLidar);
  const robotLed = new Mesh(new CylinderGeometry(0.022, 0.022, 0.006, 20), robotLedMat);
  robotLed.id = "robot_led";
  robotLed.position.set(0, 0.08, 0.08);
  robotGroup.add(robotLed);

  // Primary Camera (Hero 3/4 Cutaway matching ref_room_1796831471318.jpg)
  const camSpec = CAMERAS[0];
  const camera = new PerspectiveCamera(camSpec.fov, 16 / 9, 0.05, 120);
  camera.id = "camera";
  camera.position.set(...camSpec.pos);
  camera.lookAt(...camSpec.target);
  camera.setManualExposure(MOOD_PRESETS.evening.exposure);
  scene.add(camera);

  return {
    scene,
    camera,
    options: {
      name: "Smart Room RT",
      overrides: {
        post: {
          bloom: { intensity: 0.42, threshold: 1.4, sizeScale: 4.5 },
          vignette: 0.28,
          colorGrading: { whiteTemp: 6400, saturation: 1.06, contrast: 1.04 },
        },
      },
    },
  };
}

let lastCameraIdx = 0;

function frame(f: FrameContext<State>) {
  const s = f.state;
  const preset = MOOD_PRESETS[s.mood];

  // Camera switching when user presses V
  if (s.cameraIdx !== lastCameraIdx) {
    lastCameraIdx = s.cameraIdx;
    const c = CAMERAS[s.cameraIdx % CAMERAS.length];
    f.camera.fov = c.fov;
    f.camera.position.set(...c.pos);
    f.camera.lookAt(...c.target);
  }
  f.camera.setManualExposure(preset.exposure);

  // Window sunbeam SpotLight & window sky backdrop
  const sun = f.object("sun") as SpotLight;
  sun.color.set(preset.sunColor);
  sun.intensity = preset.sunCandela;
  sun.position.set(...preset.sunPos);

  const skyPanel = f.object("window_sky") as Mesh;
  const skyMat = skyPanel.material as MeshStandardMaterial;
  if (preset.skyMode === "day") {
    skyMat.emissiveMap = skyTexDay;
    skyMat.emissiveIntensity = 1800;
  } else if (preset.skyMode === "sunset") {
    skyMat.emissiveMap = skyTexSunset;
    skyMat.emissiveIntensity = 480;
  } else {
    skyMat.emissiveMap = skyTexNight;
    skyMat.emissiveIntensity = 75;
  }

  // Cove indirect light
  const coveBack = f.object("cove_light_back") as Mesh;
  (coveBack.material as MeshStandardMaterial).emissiveIntensity = s.cove ? 1900 : 0;
  (f.object("cove_area_back") as RectAreaLight).intensity = s.cove ? 2200 : 0;
  (f.object("cove_area_right") as RectAreaLight).intensity = s.cove ? 1600 : 0;

  // Floor lamp
  const lamp = f.object("floor_lamp") as Mesh;
  (lamp.material as MeshStandardMaterial).emissiveIntensity = s.floorLamp ? 680 : 0;
  (f.object("floor_lamp_light") as PointLight).intensity = s.floorLamp ? 290 : 0;

  // Pendant globe
  const pendant = f.object("pendant_lamp") as Mesh;
  (pendant.material as MeshStandardMaterial).emissiveIntensity = s.pendant ? 1400 : 0;
  (f.object("pendant_light") as PointLight).intensity = s.pendant ? 330 : 0;

  // TV screen & bias backlight
  const tvBias = f.object("tv_bias") as Mesh;
  (tvBias.material as MeshStandardMaterial).emissiveIntensity = s.tvMode >= 1 ? 2200 : 0;
  (f.object("tv_bias_light") as RectAreaLight).intensity = s.tvMode >= 1 ? 2200 : 0;
  const tvScreen = f.object("tv_screen") as Mesh;
  const tvMat = tvScreen.material as MeshStandardMaterial;
  tvMat.emissiveIntensity = s.tvMode === 2 ? 240 + 25 * Math.sin(f.time * 1.4) : 0;

  // AC unit vane oscillation & status LED
  const acVane = f.object("ac_vane") as Mesh;
  acVane.rotation.x = s.acOn ? 0.55 + 0.35 * Math.sin(f.time * 1.1) : 0.0;
  const acLed = f.object("ac_led") as Mesh;
  (acLed.material as MeshStandardMaterial).emissiveIntensity = s.acOn ? 650 : 0;

  // Smart speaker glowing amber ring (pulses smoothly with volume level)
  const ring = f.object("speaker_ring") as Mesh;
  const spkLight = f.object("speaker_light") as PointLight;
  const pulse = 1 + 0.22 * Math.sin(f.time * (2.5 + s.speakerLevel * 1.4));
  const lvl = s.speakerLevel / 3;
  (ring.material as MeshStandardMaterial).emissiveIntensity = lvl > 0 ? 1200 * lvl * pulse : 0;
  spkLight.intensity = lvl > 0 ? 12 * lvl * pulse : 0;

  // Curtain open / closed slide along right window
  const curtain = f.object("curtain_group") as Group;
  curtain.scale.z = s.curtainClosed ? 3.8 : 1.0;

  // Robot vacuum autonomous room patrol
  const robot = f.object("robot_group") as Group;
  const robotLed = f.object("robot_led") as Mesh;
  if (s.robotActive) {
    const pose = sampleRobotPath(f.time * 0.035);
    robot.position.set(pose.x, 0, pose.z);
    robot.rotation.y = pose.yaw;
    (robotLed.material as MeshStandardMaterial).emissive.set(0x52e5b7);
    (robotLed.material as MeshStandardMaterial).emissiveIntensity = 900;
  } else {
    robot.position.set(1.05, 0, -1.96);
    robot.rotation.y = 0;
    (robotLed.material as MeshStandardMaterial).emissive.set(0x8cd2ff);
    (robotLed.material as MeshStandardMaterial).emissiveIntensity = 420;
  }

  // Clean minimal HUD
  const tvLabel = s.tvMode === 0 ? "Off" : s.tvMode === 1 ? "Bias" : "Cinema";
  hud.set({
    items: [
      {
        type: "text",
        anchor: "top-left",
        label: "Smart Room RT",
        text: `${preset.label} · ${CAMERAS[s.cameraIdx % CAMERAS.length].name}`,
        tone: "accent",
      },
      {
        type: "list",
        anchor: "bottom-left",
        lines: [
          { text: "1 Daylight  2 Reading  3 Evening  4 Movie  ·  V Camera", tone: "dim" },
          {
            text: `Floor ${s.floorLamp ? "On" : "Off"} · Pendant ${s.pendant ? "On" : "Off"} · Cove ${s.cove ? "On" : "Off"} · TV ${tvLabel} · AC ${s.acOn ? "On" : "Off"} · Speaker ${s.speakerLevel}/3 · Robot ${s.robotActive ? "Patrol" : "Docked"}`,
            tone: "default",
          },
        ],
      },
    ],
  });
}

function applyMood(state: State, mood: Mood) {
  const p = MOOD_PRESETS[mood];
  state.mood = mood;
  state.floorLamp = p.floorLamp;
  state.pendant = p.pendant;
  state.cove = p.cove;
  state.tvMode = p.tvMode;
}

export default defineGame<State>({
  state: {
    mood: "evening",
    cameraIdx: 0,
    floorLamp: true,
    pendant: true,
    cove: true,
    tvMode: 1,
    acOn: true,
    speakerLevel: 2,
    robotActive: false,
    curtainClosed: false,
  },

  setup: buildScene,
  frame,

  handlers: {
    mood(tx, ev: { mood: Mood }) {
      tx.decide(ev.mood in MOOD_PRESETS, `unknown mood ${ev.mood}`);
      applyMood(tx.state, ev.mood);
    },
    moodDaylight(tx) { applyMood(tx.state, "daylight"); },
    moodReading(tx) { applyMood(tx.state, "reading"); },
    moodEvening(tx) { applyMood(tx.state, "evening"); },
    moodMovie(tx) { applyMood(tx.state, "movie"); },
    nextCamera(tx) { tx.state.cameraIdx = (tx.state.cameraIdx + 1) % CAMERAS.length; },
    click(tx, ev: { target: string }) {
      const t = ev.target;
      if (t === "floor_lamp") {
        tx.state.floorLamp = !tx.state.floorLamp;
      } else if (t === "pendant_lamp") {
        tx.state.pendant = !tx.state.pendant;
      } else if (t === "cove_light_back" || t === "cove_light_right" || t.startsWith("ceil_")) {
        tx.state.cove = !tx.state.cove;
      } else if (t === "tv" || t === "tv_screen" || t === "tv_bias") {
        tx.state.tvMode = ((tx.state.tvMode + 1) % 3) as 0 | 1 | 2;
      } else if (t === "ac_unit" || t === "ac_vane" || t === "ac_vent") {
        tx.state.acOn = !tx.state.acOn;
      } else if (t.startsWith("speaker")) {
        tx.state.speakerLevel = ((tx.state.speakerLevel + 1) % 4) as 0 | 1 | 2 | 3;
      } else if (t.startsWith("robot") || t.startsWith("dock_")) {
        tx.state.robotActive = !tx.state.robotActive;
      } else if (t.startsWith("curtain")) {
        tx.state.curtainClosed = !tx.state.curtainClosed;
      } else {
        tx.decide(false, `no device action on ${t}`);
      }
    },
  },

  keys: {
    "1": "moodDaylight",
    "2": "moodReading",
    "3": "moodEvening",
    "4": "moodMovie",
    V: "nextCamera",
  },
});
