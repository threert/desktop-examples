// The atrium's centrepiece: a pierced form in polished bronze on a stone plinth. It is lit only by
// the museum itself: once the building is up, a cube render from where it stands (the sunlit
// floor, the sky through the skylight, the walls and pictures) is prefiltered into an environment
// map (PMREM) that its physically based material reads.
import * as THREE from "three/webgpu";
import { vec3, positionWorld, normalWorld } from "three/tsl";
import { S } from "./plan.ts";
import { irradiance } from "./light.ts";

export interface Sculpture {
  group: THREE.Group;
  /** obstacles for walking: [x0, z0, x1, z1] */
  box: number[];
  /** capture the surroundings into its environment (call once the scene is drawn) */
  capture(renderer: THREE.WebGPURenderer, scene: THREE.Scene): void;
}

export function buildSculpture(): Sculpture {
  const c = 2 * S;
  const group = new THREE.Group();
  group.name = "sculpture";

  // the plinth: honed limestone, a little darker than the floor, lit like the building (sun included)
  const plinthH = 0.42, plinthW = 1.7;
  const stone = new THREE.MeshBasicNodeMaterial();
  const { e, ao } = irradiance(positionWorld, normalWorld);
  stone.colorNode = vec3(0.42, 0.39, 0.35).mul(e).mul(ao);
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(plinthW, plinthH, plinthW), stone);
  plinth.position.set(c, plinthH / 2, c);

  // the form: a tall, slender ellipse of bronze standing on its end, turned to the light; its band
  // is fuller at the sides than at the top and foot, like a lens seen edge on
  const bronze = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color("#b5824e"), metalness: 1, roughness: 0.2, clearcoat: 0.5, clearcoatRoughness: 0.1,
  });
  const ringGeo = new THREE.TorusGeometry(0.78, 0.15, 64, 220);
  const pos = ringGeo.getAttribute("position") as THREE.BufferAttribute;
  for (let k = 0; k < pos.count; k++) {
    const x = pos.getX(k), y = pos.getY(k), z = pos.getZ(k);
    // where on the ring this vertex sits, and how far it is from the band's centre line
    const a = Math.atan2(y, x);
    const cx = Math.cos(a) * 0.78, cy = Math.sin(a) * 0.78;
    const swell = 0.75 + 0.55 * Math.abs(Math.cos(a));
    pos.setXYZ(k, (cx + (x - cx) * swell) * 0.68, cy * 1.08 + (y - cy) * swell, z * swell * 0.8);
  }
  ringGeo.computeVertexNormals();
  const ring = new THREE.Mesh(ringGeo, bronze);
  ring.position.set(c, plinthH + 0.06 + 0.78 * 1.08 + 0.15 * 0.75, c);
  ring.rotation.y = Math.PI * 0.2;
  // a low foot where it meets the plinth
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, 0.08, 40), bronze);
  foot.position.set(c, plinthH + 0.04, c);

  // a soft contact shadow on the floor round the plinth
  const shadowMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: 0x000000 });
  const sCanvas = new OffscreenCanvas(128, 128);
  const g = sCanvas.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 20, 64, 64, 64);
  grad.addColorStop(0, "rgba(0,0,0,0.45)"); grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  const sTex = new THREE.CanvasTexture(sCanvas as unknown as HTMLCanvasElement);
  shadowMat.map = sTex;
  shadowMat.alphaMap = sTex;
  shadowMat.opacity = 1;
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(plinthW * 1.7, plinthW * 1.7), shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(c, 0.004, c);
  shadow.renderOrder = 1;

  group.add(plinth, ring, foot, shadow);
  for (const o of group.children) { o.updateMatrix(); o.matrixAutoUpdate = false; }

  let pmrem: THREE.PMREMGenerator | null = null;
  return {
    group,
    box: [c - plinthW / 2, c - plinthW / 2, c + plinthW / 2, c + plinthW / 2],
    capture(renderer, scene) {
      // hide itself, render the museum around this point, prefilter it
      group.visible = false;
      pmrem ??= new THREE.PMREMGenerator(renderer);
      const rt = pmrem.fromScene(scene, 0.015, 0.1, 80, { size: 256, position: new THREE.Vector3(c, 1.3, c) } as any);
      group.visible = true;
      bronze.envMap = rt.texture; bronze.envMapIntensity = 1.0; bronze.needsUpdate = true;
    },
  };
}
