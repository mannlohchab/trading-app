import React from "react";
import { AbsoluteFill, Easing, Img, interpolate, random, Sequence, spring, staticFile, useCurrentFrame } from "remotion";
import { Audio } from "@remotion/media";
import { loadFont } from "@remotion/google-fonts/InterTight";
import captures from "./generated/captures.json";
import agent from "./generated/agent.json";
import { Cue, playback, SCENES, Takes, TOTAL, FPS } from "./schedule";

const { fontFamily } = loadFont("normal", { weights: ["400", "500", "600"], subsets: ["latin"] });

const BG = "#07080a";
const INK = "#f4f5f7";
const MUTED = "rgba(244,245,247,0.55)";
const BLUE = "#2f8bff";
const SAND = "#f3d79b";

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const out = Easing.bezier(0.16, 1, 0.3, 1);
const inOut = Easing.bezier(0.65, 0, 0.35, 1);
const tween = (f: number, a: number, b: number, from = 0, to = 1, easing = out) => interpolate(f, [a, b], [from, to], { ...clamp, easing });

const CUES = playback({ ...captures.takes, ...agent.takes } as unknown as Takes);

/* ---------------------------------------------------------------- ground */

const Ground: React.FC = () => {
  const f = useCurrentFrame();
  const drift = Math.sin(f / 260);
  return (
    <AbsoluteFill style={{ background: BG }}>
      <div style={{ position: "absolute", inset: 0, background: `radial-gradient(900px 520px at ${22 + drift * 8}% 0%, rgba(47,139,255,0.20), transparent 70%), radial-gradient(800px 520px at ${84 - drift * 6}% 104%, rgba(243,215,155,0.10), transparent 70%)` }} />
      <div style={{ position: "absolute", inset: 0, backgroundImage: "linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px)", backgroundSize: "96px 96px", maskImage: "radial-gradient(70% 70% at 50% 40%, #000, transparent)", WebkitMaskImage: "radial-gradient(70% 70% at 50% 40%, #000, transparent)" }} />
    </AbsoluteFill>
  );
};

/* ---------------------------------------------------------------- type */

/** Words rise out of a mask, one after another. */
const Words: React.FC<{ text: string; at: number; stagger?: number; style?: React.CSSProperties }> = ({ text, at, stagger = 4, style }) => {
  const f = useCurrentFrame();
  return (
    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "inherit", columnGap: "0.24em", ...style }}>
      {text.split(" ").map((word, i) => {
        const p = tween(f, at + i * stagger, at + i * stagger + 36);
        return (
          <span key={i} style={{ display: "inline-block", overflow: "hidden", paddingBottom: "0.14em", marginBottom: "-0.14em" }}>
            <span style={{ display: "inline-block", transform: `translateY(${(1 - p) * 110}%)`, filter: `blur(${(1 - p) * 8}px)` }}>{word}</span>
          </span>
        );
      })}
    </div>
  );
};

/* ---------------------------------------------------------------- intro */

/** Decorative candles (not market data) that build up behind the opening line. */
const Candles: React.FC = () => {
  const f = useCurrentFrame();
  const n = 46;
  let price = 0;
  return (
    <svg width={1920} height={1080} style={{ position: "absolute", opacity: 0.55 * tween(f, 150, 180, 1, 0, inOut) }}>
      {Array.from({ length: n }, (_, i) => {
        const open = price;
        price += (random(`c${i}`) - 0.4) * 70;
        const close = price;
        const hi = Math.max(open, close) + random(`h${i}`) * 34;
        const lo = Math.min(open, close) - random(`l${i}`) * 34;
        const p = tween(f, i * 2.2, i * 2.2 + 26);
        const x = 80 + i * 39;
        const Y = (v: number) => 930 - v * 0.9;
        const color = close >= open ? "#12a594" : "#e5484d";
        const mid = (Y(open) + Y(close)) / 2;
        const half = (Math.abs(Y(open) - Y(close)) / 2 + 2) * p;
        return (
          <g key={i} opacity={p}>
            <line x1={x + 11} x2={x + 11} y1={mid + (Y(hi) - mid) * p} y2={mid + (Y(lo) - mid) * p} stroke={color} strokeWidth={2} />
            <rect x={x} y={mid - half} width={22} height={half * 2} rx={2} fill={color} />
          </g>
        );
      })}
    </svg>
  );
};

const Intro: React.FC = () => {
  const f = useCurrentFrame();
  const fade = tween(f, 162, 180, 1, 0, inOut);
  return (
    <AbsoluteFill>
      <Candles />
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", top: -150, opacity: fade, color: INK, fontSize: 112, fontWeight: 600, letterSpacing: "-0.045em" }}>
        <Words text="Markets have a language." at={8} style={{ justifyContent: "center" }} />
        <Words text="Learn to read it." at={66} style={{ justifyContent: "center", color: MUTED }} />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const Mark: React.FC<{ size: number }> = ({ size }) => <Img src={staticFile("brand/icon.png")} style={{ width: size, height: size }} />;

const Logo: React.FC = () => {
  const f = useCurrentFrame();
  const pop = spring({ frame: f, fps: FPS, config: { damping: 14, stiffness: 130 } });
  const exit = tween(f, 128, 150, 0, 1, inOut);
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 34, opacity: 1 - exit, transform: `scale(${1 + exit * 0.08})` }}>
      <div style={{ position: "absolute", width: 900, height: 900, borderRadius: "50%", background: "radial-gradient(closest-side, rgba(47,139,255,0.35), transparent)", opacity: pop, top: -20 }} />
      <div style={{ transform: `scale(${pop})`, borderRadius: 44, boxShadow: "0 0 0 1px rgba(255,255,255,0.12), 0 30px 90px rgba(0,0,0,0.6)" }}>
        <Mark size={188} />
      </div>
      <Words text="TradingGurukul" at={14} style={{ color: INK, fontSize: 104, fontWeight: 600, letterSpacing: "-0.04em", justifyContent: "center" }} />
      <Words text="Terminal. AI agent. Backtesting." at={30} stagger={5} style={{ color: MUTED, fontSize: 36, justifyContent: "center" }} />
    </AbsoluteFill>
  );
};

/* ---------------------------------------------------------------- the app window */

const WIN = { w: 1540, h: 866, x: 190, y: 190 };
const K = WIN.w / captures.width; // window px per app CSS px at zoom 1

/** Camera keyframes: [film frame, zoom, focus x, focus y] in app CSS px. */
const CAMERA: [number, number, number, number][] = [
  [330, 1, 800, 450],
  [420, 1, 800, 450],
  [475, 1.75, 1180, 300],
  [515, 1.75, 1180, 300],
  [570, 1, 800, 450],
  [640, 1.02, 780, 450],
  [760, 1.16, 620, 520],
  [869, 1.16, 620, 520],
  [890, 1.02, 800, 450],
  [990, 1.3, 620, 440],
  [1289, 1.38, 700, 420],
  [1290, 1.12, 660, 450],
  [1469, 1, 800, 450],
  [1470, 1, 800, 450],
  [1545, 1.15, 640, 430],
  [1610, 1.42, 560, 650],
  [1660, 1.42, 560, 650],
  [1730, 1.3, 640, 330],
  [1860, 1.42, 720, 320],
  [2760, 1.45, 480, 690],
  [2875, 1.5, 480, 690],
  [2925, 1.55, 470, 660],
  [3020, 1.55, 470, 660],
  [3070, 1.25, 640, 300],
  [3125, 1.25, 640, 300],
  [3160, 1.55, 470, 660],
  [3239, 1.62, 470, 660],
];

const camera = (f: number) => {
  let i = CAMERA.findIndex((k) => k[0] > f);
  if (i === -1) i = CAMERA.length;
  const a = CAMERA[Math.max(0, i - 1)];
  const b = CAMERA[Math.min(CAMERA.length - 1, i)];
  const p = b[0] === a[0] ? 0 : tween(f, a[0], b[0], 0, 1, inOut);
  const z = a[1] + (b[1] - a[1]) * p;
  const fx = a[2] + (b[2] - a[2]) * p;
  const fy = a[3] + (b[3] - a[3]) * p;
  // Keep the capture covering the window.
  const x = Math.min(0, Math.max(WIN.w - WIN.w * z, WIN.w / 2 - fx * K * z));
  const y = Math.min(0, Math.max(WIN.h - WIN.h * z, WIN.h / 2 - fy * K * z));
  return { z, x, y };
};

const Shot: React.FC<{ file: string; opacity?: number }> = ({ file, opacity = 1 }) => (
  <Img src={staticFile(file)} style={{ position: "absolute", width: WIN.w, height: WIN.h, opacity }} />
);

const ALL: Cue[] = CUES.app;
const current = (f: number) => {
  let i = 0;
  while (i + 1 < ALL.length && ALL[i + 1].at <= f) i++;
  return i;
};

const Cursor: React.FC<{ f: number; index: number }> = ({ f, index }) => {
  const cue = ALL[index];
  const next = ALL[index + 1];
  if (f < SCENES.draw[0] || f >= SCENES.draw[1]) return null;
  const [x0, y0] = cue.frame.pointer;
  const [x1, y1] = next?.frame.pointer ?? cue.frame.pointer;
  const p = next ? Math.min(1, Math.max(0, (f - cue.at) / Math.min(4, next.at - cue.at))) : 0;
  const cam = camera(f);
  // The first still of a take has no real pointer position yet: keep the cursor hidden until it moves.
  if (x0 === 800 && y0 === 450) return null;
  const x = (x0 + (x1 - x0) * p) * K * cam.z + cam.x;
  const y = (y0 + (y1 - y0) * p) * K * cam.z + cam.y;
  const click = [...ALL.slice(0, index + 1)].reverse().find((c) => c.frame.click && f - c.at < 24);
  const ring = click ? (f - click.at) / 24 : null;
  return (
    <>
      {ring !== null && click ? (
        <div style={{ position: "absolute", left: click.frame.pointer[0] * K * cam.z + cam.x - 34, top: click.frame.pointer[1] * K * cam.z + cam.y - 34, width: 68, height: 68, borderRadius: "50%", border: `3px solid ${BLUE}`, transform: `scale(${0.3 + ring * 0.9})`, opacity: 1 - ring }} />
      ) : null}
      <svg width={34} height={40} viewBox="0 0 17 20" style={{ position: "absolute", left: x, top: y, filter: "drop-shadow(0 3px 6px rgba(0,0,0,0.55))" }}>
        <path d="M1 1 L1 16 L5 12.5 L8 19 L11 17.8 L8 11.5 L13.5 11.2 Z" fill="#fff" stroke="#111" strokeWidth={1} strokeLinejoin="round" />
      </svg>
    </>
  );
};

const HEADLINES: { from: number; to: number; chapter: string; title: string; sub: string }[] = [
  { from: SCENES.live[0], to: SCENES.live[1], chapter: "01  Terminal", title: "Live crypto markets.", sub: "Binance prices, streaming." },
  { from: SCENES.indicators[0], to: SCENES.indicators[1], chapter: "01  Terminal", title: "Stack your indicators.", sub: "Over 40 built in." },
  { from: SCENES.draw[0], to: SCENES.draw[1], chapter: "01  Terminal", title: "Mark your levels.", sub: "Trend lines, Fibonacci and more." },
  { from: SCENES.grid[0], to: SCENES.grid[1], chapter: "01  Terminal", title: "Four markets.", sub: "One screen." },
  { from: SCENES.replay[0], to: SCENES.replay[1], chapter: "01  Terminal", title: "Replay the past.", sub: "Practise with virtual money." },
  { from: SCENES.tester[0], to: SCENES.tester[1], chapter: "03  Backtest", title: "Or build the rules yourself.", sub: "Test them in the strategy tester." },
];

const Chapter: React.FC<{ label: string; at: number }> = ({ label, at }) => {
  const f = useCurrentFrame();
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, color: "#9cc6ff", fontSize: 21, fontWeight: 600, letterSpacing: "0.16em", textTransform: "uppercase", whiteSpace: "pre", opacity: tween(f, at, at + 24) }}>
      <span style={{ width: 26 * tween(f, at, at + 30), height: 2, background: BLUE }} />
      {label}
    </div>
  );
};

const Headline: React.FC<(typeof HEADLINES)[number]> = ({ from, to, chapter, title, sub }) => {
  const f = useCurrentFrame();
  if (f < from || f >= to) return null;
  const leave = tween(f, to - 16, to, 0, 1, inOut);
  return (
    <div style={{ position: "absolute", left: WIN.x, right: WIN.x, top: 40, height: 122, display: "flex", alignItems: "flex-end", justifyContent: "space-between", opacity: 1 - leave, transform: `translateY(${-leave * 18}px)` }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <Chapter label={chapter} at={from} />
        <Words text={title} at={from + 4} style={{ color: INK, fontSize: 66, fontWeight: 600, letterSpacing: "-0.035em", lineHeight: 1.05 }} />
      </div>
      <Words text={sub} at={from + 16} stagger={3} style={{ color: MUTED, fontSize: 30, paddingBottom: 6 }} />
    </div>
  );
};

/* ---------------------------------------------------------------- the agent, on a phone */

const SCREEN = { w: 400, status: 38, h: 820 }; // the captured app, in CSS px, under a status bar
const PHONE_K = 1.58; // film px per app CSS px

const STEPS: [string, number][] = [
  ["You ask in plain words", SCENES.agent[0] + 24],
  ["It drafts the rules", CUES.marks.draftAt],
  ["It backtests on real candles", CUES.marks.testAt],
  ["It tells you the result, even a loss", CUES.marks.readAt],
];

/** Phone camera: [film frame, extra zoom, app CSS y that sits mid-screen]. */
const PHONE_CAMERA: [number, number, number][] = [
  [SCENES.agent[0], 1, 430],
  [SCENES.agent[0] + 40, 1.06, 560],
  [CUES.marks.sendAt - 10, 1.06, 560],
  [CUES.marks.sendAt + 40, 1.04, 330],
  [CUES.marks.readAt, 1.04, 330],
  [CUES.marks.readAt + 120, 1.1, 320],
  [CUES.marks.readAt + 210, 1.06, 440],
  [SCENES.agent[1], 1.1, 470],
];

const Phone: React.FC = () => {
  const f = useCurrentFrame();
  const [start, end] = SCENES.agent;
  let i = 0;
  while (i + 1 < CUES.agent.length && CUES.agent[i + 1].at <= f) i++;
  const file = CUES.agent[i].frame.file;

  let j = PHONE_CAMERA.findIndex((k) => k[0] > f);
  if (j === -1) j = PHONE_CAMERA.length;
  const a = PHONE_CAMERA[Math.max(0, j - 1)];
  const b = PHONE_CAMERA[Math.min(PHONE_CAMERA.length - 1, j)];
  const p = b[0] === a[0] ? 0 : tween(f, a[0], b[0], 0, 1, inOut);
  const zoom = a[1] + (b[1] - a[1]) * p;
  const focus = a[2] + (b[2] - a[2]) * p;

  const w = SCREEN.w * PHONE_K;
  const h = (SCREEN.h + SCREEN.status) * PHONE_K;
  const enter = spring({ frame: f - start, fps: FPS, config: { damping: 200, stiffness: 70 } });
  const leave = tween(f, end - 20, end, 0, 1, inOut);
  // Pan so the part being talked about stays in view; never leave a gap above or below.
  const height = (h + 24) * zoom;
  const wanted = 540 - (focus + SCREEN.status) * PHONE_K * zoom;
  const top = height > 1000 ? Math.min(40, Math.max(1040 - height, wanted)) : (1080 - height) / 2;
  const tap = f - CUES.marks.sendAt;

  return (
    <div style={{ position: "absolute", left: 1460 - ((w + 24) * zoom) / 2, top: top + (1 - enter) * 900, width: w + 24, height: h + 24, transformOrigin: "0 0", transform: `scale(${zoom})`, opacity: 1 - leave }}>
      <div style={{ position: "absolute", inset: 0, borderRadius: 78, background: "linear-gradient(150deg, #4a5468, #14161c 30%, #0d0e12 70%, #3d3a33)", boxShadow: "0 60px 140px rgba(0,0,0,0.75), 0 0 110px rgba(122,92,255,0.22)" }} />
      <div style={{ position: "absolute", left: 12, top: 12, width: w, height: h, borderRadius: 66, overflow: "hidden", background: "#0c0d12" }}>
        <div style={{ height: SCREEN.status * PHONE_K, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 46px", color: INK, fontSize: 22, fontWeight: 600 }}>
          <span>9:41</span>
          <span style={{ position: "absolute", left: w / 2 - 70, top: 12, width: 140, height: 38, borderRadius: 20, background: "#000" }} />
          <span style={{ width: 36, height: 17, borderRadius: 5, border: "2px solid rgba(255,255,255,0.6)", padding: 2 }}>
            <span style={{ display: "block", width: "80%", height: "100%", borderRadius: 2, background: INK }} />
          </span>
        </div>
        <Img src={staticFile(file)} style={{ display: "block", width: w, height: SCREEN.h * PHONE_K }} />
        {tap >= 0 && tap < 26 ? (
          <div style={{ position: "absolute", left: 359 * PHONE_K - 40, top: (759 + SCREEN.status) * PHONE_K - 40, width: 80, height: 80, borderRadius: "50%", background: "rgba(255,255,255,0.35)", transform: `scale(${0.4 + tap / 26})`, opacity: 1 - tap / 26 }} />
        ) : null}
      </div>
    </div>
  );
};

const AgentScene: React.FC = () => {
  const f = useCurrentFrame();
  const [start, end] = SCENES.agent;
  if (f < start || f >= end) return null;
  const leave = tween(f, end - 20, end, 0, 1, inOut);
  return (
    <AbsoluteFill>
      <div style={{ position: "absolute", width: 1100, height: 1100, left: 900, top: -10, borderRadius: "50%", background: "radial-gradient(closest-side, rgba(122,92,255,0.22), transparent)", opacity: tween(f, start, start + 40) * (1 - leave) }} />
      <div style={{ position: "absolute", left: WIN.x, top: 190, width: 830, opacity: 1 - leave }}>
        <Chapter label="02  AI Agent" at={start} />
        <div style={{ marginTop: 28, fontSize: 82, fontWeight: 600, letterSpacing: "-0.045em", lineHeight: 1.04, color: INK }}>
          <Words text="Ask for a backtest." at={start + 6} />
          <Words text="Get a straight answer." at={start + 30} style={{ color: MUTED }} />
        </div>
        <div style={{ marginTop: 64, display: "grid", gap: 26 }}>
          {STEPS.map(([label, at], i) => {
            const on = tween(f, at, at + 24);
            return (
              <div key={label} style={{ display: "flex", alignItems: "center", gap: 22, fontSize: 34, color: INK, opacity: 0.25 + on * 0.75, transform: `translateX(${(1 - on) * -10}px)` }}>
                <span style={{ width: 46, height: 46, borderRadius: 23, display: "grid", placeItems: "center", fontSize: 20, fontWeight: 600, background: on > 0.5 ? BLUE : "rgba(255,255,255,0.1)" }}>{i + 1}</span>
                {label}
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 56, fontSize: 20, color: "rgba(244,245,247,0.4)", opacity: tween(f, CUES.marks.readAt, CUES.marks.readAt + 30) }}>
          Demo conversation. Backtest run by the app's engine; past results do not predict future ones.
        </div>
      </div>
      <Phone />
    </AbsoluteFill>
  );
};

const AppStage: React.FC<{ start: number; end: number }> = ({ start, end }) => {
  const f = useCurrentFrame();
  if (f < start || f >= end) return null;

  const index = current(f);
  const cue = ALL[index];
  const prev = ALL[Math.max(0, index - 1)];
  const cam = camera(f);
  const enter = spring({ frame: f - start, fps: FPS, config: { damping: 200, stiffness: 70 } });
  const leave = tween(f, end - 20, end, 0, 1, inOut);
  // Each new scene dips in: a short dissolve from the previous picture with a small settle.
  const sceneStart = Object.values(SCENES).map((s) => s[0]).filter((s) => s <= f).pop()!;
  const since = f - sceneStart;
  const settle = sceneStart === start ? 0 : tween(since, 0, 28, 1, 0);
  const fading = cue.fade || (cue.at === sceneStart && since < 16);
  const mix = fading ? tween(f, cue.at, cue.at + 16, 0, 1, inOut) : 1;

  return (
    <>
      {HEADLINES.filter((h) => h.from >= start && h.to <= end).map((h) => (
        <Headline key={h.title} {...h} />
      ))}
      <div style={{ position: "absolute", left: WIN.x, top: WIN.y, width: WIN.w, height: WIN.h, transform: `perspective(2400px) translateY(${(1 - enter) * 700 + leave * 40}px) rotateX(${(1 - enter) * 22}deg) scale(${1 - leave * 0.06 + settle * 0.012})`, opacity: 1 - leave }}>
        <div style={{ position: "absolute", inset: -1, borderRadius: 17, background: `linear-gradient(160deg, rgba(120,180,255,0.55), rgba(255,255,255,0.08) 30%, rgba(255,255,255,0.05) 70%, ${SAND}55)`, boxShadow: "0 50px 130px rgba(0,0,0,0.7), 0 0 90px rgba(47,139,255,0.14)" }} />
        <div style={{ position: "absolute", inset: 0, borderRadius: 16, overflow: "hidden", background: "#0f0f10" }}>
          <div style={{ position: "absolute", transformOrigin: "0 0", transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})` }}>
            {mix < 1 ? <Shot file={prev.frame.file} /> : null}
            <Shot file={cue.frame.file} opacity={mix} />
          </div>
          <Cursor f={f} index={index} />
        </div>
      </div>
    </>
  );
};

/* ---------------------------------------------------------------- close */

const Close: React.FC = () => {
  const f = useCurrentFrame();
  const pop = spring({ frame: f, fps: FPS, config: { damping: 16, stiffness: 110 } });
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", flexDirection: "column", color: INK }}>
      <div style={{ position: "absolute", width: 1300, height: 800, background: "radial-gradient(closest-side, rgba(47,139,255,0.28), transparent)" }} />
      <div style={{ display: "flex", alignItems: "center", gap: 26, transform: `scale(${0.9 + pop * 0.1})`, opacity: pop }}>
        <Mark size={88} />
        <span style={{ fontSize: 54, fontWeight: 600, letterSpacing: "-0.03em" }}>TradingGurukul</span>
      </div>
      <Words text="Learn the market" at={20} style={{ marginTop: 56, fontSize: 122, fontWeight: 600, letterSpacing: "-0.048em", lineHeight: 1.02, justifyContent: "center" }} />
      <Words text="before you risk money." at={40} style={{ fontSize: 122, fontWeight: 600, letterSpacing: "-0.048em", lineHeight: 1.08, justifyContent: "center", color: "#9cc6ff" }} />
      <div style={{ position: "absolute", bottom: 56, fontSize: 21, color: "rgba(244,245,247,0.4)", opacity: tween(f, 90, 130) }}>
        Market data: Binance. Replay trades use virtual money. Nothing here is investment advice.
      </div>
    </AbsoluteFill>
  );
};

export const Film: React.FC = () => {
  const f = useCurrentFrame();
  const seq = (k: keyof typeof SCENES) => ({ from: SCENES[k][0], durationInFrames: SCENES[k][1] - SCENES[k][0] });
  return (
    <AbsoluteFill style={{ fontFamily }}>
      <Ground />
      <Sequence {...seq("intro")}>
        <Intro />
      </Sequence>
      <Sequence {...seq("logo")}>
        <Logo />
      </Sequence>
      <AppStage start={SCENES.live[0]} end={SCENES.replay[1]} />
      <AgentScene />
      <AppStage start={SCENES.tester[0]} end={SCENES.tester[1]} />
      <Sequence {...seq("close")}>
        <Close />
      </Sequence>
      <AbsoluteFill style={{ background: "#000", opacity: tween(f, TOTAL - 24, TOTAL - 1, 0, 1, inOut) }} />
      <Audio src={staticFile("audio/score.wav")} />
    </AbsoluteFill>
  );
};
