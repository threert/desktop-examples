// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
export const EYE = { open: 0, happy: 1, sleep: 2, spiral: 3, squeeze: 4 } as const;

export interface Pose {
  x: number; z: number;
  hop: number;
  yaw: number;
  sq: number;
  pitch: number;
  roll: number;
  hornL: number; hornR: number;
  armL: number; armR: number;
  swingL: number; swingR: number;
  footL: [number, number, number];
  footR: [number, number, number];
  tail: number;
  tailLift: number;
  eyeOpen: number;
  eyeMode: number;
  eyeSize: number;
  lid: number;
  gazeX: number; gazeY: number;
  spin: number;
  mouthOpen: number;
  mouthCurve: number;
  mouthWide: number;
  tongue: number;
  blush: number;
  scale: number;
}

interface Heart { on: boolean; x: number; y: number; z: number; size: number; age: number }

export interface Props {
  berry: { on: boolean; x: number; y: number; z: number; sq: number; bites: number; scale: number; biteYaw: number };
  ball: { on: boolean; x: number; y: number; z: number; r: number; rot: number[] };
  hearts: Heart[];
  bubble: number;
  bubblePop: number;
  dizzy: number;
  egg: number;
  burst: { age: number; x: number; y: number; z: number };
  shell: { on: boolean; s: number; cap: ShellPiece; cup: ShellPiece };
}

export interface ShellPiece { x: number; y: number; z: number; rx: number; rz: number; px: number; py: number }

export function neutralPose(): Pose {
  return {
    x: 0, z: 0, hop: 0, yaw: 0.35, sq: 1, pitch: 0, roll: 0,
    hornL: 0.45, hornR: 0.45, armL: 0, armR: 0, swingL: 0, swingR: 0,
    footL: [0, 0, 0], footR: [0, 0, 0], tail: 0, tailLift: 0,
    eyeOpen: 1, eyeMode: EYE.open, eyeSize: 1, lid: 0, gazeX: 0, gazeY: 0, spin: 0,
    mouthOpen: 0, mouthCurve: 0.2, mouthWide: 1, tongue: 0, blush: 0, scale: 1,
  };
}

export function neutralProps(): Props {
  return {
    berry: { on: false, x: 0, y: 0, z: 0, sq: 1, bites: 0, scale: 1, biteYaw: 0 },
    ball: { on: false, x: 0, y: 0, z: 0, r: 0.1, rot: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    hearts: [0, 1, 2].map(() => ({ on: false, x: 0, y: 0, z: 0, size: 0, age: 0 })),
    bubble: 0, bubblePop: 0, dizzy: 0, egg: 0,
    burst: { age: -1, x: 0, y: 0, z: 0 },
    shell: {
      on: false, s: 1,
      cap: { x: 0, y: 0, z: 0, rx: 0, rz: 0, px: 0, py: 0 },
      cup: { x: 0, y: 0, z: 0, rx: 0, rz: 0, px: 0, py: 0 },
    },
  };
}
