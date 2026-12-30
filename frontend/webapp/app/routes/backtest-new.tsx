import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MonoFrame } from "../components/shell/MonoFrame";
import { Frame } from "../components/shell/Page";
import { useStyle } from "../lib/theme";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { Route } from "./+types/backtest-new";
import { ApiError } from "../lib/api/client";
import { humanizeApiError } from "../lib/auth";
import { createSession, getCoverage, searchInstruments } from "../lib/backtests/api";
import { buildSessionBody, coverageReport, validateSessionForm, MAX_SYMBOLS, quoteCurrency, rangeFromDates, type Coverage, type Instrument, type SessionForm } from "../lib/backtests/session-form";

export function meta({}: Route.MetaArgs) {
  return [{ title: "New backtest session — TradingGurukul" }];
}

const card = "rounded-2xl border border-ex-border bg-ex-panel p-5 shadow-card";
const field = "w-full rounded-xl border border-ex-border bg-ex-panel-2 px-3 py-2 text-body text-ex-text outline-none focus:border-ex-accent";
const iso = (ms: number) => {
  const x = new Date(ms);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};

type Sym = { key: string; display: string; ins: Instrument };

/** The page's frame in either look. */
function Wrap({ children }: { children: React.ReactNode }) {
  if (useStyle() !== "mono") return <Frame width="max-w-3xl backtests">{children}</Frame>;
  return (
    <MonoFrame
      title="Backtest"
      icon="backtest"
      className="backtests h-full"
      tabs={
        <Link to="/backtests" className="mono-tab">
          ← Back to dashboard
        </Link>
      }
    >
      <div className="mono-body mx-auto max-w-3xl [&_form>section]:rounded-lg [&_form>section]:shadow-none">{children}</div>
    </MonoFrame>
  );
}

export default function NewBacktestPage() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [syms, setSyms] = useState<Sym[]>([]);
  const [balance, setBalance] = useState("100000");
  const [currency, setCurrency] = useState("INR");
  const [ccyTouched, setCcyTouched] = useState(false);
  const [from, setFrom] = useState(() => iso(Date.now() - 365 * 86400e3));
  const [to, setTo] = useState(() => iso(Date.now()));
  const [params] = useSearchParams();
  const [mode, setMode] = useState<"practice" | "prop">(params.get("mode") === "prop" ? "prop" : "practice");
  const [prop, setProp] = useState({ profitTargetPct: "10", maxDailyLossPct: "5", maxTotalLossPct: "10" });
  const [costs, setCosts] = useState({ spread: "", commissionPerLot: "", commissionPct: "" });
  const [risk, setRisk] = useState({ defaultRiskPct: "1", autoBreakevenR: "" });
  const [coverages, setCoverages] = useState<Record<string, Coverage>>({});
  // After the first submit, field errors follow the form as it is edited; the server's stay until the next submit.
  const [tried, setTried] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The currency follows the first symbol's quote currency until the user edits it.
  useEffect(() => {
    if (!ccyTouched && syms[0]) setCurrency(quoteCurrency(syms[0].ins));
  }, [syms, ccyTouched]);

  // Stored history per symbol, fetched once per key.
  useEffect(() => {
    for (const s of syms) {
      if (s.key in coverages) continue;
      getCoverage(s.key)
        .then((c) => setCoverages((all) => ({ ...all, [s.key]: c })))
        .catch(() => setCoverages((all) => ({ ...all, [s.key]: null })));
    }
  }, [syms, coverages]);

  const range = rangeFromDates(from, to);
  const report = useMemo(() => coverageReport(syms, coverages, range?.range_start ?? null), [syms, coverages, range?.range_start]);

  const collect = (): SessionForm => ({
    name,
    mode,
    currency: currency.trim().toUpperCase(),
    starting_balance: balance,
    range_start: range?.range_start ?? null,
    range_end: range?.range_end ?? null,
    symbols: syms.map((s) => s.key),
    costs,
    risk,
    prop_rules: mode === "prop" ? prop : null,
  });

  const errors: Record<string, string> = tried ? { ...serverErrors, ...validateSessionForm(collect()).errors } : {};

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setTried(true);
    setServerErrors({});
    const { ok, body } = buildSessionBody(collect());
    if (!ok || !body) return;
    setSaving(true);
    try {
      const created = await createSession(body);
      navigate(`/backtests/${created.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.fields) setServerErrors(err.fields);
      setFormError(humanizeApiError(err));
      setSaving(false);
    }
  };

  const err = (k: string) => errors[k] && <p className="mt-1 text-label text-ex-down">{errors[k]}</p>;

  return (
    <Wrap>
      <div className="text-label text-ex-muted mono:hidden">
        <Link to="/backtests" className="hover:text-ex-text">
          Backtest
        </Link>{" "}
        / New session
      </div>
      <h1 className="mt-2 text-[26px] font-semibold tracking-tight text-ex-text">New backtest session</h1>
      <p className="mt-1 text-body text-ex-muted">Set up what you will replay. You can start trading it right after.</p>

      <form onSubmit={submit} noValidate className="mt-5 space-y-4">
        <section className={card}>
          <h2 className="text-control font-medium text-ex-text">Market</h2>
          <div className="mt-4 space-y-4">
            <Field label="Name">
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="e.g. EURUSD week 1 practice" className={field} />
              {err("name")}
            </Field>
            <Field label={`Symbols (1–${MAX_SYMBOLS})`}>
              <div className="flex flex-wrap gap-2">
                {syms.map((s) => (
                  <span key={s.key} className="inline-flex items-center gap-1 rounded-full border border-ex-border bg-ex-panel-2 py-1 pl-3 pr-1.5 text-body text-ex-text">
                    {s.display}
                    <button type="button" aria-label={`Remove ${s.display}`} onClick={() => setSyms(syms.filter((x) => x.key !== s.key))} className="rounded-full px-1.5 text-ex-muted hover:bg-ex-hover hover:text-ex-text">
                      ×
                    </button>
                  </span>
                ))}
              </div>
              {syms.length < MAX_SYMBOLS && (
                <SymbolPicker
                  exclude={syms.map((s) => s.key)}
                  onPick={(ins) => setSyms((all) => (all.some((x) => x.key === ins.key) ? all : [...all, { key: ins.key, display: ins.display || ins.symbol || ins.key, ins }]))}
                />
              )}
              {err("symbols")}
              {report.lines.length > 0 && (
                <div className="mt-2 space-y-0.5 text-label text-ex-muted">
                  {report.lines.map((l) => (
                    <p key={l.key}>
                      {syms.length > 1 && <b className="font-medium text-ex-text">{l.display}: </b>}
                      {l.text}
                    </p>
                  ))}
                  {report.warning && <p className="text-ex-star">{report.warning}</p>}
                </div>
              )}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="From">
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={field} />
                {err("range_start")}
              </Field>
              <Field label="To">
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={field} />
                {err("range_end")}
              </Field>
            </div>
          </div>
        </section>

        <section className={card}>
          <h2 className="text-control font-medium text-ex-text">Account</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Starting balance">
              <input type="number" step="any" min="0" value={balance} onChange={(e) => setBalance(e.target.value)} className={field} />
              {err("starting_balance")}
            </Field>
            <Field label="Currency">
              <input
                value={currency}
                maxLength={10}
                onChange={(e) => {
                  setCcyTouched(true);
                  setCurrency(e.target.value.toUpperCase());
                }}
                className={field}
              />
              {err("currency")}
            </Field>
            <Field label="Mode">
              <select value={mode} onChange={(e) => setMode(e.target.value as "practice" | "prop")} className={field}>
                <option value="practice">Practice</option>
                <option value="prop">Prop firm challenge</option>
              </select>
              {err("mode")}
            </Field>
          </div>
          {mode === "prop" && (
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <NumField label="Profit target %" value={prop.profitTargetPct} onChange={(v) => setProp({ ...prop, profitTargetPct: v })} error={errors["prop_rules.profitTargetPct"]} />
              <NumField label="Max daily loss %" value={prop.maxDailyLossPct} onChange={(v) => setProp({ ...prop, maxDailyLossPct: v })} error={errors["prop_rules.maxDailyLossPct"]} />
              <NumField label="Max total loss %" value={prop.maxTotalLossPct} onChange={(v) => setProp({ ...prop, maxTotalLossPct: v })} error={errors["prop_rules.maxTotalLossPct"]} />
            </div>
          )}
        </section>

        <section className={card}>
          <h2 className="text-control font-medium text-ex-text">Costs and risk</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <NumField label="Spread (price units)" hint="Half is charged on each side of a fill" placeholder="0" value={costs.spread} onChange={(v) => setCosts({ ...costs, spread: v })} error={errors["costs.spread"]} />
            <NumField label="Commission per unit" hint="Replaces the default charges when set" placeholder="0" value={costs.commissionPerLot} onChange={(v) => setCosts({ ...costs, commissionPerLot: v })} error={errors["costs.commissionPerLot"]} />
            <NumField label="Commission %" hint="Of price × quantity" placeholder="0" value={costs.commissionPct} onChange={(v) => setCosts({ ...costs, commissionPct: v })} error={errors["costs.commissionPct"]} />
            <NumField label="Default risk %" hint="Pre-fills the order ticket; sizing needs a stop" value={risk.defaultRiskPct} onChange={(v) => setRisk({ ...risk, defaultRiskPct: v })} error={errors["risk.defaultRiskPct"]} />
            <NumField label="Auto-breakeven at R" hint="Blank = off; moves the stop to entry at that R" placeholder="off" value={risk.autoBreakevenR} onChange={(v) => setRisk({ ...risk, autoBreakevenR: v })} error={errors["risk.autoBreakevenR"]} />
          </div>
        </section>

        {formError && (
          <p role="alert" className="text-body text-ex-down">
            {formError}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Link to="/backtests" className="flex h-10 items-center rounded-full border border-ex-border bg-ex-panel px-4 text-body text-ex-text hover:bg-ex-panel-2">
            Cancel
          </Link>
          <button type="submit" disabled={saving} className="flex h-10 items-center rounded-full bg-ex-accent px-5 text-body font-medium text-ex-on-accent hover:bg-ex-accent-hover disabled:opacity-60">
            {saving ? "Creating…" : "Create session"}
          </button>
        </div>
      </form>
    </Wrap>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="block text-label font-medium text-ex-muted">{label}</label>
      <div className="mt-1">{children}</div>
      {hint && <p className="mt-1 text-micro text-ex-muted">{hint}</p>}
    </div>
  );
}

function NumField({ label, hint, value, onChange, error, placeholder }: { label: string; hint?: string; value: string; onChange: (v: string) => void; error?: string; placeholder?: string }) {
  return (
    <Field label={label} hint={hint}>
      <input type="number" step="any" min="0" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className={field} />
      {error && <p className="mt-1 text-label text-ex-down">{error}</p>}
    </Field>
  );
}

/** Type to search the terminal's instruments; Enter or a click adds the highlighted one. */
function SymbolPicker({ exclude, onPick }: { exclude: string[]; onPick: (ins: Instrument) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Instrument[]>([]);
  const [sel, setSel] = useState(0);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setRows([]);
      return;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      searchInstruments(term, ctl.signal)
        .then((r) => {
          setRows(r);
          setSel(0);
          setError(null);
        })
        .catch((e) => {
          if (!ctl.signal.aborted) setError(humanizeApiError(e));
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const shown = rows.filter((r) => !exclude.includes(r.key));
  const pick = (ins: Instrument | undefined) => {
    if (!ins) return;
    onPick(ins);
    setQ("");
    setRows([]);
  };

  return (
    <div ref={box} className="relative mt-2">
      <input
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setSel((i) => Math.min(shown.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSel((i) => Math.max(0, i - 1));
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(shown[sel]);
          } else if (e.key === "Escape") setOpen(false);
        }}
        placeholder="Add a symbol: EURUSD, RELIANCE, BTCUSDT…"
        aria-label="Search symbols"
        className={field}
      />
      {error && <p className="mt-1 text-label text-ex-down">{error}</p>}
      {open && shown.length > 0 && (
        <ul role="listbox" className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-ex-border bg-ex-panel py-1 shadow-card">
          {shown.map((r, i) => (
            <li key={r.key} role="option" aria-selected={i === sel}>
              <button
                type="button"
                onMouseEnter={() => setSel(i)}
                onClick={() => pick(r)}
                className={`flex w-full items-baseline gap-3 px-3 py-2 text-left text-body ${i === sel ? "bg-ex-panel-2" : ""}`}
              >
                <b className="font-medium text-ex-text">{r.display || r.symbol}</b>
                <span className="min-w-0 flex-1 truncate text-label text-ex-muted">{r.name}</span>
                <span className="text-micro text-ex-muted">{r.exch}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
