// The menu under a column header: rename, change type, sort, filter, hide, insert, duplicate, delete.
import { useState } from "react";
import type { Column, ColumnType, View } from "../../lib/api/journal";
import { ADDABLE_TYPES, FILTER_OPS, newKey, TYPE_LABELS } from "../../lib/journal-table";
import { I, TypeIcon } from "./icons";
import { Popover, PopItem, PopSeparator } from "./Popover";

export function ColumnMenu({
  column,
  columns,
  view,
  anchor,
  onClose,
  onColumns,
  onView,
  onFilter,
}: {
  column: Column;
  columns: Column[];
  view: View;
  anchor: HTMLElement;
  onClose: () => void;
  onColumns: (columns: Column[]) => void;
  onView: (view: View) => void;
  /** Opens the filter bar with a new filter on this column. */
  onFilter: (columnId: string) => void;
}) {
  const [name, setName] = useState(column.name);
  const [types, setTypes] = useState(false);
  const isTitle = column.type === "title";
  const index = columns.findIndex((c) => c.id === column.id);

  const rename = () => {
    const next = name.trim().slice(0, 60);
    if (next && next !== column.name) onColumns(columns.map((c) => (c.id === column.id ? { ...c, name: next } : c)));
  };

  const insert = (at: number) => {
    const fresh: Column = { id: newKey(), name: "Text", type: "text", width: 180 };
    const next = [...columns];
    next.splice(Math.max(1, at), 0, fresh);
    onColumns(next);
    onClose();
  };

  const setType = (type: ColumnType) => {
    const keepsOptions = type === "select" || type === "multi_select";
    onColumns(
      columns.map((c) =>
        c.id === column.id
          ? { ...c, type, options: keepsOptions ? (c.options ?? []) : undefined, name: c.name === TYPE_LABELS[c.type] ? TYPE_LABELS[type] : c.name }
          : c,
      ),
    );
    onClose();
  };

  const sort = (dir: "asc" | "desc") => {
    const others = (view.sorts ?? []).filter((s) => s.columnId !== column.id);
    onView({ ...view, sorts: [{ columnId: column.id, dir }, ...others] });
    onClose();
  };

  if (types) {
    return (
      <Popover anchor={anchor} onClose={onClose} width={220} className="p-1" label="Property type">
        <div className="px-2 pb-1 pt-1 text-micro text-ex-muted">Type</div>
        {ADDABLE_TYPES.map((t) => (
          <PopItem key={t} icon={<TypeIcon type={t} />} label={TYPE_LABELS[t]} hint={column.type === t ? "✓" : undefined} onClick={() => setType(t)} />
        ))}
      </Popover>
    );
  }

  return (
    <Popover anchor={anchor} onClose={() => { rename(); onClose(); }} width={240} className="p-1" label={`${column.name} menu`}>
      <div className="flex items-center gap-1.5 p-1">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-fg/[0.05] text-ex-muted">
          <TypeIcon type={column.type} />
        </span>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              rename();
              onClose();
            }
          }}
          className="h-7 min-w-0 flex-1 rounded-md border border-ex-border-strong bg-ex-panel-2 px-2 text-body text-ex-text outline-none focus:border-ex-accent"
        />
      </div>
      {!isTitle && <PopItem icon={<TypeIcon type={column.type} />} label="Edit property type" hint={TYPE_LABELS[column.type]} onClick={() => setTypes(true)} />}
      <PopSeparator />
      <PopItem icon={I.up} label="Sort ascending" onClick={() => sort("asc")} />
      <PopItem icon={I.down} label="Sort descending" onClick={() => sort("desc")} />
      {FILTER_OPS[column.type].length > 0 && (
        <PopItem
          icon={I.filter}
          label="Filter"
          onClick={() => {
            onFilter(column.id);
            onClose();
          }}
        />
      )}
      {!isTitle && (
        <PopItem
          icon={I.eyeOff}
          label="Hide in view"
          onClick={() => {
            onView({ ...view, hidden: [...(view.hidden ?? []), column.id] });
            onClose();
          }}
        />
      )}
      <PopSeparator />
      {!isTitle && <PopItem icon={I.left} label="Insert left" onClick={() => insert(index)} />}
      <PopItem icon={I.right} label="Insert right" onClick={() => insert(index + 1)} />
      {!isTitle && (
        <PopItem
          icon={I.duplicate}
          label="Duplicate property"
          onClick={() => {
            const copy: Column = { ...column, id: newKey(), name: `${column.name} (copy)`, options: column.options?.map((o) => ({ ...o })) };
            const next = [...columns];
            next.splice(index + 1, 0, copy);
            onColumns(next);
            onClose();
          }}
        />
      )}
      {!isTitle && (
        <PopItem
          icon={I.trash}
          label="Delete property"
          danger
          onClick={() => {
            if (!window.confirm(`Delete the "${column.name}" column and everything in it?`)) return;
            onColumns(columns.filter((c) => c.id !== column.id));
            onClose();
          }}
        />
      )}
    </Popover>
  );
}
