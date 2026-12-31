import { describe, expect, test } from "bun:test";
import {
  formingBar, imageColumn, lastClosed, newRowValues, nextTitle, pinPrice, rowChoices, saveShots, shotChoices, shotPrefs, tfShort, withImageColumn,
} from "../../public/terminal/js/app/journal-shot-math.js";
import { toArrays } from "../../public/terminal/js/app/feed.js";

const DAY = 86400, D0 = Date.UTC(2026, 0, 5) / 1000;   // a Monday
/** Minute bars from D0 whose price is the minute's number, so a bar's values say which minutes it was built from. */
const minutes = (n, from = D0) => Array.from({ length: n }, (_, i) => [from + i * 60, i, i + 0.5, i - 0.5, i, 1]);
const roll = (rows, sec) => {
  const out = [];
  for (const r of rows) {
    const t = Math.floor(r[0] / sec) * sec, b = out.at(-1);
    if (b?.[0] === t) { b[2] = Math.max(b[2], r[2]); b[3] = Math.min(b[3], r[3]); b[4] = r[4]; b[5] += r[5]; } else out.push([t, ...r.slice(1)]);
  }
  return out;
};

describe("remembered timeframes", () => {
  test("start as 15 minutes, 1 hour and 1 day, and survive bad data", () => {
    expect(shotPrefs(undefined)).toEqual({ tfs: ["15m", "1H", "1D"], journal: null });
    expect(shotPrefs({ tfs: ["1D", "5m", "9x"], journal: "j1" })).toEqual({ tfs: ["5m", "1D"], journal: "j1" });
    expect(shotPrefs({ tfs: "1D", journal: 4 })).toEqual({ tfs: ["15m", "1H", "1D"], journal: null });
  });
  test("offer the chart's own timeframe too", () => {
    expect(shotChoices("15s")[0]).toBe("15s");
    expect(shotChoices("1H")).toEqual(["1m", "5m", "15m", "30m", "1H", "4H", "1D", "1W", "1M"]);
    expect(["15m", "4H", "1D", "1M"].map(tfShort)).toEqual(["15m", "4h", "D", "M"]);
  });
});

describe("a replay picture shows nothing after the replay moment", () => {
  const all = minutes(3 * 1440);
  const load = async (tf, a, b) => toArrays(roll(all, { "1D": DAY, "1H": 3600, "1m": 60 }[tf]).filter(r => r[0] >= a && r[0] <= b));   // the server: a running candle comes with its final close

  test("the last closed candle", () => {
    const t = [0, 3600, 7200];
    expect(lastClosed(t, "1H", 7199)).toBe(1);
    expect(lastClosed(t, "1H", 7198)).toBe(0);
    expect(lastClosed(t, "1H", 100)).toBe(-1);
  });
  test("a month is open until its last day", () => {
    const jan = Date.UTC(2026, 0, 1) / 1000;
    expect(lastClosed([jan], "1M", jan + 30.5 * DAY)).toBe(-1);
    expect(lastClosed([jan], "1M", jan + 31 * DAY - 1)).toBe(0);
  });
  for (const tf of ["15m", "1H", "1D", "1W"]) {
    test(`the running ${tf} candle is built from closed minutes`, async () => {
      const sec = { "15m": 900, "1H": 3600, "1D": DAY, "1W": 7 * DAY }[tf], m = 1440 + 10 * 60 + 7, T = D0 + m * 60 + 59;   // minute m has just closed
      const start = tf === "1W" ? D0 : Math.floor(T / sec) * sec, first = (start - D0) / 60;
      const bars = toArrays(tf === "1W" ? [[D0, 0, 9e9, -9e9, 9e9, 1]] : roll(all, sec).filter(r => r[0] <= T));
      const bar = await formingBar({ tf, bars, T, price: m, exch: "BINANCE", load });
      expect(bar).toEqual({ time: start, open: first, high: m + 0.5, low: first - 0.5, close: m, volume: m - first + 1 });
    });
  }
  test("half a minute in, the running minute is left out and the price is the replay's", async () => {
    const T = D0 + 20 * 60 + 30;
    const bar = await formingBar({ tf: "1H", bars: toArrays(roll(all, 3600).filter(r => r[0] <= T)), T, price: 25, exch: "BINANCE", load });
    expect(bar).toEqual({ time: D0, open: 0, high: 25, low: -0.5, close: 25, volume: 20 });
  });
  test("a running candle the server left out is still built", async () => {
    const T = D0 + DAY + 3600 - 1;
    const bar = await formingBar({ tf: "1D", bars: toArrays([[D0, 0, 1, 0, 1, 1]]), T, price: null, exch: "BINANCE", load });
    expect(bar).toMatchObject({ time: D0 + DAY, open: 1440, close: 1499 });
  });
  test("nothing traded yet: no candle", async () => {
    expect(await formingBar({ tf: "1D", bars: toArrays([]), T: D0 + 30, price: 5, exch: "BINANCE", load })).toBeNull();
    expect(pinPrice(null, 5)).toBeNull();
  });
});

const LIVE = { id: "j", title: "Live Journal", view: {}, columns: [{ id: "sr", name: "SR No.", type: "title" }, { id: "date", name: "Date", type: "date" }, { id: "trade", name: "Trade", type: "images" }] };
const BLANK = { id: "j", title: "Notes", view: {}, columns: [{ id: "name", name: "Name", type: "title" }, { id: "pair", name: "Pair", type: "select", options: [{ id: "o1", label: "BTC/USDT", color: "gray" }] }] };
const SHOT = { symbol: "BTCUSDT", tfs: ["15m", "1D"], date: "2026-01-06" };

describe("the journal row", () => {
  test("numbered journals go on counting, others get the pair and timeframes", () => {
    const rows = (...t) => t.map((x, i) => ({ id: "e" + i, values: { sr: x, name: x } }));
    expect(nextTitle(LIVE.columns[0], [], "x")).toBe("1");
    expect(nextTitle(LIVE.columns[0], rows("1", "2", "9"), "x")).toBe("10");
    expect(nextTitle(LIVE.columns[0], rows("gold long", "eu short"), "x")).toBe("x");
    expect(newRowValues(LIVE, [], SHOT)).toEqual({ sr: "1", date: "2026-01-06" });
    expect(newRowValues(BLANK, [], SHOT)).toEqual({ name: "BTCUSDT · 15m, 1D", pair: "o1" });
  });
  test("pictures go to a column that is shown", () => {
    const j = { view: { hidden: ["a"] }, columns: [{ id: "a", type: "images" }, { id: "b", type: "images" }] };
    expect(imageColumn(j).id).toBe("b");
    expect(imageColumn(BLANK)).toBeNull();
    expect(withImageColumn([{ id: "shots", type: "text" }]).at(-1)).toMatchObject({ id: "shots2", type: "images" });
  });
  test("rows to add to, newest first", () => {
    expect(rowChoices(LIVE, [{ id: "a", values: { sr: "1", date: "2026-01-01", trade: ["x"] } }, { id: "b", values: {} }])).toEqual([
      { id: "b", label: "Untitled row", count: 0 }, { id: "a", label: "1 · 2026-01-01", count: 1 }]);
  });
});

describe("saving", () => {
  /** A journal API over plain objects that logs what it was asked. */
  const server = (journal, entries = [], failAt = Infinity) => {
    const calls = []; let n = 0;
    return { calls, entries, call: async (method, path, body) => {
      calls.push(`${method} ${path}`);
      if (path.endsWith("/images")) { if (++n >= failAt) throw new Error("too large"); return { id: "img" + n }; }
      if (method === "GET") return { journal, entries };
      if (method === "POST") { const entry = { id: "new", values: body.values }; entries.push(entry); return { entry }; }
      if (method === "DELETE") { entries.pop(); return null; }
      if (body.columns) { journal = { ...journal, columns: body.columns }; return { journal }; }
      const e = entries.find(x => path.endsWith(x.id)); Object.assign(e.values, body.values); return { entry: e };
    } };
  };
  test("a new row holds every picture", async () => {
    const s = server(LIVE);
    expect((await saveShots(s.call, { journalId: "j", row: null, images: ["a", "b"], shot: SHOT })).entryId).toBe("new");
    expect(s.entries[0].values).toEqual({ sr: "1", date: "2026-01-06", trade: ["img1", "img2"] });
  });
  test("an existing row keeps its pictures", async () => {
    const s = server(LIVE, [{ id: "e1", values: { trade: ["old"] } }]);
    await saveShots(s.call, { journalId: "j", row: "e1", images: ["a"], shot: SHOT });
    expect(s.entries).toEqual([{ id: "e1", values: { trade: ["old", "img1"] } }]);
  });
  test("a journal without a picture column gets one", async () => {
    const s = server(BLANK);
    await saveShots(s.call, { journalId: "j", row: null, images: ["a"], shot: SHOT });
    expect(s.entries[0].values.shots).toEqual(["img1"]);
  });
  test("a failed upload leaves no empty row, and never deletes the user's own", async () => {
    const s = server(LIVE, [], 2);
    await expect(saveShots(s.call, { journalId: "j", row: null, images: ["a", "b"], shot: SHOT })).rejects.toThrow("too large");
    expect(s.entries).toEqual([]);
    const own = server(LIVE, [{ id: "e1", values: {} }], 1);
    await expect(saveShots(own.call, { journalId: "j", row: "e1", images: ["a"], shot: SHOT })).rejects.toThrow();
    expect(own.entries.length).toBe(1);
  });
  test("a full row is refused before anything is written", async () => {
    const s = server(LIVE, [{ id: "e1", values: { trade: Array(11).fill("x") } }]);
    await expect(saveShots(s.call, { journalId: "j", row: "e1", images: ["a", "b"], shot: SHOT })).rejects.toThrow("12 pictures");
    expect(s.calls).toEqual(["GET /j"]);
  });
});
