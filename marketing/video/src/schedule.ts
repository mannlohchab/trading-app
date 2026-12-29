// Single source of timing for picture and sound (plain TS so node can import it).
export const FPS = 60;
export const BEAT = 30; // 120 BPM

export const SCENES = {
  intro: [0, 180],
  logo: [180, 330],
  live: [330, 630],
  indicators: [630, 870],
  draw: [870, 1290],
  grid: [1290, 1470],
  replay: [1470, 1860],
  agent: [1860, 2760],
  tester: [2760, 3240],
  close: [3240, 3570],
} as const;
export const TOTAL = SCENES.close[1];

export type Frame = { file: string; pointer: number[]; click?: boolean; symbol?: string };
export type Takes = Record<string, Frame[]>;
/** A captured frame and the film frame at which it appears. */
export type Cue = { at: number; frame: Frame; fade?: boolean };

const range = (frames: Frame[], start: number, every: number): Cue[] => frames.map((frame, i) => ({ at: start + i * every, frame }));

export function playback(takes: Takes) {
  const S = SCENES;
  const dir = (name: string, frames: Frame[]) => frames.map((f) => ({ ...f, file: `${name}/${f.file}` }));
  const cap = (k: string) => dir("captures", takes[k]);
  const agentTake = (k: string) => dir("agent", takes[k]);

  const live = range(cap("live"), S.live[0], 8);
  const afterLive = S.live[0] + takes.live.length * 8;
  cap("switch").slice(1).forEach((frame, i) => live.push({ at: afterLive + i * 36, frame }));

  const indicators = cap("indicators").map((frame, i) => ({ at: S.indicators[0] + [0, 45, 90, 135, 186][i], frame, fade: true }));

  // Drawing: pointer travel plays fast, each click gets a beat of air.
  let t = S.draw[0] + 16;
  const draw = cap("draw").map((frame) => {
    const cue = { at: t, frame };
    t += frame.click ? 14 : 3;
    return cue;
  });

  const grid = range(cap("grid"), S.grid[0], 11);

  // Replay: still, six candles, the buy, then candle after candle.
  let r = S.replay[0];
  const replay = cap("replay").map((frame, i) => {
    const cue = { at: r, frame };
    r += i === 0 ? 34 : frame.click ? 40 : i < 7 ? 11 : 11;
    return cue;
  });

  // The agent, in the app: type, send, watch it work, read, scroll the result.
  const typing = range(agentTake("typing"), S.agent[0] + 24, 5);
  const sendAt = S.agent[0] + 24 + takes.typing.length * 5 + 26;
  const running = range(agentTake("running"), sendAt, 8);
  running[0].frame.click = true;
  const readAt = sendAt + takes.running.length * 8;
  const scrollFrames = agentTake("scroll");
  const scroll = [{ at: readAt, frame: scrollFrames[0] }, ...range(scrollFrames.slice(1), readAt + 140, 4)];
  const agent: Cue[] = [...typing, ...running, ...scroll];

  const tester = agentTake("tester").map((frame, i) => ({ at: S.tester[0] + [0, 120, 270, 375][i], frame, fade: true }));

  return {
    app: [...live, ...indicators, ...draw, ...grid, ...replay, ...tester],
    agent,
    marks: { typingAt: typing.map((c) => c.at), sendAt, draftAt: sendAt + 6 * 8, testAt: sendAt + 13 * 8, readAt },
  };
}
