// Home: a straight corridor walked in first person. Six gate structures alternate left and right; the
// camera travels along the centre line to a station in front of each gate and turns slightly toward it.
// Entering a gate turns the camera into it and through its portal. Everything here is disposed on leave.
import * as THREE from "three";
import { clamp, createStage, damp, easeInOutCubic, textTexture, type Quality } from "./kit";

export interface CorridorOptions {
  gates: { label: string; number: string; color: string }[];
  quality: Quality;
  fpsCap: number;
  reducedMotion: boolean;
  background: string;
  line: string;
  ink: string;
  dim: string;
  /** Called when the gate in front of the camera or the hovered gate changes. Not called per frame. */
  onChange(state: { focus: number; hovered: number | null }): void;
  /** A gate was clicked in the scene. */
  onPick(i: number): void;
  /** Called every rendered frame with the screen position of the focus gate's caption anchor. */
  onFrame?(anchor: { x: number; y: number; visible: boolean; side: -1 | 1 } | null): void;
}

export interface Corridor {
  /** Walks to gate `i` (0 to 5), or to the entrance with -1. */
  goTo(i: number): void;
  step(delta: number): void;
  enter(i: number, onDone: () => void): void;
  dispose(): void;
}

const SPACING = 7.5;
const FIRST_Z = -7;
const HALF_W = 4.6;
const HEIGHT = 4.6;
const GATE_X = 3.05;
const GATE_TURN = 0.62;
const ARCH_W = 2.2;
const ARCH_H = 3.1;
const ENTER_MS = 1150;

const gateZ = (i: number) => FIRST_Z - i * SPACING;
const sideOf = (i: number): -1 | 1 => (i % 2 === 0 ? -1 : 1);

const portalVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// Each portal draws a pattern that hints at its section: radar, bars, code, layers, waveform, dial.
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
  vec2 p = uv * vec2(1.0, 1.45);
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
  // A flat slate panel with the section's mark printed on it in ink; pointing at it sharpens the mark, nothing glows.
  vec3 slate = vec3(0.098, 0.125, 0.141);
  vec3 col = mix(slate, uColor, clamp(v, 0.0, 1.0) * (0.55 + 0.3 * min(uGlow, 1.0)));
  gl_FragColor = vec4(col, 1.0);
}`;

// Floor, walls and ceiling share one panel-line shader in world space, faded with distance from the camera.
const surfaceVertex = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const surfaceFragment = /* glsl */ `
precision highp float;
uniform vec3 uLine;
uniform vec3 uBase;
uniform vec2 uScale;
uniform int uAxis;
uniform float uCamZ;
varying vec3 vWorld;
float grid(vec2 p) {
  vec2 g = abs(fract(p - 0.5) - 0.5) / fwidth(p);
  return 1.0 - min(min(g.x, g.y), 1.0);
}
void main() {
  vec2 q = uAxis == 0 ? vWorld.xz : (uAxis == 1 ? vWorld.zy : vWorld.xz);
  float l = grid(q / uScale) * 0.55;
  if (uAxis == 0) l = max(l, smoothstep(0.035, 0.0, abs(abs(vWorld.x) - 1.1)) * 0.5);
  float fade = smoothstep(46.0, 4.0, abs(vWorld.z - uCamZ));
  gl_FragColor = vec4(uBase + uLine * l * fade, 1.0);
}`;

function frameShape(w: number, h: number, t: number) {
  const outer = new THREE.Shape();
  const r = w / 2;
  outer.moveTo(-r, 0);
  outer.lineTo(-r, h - r);
  outer.absarc(0, h - r, r, Math.PI, 0, true);
  outer.lineTo(r, 0);
  outer.lineTo(r - t, 0);
  outer.lineTo(r - t, h - r);
  outer.absarc(0, h - r, r - t, 0, Math.PI, false);
  outer.lineTo(-r + t, 0);
  outer.lineTo(-r, 0);
  return outer;
}

function archShape(w: number, h: number) {
  const s = new THREE.Shape();
  const r = w / 2;
  s.moveTo(-r, 0);
  s.lineTo(-r, h - r);
  s.absarc(0, h - r, r, Math.PI, 0, true);
  s.lineTo(r, 0);
  s.lineTo(-r, 0);
  return s;
}

interface Station {
  pos: THREE.Vector3;
  look: THREE.Vector3;
}

function station(i: number): Station {
  if (i < 0) return { pos: new THREE.Vector3(0, 1.7, 3.2), look: new THREE.Vector3(0, 1.55, -30) };
  const s = sideOf(i);
  const z = gateZ(i);
  return { pos: new THREE.Vector3(-s * 0.35, 1.65, z + 4.9), look: new THREE.Vector3(s * 2.1, 1.6, z - 0.6) };
}

export function createCorridor(host: HTMLElement, opts: CorridorOptions): Corridor {
  const stage = createStage(host, { quality: opts.quality, fpsCap: opts.fpsCap, background: opts.background, fov: 58 });
  const { scene, camera, canvas } = stage;
  const bg = new THREE.Color(opts.background);
  scene.fog = new THREE.FogExp2(bg, 0.032);
  scene.add(new THREE.HemisphereLight(0xd8d2c4, 0x0e1214, 1.1));
  const key = new THREE.DirectionalLight(0xffffff, 0.6);
  key.position.set(0, 8, 6);
  scene.add(key);

  const n = opts.gates.length;
  const length = -gateZ(n - 1) + 14;
  const centreZ = 6 - length / 2;
  const lineColor = new THREE.Color(opts.line);
  const surfaces: THREE.ShaderMaterial[] = [];
  const surface = (axis: 0 | 1 | 2, scale: [number, number], base: number) => {
    const m = new THREE.ShaderMaterial({
      vertexShader: surfaceVertex,
      fragmentShader: surfaceFragment,
      uniforms: { uLine: { value: lineColor }, uBase: { value: bg.clone().multiplyScalar(base) }, uScale: { value: new THREE.Vector2(...scale) }, uAxis: { value: axis }, uCamZ: { value: 0 } },
    });
    surfaces.push(m);
    return m;
  };

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(HALF_W * 2, length), surface(0, [1, 1], 1.15));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, centreZ);
  scene.add(floor);
  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(length, HEIGHT), surface(1, [2.5, 1.15], 1.5));
    wall.rotation.y = side * -Math.PI / 2;
    wall.position.set(side * HALF_W, HEIGHT / 2, centreZ);
    scene.add(wall);
  }
  const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(HALF_W * 2, length), surface(2, [HALF_W * 2, 2.5], 0.7));
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.set(0, HEIGHT, centreZ);
  scene.add(ceiling);

  // Ribs across the ceiling and down the walls give the eye a rhythm to measure speed by.
  const ribMat = new THREE.MeshStandardMaterial({ color: 0x222a2f, metalness: 0.4, roughness: 0.6 });
  const ribCount = Math.ceil(length / 2.5);
  const ribs = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), ribMat, ribCount * 3);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < ribCount; i += 1) {
    const z = 6 - i * 2.5;
    ribs.setMatrixAt(i * 3, m4.compose(new THREE.Vector3(0, HEIGHT - 0.1, z), new THREE.Quaternion(), new THREE.Vector3(HALF_W * 2, 0.2, 0.18)));
    ribs.setMatrixAt(i * 3 + 1, m4.compose(new THREE.Vector3(-HALF_W + 0.08, HEIGHT / 2, z), new THREE.Quaternion(), new THREE.Vector3(0.16, HEIGHT, 0.18)));
    ribs.setMatrixAt(i * 3 + 2, m4.compose(new THREE.Vector3(HALF_W - 0.08, HEIGHT / 2, z), new THREE.Quaternion(), new THREE.Vector3(0.16, HEIGHT, 0.18)));
  }
  scene.add(ribs);

  // Ceiling light strips along both edges.
  const stripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(opts.dim).multiplyScalar(0.22) });
  for (const side of [-1, 1]) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.03, length), stripMat);
    strip.position.set(side * (HALF_W - 0.45), HEIGHT - 0.22, centreZ);
    scene.add(strip);
  }

  // End wall, so the corridor reads as a place rather than fading into nothing.
  const end = new THREE.Mesh(new THREE.PlaneGeometry(HALF_W * 2, HEIGHT), new THREE.MeshBasicMaterial({ color: bg.clone().multiplyScalar(1.8) }));
  end.position.set(0, HEIGHT / 2, 6 - length);
  scene.add(end);

  const frameGeo = new THREE.ExtrudeGeometry(frameShape(ARCH_W, ARCH_H, 0.16), { depth: 0.34, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2, curveSegments: 20 });
  frameGeo.translate(0, 0, -0.17);
  const portalGeo = new THREE.ShapeGeometry(archShape(ARCH_W - 0.32, ARCH_H - 0.16), 20);
  // ShapeGeometry UVs are in shape units; normalise them so the portal pattern spans the opening.
  {
    const uv = portalGeo.attributes.uv as THREE.BufferAttribute;
    const w = ARCH_W - 0.32;
    const h = ARCH_H - 0.16;
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) / w + 0.5, uv.getY(i) / h);
  }
  const pillarGeo = new THREE.BoxGeometry(0.34, ARCH_H + 0.5, 0.5);
  const lintelGeo = new THREE.BoxGeometry(ARCH_W + 1.1, 0.5, 0.56);
  const plateGeo = new THREE.PlaneGeometry(ARCH_W + 0.9, 0.38);
  const recessGeo = new THREE.BoxGeometry(ARCH_W + 0.1, ARCH_H + 0.1, 1.4);
  const padGeo = new THREE.CircleGeometry(1.35, 40);
  const hitGeo = new THREE.BoxGeometry(ARCH_W + 1.2, ARCH_H + 0.9, 1.2);

  interface Gate {
    group: THREE.Group;
    frame: THREE.MeshStandardMaterial;
    portal: THREE.ShaderMaterial;
    pad: THREE.MeshBasicMaterial;
    plate: THREE.MeshBasicMaterial;
    hit: THREE.Mesh;
    glow: number;
    lift: number;
  }

  const shellMat = new THREE.MeshStandardMaterial({ color: 0x192024, metalness: 0.5, roughness: 0.45 });
  const recessMat = new THREE.MeshBasicMaterial({ color: bg.clone().multiplyScalar(0.4) });
  const gates: Gate[] = opts.gates.map((g, i) => {
    const color = new THREE.Color(g.color);
    const group = new THREE.Group();
    const s = sideOf(i);
    group.position.set(s * GATE_X, 0, gateZ(i));
    group.rotation.y = -s * GATE_TURN;

    const recess = new THREE.Mesh(recessGeo, recessMat);
    recess.position.set(0, (ARCH_H + 0.1) / 2, -0.75);
    group.add(recess);

    for (const x of [-1, 1]) {
      const pillar = new THREE.Mesh(pillarGeo, shellMat);
      pillar.position.set(x * (ARCH_W / 2 + 0.3), (ARCH_H + 0.5) / 2, 0);
      group.add(pillar);
    }
    const lintel = new THREE.Mesh(lintelGeo, shellMat);
    lintel.position.set(0, ARCH_H + 0.5, 0);
    group.add(lintel);

    // The frame is painted in the section colour, matte: a drawer label at architectural scale, lit, not glowing.
    const frame = new THREE.MeshStandardMaterial({ color, metalness: 0.1, roughness: 0.85 });
    group.add(new THREE.Mesh(frameGeo, frame));

    const portal = new THREE.ShaderMaterial({
      vertexShader: portalVertex,
      fragmentShader: portalFragment,
      uniforms: { uTime: { value: 0 }, uGlow: { value: 0 }, uColor: { value: color }, uPattern: { value: i } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const portalMesh = new THREE.Mesh(portalGeo, portal);
    portalMesh.position.set(0, 0.02, 0.02);
    group.add(portalMesh);

    const plate = new THREE.MeshBasicMaterial({
      map: textTexture(
        [
          { text: `${g.number}  ${g.label.toUpperCase()}`, size: 30, weight: 640, color: opts.ink },
        ],
        640,
        96,
        { align: "center" },
      ),
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
    });
    const plateMesh = new THREE.Mesh(plateGeo, plate);
    plateMesh.position.set(0, ARCH_H + 0.5, 0.29);
    group.add(plateMesh);

    const pad = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.04, depthWrite: false });
    const padMesh = new THREE.Mesh(padGeo, pad);
    padMesh.rotation.x = -Math.PI / 2;
    padMesh.position.set(0, 0.01, 0.9);
    group.add(padMesh);

    const hit = new THREE.Mesh(hitGeo, new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.set(0, (ARCH_H + 0.9) / 2, 0);
    hit.userData.gate = i;
    group.add(hit);

    scene.add(group);
    return { group, frame, portal, pad, plate, hit, glow: 0, lift: 0 };
  });
  scene.updateMatrixWorld(true);

  // Journey state. `progress` runs from -1 (entrance) to n - 1 (last gate).
  let target = -1;
  let progress = -1;
  let focus = -1;
  let hovered: number | null = null;
  let lastWheel = 0;
  let transition: { index: number; started: number; from: Station; via: Station; to: Station; done: () => void; fired: boolean } | null = null;

  const emit = () => opts.onChange({ focus, hovered });

  const setTarget = (v: number) => {
    target = clamp(v, -1, n - 1);
    if (opts.reducedMotion) target = Math.round(target);
  };

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2(2, 2);
  const hits = gates.map((g) => g.hit);
  const onMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  };
  const onLeave = () => pointer.set(2, 2);
  const onWheel = (e: WheelEvent) => {
    if (transition) return;
    e.preventDefault();
    // A mouse notch (about 100) moves a third of the way to the next gate; trackpads add up smoothly.
    const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    setTarget(target + clamp(d, -240, 240) * 0.0034);
    lastWheel = performance.now();
  };
  const onClick = () => {
    if (hovered != null && !transition) opts.onPick(hovered);
  };
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("click", onClick);

  const pose = (p: number): Station => {
    const a = Math.floor(p);
    const b = Math.min(n - 1, a + 1);
    const k = p - a;
    const sa = station(a);
    const sb = station(b);
    return { pos: sa.pos.clone().lerp(sb.pos, k), look: sa.look.clone().lerp(sb.look, k) };
  };

  const anchorPoint = new THREE.Vector3();
  const lookNow = new THREE.Vector3();

  stage.run((t, dt) => {
    // Gentle landing: once input stops, the walk settles on the nearest gate.
    if (!transition && performance.now() - lastWheel > 260 && Math.abs(target - Math.round(target)) > 0.001) {
      target = damp(target, Math.round(target), 5, dt);
      if (Math.abs(target - Math.round(target)) < 0.002) target = Math.round(target);
    }
    progress = opts.reducedMotion ? target : damp(progress, target, 3.4, dt);
    const nextFocus = Math.round(progress);
    if (nextFocus !== focus && Math.abs(progress - nextFocus) < 0.42) {
      focus = nextFocus;
      emit();
    }

    if (transition) {
      const k = Math.min(1, (performance.now() - transition.started) / ENTER_MS);
      // First half turns to face the gate, second half passes through it.
      const e = easeInOutCubic(k);
      const a = e < 0.5 ? transition.from : transition.via;
      const b = e < 0.5 ? transition.via : transition.to;
      const kk = e < 0.5 ? e * 2 : (e - 0.5) * 2;
      camera.position.lerpVectors(a.pos, b.pos, kk);
      lookNow.lerpVectors(a.look, b.look, kk);
      camera.lookAt(lookNow);
      if (k >= 1 && !transition.fired) {
        transition.fired = true;
        transition.done();
      }
    } else {
      const s = pose(Math.max(-1, progress));
      camera.position.copy(s.pos);
      camera.lookAt(s.look);
    }

    if (!transition) {
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(hits, false)[0];
      const h = hit ? (hit.object.userData.gate as number) : null;
      if (h !== hovered) {
        hovered = h;
        canvas.style.cursor = h == null ? "" : "pointer";
        emit();
      }
    }

    gates.forEach((g, i) => {
      const near = clamp(1 - Math.abs(progress - i) * 0.9, 0, 1);
      const want = transition ? (transition.index === i ? 1.3 : near * 0.4) : Math.max(near * 0.75, hovered === i ? 1 : 0);
      g.glow = opts.reducedMotion ? want : damp(g.glow, want, 8, dt);
      g.portal.uniforms.uTime.value = opts.reducedMotion ? 4 + i : t + i * 3.1;
      g.portal.uniforms.uGlow.value = Math.min(g.glow, 1.2);
      g.pad.opacity = 0.03 + g.glow * 0.06;
      g.plate.opacity = 0.45 + g.glow * 0.5;
      const lift = hovered === i && !opts.reducedMotion ? 0.05 : 0;
      g.lift = damp(g.lift, lift, 10, dt);
      g.group.position.y = g.lift;
    });
    for (const s of surfaces) s.uniforms.uCamZ.value = camera.position.z;

    if (opts.onFrame) {
      const i = hovered ?? focus;
      if (i < 0 || transition) opts.onFrame(null);
      else {
        anchorPoint.set(-sideOf(i) * (ARCH_W / 2 + 0.55), ARCH_H * 0.82, 0.3).applyMatrix4(gates[i].group.matrixWorld).project(camera);
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        opts.onFrame({ x: ((anchorPoint.x + 1) / 2) * w, y: ((1 - anchorPoint.y) / 2) * h, visible: anchorPoint.z < 1 && Math.abs(anchorPoint.x) < 1.2, side: sideOf(i) });
      }
    }
  });

  return {
    goTo(i) {
      if (!transition) setTarget(i);
    },
    step(delta) {
      if (!transition) setTarget(Math.round(target) + delta);
    },
    enter(i, onDone) {
      if (transition) return;
      if (opts.reducedMotion) {
        onDone();
        return;
      }
      const g = gates[i].group;
      const centre = new THREE.Vector3(0, ARCH_H * 0.48, 0).applyMatrix4(g.matrixWorld);
      const normal = new THREE.Vector3(0, 0, 1).transformDirection(g.matrixWorld);
      const from = { pos: camera.position.clone(), look: pose(Math.max(-1, progress)).look };
      const via = { pos: centre.clone().add(normal.clone().multiplyScalar(2.6)).setY(1.6), look: centre.clone() };
      const to = { pos: centre.clone().sub(normal.clone().multiplyScalar(0.9)), look: centre.clone().sub(normal.clone().multiplyScalar(6)) };
      transition = { index: i, started: performance.now(), from, via, to, done: onDone, fired: false };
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
