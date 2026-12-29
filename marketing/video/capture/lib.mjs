import { chromium } from "playwright";

export const WEB = process.env.WEB_ORIGIN ?? "http://localhost:5411";
const DEMO = { email: "demo@tradinggurukul.test", password: "capture-pass-1234" };

const PAIRS = {
  Majors: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"],
  Movers: ["DOGEUSDT", "ADAUSDT", "AVAXUSDT", "LINKUSDT", "LTCUSDT", "DOTUSDT"],
};

export const workspace = (cells, layout = "1") => ({
  layout,
  cells,
  sync: { symbol: false, tf: false, crosshair: true, time: false, drawings: true, range: false },
  drawings: [],
});

export const cell = (symbol, tf = "1H", indicators = [{ def: "ema", inputs: { length: 20 } }]) => ({
  key: `BINANCE:${symbol}`,
  tf,
  settings: { type: "candles" },
  indicators,
});

let session;

/** Sign in, give the demo account a crypto watchlist and workspace, and open the terminal. */
export async function open({ width = 1600, height = 900, scale = 1, ws = workspace([cell("BTCUSDT")]) } = {}) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: "dark", storageState: session });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Sign in once per run; later windows reuse the cookie (the API rate-limits sign-ins).
  if (session) await page.goto(`${WEB}/`);
  else {
    await page.goto(`${WEB}/login`);
    await page.fill('input[type="email"]', DEMO.email);
    await page.fill('input[type="password"]', DEMO.password);
    await page.click('button[type="submit"]');
    await page.waitForURL(`${WEB}/`, { timeout: 20000 });
    session = await context.storageState();
  }
  await page.waitForSelector("#grid .cell", { timeout: 20000 });
  await page.waitForTimeout(2500); // let the app finish its own first save before replacing it
  await seed(page, ws);
  await page.reload();
  await page.waitForSelector("#grid .cell", { timeout: 20000 });
  await page.waitForTimeout(5000);
  return { browser, context, page, errors };
}

export async function seed(page, ws) {
  await page.evaluate(
    async ({ ws, pairs }) => {
      const { get, post, put } = await import("/js/app/api.js");
      const items = Object.entries(pairs).map(([name, list], i) => ({
        type: "folder", id: `f${i + 1}`, name, items: list.map((s) => ({ key: `BINANCE:${s}` })),
      }));
      const upsert = async (kind, name, data) => {
        const [first] = await get(`/api/docs/${kind}`);
        if (first) await put(`/api/docs/${kind}/${first.id}`, { name, data });
        else await post(`/api/docs/${kind}`, { name, data });
      };
      await upsert("watchlist", "Crypto", { items, columns: ["ltp", "chgp"] });
      await upsert("workspace", "My workspace", ws);
    },
    { ws, pairs: PAIRS },
  );
  await page.waitForTimeout(2000); // the app's debounced autosave must not overwrite the seed
  await page.evaluate(
    async ({ ws }) => {
      const { get, put } = await import("/js/app/api.js");
      const [first] = await get("/api/docs/workspace");
      await put(`/api/docs/workspace/${first.id}`, { name: "My workspace", data: ws });
    },
    { ws },
  );
}
