import { expect, test } from "bun:test";
import { buildPrompt } from "../../app/lib/ai/prompts";

test("builds a sentence from the chosen parts", () => {
  expect(buildPrompt({})).toBe("");
  expect(buildPrompt({ market: "EURUSD", setup: "when RSI drops below 30", timeframe: "on the 1-hour chart", output: "backtest it and show the win rate" })).toBe(
    "EURUSD when RSI drops below 30 on the 1-hour chart, backtest it and show the win rate.",
  );
  expect(buildPrompt({ output: "give me a trade plan" })).toBe("Give me a trade plan.");
});
