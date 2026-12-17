import { describe, expect, test } from "bun:test";
import {
  fromTerminalDrawing,
  fromTerminalExchange,
  fromTerminalIndicator,
  fromTerminalTf,
  sameInputs,
  toTerminalDrawing,
  toTerminalExchange,
  toTerminalIndicator,
  toTerminalKey,
  toTerminalTf,
  type AppDrawing,
} from "../../app/lib/terminal-bridge/convert";

describe("pairs", () => {
  test("FOREX is the terminal's FX, others keep their name", () => {
    expect(toTerminalExchange("FOREX")).toBe("FX");
    expect(toTerminalExchange("BINANCE")).toBe("BINANCE");
    expect(fromTerminalExchange("FX")).toBe("FOREX");
    expect(fromTerminalExchange("nse")).toBe("NSE");
    expect(toTerminalKey("EURUSD", "FOREX")).toBe("FX:EURUSD");
    expect(toTerminalKey("BTCUSDT", "BINANCE")).toBe("BINANCE:BTCUSDT");
  });
});

describe("timeframes", () => {
  test("every app interval goes there and back", () => {
    for (const i of ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"] as const) {
      expect(fromTerminalTf(toTerminalTf(i))).toBe(i);
    }
    expect(toTerminalTf("1h")).toBe("1H");
    expect(toTerminalTf("15m")).toBe("15m");
    expect(toTerminalTf("1w")).toBe("1W");
  });

  test("terminal timeframes the app lacks map to null", () => {
    for (const tf of ["2H", "3m", "1M", "10s", "1S", "", "1x", "H"]) expect(fromTerminalTf(tf)).toBeNull();
  });
});

describe("indicators", () => {
  test("the assistant's six map to terminal definitions with named inputs", () => {
    expect(toTerminalIndicator("EMA", [20])).toEqual({ def: "ema", inputs: { length: 20 } });
    expect(toTerminalIndicator("MA", [50])).toEqual({ def: "sma", inputs: { length: 50 } });
    expect(toTerminalIndicator("BOLL", [20, 2])).toEqual({ def: "bb", inputs: { length: 20, mult: 2 } });
    expect(toTerminalIndicator("MACD", [12, 26, 9])).toEqual({ def: "macd", inputs: { fast: 12, slow: 26, signal: 9 } });
    expect(toTerminalIndicator("VOL")).toEqual({ def: "vol", inputs: {} });
    expect(toTerminalIndicator("RSI", [Number.NaN])).toEqual({ def: "rsi", inputs: {} });
  });

  test("terminal indicators come back as the assistant names them", () => {
    expect(fromTerminalIndicator("bb", { length: 20, mult: 2, src: "close" })).toEqual({ id: "BOLL", params: [20, 2] });
    expect(fromTerminalIndicator("rsi", { length: 14, maLength: 14 })).toEqual({ id: "RSI", params: [14] });
    expect(fromTerminalIndicator("vp", { rows: 24 })).toBeNull();
  });

  test("inputs left out match anything", () => {
    expect(sameInputs({ length: 20, src: "close" }, { length: 20 })).toBe(true);
    expect(sameInputs({ length: 20 }, {})).toBe(true);
    expect(sameInputs({ length: 21 }, { length: 20 })).toBe(false);
  });
});

describe("drawings", () => {
  const line: AppDrawing = { id: "ai-1-a", kind: "trend", points: [{ time: 1_700_000_000_000, price: 100 }, { time: 1_700_003_600_000, price: 110 }], color: "#2962ff" };

  test("times turn into seconds and kinds into terminal tools", () => {
    const d = toTerminalDrawing(line, "BINANCE:BTCUSDT", 5);
    expect(d).toMatchObject({ id: "ai-1-a", tool: "trend", symbol: "BINANCE:BTCUSDT", created: 5 });
    expect(d.pts).toEqual([{ t: 1_700_000_000, p: 100 }, { t: 1_700_003_600, p: 110 }]);
    expect(d.style.color).toBe("#2962ff");
    const tools = (["arrow", "fib", "channel", "measure"] as const).map((kind) => toTerminalDrawing({ ...line, kind }, "X").tool);
    expect(tools).toEqual(["arrowline", "fibret", "parallel", "datepricerange"]);
  });

  test("a drawing comes back unchanged", () => {
    for (const kind of ["trend", "arrow", "fib", "channel", "measure", "text", "long", "short"] as const) {
      const d: AppDrawing = { ...line, kind, text: kind === "text" ? "Support" : undefined };
      if (!d.text) delete d.text;
      if (kind === "long" || kind === "short" || kind === "channel") d.points = [...d.points, { time: 1_700_003_600_000, price: 90 }];
      expect(fromTerminalDrawing(toTerminalDrawing(d, "X"))).toEqual(d);
    }
  });

  test("position boxes: the app's entry, target, stop is the terminal's entry, stop, target", () => {
    const long: AppDrawing = {
      id: "ai-2-b",
      kind: "long",
      color: "#089981",
      points: [{ time: 1_000_000, price: 100 }, { time: 2_000_000, price: 120 }, { time: 2_000_000, price: 95 }],
    };
    expect(toTerminalDrawing(long, "X").pts.map((p) => p.p)).toEqual([100, 95, 120]);
  });

  test("tools and anchored points the app has no form for are left out", () => {
    const base = { id: "u1", symbol: "X", style: { color: "#fff" } };
    expect(fromTerminalDrawing({ ...base, tool: "pitchfork", pts: [{ t: 1, p: 1 }] })).toBeNull();
    expect(fromTerminalDrawing({ ...base, tool: "text", pts: [{ fx: 0.5, fy: 0.5 }] })).toBeNull();
    expect(fromTerminalDrawing({ ...base, tool: "trend", pts: [] })).toBeNull();
  });
});
