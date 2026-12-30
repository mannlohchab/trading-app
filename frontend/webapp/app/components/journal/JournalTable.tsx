// The journal's table, laid out like a Notion database: column headers with their menus and resize
// handles, a "+" for a new property, rows with a hover gutter (add below, drag to move, row menu),
// cells that open their editor on click, and a "New" row at the bottom.
import { useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { CellValue, Column, ColumnType, Entry, Journal, Values } from "../../lib/api/journal";
import { ADDABLE_TYPES, between, filterRows, newKey, sortRows, TYPE_LABELS } from "../../lib/journal-table";
import { CellEditor, CellView, Checkbox, Lightbox } from "./Cells";
import { ColumnMenu } from "./ColumnMenu";
import { I, TypeIcon } from "./icons";
import { Popover, PopItem, PopSeparator } from "./Popover";
import { Toolbar } from "./Toolbar";
import type { JournalActions } from "./useJournal";

const DEFAULT_WIDTH = 180;
const GUTTER = 52;

type Editing = { entryId: string; columnId: string; anchor: HTMLElement };
type Drop = { id: string; after: boolean };

export function JournalTable({ journal, entries, actions }: { journal: Journal; entries: Entry[]; actions: JournalActions }) {
  const { columns, view } = journal;
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [columnMenu, setColumnMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [addProperty, setAddProperty] = useState<HTMLElement | null>(null);
  const [rowMenu, setRowMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [filterFor, setFilterFor] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ ids: string[]; index: number } | null>(null);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [dropImages, setDropImages] = useState<string | null>(null);

  const hidden = new Set(view.hidden ?? []);
  const visible = columns.filter((c) => c.type === "title" || !hidden.has(c.id));
  const sorted = !!view.sorts?.length;
  const wrap = !!view.wrap;
  const rows = useMemo(
    () => filterRows(sortRows(entries, columns, view.sorts), columns, view.filters, search),
    [entries, columns, view.sorts, view.filters, search],
  );
  const widthOf = (c: Column) => widths[c.id] ?? c.width ?? DEFAULT_WIDTH;
  const tableWidth = visible.reduce((sum, c) => sum + widthOf(c), 0);
  const filtering = !!view.filters?.length || !!search;

  const byPosition = useMemo(() => [...entries].sort((a, b) => a.position - b.position), [entries]);

  /** Values that keep a new row inside the active filters (Result is TP → the row starts as TP). */
  const filterSeed = (): Values | undefined => {
    const seed: Values = {};
    for (const f of view.filters ?? []) {
      const c = columns.find((x) => x.id === f.columnId);
      if (!c) continue;
      if (f.op === "checked" && c.type === "checkbox") seed[c.id] = true;
      if (f.op === "is" && f.value) {
        if (c.type === "select") seed[c.id] = f.value;
        else if (c.type === "multi_select") seed[c.id] = [f.value];
        else if (c.type === "text" || c.type === "title" || c.type === "url") seed[c.id] = f.value;
        else if (c.type === "date") seed[c.id] = f.value;
        else if (c.type === "number" && Number.isFinite(Number(f.value))) seed[c.id] = Number(f.value);
      }
      if (f.op === "contains" && f.value && (c.type === "text" || c.type === "title")) seed[c.id] = f.value;
      if (f.op === "contains" && f.value && c.type === "multi_select") seed[c.id] = [f.value];
    }
    return Object.keys(seed).length ? seed : undefined;
  };

  const newAtBottom = () => void actions.addRow(between(byPosition.at(-1)?.position, undefined), filterSeed());
  const newAtTop = () => void actions.addRow(between(undefined, byPosition[0]?.position), filterSeed());
  const insertNear = (entryId: string, after: boolean) => {
    const i = byPosition.findIndex((e) => e.id === entryId);
    if (i < 0) return;
    const pos = after ? between(byPosition[i]!.position, byPosition[i + 1]?.position) : between(byPosition[i - 1]?.position, byPosition[i]!.position);
    void actions.addRow(pos, filterSeed());
  };

  const updateColumn = (column: Column) => actions.setColumns(journal.columns.map((c) => (c.id === column.id ? column : c)));

  const addColumn = (type: ColumnType) => {
    const column: Column = { id: newKey(), name: TYPE_LABELS[type], type, width: type === "text" ? 240 : DEFAULT_WIDTH };
    if (type === "select" || type === "multi_select") column.options = [];
    void actions.setColumns([...columns, column]);
    setAddProperty(null);
  };

  // --- Column resize ---------------------------------------------------------------------------
  const startResize = (column: Column, e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widthOf(column);
    let last = startW;
    const move = (ev: PointerEvent) => {
      last = Math.round(Math.min(800, Math.max(60, startW + ev.clientX - startX)));
      setWidths((w) => ({ ...w, [column.id]: last }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      if (last !== startW) void actions.setColumns(journal.columns.map((c) => (c.id === column.id ? { ...c, width: last } : c)));
      setWidths((w) => {
        const { [column.id]: _, ...rest } = w;
        return rest;
      });
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // --- Row drag --------------------------------------------------------------------------------
  const onRowDragOver = (e: DragEvent<HTMLDivElement>, id: string) => {
    if (!dragging || sorted) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const r = e.currentTarget.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    if (drop?.id !== id || drop.after !== after) setDrop({ id, after });
  };
  const onRowDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!dragging || !drop || sorted) return;
    e.preventDefault();
    const list = byPosition.filter((x) => x.id !== dragging);
    const i = list.findIndex((x) => x.id === drop.id);
    if (i >= 0) {
      const pos = drop.after ? between(list[i]!.position, list[i + 1]?.position) : between(list[i - 1]?.position, list[i]!.position);
      actions.moveRow(dragging, pos);
    }
    setDragging(null);
    setDrop(null);
  };

  const editingEntry = editing && entries.find((e) => e.id === editing.entryId);
  const editingColumn = editing && columns.find((c) => c.id === editing.columnId);
  const menuColumn = columnMenu && columns.find((c) => c.id === columnMenu.id);
  const menuEntry = rowMenu && entries.find((e) => e.id === rowMenu.id);

  const openCell = (entry: Entry, column: Column, el: HTMLElement) => {
    if (column.type === "checkbox") return;
    setEditing({ entryId: entry.id, columnId: column.id, anchor: el });
  };

  const removeRow = (entry: Entry) => {
    const filled = Object.keys(entry.values).length > 0;
    if (filled && !window.confirm("Delete this row and everything in it?")) return;
    actions.deleteRow(entry.id);
  };

  return (
    <div>
      <div className="jr-content jr-content--bar">
        <div className="jr-indent">
          <Toolbar
          columns={columns}
          view={view}
          onView={actions.setView}
          search={search}
          onSearch={setSearch}
          onNew={newAtBottom}
          onNewTop={newAtTop}
          filterFor={filterFor}
          onFilterHandled={() => setFilterFor(null)}
          />
        </div>
      </div>

      <div className="jr-bleed overflow-x-auto pb-3" role="grid" aria-label={journal.title} aria-rowcount={rows.length + 1}>
        <div className="jr-sheet" style={{ width: GUTTER + tableWidth + 34 }}>
          {/* Header */}
          <div className="flex" role="row">
            <div style={{ width: GUTTER }} className="jr-gutter shrink-0" />
            <div className="jr-head flex border-b border-[var(--jr-line)]">
              {visible.map((c) => (
                <div key={c.id} role="columnheader" className="jr-cell relative shrink-0" style={{ width: widthOf(c) }}>
                  <button
                    type="button"
                    onClick={(e) => setColumnMenu({ id: c.id, anchor: e.currentTarget })}
                    className="flex h-[34px] w-full items-center gap-1.5 px-2 text-left text-body text-ex-muted mono:h-9 mono:px-3 transition-colors hover:bg-fg/[0.04]"
                  >
                    <span className="shrink-0 opacity-80">
                      <TypeIcon type={c.type} />
                    </span>
                    <span className="truncate">{c.name}</span>
                  </button>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize ${c.name}`}
                    onPointerDown={(e) => startResize(c, e)}
                    className="absolute -right-[3px] top-0 z-10 h-full w-[6px] cursor-col-resize hover:bg-ex-accent/60"
                  />
                </div>
              ))}
              <button
                type="button"
                aria-label="Add a property"
                title="Add a property"
                onClick={(e) => setAddProperty(e.currentTarget)}
                className="flex h-[34px] w-[34px] shrink-0 items-center justify-center mono:h-9 text-ex-muted hover:bg-fg/[0.04] hover:text-ex-text"
              >
                {I.plus}
              </button>
            </div>
          </div>

          {/* Rows */}
          {rows.map((entry) => (
            <div
              key={entry.id}
              role="row"
              className={`jr-line group relative flex ${dragging === entry.id ? "opacity-40" : ""}`}
              onDragOver={(e) => onRowDragOver(e, entry.id)}
              onDrop={onRowDrop}
            >
              {drop?.id === entry.id && (
                <div className="pointer-events-none absolute right-0 z-10 h-[3px] rounded-full bg-ex-accent/80" style={{ left: GUTTER, [drop.after ? "bottom" : "top"]: -2 }} />
              )}
              <div style={{ width: GUTTER }} className="jr-gutter flex shrink-0 items-start justify-end gap-0.5 pr-1 pt-[7px] opacity-0 transition-opacity mono:pr-1.5 mono:pt-2.5 mono:opacity-100 group-hover:opacity-100 focus-within:opacity-100">
                <button
                  type="button"
                  aria-label="Add a row below"
                  title="Add a row below"
                  onClick={() => insertNear(entry.id, true)}
                  className="flex size-5 items-center justify-center rounded text-ex-faint mono:opacity-0 mono:focus-visible:opacity-100 mono:group-hover:opacity-100 hover:bg-fg/[0.07] hover:text-ex-text"
                >
                  {I.plus}
                </button>
                <button
                  type="button"
                  aria-label="Drag to move, click for the row menu"
                  title={sorted ? "Click for the row menu (rows can't be moved while sorted)" : "Drag to move · click for the menu"}
                  draggable={!sorted}
                  onDragStart={(e) => {
                    setDragging(entry.id);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", entry.id);
                    const row = e.currentTarget.closest('[role="row"]');
                    if (row instanceof HTMLElement) e.dataTransfer.setDragImage(row, GUTTER, 17);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setDrop(null);
                  }}
                  onClick={(e) => setRowMenu({ id: entry.id, anchor: e.currentTarget })}
                  className="flex h-5 w-4 cursor-grab items-center justify-center rounded text-ex-faint hover:bg-fg/[0.07] hover:text-ex-text active:cursor-grabbing"
                >
                  {I.drag}
                </button>
              </div>
              <div className="jr-row flex">
                {visible.map((c) => {
                  const value = entry.values[c.id];
                  const isEditing = editing?.entryId === entry.id && editing.columnId === c.id;
                  const imageDrop = c.type === "images";
                  return (
                    <div
                      key={c.id}
                      role="gridcell"
                      tabIndex={0}
                      onClick={(e) => openCell(entry, c, e.currentTarget)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && e.currentTarget === e.target) {
                          e.preventDefault();
                          if (c.type === "checkbox") void actions.setCell(entry.id, c.id, !value);
                          else openCell(entry, c, e.currentTarget);
                        }
                      }}
                      onDragOver={
                        imageDrop
                          ? (e) => {
                              if (dragging || !e.dataTransfer.types.includes("Files")) return;
                              e.preventDefault();
                              setDropImages(`${entry.id}:${c.id}`);
                            }
                          : undefined
                      }
                      onDragLeave={imageDrop ? () => setDropImages(null) : undefined}
                      onDrop={
                        imageDrop
                          ? (e) => {
                              if (dragging) return;
                              const files = Array.from(e.dataTransfer.files);
                              if (!files.length) return;
                              e.preventDefault();
                              e.stopPropagation();
                              setDropImages(null);
                              void actions.addImages(entry.id, c.id, files);
                            }
                          : undefined
                      }
                      className={`jr-cell flex min-h-[34px] shrink-0 cursor-default px-2 mono:min-h-10 mono:px-3 text-body text-ex-text outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-ex-accent)] ${
                        wrap ? "items-start py-[7px] mono:py-2.5" : "h-[34px] items-center overflow-hidden mono:h-10"
                      } ${isEditing ? "shadow-[inset_0_0_0_2px_var(--color-ex-accent)]" : ""} ${
                        dropImages === `${entry.id}:${c.id}` ? "bg-ex-accent/10 shadow-[inset_0_0_0_2px_var(--color-ex-accent)]" : ""
                      } ${c.type === "number" ? "justify-end" : ""}`}
                      style={{ width: widthOf(c) }}
                    >
                      {c.type === "checkbox" ? (
                        <Checkbox checked={value === true} onChange={(v) => void actions.setCell(entry.id, c.id, v)} />
                      ) : (
                        <CellView column={c} value={value} wrap={wrap} onOpenImage={(ids, index) => setLightbox({ ids, index })} />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {/* New row */}
          <div className="flex">
            <div style={{ width: GUTTER }} className="jr-gutter shrink-0" />
            <button
              type="button"
              onClick={newAtBottom}
              className="jr-new flex h-[34px] items-center gap-2 border-b border-[var(--jr-line)] px-2 mono:h-10 mono:px-3 text-body text-ex-muted transition-colors hover:bg-fg/[0.035] hover:text-ex-text"
              style={{ width: tableWidth + 34 }}
            >
              {I.plus} New
            </button>
          </div>
          <div className="flex h-9 items-center text-micro text-ex-muted" style={{ paddingLeft: GUTTER + 8 }}>
            {filtering ? `${rows.length} of ${entries.length} ${entries.length === 1 ? "row" : "rows"}` : `${entries.length} ${entries.length === 1 ? "row" : "rows"}`}
            {filtering && rows.length === 0 && entries.length > 0 && <span className="ml-2 text-ex-faint">· No rows match the filters or search.</span>}
          </div>
        </div>
      </div>

      {editing && editingEntry && editingColumn && (
        <CellEditor
          key={`${editing.entryId}:${editing.columnId}`}
          column={editingColumn}
          value={editingEntry.values[editingColumn.id]}
          anchor={editing.anchor}
          onChange={(v: CellValue) => void actions.setCell(editingEntry.id, editingColumn.id, v)}
          onClose={() => setEditing(null)}
          onColumnChange={updateColumn}
          onAddImages={(files) => void actions.addImages(editingEntry.id, editingColumn.id, files)}
          onOpenImage={(ids, index) => setLightbox({ ids, index })}
        />
      )}

      {columnMenu && menuColumn && (
        <ColumnMenu
          key={menuColumn.id}
          column={menuColumn}
          columns={columns}
          view={view}
          anchor={columnMenu.anchor}
          onClose={() => setColumnMenu(null)}
          onColumns={(next) => void actions.setColumns(next)}
          onView={actions.setView}
          onFilter={setFilterFor}
        />
      )}

      {addProperty && (
        <Popover anchor={addProperty} onClose={() => setAddProperty(null)} width={220} align="end" className="p-1" label="New property">
          <div className="px-2 pb-1 pt-1 text-micro text-ex-muted">Property type</div>
          {ADDABLE_TYPES.map((t) => (
            <PopItem key={t} icon={<TypeIcon type={t} />} label={TYPE_LABELS[t]} onClick={() => addColumn(t)} />
          ))}
        </Popover>
      )}

      {rowMenu && menuEntry && (
        <Popover anchor={rowMenu.anchor} onClose={() => setRowMenu(null)} width={210} className="p-1" label="Row menu">
          <PopItem icon={I.up} label="Insert above" onClick={() => { setRowMenu(null); insertNear(menuEntry.id, false); }} />
          <PopItem icon={I.down} label="Insert below" onClick={() => { setRowMenu(null); insertNear(menuEntry.id, true); }} />
          <PopItem icon={I.duplicate} label="Duplicate" onClick={() => { setRowMenu(null); void actions.duplicateRow(menuEntry.id); }} />
          <PopSeparator />
          <PopItem icon={I.trash} label="Delete" danger onClick={() => { setRowMenu(null); removeRow(menuEntry); }} />
        </Popover>
      )}

      {lightbox && <Lightbox ids={lightbox.ids} index={lightbox.index} onClose={() => setLightbox(null)} />}
    </div>
  );
}
