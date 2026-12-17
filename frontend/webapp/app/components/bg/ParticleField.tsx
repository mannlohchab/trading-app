import { useEffect, useRef } from "react";

/**
 * The landing site's particle field (landing/src/components/Field.tsx), shared by the sign-in pages
 * and the app. One set of WebGL particles holds five formations and morphs between them: a flowing
 * price terrain, a candlestick chart, a deep field, streams of price paths, and a vortex. The page
 * picks the formation (`scene`) and how bright it is (`dim`); changing either eases over about a
 * second, so moving between pages morphs the background the way scrolling does on the landing site.
 *
 * three.js loads after the page has rendered. Rendering pauses while the tab is hidden and while
 * `dim` is 0 (pages whose content covers the screen). Reduced motion draws still frames only.
 * Without WebGL the page background shows on its own.
 */

export type FieldScene = "terrain" | "candles" | "deep" | "stream" | "vortex";
const SCENES: FieldScene[] = ["terrain", "candles", "deep", "stream", "vortex"];

/** Particle colours, 0-255. `accent` and `hi` follow the theme; up/down never change. */
export type FieldColors = { accent: [number, number, number]; hi: [number, number, number]; light?: boolean };

const UP = [22, 224, 160];
const DOWN = [255, 90, 95];
// Light pages: darker up/down so they read on white.
const UP_LIGHT = [9, 122, 82];
const DOWN_LIGHT = [214, 31, 51];

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Value noise, as landing/src/components/viz/core.ts, for the candle series.
function hash(n: number) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise(x: number) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i) * (1 - u) + hash(i + 1) * u;
}
function fbm(x: number, oct = 4) {
  let amp = 0.5;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < oct; o++) {
    sum += amp * noise(x);
    norm += amp;
    x = x * 2.03 + 17.1;
    amp *= 0.5;
  }
  return sum / norm;
}

const VERT = /* glsl */ `
uniform float uTime;
uniform float uW0;
uniform float uW1;
uniform float uW2;
uniform float uW3;
uniform float uW4;
uniform float uDim;
uniform float uPx;
uniform vec3 uAccent;
uniform vec3 uHi;
uniform vec3 uUp;
uniform vec3 uDown;
uniform vec3 uInk;

attribute vec3 aP1;
attribute vec3 aP2;
attribute vec3 aP3;
attribute vec3 aP4;
attribute vec4 aTone;
attribute float aSeed;

varying vec3 vColor;
varying float vAlpha;

float hgt(vec2 p, float t) {
  return sin(p.x * 0.16 + t * 0.5) * 1.3
       + sin(p.y * 0.13 - t * 0.4) * 1.6
       + sin((p.x + p.y) * 0.07 + t * 0.3) * 1.1
       + sin(p.x * 0.045 - p.y * 0.06 + t * 0.2) * 2.4;
}

vec3 tone(float k) {
  if (k < 0.5) return uAccent;
  if (k < 1.5) return uHi;
  if (k < 2.5) return uUp;
  if (k < 3.5) return uDown;
  return uInk;
}

void main() {
  float t = uTime;

  // 0: price terrain, rows flowing toward the viewer
  float span = 82.0;
  float zf = mod(position.z + 70.0 + t * 2.4, span);
  vec3 p0 = vec3(position.x, 0.0, zf - 70.0);
  float h0 = hgt(vec2(p0.x, p0.z - t * 2.4), t * 0.25);
  p0.y = -8.0 + h0 * 1.25;
  float e0 = smoothstep(0.0, 14.0, zf) * (1.0 - smoothstep(span - 8.0, span, zf));
  vec3 c0 = mix(uAccent * 0.22, uAccent, smoothstep(-5.0, 4.5, h0));
  c0 = mix(c0, uHi, smoothstep(3.4, 5.6, h0));

  // 1: candlestick chart
  vec3 p1 = aP1;
  p1.y += sin(t * 0.7 + aP1.x * 0.3) * 0.14;
  vec3 c1 = tone(aTone.x);

  // 2: deep field
  vec3 p2 = aP2;
  p2.y += sin(t * 0.2 + aSeed * 40.0) * 0.7;
  p2.x += cos(t * 0.15 + aSeed * 23.0) * 0.5;
  float e2 = 0.45 + 0.55 * sin(t * 1.3 + aSeed * 90.0);
  vec3 c2 = tone(aTone.y);

  // 3: streams of price paths, flowing left to right
  vec3 p3 = aP3;
  float sp = 1.6 + fract(aP3.z * 0.37) * 3.2;
  p3.x = mod(aP3.x + t * sp + 55.0, 110.0) - 55.0;
  float e3 = smoothstep(-55.0, -44.0, p3.x) * (1.0 - smoothstep(44.0, 55.0, p3.x));
  vec3 c3 = tone(aTone.z);

  // 4: vortex
  vec3 p4 = aP4;
  float r = length(p4.xz);
  float ang = t * 0.18 * (1.8 - r / 34.0);
  float cs = cos(ang);
  float sn = sin(ang);
  p4.xz = mat2(cs, -sn, sn, cs) * p4.xz;
  float tc = cos(1.04);
  float ts = sin(1.04);
  p4.yz = mat2(tc, -ts, ts, tc) * p4.yz;
  p4 += vec3(0.0, 0.5, -24.0);
  vec3 c4 = tone(aTone.w) * (0.75 + 0.6 * (1.0 - smoothstep(0.0, 22.0, r)));

  vec3 pos = p0 * uW0 + p1 * uW1 + p2 * uW2 + p3 * uW3 + p4 * uW4;
  vColor = c0 * uW0 + c1 * uW1 + c2 * uW2 + c3 * uW3 + c4 * uW4;
  float a = e0 * uW0 + uW1 + e2 * uW2 + e3 * uW3 + uW4;
  float size = (uW0 * 1.35 + uW1 * 1.3 + uW2 * 1.1 + uW3 * 1.1 + uW4 * 1.3) * (0.6 + aSeed * 0.9);

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = max(1.0, uPx * size * (34.0 / -mv.z));
  vAlpha = a * uDim * smoothstep(104.0, 60.0, -mv.z) * smoothstep(0.5, 5.0, -mv.z);
}
`;

const FRAG = /* glsl */ `
precision mediump float;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float m = smoothstep(0.5, 0.05, d);
  gl_FragColor = vec4(vColor, m * vAlpha * 0.95);
}
`;

export function ParticleField({
  scene = "terrain",
  dim = 1,
  colors,
  className = "",
  maxDpr = 2,
}: {
  scene?: FieldScene;
  /** Brightness, 0-1. 0 fades the field out and then stops rendering. */
  dim?: number;
  colors: FieldColors;
  className?: string;
  /** Cap on device pixels per CSS pixel (lower is cheaper on big screens). */
  maxDpr?: number;
}) {
  const mount = useRef<HTMLDivElement>(null);
  // Read every frame, so changing scene, brightness or colours never rebuilds the field.
  const live = useRef({ scene, dim, colors });
  live.current = { scene, dim, colors };
  const wake = useRef<() => void>(() => {});

  useEffect(() => {
    wake.current();
  }, [scene, dim, colors]);

  useEffect(() => {
    const el = mount.current;
    if (!el) return;
    let disposed = false;
    let cleanup = () => {};

    void import("three").then((THREE) => {
      if (disposed) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const narrow = window.innerWidth < 760;
      const rnd = mulberry32(11);

      let renderer: InstanceType<typeof THREE.WebGLRenderer>;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: "high-performance" });
      } catch {
        return;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, narrow ? 1.5 : maxDpr);
      renderer.setPixelRatio(dpr);
      renderer.setSize(el.clientWidth || window.innerWidth, el.clientHeight || window.innerHeight);
      renderer.setClearColor(0x000000, 0);
      el.appendChild(renderer.domElement);

      const scene3 = new THREE.Scene();
      const aspect = () => (el.clientWidth || window.innerWidth) / (el.clientHeight || window.innerHeight);
      const camera = new THREE.PerspectiveCamera(58, aspect(), 0.1, 220);
      camera.position.set(0, 6, 24);
      camera.lookAt(0, -1, -25);

      // ── formations (the landing page's, unchanged) ──────────
      const rows = narrow ? 46 : 78;
      const cols = narrow ? 150 : 205;
      const n = rows * cols;
      const p0 = new Float32Array(n * 3);
      const p1 = new Float32Array(n * 3);
      const p2 = new Float32Array(n * 3);
      const p3 = new Float32Array(n * 3);
      const p4 = new Float32Array(n * 3);
      const tones = new Float32Array(n * 4);
      const seeds = new Float32Array(n);

      const K = narrow ? 22 : 46;
      const chartW = narrow ? 30 : 78;
      const P = (i: number) => (fbm(i * 0.035) - 0.5) * 44 + (fbm(i * 0.23 + 40) - 0.5) * 7;
      const candles: { x: number; o: number; c: number; hi: number; lo: number }[] = [];
      let mean = 0;
      for (let k = 0; k < K; k++) mean += P(k * 3);
      mean /= K;
      for (let k = 0; k < K; k++) {
        const o = (P(k * 3) - mean) * 0.5 + 2;
        const c = (P(k * 3 + 3) - mean) * 0.5 + 2;
        const wick = 0.5 + rnd() * 1.6;
        candles.push({ x: (k / (K - 1) - 0.5) * chartW, o, c, hi: Math.max(o, c) + wick * rnd(), lo: Math.min(o, c) - wick * rnd() });
      }

      const L = 26;
      const lines = Array.from({ length: L }, (_, l) => ({
        y: (l / (L - 1) - 0.5) * 34 + (rnd() - 0.5) * 2,
        z: -8 - rnd() * 44,
        a1: 0.8 + rnd() * 1.8,
        a2: 0.3 + rnd() * 0.9,
        a3: 0.1 + rnd() * 0.35,
        f1: 1 + Math.floor(rnd() * 3),
        f2: 4 + Math.floor(rnd() * 4),
        f3: 9 + Math.floor(rnd() * 8),
        ph: rnd() * 6.28,
        tone: rnd() < 0.62 ? 0 : rnd() < 0.5 ? 4 : rnd() < 0.5 ? 1 : 3,
      }));

      const vScale = narrow ? 0.55 : 1;
      const bodyW = (chartW / K) * 0.56;

      for (let i = 0; i < n; i++) {
        const r = Math.floor(i / cols);
        const c = i % cols;
        seeds[i] = rnd();

        p0[i * 3] = (c / (cols - 1) - 0.5) * (narrow ? 60 : 100);
        p0[i * 3 + 2] = -70 + (r / (rows - 1)) * 82;

        const cd = candles[i % K];
        const up = cd.c >= cd.o;
        if (rnd() < 0.74) {
          const top = Math.max(cd.o, cd.c);
          const bot = Math.min(cd.o, cd.c);
          const h = Math.max(0.45, top - bot);
          p1[i * 3] = cd.x + (rnd() - 0.5) * bodyW;
          p1[i * 3 + 1] = bot + rnd() * h;
          p1[i * 3 + 2] = -22 + (rnd() - 0.5) * 0.7;
        } else {
          p1[i * 3] = cd.x + (rnd() - 0.5) * 0.06;
          p1[i * 3 + 1] = cd.lo + rnd() * (cd.hi - cd.lo);
          p1[i * 3 + 2] = -22;
        }
        tones[i * 4] = up ? 2 : 3;

        p2[i * 3] = (rnd() - 0.5) * 130;
        p2[i * 3 + 1] = (rnd() - 0.5) * 76;
        p2[i * 3 + 2] = -84 + rnd() * 92;
        const q = rnd();
        tones[i * 4 + 1] = q < 0.1 ? 0 : q < 0.14 ? 1 : 4;

        const ln = lines[i % L];
        const x = (rnd() - 0.5) * 110;
        const w = (x / 110) * Math.PI * 2;
        p3[i * 3] = x;
        p3[i * 3 + 1] = ln.y + Math.sin(w * ln.f1 + ln.ph) * ln.a1 + Math.sin(w * ln.f2 + ln.ph * 2) * ln.a2 + Math.sin(w * ln.f3 + ln.ph * 3) * ln.a3;
        p3[i * 3 + 2] = ln.z;
        tones[i * 4 + 2] = ln.tone;

        const rad = (2 + Math.pow(rnd(), 0.55) * 30) * vScale;
        const ang = ((i % 3) * Math.PI * 2) / 3 + (rad / vScale) * 0.28 + (rnd() - 0.5) * 0.9;
        p4[i * 3] = Math.cos(ang) * rad;
        p4[i * 3 + 1] = (rnd() - 0.5) * 1.8 * Math.exp(-rad / (20 * vScale));
        p4[i * 3 + 2] = Math.sin(ang) * rad;
        const v = rnd();
        tones[i * 4 + 3] = v < 0.6 ? 0 : v < 0.76 ? 1 : 4;
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(p0, 3));
      geo.setAttribute("aP1", new THREE.BufferAttribute(p1, 3));
      geo.setAttribute("aP2", new THREE.BufferAttribute(p2, 3));
      geo.setAttribute("aP3", new THREE.BufferAttribute(p3, 3));
      geo.setAttribute("aP4", new THREE.BufferAttribute(p4, 3));
      geo.setAttribute("aTone", new THREE.BufferAttribute(tones, 4));
      geo.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));

      const uniforms = {
        uTime: { value: 3 },
        uW0: { value: 1 },
        uW1: { value: 0 },
        uW2: { value: 0 },
        uW3: { value: 0 },
        uW4: { value: 0 },
        uDim: { value: 0 },
        uPx: { value: 2.1 * dpr },
        uAccent: { value: new THREE.Vector3() },
        uHi: { value: new THREE.Vector3() },
        uUp: { value: new THREE.Vector3() },
        uDown: { value: new THREE.Vector3() },
        uInk: { value: new THREE.Vector3() },
      };
      const mat = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      });
      const points = new THREE.Points(geo, mat);
      points.frustumCulled = false;
      scene3.add(points);

      const set = (v: InstanceType<typeof THREE.Vector3>, c: number[]) => v.set(c[0] / 255, c[1] / 255, c[2] / 255);
      let lightMode: boolean | undefined;
      const applyColors = () => {
        const { accent, hi, light = false } = live.current.colors;
        set(uniforms.uAccent.value, accent);
        set(uniforms.uHi.value, hi);
        set(uniforms.uUp.value, light ? UP_LIGHT : UP);
        set(uniforms.uDown.value, light ? DOWN_LIGHT : DOWN);
        set(uniforms.uInk.value, light ? [70, 76, 86] : [184, 199, 194]);
        // Adding light onto a white page would vanish, so light pages draw ordinary dots.
        if (light !== lightMode) {
          lightMode = light;
          mat.blending = light ? THREE.NormalBlending : THREE.AdditiveBlending;
          mat.needsUpdate = true;
        }
      };

      // Start in the page's own formation instead of morphing in from the terrain.
      const start = Math.max(0, SCENES.indexOf(live.current.scene));
      const w = [0, 0, 0, 0, 0];
      w[start] = 1;

      const target = { x: 0, y: 0 };
      const cur = { x: 0, y: 0 };
      const onMove = (e: PointerEvent) => {
        target.x = (e.clientX / window.innerWidth - 0.5) * 2;
        target.y = (e.clientY / window.innerHeight - 0.5) * 2;
      };
      window.addEventListener("pointermove", onMove, { passive: true });

      const clock = new THREE.Clock();
      let raf = 0;
      let running = false;
      let prev = 0;
      let dim = 0;

      const draw = (dt: number, t: number) => {
        const { scene: name, dim: dimTo } = live.current;
        const idx = Math.max(0, SCENES.indexOf(name));
        const k = reduced ? 1 : 1 - Math.exp(-dt * 2.6);
        let sum = 0;
        for (let i = 0; i < 5; i++) {
          w[i] += ((i === idx ? 1 : 0) - w[i]) * k;
          sum += w[i];
        }
        uniforms.uW0.value = w[0] / sum;
        uniforms.uW1.value = w[1] / sum;
        uniforms.uW2.value = w[2] / sum;
        uniforms.uW3.value = w[3] / sum;
        uniforms.uW4.value = w[4] / sum;
        dim += (dimTo - dim) * (reduced ? 1 : 1 - Math.exp(-dt * 1.8));
        uniforms.uDim.value = dim;
        uniforms.uTime.value = t;
        applyColors();

        const ease = reduced ? 1 : 1 - Math.exp(-dt * 2.4);
        cur.x += (target.x - cur.x) * ease;
        cur.y += (target.y - cur.y) * ease;
        camera.position.x = cur.x * 3.2;
        camera.position.y = 6 - cur.y * 1.6;
        camera.lookAt(cur.x * 1.2, -1, -25);
        renderer.render(scene3, camera);
        return Math.abs(dimTo - dim) < 0.003;
      };

      const frame = () => {
        if (!running) return;
        const now = clock.getElapsedTime();
        const dt = Math.min(0.1, now - prev);
        prev = now;
        const settled = draw(dt, 3 + now);
        // Faded out completely: stop until a page asks for the field again.
        if (settled && live.current.dim === 0) {
          running = false;
          return;
        }
        raf = requestAnimationFrame(frame);
      };

      const start_ = () => {
        if (disposed || running || document.visibilityState !== "visible") return;
        if (reduced) {
          draw(1, 3);
          return;
        }
        running = true;
        prev = clock.getElapsedTime();
        raf = requestAnimationFrame(frame);
      };
      wake.current = start_;
      start_();

      const onResize = () => {
        camera.aspect = aspect();
        camera.updateProjectionMatrix();
        renderer.setSize(el.clientWidth || window.innerWidth, el.clientHeight || window.innerHeight);
        if (reduced) draw(1, 3);
      };
      window.addEventListener("resize", onResize);

      const onVis = () => {
        if (document.visibilityState === "visible") start_();
        else {
          running = false;
          cancelAnimationFrame(raf);
        }
      };
      document.addEventListener("visibilitychange", onVis);

      cleanup = () => {
        running = false;
        wake.current = () => {};
        cancelAnimationFrame(raf);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("resize", onResize);
        document.removeEventListener("visibilitychange", onVis);
        geo.dispose();
        mat.dispose();
        renderer.dispose();
        renderer.domElement.remove();
      };
    });

    return () => {
      disposed = true;
      cleanup();
    };
    // maxDpr is read once; the field is built a single time per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <div ref={mount} aria-hidden className={className} />;
}
