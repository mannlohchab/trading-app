import { expect, test } from "bun:test";
import { applyTurnEvent, displayBlocks, draftReply, settleReply, userMessage } from "../../app/lib/ai/turn";
import { parseActions } from "../../app/lib/ai/actions";
import { consumeAiStream } from "../../app/lib/ai/stream";

const stream = (text: string) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } });
const stored = (id: string, role: string, content: string, metadata = {}) => ({ id, conversationId: "c", role, content, metadata, createdAt: "" });

test("SSE reader yields events and stops at done", async () => {
  const events: string[] = [];
  await consumeAiStream(stream('event: delta\ndata: {"text":"Hi"}\n\nevent: done\ndata: {}\n\n'), (e) => events.push(e.type + ":" + (e.text ?? "")));
  expect(events).toEqual(["delta:Hi", "done:"]);
});

test("SSE reader throws the error event with its code", async () => {
  const run = consumeAiStream(stream('event: error\ndata: {"error":"Limit","code":"DAILY_TURN_LIMIT"}\n\n'), () => {});
  await expect(run).rejects.toMatchObject({ message: "Limit", code: "DAILY_TURN_LIMIT" });
});

test("SSE reader reports a body that ends without done", async () => {
  await expect(consumeAiStream(stream('event: delta\ndata: {"text":"x"}\n\n'), () => {})).rejects.toThrow("interrupted");
});

test("a turn folds into the thread", () => {
  let m = [userMessage("u", "hello"), draftReply("r")];
  const ev = (e: any) => { m = applyTurnEvent(m, "u", "r", e); };
  ev({ type: "user_message", message: stored("u1", "USER", "hello") });
  ev({ type: "status", stage: "tool", tool: "get_tickers", callId: "k", arguments: { symbols: ["BTCUSDT"] } });
  ev({ type: "tool_result", callId: "k", tool: "get_tickers", ok: true, durationMs: 400 });
  ev({ type: "delta", text: "Bitcoin " });
  ev({ type: "delta", text: "is up." });
  expect(m[0]!.id).toBe("u1");
  expect(m[1]!.content).toBe("Bitcoin is up.");
  expect(m[1]!.steps[0]!.status).toBe("done");
  expect(displayBlocks(m[1]!)[0]).toEqual({ type: "markdown", text: "Bitcoin is up." });
  ev({ type: "assistant_message", message: stored("a1", "ASSISTANT", "Bitcoin is up.", { blocks: [{ type: "markdown", text: "Bitcoin is up." }, { type: "disclaimer", text: "x" }] }) });
  expect(m[1]!.id).toBe("a1");
  expect(m[1]!.streaming).toBeUndefined();
  expect(displayBlocks(m[1]!).map((b) => b.type)).toEqual(["markdown"]);
});

test("a reply that ends early settles, or disappears when empty", () => {
  const started = [userMessage("u", "q"), { ...draftReply("r"), content: "part", steps: [{ id: "s", tool: "x", status: "running" as const }] }];
  const settled = settleReply(started, "r", "Boom");
  expect(settled[1]!.streaming).toBe(false);
  expect(settled[1]!.steps[0]!.status).toBe("error");
  expect(settled[1]!.error).toBe("Boom");
  expect(settleReply([userMessage("u", "q"), draftReply("r")], "r")).toHaveLength(1);
});

test("actions: known screens map to web routes, unknown ones are dropped", () => {
  const out = parseActions([
    { kind: "open", label: "Chart", target: { screen: "instrument", symbol: "BTCUSDT" } },
    { kind: "open", label: "Holdings", target: { screen: "holdings" } },
    { kind: "ask", label: "More", prompt: "Tell me more" },
  ]);
  expect(out).toEqual([
    { kind: "open", label: "Chart", href: "/terminal/?symbol=BINANCE%3ABTCUSDT", external: true },
    { kind: "ask", label: "More", prompt: "Tell me more" },
  ]);
});
