// The bar above the table: view tab on the left; filter, sort, search, properties and New on the right.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Column, FilterOp, FilterRule, SortRule, View } from "../../lib/api/journal";
import { FILTER_OPS, optionOf } from "../../lib/journal-table";
import { Tag } from "./Cells";
import { I, TypeIcon } from "./icons";
import { Popover, PopItem, PopSeparator } from "./Popover";

function ToolButton({ label, active, onClick, children, buttonRef }: { label: string; active?: boolean; onClick: () => void; children: ReactNode; buttonRef?: React.Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex size-7 items-center justify-center rounded-md transition-colors hover:bg-fg/[0.06] ${active ? "text-ex-accent-soft" : "text-ex-muted hover:text-ex-text"}`}
    >
      {children}
    </button>
  );
}

const field = "h-7 rounded-md border border-ex-border-strong bg-ex-panel-2 px-2 text-body text-ex-text outline-none focus:border-ex-accent";

export function Toolbar({
  columns,
  view,
  onView,
  search,
  onSearch,
  onNew,
  onNewTop,
  filterFor,
  onFilterHandled,
}: {
  columns: Column[];
  view: View;
  onView: (view: View) => void;
  search: string;
  onSearch: (q: string) => void;
  onNew: () => void;
  onNewTop: () => void;
  /** A column whose filter was asked for from its header menu. */
  filterFor: string | null;
  onFilterHandled: () => void;
}) {
  const [open, setOpen] = useState<"filter" | "sort" | "settings" | "new" | null>(null);
  const [searching, setSearching] = useState(!!search);
  const filterRef = useRef<HTMLButtonElement>(null);
  const sortRef = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const filters = view.filters ?? [];
  const sorts = view.sorts ?? [];

  useEffect(() => {
    if (!filterFor) return;
    const column = columns.find((c) => c.id === filterFor);
    if (column) {
      const op = FILTER_OPS[column.type][0]!.op;
      onView({ ...view, filters: [...filters, { columnId: column.id, op }] });
      setOpen("filter");
    }
    onFilterHandled();
  }, [filterFor]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  return (
    <div className="jr-toolbar flex items-center gap-1 border-b border-[var(--jr-line)] pb-1.5">
      <div className="flex h-7 items-center gap-1.5 rounded-full bg-fg/[0.06] px-3 text-label font-medium text-ex-text mono:rounded-md mono:border mono:border-ex-border mono:bg-[var(--mono-active)] mono:px-2.5 mono:text-[13px] mono:font-normal">
        {I.table}
        Table
      </div>
      {(filters.length > 0 || sorts.length > 0) && (
        <div className="ml-2 flex items-center gap-1 text-micro text-ex-muted">
          {sorts.length > 0 && (
            <button type="button" onClick={() => setOpen("sort")} className="rounded-full border border-ex-border px-2 py-0.5 hover:bg-fg/[0.05]">
              {sorts.length === 1 ? `Sorted by ${columns.find((c) => c.id === sorts[0]!.columnId)?.name ?? "?"}` : `${sorts.length} sorts`}
            </button>
          )}
          {filters.length > 0 && (
            <button type="button" onClick={() => setOpen("filter")} className="rounded-full border border-ex-border px-2 py-0.5 hover:bg-fg/[0.05]">
              {filters.length === 1 ? "1 filter" : `${filters.length} filters`}
            </button>
          )}
        </div>
      )}
      <div className="ml-auto flex items-center gap-0.5">
        <ToolButton label="Filter" active={filters.length > 0} onClick={() => setOpen(open === "filter" ? null : "filter")} buttonRef={filterRef}>
          {I.filter}
        </ToolButton>
        <ToolButton label="Sort" active={sorts.length > 0} onClick={() => setOpen(open === "sort" ? null : "sort")} buttonRef={sortRef}>
          {I.sort}
        </ToolButton>
        {searching ? (
          <div className="flex h-7 items-center gap-1 rounded-md px-1.5 text-ex-muted">
            {I.search}
            <input
              ref={searchRef}
              value={search}
              onChange={(e) => onSearch(e.target.value)}
              onBlur={() => !search && setSearching(false)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  onSearch("");
                  setSearching(false);
                }
              }}
              placeholder="Type to search…"
              className="h-7 w-40 bg-transparent text-body text-ex-text outline-none placeholder:text-ex-faint"
            />
          </div>
        ) : (
          <ToolButton label="Search" onClick={() => setSearching(true)}>
            {I.search}
          </ToolButton>
        )}
        <ToolButton label="Properties and layout" onClick={() => setOpen(open === "settings" ? null : "settings")} buttonRef={settingsRef}>
          {I.settings}
        </ToolButton>
        <div className="ml-1.5 flex h-7 overflow-hidden rounded-md bg-ex-accent text-ex-on-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] mono:shadow-none">
          <button type="button" onClick={onNew} className="px-2.5 text-label font-semibold hover:bg-white/10 mono:hover:bg-ex-on-accent/15">
            New
          </button>
          <button
            ref={newRef}
            type="button"
            aria-label="More ways to add"
            onClick={() => setOpen(open === "new" ? null : "new")}
            className="border-l border-white/25 px-1.5 hover:bg-white/10 mono:border-ex-on-accent/20 mono:hover:bg-ex-on-accent/15"
          >
            {I.chevron}
          </button>
        </div>
      </div>

      {open === "filter" && filterRef.current && (
        <Popover anchor={filterRef.current} onClose={() => setOpen(null)} width={460} align="end" className="p-2" label="Filters">
          <FilterEditor columns={columns} filters={filters} onChange={(f) => onView({ ...view, filters: f })} />
        </Popover>
      )}
      {open === "sort" && sortRef.current && (
        <Popover anchor={sortRef.current} onClose={() => setOpen(null)} width={340} align="end" className="p-2" label="Sorts">
          <SortEditor columns={columns} sorts={sorts} onChange={(s) => onView({ ...view, sorts: s })} />
        </Popover>
      )}
      {open === "settings" && settingsRef.current && (
        <Popover anchor={settingsRef.current} onClose={() => setOpen(null)} width={260} align="end" className="p-1" label="Properties">
          <PopItem icon={I.wrap} label="Wrap all cells" hint={view.wrap ? "On" : "Off"} onClick={() => onView({ ...view, wrap: !view.wrap })} />
          <PopSeparator />
          <div className="px-2 pb-1 pt-1 text-micro text-ex-muted">Properties shown in the table</div>
          {columns.map((c) => {
            const hidden = (view.hidden ?? []).includes(c.id);
            return (
              <PopItem
                key={c.id}
                icon={<TypeIcon type={c.type} />}
                label={c.name}
                hint={c.type === "title" ? "Always" : hidden ? I.eyeOff : I.eye}
                onClick={() => {
                  if (c.type === "title") return;
                  const set = new Set(view.hidden ?? []);
                  if (hidden) set.delete(c.id);
                  else set.add(c.id);
                  onView({ ...view, hidden: [...set] });
                }}
              />
            );
          })}
        </Popover>
      )}
      {open === "new" && newRef.current && (
        <Popover anchor={newRef.current} onClose={() => setOpen(null)} width={220} align="end" className="p-1" label="Add">
          <PopItem icon={I.down} label="New row at the bottom" onClick={() => { setOpen(null); onNew(); }} />
          <PopItem icon={I.up} label="New row at the top" onClick={() => { setOpen(null); onNewTop(); }} />
        </Popover>
      )}
    </div>
  );
}

function FilterEditor({ columns, filters, onChange }: { columns: Column[]; filters: FilterRule[]; onChange: (f: FilterRule[]) => void }) {
  const set = (i: number, rule: FilterRule) => onChange(filters.map((f, j) => (j === i ? rule : f)));
  return (
    <div className="flex flex-col gap-1.5">
      {!filters.length && <div className="px-1 py-1 text-body text-ex-muted">No filters. Show only the rows you want, e.g. Result is SL.</div>}
      {filters.map((f, i) => {
        const column = columns.find((c) => c.id === f.columnId) ?? columns[0]!;
        const ops = FILTER_OPS[column.type];
        const op = ops.find((o) => o.op === f.op) ?? ops[0]!;
        return (
          <div key={i} className="flex items-center gap-1.5">
            <span className="w-10 shrink-0 text-right text-micro text-ex-muted">{i === 0 ? "Where" : "And"}</span>
            <select
              value={column.id}
              onChange={(e) => {
                const c = columns.find((x) => x.id === e.target.value)!;
                set(i, { columnId: c.id, op: FILTER_OPS[c.type][0]!.op });
              }}
              className={`${field} w-32`}
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <select value={op.op} onChange={(e) => set(i, { ...f, op: e.target.value as FilterOp })} className={`${field} w-32`}>
              {ops.map((o) => (
                <option key={o.op} value={o.op}>{o.label}</option>
              ))}
            </select>
            {op.needsValue ? (
              column.type === "select" || column.type === "multi_select" ? (
                <select value={f.value ?? ""} onChange={(e) => set(i, { ...f, value: e.target.value })} className={`${field} min-w-0 flex-1`}>
                  <option value="">Pick…</option>
                  {(column.options ?? []).map((o) => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </select>
              ) : (
                <input
                  type={column.type === "date" ? "date" : column.type === "number" ? "number" : "text"}
                  value={f.value ?? ""}
                  onChange={(e) => set(i, { ...f, value: e.target.value })}
                  placeholder="Value"
                  className={`${field} min-w-0 flex-1`}
                />
              )
            ) : (
              <span className="flex-1" />
            )}
            <button type="button" aria-label="Remove filter" onClick={() => onChange(filters.filter((_, j) => j !== i))} className="rounded p-1 text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text">
              {I.close}
            </button>
          </div>
        );
      })}
      <div className="flex items-center justify-between pt-1">
        <button
          type="button"
          onClick={() => {
            const c = columns.find((x) => x.type === "select") ?? columns[0]!;
            onChange([...filters, { columnId: c.id, op: FILTER_OPS[c.type][0]!.op }]);
          }}
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-body text-ex-muted hover:bg-fg/[0.05] hover:text-ex-text"
        >
          {I.plus} Add a filter
        </button>
        {filters.length > 0 && (
          <button type="button" onClick={() => onChange([])} className="rounded-md px-2 py-1 text-body text-ex-down hover:bg-fg/[0.05]">
            Delete filters
          </button>
        )}
      </div>
      {filters.some((f) => {
        const c = columns.find((x) => x.id === f.columnId);
        return c && (c.type === "select" || c.type === "multi_select") && f.value && optionOf(c, f.value);
      }) && (
        <div className="flex flex-wrap items-center gap-1 border-t border-ex-border pt-2 text-micro text-ex-muted">
          Showing rows with
          {filters.map((f, i) => {
            const c = columns.find((x) => x.id === f.columnId);
            const o = c && optionOf(c, f.value);
            return o ? <Tag key={i} option={o} /> : null;
          })}
        </div>
      )}
    </div>
  );
}

function SortEditor({ columns, sorts, onChange }: { columns: Column[]; sorts: SortRule[]; onChange: (s: SortRule[]) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      {!sorts.length && <div className="px-1 py-1 text-body text-ex-muted">No sorts. Rows keep the order you gave them.</div>}
      {sorts.map((s, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <select value={s.columnId} onChange={(e) => onChange(sorts.map((x, j) => (j === i ? { ...x, columnId: e.target.value } : x)))} className={`${field} min-w-0 flex-1`}>
            {columns.filter((c) => c.type !== "images").map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <select value={s.dir} onChange={(e) => onChange(sorts.map((x, j) => (j === i ? { ...x, dir: e.target.value as "asc" | "desc" } : x)))} className={`${field} w-32`}>
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
          <button type="button" aria-label="Remove sort" onClick={() => onChange(sorts.filter((_, j) => j !== i))} className="rounded p-1 text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text">
            {I.close}
          </button>
        </div>
      ))}
      <div className="flex items-center justify-between pt-1">
        <button
          type="button"
          onClick={() => {
            const c = columns.find((x) => !sorts.some((s) => s.columnId === x.id) && x.type !== "images") ?? columns[0]!;
            onChange([...sorts, { columnId: c.id, dir: "asc" }]);
          }}
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-body text-ex-muted hover:bg-fg/[0.05] hover:text-ex-text"
        >
          {I.plus} Add a sort
        </button>
        {sorts.length > 0 && (
          <button type="button" onClick={() => onChange([])} className="rounded-md px-2 py-1 text-body text-ex-down hover:bg-fg/[0.05]">
            Delete sorts
          </button>
        )}
      </div>
    </div>
  );
}
