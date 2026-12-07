// Ferris as a character: the skinned glTF (assets/ferris.glb, made by tools/make-ferris.py) played
// by three.js's AnimationMixer, with procedural layers on top of whatever clip is playing:
//
//   clips      loops (rest, idle, walk, dance, sleep, dangle) and one-shots (wave, snap, hop,
//              surprise, land) that crossfade in and back to the loop underneath
//   gaze       both eyes turn toward a world point; the body leans a little after them
//   blink      the eyes squash shut for a moment (on top of the clip's own eye scale)
//   turn       the whole crab turns about its vertical axis (the user's scroll), and eases back
//   scuttle    sideways steps along x while the walk clip plays (crabs walk sideways)
//
// The mixer writes a bone only when its clip value changed since the last update (a held pose
// is not rewritten), so the layered bones are put back to the mixer's own output before each
// update and the layers applied again after it. update() says whether anything is still moving:
// the page stops drawing when not.
import * as THREE from "three/webgpu";

export type Loop = "rest" | "idle" | "walk" | "dance" | "sleep" | "dangle";
export type Shot = "wave" | "snap" | "hop" | "surprise" | "land";
export type Clip = Loop | Shot;
export const LOOPS: Loop[] = ["rest", "idle", "walk", "dance", "sleep", "dangle"];
export const SHOTS: Shot[] = ["wave", "snap", "hop", "surprise", "land"];

const damp = (a: number, b: number, rate: number, dt: number) => b + (a - b) * Math.exp(-rate * dt);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** a bone-local axis for each world axis, found in the bind pose (bones are axis-aligned there) */
interface Axes { right: THREE.Vector3; up: THREE.Vector3; upIndex: 0 | 1 | 2 }

function localAxes(bone: THREE.Bone): Axes {
  const q = bone.getWorldQuaternion(new THREE.Quaternion()).invert();
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const a = [Math.abs(up.x), Math.abs(up.y), Math.abs(up.z)];
  const upIndex = (a[0] >= a[1] && a[0] >= a[2] ? 0 : a[1] >= a[2] ? 1 : 2) as 0 | 1 | 2;
  return { right, up, upIndex };
}

export class Crab {
  /** turned by the user, moved along x by scuttling: the glTF scene sits inside */
  readonly root = new THREE.Group();
  readonly model: THREE.Object3D;
  readonly mixer: THREE.AnimationMixer;
  /** the skinned meshes that draw, and the low-poly copy for the click-through mask */
  readonly meshes: THREE.SkinnedMesh[] = [];
  readonly hit: THREE.SkinnedMesh;
  readonly bones = new Map<string, THREE.Bone>();
  private readonly actions = new Map<Clip, THREE.AnimationAction>();
  private readonly eyes: { bone: THREE.Bone; axes: Axes }[] = [];
  private readonly body: { bone: THREE.Bone; axes: Axes };
  /** the mixer's output for the bones the layers touch, before the layers */
  private readonly base: { bone: THREE.Bone; q: THREE.Quaternion; s: THREE.Vector3 }[] = [];

  /** the loop underneath, and the one-shot on top of it (if any) */
  loop: Loop = "rest";
  shot: Shot | null = null;
  private shotEnds = 0;
  private fading = 0; // seconds until the current crossfade is done
  time = 0;

  // procedural layers
  private gaze = { x: 0, y: 0 };
  readonly gazeGoal = { x: 0, y: 0 };
  /** how much the body follows the gaze (0 while asleep or dangling) */
  private lean = 1;
  private blinkT = -1;
  yaw = 0;
  yawGoal = 0;
  x = 0;
  xGoal = 0;
  /** scuttle speed, units/s */
  speed = 0.9;
  private bob = 0;

  constructor(gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] }) {
    this.model = gltf.scene;
    this.root.add(this.model);
    let hit: THREE.SkinnedMesh | null = null;
    this.model.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone);
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      m.frustumCulled = false; // skinned: it moves outside its bind-pose bounds
      if (m.name.startsWith("FerrisHit") || (m.material as THREE.Material).name === "FerrisHitProxy") { hit = m; m.visible = false; }
      else this.meshes.push(m);
    });
    if (!hit) throw new Error("ferris.glb has no FerrisHit mesh");
    this.hit = hit;
    this.model.updateMatrixWorld(true);
    for (const n of ["eye.L", "eye.R"]) {
      const b = this.bone(n);
      this.eyes.push({ bone: b, axes: localAxes(b) });
    }
    const body = this.bone("body");
    this.body = { bone: body, axes: localAxes(body) };
    for (const b of [...this.eyes.map((e) => e.bone), body]) this.base.push({ bone: b, q: b.quaternion.clone(), s: b.scale.clone() });
    this.mixer = new THREE.AnimationMixer(this.model);
    for (const clip of gltf.animations) {
      const a = this.mixer.clipAction(clip);
      if ((SHOTS as string[]).includes(clip.name)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
      this.actions.set(clip.name as Clip, a);
    }
    for (const n of [...LOOPS, ...SHOTS]) if (!this.actions.has(n)) throw new Error(`ferris.glb has no clip "${n}"`);
    this.action("rest").play();
  }

  bone(name: string): THREE.Bone {
    const b = this.bones.get(name) ?? this.bones.get(name.replace(".", "")); // the loader may drop dots
    if (!b) throw new Error(`ferris.glb has no bone ${name}`);
    return b;
  }

  action(name: Clip): THREE.AnimationAction { return this.actions.get(name)!; }
  duration(name: Clip): number { return this.action(name).getClip().duration; }

  /** switch the loop underneath (crossfade) */
  setLoop(name: Loop, fade = 0.35) {
    if (name === this.loop) return;
    const from = this.action(this.loop), to = this.action(name);
    to.reset().setEffectiveWeight(1).play();
    if (!this.shot) from.crossFadeTo(to, fade, false);
    else from.fadeOut(fade); // a one-shot is on top: the new loop is already what it returns to
    this.loop = name;
    this.fading = Math.max(this.fading, fade);
    this.lean = name === "sleep" || name === "dangle" ? 0 : 1;
  }

  /** play a one-shot on top of the loop, then go back to it */
  play(name: Shot, fade = 0.18) {
    const to = this.action(name);
    const from = this.action(this.shot ?? this.loop);
    if (this.shot === name) { to.reset().play(); this.shotEnds = this.time + this.duration(name); return; }
    to.reset().setEffectiveWeight(1).play();
    from.crossFadeTo(to, fade, false);
    this.shot = name;
    this.shotEnds = this.time + this.duration(name) - 0.22;
    this.fading = Math.max(this.fading, fade);
  }

  blink() { if (this.blinkT < 0) this.blinkT = 0; }

  /** gaze set at once (tests) */
  snapGaze(x: number, y: number) { this.gaze.x = this.gazeGoal.x = x; this.gaze.y = this.gazeGoal.y = y; }

  /** gaze toward a world point (eyes turn up to ±26°, ±18°) */
  lookAt(p: THREE.Vector3 | null) {
    if (!p) { this.gazeGoal.x = this.gazeGoal.y = 0; return; }
    const e = this.bone("eye.L").getWorldPosition(new THREE.Vector3()).add(this.bone("eye.R").getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    const d = p.clone().sub(e);
    const yaw = Math.atan2(d.x, Math.max(0.2, d.z)) - this.root.rotation.y;
    const pitch = Math.atan2(d.y, Math.max(0.2, Math.hypot(d.x, d.z)));
    this.gazeGoal.x = clamp(yaw, -0.45, 0.45);
    this.gazeGoal.y = clamp(pitch, -0.32, 0.32);
  }

  /** advance by dt seconds; true while anything still moves */
  update(dt: number): boolean {
    this.time += dt;
    // a finished one-shot hands back to the loop underneath
    if (this.shot && this.time >= this.shotEnds) {
      const from = this.action(this.shot), to = this.action(this.loop);
      to.reset().setEffectiveWeight(1).play();
      from.crossFadeTo(to, 0.25, false);
      this.shot = null;
      this.fading = Math.max(this.fading, 0.25);
    }
    this.fading = Math.max(0, this.fading - dt);
    for (const b of this.base) { b.bone.quaternion.copy(b.q); b.bone.scale.copy(b.s); }
    this.mixer.update(dt);
    for (const b of this.base) { b.q.copy(b.bone.quaternion); b.s.copy(b.bone.scale); }

    // scuttle: the walk clip steps in place, the crab slides along x
    const walking = this.loop === "walk" && !this.shot;
    if (walking) {
      const step = this.speed * dt;
      this.x = Math.abs(this.xGoal - this.x) <= step ? this.xGoal : this.x + Math.sign(this.xGoal - this.x) * step;
    }
    this.root.position.x = this.x;
    this.yaw = Math.abs(this.yaw - this.yawGoal) < 0.002 ? this.yawGoal : damp(this.yaw, this.yawGoal, 5, dt);
    this.root.rotation.y = this.yaw;

    // gaze: the eyes turn, the body leans after them
    this.gaze.x = damp(this.gaze.x, this.gazeGoal.x, 9, dt);
    this.gaze.y = damp(this.gaze.y, this.gazeGoal.y, 9, dt);
    const q = new THREE.Quaternion(), q2 = new THREE.Quaternion();
    for (const { bone, axes } of this.eyes) {
      q.setFromAxisAngle(axes.up, this.gaze.x * 0.9);
      q2.setFromAxisAngle(axes.right, -this.gaze.y * 0.9);
      bone.quaternion.multiply(q).multiply(q2);
    }
    this.bob = damp(this.bob, this.lean, 4, dt);
    const b = this.body;
    q.setFromAxisAngle(b.axes.up, this.gaze.x * 0.28 * this.bob);
    q2.setFromAxisAngle(b.axes.right, -this.gaze.y * 0.16 * this.bob);
    b.bone.quaternion.multiply(q).multiply(q2);

    // blink: 0.22 s, shut at the middle
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      const u = this.blinkT / 0.22;
      const k = u >= 1 ? 1 : 1 - 0.9 * Math.sin(Math.PI * u);
      for (const { bone, axes } of this.eyes) bone.scale.setComponent(axes.upIndex, bone.scale.getComponent(axes.upIndex) * k);
      if (u >= 1) this.blinkT = -1;
    }

    const gazeMoving = Math.abs(this.gaze.x - this.gazeGoal.x) + Math.abs(this.gaze.y - this.gazeGoal.y) > 0.0008;
    const still = this.loop === "rest" && !this.shot && this.fading === 0 && this.blinkT < 0 && !gazeMoving
      && this.yaw === this.yawGoal && Math.abs(this.bob - this.lean) < 0.002;
    return !still;
  }

  /** the hit proxy's vertices, posed, in world space (CPU skinning; ~2k vertices) */
  private hitPos: Float32Array | null = null;
  hitPositions(): Float32Array {
    const m = this.hit, g = m.geometry;
    const pos = g.getAttribute("position"), si = g.getAttribute("skinIndex"), sw = g.getAttribute("skinWeight");
    const n = pos.count;
    const out = this.hitPos ??= new Float32Array(n * 3);
    m.updateMatrixWorld(true);
    const sk = m.skeleton;
    const mats = sk.bones.map((bone, i) => new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, sk.boneInverses[i]).multiply(m.bindMatrix).elements);
    for (let i = 0; i < n; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      let ox = 0, oy = 0, oz = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k);
        if (w === 0) continue;
        const e = mats[si.getComponent(i, k)];
        ox += w * (e[0] * x + e[4] * y + e[8] * z + e[12]);
        oy += w * (e[1] * x + e[5] * y + e[9] * z + e[13]);
        oz += w * (e[2] * x + e[6] * y + e[10] * z + e[14]);
      }
      out[i * 3] = ox; out[i * 3 + 1] = oy; out[i * 3 + 2] = oz;
    }
    return out;
  }

  /** world position of a bone (tests, picking the claws) */
  where(name: string): THREE.Vector3 { return this.bone(name).getWorldPosition(new THREE.Vector3()); }
}
