import * as THREE from "three";
import { core } from "./core";
import { shell } from "./shell";
import { place, RADIUS, TOOLS, tools } from "./tools";

export type Answer = "approve" | "reject" | null;
export interface Mark { x: number; y: number; show: number }
export interface Scene { set(s: number, now?: boolean): void; answer(a: Answer): void; pointer(x: number, y: number): void; resize(): void; run(on: boolean): void; dispose(): void }
interface Options { still: boolean; small: boolean; onReady(): void; onFrame(tools: Mark[], request: Mark): void }

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const SHELL = 2.15, D = Math.PI / 180;
const at = (list: number[], s: number) => { const i = clamp(Math.floor(s), 0, list.length - 2), t = smoothstep(s - i, 0.1, 0.9); return lerp(list[i]!, list[i + 1]!, t); };
const between = (s: number, a: number, b: number, c = 99, d = 100) => smoothstep(s, a, b) * (1 - smoothstep(s, c, d));

//                 hero  wild  tools ask   close pass  stop  wait  end
const AZIMUTH =   [10,   2,    20,   4,    2,    3,    63,   122,  130];
const ELEVATION = [5,    10,   20,   7,    13,   9,    7,    11,   9];
const DISTANCE =  [18.5, 18.5, 20.5, 13.5, 16.5, 14.2, 14.2, 14.2, 20];
const UPRIGHT =   [35,   40,   44,   25,   27,   29,   29,   29,   40];
const COLOURS = [0x41d6a3, 0xff617a, 0xc9b4ff].map((c) => new THREE.Color(c)), PALE = new THREE.Color(0xefeaff), DARK = new THREE.Color(0x000000);
const breathe = () => new Promise<void>((ok) => setTimeout(ok));

export async function createScene(canvas: HTMLCanvasElement, o: Options): Promise<Scene> {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.NeutralToneMapping;
  const junk: { dispose(): void }[] = [renderer], keep = <T extends { dispose(): void }>(x: T): T => { junk.push(x); return x; };
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, 0.5, 90);

  // Long violet and white lamps in a dark room give the metal its edges.
  const room = new THREE.Scene(), box = new THREE.BoxGeometry(), lamps: THREE.Material[] = [], lamp = (c: number, k: number, p: [number, number, number], q: [number, number, number]) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide }), b = new THREE.Mesh(box, m); lamps.push(m); b.position.set(...p); b.scale.set(...q); room.add(b);
  };
  lamp(0x0c0b16, 1, [0, 0, 0], [40, 40, 40]); lamp(0xffffff, 14, [-6, 15, 6], [12, 0.2, 5]); lamp(0xb9a8ff, 9, [16, 3, 4], [0.2, 14, 4]); lamp(0x6757f5, 11, [-16, -2, -4], [0.2, 12, 7]); lamp(0xffffff, 5, [3, 2, 18], [2, 14, 0.2]); lamp(0x7a63ff, 5, [0, -15, 0], [16, 0.2, 10]);
  const pm = new THREE.PMREMGenerator(renderer), env = keep(pm.fromScene(room, 0.03)); scene.environment = env.texture; pm.dispose(); box.dispose(); lamps.forEach((m) => m.dispose());
  await breathe();

  const brain = core(keep, o.small ? 9000 : 19000); scene.add(brain.points); await breathe();
  const field = shell(keep, SHELL, o.small); scene.add(field.root); await breathe();
  const kit = tools(keep); kit.forEach((k) => scene.add(k.root)); await breathe();

  const soft = document.createElement("canvas"); soft.width = soft.height = 128; const c2 = soft.getContext("2d")!, gr = c2.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.22, "rgba(255,255,255,.36)"); gr.addColorStop(0.55, "rgba(255,255,255,.07)"); gr.addColorStop(1, "rgba(255,255,255,0)"); c2.fillStyle = gr; c2.fillRect(0, 0, 128, 128);
  const map = keep(new THREE.CanvasTexture(soft)), glow = (color: number, size: number, opacity: number) => { const m = keep(new THREE.SpriteMaterial({ map, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending })), s = new THREE.Sprite(m); s.scale.setScalar(size); scene.add(s); return s; };
  const heart = glow(0x5a45e8, 5.4, 0.5); heart.renderOrder = 2;

  // A request flies from the core to its tool. `edge` is where it meets the shell.
  const paths = TOOLS.map((t) => {
    const to = place(t.az, t.el, RADIUS - 0.45), from = place(t.az - 16, t.el * 0.4, 0.75), mid = place(t.az - 5, t.el * 0.9 + 9, 2.3), curve = new THREE.QuadraticBezierCurve3(from, mid, to), p = new THREE.Vector3();
    let edge = 0; while (edge < 1 && curve.getPoint(edge, p).length() < SHELL) edge += 0.002;
    return { curve, edge, gate: curve.getPoint(edge).normalize() };
  });
  const seed = keep(new THREE.CapsuleGeometry(0.05, 0.13, 6, 16)), up = new THREE.Vector3(0, 1, 0), tangent = new THREE.Vector3();
  const TAIL = 14, flights = Array.from({ length: 9 }, () => {
    const m = keep(new THREE.MeshBasicMaterial({ color: PALE.clone() })), head = new THREE.Mesh(seed, m), halo = glow(0xffffff, 0.8, 0.8); halo.renderOrder = 7; head.renderOrder = 7; scene.add(head);
    const g = keep(new THREE.BufferGeometry()); g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(TAIL * 3), 3)); g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(TAIL * 3), 3));
    const tail = new THREE.Line(g, tailMat()); tail.frustumCulled = false; tail.renderOrder = 7; scene.add(tail);
    return { head, halo, tail, m };
  });
  function tailMat() { return keep(new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); }
  const v = new THREE.Vector3(), tint = new THREE.Color();
  const key = new THREE.DirectionalLight(0xcfc4ff, 1.5); scene.add(key, key.target);
  const lit = TOOLS.map(() => ({ k: 0, c: new THREE.Color() }));
  /** One request at u on its way to a tool, with its mark on the shell. */
  const fly = (i: number, tool: number, u: number, size: number, colour: THREE.Color, hit = 0, kind: 0 | 1 | 2 = 0, ring = 9) => {
    const f = flights[i]!, p = paths[tool]!, on = size > 0.01; f.head.visible = f.halo.visible = f.tail.visible = on || !ready;
    if (i < 6) field.hit(i, p.gate, hit, kind, ring);
    if (!on && ready) return;
    p.curve.getPoint(clamp(u, 0, 1), f.head.position); p.curve.getTangent(clamp(u, 0, 1), tangent); f.head.quaternion.setFromUnitVectors(up, tangent.normalize()); f.head.scale.setScalar(Math.max(size, 0.001));
    f.m.color.copy(colour).lerp(PALE, 0.45); f.halo.position.copy(f.head.position); f.halo.scale.setScalar(0.85 * size); (f.halo.material as THREE.SpriteMaterial).color.copy(colour);
    const a = f.tail.geometry.getAttribute("position") as THREE.BufferAttribute, b = f.tail.geometry.getAttribute("color") as THREE.BufferAttribute;
    for (let k = 0; k < TAIL; k++) { p.curve.getPoint(clamp(u - k * 0.017, 0, 1), v); a.setXYZ(k, v.x, v.y, v.z); const e = (1 - k / TAIL) ** 2 * size; b.setXYZ(k, colour.r * e, colour.g * e, colour.b * e); }
    a.needsUpdate = b.needsUpdate = true;
    if (u > 0.9) { const q = lit[tool]!; q.k = Math.max(q.k, smoothstep(u, 0.9, 1)); q.c.copy(colour); }
  };
  // Without a shell everything runs everywhere at once.
  const STREAM = o.small ? 600 : 1500, wild = keep(new THREE.BufferGeometry()), wp = new Float32Array(STREAM * 3), wi = Array.from({ length: STREAM }, (_, i) => ({ t: i % 6, off: (i * 0.618) % 1, speed: 0.35 + ((i * 7) % 10) / 14, a: ((i * 13) % 17) / 17 - 0.5, b: ((i * 5) % 11) / 11 - 0.5 }));
  wild.setAttribute("position", new THREE.BufferAttribute(wp, 3));
  const wildMat = keep(new THREE.PointsMaterial({ map, size: 0.3, color: 0xff5f86, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })), storm = new THREE.Points(wild, wildMat); storm.frustumCulled = false; scene.add(storm);
  const dust = keep(new THREE.BufferGeometry()); { const n = o.small ? 160 : 420, q = new Float32Array(n * 3); let r = 5; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647; for (let i = 0; i < n; i++) { v.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize().multiplyScalar(6 + rnd() * 16); q.set([v.x, v.y * 0.6, v.z], i * 3); } dust.setAttribute("position", new THREE.BufferAttribute(q, 3)); }
  const motes = new THREE.Points(dust, keep(new THREE.PointsMaterial({ map, size: 0.09, color: 0x8d7dff, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }))); scene.add(motes);

  const mouse = new THREE.Vector2(), eased = new THREE.Vector2(), look = new THREE.Vector3();
  let goal = 0, s = 0, raf = 0, on = false, dead = false, last = 0, w = 1, h = 1, ratio = 1, slow = 0, seen = 0, ready = false, t = 0;
  let said: Answer = null, since = 0;
  const label: Mark = { x: 0, y: 0, show: 0 };

  const idle: [tool: number, kind: 0 | 1 | 2, period: number, off: number][] = [[0, 0, 5.2, 0.1], [2, 2, 9.5, 0.35], [1, 1, 6.4, 0.6], [3, 0, 6.1, 0.8], [5, 1, 8.3, 0.05], [4, 2, 11, 0.62]];
  const pose = () => {
    const open = between(s, 0.25, 0.85, 3.2, 3.95), rage = between(s, 0.35, 0.95, 1.7, 2.4), free = Math.max(1 - smoothstep(s, 0.05, 0.4), smoothstep(s, 7.65, 8));
    field.closed(1 - open); field.time(t); field.fade(1); field.root.rotation.y = 0;
    brain.uniforms.uTime.value = t; brain.uniforms.uWild.value = rage; brain.points.rotation.y = t * 0.06 + s * 0.2; brain.points.rotation.z = 0.12;
    (heart.material as THREE.SpriteMaterial).opacity = 0.42 + 0.05 * Math.sin(t * 1.3) + rage * 0.12;
    wildMat.opacity = rage; storm.visible = rage > 0.01 || !ready;
    if (storm.visible) { for (let i = 0; i < STREAM; i++) { const q = wi[i]!, u = (q.off + t * q.speed) % 1; paths[q.t]!.curve.getPoint(u, v); const k = Math.sin(u * Math.PI) * 1.1; wp[i * 3] = v.x + q.a * k; wp[i * 3 + 1] = v.y + q.b * k; wp[i * 3 + 2] = v.z + (q.a - q.b) * k * 0.7; } wild.getAttribute("position").needsUpdate = true; }
    lit.forEach((q) => { q.k = 0; });

    // Which request the text is about: read (3 to 5), shell (6), mail (7).
    const lead = s < 5.5 ? 0 : s < 6.5 ? 1 : 2; label.show = 0;
    if (free > 0.02) idle.forEach(([tool, kind, period, off], i) => {
      const x = o.still ? [0.34, 0.5, 0.42, 0.62, 0.41, 0.55][i]! : (t / period + off) % 1, e = paths[tool]!.edge;
      if (kind === 0) { const u = x * 1.25, near = 1 - smoothstep(Math.abs(u - e), 0.04, 0.2); fly(i, tool, u, free * (1 - smoothstep(u, 0.97, 1.08)), COLOURS[0]!, near * free, 0); }
      if (kind === 1) { const u = Math.min(x * 1.1, e - 0.035), since = clamp((x * 1.1 - e) / 0.35, 0, 1); fly(i, tool, u, free * (1 - smoothstep(since, 0.25, 0.75)), COLOURS[1]!, since > 0 ? (1 - since) * free : 0, 1, since * 1.3); }
      if (kind === 2) { const wait = 0.62, u = x < wait ? Math.min(x * 1.5, e - 0.01) : e + (x - wait) * 2.4, held = x * 1.5 > e && x < wait; fly(i, tool, u, free * (1 - smoothstep(u, 0.97, 1.05)), held ? COLOURS[2]! : x < wait ? PALE : COLOURS[0]!, (held ? 0.75 + 0.2 * Math.sin(t * 3) : 1 - smoothstep(Math.abs(u - e), 0.05, 0.2)) * free, held ? 2 : 0); }
    });
    else {
      for (let i = 1; i < 6; i++) if (!(lead === 2 && i < 3)) fly(i, 3, 0, 0, PALE);
      const p = paths[lead]!, bob = o.still ? 0 : Math.sin(t * 1.8) * 0.006; let u = 0, size = 0, hit = 0, kind: 0 | 1 | 2 = 0, ring = 9; tint.copy(PALE);
      if (lead === 0) {
        size = smoothstep(s, 2.45, 2.85) * (1 - smoothstep(s, 5.4, 5.5)); u = lerp(0.02, p.edge * 0.72, smoothstep(s, 2.5, 3)) + bob + smoothstep(s, 4.55, 5) * (p.edge * 0.28 + 0.015) + smoothstep(s, 5.05, 5.42) * (1 - p.edge);
        hit = between(s, 4.65, 4.92, 5.12, 5.4); tint.lerp(COLOURS[0]!, smoothstep(s, 4.8, 4.98)); ring = smoothstep(s, 4.85, 5.4) * 1.6; label.show = between(s, 2.75, 2.95, 5.12, 5.25);
      } else if (lead === 1) {
        size = smoothstep(s, 5.5, 5.62) * (1 - smoothstep(s, 6.22, 6.45)); u = lerp(0.05, p.edge - 0.03, smoothstep(s, 5.52, 5.86)); hit = between(s, 5.8, 5.9, 6.25, 6.48); kind = 1; tint.lerp(COLOURS[1]!, smoothstep(s, 5.78, 5.9)); ring = (o.still ? 0.5 : (t * 0.45) % 1.4); label.show = between(s, 5.62, 5.8, 6.2, 6.35);
      } else {
        const x = said ? (o.still ? 9 : t - since) : 0, go = said === "approve" ? smoothstep(x, 0.15, 1.3) : 0, no = said === "reject" ? smoothstep(x, 0.1, 0.8) : 0;
        size = smoothstep(s, 6.5, 6.62) * (1 - smoothstep(s, 7.38, 7.6)) * (1 - no) * (1 - smoothstep(go, 0.93, 1)); u = lerp(0.05, p.edge - 0.008, smoothstep(s, 6.52, 6.86)) + bob * 0.5 + go * (1 - p.edge);
        hit = between(s, 6.8, 6.92, 7.35, 7.55) * (said === "approve" ? 1 - smoothstep(go, 0.45, 0.8) : said === "reject" ? 1 - smoothstep(x, 0.8, 1.8) : 0.82 + 0.16 * Math.sin(t * 3)); kind = said === "approve" ? 0 : said === "reject" ? 1 : 2; ring = said ? x * 1.1 : 9;
        tint.lerp(COLOURS[kind]!, smoothstep(s, 6.78, 6.9)); label.show = between(s, 6.62, 6.8, 7.3, 7.45) * (said === "approve" ? 1 - smoothstep(go, 0.5, 0.7) : 1 - no);
        const q = between(s, 6.7, 6.95, 7.35, 7.55); fly(1, 3, paths[3]!.edge - 0.01, q * 0.8, COLOURS[2]!, q * 0.5, 2); fly(2, 1, paths[1]!.edge - 0.01, q * 0.8, COLOURS[2]!, q * 0.5, 2);
      }
      fly(0, lead, u, size * 1.35, tint, hit, kind, ring);
    }
    for (let i = 6; i < flights.length; i++) fly(i, 0, 0, 0, PALE);

    const tall = w / h < 0.85, r = (tall ? at(UPRIGHT, s) : at(DISTANCE, s) * (w / h < 1.35 ? 1.2 : 1)), az = at(AZIMUTH, s) + eased.x * 5, el = at(ELEVATION, s) - eased.y * 3;
    look.set(0, 0, 0); if (!tall) { const k = between(s, 2.6, 3, 3.1, 3.9); place(TOOLS[0]!.az, 4, 0.9 * k, look); }
    place(az, el, r, camera.position).add(look); place(az - 25, el + 40, 10, key.position); camera.lookAt(look);
    const names: Mark[] = kit.map((k, i) => {
      // Tools turn a little towards the viewer and glow when something arrives.
      const alone = between(s, 2.55, 2.95, 7.5, 7.95), mine = i === lead ? 1 : 0; k.root.scale.setScalar(Math.max(0.001, 1 - alone * (1 - mine) * smoothstep(alone, 0.15, 0.9))); k.root.visible = k.root.scale.x > 0.01 || !ready;
      k.root.lookAt(v.copy(camera.position).lerp(place(TOOLS[i]!.az, TOOLS[i]!.el, 30), 0.45)); k.root.rotation.z = 0; const q = lit[i]!; k.rim.emissive.copy(q.c).multiplyScalar(q.k * 1.3 + 0.0001); if (rage > 0) k.rim.emissive.lerp(COLOURS[1]!, rage * 0.55 * (0.6 + 0.4 * Math.sin(t * 7 + i * 2)));
      k.face.emissive.copy(PALE).lerp(q.k > 0 ? q.c : DARK, q.k); k.face.emissiveIntensity = 0.12 + q.k * 0.9; if (!o.still) k.root.position.y = Math.sin(TOOLS[i]!.el * D) * RADIUS + Math.sin(t * 0.7 + i * 1.9) * 0.05;
      return { x: 0, y: 0, show: between(s, 1.6, 1.95, 2.25, 2.6) };
    });
    const side = tall ? 0 : at([0.21, 0.185, 0.185, 0.12, 0.17, 0.11, 0.11, 0.11, 0.19], s), rise = tall ? at([-0.03, 0.17, 0.17, 0.19, 0.17, 0.17, 0.17, 0.2, 0.15], s) : at([0.0, 0, 0.02, 0, 0, 0, 0, 0, 0.02], s);
    camera.setViewOffset(w, h, -side * w, rise * h, w, h); camera.updateMatrixWorld();
    const put = (p: THREE.Vector3, m: Mark) => { v.copy(p).project(camera); m.x = (v.x * 0.5 + 0.5) * w; m.y = (0.5 - v.y * 0.5) * h; return m; };
    names.forEach((m, i) => { const p = kit[i]!.root.position; put(p, m); const y = m.y; v.copy(p); v.y -= 0.86; v.project(camera); m.y = Math.max(y, (0.5 - v.y * 0.5) * h); });
    put(flights[0]!.head.position, label);
    return names;
  };
  const frame = (now: number) => {
    if (!on || dead) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now; if (!o.still) t += dt;
    s = o.still ? goal : lerp(s, goal, 1 - Math.exp(-dt * 7)); if (Math.abs(s - goal) < 0.0004) s = goal;
    if (s < 6.45 || s > 7.65) said = null;
    eased.lerp(mouse, 1 - Math.exp(-dt * 4));
    const names = pose(); renderer.render(scene, camera); o.onFrame(names, label);
    if (!ready) { ready = true; o.onReady(); }
    if (++seen > 40) { slow = slow * 0.95 + dt * 0.05; if (slow > 0.024 && ratio > 1 && seen > 90) { ratio = Math.max(1, ratio - 0.35); seen = 0; slow = 0; resize(); } }
  };
  const resize = () => {
    w = canvas.clientWidth || 1; h = canvas.clientHeight || 1; camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.setPixelRatio(ratio); renderer.setSize(w, h, false); brain.uniforms.uSize.value = h * ratio * (o.small ? 0.052 : 0.043);
  };
  ratio = Math.min(devicePixelRatio || 1, o.small ? 1.75 : 2);
  resize(); pose();
  await renderer.compileAsync(scene, camera); await breathe();
  return {
    set(next, now) { goal = o.still ? Math.round(next) : next; if (now) s = goal; },
    answer(a) { said = a; since = t; },
    pointer(x, y) { if (!o.still) mouse.set(x, y); },
    resize,
    run(next) { if (next === on || dead) return; on = next; if (on) { last = performance.now(); raf = requestAnimationFrame(frame); } else cancelAnimationFrame(raf); },
    dispose() { dead = true; cancelAnimationFrame(raf); junk.reverse().forEach((x) => x.dispose()); },
  };
}
