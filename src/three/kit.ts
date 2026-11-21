// Shared plumbing for the 3D sections: an owned canvas, a capped renderer, a frame loop that stops while
// the window is hidden, text textures and full disposal. Each scene exists only while its page is shown.
import * as THREE from "three";

export type Quality = "high" | "low";

/** Resolves a CSS custom property to a colour three.js understands. */
export function cssColor(name: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || "#888888";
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

export interface Stage {
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Starts the frame loop. `frame` gets seconds since start and seconds since the last frame. */
  run(frame: (t: number, dt: number) => void): void;
  resize(): void;
  dispose(): void;
}

/**
 * Creates a canvas inside `host` that this stage owns and removes again. A fresh canvas per scene matters:
 * a context forced lost on dispose can't be reused, which broke the scene when React mounted it twice.
 */
export function createStage(host: HTMLElement, opts: { quality: Quality; fpsCap: number; background: string; fov?: number; onResize?: () => void }): Stage {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.className = "absolute inset-0 block h-full w-full";
  host.prepend(canvas);
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: opts.quality === "high", alpha: false, powerPreference: "low-power" });
  } catch (e) {
    canvas.remove();
    throw e;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, opts.quality === "high" ? 1.5 : 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opts.background);
  const camera = new THREE.PerspectiveCamera(opts.fov ?? 55, 1, 0.1, 120);

  let frameId = 0;
  let last = 0;
  let prev = 0;
  const interval = 1000 / Math.max(15, opts.fpsCap);
  const started = performance.now();

  const resize = () => {
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    opts.onResize?.();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  return {
    canvas,
    renderer,
    scene,
    camera,
    run(frame) {
      const tick = (now: number) => {
        frameId = requestAnimationFrame(tick);
        // A hidden window has nothing to paint; skipping keeps the GPU idle.
        // Also idle while the canvas is covered by a page that hides it (visibility: hidden), not only while the window is hidden.
        if (document.hidden || now - last < interval - 1 || canvas.checkVisibility?.({ visibilityProperty: true }) === false) return;
        last = now;
        const dt = prev ? Math.min(0.1, (now - prev) / 1000) : 0;
        prev = now;
        frame((now - started) / 1000, dt);
        renderer.render(scene, camera);
      };
      frameId = requestAnimationFrame(tick);
    },
    resize,
    dispose() {
      cancelAnimationFrame(frameId);
      observer.disconnect();
      disposeTree(scene);
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

/** Frees every geometry, material and texture under `root`. */
export function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) as THREE.Material[];
    for (const mat of mats) {
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
      const uniforms = (mat as THREE.ShaderMaterial).uniforms;
      if (uniforms) for (const u of Object.values(uniforms)) if (u.value instanceof THREE.Texture) u.value.dispose();
      mat.dispose();
    }
  });
}

export interface TextLine {
  text: string;
  size: number;
  weight?: number;
  color: string;
  stretch?: number;
  font?: "sans" | "mono";
}

/** Draws lines of text into a texture. Redrawn once web fonts are ready, so the first frame isn't stuck on a fallback face. */
export function textTexture(lines: TextLine[], width: number, height: number, opts: { align?: "left" | "center"; background?: string; pad?: number } = {}): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const draw = () => {
    const g = c.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, width, height);
    if (opts.background) {
      g.fillStyle = opts.background;
      g.fillRect(0, 0, width, height);
    }
    const pad = opts.pad ?? 16;
    const total = lines.reduce((t, l) => t + l.size * 1.25, 0);
    let y = (height - total) / 2;
    g.textAlign = opts.align ?? "left";
    g.textBaseline = "top";
    for (const l of lines) {
      const family = l.font === "mono" ? '"JetBrains Mono Variable", Consolas, monospace' : '"Schibsted Grotesk Variable", "Segoe UI", sans-serif';
      g.font = `${l.weight ?? 600} ${l.size}px ${family}`;
      g.fillStyle = l.color;
      g.fillText(l.text, opts.align === "center" ? width / 2 : pad, y, width - pad * 2);
      y += l.size * 1.25;
    }
    tex.needsUpdate = true;
  };
  draw();
  void document.fonts?.ready.then(draw);
  return tex;
}

/** Frame-rate independent approach of `current` to `target`. Higher `rate` is faster. */
export const damp = (current: number, target: number, rate: number, dt: number) => current + (target - current) * (1 - Math.exp(-rate * dt));

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
