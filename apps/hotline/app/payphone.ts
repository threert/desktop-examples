// The pink payphone: a generated mesh (Meshy 7.5, see tools/meshy.py) the room lives in. Shell
// space: the mesh is scaled so its length (x) is 30, centred on x/z, its feet on y = 0, front = +z.
import * as THREE from "three/webgpu";
import type { PhoneStyle } from "./meshphone.ts";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const ramp = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

// A pink tabletop payphone. The room fills its lower half, seen through the front panel (where
// the coin box door was); the receiver hangs on the left on its hook; the dial is above.
export function payphone(): PhoneStyle {
  const HX = -9.5; // the receiver hangs left of this plane
  return {
    name: "pink-payphone", scale: 1,
    cuts: [[1, 0, 0, HX]],
    part: (c) => (c.x < HX ? (c.y > 3.4 ? "handset" : "cord") : "body"),
    // the cord hangs from the receiver's foot: its upper turns go with it
    follow: (p) => (p.x < HX + 0.3 ? ramp((p.y - 0.6) / 2.8) : 0),
    // round the front-left corner, deep enough to open the coin-return pocket; the left side
    // opens just in front of the hanging receiver
    window: { min: [-14, 2.4, 2.6], max: [10.2, 17.4, 14], radius: 1.8, rim: 0.5, rimColor: 0xfff1e6, tint: 0xfff1e6 },
    interior: { position: V(1.27, 2.6 - 0.72 * 3, 6.9 - 0.72 * 12.2), scale: 0.72 },
    room: { floor: { x0: -12.6, x1: 12.65, z0: -5.95, z1: 12.2 }, wallHeight: 22, rightHeight: 22, sign: "HOTLINE" },
    viewDir: V(-0.42, 0.3, 1),
    lift: { offset: V(-3.5, 4.5, 6.5), rot: new THREE.Euler(0.25, 0.35, 0.3) },
    roughness: 0.4, clearcoat: 0.55,
    // the generated dial has nine holes printed 1 3 4 5 6 7 7 9 0: digits go by the print (the
    // second 7 dials 8; there is no 2)
    dial: { center: V(0.78, 25.4, 7.3), normal: V(0, 0.225, 1).normalize(), up: V(0, 1, -0.225).normalize(), radius: 4.4, holeR: 0.95, holes: [63, NaN, 89, 115, 144, 169, 199, 226, 255, 284], stop: 314, plate: 5.5, stopFrom: 3.6, stopHalf: 18 },
    status: { position: V(-6.2, 29.6, 6.35), normal: V(0, 0.42, 0.91).normalize() },
  };
}
