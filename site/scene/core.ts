import * as THREE from "three";

const VERTEX = /* glsl */ `
attribute vec3 aSpec; // place on the fibre, offset of its pulse, size
uniform float uTime, uSize, uWild;
varying float vHeat, vDepth;
void main() {
  vec3 p = position;
  float pulse = fract(aSpec.x - uTime * (.22 + uWild * .5) + aSpec.y);
  vHeat = pow(pulse, 14.);
  p += normalize(p) * sin(uTime * 1.1 + length(p) * 3.) * .012 + (fract(sin(dot(p, vec3(12.9, 78.2, 37.7))) * 43758.5) - .5) * uWild * .12;
  vec4 view = modelViewMatrix * vec4(p, 1.);
  vDepth = smoothstep(-1.5, 1.3, dot(normalize(cameraPosition), (modelMatrix * vec4(p, 0.)).xyz));
  gl_PointSize = uSize * aSpec.z * (1. + vHeat * 1.5) / -view.z;
  gl_Position = projectionMatrix * view;
}`;
const FRAGMENT = /* glsl */ `
uniform float uWild; varying float vHeat, vDepth;
void main() {
  float d = length(gl_PointCoord - .5) * 2.; if (d > 1.) discard;
  float a = pow(1. - d, 1.6);
  vec3 c = mix(vec3(.27, .20, .82), vec3(.72, .64, 1.), vDepth);
  c = mix(c, vec3(1., .97, 1.), clamp(vHeat * 1.3, 0., 1.));
  c = mix(c, c * vec3(1.25, .82, .92), uWild);
  gl_FragColor = vec4(c, a * (.13 + vDepth * .5 + vHeat * .8));
}`;

/** Nerve cells joined by fibres, drawn as points, with signals running along the fibres. */
export function core(keep: <T extends { dispose(): void }>(x: T) => T, count: number) {
  let r = 99; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647, ball = () => { const v = new THREE.Vector3(); do v.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1); while (v.lengthSq() > 1 || v.lengthSq() < 0.02); return v; };
  const cells: THREE.Vector3[] = [];
  while (cells.length < 120) {
    const v = ball(), l = v.length(); v.multiplyScalar((0.35 + 0.65 * Math.sqrt(l)) / l * 1.12); v.x *= 1.08; v.y *= 0.9;
    if (cells.every((c) => c.distanceTo(v) > 0.2)) cells.push(v);
  }
  const fibres = cells.flatMap((c, i) => cells.map((d, j) => ({ j, l: c.distanceTo(d) })).filter((x) => x.j > i).sort((a, b) => a.l - b.l).slice(0, 3).map((x) => {
    const d = cells[x.j]!, m = c.clone().add(d).multiplyScalar(0.5).add(ball().multiplyScalar(0.16));
    return { curve: new THREE.QuadraticBezierCurve3(c, m, d), l: x.l, off: rnd() };
  }));
  const total = fibres.reduce((n, f) => n + f.l, 0), pos: number[] = [], spec: number[] = [], v = new THREE.Vector3();
  for (const f of fibres) {
    const n = Math.round((f.l / total) * count * 0.74);
    for (let i = 0; i < n; i++) { const u = rnd(), loose = 0.012 + 0.03 * rnd() * rnd(); f.curve.getPoint(u, v).add(ball().multiplyScalar(loose)); pos.push(v.x, v.y, v.z); spec.push(u, f.off, 0.55 + rnd() * 0.5); }
  }
  for (const c of cells) {
    const n = Math.round((count * 0.26) / cells.length), size = 0.03 + rnd() * 0.05, off = rnd();
    for (let i = 0; i < n; i++) { v.copy(ball()).normalize().multiplyScalar(size * Math.cbrt(rnd())).add(c); pos.push(v.x, v.y, v.z); spec.push(0.96 + rnd() * 0.04, off, 0.7 + rnd() * 1.3); }
  }
  const g = keep(new THREE.BufferGeometry());
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("aSpec", new THREE.Float32BufferAttribute(spec, 3));
  const m = keep(new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { uTime: { value: 0 }, uSize: { value: 40 }, uWild: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  const points = new THREE.Points(g, m); points.renderOrder = 3; points.frustumCulled = false;
  return { points, uniforms: m.uniforms as { uTime: { value: number }; uSize: { value: number }; uWild: { value: number } } };
}
