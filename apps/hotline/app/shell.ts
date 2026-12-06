// A shell is the object the room lives in (here: the pink payphone, meshphone.ts). It owns the
// outside, says where the room sits inside it (and how big), and animates its own moving parts.
import * as THREE from "three/webgpu";
import type { RoomOptions } from "./room.ts";

export interface Shell {
  group: THREE.Group;
  /** room space → shell space: p_shell = position + scale · R_y(yaw) · p_room */
  interior: { position: THREE.Vector3; scale: number; yaw?: number };
  room: RoomOptions;
  /** the home camera direction (unit vector from the target toward the camera) */
  viewDir: THREE.Vector3;
  /** the status light's material, if any */
  ledMat: THREE.MeshStandardMaterial | null;
  /** objects that move (their matrices are composed every frame) */
  dynamic: THREE.Object3D[];
  /** hover hints for this shell's own parts */
  hints: Record<string, [string, string]>;
  /** pick name the handset answers to (or null: no handset) */
  hasHandset: boolean;
  poseHandset(lift: number, t: number): void;
  ring(k: number): void;
  /** advance the shell's own animations; true while something moves */
  update(t: number, dt: number): boolean;
  /** a part was clicked (animate it); returns an action for the app, if any */
  press(pick: string): ShellAction | null;
}

/** What a shell part means to the app. */
export type ShellAction =
  | { kind: "dial"; digit: number }
  | { kind: "send" }
  | { kind: "type" }
  | { kind: "hangup" }
  | { kind: "transcript" }
  | { kind: "memory" }
  | { kind: "dnd" };

/** Mark every mesh under `o` as clickable under `name` (unless already named). */
export function pickAll<T extends THREE.Object3D>(o: T, name: string, force = false): T {
  o.traverse((x) => { if (force || !x.userData.pick) x.userData.pick = name; });
  return o;
}
