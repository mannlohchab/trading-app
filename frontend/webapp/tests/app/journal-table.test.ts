import { describe, expect, test } from "bun:test";
import type { Column, Entry } from "../../app/lib/api/journal";
import { between, cellText, columnsChangeValues, filterRows, formatDay, nextColor, sortRows } from "../../app/lib/journal-table";

const columns: Column[] = [
  { id: "sr", name: "SR", type: "title" },
  { id: "date", name: "Date", type: "date" },
  { id: "result", name: "Result", type: "select", options: [{ id: "tp", label: "TP", color: "green" }, { id: "sl", label: "SL", color: "red" }] },
  { id: "r", name: "R", type: "number" },
  { id: "tags", name: "Tags", type: "multi_select", options: [{ id: "a", label: "A+ setup", color: "blue" }] },
  { id: "done", name: "Reviewed", type: "checkbox" },
  { id: "notes", name: "Notes", type: "text" },
];

const row = (id: string, position: number, values: Entry["values"]): Entry => ({ id, position, values, createdAt: "", updatedAt: "" });
const rows = [
  row("a", 1024, { sr: "1", date: "2026-12-11", result: "sl", r: -1, notes: "Entered early" }),
  row("b", 2048, { sr: "2", date: "2026-12-15", result: "tp", r: 3, tags: ["a"], done: true }),
  row("c", 3072, { sr: "3", date: "2026-12-13", result: "tp", r: 1.5 }),
  row("d", 4096, { sr: "4" }),
];
const ids = (list: Entry[]) => list.map((e) => e.id);

describe("sortRows", () => {
  test("keeps saved order without sorts", () => {
    expect(ids(sortRows([...rows].reverse(), columns))).toEqual(["a", "b", "c", "d"]);
  });
  test("sorts numbers as numbers and puts empty cells last either way", () => {
    expect(ids(sortRows(rows, columns, [{ columnId: "r", dir: "asc" }]))).toEqual(["a", "c", "b", "d"]);
    expect(ids(sortRows(rows, columns, [{ columnId: "r", dir: "desc" }]))).toEqual(["b", "c", "a", "d"]);
  });
  test("sorts selects in option order, then by the next rule", () => {
    expect(ids(sortRows(rows, columns, [{ columnId: "result", dir: "asc" }, { columnId: "date", dir: "desc" }]))).toEqual(["b", "c", "a", "d"]);
  });
});

describe("filterRows", () => {
  test("select is / is not", () => {
    expect(ids(filterRows(rows, columns, [{ columnId: "result", op: "is", value: "tp" }]))).toEqual(["b", "c"]);
    expect(ids(filterRows(rows, columns, [{ columnId: "result", op: "is_not", value: "tp" }]))).toEqual(["a", "d"]);
  });
  test("numbers, dates, checkboxes and emptiness", () => {
    expect(ids(filterRows(rows, columns, [{ columnId: "r", op: "gt", value: "1" }]))).toEqual(["b", "c"]);
    expect(ids(filterRows(rows, columns, [{ columnId: "date", op: "lt", value: "2026-12-14" }]))).toEqual(["a", "c"]);
    expect(ids(filterRows(rows, columns, [{ columnId: "done", op: "checked" }]))).toEqual(["b"]);
    expect(ids(filterRows(rows, columns, [{ columnId: "date", op: "empty" }]))).toEqual(["d"]);
  });
  test("a filter still waiting for its value lets every row through", () => {
    expect(filterRows(rows, columns, [{ columnId: "result", op: "is" }])).toHaveLength(4);
  });
  test("filters stack, and search reads option labels", () => {
    expect(ids(filterRows(rows, columns, [{ columnId: "result", op: "is", value: "tp" }, { columnId: "r", op: "lt", value: "2" }]))).toEqual(["c"]);
    expect(ids(filterRows(rows, columns, [], "a+ setup"))).toEqual(["b"]);
    expect(ids(filterRows(rows, columns, [], "early"))).toEqual(["a"]);
  });
  test("a filter on a deleted column is ignored", () => {
    expect(filterRows(rows, columns, [{ columnId: "gone", op: "empty" }])).toHaveLength(4);
  });
});

test("between gives a position between neighbours, or past either end", () => {
  expect(between(undefined, undefined)).toBe(1024);
  expect(between(undefined, 1024)).toBe(0);
  expect(between(2048, undefined)).toBe(3072);
  expect(between(1024, 2048)).toBe(1536);
});

test("columnsChangeValues: only removals, type changes and deleted options convert cells", () => {
  const renamed = columns.map((c) => (c.id === "notes" ? { ...c, name: "Lesson", width: 300 } : c));
  expect(columnsChangeValues(columns, renamed)).toBe(false);
  expect(columnsChangeValues(columns, [...columns, { id: "x", name: "X", type: "text" }])).toBe(false);
  expect(columnsChangeValues(columns, columns.filter((c) => c.id !== "notes"))).toBe(true);
  expect(columnsChangeValues(columns, columns.map((c) => (c.id === "r" ? { ...c, type: "text" as const } : c)))).toBe(true);
  expect(columnsChangeValues(columns, columns.map((c) => (c.id === "result" ? { ...c, options: c.options!.slice(0, 1) } : c)))).toBe(true);
});

test("cell text and dates", () => {
  expect(cellText(columns[2]!, "tp")).toBe("TP");
  expect(cellText(columns[4]!, ["a", "missing"])).toBe("A+ setup");
  expect(formatDay("2026-12-11", new Date(2026, 11, 19))).toBe("Dec 11");
  expect(formatDay("2025-03-02", new Date(2026, 11, 19))).toBe("Mar 2, 2025");
  expect(nextColor([{ id: "a", label: "A", color: "gray" }])).toBe("brown");
});
