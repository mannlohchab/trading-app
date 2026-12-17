import { useEffect, useRef, useState } from "react";
import { parseIntervalInput } from "../../lib/interval-input";
import type { Interval } from "../../lib/types";
import { useDismiss } from "../ui/dismiss";
import { INTERVAL_NAME } from "./ChartToolbar";

/**
 * Opens when a digit is typed on the chart (TradingView style): keep typing "15", "4h" or "240",
 * then Enter. A valid entry also applies by itself after a short pause.
 */
export function IntervalPrompt({
  initial,
  onApply,
  onClose,
}: {
  initial: string;
  onApply: (interval: Interval) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const boxRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useDismiss(true, onClose, [boxRef]);
  const parsed = parseIntervalInput(text);

  useEffect(() => {
    const el = inputRef.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    if (!parsed) return;
    const t = window.setTimeout(() => onApply(parsed), 1200);
    return () => window.clearTimeout(t);
  }, [parsed, onApply]);

  return (
    <form
      ref={boxRef}
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed) onApply(parsed);
      }}
      className="absolute left-1/2 top-1/3 z-(--z-raised) w-56 -translate-x-1/2 lg lg--strong lg-blur lg-rim pop-in rounded-2xl p-3" style={{ "--origin": "top center" } as React.CSSProperties}
    >
      <label className="block text-label text-ex-muted" htmlFor="interval-prompt">
        Change interval
      </label>
      <input
        id="interval-prompt"
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value.slice(0, 4))}
        onBlur={onClose}
        autoComplete="off"
        spellCheck={false}
        className="mt-1 h-9 w-full rounded-lg border border-ex-field bg-ex-well px-2 font-mono text-price text-ex-text outline-none focus:border-ex-accent"
      />
      <p className={`mt-1.5 text-label ${parsed ? "text-ex-text" : "text-ex-muted"}`}>
        {parsed ? INTERVAL_NAME[parsed] : text.trim() ? "Not available — try 1, 5, 15, 30, 60, 240, D or W" : "Type a number of minutes, or 4h, D, W"}
      </p>
    </form>
  );
}
