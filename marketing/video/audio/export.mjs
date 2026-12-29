import { readFileSync } from "node:fs";
import { BEAT, FPS, playback, SCENES } from "../src/schedule.ts";

const load = (f) => JSON.parse(readFileSync(`src/generated/${f}.json`, "utf8")).takes;
const { app, agent, marks } = playback({ ...load("captures"), ...load("agent") });
const cues = [...app, ...agent];
console.log(JSON.stringify({ fps: FPS, beat: BEAT, scenes: SCENES, clicks: cues.filter((c) => c.frame.click).map((c) => c.at), keys: marks.typingAt, steps: [marks.draftAt, marks.testAt, marks.readAt] }));
