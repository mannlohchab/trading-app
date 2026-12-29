import { describe, expect, test } from "bun:test";
import { costsPerUnit, formatPaperSize, orderEffect, protectionPrice, sizeByRisk } from "../../app/lib/paper-sizing";
import type { Position } from "../../app/lib/types";

const forex = {
  price: 150, entry: 150, stop: 149.5, risk: 100, freeMargin: 100_000, step: "1000",
  conversionRate: 0.0067, leverage: 20, commissionPercent: 0, commissionPerLot: 3.5, contractSize: 100_000,
};

describe("paper order sizing", () => {
  test("converts JPY to account currency before rounding down to 0.01 lot", () => {
    const result = sizeByRisk(forex);
    expect(result.units).toBe(29_000);
    expect(result.actualRisk).toBeCloseTo(97.15);
    expect(result.marginLimited).toBe(false);
  });

  test("caps by free margin and charges commission on the whole reversal", () => {
    const result = sizeByRisk({ ...forex, freeMargin: 102, closingQuantity: 10_000 });
    expect(result.units).toBe(12_000);
    expect(result.marginLimited).toBe(true);
    expect(result.actualRisk).toBeCloseTo(6.70);
  });

  test("sizes gold in whole ounces at its 0.01 lot step, respecting the order limit", () => {
    const result = sizeByRisk({
      ...forex, price: 2400, entry: 2400, stop: 2402.50, contractSize: 100,
      step: "1", conversionRate: 1, maxQuantity: 29,
    });
    expect(result.units).toBe(29);
    expect(result.actualRisk).toBe(72.50);
    expect(formatPaperSize(result.units, "XAUUSD", "FOREX")).toBe("0.29 lots");
  });

  test("unleveraged crypto shorts need full notional and are sized in coins", () => {
    const crypto = {
      price: 100, entry: 100, stop: 105, risk: 100, freeMargin: 50, step: "0.01",
      conversionRate: 1, leverage: 1, commissionPercent: 0.1, commissionPerLot: 0, contractSize: 0,
    };
    expect(costsPerUnit(crypto)).toEqual({ margin: 100, commission: 0.1 });
    expect(sizeByRisk(crypto)).toEqual({ units: 0.49, actualRisk: 2.45, marginLimited: true });
    expect(sizeByRisk({ ...crypto, freeMargin: 0.5 }).units).toBe(0);
  });

  test("positions distinguish opening, reduction, closing and reversing", () => {
    const position: Position = {
      id: "1", symbol: "EURUSD", side: "long", size: 1000, entryPrice: 1, markPrice: 1,
      unrealizedPnl: 0, unrealizedPnlPct: 0, collateral: 100,
    };
    expect(orderEffect("sell", 1000, undefined, false)).toMatchObject({ opening: 1000, label: "Open a short." });
    expect(orderEffect("sell", 500, position, false)).toMatchObject({ opening: 0, closing: 500, label: "Reduce the long." });
    expect(orderEffect("sell", 1000, position, false)).toMatchObject({ opening: 0, label: "Close the long." });
    expect(orderEffect("sell", 2000, position, false)).toMatchObject({ opening: 1000, label: "Close the long and open a short." });
    expect(orderEffect("sell", 2000, position, true)).toMatchObject({ opening: 0, closing: 1000 });
  });

  test("pips and percent protection use the right side and round to ticks", () => {
    expect(protectionPrice(10, "pips", 1.09999, 0.0001, "0.00001", "buy", "stop")).toBe("1.09899");
    expect(protectionPrice(10, "pips", 1.09999, 0.0001, "0.00001", "sell", "stop")).toBe("1.10099");
    expect(protectionPrice(1.5, "percent", 200, 0, "0.05", "sell", "target")).toBe("197.00");
  });
});
