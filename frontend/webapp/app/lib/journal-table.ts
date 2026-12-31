// Pure helpers for the journal table: what a cell says, sorting, filtering, search and row order.
import type { CellValue, Color, Column, ColumnType, Entry, FilterOp, FilterRule, SelectOption, SortRule } from "./api/journal";
import { COLORS } from "./api/journal";

export const newKey = () => Math.random().toString(36).slice(2, 12);

export const TYPE_LABELS: Record<ColumnType, string> = {
  title: "Title",
  text: "Text",
  number: "Number",
  date: "Date",
  select: "Select",
  multi_select: "Multi-select",
  checkbox: "Checkbox",
  url: "URL",
  images: "Files & media",
};

/** Types a column can be switched to (one title column always stays). */
export const ADDABLE_TYPES: ColumnType[] = ["text", "number", "select", "multi_select", "date", "checkbox", "url", "images"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 1" this year, "Dec 1, 2025" otherwise. */
export function formatDay(iso: string, today = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m;
  const label = `${MONTHS[Number(mo) - 1]} ${Number(d)}`;
  return Number(y) === today.getFullYear() ? label : `${label}, ${y}`;
}

/** Today in the browser's time zone as YYYY-MM-DD. */
export function todayIso(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export const optionOf = (column: Column, id: unknown): SelectOption | undefined =>
  typeof id === "string" ? column.options?.find((o) => o.id === id) : undefined;

/** A colour for a new option: the next one not used yet, skipping "default". */
export function nextColor(options: SelectOption[] = []): Color {
  const palette = COLORS.filter((c) => c !== "default");
  const used = new Set(options.map((o) => o.color));
  return palette.find((c) => !used.has(c)) ?? palette[options.length % palette.length]!;
}

/** What a cell reads as in plain text (search, filters, copy). */
export function cellText(column: Column, value: CellValue | undefined): string {
  if (value === null || value === undefined) return "";
  switch (column.type) {
    case "select":
      return optionOf(column, value)?.label ?? "";
    case "multi_select":
      return (Array.isArray(value) ? value : []).map((id) => optionOf(column, id)?.label ?? "").filter(Boolean).join(", ");
    case "checkbox":
      return value ? "Yes" : "";
    case "images":
      return "";
    case "date":
      return typeof value === "string" ? formatDay(value) : "";
    default:
      return String(value);
  }
}

const isEmpty = (v: CellValue | undefined) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);

/** Sort key: numbers as numbers, selects in option order, everything else as text. */
function sortKey(column: Column, value: CellValue | undefined): number | string {
  if (column.type === "number") return typeof value === "number" ? value : Number.NaN;
  if (column.type === "select") return column.options?.findIndex((o) => o.id === value) ?? -1;
  if (column.type === "checkbox") return value ? 1 : 0;
  if (column.type === "date") return typeof value === "string" ? value : "";
  return cellText(column, value).toLowerCase();
}

/** Rows in display order: by the sorts (empty cells last), else by their saved position. */
export function sortRows(rows: Entry[], columns: Column[], sorts: SortRule[] = []): Entry[] {
  const active = sorts.map((s) => ({ s, c: columns.find((c) => c.id === s.columnId) })).filter((x): x is { s: SortRule; c: Column } => !!x.c);
  return [...rows].sort((a, b) => {
    for (const { s, c } of active) {
      const av = a.values[c.id];
      const bv = b.values[c.id];
      const ae = isEmpty(av);
      const be = isEmpty(bv);
      if (ae !== be) return ae ? 1 : -1;
      if (ae) continue;
      const ak = sortKey(c, av);
      const bk = sortKey(c, bv);
      const cmp = typeof ak === "number" && typeof bk === "number" ? ak - bk : String(ak).localeCompare(String(bk), undefined, { numeric: true });
      if (cmp) return s.dir === "asc" ? cmp : -cmp;
    }
    return a.position - b.position;
  });
}

export const FILTER_OPS: Record<ColumnType, { op: FilterOp; label: string; needsValue: boolean }[]> = (() => {
  const text = [
    { op: "contains" as const, label: "contains", needsValue: true },
    { op: "not_contains" as const, label: "does not contain", needsValue: true },
    { op: "is" as const, label: "is", needsValue: true },
    { op: "is_not" as const, label: "is not", needsValue: true },
    { op: "empty" as const, label: "is empty", needsValue: false },
    { op: "not_empty" as const, label: "is not empty", needsValue: false },
  ];
  const choice = [
    { op: "is" as const, label: "is", needsValue: true },
    { op: "is_not" as const, label: "is not", needsValue: true },
    { op: "empty" as const, label: "is empty", needsValue: false },
    { op: "not_empty" as const, label: "is not empty", needsValue: false },
  ];
  const ordered = [
    { op: "is" as const, label: "=", needsValue: true },
    { op: "gt" as const, label: ">", needsValue: true },
    { op: "lt" as const, label: "<", needsValue: true },
    { op: "empty" as const, label: "is empty", needsValue: false },
    { op: "not_empty" as const, label: "is not empty", needsValue: false },
  ];
  return {
    title: text,
    text,
    url: text,
    number: ordered,
    date: [
      { op: "is" as const, label: "is", needsValue: true },
      { op: "gt" as const, label: "is after", needsValue: true },
      { op: "lt" as const, label: "is before", needsValue: true },
      { op: "empty" as const, label: "is empty", needsValue: false },
      { op: "not_empty" as const, label: "is not empty", needsValue: false },
    ],
    select: choice,
    multi_select: [
      { op: "contains" as const, label: "contains", needsValue: true },
      { op: "not_contains" as const, label: "does not contain", needsValue: true },
      { op: "empty" as const, label: "is empty", needsValue: false },
      { op: "not_empty" as const, label: "is not empty", needsValue: false },
    ],
    checkbox: [
      { op: "checked" as const, label: "is checked", needsValue: false },
      { op: "unchecked" as const, label: "is not checked", needsValue: false },
    ],
    images: [
      { op: "empty" as const, label: "is empty", needsValue: false },
      { op: "not_empty" as const, label: "is not empty", needsValue: false },
    ],
  };
})();

/** Whether a row passes one filter. A filter still waiting for its value lets every row through. */
export function passes(column: Column, value: CellValue | undefined, rule: FilterRule): boolean {
  const empty = isEmpty(value);
  if (rule.op === "empty") return empty;
  if (rule.op === "not_empty") return !empty;
  if (rule.op === "checked") return value === true;
  if (rule.op === "unchecked") return value !== true;
  const want = rule.value ?? "";
  if (!want) return true;
  switch (column.type) {
    case "select":
      return rule.op === "is" ? value === want : value !== want;
    case "multi_select": {
      const has = Array.isArray(value) && value.includes(want);
      return rule.op === "contains" ? has : !has;
    }
    case "number": {
      const n = typeof value === "number" ? value : Number.NaN;
      const w = Number(want);
      if (!Number.isFinite(w)) return true;
      if (rule.op === "is") return n === w;
      if (rule.op === "gt") return n > w;
      if (rule.op === "lt") return n < w;
      return true;
    }
    case "date": {
      const d = typeof value === "string" ? value : "";
      if (rule.op === "is") return d === want;
      if (rule.op === "gt") return !!d && d > want;
      if (rule.op === "lt") return !!d && d < want;
      return true;
    }
    default: {
      const text = (typeof value === "string" ? value : "").toLowerCase();
      const w = want.toLowerCase();
      if (rule.op === "contains") return text.includes(w);
      if (rule.op === "not_contains") return !text.includes(w);
      if (rule.op === "is") return text === w;
      if (rule.op === "is_not") return text !== w;
      return true;
    }
  }
}

/** Rows that pass every filter and contain the search text in some cell. */
export function filterRows(rows: Entry[], columns: Column[], filters: FilterRule[] = [], search = ""): Entry[] {
  const active = filters.map((f) => ({ f, c: columns.find((c) => c.id === f.columnId) })).filter((x): x is { f: FilterRule; c: Column } => !!x.c);
  const q = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (!active.every(({ f, c }) => passes(c, row.values[c.id], f))) return false;
    if (!q) return true;
    return columns.some((c) => cellText(c, row.values[c.id]).toLowerCase().includes(q));
  });
}

/** A position between two rows (either may be missing: the top or the bottom of the table). */
export function between(before: number | undefined, after: number | undefined): number {
  if (before === undefined && after === undefined) return 1024;
  if (before === undefined) return after! - 1024;
  if (after === undefined) return before + 1024;
  return (before + after) / 2;
}

/**
 * Whether new columns change stored cells (a column removed, its type changed, or an option
 * deleted). Only then do the rows the server sends back replace what is on screen.
 */
export function columnsChangeValues(before: Column[], after: Column[]): boolean {
  return before.some((b) => {
    const a = after.find((c) => c.id === b.id);
    if (!a || a.type !== b.type) return true;
    return (b.options ?? []).some((o) => !(a.options ?? []).some((x) => x.id === o.id));
  });
}

/** "1 row", "12 rows". */
export const rowCount = (n: number) => `${n} ${n === 1 ? "row" : "rows"}`;
