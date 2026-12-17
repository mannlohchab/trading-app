// Under the replay chart: open positions (with their stop and target, live profit, break-even and
// partial closes), resting orders, and the history of closed trades with a journal note and tags
// for each.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatUsd } from "../../lib/format";
import type { ReplayTrade } from "../../lib/api/replay";
import { rMultipleOf, unrealizedPnl, type PendingOrder, type ReplayPosition } from "../../lib/replay/engine";
import { duration, money, rText, shortMoment, tone } from "../../lib/replay/format";
import { formatSize } from "../../lib/replay/instrument";
import type { ReplaySessionStore, ReplaySnapshot } from "../../lib/replay/session-store";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Tabs } from "../ui/Tabs";
import { useToast } from "../ui/Toast";

export type BlotterTab = "positions" | "orders" | "history";

const EXIT_LABEL: Record<string, string> = { TP: "Take profit", SL: "Stop loss", MANUAL: "Closed by hand", END: "Session end" };

export function ReplayBlotter({
  store,
  snapshot,
  open,
  onToggle,
  height,
  tab,
  onTabChange,
}: {
  store: ReplaySessionStore;
  snapshot: ReplaySnapshot;
  open: boolean;
  onToggle: () => void;
  height: number;
  tab: BlotterTab;
  onTabChange: (tab: BlotterTab) => void;
}) {
  const { toast } = useToast();
  const { engine, trades } = snapshot;
  const act = (problem: string | null, title = "Couldn't do that") => {
    if (problem) toast({ id: "replay-action", tone: "error", title, description: problem });
  };

  return (
    <section aria-label="Positions, orders and history" className="flex shrink-0 flex-col border-t border-ex-border bg-ex-panel" style={{ height: open ? height : 34 }}>
      <header className="flex h-[34px] shrink-0 items-stretch gap-2 border-b border-ex-border pl-1.5 pr-1">
        <Tabs
          label="Blotter"
          size="sm"
          value={tab}
          onChange={(next) => {
            onTabChange(next);
            if (!open) onToggle();
          }}
          items={[
            { id: "positions", label: "Positions", count: engine.positions.length },
            { id: "orders", label: "Orders", count: engine.orders.length },
            { id: "history", label: "History", count: trades.length },
          ]}
        />
        <div className="ml-auto flex items-center gap-1">
          {open && tab === "positions" && engine.positions.length > 1 && (
            <Button size="sm" variant="ghost" onClick={() => act(store.closeAll())}>
              Close all
            </Button>
          )}
          <IconButton label={open ? "Collapse" : "Expand"} onClick={onToggle}>
            <Icon size={14} strokeWidth={1.8}>
              {open ? <path d="M6 9l6 6 6-6" /> : <path d="M6 15l6-6 6 6" />}
            </Icon>
          </IconButton>
        </div>
      </header>
      {open && (
        <div className="min-h-0 flex-1 overflow-auto">
          {tab === "positions" && <Positions store={store} snapshot={snapshot} onResult={act} />}
          {tab === "orders" && <Orders store={store} snapshot={snapshot} onResult={act} />}
          {tab === "history" && <History store={store} snapshot={snapshot} />}
        </div>
      )}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-center text-body text-ex-muted">{children}</p>;
}

const TH = "sticky top-0 z-[1] whitespace-nowrap bg-ex-panel px-3 py-1.5 text-left text-micro font-medium uppercase tracking-wide text-ex-muted";
const TD = "whitespace-nowrap px-3 py-1.5 font-mono text-label text-ex-text";
/** The row's buttons stay in view at the right edge while the columns scroll under them. */
const ACTIONS = "sticky right-0 whitespace-nowrap bg-ex-panel px-3 py-1 text-right shadow-[-12px_0_12px_-12px_color-mix(in_srgb,var(--color-ex-shade)_55%,transparent)]";

function SideBadge({ side }: { side: "long" | "short" }) {
  return <span className={`rounded px-1.5 py-0.5 font-sans text-micro font-semibold ${side === "long" ? "bg-ex-up/15 text-ex-up" : "bg-ex-down/15 text-ex-down"}`}>{side === "long" ? "LONG" : "SHORT"}</span>;
}

/** A price that can be edited in place: Enter or leaving the field applies it, empty removes the level. */
function LevelInput({ label, value, precision, onCommit, required = false }: { label: string; value: number | null; precision: number; onCommit: (value: number | null) => void; required?: boolean }) {
  const shown = value === null ? "" : value.toFixed(precision);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  /** Escape leaves the field without applying what was typed. */
  const cancelled = useRef(false);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      return setText(shown);
    }
    const trimmed = text.trim();
    if (trimmed === shown) return;
    // A level that cannot be removed (an order's price) goes back to what it was.
    if (trimmed === "") return required ? setText(shown) : onCommit(null);
    const next = Number(trimmed);
    if (!Number.isFinite(next) || next <= 0) return setText(shown);
    onCommit(next);
    // A refused change leaves the old level in place: show it again.
    setText(shown);
  };
  return (
    <input
      aria-label={label}
      value={text}
      placeholder="—"
      inputMode="decimal"
      onChange={(e) => setText(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
      className="h-6 w-24 rounded border border-transparent bg-ex-well px-1.5 font-mono text-label text-ex-text outline-none placeholder:text-ex-muted hover:border-ex-border-strong focus:border-ex-accent"
    />
  );
}

function Positions({ store, snapshot, onResult }: { store: ReplaySessionStore; snapshot: ReplaySnapshot; onResult: (problem: string | null) => void }) {
  const { engine, price, precision, spec } = snapshot;
  if (!engine.positions.length) return <Empty>No open positions. Buy or sell from the order ticket, then play the replay.</Empty>;
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          {["Side", "Size", "Entry", "Stop loss", "Take profit", "P&L", "R", "Opened", ""].map((h) => (
            <th key={h} className={TH}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {engine.positions.map((p: ReplayPosition) => {
          const pnl = price === null ? null : unrealizedPnl(p, price, (at) => store.rate(at));
          const r = price === null ? null : rMultipleOf(p, price);
          const inProfit = price !== null && (p.side === "long" ? price > p.entryPrice : price < p.entryPrice);
          return (
            <tr key={p.id} className="border-t border-ex-border hover:bg-fg/[0.02]">
              <td className={TD}>
                <SideBadge side={p.side} />
              </td>
              <td className={TD}>{formatSize(p.quantity, spec!)}</td>
              <td className={TD}>{formatUsd(p.entryPrice, precision)}</td>
              <td className={TD}>
                <LevelInput label="Stop loss" value={p.stopLoss} precision={precision} onCommit={(v) => onResult(store.setProtection(p.id, { stopLoss: v }))} />
              </td>
              <td className={TD}>
                <LevelInput label="Take profit" value={p.takeProfit} precision={precision} onCommit={(v) => onResult(store.setProtection(p.id, { takeProfit: v }))} />
              </td>
              <td className={`${TD} font-semibold ${tone(pnl)}`}>{money(pnl, true)}</td>
              <td className={`${TD} ${tone(r)}`}>{rText(r)}</td>
              <td className={`${TD} text-ex-muted`}>{shortMoment(p.entryTime)}</td>
              <td className={ACTIONS}>
                <div className="inline-flex items-center gap-1">
                  <Button size="sm" variant="ghost" disabled={!inProfit || p.stopLoss === p.entryPrice} title="Move the stop loss to the entry price" onClick={() => onResult(store.breakEven(p.id))}>
                    Break-even
                  </Button>
                  <Button size="sm" variant="ghost" title="Close half of the position at the current price" onClick={() => onResult(store.closePosition(p.id, 0.5))}>
                    Close 50%
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => onResult(store.closePosition(p.id))}>
                    Close
                  </Button>
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Orders({ store, snapshot, onResult }: { store: ReplaySessionStore; snapshot: ReplaySnapshot; onResult: (problem: string | null) => void }) {
  const { engine, precision, spec } = snapshot;
  if (!engine.orders.length) return <Empty>No resting orders. Place a limit or a stop order to enter when the price gets there.</Empty>;
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          {["Order", "Size", "Price", "Stop loss", "Take profit", "Placed", ""].map((h) => (
            <th key={h} className={TH}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {engine.orders.map((o: PendingOrder) => (
          <tr key={o.id} className="border-t border-ex-border hover:bg-fg/[0.02]">
            <td className={TD}>
              <span className="flex items-center gap-2">
                <SideBadge side={o.side} />
                <span className="font-sans text-ex-muted">{o.side === "long" ? "Buy" : "Sell"} {o.type}</span>
              </span>
            </td>
            <td className={TD}>{formatSize(o.quantity, spec!)}</td>
            <td className={TD}>
              <LevelInput label="Order price" value={o.price} precision={precision} required onCommit={(v) => (v === null ? undefined : onResult(store.modifyOrder(o.id, { price: v })))} />
            </td>
            <td className={TD}>
              <LevelInput label="Stop loss" value={o.stopLoss} precision={precision} onCommit={(v) => onResult(store.modifyOrder(o.id, { stopLoss: v }))} />
            </td>
            <td className={TD}>
              <LevelInput label="Take profit" value={o.takeProfit} precision={precision} onCommit={(v) => onResult(store.modifyOrder(o.id, { takeProfit: v }))} />
            </td>
            <td className={`${TD} text-ex-muted`}>{shortMoment(o.createdTime)}</td>
            <td className={ACTIONS}>
              <Button size="sm" variant="outline" onClick={() => store.cancelOrder(o.id)}>
                Cancel
              </Button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function History({ store, snapshot }: { store: ReplaySessionStore; snapshot: ReplaySnapshot }) {
  const { trades, precision, spec } = snapshot;
  const [openId, setOpenId] = useState<string | null>(null);
  if (!trades.length) return <Empty>Closed trades appear here, each with a place for your notes.</Empty>;
  const rows = [...trades].reverse();
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          {["#", "Side", "Size", "Entry", "Exit", "P&L", "R", "Held", "Closed", "Exit", "Journal"].map((h, i) => (
            <th key={`${h}${i}`} className={TH}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((t, i) => {
          const open = openId === t.clientId;
          return (
            <HistoryRow
              key={t.clientId}
              number={trades.length - i}
              trade={t}
              precision={precision}
              size={formatSize(t.quantity, spec!)}
              open={open}
              onToggle={() => setOpenId(open ? null : t.clientId)}
              onSave={(patch) => store.updateJournal(t.clientId, patch)}
            />
          );
        })}
      </tbody>
    </table>
  );
}

function HistoryRow({
  number,
  trade,
  precision,
  size,
  open,
  onToggle,
  onSave,
}: {
  number: number;
  trade: ReplayTrade;
  precision: number;
  size: string;
  open: boolean;
  onToggle: () => void;
  onSave: (patch: { notes: string; tags: string[] }) => Promise<string | null>;
}) {
  const { toast } = useToast();
  const [notes, setNotes] = useState(trade.notes);
  const [tags, setTags] = useState(trade.tags.join(", "));
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) {
      setNotes(trade.notes);
      setTags(trade.tags.join(", "));
    }
    // Opening the row loads what is saved; typing must not be overwritten by a re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = async () => {
    setSaving(true);
    const list = [...new Set(tags.split(",").map((t) => t.trim().slice(0, 24)).filter(Boolean))].slice(0, 8);
    const problem = await onSave({ notes: notes.trim(), tags: list });
    setSaving(false);
    if (problem) toast({ tone: "error", title: "Couldn't save the note", description: problem });
    else onToggle();
  };

  const journaled = trade.notes.length > 0 || trade.tags.length > 0;
  return (
    <>
      <tr className="border-t border-ex-border hover:bg-fg/[0.02]">
        <td className={`${TD} text-ex-muted`}>{number}</td>
        <td className={TD}>
          <SideBadge side={trade.side} />
        </td>
        <td className={TD}>{size}</td>
        <td className={TD}>{formatUsd(trade.entryPrice, precision)}</td>
        <td className={TD}>{formatUsd(trade.exitPrice, precision)}</td>
        <td className={`${TD} font-semibold ${tone(trade.pnl)}`}>{money(trade.pnl, true)}</td>
        <td className={`${TD} ${tone(trade.rMultiple)}`}>{rText(trade.rMultiple)}</td>
        <td className={`${TD} text-ex-muted`}>{duration(trade.exitTime - trade.entryTime)}</td>
        <td className={`${TD} text-ex-muted`}>{shortMoment(trade.exitTime)}</td>
        <td className={`${TD} font-sans text-ex-muted`}>{EXIT_LABEL[trade.exitReason] ?? trade.exitReason}</td>
        <td className="px-3 py-1">
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className={`press flex max-w-[260px] items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-label ${journaled ? "text-ex-text" : "text-ex-muted"} hover:bg-ex-panel-2`}
          >
            <Icon size={12}>
              <path d="M5 4h11l3 3v13H5zM9 9h6M9 13h6M9 17h3" />
            </Icon>
            <span className="truncate">{journaled ? trade.notes || trade.tags.join(", ") : "Add a note"}</span>
          </button>
        </td>
      </tr>
      {open && (
        <tr className="border-t border-ex-border bg-fg/[0.02]">
          <td colSpan={11} className="px-3 py-3">
            <div className="flex max-w-3xl flex-col gap-2">
              <textarea
                aria-label={`Note for trade ${number}`}
                value={notes}
                maxLength={2000}
                rows={3}
                autoFocus
                placeholder="Why did you take it? What did you see, and what would you do differently?"
                onChange={(e) => setNotes(e.target.value)}
                className="w-full resize-y rounded-lg border border-ex-field bg-ex-well px-3 py-2 text-body text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent"
              />
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={`Tags for trade ${number}`}
                  value={tags}
                  placeholder="Tags, separated by commas: breakout, london, revenge"
                  onChange={(e) => setTags(e.target.value)}
                  className="h-8 min-w-0 flex-1 rounded-lg border border-ex-field bg-ex-well px-3 text-body text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent"
                />
                <Button size="sm" variant="ghost" onClick={onToggle}>
                  Cancel
                </Button>
                <Button size="sm" variant="primary" disabled={saving} onClick={() => void save()}>
                  {saving ? "Saving…" : "Save note"}
                </Button>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
