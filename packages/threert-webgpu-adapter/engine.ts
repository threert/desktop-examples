// ThreeRT `@threert/scene` Engine implementation backed by three.js `WebGPURenderer` inside hosts/desktop.
import * as THREE from "three/webgpu";
import type {
  AnimationDesc,
  CameraDesc,
  Engine,
  EnvironmentDesc,
  LightDesc,
  MaterialDesc,
  ObjectDesc,
  SettingsDesc,
  SwayDesc,
  TextureDesc,
} from "@threert/scene";
import { bytesToBlob, loadGlb, type LoadedGlb } from "./glb.ts";
import { bakeEquirectHalfFloat, gradientRadiance, type V3 } from "./sky.ts";

interface Node {
  id: number;
  desc: ObjectDesc;
  holder: THREE.Group;
  content: THREE.Object3D | null;
  power: number;
}

interface Tex {
  desc: TextureDesc;
  data: Uint8Array | null;
  base: THREE.Texture | null;
  loaded: Promise<unknown> | null;
  variants: Map<string, THREE.Texture>;
}

interface MatEntry {
  desc: MaterialDesc;
  variants: Map<number, THREE.MeshStandardMaterial>;
}

function isPhysical(d: MaterialDesc): boolean {
  return !!(d.clearcoat || d.transmission || d.transmissionMap !== undefined || (d.ior !== undefined && d.ior !== 1.5));
}

function guessMime(uri: string | undefined): string {
  const ext = (uri ?? "").toLowerCase().split(".").pop();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  return "image/png";
}

function readLocalAsset(uri: string): ArrayBuffer | null {
  const desktop = (globalThis as any).__native?.desktop;
  if (!desktop?.readBinary) return null;
  return desktop.readBinary(uri) ?? (uri.startsWith("assets/") ? desktop.readBinary(uri.slice(7)) : null);
}

export class WebGpuThreeEngine implements Engine {
  readonly scene = new THREE.Scene();
  activeCamera = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 200);
  cameraDesc: CameraDesc | null = null;
  settingsDesc: SettingsDesc | null = null;
  envDesc: EnvironmentDesc | null = null;

  private readonly renderer: THREE.WebGPURenderer;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly geometries = new Map<number, THREE.BufferGeometry>();
  private readonly textures = new Map<number, Tex>();
  private readonly materials = new Map<number, MatEntry>();
  private readonly nodes = new Map<number, Node>();
  private readonly models = new Map<string, Promise<LoadedGlb>>();
  private readonly pending = new Set<Promise<unknown>>();
  private envRenderTarget: THREE.RenderTarget | null = null;
  private envEquirect: THREE.Texture | null = null;
  private readonly decodedBitmaps: ImageBitmap[] = [];

  constructor(renderer: THREE.WebGPURenderer) {
    this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(renderer);
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p);
    p.finally(() => this.pending.delete(p)).catch(() => {});
    return p;
  }

  async ready(): Promise<void> {
    while (this.pending.size) {
      await Promise.all([...this.pending]);
    }
  }

  disposeBitmaps(): void {
    for (const b of this.decodedBitmaps.splice(0)) {
      try {
        b.close();
      } catch {
        // ignore already-closed bitmaps
      }
    }
  }

  readAsset(path: string): ArrayBuffer {
    const buf = readLocalAsset(path);
    if (!buf) throw new Error(`readAsset: missing ${path}`);
    return buf;
  }

  geometry(
    id: number,
    positions: Float32Array,
    normals: Float32Array,
    uvs: Float32Array,
    indices: Uint32Array,
    groups?: Uint32Array | null,
    colors?: Float32Array | null
  ): void {
    const g = new THREE.BufferGeometry();
    for (let k = 0; groups && k + 2 < groups.length; k += 3) {
      g.addGroup(groups[k], groups[k + 1], groups[k + 2]);
    }
    g.setAttribute("position", new THREE.BufferAttribute(positions.slice(), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(normals.slice(), 3));
    if (uvs.length) g.setAttribute("uv", new THREE.BufferAttribute(uvs.slice(), 2));
    if (colors && colors.length) g.setAttribute("color", new THREE.BufferAttribute(colors.slice(), 3));
    g.setIndex(new THREE.BufferAttribute(indices.slice(), 1));
    g.computeBoundingSphere();
    const old = this.geometries.get(id);
    this.geometries.set(id, g);
    if (old) {
      for (const n of this.nodes.values()) {
        if (n.content instanceof THREE.Mesh && n.content.geometry === old) n.content.geometry = g;
      }
      old.dispose();
    }
  }

  texture(id: number, desc: TextureDesc, data: Uint8Array | null): void {
    const old = this.textures.get(id);
    this.textures.set(id, { desc, data, base: null, loaded: null, variants: new Map() });
    if (old?.base) {
      for (const [mid, m] of this.materials) {
        const d = m.desc;
        if (
          d.map === id ||
          d.normalMap === id ||
          d.roughnessMap === id ||
          d.metalnessMap === id ||
          d.aoMap === id ||
          d.emissiveMap === id ||
          d.transmissionMap === id
        ) {
          this.material(mid, d);
        }
      }
    }
  }

  private loadTexture(t: Tex): THREE.Texture {
    if (t.base) return t.base;
    const { desc, data } = t;
    let base: THREE.Texture;
    if (desc.size) {
      const [w, h] = desc.size;
      const src = data ?? new Uint8Array(w * h * 4);
      const px = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        px.set(src.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      }
      base = new THREE.DataTexture(px, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
      base.generateMipmaps = true;
      base.minFilter = THREE.LinearMipmapLinearFilter;
      base.magFilter = THREE.LinearFilter;
      base.needsUpdate = true;
      t.loaded = Promise.resolve();
    } else {
      const target = (base = new THREE.Texture());
      target.flipY = true;
      t.loaded = this.track(
        (async () => {
          let bytes: Uint8Array | null = data;
          if (!bytes && desc.uri) {
            const ab = readLocalAsset(desc.uri);
            if (ab) bytes = new Uint8Array(ab);
          }
          if (!bytes) {
            console.warn(`[threert-webgpu-adapter] missing texture: ${desc.uri}`);
            return;
          }
          const bmp = await createImageBitmap(bytesToBlob(bytes, guessMime(desc.uri)), {
            premultiplyAlpha: "none",
            colorSpaceConversion: "none",
          });
          this.decodedBitmaps.push(bmp);
          target.image = bmp as unknown as HTMLImageElement;
          target.needsUpdate = true;
          for (const v of t.variants.values()) {
            v.image = bmp as unknown as HTMLImageElement;
            v.needsUpdate = true;
          }
        })()
      );
    }
    base.colorSpace = desc.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    base.wrapS = base.wrapT = desc.wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    base.repeat.set(desc.repeat[0], desc.repeat[1]);
    base.offset.set(desc.offset[0], desc.offset[1]);
    base.anisotropy = 8;
    t.base = base;
    return base;
  }

  private tex(id: number | undefined, color: boolean): THREE.Texture | null {
    if (id === undefined) return null;
    const t = this.textures.get(id);
    if (!t) return null;
    const base = this.loadTexture(t);
    const srgb = color && t.desc.srgb;
    if ((base.colorSpace === THREE.SRGBColorSpace) === srgb) return base;
    const key = srgb ? "srgb" : "linear";
    let v = t.variants.get(key);
    if (!v) {
      v = base.clone();
      v.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      v.needsUpdate = true;
      t.variants.set(key, v);
    }
    return v;
  }

  material(id: number, desc: MaterialDesc): void {
    let m = this.materials.get(id);
    if (!m) this.materials.set(id, (m = { desc, variants: new Map() }));
    m.desc = desc;
    for (const [power, mat] of m.variants) {
      const physical = isPhysical(desc);
      if (physical !== mat instanceof THREE.MeshPhysicalMaterial) {
        const next = this.makeMaterial(desc, power);
        m.variants.set(power, next);
        for (const n of this.nodes.values()) {
          if (n.content instanceof THREE.Mesh && n.content.material === mat) n.content.material = next;
        }
        mat.dispose();
      } else {
        this.applyMaterial(mat, desc, power);
      }
    }
  }

  private materialFor(id: number, power: number): THREE.MeshStandardMaterial {
    const m = this.materials.get(id);
    if (!m) throw new Error(`unknown material ${id}`);
    let mat = m.variants.get(power);
    if (!mat) m.variants.set(power, (mat = this.makeMaterial(m.desc, power)));
    return mat;
  }

  private makeMaterial(desc: MaterialDesc, power: number): THREE.MeshStandardMaterial {
    const mat = isPhysical(desc) ? new THREE.MeshPhysicalMaterial() : new THREE.MeshStandardMaterial();
    this.applyMaterial(mat, desc, power);
    return mat;
  }

  private applyMaterial(mat: THREE.MeshStandardMaterial, d: MaterialDesc, power: number): void {
    mat.name = d.name;
    mat.color.setRGB(d.color[0], d.color[1], d.color[2], THREE.LinearSRGBColorSpace);
    mat.roughness = d.roughness;
    mat.metalness = d.metalness;
    mat.emissive.setRGB(d.emissive[0], d.emissive[1], d.emissive[2], THREE.LinearSRGBColorSpace);
    mat.emissiveIntensity = d.emissiveIntensity * power;
    mat.opacity = d.opacity;
    mat.transparent = d.opacity < 1 || !!d.transparent;
    mat.depthWrite = !mat.transparent;
    mat.side = d.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    mat.alphaTest = d.alphaTest ?? 0;
    if (d.vertexColors) mat.vertexColors = true;

    const maps = {
      map: this.tex(d.map, true),
      normalMap: this.tex(d.normalMap, false),
      roughnessMap: this.tex(d.roughnessMap, false),
      metalnessMap: this.tex(d.metalnessMap, false),
      aoMap: this.tex(d.aoMap, false),
      emissiveMap: this.tex(d.emissiveMap, true),
    };
    let changed = false;
    for (const [k, v] of Object.entries(maps) as [keyof typeof maps, THREE.Texture | null][]) {
      if (mat[k] !== v) {
        mat[k] = v;
        changed = true;
      }
    }
    if (d.normalScale) mat.normalScale.set(d.normalScale[0], d.normalScale[1]);
    if (mat instanceof THREE.MeshPhysicalMaterial) {
      mat.clearcoat = d.clearcoat ?? 0;
      mat.clearcoatRoughness = d.clearcoatRoughness ?? 0;
      // Thin architectural glass panes (transmission > 0.5) render cleanly & fast with physical alpha blending
      // in WebGPU without requiring a costly full-scene transmission copy pass.
      if (d.transmission && d.transmission > 0.5 && !d.transmissionMap) {
        mat.transmission = 0;
        mat.transparent = true;
        mat.opacity = Math.max(0.08, 1 - d.transmission * 0.88);
        mat.depthWrite = false;
      } else {
        mat.transmission = d.transmission ?? 0;
        mat.transmissionMap = this.tex(d.transmissionMap, false);
      }
      mat.ior = d.ior ?? 1.5;
      mat.specularIntensity = d.specularIntensity ?? 1;
    }
    if (d.unlit) {
      mat.emissive.setRGB(d.color[0], d.color[1], d.color[2], THREE.LinearSRGBColorSpace);
      mat.emissiveIntensity = 1;
      mat.color.setRGB(0, 0, 0, THREE.LinearSRGBColorSpace);
    }
    if (changed) mat.needsUpdate = true;
  }

  object(id: number, desc: ObjectDesc): void {
    let n = this.nodes.get(id);
    if (!n) {
      const holder = new THREE.Group();
      holder.name = desc.name;
      holder.userData.threertName = desc.name;
      n = { id, desc, holder, content: null, power: 1 };
      this.nodes.set(id, n);
    }
    n.desc = desc;
    n.power = 1;
    n.holder.visible = true;
    n.holder.name = desc.name;
    n.holder.userData.threertName = desc.name;
    const parent = desc.parent === null ? this.scene : this.nodes.get(desc.parent)?.holder;
    if (!parent) throw new Error(`object ${desc.name}: unknown parent ${desc.parent}`);
    if (n.holder.parent !== parent) parent.add(n.holder);
    this.setContent(n, this.makeContent(n));
  }

  private setContent(n: Node, c: THREE.Object3D | null): void {
    if (n.content) {
      n.holder.remove(n.content);
      if (n.content === this.activeCamera) this.activeCamera = new THREE.PerspectiveCamera();
    }
    n.content = c;
    if (c) n.holder.add(c);
  }

  private loadModel(uri: string): Promise<LoadedGlb> {
    let p = this.models.get(uri);
    if (!p) {
      p = (async () => {
        const buf = readLocalAsset(uri);
        if (!buf) {
          console.warn(`[threert-webgpu-adapter] missing model: ${uri}`);
          return { scene: new THREE.Group(), bitmaps: [], materials: [] };
        }
        const glb = await loadGlb(buf);
        this.decodedBitmaps.push(...glb.bitmaps);
        return glb;
      })();
      this.models.set(uri, p);
    }
    return p;
  }

  private makeContent(n: Node): THREE.Object3D | null {
    const d = n.desc;
    switch (d.kind) {
      case "group":
      case "particles":
      case "gpuParticles":
      case "volume":
      case "procedural":
        return null;
      case "instanced": {
        if (d.procedural) return null;
        const g = this.geometries.get(d.geometry);
        if (!g) throw new Error(`object ${d.name}: unknown geometry ${d.geometry}`);
        const mesh = new THREE.InstancedMesh(g, this.materialFor(d.materials[0], n.power), d.count);
        mesh.count = 0;
        mesh.castShadow = d.castShadow;
        mesh.receiveShadow = true;
        mesh.name = d.name;
        mesh.userData.threertName = d.name;
        return mesh;
      }
      case "mesh": {
        const g = this.geometries.get(d.geometry);
        if (!g) throw new Error(`object ${d.name}: unknown geometry ${d.geometry}`);
        const mesh = new THREE.Mesh(
          g,
          d.materials ? d.materials.map((m) => this.materialFor(m, n.power)) : this.materialFor(d.material, n.power)
        );
        mesh.castShadow = d.castShadow;
        mesh.receiveShadow = true;
        mesh.name = d.name;
        mesh.userData.threertName = d.name;
        return mesh;
      }
      case "model": {
        const slot = new THREE.Group();
        slot.name = `${d.name}:model`;
        slot.userData.threertName = d.name;
        this.track(
          this.loadModel(d.uri).then((glb) => {
            if (n.content !== slot) return;
            const root = glb.scene.clone(true);
            root.traverse((o) => {
              o.userData.threertName = d.name;
              if ((o as THREE.Mesh).isMesh) {
                o.castShadow = d.castShadow;
                o.receiveShadow = true;
              }
            });
            slot.add(root);
          })
        );
        return slot;
      }
      case "light":
        return this.makeLight(n, d.light);
      case "camera": {
        const cam = new THREE.PerspectiveCamera();
        this.applyCamera(cam, d.camera);
        return cam;
      }
    }
  }

  private makeLight(n: Node, l: LightDesc): THREE.Object3D {
    let light: THREE.Light;
    switch (l.type) {
      case "directional": {
        const dl = new THREE.DirectionalLight();
        dl.position.set(0, 0, 0);
        dl.target.position.set(0, 0, -1);
        dl.add(dl.target);
        dl.shadow.mapSize.set(2048, 2048);
        light = dl;
        break;
      }
      case "point": {
        const pl = new THREE.PointLight();
        pl.decay = 2;
        light = pl;
        break;
      }
      case "spot": {
        const sl = new THREE.SpotLight();
        sl.position.set(0, 0, 0);
        sl.decay = 2;
        sl.target.position.set(0, 0, -1);
        sl.add(sl.target);
        sl.shadow.mapSize.set(2048, 2048);
        sl.shadow.camera.near = 0.2;
        light = sl;
        break;
      }
      case "rect": {
        const rl = new THREE.RectAreaLight();
        light = rl;
        if (l.visible !== false) {
          const card = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }));
          card.name = `${n.desc.name}:card`;
          card.rotation.y = Math.PI;
          card.position.z = -0.001;
          rl.add(card);
        }
        break;
      }
    }
    light.name = n.desc.name;
    this.applyLight(n, light, l);
    return light;
  }

  light(id: number, desc: LightDesc): void {
    const n = this.nodes.get(id);
    if (!n) return;
    if (n.desc.kind === "light") n.desc = { ...n.desc, light: desc };
    if (n.content instanceof THREE.Light) this.applyLight(n, n.content, desc);
  }

  private applyLight(n: Node, light: THREE.Light, l: LightDesc): void {
    light.color.setRGB(l.color[0], l.color[1], l.color[2], THREE.LinearSRGBColorSpace);
    light.intensity = l.intensity * n.power;
    if (light instanceof THREE.DirectionalLight) {
      light.castShadow = l.castShadow;
      light.shadow.bias = -0.0003;
      light.shadow.normalBias = 0.02;
    } else if (light instanceof THREE.SpotLight && l.type === "spot") {
      light.distance = l.range;
      light.angle = l.angle;
      light.penumbra = l.penumbra;
      light.castShadow = l.castShadow;
      light.shadow.bias = -0.0002;
      light.shadow.normalBias = 0.025;
      if (l.range > 0) light.shadow.camera.far = l.range;
    } else if (light instanceof THREE.PointLight && l.type === "point") {
      light.distance = l.range;
      light.castShadow = false;
    } else if (light instanceof THREE.RectAreaLight && l.type === "rect") {
      light.width = l.width;
      light.height = l.height;
      const card = light.children.find((c) => c instanceof THREE.Mesh) as THREE.Mesh | undefined;
      if (card) {
        card.scale.set(l.width, l.height, 1);
        const k = l.intensity * n.power;
        (card.material as THREE.MeshBasicMaterial).color.setRGB(
          l.color[0] * k,
          l.color[1] * k,
          l.color[2] * k,
          THREE.LinearSRGBColorSpace
        );
      }
    }
  }

  transform(id: number, trs: Float32Array): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.holder.position.set(trs[0], trs[1], trs[2]);
    n.holder.quaternion.set(trs[3], trs[4], trs[5], trs[6]);
    n.holder.scale.set(trs[7], trs[8], trs[9]);
  }

  visible(id: number, visible: boolean): void {
    const n = this.nodes.get(id);
    if (n) n.holder.visible = visible;
  }

  power(id: number, power: number): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.power = power;
    const d = n.desc;
    if (d.kind === "mesh" && n.content instanceof THREE.Mesh) {
      n.content.material = d.materials
        ? d.materials.map((m) => this.materialFor(m, power))
        : this.materialFor(d.material, power);
    } else if (d.kind === "instanced" && n.content instanceof THREE.Mesh) {
      n.content.material = this.materialFor(d.materials[0], power);
    } else if (d.kind === "light") {
      this.light(id, d.light);
    }
  }

  camera(id: number, desc: CameraDesc): void {
    const n = this.nodes.get(id);
    if (!n) return;
    if (n.desc.kind === "camera") n.desc = { ...n.desc, camera: desc };
    if (n.content instanceof THREE.PerspectiveCamera) this.applyCamera(n.content, desc);
    if (this.settingsDesc?.camera === id) this.cameraDesc = desc;
  }

  private applyCamera(cam: THREE.PerspectiveCamera, d: CameraDesc): void {
    cam.fov = d.fov;
    cam.near = d.near;
    cam.far = d.far;
    cam.updateProjectionMatrix();
  }

  instances(id: number, count: number, matrices: Float32Array | null, colors: Float32Array | null): void {
    const m = this.nodes.get(id)?.content;
    if (!(m instanceof THREE.InstancedMesh)) return;
    m.count = count;
    if (matrices) {
      m.instanceMatrix.array.set(matrices);
      m.instanceMatrix.needsUpdate = true;
    }
    if (colors) {
      if (!m.instanceColor) m.instanceColor = new THREE.InstancedBufferAttribute(colors.slice(), 3);
      else m.instanceColor.array.set(colors);
      m.instanceColor.needsUpdate = true;
    }
    m.computeBoundingSphere();
  }

  remove(id: number): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.holder.parent?.remove(n.holder);
    this.setContent(n, null);
    this.nodes.delete(id);
  }

  environment(desc: EnvironmentDesc): void {
    this.envDesc = desc;
    const sky = desc.sky;
    if (sky.type === "gradient") {
      const tex = bakeEquirectHalfFloat(256, 128, (d) => gradientRadiance(sky, d));
      this.setEquirect(tex, sky.skyLightIntensity, 1);
    } else if (sky.type === "color") {
      const c: V3 = [sky.color[0] * sky.intensity, sky.color[1] * sky.intensity, sky.color[2] * sky.intensity];
      if (c[0] + c[1] + c[2] <= 0) {
        this.setEquirect(null, 0, 1);
      } else {
        const tex = bakeEquirectHalfFloat(16, 8, () => c);
        this.setEquirect(tex, sky.skyLightIntensity, 1);
      }
    } else if (sky.type === "atmosphere") {
      // Clean daylight gradient approximation for WebGPU IBL
      const tex = bakeEquirectHalfFloat(256, 128, (d) =>
        gradientRadiance(
          {
            zenith: [0.18, 0.42, 0.85],
            horizon: [0.68, 0.8, 0.95],
            ground: [0.16, 0.14, 0.12],
            intensity: 2400,
          },
          d
        )
      );
      this.setEquirect(tex, sky.skyLightIntensity, 1);
    }
  }

  private setEquirect(t: THREE.Texture | null, envIntensity: number, bgIntensity: number): void {
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.envEquirect?.dispose();
    this.envEquirect = t;
    const bg = this.envDesc?.background;
    if (!t) {
      this.scene.background = bg ? new THREE.Color().setRGB(bg[0], bg[1], bg[2], THREE.LinearSRGBColorSpace) : null;
      this.scene.environment = null;
      return;
    }
    this.scene.background = bg ? new THREE.Color().setRGB(bg[0], bg[1], bg[2], THREE.LinearSRGBColorSpace) : t;
    this.scene.backgroundIntensity = bg ? 1 : bgIntensity;
    this.scene.environmentIntensity = envIntensity;
    if (envIntensity > 0) {
      this.envRenderTarget = this.pmrem.fromEquirectangular(t);
      this.scene.environment = this.envRenderTarget.texture;
    } else {
      this.scene.environment = null;
    }
    // Stop WebGPURenderer's auto-started animation loop after PMREM render
    (this.renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
  }

  settings(desc: SettingsDesc): void {
    this.settingsDesc = desc;
    const n = this.nodes.get(desc.camera);
    if (n?.content instanceof THREE.PerspectiveCamera) {
      this.activeCamera = n.content;
      if (n.desc.kind === "camera") this.cameraDesc = n.desc.camera;
    }
  }

  // No-op stubs for path-tracer-specific GPU programs
  shader(): void {}
  particleFunction(): void {}
  particleProgram(): void {}
  particlesSpawn(): void {}
  volumeFunction(): void {}
  postFunction(): void {}
  physics(): string {
    return "null";
  }
  gridProgram(): void {}
  densityGrid(): void {}
  gridSources(): void {}
  geometryFunction(): void {}
  procedural(): void {}
  proceduralAsset(): void {}
  customData(): void {}
  sway(_id: number, _desc: SwayDesc | null): void {}
  animation(_id: number, _desc: AnimationDesc | null): void {}
}
