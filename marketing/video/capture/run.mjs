// Drives the real terminal and records stills and frame-by-frame takes at 3840×2160.
// Needs the capture server and the web app running (see README.md).
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { open, workspace, cell } from "./lib.mjs";

const OUT = "public/captures";
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync("src/generated", { recursive: true });

const takes = {};
const SCALE = 2.4; // 1600×900 CSS → 3840×2160

/** One take: an ordered list of frames, each with the pointer position it was shot at (CSS px). */
function recorder(page, name) {
  const frames = (takes[name] = []);
  let pointer = [800, 450];
  const shot = async (extra = {}) => {
    const file = `${name}-${String(frames.length).padStart(3, "0")}.png`;
    await page.screenshot({ path: `${OUT}/${file}` });
    frames.push({ file, pointer, ...extra });
  };
  const move = async (x, y, steps = 1, record = true) => {
    const [x0, y0] = pointer;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      pointer = [x0 + (x - x0) * e, y0 + (y - y0) * e];
      await page.mouse.move(...pointer);
      if (record) await shot();
    }
  };
  const tap = async () => {
    await page.mouse.down();
    await page.mouse.up();
  };
  const centre = async (locator) => {
    const b = await locator.boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  return { shot, move, tap, centre, wait: (ms) => page.waitForTimeout(ms) };
}

async function session(opts, fn) {
  const s = await open({ scale: SCALE, ...opts });
  const hide = s.page.locator('[title="Hide favorite drawing tools toolbar"]');
  if (await hide.count()) await hide.first().click();
  await s.page.mouse.move(1590, 890);
  await s.page.waitForTimeout(1200);
  try {
    await fn(s.page);
  } finally {
    if (s.errors.length) console.log("page errors:", s.errors.slice(0, 3));
    await s.browser.close();
  }
}

// 1. The live market: ticks on the watchlist, then switching symbols.
await session({}, async (page) => {
  const r = recorder(page, "live");
  for (let i = 0; i < 24; i++) {
    await r.shot();
    await r.wait(220);
  }
  const sw = recorder(page, "switch");
  await sw.shot();
  for (const symbol of ["ETHUSDT", "SOLUSDT", "BNBUSDT"]) {
    await page.locator("#right").getByText(symbol, { exact: true }).first().click();
    await sw.wait(2500);
    await page.mouse.move(1590, 890);
    await sw.shot({ symbol });
  }
});

// 2. Indicators, stacked one at a time.
const ind = [
  [],
  [{ def: "bb", inputs: {} }],
  [{ def: "bb", inputs: {} }, { def: "rsi", inputs: {} }],
  [{ def: "bb", inputs: {} }, { def: "rsi", inputs: {} }, { def: "macd", inputs: {} }],
  [{ def: "supertrend", inputs: {} }, { def: "rsi", inputs: {} }, { def: "macd", inputs: {} }],
];
await session({ ws: workspace([cell("BTCUSDT", "1H", [])]) }, async (page) => {
  const r = recorder(page, "indicators");
  for (const [i, list] of ind.entries()) {
    if (i) {
      const { seed } = await import("./lib.mjs");
      await seed(page, workspace([cell("BTCUSDT", "1H", list)]));
      await page.reload();
      await page.waitForSelector("#grid .cell");
      await r.wait(4500);
    }
    await r.shot();
  }
});

// 3. Drawing: a trend line, then a Fibonacci retracement.
await session({ ws: workspace([cell("BTCUSDT", "4H", [])]) }, async (page) => {
  const r = recorder(page, "draw");
  const box = await page.locator("#grid .cell").first().boundingBox();
  const at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
  await r.shot();
  for (const [tool, a, b] of [
    ["Trend line", at(0.16, 0.74), at(0.66, 0.3)],
    ["Fib retracement", at(0.5, 0.72), at(0.82, 0.22)],
  ]) {
    const button = page.locator(`#leftbar [title="${tool}"]`).first();
    const [bx, by] = await r.centre(button);
    await r.move(bx, by, 8);
    await button.click();
    await r.shot({ click: true });
    await r.move(...a, 14);
    await r.tap();
    await r.shot({ click: true });
    await r.move(...b, 24);
    await r.tap();
    await r.wait(300);
    await r.shot({ click: true });
  }
});

// 4. Four markets on one screen, ticking.
await session(
  { ws: workspace(["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"].map((s) => cell(s, "1H", [{ def: "bb", inputs: {} }])), "4") },
  async (page) => {
    const r = recorder(page, "grid");
    for (let i = 0; i < 16; i++) {
      await r.shot();
      await r.wait(250);
    }
  },
);

// 5. The chart assistant answers from the bars on screen.
await session({}, async (page) => {
  const r = recorder(page, "assistant");
  await page.locator('[title="Chart assistant"]').click();
  await r.wait(1500);
  await r.shot();
  for (const q of ["What is the trend right now?", "Support and resistance"]) {
    const chip = page.getByText(q, { exact: true }).last();
    const [x, y] = await r.centre(chip);
    await r.move(x, y, 10);
    await chip.click();
    await r.wait(2500);
    await r.shot({ click: true });
  }
});

// 6. A script, added to the chart.
await session({}, async (page) => {
  const r = recorder(page, "script");
  await page.getByText("Script editor", { exact: true }).last().click();
  await r.wait(2500);
  await r.shot();
  const add = page.getByText("Add to chart").first();
  const [x, y] = await r.centre(add);
  await r.move(x, y, 12);
  await add.click();
  await r.wait(3000);
  await r.shot({ click: true });
});

// 7. Bar replay with its virtual-money account.
await session({}, async (page) => {
  const r = recorder(page, "replay");
  await page.locator('[title="Bar replay"]').click();
  await r.wait(1500);
  const box = await page.locator("#grid .cell").first().boundingBox();
  await page.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.4, { steps: 8 });
  await r.wait(400);
  await r.shot();
  await page.mouse.down();
  await page.mouse.up();
  await r.wait(3500);
  await page.mouse.move(1590, 890);
  // One step = one whole candle, so the chart visibly grows.
  await page.locator('.rb-btn[data-a="interval"]').click();
  await r.wait(600);
  await page.getByText(/^(1 hour|1H)$/).last().click();
  await r.wait(800);
  await page.mouse.move(1590, 890);
  if ((await page.locator('.rb-btn[data-a="interval"]').innerText()).trim() === "1m") throw new Error("replay interval did not change");
  const step = page.locator('.rb-btn[data-a="step"]');
  for (let i = 0; i < 6; i++) {
    await r.shot();
    await step.click();
    await r.wait(350);
  }
  await page.getByRole("button", { name: "Buy", exact: true }).first().click();
  await r.wait(1200);
  await r.shot({ click: true });
  for (let i = 0; i < 22; i++) {
    await step.click();
    await r.wait(300);
    await page.mouse.move(1590, 890);
    await r.shot();
  }
});

writeFileSync("src/generated/captures.json", JSON.stringify({ width: 1600, height: 900, takes }, null, 1));
console.log(Object.entries(takes).map(([k, v]) => `${k}:${v.length}`).join(" "));
