import { useEffect, useRef, useState } from "react";
import { searchInstruments, type AiMode, type Instrument } from "../../lib/ai/api";
import type { ComposerSettings } from "../../lib/ai/composer";
import { SendIcon, StopIcon } from "../shell/icons";

const MODES: { id: AiMode; label: string; hint: string }[] = [
  { id: "chat", label: "Ask", hint: "Ask anything about markets, strategies or your account" },
  { id: "analysis", label: "Analyse a market", hint: "Pick a symbol and ask about it" },
  { id: "portfolio", label: "Portfolio", hint: "Ask about your holdings" },
];

const PLACEHOLDER: Record<AiMode, string> = {
  chat: "Ask about a market, build a strategy, or backtest an idea…",
  analysis: "Ask about the selected symbol…",
  portfolio: "Ask about your holdings…",
};

export function Composer({
  settings,
  value,
  onChange,
  onSend,
  onStop,
  busy,
  disabledReason,
  large,
  autoFocus,
}: {
  settings: ComposerSettings;
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop?: () => void;
  busy: boolean;
  /** Shown instead of the box's hint when sending is not possible (e.g. daily limit). */
  disabledReason?: string | null;
  large?: boolean;
  autoFocus?: boolean;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const { mode, setMode, models, model, setModel } = settings;
  const needsSymbol = mode === "analysis" && !settings.instrument;
  const canSend = !busy && !!value.trim() && !needsSymbol && !disabledReason;

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, large ? 220 : 160)}px`;
  }, [value, large]);

  useEffect(() => {
    if (autoFocus) area.current?.focus();
  }, [autoFocus]);

  return (
    <div className={`rounded-2xl border border-ex-border bg-ex-panel shadow-card ${large ? "p-3.5" : "p-3"}`}>
      <div className="flex flex-wrap items-center gap-2 pb-2">
        <div className="inline-flex rounded-full bg-ex-panel-2 p-0.5" role="tablist" aria-label="Assistant mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={mode === m.id}
            title={m.hint}
            onClick={() => setMode(m.id)}
            className={`h-7 rounded-full px-3 text-body ${mode === m.id ? "bg-ex-panel font-medium text-ex-text shadow-card" : "text-ex-muted hover:text-ex-text"}`}
          >
            {m.label}
          </button>
        ))}
        </div>
        {mode === "analysis" && <SymbolPicker instrument={settings.instrument} onPick={settings.setInstrument} />}
      </div>

      <textarea
        ref={area}
        value={value}
        rows={large ? 2 : 1}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (canSend) onSend();
          }
        }}
        placeholder={PLACEHOLDER[mode]}
        aria-label="Message"
        maxLength={4000}
        className="block max-h-56 w-full resize-none bg-transparent px-1.5 py-1.5 text-control text-ex-text outline-none placeholder:text-ex-muted"
      />

      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="min-w-0 truncate text-micro text-ex-muted">
          {disabledReason ?? (needsSymbol ? "Choose a symbol to analyse." : "Enter to send · Shift+Enter for a new line")}
        </div>
        <div className="flex items-center gap-2">
          {models.length > 1 && (
            <select value={model ?? ""} onChange={(e) => setModel(e.target.value)} aria-label="Model" className="h-8 max-w-40 rounded-full border border-ex-border bg-transparent px-1.5 text-label text-ex-muted outline-none hover:text-ex-text focus:border-ex-accent">
              <option value="">Default model</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
          {busy ? (
            <button type="button" onClick={onStop} aria-label="Stop" title="Stop" className="flex size-9 items-center justify-center rounded-full bg-ex-panel-2 text-ex-text hover:bg-ex-hover">
              <StopIcon size={14} />
            </button>
          ) : (
            <button type="button" onClick={onSend} disabled={!canSend} aria-label="Send" title="Send" className="flex size-9 items-center justify-center rounded-full bg-ex-accent text-white hover:bg-ex-accent-hover disabled:cursor-not-allowed disabled:opacity-40">
              <SendIcon size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SymbolPicker({ instrument, onPick }: { instrument: Instrument | null; onPick: (i: Instrument | null) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Instrument[]>([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(!instrument);

  useEffect(() => {
    if (!q.trim()) {
      setResults([]);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      searchInstruments(q.trim(), ctl.signal)
        .then((r) => setResults(r))
        .catch(() => setResults([]));
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  if (instrument && !editing)
    return (
      <button type="button" onClick={() => setEditing(true)} title="Change symbol" className="h-7 rounded-full border border-ex-border px-3 text-body text-ex-text hover:bg-ex-panel-2">
        {instrument.symbol} <span className="text-ex-muted">· {instrument.exch}</span>
      </button>
    );

  return (
    <div className="relative">
      <input
        autoFocus={editing && !!instrument}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="Search symbol…"
        aria-label="Search symbol"
        className="h-7 w-40 rounded-full border border-ex-border bg-transparent px-3 text-body text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent"
      />
      {open && results.length > 0 && (
        <ul className="absolute left-0 top-8 z-(--z-menu) max-h-64 w-64 overflow-y-auto rounded-md border border-ex-border-strong bg-ex-panel-2 p-1 shadow-lg shadow-black/30">
          {results.map((r) => (
            <li key={r.key}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(r);
                  setQ("");
                  setEditing(false);
                  setOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-body hover:bg-ex-hover"
              >
                <span className="font-medium text-ex-text">{r.symbol}</span>
                <span className="truncate text-micro text-ex-muted">
                  {r.name} · {r.exch}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
