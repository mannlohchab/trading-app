// Render review stills from one bundle: [COMP=id] node scripts/stills.mjs <outDir> <scale> <frame> [frame...]
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import path from "node:path";
import fs from "node:fs";

const [outDir, scale, ...rest] = process.argv.slice(2);
const id = process.env.COMP ?? "KlascLaunch";
const frames = rest;
fs.mkdirSync(outDir, { recursive: true });
const serveUrl = await bundle({ entryPoint: path.resolve("src/index.ts") });
const composition = await selectComposition({ serveUrl, id });
for (const f of frames.map(Number)) {
  const t = Date.now();
  await renderStill({ serveUrl, composition, frame: f, output: path.join(outDir, `f${String(f).padStart(4, "0")}.png`), scale: Number(scale), imageFormat: "png" });
  console.log(f, Date.now() - t, "ms");
}
