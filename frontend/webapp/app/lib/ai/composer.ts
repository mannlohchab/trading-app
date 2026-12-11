// What the composer sends with each message: mode, symbol, model. Shared by the home page and the chat.
import { useEffect, useMemo, useState } from "react";
import { getUsage, listModels, type AiMode, type AiModel, type Instrument, type TurnContext } from "./api";

const MODEL_KEY = "ai.model";

export interface ComposerSettings {
  mode: AiMode;
  setMode: (m: AiMode) => void;
  instrument: Instrument | null;
  setInstrument: (i: Instrument | null) => void;
  models: AiModel[];
  model: string | undefined;
  setModel: (id: string) => void;
  /** Mode, symbol and exchange as the backend expects them. */
  context: TurnContext;
}

export function useComposerSettings(initialMode: AiMode = "chat", initialInstrument: Instrument | null = null): ComposerSettings {
  const [mode, setMode] = useState<AiMode>(initialMode);
  const [instrument, setInstrument] = useState<Instrument | null>(initialInstrument);
  const [models, setModels] = useState<AiModel[]>([]);
  const [model, setModelState] = useState<string | undefined>();

  useEffect(() => {
    let alive = true;
    listModels()
      .then((list) => {
        if (!alive) return;
        setModels(list);
        let saved: string | null = null;
        try {
          saved = localStorage.getItem(MODEL_KEY);
        } catch {
          /* storage unavailable */
        }
        setModelState(list.some((m) => m.id === saved) ? saved! : undefined);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const setModel = (id: string) => {
    setModelState(id);
    try {
      localStorage.setItem(MODEL_KEY, id);
    } catch {
      /* storage unavailable */
    }
  };

  const context = useMemo<TurnContext>(
    () => ({
      mode,
      from: "ai",
      ...(mode === "analysis" && instrument ? { symbol: instrument.symbol.toUpperCase(), exchange: (instrument.exch === "FX" ? "FOREX" : instrument.exch).toUpperCase() } : {}),
    }),
    [mode, instrument],
  );

  return { mode, setMode, instrument, setInstrument, models, model, setModel, context };
}

/** A reason sending is blocked today (daily limit used up), or null. Refetched when `key` changes (after each reply). */
export function useUsageBlock(key: unknown): string | null {
  const [reason, setReason] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getUsage()
      .then((u) => {
        if (!alive) return;
        const at = u.resetAt ? new Date(u.resetAt) : null;
        setReason(u.allowed === false ? `Daily limit reached${at && !Number.isNaN(at.getTime()) ? `. Resets at ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}.` : null);
      })
      .catch(() => alive && setReason(null));
    return () => {
      alive = false;
    };
  }, [key]);
  return reason;
}
