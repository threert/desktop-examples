// Light shafts: the sunlight crossing the atrium's air, seen as beams. The atrium's air is a box
// drawn from the inside (back faces, additive, after the opaque scene); each of its pixels marches
// the view ray from where it enters the box to that back face, sampling the same "does the sun
// get through the skylight here" test the walls and floor use, so the shafts carry the skylight's
// grid exactly. Forward scattering makes them brighter looking towards the sun. Drawn in the scene
// pass (no depth texture to read, so it keeps MSAA), it costs nothing when the atrium is out of view.
import * as THREE from "three/webgpu";
import { Fn, Loop, float, vec2, vec3, cameraPosition, positionWorld, screenCoordinate, fract, dot, max, min, normalize, pow, select } from "three/tsl";
import { S, T, H_ATR } from "./plan.ts";
import { sunVisibility, uSun, LIGHT } from "./light.ts";

type N = any;

const STEPS = 16;
const DENSITY = 0.0085;
/** inset from the walls: in front of the pictures, so the air is drawn over them too */
const INSET = 0.12;

export function shaftVolume(): THREE.Mesh {
  const lo = S + T / 2 + INSET, hi = 3 * S - T / 2 - INSET, top = H_ATR - 0.05, bottom = 0.02;
  const geo = new THREE.BoxGeometry(hi - lo, top - bottom, hi - lo);
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  mat.colorNode = Fn(() => {
    const end = positionWorld;
    const ro = cameraPosition;
    const d = end.sub(ro);
    const t1 = d.length();
    const rd = d.div(t1);
    // where the ray enters the box (0 if the eye is inside): slab test
    const inv = vec3(1).div(rd);
    const ta = vec3(lo, bottom, lo).sub(ro).mul(inv), tb = vec3(hi, top, hi).sub(ro).mul(inv);
    const tmin = min(ta, tb);
    const t0 = max(max(max(tmin.x, tmin.y), tmin.z), float(0));
    const len = max(t1.sub(t0), float(0));
    const stepLen = len.div(STEPS);
    // interleaved gradient noise: a different start per pixel hides the steps
    const jitter = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
    const acc = float(0).toVar();
    Loop(STEPS, ({ i }: { i: N }) => {
      const p = ro.add(rd.mul(t0.add(float(i).add(jitter).mul(stepLen))));
      // the air is a little dustier low down
      const dens = float(1.25).sub(p.y.div(H_ATR).mul(0.6));
      acc.addAssign(sunVisibility(p).mul(dens));
    });
    const cosT = dot(rd, uSun);
    // Henyey-Greenstein, g = 0.55 (forward), plus an even share
    const g = 0.55;
    const phase = float((1 - g * g) * 0.5).div(pow(float(1 + g * g).sub(cosT.mul(2 * g)), 1.5)).add(0.08);
    return vec3(LIGHT.sun.r, LIGHT.sun.g, LIGHT.sun.b).mul(acc.mul(stepLen).mul(DENSITY).mul(phase));
  })();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set((lo + hi) / 2, (top + bottom) / 2, (lo + hi) / 2);
  mesh.renderOrder = 10;
  mesh.frustumCulled = false;
  mesh.name = "shafts";
  // layer 1: the main camera sees it, the floor's reflection camera (layer 0 only) does not
  mesh.layers.set(1);
  void select; void normalize;
  return mesh;
}
