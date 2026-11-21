// PC Overview: an observatory climbed in one turn. Seven destinations sit on a rising helix around a vertical
// System Core; the camera follows its own inner helix, trailing each destination, and looks along a second curve
// that blends the destination with the core. Both curves are arc-length sampled CatmullRom splines, and the
// camera keeps world-up, so it climbs and turns without rolling. Telemetry only changes uniforms.
import * as THREE from "three";
import { clamp, createStage, damp, type Quality } from "./kit";

export const DESTINATIONS = 7;
const R = 5.4;
const RISE = 2.2;
const SPHERE = 1.0;
const CAM_R = 4.0;
const LAG = THREE.MathUtils.degToRad(90);
const LOOK_TO_CORE = 0.5;
const DIR = -1; // clockwise seen from above, so the destination sits left of the core in view
const STEP = 1 / (DESTINATIONS - 1);

export interface HelixOptions {
  colors: string[];
  quality: Quality;
  fpsCap: number;
  reducedMotion: boolean;
  background: string;
  line: string;
  warn: string;
  /** Destination to start at, so returning to the page resumes where the journey was. */
  initial: number;
  onState(state: { nearest: number; arrived: boolean }): void;
  onHover(i: number | null): void;
  onPick(i: number): void;
  /** Each sphere's centre and radius on screen, every frame. `near` is 1 at a destination, 0 a step or more away. */
  onFrame?(anchors: { x: number; y: number; r: number; visible: boolean; near: number }[]): void;
}

export interface Helix {
  goTo(i: number): void;
  step(delta: number): void;
  /** One value per destination from 0 to 1 (null when unavailable), and whether each needs attention. */
  setMetrics(values: (number | null)[], alerts: boolean[]): void;
  dispose(): void;
}

const angleAt = (p: number) => DIR * p * Math.PI * 2;
const heightAt = (p: number) => 1 + p * (DESTINATIONS - 1) * RISE;
const onHelix = (p: number, r: number, lag = 0) => new THREE.Vector3(r * Math.cos(angleAt(p) - DIR * lag), heightAt(p), r * Math.sin(angleAt(p) - DIR * lag));

/** Sphere centres: one full turn, 60 degrees and one rise apart. */
export function destinationPositions(): THREE.Vector3[] {
  return Array.from({ length: DESTINATIONS }, (_, i) => onHelix(i * STEP, R));
}

const sphereVertex = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

// One surface identity per destination: pulse rings, core cells, fill level, lattice, platters, flow, nodes.
const sphereFragment = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uGlow;
uniform float uValue;
uniform float uAlert;
uniform vec3 uColor;
uniform vec3 uWarn;
uniform int uPattern;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float line(float d, float w) { return smoothstep(w, 0.0, abs(d)); }
void main() {
  vec2 uv = vUv;
  float t = uTime;
  float v = 0.0;
  if (uPattern == 0) {
    v = line(fract(uv.y * 9.0 - t * 0.25) - 0.5, 0.08) * 0.8;
  } else if (uPattern == 1) {
    vec2 c = floor(uv * vec2(28.0, 14.0));
    vec2 f = fract(uv * vec2(28.0, 14.0));
    float on = step(hash(c + floor(t * 1.5)), uValue);
    v = on * step(0.18, f.x) * step(f.x, 0.82) * step(0.18, f.y) * step(f.y, 0.82);
  } else if (uPattern == 2) {
    float filled = step(uv.y, uValue);
    v = filled * (0.45 + 0.55 * line(fract(uv.y * 22.0) - 0.5, 0.12)) + line(uv.y - uValue, 0.01) * 1.2;
  } else if (uPattern == 3) {
    vec2 g = uv * vec2(36.0, 18.0);
    v = max(line(fract(g.x + g.y) - 0.5, 0.06), line(fract(g.x - g.y) - 0.5, 0.06)) * (0.35 + 0.65 * uValue);
  } else if (uPattern == 4) {
    float ring = line(fract(uv.y * 16.0) - 0.5, 0.1);
    v = ring * (0.3 + 0.7 * step(uv.y, uValue));
  } else if (uPattern == 5) {
    float lanes = floor(uv.x * 40.0);
    float flow = fract(uv.y * 3.0 - t * (0.2 + uValue * 1.4) + hash(vec2(lanes, 1.0)));
    v = step(0.82, flow) * step(0.3, fract(uv.x * 40.0)) * 0.9;
  } else {
    vec2 c = floor(uv * vec2(16.0, 8.0));
    vec2 f = fract(uv * vec2(16.0, 8.0)) - 0.5;
    float n = step(0.72, hash(c));
    v = n * smoothstep(0.22, 0.0, length(f)) * (0.6 + 0.4 * sin(t * 1.3 + hash(c) * 6.28));
  }
  // Flat-shaded slate body with the reading printed on it in ink. Pointing at it sharpens the ink; there is no rim glow.
  vec3 tint = mix(uColor, uWarn, uAlert);
  float lambert = max(dot(vNormal, normalize(vec3(-0.35, 0.6, 0.72))), 0.0);
  vec3 slate = vec3(0.133, 0.165, 0.184) * (0.45 + 0.75 * lambert);
  vec3 col = mix(slate, tint * (0.7 + 0.3 * lambert), clamp(v, 0.0, 1.0) * (0.6 + 0.3 * min(uGlow, 1.0)));
  gl_FragColor = vec4(col, 1.0);
}`;

const ringVertex = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

// The ring around each sphere shows its main reading as a filled arc; unavailable readings leave it empty.
const ringFragment = /* glsl */ `
precision highp float;
uniform float uFill;
uniform float uGlow;
uniform float uAlert;
uniform vec3 uColor;
uniform vec3 uWarn;
varying vec2 vUv;
void main() {
  // A ruled ring: the filled arc is solid ink, the rest a faint hairline. Same strength whether or not it's pointed at.
  float on = step(vUv.x, uFill);
  vec3 tint = mix(uColor, uWarn, uAlert);
  gl_FragColor = vec4(mix(vec3(0.27, 0.325, 0.357), tint, on), mix(0.35, 1.0, on));
}`;

const coreVertex = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vec4 mv = viewMatrix * w;
  vNormal = normalize(normalMatrix * normal);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const coreFragment = /* glsl */ `
precision highp float;
uniform float uTime;
uniform vec3 uColor;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  // An opaque slate column ruled with thin ink bands; lit from one side, no translucency or edge glow.
  float bands = smoothstep(0.96, 1.0, fract(vWorld.y * 0.6 - uTime * 0.05));
  float lambert = max(dot(vNormal, normalize(vec3(-0.35, 0.6, 0.72))), 0.0);
  vec3 slate = vec3(0.133, 0.165, 0.184) * (0.5 + 0.7 * lambert);
  gl_FragColor = vec4(mix(slate, uColor * 0.85, bands * 0.8), 1.0);
}`;

const baseVertex = ringVertex;
const baseFragment = /* glsl */ `
precision highp float;
uniform vec3 uLine;
varying vec2 vUv;
void main() {
  vec2 p = vUv - 0.5;
  float r = length(p) * 2.0;
  float rings = smoothstep(0.012, 0.0, abs(fract(r * 9.0) - 0.5) - 0.48);
  float spokes = smoothstep(0.004, 0.0, abs(fract(atan(p.y, p.x) / 6.28318 * 24.0) - 0.5) - 0.497) * step(0.12, r);
  float fade = smoothstep(1.0, 0.25, r);
  float l = max(rings * 0.5, spokes * 0.3) * fade;
  gl_FragColor = vec4(uLine * l, l);
}`;

function spline(f: (p: number) => THREE.Vector3): THREE.CatmullRomCurve3 {
  const pts = Array.from({ length: 121 }, (_, k) => f(k / 120));
  const c = new THREE.CatmullRomCurve3(pts, false, "centripetal");
  c.arcLengthDivisions = 600;
  return c;
}

export function createHelix(host: HTMLElement, opts: HelixOptions): Helix {
  // A tall, narrow window gets a wider view so the sphere and the core both stay in frame.
  const fit = (c: THREE.PerspectiveCamera) => {
    c.fov = c.aspect < 1 ? 76 : 60;
    c.updateProjectionMatrix();
  };
  let ready: THREE.PerspectiveCamera | null = null;
  const stage = createStage(host, { quality: opts.quality, fpsCap: opts.fpsCap, background: opts.background, fov: 60, onResize: () => ready && fit(ready) });
  const { scene, camera, canvas } = stage;
  ready = camera;
  fit(camera);
  const bg = new THREE.Color(opts.background);
  scene.fog = new THREE.FogExp2(bg, 0.028);

  const top = heightAt(1);
  const camPath = spline((p) => onHelix(p, CAM_R, LAG).add(new THREE.Vector3(0, -0.6, 0)));
  const lookPath = spline((p) => onHelix(p, R).lerp(new THREE.Vector3(0, heightAt(p) + 0.5, 0), LOOK_TO_CORE));

  // System Core: a tall opaque column ruled with slowly rising bands, and a collar at each destination's height.
  const coreMat = new THREE.ShaderMaterial({ vertexShader: coreVertex, fragmentShader: coreFragment, uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(opts.colors[0]) } } });
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, top + 8, 32, 1, true), coreMat);
  core.position.y = top / 2;
  scene.add(core);
  const spine = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, top + 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(opts.colors[0]).multiplyScalar(0.8) }));
  spine.position.y = top / 2;
  scene.add(spine);

  const base = new THREE.Mesh(new THREE.PlaneGeometry(22, 22), new THREE.ShaderMaterial({ vertexShader: baseVertex, fragmentShader: baseFragment, uniforms: { uLine: { value: new THREE.Color(opts.line) } }, transparent: true, depthWrite: false }));
  base.rotation.x = -Math.PI / 2;
  base.position.y = -0.6;
  scene.add(base);

  // The helix itself, as a faint guide through the destinations.
  const guide = new THREE.Line(new THREE.BufferGeometry().setFromPoints(spline((p) => onHelix(p, R)).getSpacedPoints(240)), new THREE.LineBasicMaterial({ color: new THREE.Color(opts.line), transparent: true, opacity: 0.55 }));
  scene.add(guide);

  const sphereGeo = new THREE.SphereGeometry(SPHERE, opts.quality === "high" ? 64 : 32, opts.quality === "high" ? 40 : 20);
  const ringGeo = new THREE.TorusGeometry(SPHERE * 1.45, 0.022, 8, 128);
  const collarGeo = new THREE.TorusGeometry(0.5, 0.018, 6, 48);
  const warn = new THREE.Color(opts.warn);
  const positions = destinationPositions();

  interface Dest {
    group: THREE.Group;
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    ring: THREE.Mesh;
    ringMat: THREE.ShaderMaterial;
    spokeMat: THREE.LineBasicMaterial;
    glow: number;
    hover: number;
    value: number;
  }
  const dests: Dest[] = positions.map((pos, i) => {
    const color = new THREE.Color(opts.colors[i]);
    const group = new THREE.Group();
    group.position.copy(pos);
    const mat = new THREE.ShaderMaterial({
      vertexShader: sphereVertex,
      fragmentShader: sphereFragment,
      uniforms: { uTime: { value: 0 }, uGlow: { value: 0 }, uValue: { value: 0 }, uAlert: { value: 0 }, uColor: { value: color }, uWarn: { value: warn }, uPattern: { value: i } },
    });
    const mesh = new THREE.Mesh(sphereGeo, mat);
    mesh.userData.index = i;
    group.add(mesh);
    const ringMat = new THREE.ShaderMaterial({
      vertexShader: ringVertex,
      fragmentShader: ringFragment,
      uniforms: { uFill: { value: 0 }, uGlow: { value: 0 }, uAlert: { value: 0 }, uColor: { value: color }, uWarn: { value: warn } },
      transparent: true,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI / 2 - 0.35;
    group.add(ring);
    scene.add(group);

    const spokeMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.12 });
    const spoke = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, pos.y, 0), pos.clone()]), spokeMat);
    scene.add(spoke);
    const collar = new THREE.Mesh(collarGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5 }));
    collar.rotation.x = Math.PI / 2;
    collar.position.set(0, pos.y, 0);
    scene.add(collar);
    return { group, mesh, mat, ring, ringMat, spokeMat, glow: 0, hover: 0, value: 0 };
  });

  // Journey state, 0 at System Health to 1 at Active Environment.
  let target = clamp(opts.initial, 0, DESTINATIONS - 1) * STEP;
  let p = target;
  let lastInput = 0;
  let hovered: number | null = null;
  let lastState = "";
  const pointer = new THREE.Vector2();
  let pointerIn = false;
  const raycaster = new THREE.Raycaster();

  const arrivedAt = (): number | null => {
    const n = Math.round(p / STEP);
    return Math.abs(p / STEP - n) < 0.12 && Math.abs(target - p) < 0.012 ? n : null;
  };

  const updateHover = () => {
    let h: number | null = null;
    const a = arrivedAt();
    if (pointerIn && a != null) {
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObject(dests[a].mesh, false)[0];
      if (hit) h = a;
    }
    if (h !== hovered) {
      hovered = h;
      canvas.style.cursor = h == null ? "" : "pointer";
      opts.onHover(h);
    }
  };

  const onMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    pointerIn = true;
    updateHover();
  };
  const onLeave = () => {
    pointerIn = false;
    updateHover();
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    if (opts.reducedMotion) {
      // Without motion each notch is one destination.
      if (Math.abs(d) > 4) target = clamp(Math.round(target / STEP) * STEP + Math.sign(d) * STEP, 0, 1);
    } else {
      // One wheel notch (120) is just over half a step, so it lands on the next destination; fast scrolling is capped
      // so the camera can't run far ahead of the view.
      target = clamp(target + clamp(d, -240, 240) * ((0.6 * STEP) / 120), Math.max(0, p - 0.2), Math.min(1, p + 0.2));
    }
    lastInput = performance.now();
  };
  const onClick = () => {
    if (hovered != null) opts.onPick(hovered);
  };
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("click", onClick);

  const camPos = new THREE.Vector3();
  const look = new THREE.Vector3();
  const anchor = new THREE.Vector3();
  const edge = new THREE.Vector3();
  const right = new THREE.Vector3();

  stage.run((t, dt) => {
    // Gentle landing: once input pauses, the journey settles onto the nearest destination, never between two.
    if (!opts.reducedMotion && performance.now() - lastInput > 220) target = damp(target, Math.round(target / STEP) * STEP, 3.5, dt);
    p = opts.reducedMotion ? target : damp(p, target, 3.0, dt);
    if (Math.abs(p - target) < 0.0004) p = target;
    camPath.getPointAt(clamp(p, 0, 1), camPos);
    lookPath.getPointAt(clamp(p, 0, 1), look);
    camera.position.copy(camPos);
    camera.up.set(0, 1, 0);
    camera.lookAt(look);

    right.setFromMatrixColumn(camera.matrixWorld, 0);
    const a = arrivedAt();
    const nearest = Math.round(p / STEP);
    const key = `${nearest}:${a != null}`;
    if (key !== lastState) {
      lastState = key;
      opts.onState({ nearest, arrived: a != null });
      if (pointerIn) updateHover();
    }

    coreMat.uniforms.uTime.value = opts.reducedMotion ? 0 : t;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const anchors = dests.map((d, i) => {
      const near = clamp(1 - Math.abs(p / STEP - i), 0, 1);
      d.hover = opts.reducedMotion ? (hovered === i ? 1 : 0) : damp(d.hover, hovered === i ? 1 : 0, 10, dt);
      const want = near * near * (a === i ? 1 : 0.7);
      d.glow = opts.reducedMotion ? want : damp(d.glow, want, 6, dt);
      const g = Math.min(1.2, d.glow + d.hover * 0.35);
      d.mat.uniforms.uGlow.value = g;
      d.mat.uniforms.uTime.value = opts.reducedMotion ? 2 : t;
      d.ringMat.uniforms.uGlow.value = g;
      d.spokeMat.opacity = 0.04 + 0.26 * d.glow;
      d.group.scale.setScalar(0.86 + 0.14 * near + d.hover * 0.06);
      if (!opts.reducedMotion) d.ring.rotation.z = t * 0.15 + i;
      // Centre and apparent radius, from the centre and a point one radius to the camera's right.
      anchor.copy(d.group.position).project(camera);
      edge.copy(d.group.position).addScaledVector(right, SPHERE * d.group.scale.x).project(camera);
      const x = ((anchor.x + 1) / 2) * w;
      return { x, y: ((1 - anchor.y) / 2) * h, r: Math.abs(((edge.x + 1) / 2) * w - x), visible: anchor.z < 1 && Math.abs(anchor.x) < 1.15 && Math.abs(anchor.y) < 1.15, near };
    });
    opts.onFrame?.(anchors);
  });

  return {
    goTo(i) {
      target = clamp(i, 0, DESTINATIONS - 1) * STEP;
      lastInput = 0;
    },
    step(delta) {
      target = clamp((Math.round(target / STEP) + delta) * STEP, 0, 1);
      lastInput = 0;
    },
    setMetrics(values, alerts) {
      values.forEach((v, i) => {
        const d = dests[i];
        if (!d) return;
        d.value = v ?? 0;
        d.mat.uniforms.uValue.value = clamp(v ?? 0, 0, 1);
        d.ringMat.uniforms.uFill.value = v == null ? 0 : clamp(v, 0, 1);
        d.mat.uniforms.uAlert.value = alerts[i] ? 1 : 0;
        d.ringMat.uniforms.uAlert.value = alerts[i] ? 1 : 0;
      });
    },
    dispose() {
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("click", onClick);
      stage.dispose();
    },
  };
}
