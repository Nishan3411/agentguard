import * as THREE from "three";

export const HITS = 6;
/** The dual of a finely divided icosahedron: hexagons, and twelve pentagons no one notices. */
function tiles(detail: number) {
  const ico = new THREE.IcosahedronGeometry(1, detail), p = ico.getAttribute("position"), at = new Map<string, { v: THREE.Vector3; faces: THREE.Vector3[] }>();
  const key = (v: THREE.Vector3) => `${Math.round(v.x * 5e3)},${Math.round(v.y * 5e3)},${Math.round(v.z * 5e3)}`;
  for (let i = 0; i < p.count; i += 3) {
    const t = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, i + k)), mid = t[0]!.clone().add(t[1]!).add(t[2]!).normalize();
    for (const v of t) { const k = key(v), e = at.get(k) ?? { v: v.clone().normalize(), faces: [] }; e.faces.push(mid); at.set(k, e); }
  }
  ico.dispose();
  return [...at.values()].map(({ v, faces }) => {
    const x = new THREE.Vector3(0, 1, 0).cross(v); if (x.lengthSq() < 0.01) x.set(1, 0, 0).cross(v); x.normalize(); const y = v.clone().cross(x);
    return { v, ring: faces.sort((a, b) => Math.atan2(a.dot(y), a.dot(x)) - Math.atan2(b.dot(y), b.dot(x))) };
  });
}

const VERTEX = /* glsl */ `
attribute vec3 aMid; attribute float aEdge; attribute float aSeed;
uniform float uClosed, uTime; uniform vec4 uHit[${HITS}]; uniform vec2 uKind[${HITS}];
varying float vEdge, vRim, vShine, vShow, vSeed; varying vec3 vTint; varying float vGlow;
void main() {
  // Tiles arrive from outside in an order of their own.
  float here = smoothstep(aSeed * .55, aSeed * .55 + .45, uClosed);
  float open = 0., push = 0., glow = 0.; vec3 tint = vec3(0.);
  for (int i = 0; i < ${HITS}; i++) {
    float d = acos(clamp(dot(aMid, uHit[i].xyz), -1., 1.)), k = uHit[i].w; if (k <= 0.) continue;
    float near = 1. - smoothstep(.1, .34, d), ring = exp(-pow((d - uKind[i].y) * 9., 2.)) * k;
    vec3 c = uKind[i].x < .5 ? vec3(.255,.84,.64) : uKind[i].x < 1.5 ? vec3(1.,.38,.48) : vec3(.79,.70,1.);
    if (uKind[i].x < .5) open = max(open, near * k); else push += near * k * (uKind[i].x < 1.5 ? -.05 : .1);
    float g = max(near * k, ring * .55); tint += c * g; glow += g;
  }
  vec3 corner = position - aMid;
  float size = mix(.93, .16, open) * here;
  float lift = 1. + push + open * .16 + (1. - here) * (1.2 + aSeed * 2.6) + sin(uTime * .7 + aSeed * 40.) * .0035;
  vec3 at = (aMid + corner * size) * lift;
  vec4 view = modelViewMatrix * vec4(at, 1.);
  vec3 n = normalize(normalMatrix * aMid), v = normalize(-view.xyz);
  float f = abs(dot(n, v));
  vRim = pow(1. - f, 2.6);
  vec3 r = reflect(-v, n * sign(dot(n, v)));
  vShine = pow(max(dot(r, normalize(vec3(-.45, .7, .55))), 0.), 38.) + .4 * pow(max(dot(r, normalize(vec3(.8, .15, .4))), 0.), 60.);
  vEdge = aEdge; vShow = here; vSeed = aSeed; vTint = tint / max(glow, 1.); vGlow = min(glow, 1.4);
  gl_Position = projectionMatrix * view;
}`;
const FRAGMENT = /* glsl */ `
uniform float uFace, uFade;
varying float vEdge, vRim, vShine, vShow, vSeed, vGlow; varying vec3 vTint;
void main() {
  float w = fwidth(vEdge), line = smoothstep(1. - .045 - w * 1.4, 1. - .045, vEdge);
  vec3 base = mix(vec3(.40, .34, .96), vec3(.85, .80, 1.), vRim);
  float a = .022 + vRim * .2 + line * (.13 + vRim * .5) + vShine * (.3 + line * .5) + vSeed * vSeed * .03;
  vec3 c = base + vShine * vec3(.5);
  c = mix(c, vTint * 1.15, clamp(vGlow, 0., 1.)); a += vGlow * (.2 + line * .6);
  gl_FragColor = vec4(c, clamp(a, 0., 1.) * vShow * uFace * uFade);
}`;

export interface Shell { root: THREE.Group; closed(x: number): void; hit(i: number, dir: THREE.Vector3, strength: number, kind: 0 | 1 | 2, ring: number): void; time(t: number): void; fade(x: number): void }
/** A closed shell of thin tiles around the origin. A tile opens, hardens or holds where something touches it. */
export function shell(keep: <T extends { dispose(): void }>(x: T) => T, radius: number, small: boolean): Shell {
  const list = tiles(small ? 7 : 9), pos: number[] = [], mid: number[] = [], edge: number[] = [], seed: number[] = [];
  let r = 7; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  for (const { v, ring } of list) {
    const s = rnd(), inner = ring.length;
    for (let i = 0; i < inner; i++) for (const [q, e] of [[v, 0], [ring[i]!, 1], [ring[(i + 1) % inner]!, 1]] as const) { pos.push(q.x, q.y, q.z); mid.push(v.x, v.y, v.z); edge.push(e); seed.push(s); }
  }
  const g = keep(new THREE.BufferGeometry());
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("aMid", new THREE.Float32BufferAttribute(mid, 3)); g.setAttribute("aEdge", new THREE.Float32BufferAttribute(edge, 1)); g.setAttribute("aSeed", new THREE.Float32BufferAttribute(seed, 1));
  const shared = { uClosed: { value: 1 }, uTime: { value: 0 }, uFade: { value: 1 }, uHit: { value: Array.from({ length: HITS }, () => new THREE.Vector4(0, 1, 0, 0)) }, uKind: { value: Array.from({ length: HITS }, () => new THREE.Vector2()) } };
  const root = new THREE.Group(); root.scale.setScalar(radius);
  for (const [side, face, order] of [[THREE.BackSide, 0.42, 1], [THREE.FrontSide, 1, 6]] as const) {
    const m = keep(new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { ...shared, uFace: { value: face } }, side, transparent: true, depthWrite: false }));
    const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.renderOrder = order; root.add(mesh);
  }
  return {
    root, closed: (x) => { shared.uClosed.value = x; }, time: (t) => { shared.uTime.value = t; }, fade: (x) => { shared.uFade.value = x; },
    hit(i, d, k, kind, ring) { shared.uHit.value[i]!.set(d.x, d.y, d.z, k); shared.uKind.value[i]!.set(kind, ring); },
  };
}
