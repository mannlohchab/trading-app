import { useEffect, useState } from "react";
import { humanizeApiError } from "../../lib/auth";
import { createPlaybook, deletePlaybook, patchTrade, type Playbook } from "../../lib/backtests/insights";
import { money, rFmt, symbolName, type ReplayTrade } from "../../lib/backtests/stats";
import { formatWhen, useChartTimezone, zoneName } from "../../lib/backtests/timezone";

const card = "lg lg-rim relative rounded-2xl p-5";
const field = "w-full rounded-xl border border-ex-border bg-ex-panel-2 px-3 py-2 text-body text-ex-text outline-none focus:border-ex-accent";

/** Trade journal: pick a trade, write notes, tag it, link a playbook and tick its checklist. */
export function Journal({ sessionId, currency, trades, initialTrade, playbooks, onTradeSaved, onPlaybooksChanged }: { initialTrade?: string | null; sessionId: string; currency: string; trades: ReplayTrade[]; playbooks: Playbook[]; onTradeSaved: (t: ReplayTrade) => void; onPlaybooksChanged: () => void }) {
  const [selected, setSelected] = useState<string | null>(initialTrade ?? trades[0]?.id ?? null);
  const trade = trades.find((t) => t.id === selected) ?? null;
  const tz = useChartTimezone();
  const when = (ms: number) => formatWhen(ms, tz);
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,340px)_1fr]">
      <section className={`${card} max-h-[640px] overflow-y-auto !p-2`}>
        {!trades.length && <p className="p-3 text-body text-ex-muted">No closed trades to journal yet.</p>}
        <ul>
          {trades.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => setSelected(t.id ?? null)} aria-current={t.id === selected} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left ${t.id === selected ? "bg-ex-panel-2" : "hover:bg-ex-panel-2/60"}`}>
                <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg text-label font-semibold ${t.side === "LONG" ? "bg-ex-up-dim text-ex-up" : "bg-ex-down-dim text-ex-down"}`}>{t.side === "LONG" ? "L" : "S"}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-ex-text">{symbolName(t.symbol_key)}</span>
                  <span className="block truncate text-micro text-ex-muted">
                    {when(t.exit_time)}
                    {t.notes ? " · has notes" : ""}
                    {t.tags?.length ? ` · ${t.tags.join(", ")}` : ""}
                  </span>
                </span>
                <span className="text-right">
                  <span className={`block text-body font-semibold tabular-nums ${t.net >= 0 ? "text-ex-up" : "text-ex-down"}`}>{money(t.net, currency, true)}</span>
                  <span className="block text-micro tabular-nums text-ex-muted">{rFmt(t.r_multiple)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <div className="grid content-start gap-4">
        {trade ? <TradeEditor key={trade.id} sessionId={sessionId} trade={trade} currency={currency} playbooks={playbooks} onSaved={onTradeSaved} /> : <section className={card}><p className="text-body text-ex-muted">Select a trade to add notes.</p></section>}
        <Playbooks playbooks={playbooks} onChanged={onPlaybooksChanged} />
      </div>
    </div>
  );
}

function TradeEditor({ sessionId, trade, currency, playbooks, onSaved }: { sessionId: string; trade: ReplayTrade; currency: string; playbooks: Playbook[]; onSaved: (t: ReplayTrade) => void }) {
  const tz = useChartTimezone();
  const when = (ms: number) => formatWhen(ms, tz);
  const [notes, setNotes] = useState(trade.notes ?? "");
  const [tags, setTags] = useState((trade.tags ?? []).join(", "));
  const [playbook, setPlaybook] = useState(trade.playbook_id ?? "");
  const [checks, setChecks] = useState<Record<string, boolean>>(trade.checklist ?? {});
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState("");
  const items = playbooks.find((p) => p.id === playbook)?.checklist ?? [];
  useEffect(() => setState("idle"), [notes, tags, playbook, checks]);

  const save = async () => {
    if (!trade.id) return;
    setState("saving");
    try {
      const saved = await patchTrade(sessionId, trade.id, {
        notes: notes.trim() || null,
        tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
        playbook_id: playbook || null,
        checklist: items.length ? Object.fromEntries(items.map((i) => [i, !!checks[i]])) : null,
      });
      onSaved(saved);
      setState("saved");
    } catch (e) {
      setError(humanizeApiError(e));
      setState("error");
    }
  };

  return (
    <section className={card}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-control font-semibold text-ex-text">
          {symbolName(trade.symbol_key)} · {trade.side === "LONG" ? "Long" : "Short"}
        </h2>
        <span className={`text-body font-semibold tabular-nums ${trade.net >= 0 ? "text-ex-up" : "text-ex-down"}`}>
          {money(trade.net, currency, true)} · {rFmt(trade.r_multiple)}
        </span>
      </div>
      <p className="mt-0.5 text-micro text-ex-muted">
        {when(trade.entry_time)} → {when(trade.exit_time)} {zoneName(tz, trade.exit_time)}
        {trade.exit_reason ? ` · ${trade.exit_reason}` : ""}
      </p>
      <label className="mt-4 block text-label text-ex-muted">
        Notes
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={5000} rows={5} placeholder="Why did you take it? What would you change?" className={`${field} mt-1 resize-y`} />
      </label>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block text-label text-ex-muted">
          Tags (comma separated)
          <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="breakout, news" className={`${field} mt-1`} />
        </label>
        <label className="block text-label text-ex-muted">
          Playbook
          <select value={playbook} onChange={(e) => setPlaybook(e.target.value)} className={`${field} mt-1`}>
            <option value="">None</option>
            {playbooks.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
      {items.length > 0 && (
        <fieldset className="mt-3">
          <legend className="text-label text-ex-muted">Checklist</legend>
          {items.map((i) => (
            <label key={i} className="mt-1.5 flex items-center gap-2 text-body text-ex-text">
              <input type="checkbox" checked={!!checks[i]} onChange={(e) => setChecks({ ...checks, [i]: e.target.checked })} className="size-4 accent-[var(--color-ex-accent)]" />
              {i}
            </label>
          ))}
        </fieldset>
      )}
      <div className="mt-4 flex items-center gap-3">
        <button type="button" onClick={save} disabled={state === "saving"} className="h-9 rounded-full bg-ex-accent px-5 text-body font-medium text-ex-on-accent hover:bg-ex-accent-hover disabled:opacity-60">
          {state === "saving" ? "Saving…" : "Save"}
        </button>
        {state === "saved" && <span className="text-label text-ex-up">Saved</span>}
        {state === "error" && <span role="alert" className="text-label text-ex-down">{error}</span>}
      </div>
    </section>
  );
}

function Playbooks({ playbooks, onChanged }: { playbooks: Playbook[]; onChanged: () => void }) {
  const [name, setName] = useState("");
  const [items, setItems] = useState("");
  const [error, setError] = useState("");
  const add = async () => {
    if (!name.trim()) return;
    try {
      await createPlaybook({ name: name.trim(), checklist: items.split("\n").map((i) => i.trim()).filter(Boolean) });
      setName("");
      setItems("");
      setError("");
      onChanged();
    } catch (e) {
      setError(humanizeApiError(e));
    }
  };
  const remove = async (id: string) => {
    try {
      await deletePlaybook(id);
      onChanged();
    } catch (e) {
      setError(humanizeApiError(e));
    }
  };
  return (
    <section className={card}>
      <h2 className="text-control font-semibold text-ex-text">Playbooks</h2>
      <p className="mt-0.5 text-micro text-ex-muted">Setups you trade, with the rules to confirm before entering. Shared by all your sessions.</p>
      {playbooks.length > 0 && (
        <ul className="mt-3 divide-y divide-ex-border">
          {playbooks.map((p) => (
            <li key={p.id} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="text-body font-medium text-ex-text">{p.name}</div>
                {p.checklist.length > 0 && <div className="truncate text-micro text-ex-muted">{p.checklist.join(" · ")}</div>}
              </div>
              <button type="button" onClick={() => remove(p.id)} className="shrink-0 rounded-full border border-ex-border px-2.5 py-1 text-label text-ex-muted hover:text-ex-down">Delete</button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 grid gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="New playbook name" aria-label="Playbook name" className={field} />
        <textarea value={items} onChange={(e) => setItems(e.target.value)} rows={3} placeholder="Checklist, one item per line" aria-label="Playbook checklist" className={`${field} resize-y`} />
        <div className="flex items-center gap-3">
          <button type="button" onClick={add} disabled={!name.trim()} className="h-9 rounded-full border border-ex-border px-4 text-body text-ex-text hover:bg-ex-panel-2 disabled:opacity-50">Add playbook</button>
          {error && <span role="alert" className="text-label text-ex-down">{error}</span>}
        </div>
      </div>
    </section>
  );
}
