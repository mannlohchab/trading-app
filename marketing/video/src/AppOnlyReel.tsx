import React from "react";
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { Audio } from "@remotion/media";

const WIDTH = 1080;
const HEIGHT = 1920;
const TOTAL = 384;
const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const ease = Easing.bezier(0.2, 0.8, 0.2, 1);

const shots = [
  { at: 0, file: "01-home.png", focusX: 50, focusY: 49 },
  { at: 60, file: "02-market.png", focusX: 50, focusY: 49 },
  { at: 120, file: "02b-bitcoin.png", focusX: 51, focusY: 46 },
  { at: 192, file: "03-insights.png", focusX: 50, focusY: 49 },
  { at: 252, file: "04-calendar.png", focusX: 50, focusY: 49 },
  { at: 312, file: "05-profile.png", focusX: 50, focusY: 49 },
] as const;

export const AppOnlyReel: React.FC = () => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ background: "#090c13", overflow: "hidden" }}>
    <Audio src={staticFile("audio/app-only-reel.wav")} volume={0.9} />
    {shots.map((shot, i) => {
      const next = shots[i + 1]?.at ?? TOTAL;
      if (frame < shot.at || frame >= next + (i === shots.length - 1 ? 0 : 9)) return null;
      const local = frame - shot.at;
      const enter = i === 0 ? 0 : interpolate(local, [0, 9], [WIDTH, 0], { ...clamp, easing: ease });
      const zoom = interpolate(local, [0, next - shot.at + 9], [1, 1.035], clamp);
      return <Img
        key={shot.file}
        src={staticFile(`mobile-reel/${shot.file}`)}
        style={{
          position: "absolute",
          width: WIDTH,
          height: HEIGHT,
          objectFit: "cover",
          objectPosition: `${shot.focusX}% ${shot.focusY}%`,
          transform: `translateX(${enter}px) scale(${zoom})`,
          transformOrigin: `${shot.focusX}% ${shot.focusY}%`,
        }}
      />;
    })}
  </AbsoluteFill>;
};
