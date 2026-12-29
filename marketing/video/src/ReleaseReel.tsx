import React from "react";
import { AbsoluteFill, Easing, Img, interpolate, Sequence, staticFile, useCurrentFrame } from "remotion";
import { Audio } from "@remotion/media";

const WHITE = "#f4f6fb";
const BLUE = "#62b4ff";
const MINT = "#74f6d5";
const PINK = "#fa75c8";
const ease = Easing.bezier(0.16, 1, 0.3, 1);
const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const rise = (f: number, start: number, duration = 14) => interpolate(f, [start, start + duration], [50, 0], { ...clamp, easing: ease });
const alpha = (f: number, start: number, end: number) => interpolate(f, [start, start + 9, end - 9, end], [0, 1, 1, 0], clamp);

const Grid: React.FC = () => {
  const f = useCurrentFrame();
  return <AbsoluteFill style={{
    background: "radial-gradient(900px 950px at 64% 34%, #0e2540 0%, #090f1b 53%, #070b12 100%)",
  }}>
    <AbsoluteFill style={{ opacity: 0.26, backgroundImage: "linear-gradient(#6b82a329 1px, transparent 1px), linear-gradient(90deg, #6b82a329 1px, transparent 1px)", backgroundSize: "90px 90px", backgroundPosition: `${-f * 0.15}px ${f * 0.08}px` }} />
    <div style={{ position: "absolute", width: 980, height: 980, left: 100, top: 290, borderRadius: "50%", background: "radial-gradient(circle, #268aff24, transparent 68%)" }} />
  </AbsoluteFill>;
};

const Chart: React.FC<{ opacity?: number }> = ({ opacity = 1 }) => {
  const f = useCurrentFrame();
  const vals = [380, 356, 410, 362, 315, 340, 272, 295, 255, 222, 267, 235, 185, 219, 200, 260, 226, 180, 142, 177, 132, 158, 109, 143, 112, 75, 103, 65, 82, 40, 77, 58];
  return <svg viewBox="0 0 1080 690" width="1080" height="690" style={{ position: "absolute", left: 0, top: 650, opacity }}>
    {vals.map((y, i) => {
      const x = 35 + i * 33;
      const on = interpolate(f, [i * 2, i * 2 + 8], [0, 1], clamp);
      const up = i === 0 || y < vals[i - 1];
      const c = up ? "#1ac7ae" : "#ff5b70";
      return <g key={i} opacity={on}>
        <line x1={x} x2={x} y1={y + 25} y2={y + 98} stroke={c} strokeWidth={3} />
        <rect x={x - 9} y={y + (up ? 44 : 25)} width={18} height={up ? 36 : 46} rx={2} fill={c} />
      </g>;
    })}
    <path d="M0 580 C150 545 230 570 330 465 S520 500 640 348 S820 370 1080 180" fill="none" stroke="#348aff" strokeWidth={5} opacity={0.8} />
  </svg>;
};

const Badge: React.FC<{ label: string; color: string; x: number; y: number; at: number }> = ({ label, color, x, y, at }) => {
  const f = useCurrentFrame();
  const p = interpolate(f, [at, at + 10], [0, 1], { ...clamp, easing: ease });
  return <div style={{ position: "absolute", left: x, top: y, padding: "13px 23px", borderRadius: 28, background: "#101924", color: WHITE, border: `2px solid ${color}`, boxShadow: `0 0 28px ${color}88, inset 0 0 15px ${color}33`, fontSize: 29, fontWeight: 700, transform: `scale(${0.6 + p * 0.4})`, opacity: p }}>{label}</div>;
};

const Header: React.FC<{ eyebrow: string; title: string; sub?: string; at: number }> = ({ eyebrow, title, sub, at }) => {
  const f = useCurrentFrame();
  return <div style={{ position: "absolute", left: 76, right: 76, top: 238, color: WHITE, opacity: interpolate(f, [at, at + 10], [0, 1], clamp), transform: `translateY(${rise(f, at)}px)` }}>
    <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: 5, color: MINT, marginBottom: 27 }}>{eyebrow}</div>
    <div style={{ fontSize: 83, fontWeight: 800, letterSpacing: -4, lineHeight: 1.02, whiteSpace: "pre-line" }}>{title}</div>
    {sub && <div style={{ fontSize: 34, lineHeight: 1.28, color: "#b6c1d4", marginTop: 24 }}>{sub}</div>}
  </div>;
};

const Terminal: React.FC = () => {
  const f = useCurrentFrame();
  const file = f < 60 ? "captures/live-012.png" : f < 80 ? "captures/live-018.png" : "captures/live-023.png";
  const zoom = interpolate(f, [0, 96], [1, 1.13], clamp);
  return <div style={{ position: "absolute", left: 65, top: 685, width: 950, height: 770, border: "2px solid #466b9b", borderRadius: 30, overflow: "hidden", background: "#0b1018", boxShadow: "0 30px 90px #000b, 0 0 60px #2b8dff3b" }}>
    <div style={{ height: 56, background: "#151e2a", display: "flex", alignItems: "center", paddingLeft: 24, gap: 12 }}><span style={{ color: "#ff6c76" }}>●</span><span style={{ color: "#ffd57a" }}>●</span><span style={{ color: MINT }}>●</span><span style={{ color: "#aebdd3", fontSize: 22, marginLeft: 18 }}>TradingGurukul Terminal</span></div>
    <div style={{ height: 714, overflow: "hidden", position: "relative" }}>
      <Img src={staticFile(file)} style={{ position: "absolute", height: 870, width: 1547, maxWidth: "none", left: -240, top: -38, transform: `scale(${zoom})`, transformOrigin: "50% 30%" }} />
    </div>
  </div>;
};

const Phone: React.FC<{ file: string; top?: number }> = ({ file, top = 655 }) => {
  const f = useCurrentFrame();
  const p = interpolate(f, [0, 18], [0, 1], { ...clamp, easing: ease });
  return <div style={{ position: "absolute", left: 213, top, width: 654, height: 1060, border: "5px solid #669bea", borderRadius: 72, background: "#080b11", overflow: "hidden", boxShadow: "0 35px 100px #000d, 0 0 65px #4894ff68", transform: `translateY(${(1 - p) * 120}px) rotate(${(1 - p) * 5}deg)`, opacity: p }}>
    <Img src={staticFile(file)} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top" }} />
  </div>;
};

const Footer: React.FC = () => <div style={{ position: "absolute", bottom: 120, left: 76, right: 76, display: "flex", justifyContent: "space-between", color: "#8d9ab0", fontSize: 24, letterSpacing: 1 }}><span>TRADINGGURUKUL</span><span>EXPLORE · LEARN · PRACTISE</span></div>;

export const ReleaseReel: React.FC = () => {
  const f = useCurrentFrame();
  return <AbsoluteFill style={{ fontFamily: "Inter, Arial, sans-serif", overflow: "hidden" }}>
    <Grid />
    <Audio src={staticFile("audio/reel.wav")} volume={0.88} />
    <Sequence from={0} durationInFrames={72}>
      <AbsoluteFill style={{ opacity: alpha(f, 0, 72) }}>
        <Header eyebrow="INTRODUCING" title={"A better way\nto read markets."} at={4} />
        <Chart />
        <Badge label="MARKETS" color={BLUE} x={104} y={890} at={18} />
        <Badge label="AI INSIGHT" color={PINK} x={550} y={1040} at={31} />
        <Badge label="BACKTEST" color={MINT} x={274} y={1195} at={44} />
      </AbsoluteFill>
    </Sequence>
    <Sequence from={72} durationInFrames={96}>
      <AbsoluteFill>
        <Header eyebrow="01  LIVE MARKETS" title={"See the market\nin motion."} sub="Streaming crypto charts and tools." at={0} />
        <Terminal />
      </AbsoluteFill>
    </Sequence>
    <Sequence from={168} durationInFrames={120}>
      <AbsoluteFill>
        <Header eyebrow="02  AI INSIGHT" title={"Ask. Explore.\nUnderstand."} sub="Turn a trading idea into a test." at={0} />
        <Phone file={f < 220 ? "agent/typing-019.png" : "agent/scroll-014.png"} />
        <div style={{ position: "absolute", left: 275, bottom: 163, color: "#9aa9bf", fontSize: 24 }}>Demo conversation</div>
      </AbsoluteFill>
    </Sequence>
    <Sequence from={288} durationInFrames={72}>
      <AbsoluteFill>
        <Header eyebrow="03  STRATEGY TESTER" title={"Test the idea.\nSee the result."} sub="Historical backtests show the full picture." at={0} />
        <Phone file="agent/scroll-029.png" top={625} />
        <div style={{ position: "absolute", left: 258, bottom: 190, color: "#9aa9bf", fontSize: 23 }}>Example backtest · historical data</div>
      </AbsoluteFill>
    </Sequence>
    <Sequence from={360} durationInFrames={72}>
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
        <div style={{ position: "absolute", width: 780, height: 780, borderRadius: "50%", background: "radial-gradient(circle, #338eff55, transparent 65%)" }} />
        <Img src={staticFile("brand/icon.png")} style={{ width: 200, height: 200, borderRadius: 43, boxShadow: "0 0 80px #3b9fff88", transform: `scale(${interpolate(f, [360, 375], [0.5, 1], { ...clamp, easing: ease })})` }} />
        <div style={{ color: WHITE, fontSize: 77, fontWeight: 800, letterSpacing: -3, marginTop: 48 }}>TradingGurukul</div>
        <div style={{ color: "#a8b9d2", fontSize: 37, marginTop: 24 }}>Explore. Learn. Practise.</div>
        <div style={{ color: MINT, fontSize: 30, fontWeight: 700, letterSpacing: 4, marginTop: 82 }}>THE MARKETS START HERE</div>
      </AbsoluteFill>
    </Sequence>
    <Footer />
  </AbsoluteFill>;
};
