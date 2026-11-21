// Storage Explorer's spatial view. Each level (This PC, a drive, a folder) is an amphitheatre of objects facing
// the viewer, largest in front. Entering an object carries the world past the viewer and the object's children
// emerge from where it stood; going back reverses the motion. Object thickness hints at size on a clamped log
// scale only; exact sizes are always given as numbers in the page's details panel.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { clamp, createStage, damp, easeInOutCubic, type Quality } from "./kit";

export type NodeKind = "pc" | "drive" | "folder" | "file" | "more" | "note";

export interface NodeSpec {
  id: string;
  kind: NodeKind;
  label: string;
  sub: string;
  color: string;
  /** 0 to 1, from the size on a log scale. Only changes thickness, within fixed limits. */
  weight: number;
  enterable: boolean;
  /** Share used, for drives and This PC. */
  usage?: number;
}

export interface SpaceOptions {
  quality: Quality;
  fpsCap: number;
  reducedMotion: boolean;
  background: string;
  line: string;
  ink: string;
  dim: string;
  faint: string;
  onHover(id: string | null): void;
  onPick(id: string): void;
}

export interface Space {
  show(nodes: NodeSpec[], transition: "in" | "out" | "none", anchor?: string | null): void;
  setFocus(id: string | null): void;
  dispose(): void;
}

const MOVE_MS = 950;
// Eye level with the scene: no looking up or down at the objects.
const CAMERA = new THREE.Vector3(0, 2.6, 10.5);
const LOOK = new THREE.Vector3(0, 2.6, -3);

/** Positions for `n` objects: tiers of 3, 4, 5... rising and receding, gently curved toward the viewer. Each tier
 * rises enough that the one in front doesn't hide it from the level camera. */
export function slots(n: number, spacing = 2.35): THREE.Vector3[] {
  if (n === 1) return [new THREE.Vector3(0, 1.6, 0)];
  const out: THREE.Vector3[] = [];
  let k = 0;
  while (out.length < n) {
    const cap = 3 + k;
    const count = Math.min(cap, n - out.length);
    for (let j = 0; j < count; j += 1) {
      const x = (j - (count - 1) / 2) * spacing;
      out.push(new THREE.Vector3(x, 0.75 + k * 1.5, -k * 2.7 - x * x * 0.035));
    }
    k += 1;
  }
  return out;
}

function cardTexture(spec: NodeSpec, ink: string, dim: string, faint: string): THREE.CanvasTexture {
  const w = 512;
  const h = spec.kind === "pc" ? 640 : 300;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const draw = () => {
    const g = c.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, w, h);
    const sans = '"Schibsted Grotesk Variable", "Segoe UI", sans-serif';
    g.fillStyle = spec.color;
    g.fillRect(28, 30, 46, 6);
    let y = 58;
    g.textBaseline = "top";
    if (spec.kind === "pc") {
      g.font = `640 74px ${sans}`;
      g.fillStyle = ink;
      g.fillText("THIS PC", 28, y, w - 56);
      y += 100;
    } else {
      g.font = `600 ${spec.label.length > 16 ? 46 : 56}px ${sans}`;
      g.fillStyle = spec.kind === "note" || spec.kind === "more" ? dim : ink;
      let name = spec.label;
      while (g.measureText(name).width > w - 56 && name.length > 4) name = `${name.slice(0, -2)}…`;
      g.fillText(name, 28, y);
      y += 72;
    }
    g.font = `500 42px ${sans}`;
    g.fillStyle = dim;
    g.fillText(spec.sub, 28, y, w - 56);
    y += 54;
    if (spec.usage != null) {
      g.fillStyle = faint;
      g.globalAlpha = 0.35;
      g.fillRect(28, y + 8, w - 56, 14);
      g.globalAlpha = 1;
      g.fillStyle = spec.usage > 0.9 ? "#ec6a55" : spec.color;
      g.fillRect(28, y + 8, (w - 56) * clamp(spec.usage, 0, 1), 14);
    }
    tex.needsUpdate = true;
  };
  draw();
  void document.fonts?.ready.then(draw);
  return tex;
}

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
uniform float uShift;
varying vec3 vWorld;
float grid(vec2 p) {
  vec2 g = abs(fract(p - 0.5) - 0.5) / fwidth(p);
  return 1.0 - min(min(g.x, g.y), 1.0);
}
void main() {
  vec2 q = vWorld.xz + vec2(0.0, uShift);
  float l = max(grid(q / 1.5) * 0.3, grid(q / 6.0) * 0.55);
  float fade = smoothstep(34.0, 4.0, length(vWorld.xz - vec2(0.0, 2.0)));
  gl_FragColor = vec4(uLine * l * fade, l * fade);
}`;

/** Frees a level's materials and label textures. The box, edge and plane geometries are shared and kept. */
function disposeLevel(root: THREE.Object3D) {
  root.traverse((o) => {
    const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (!mat) return;
    (mat as THREE.MeshBasicMaterial).map?.dispose();
    mat.dispose();
  });
}

interface Node {
  spec: NodeSpec;
  group: THREE.Group;
  body: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  edgeMat: THREE.LineBasicMaterial;
  labelMat: THREE.MeshBasicMaterial;
  slot: THREE.Vector3;
  start: THREE.Vector3;
  end: THREE.Vector3;
  glow: number;
  lift: number;
  delay: number;
}

interface Level {
  root: THREE.Group;
  nodes: Node[];
  mode: "enter-in" | "enter-out" | "leave-in" | "leave-out" | "steady";
  started: number;
}

export function createSpace(host: HTMLElement, opts: SpaceOptions): Space {
  const stage = createStage(host, { quality: opts.quality, fpsCap: opts.fpsCap, background: opts.background, fov: 50 });
  const { scene, camera, canvas } = stage;
  const bg = new THREE.Color(opts.background);
  scene.fog = new THREE.FogExp2(bg, 0.03);
  scene.add(new THREE.HemisphereLight(0xd8d2c4, 0x0e1214, 1.15));
  const key = new THREE.DirectionalLight(0xffffff, 0.75);
  key.position.set(4, 9, 8);
  scene.add(key);
  camera.position.copy(CAMERA);
  camera.lookAt(LOOK);

  const floorMat = new THREE.ShaderMaterial({ vertexShader: floorVertex, fragmentShader: floorFragment, uniforms: { uLine: { value: new THREE.Color(opts.line) }, uShift: { value: 0 } }, transparent: true, depthWrite: false });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), floorMat);
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  // Rounded to match the app's cards; the 40 degree threshold keeps the outline off the rounding's facets.
  const box = new RoundedBoxGeometry(1, 1, 1, 3, 0.1);
  const edges = new THREE.EdgesGeometry(box, 40);
  const plane = new THREE.PlaneGeometry(1, 1);

  const size = (k: NodeKind, weight: number): [number, number, number] => {
    switch (k) {
      case "pc":
        return [2.1, 3.0, 1.1];
      case "drive":
        return [2.6, 1.4, 0.55];
      case "folder":
        return [1.95, 1.15, 0.14 + 0.5 * clamp(weight, 0, 1)];
      case "file":
        return [1.6, 0.95, 0.06];
      default:
        return [1.95, 1.15, 0.06];
    }
  };

  const build = (specs: NodeSpec[]): Level => {
    const root = new THREE.Group();
    const positions = slots(specs.length, Math.max(...specs.map((x) => size(x.kind, x.weight)[0]), 1.95) + 0.4);
    // Short layouts sit at eye level instead of low in the view; tall ones already span it.
    const ys = positions.map((p) => p.y);
    const raise = Math.max(0, CAMERA.y - (Math.min(...ys) + Math.max(...ys)) / 2);
    for (const p of positions) p.y += raise;
    const nodes = specs.map((spec, i) => {
      const [w, h, d] = size(spec.kind, spec.weight);
      const color = new THREE.Color(spec.color);
      const group = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({
        color: spec.kind === "file" || spec.kind === "note" || spec.kind === "more" ? 0x192024 : 0x222a2f,
        metalness: 0.45,
        roughness: 0.5,
        emissive: color,
        emissiveIntensity: spec.kind === "note" || spec.kind === "more" ? 0.02 : 0.07,
        transparent: true,
      });
      const body = new THREE.Mesh(box, bodyMat);
      body.scale.set(w, h, d);
      body.userData.id = spec.id;
      group.add(body);
      const edgeMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.35 });
      const outline = new THREE.LineSegments(edges, edgeMat);
      outline.scale.copy(body.scale);
      group.add(outline);
      if (spec.kind === "folder") {
        const tab = new THREE.Mesh(box, bodyMat);
        tab.scale.set(0.62, 0.16, d);
        tab.position.set(-w / 2 + 0.31, h / 2 + 0.08, 0);
        group.add(tab);
      }
      const labelMat = new THREE.MeshBasicMaterial({ map: cardTexture(spec, opts.ink, opts.dim, opts.faint), transparent: true, depthWrite: false });
      const label = new THREE.Mesh(plane, labelMat);
      const lh = spec.kind === "pc" ? 2.6 : h - 0.08;
      label.scale.set(w - 0.1, spec.kind === "pc" ? lh : lh, 1);
      label.position.set(0, 0, d / 2 + 0.006);
      group.add(label);
      const slot = positions[i];
      group.position.copy(slot);
      group.lookAt(CAMERA.x, slot.y, CAMERA.z);
      // A slight turn shows each object's side and thickness instead of a flat face.
      group.rotateY(slot.x > 0.5 ? 0.2 : slot.x < -0.5 ? -0.2 : -0.24);
      root.add(group);
      return { spec, group, body, bodyMat, edgeMat, labelMat, slot, start: slot.clone(), end: slot.clone(), glow: 0, lift: 0, delay: Math.min(i, 24) * 22 };
    });
    scene.add(root);
    return { root, nodes, mode: "steady", started: performance.now() };
  };

  let current: Level | null = null;
  let leaving: Level | null = null;
  let focus: string | null = null;
  let hovered: string | null = null;
  let shift = 0;
  let shiftFrom = 0;
  let shiftTo = 0;

  const setOpacity = (n: Node, a: number) => {
    n.bodyMat.opacity = a;
    n.edgeMat.opacity = (0.3 + n.glow * 0.7) * a;
    n.labelMat.opacity = a;
    n.group.visible = a > 0.01;
  };

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const pick = (e: PointerEvent | MouseEvent): string | null => {
    if (!current || current.mode === "leave-in" || current.mode === "leave-out") return null;
    const r = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(current.nodes.map((n) => n.body), false)[0];
    return hit ? (hit.object.userData.id as string) : null;
  };
  // Hover follows pointer movement only, so the view shifting under a still pointer doesn't change the focus.
  const onMove = (e: PointerEvent) => {
    const id = pick(e);
    if (id !== hovered) {
      hovered = id;
      canvas.style.cursor = id ? "pointer" : "";
      opts.onHover(id);
    }
  };
  const onLeave = () => {
    if (hovered) opts.onHover(null);
    hovered = null;
    canvas.style.cursor = "";
  };
  const onClick = (e: MouseEvent) => {
    const id = pick(e);
    if (id) opts.onPick(id);
  };
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("click", onClick);

  const toward = new THREE.Vector3();
  stage.run((_t, dt) => {
    const now = performance.now();

    for (const level of [leaving, current]) {
      if (!level) continue;
      const moving = level.mode !== "steady";
      for (const n of level.nodes) {
        const k = moving ? (opts.reducedMotion ? 1 : clamp((now - level.started - n.delay) / MOVE_MS, 0, 1)) : 1;
        const e = easeInOutCubic(k);
        const want = n.spec.id === focus && level === current ? 1 : 0;
        n.glow = opts.reducedMotion ? want : damp(n.glow, want, 10, dt);
        n.lift = opts.reducedMotion ? want * 0.5 : damp(n.lift, want * 0.5, 9, dt);
        if (moving) n.group.position.lerpVectors(n.start, n.end, e);
        else n.group.position.copy(n.slot);
        // The focused object steps forward along the direction it faces.
        toward.set(0, 0, 1).applyQuaternion(n.group.quaternion).multiplyScalar(n.lift);
        n.group.position.add(toward);
        const scale = level.mode === "enter-in" ? 0.15 + 0.85 * e : level.mode === "leave-out" ? 1 - 0.85 * e : 1;
        n.group.scale.setScalar(scale * (1 + n.glow * 0.04));
        const alpha = level.mode === "enter-in" || level.mode === "enter-out" ? e : level.mode === "leave-in" || level.mode === "leave-out" ? 1 - e : 1;
        n.bodyMat.emissiveIntensity = (n.spec.kind === "note" || n.spec.kind === "more" ? 0.02 : 0.06) + n.glow * 0.1;
        setOpacity(n, alpha);
      }
      if (moving && now - level.started > MOVE_MS + 24 * 22) {
        if (level === leaving) {
          scene.remove(level.root);
          disposeLevel(level.root);
          leaving = null;
        } else {
          level.mode = "steady";
        }
      }
    }
    const ks = clamp((now - (current?.started ?? 0)) / MOVE_MS, 0, 1);
    shift = opts.reducedMotion ? shiftTo : shiftFrom + (shiftTo - shiftFrom) * easeInOutCubic(ks);
    floorMat.uniforms.uShift.value = shift;
  });

  return {
    show(specs, transition, anchor) {
      const anchorNode = current?.nodes.find((n) => n.spec.id === anchor);
      const anchorPos = anchorNode ? anchorNode.group.position.clone() : new THREE.Vector3(0, 1.6, -2);
      if (leaving) {
        scene.remove(leaving.root);
        disposeLevel(leaving.root);
        leaving = null;
      }
      const now = performance.now();
      if (current && transition !== "none") {
        leaving = current;
        leaving.mode = transition === "in" ? "leave-in" : "leave-out";
        leaving.started = now;
        for (const n of leaving.nodes) {
          n.start.copy(n.group.position);
          n.delay = 0;
          // Going in, everything passes the viewer, the chosen object last and closest; going out, it all recedes into one point.
          if (transition === "in") n.end.copy(n === anchorNode ? CAMERA.clone().add(new THREE.Vector3(0, -0.8, -0.5)) : n.slot.clone().add(new THREE.Vector3(n.slot.x * 0.8, 0, 13)));
          else n.end.set(0, 2.2, -16);
        }
      } else if (current) {
        scene.remove(current.root);
        disposeLevel(current.root);
      }
      current = build(specs);
      current.mode = transition === "in" ? "enter-in" : transition === "out" ? "enter-out" : "steady";
      current.started = now;
      for (const n of current.nodes) {
        n.end.copy(n.slot);
        if (transition === "in") n.start.copy(anchorPos).add(new THREE.Vector3(0, 0, -6));
        else if (transition === "out") n.start.copy(n.slot).add(new THREE.Vector3(0, 0.6, 11));
        else n.start.copy(n.slot);
        n.group.position.copy(n.start);
        setOpacity(n, transition === "none" ? 1 : 0);
      }
      shiftFrom = shift;
      shiftTo = shift + (transition === "in" ? 12 : transition === "out" ? -12 : 0);
      // A refresh of the same level keeps the pointed-at object; moving to another level drops it.
      if (transition !== "none" && hovered) {
        hovered = null;
        opts.onHover(null);
      }
    },
    setFocus(id) {
      focus = id;
    },
    dispose() {
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("click", onClick);
      stage.dispose();
    },
  };
}
