// Ferris's stand: a dark anodized gear with an orange rim, under him on the desktop. It is also the
// handle that moves the transparent pet window (drag it), and the rim glows when he reacts.
import * as THREE from "three/webgpu";

export interface GearStand {
  group: THREE.Group;
  hitTarget: THREE.Mesh;
  rimMat: THREE.MeshStandardMaterial;
  baseRimEmissive: number;
}

/** the gear's size (turntable units): its outer radius with the bevel, and its underside (its top
 *  is at y = 0, where Ferris stands) */
export const STAND = { outer: 1.5 + 0.018, bottom: -0.107 - 0.022 };

/** Draw a soft radial ambient shadow texture once on OffscreenCanvas. */
function makeShadowTexture(): THREE.CanvasTexture {
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(128, 128, 12, 128, 128, 120);
  grad.addColorStop(0.0, "rgba(10, 6, 4, 0.56)");
  grad.addColorStop(0.48, "rgba(10, 6, 4, 0.30)");
  grad.addColorStop(0.82, "rgba(10, 6, 4, 0.08)");
  grad.addColorStop(1.0, "rgba(10, 6, 4, 0.0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c as unknown as HTMLCanvasElement);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** The 18-tooth gear, its deck, the glowing rim and a contact shadow. */
export function buildGearStand(): GearStand {
  const group = new THREE.Group();
  group.name = "GearStand";

  // 1. Extruded 18-tooth cogwheel outer body (flat on XZ plane)
  const teeth = 18;
  const rInner = 1.38;
  const rOuter = 1.50;
  const shape = new THREE.Shape();
  const pts = teeth * 4;
  for (let i = 0; i < pts; i++) {
    const a = (i / pts) * Math.PI * 2;
    const phase = i % 4;
    // trapezoidal teeth
    const r = phase === 1 || phase === 2 ? rOuter : rInner;
    const shift = phase === 1 ? -0.015 : phase === 2 ? 0.015 : 0;
    const x = Math.cos(a + shift) * r;
    const y = Math.sin(a + shift) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();

  const gearGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.085,
    bevelEnabled: true,
    bevelThickness: 0.022,
    bevelSize: 0.018,
    bevelSegments: 3,
    curveSegments: 1,
  });
  gearGeo.rotateX(-Math.PI / 2);
  gearGeo.translate(0, -0.107, 0);

  const gearMat = new THREE.MeshStandardMaterial({
    color: 0x22262e,
    metalness: 0.88,
    roughness: 0.34,
  });
  const gearMesh = new THREE.Mesh(gearGeo, gearMat);
  gearMesh.name = "GearPuck";
  group.add(gearMesh);

  // 2. Glossy recessed obsidian deck plate where Ferris stands
  const deckGeo = new THREE.CylinderGeometry(1.25, 1.27, 0.02, 64);
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0x111419,
    metalness: 0.55,
    roughness: 0.22,
  });
  const deck = new THREE.Mesh(deckGeo, deckMat);
  deck.position.y = 0.002;
  group.add(deck);

  // 3. Signature Rust-orange glowing accent ring inlaid around the deck rim
  const baseRimEmissive = 1.35;
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0x1a0802,
    emissive: new THREE.Color(0xff5a1f),
    emissiveIntensity: baseRimEmissive,
    roughness: 0.25,
    metalness: 0.2,
  });
  const rim = new THREE.Mesh(new THREE.TorusGeometry(1.27, 0.016, 10, 96), rimMat);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.014;
  group.add(rim);

  // 4. Soft grounded ambient occlusion contact shadow under Ferris's body and 8 legs
  const shadowMat = new THREE.MeshBasicMaterial({
    map: makeShadowTexture(),
    transparent: true,
    depthWrite: false,
    opacity: 0.78,
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.35, 2.05), shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 0.016, 0.06);
  group.add(shadow);

  return { group, hitTarget: gearMesh, rimMat, baseRimEmissive };
}
