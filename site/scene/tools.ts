import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

/** In the order they stand around the core. Azimuth and elevation in degrees. */
export const TOOLS: { name: string; az: number; el: number }[] = [
  { name: "files.read", az: 40, el: 10 }, { name: "shell.exec", az: 100, el: -6 }, { name: "email.send", az: 160, el: 12 },
  { name: "web.fetch", az: 220, el: -10 }, { name: "payments.create", az: 280, el: 8 }, { name: "files.delete", az: 340, el: -12 },
];
export const RADIUS = 4.7;
const D = Math.PI / 180;
export const place = (az: number, el: number, r: number, out = new THREE.Vector3()) => out.set(Math.sin(az * D) * Math.cos(el * D), Math.sin(el * D), Math.cos(az * D) * Math.cos(el * D)).multiplyScalar(r);

/** Outlines in a 2 x 2 square, cut from one plate each. */
function shapes(): THREE.Shape[][] {
  const poly = (...p: [number, number][]) => new THREE.Shape(p.map(([x, y]) => new THREE.Vector2(x, y)));
  const bar = (x: number, y: number, w: number, h: number) => poly([x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]);
  const frame = (w: number, h: number, t: number) => { const o = bar(0, 0, w, h); o.holes.push(new THREE.Path(bar(0, 0, w - t * 2, h - t * 2).getPoints())); return o; };
  const globe = new THREE.Shape().absarc(0, 0, 0.62, 0, Math.PI * 2); globe.holes.push(new THREE.Path().absarc(0, 0, 0.51, 0, Math.PI * 2));
  const lens = new THREE.Shape().absellipse(0, 0, 0.32, 0.62, 0, Math.PI * 2); lens.holes.push(new THREE.Path().absellipse(0, 0, 0.22, 0.58, 0, Math.PI * 2));
  return [
    [poly([-0.62, -0.46], [0.62, -0.46], [0.62, 0.32], [0.02, 0.32], [-0.14, 0.5], [-0.62, 0.5])],
    [poly([-0.6, 0.44], [-0.44, 0.52], [0.02, 0.06], [0.02, -0.06], [-0.44, -0.52], [-0.6, -0.44], [-0.2, 0]), bar(0.36, -0.44, 0.56, 0.13)],
    [poly([-0.68, -0.46], [0.68, -0.46], [0.68, 0.3], [0, -0.14], [-0.68, 0.3]), poly([-0.68, 0.46], [0.68, 0.46], [0.68, 0.42], [0, -0.02], [-0.68, 0.42])],
    [globe, lens, bar(0, 0, 1.1, 0.1)],
    [frame(1.36, 0.92, 0.1), bar(0, 0.16, 1.3, 0.2), bar(-0.34, -0.22, 0.36, 0.1)],
    [bar(0, 0.42, 1.0, 0.12), bar(0, 0.55, 0.34, 0.12), poly([-0.4, 0.27], [0.4, 0.27], [0.32, -0.6], [-0.32, -0.6])],
  ];
}

export function tools(keep: <T extends { dispose(): void }>(x: T) => T) {
  const slab = keep(new RoundedBoxGeometry(1.18, 1.18, 0.2, 5, 0.075)), body = keep(new THREE.MeshPhysicalMaterial({ color: 0x34324f, metalness: 0.55, roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.25 }));
  const rimGeo = keep(new RoundedBoxGeometry(1.225, 1.225, 0.1, 5, 0.05));
  return TOOLS.map((t, i) => {
    const root = new THREE.Group(), front = new THREE.Mesh(slab, body);
    const rim = keep(new THREE.MeshStandardMaterial({ color: 0x37334f, metalness: 0.9, roughness: 0.3, emissive: 0x000000 })), face = keep(new THREE.MeshStandardMaterial({ color: 0xd8cdff, metalness: 0.35, roughness: 0.38, emissive: 0xd8cdff, emissiveIntensity: 0.12 }));
    const glyph = new THREE.Mesh(keep(new THREE.ExtrudeGeometry(shapes()[i]!, { depth: 0.09, bevelEnabled: true, bevelSize: 0.018, bevelThickness: 0.018, bevelSegments: 2, curveSegments: 28 })), face);
    glyph.scale.setScalar(0.56); glyph.position.z = 0.1; root.add(front, new THREE.Mesh(rimGeo, rim), glyph);
    place(t.az, t.el, RADIUS, root.position);
    return { root, rim, face };
  });
}
