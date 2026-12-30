import { describe, expect, test } from "bun:test";
import { onPrice, type PriceAlert } from "../../app/lib/alerts";

const base: PriceAlert = { id: "a", symbol: "EURUSD", condition: "above", price: 10, createdAt: 0, triggeredAt: null, active: true, armed: true };
const run = (alert: PriceAlert, prices: number[], step = 100_000) => {
  let a = alert;
  return prices.map((p, i) => {
    const r = onPrice(a, p, (i + 1) * step);
    a = r.alert;
    return r.fired;
  });
};

describe("a price alert", () => {
  test("goes off once by default", () => {
    const first = onPrice(base, 11, 1);
    expect([first.fired, first.alert.active]).toEqual([true, false]);
  });

  test("Crossing every time fires in both directions", () => {
    expect(run({ ...base, op: "cross", repeat: "every" }, [11, 12, 9, 8, 11])).toEqual([true, false, true, false, true]);
  });

  test("Crossing Up every time needs the price to come back first", () => {
    expect(run({ ...base, op: "cross_up", repeat: "every" }, [11, 12, 9, 11])).toEqual([true, false, false, true]);
  });

  test("Greater Than repeats no sooner than its cooldown", () => {
    expect(run({ ...base, op: "above", repeat: "every", cooldown: 60 }, [11, 11, 11], 40_000)).toEqual([true, false, true]);
  });

  test("an expired one stops without firing", () => {
    const r = onPrice({ ...base, expires: 5 }, 11, 6);
    expect([r.fired, r.alert.active]).toEqual([false, false]);
  });
});
