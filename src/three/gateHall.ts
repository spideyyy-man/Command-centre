// The 3D gate hall: six portals on an arc, a fading floor grid, and a camera move into the chosen gate.
// Everything is created here and fully disposed in `dispose`, and nothing renders while the page is hidden.
import * as THREE from "three";

export interface HallOptions {
  colors: string[];
  quality: "high" | "low";
  fpsCap: number;
  reducedMotion: boolean;
  background: string;
}

export interface Hall {
  setHover(index: number | null): void;
  enter(index: number, onDone: () => void): void;
  /** Screen position (CSS pixels, relative to the canvas) of a point just under each gate. */
  anchors(): { x: number; y: number; visible: boolean }[];
  resize(): void;
  dispose(): void;
}

const GATE_W = 1.5;
const GATE_H = 2.5;
const ARC_R = 8.5;
const ARC_CENTER_Z = 6;
const ARC_SPAN = 0.62;
const TRANSITION_MS = 760;

const portalVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// Each gate draws a pattern that hints at its section: radar, bars, code, layers, waveform, dial.
const portalFragment = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uGlow;
uniform vec3 uColor;
uniform int uPattern;
varying vec2 vUv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float line(float d, float w) { return smoothstep(w, 0.0, abs(d)); }

void main() {
  vec2 uv = vUv - 0.5;
  vec2 p = uv * vec2(1.0, 1.6667);
  float r = length(p);
  float a = atan(p.y, p.x);
  float t = uTime;
  float v = 0.0;
  if (uPattern == 0) {
    v = line(fract(r * 5.0 - t * 0.18) - 0.5, 0.06) * 0.6;
    float sweep = mod(a - t * 0.9, 6.28318);
    v += smoothstep(1.2, 0.0, sweep) * smoothstep(0.85, 0.1, r) * 0.7;
  } else if (uPattern == 1) {
    float col = floor((uv.x + 0.5) * 9.0);
    float h = 0.15 + 0.7 * noise(vec2(col * 1.7, t * 0.35));
    float inCol = step(0.18, fract((uv.x + 0.5) * 9.0)) * step(fract((uv.x + 0.5) * 9.0), 0.82);
    v = inCol * step(uv.y + 0.5, h) * (0.35 + 0.65 * step(h - 0.03, uv.y + 0.5));
  } else if (uPattern == 2) {
    float row = floor((uv.y + 0.5) * 26.0);
    float len = 0.15 + 0.6 * hash(vec2(row, floor(t * 0.5 + row * 0.13)));
    float x = uv.x + 0.5 - 0.12 - 0.08 * hash(vec2(row, 3.0));
    float bar = step(0.0, x) * step(x, len) * step(0.25, fract((uv.y + 0.5) * 26.0));
    v = bar * (0.25 + 0.75 * step(0.93, hash(vec2(row, floor(t * 2.0)))));
  } else if (uPattern == 3) {
    float band = floor((uv.y + 0.5) * 7.0);
    float w = 0.25 + 0.6 * hash(vec2(band, 11.0)) + 0.04 * sin(t * 0.6 + band);
    float inBand = step(0.12, fract((uv.y + 0.5) * 7.0)) * step(fract((uv.y + 0.5) * 7.0), 0.88);
    v = inBand * step(abs(uv.x), w * 0.5) * (0.3 + 0.2 * band / 7.0);
  } else if (uPattern == 4) {
    float wave = 0.16 * sin(uv.x * 11.0 + t * 1.4) * (0.6 + 0.4 * sin(uv.x * 3.0 - t * 0.7));
    v = line(uv.y - wave, 0.018) + line(uv.y - wave * 0.55 + 0.18, 0.01) * 0.35;
  } else {
    float ticks = line(fract(a * 24.0 / 6.28318) - 0.5, 0.12) * step(0.34, r) * step(r, 0.42);
    float needle = line(mod(a - t * 0.25, 6.28318) - 3.14159, 0.05) * step(r, 0.34);
    v = ticks * 0.8 + line(r - 0.44, 0.012) * 0.6 + needle * 0.5;
  }
  float haze = noise(p * 3.0 + vec2(0.0, t * 0.12)) * 0.14;
  float edge = smoothstep(0.5, 0.44, max(abs(uv.x), abs(uv.y)));
  vec3 col = uColor * (0.06 + haze + v * (0.35 + 0.65 * uGlow));
  gl_FragColor = vec4(col, edge * (0.62 + 0.3 * uGlow));
}`;

const floorVertex = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const floorFragment = /* glsl */ `
precision highp float;
uniform vec3 uLine;
varying vec3 vWorld;
float grid(vec2 p, float s) {
  vec2 q = p / s;
  vec2 g = abs(fract(q - 0.5) - 0.5) / fwidth(q);
  return 1.0 - min(min(g.x, g.y), 1.0);
}
void main() {
  float d = length(vWorld.xz - vec2(0.0, 2.0));
  float fade = smoothstep(22.0, 3.0, d);
  float l = max(grid(vWorld.xz, 1.0) * 0.28, grid(vWorld.xz, 4.0) * 0.55);
  gl_FragColor = vec4(uLine * l * fade, l * fade);
}`;

function roundedRect(w: number, h: number, r: number) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = 0;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function frameShape(w: number, h: number, thickness: number) {
  const outer = roundedRect(w, h, 0.14);
  const inner = roundedRect(w - thickness * 2, h - thickness * 2, 0.08);
  // The inner outline starts at y = 0, so its points are lifted by the frame thickness.
  const hole = new THREE.Path(inner.getPoints(24).map((p) => new THREE.Vector2(p.x, p.y + thickness)));
  outer.holes.push(hole);
  return outer;
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function createHall(canvas: HTMLCanvasElement, opts: HallOptions): Hall {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: opts.quality === "high", alpha: false, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, opts.quality === "high" ? 1.5 : 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const bg = new THREE.Color(opts.background);
  scene.background = bg;
  scene.fog = new THREE.FogExp2(bg, 0.045);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 80);
  const lookAt = new THREE.Vector3(0, 1.25, 0);
  const base = new THREE.Vector3(0, 1.7, 7.5);

  scene.add(new THREE.HemisphereLight(0x9fb4d6, 0x0a0d12, 0.9));
  const key = new THREE.DirectionalLight(0xffffff, 0.8);
  key.position.set(3, 6, 8);
  scene.add(key);

  const floorMat = new THREE.ShaderMaterial({
    vertexShader: floorVertex,
    fragmentShader: floorFragment,
    uniforms: { uLine: { value: new THREE.Color("#3a4658") } },
    transparent: true,
    depthWrite: false,
  });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), floorMat);
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  const frameGeo = new THREE.ExtrudeGeometry(frameShape(GATE_W, GATE_H, 0.12), {
    depth: 0.16,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 2,
    curveSegments: 8,
  });
  frameGeo.translate(0, 0, -0.08);
  const rimGeo = new THREE.EdgesGeometry(new THREE.ShapeGeometry(roundedRect(GATE_W - 0.3, GATE_H - 0.3, 0.07), 8));
  const portalGeo = new THREE.PlaneGeometry(GATE_W - 0.24, GATE_H - 0.24);
  const padGeo = new THREE.CircleGeometry(1.05, 48);

  interface Gate {
    group: THREE.Group;
    frame: THREE.MeshStandardMaterial;
    rim: THREE.LineBasicMaterial;
    portal: THREE.ShaderMaterial;
    pad: THREE.MeshBasicMaterial;
    glow: number;
    target: number;
    lift: number;
  }

  const gates: Gate[] = opts.colors.map((hex, i) => {
    const color = new THREE.Color(hex);
    const group = new THREE.Group();
    const n = opts.colors.length;
    const angle = -ARC_SPAN + (2 * ARC_SPAN * i) / (n - 1);
    group.position.set(ARC_R * Math.sin(angle), 0, ARC_CENTER_Z - ARC_R * Math.cos(angle));
    group.lookAt(0, 0, ARC_CENTER_Z);

    const frame = new THREE.MeshStandardMaterial({ color: 0x1a212d, metalness: 0.55, roughness: 0.38, emissive: color, emissiveIntensity: 0.08 });
    group.add(new THREE.Mesh(frameGeo, frame));

    const rim = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.45 });
    const rimLine = new THREE.LineSegments(rimGeo, rim);
    rimLine.position.set(0, 0.15, 0.1);
    group.add(rimLine);

    const portal = new THREE.ShaderMaterial({
      vertexShader: portalVertex,
      fragmentShader: portalFragment,
      uniforms: { uTime: { value: 0 }, uGlow: { value: 0 }, uColor: { value: color }, uPattern: { value: i } },
      transparent: true,
      depthWrite: false,
    });
    const plane = new THREE.Mesh(portalGeo, portal);
    plane.position.set(0, GATE_H / 2, 0.02);
    group.add(plane);

    const pad = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.05, depthWrite: false });
    const padMesh = new THREE.Mesh(padGeo, pad);
    padMesh.rotation.x = -Math.PI / 2;
    padMesh.position.set(0, 0.005, 0.5);
    group.add(padMesh);

    scene.add(group);
    return { group, frame, rim, portal, pad, glow: 0, target: 0, lift: 0 };
  });

  // Faint dust for depth. Skipped at low quality.
  let dust: THREE.Points | null = null;
  if (opts.quality === "high") {
    const count = 260;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = (Math.random() - 0.5) * 22;
      positions[i * 3 + 1] = Math.random() * 5;
      // Kept well in front of the camera, so no particle drifts close enough to look like a speck on the lens.
      positions[i * 3 + 2] = -9 + Math.random() * 10;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    dust = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0x8fa3c4, size: 0.025, transparent: true, opacity: 0.5, depthWrite: false }));
    scene.add(dust);
  }

  let hovered: number | null = null;
  let pointer = { x: 0, y: 0 };
  let transition: { index: number; started: number; from: THREE.Vector3; to: THREE.Vector3; look: THREE.Vector3; done: () => void; fired: boolean } | null = null;
  let frameId = 0;
  let last = 0;
  const interval = 1000 / Math.max(15, opts.fpsCap);
  const start = performance.now();

  const fitDistance = () => {
    // Keep the outer gates in view at any window shape.
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const needed = 5.9 / (half * Math.max(camera.aspect, 0.5));
    return Math.max(7.2, needed - 0.9);
  };

  const resize = () => {
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    base.z = fitDistance();
    if (!transition) camera.position.copy(base);
  };

  const onPointer = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer = { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: ((e.clientY - r.top) / r.height) * 2 - 1 };
  };
  window.addEventListener("pointermove", onPointer);

  const render = (now: number) => {
    frameId = requestAnimationFrame(render);
    if (document.hidden || now - last < interval) return;
    last = now;
    const t = (now - start) / 1000;

    gates.forEach((g, i) => {
      g.target = transition ? (transition.index === i ? 1.4 : 0) : hovered === i ? 1 : 0;
      g.glow += (g.target - g.glow) * (opts.reducedMotion ? 1 : 0.14);
      g.portal.uniforms.uTime.value = opts.reducedMotion ? 4 : t + i * 3.1;
      g.portal.uniforms.uGlow.value = Math.min(g.glow, 1.2);
      g.frame.emissiveIntensity = 0.08 + g.glow * 0.35;
      g.rim.opacity = 0.45 + g.glow * 0.45;
      g.pad.opacity = 0.05 + g.glow * 0.12;
      const lift = hovered === i && !opts.reducedMotion ? 0.06 : 0;
      g.lift += (lift - g.lift) * 0.15;
      g.group.position.y = g.lift;
    });
    if (dust && !opts.reducedMotion) dust.rotation.y = t * 0.01;

    if (transition) {
      const k = Math.min(1, (now - transition.started) / TRANSITION_MS);
      const e = easeInOut(k);
      camera.position.lerpVectors(transition.from, transition.to, e);
      camera.fov = 50 - 8 * e;
      camera.updateProjectionMatrix();
      const look = lookAt.clone().lerp(transition.look, e);
      camera.lookAt(look);
      if (k >= 1 && !transition.fired) {
        transition.fired = true;
        transition.done();
      }
    } else {
      const px = opts.reducedMotion ? 0 : pointer.x * 0.35;
      const py = opts.reducedMotion ? 0 : -pointer.y * 0.12;
      camera.position.x += (base.x + px - camera.position.x) * 0.06;
      camera.position.y += (base.y + py - camera.position.y) * 0.06;
      camera.position.z = base.z;
      camera.lookAt(lookAt);
    }
    renderer.render(scene, camera);
  };

  resize();
  frameId = requestAnimationFrame(render);

  return {
    setHover(index) {
      hovered = index;
    },
    enter(index, onDone) {
      if (opts.reducedMotion) {
        onDone();
        return;
      }
      const g = gates[index].group;
      const center = new THREE.Vector3(0, GATE_H / 2, 0).applyMatrix4(g.matrixWorld);
      const normal = new THREE.Vector3(0, 0, 1).transformDirection(g.matrixWorld);
      transition = {
        index,
        started: performance.now(),
        from: camera.position.clone(),
        to: center.clone().add(normal.multiplyScalar(0.9)),
        look: center,
        done: onDone,
        fired: false,
      };
    },
    anchors() {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      return gates.map((g) => {
        const p = new THREE.Vector3(0, -0.05, 0.3).applyMatrix4(g.group.matrixWorld).project(camera);
        return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h, visible: p.z < 1 };
      });
    },
    resize,
    dispose() {
      cancelAnimationFrame(frameId);
      window.removeEventListener("pointermove", onPointer);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

/** True when the browser can create a usable WebGL context (software-only contexts may lack shader precision info). */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    const gl = (c.getContext("webgl2") || c.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return false;
    const ok = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT) != null;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return ok;
  } catch {
    return false;
  }
}
