// Journal cells: how each column type reads in the table, and its editor.
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { COLORS, imageUrl, type CellValue, type Color, type Column, type SelectOption } from "../../lib/api/journal";
import { formatDay, newKey, nextColor, optionOf, todayIso } from "../../lib/journal-table";
import { useDismiss } from "../ui/dismiss";
import { I } from "./icons";
import { Popover, PopItem, PopSeparator } from "./Popover";

const COLOR_NAMES: Record<Color, string> = {
  default: "Default",
  gray: "Gray",
  brown: "Brown",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
  red: "Red",
};

export function Tag({ option, onRemove }: { option: SelectOption; onRemove?: () => void }) {
  return (
    <span className="jr-tag gap-1" data-color={option.color}>
      <span className="truncate">{option.label}</span>
      {onRemove && (
        <button type="button" aria-label={`Remove ${option.label}`} onClick={onRemove} className="-mr-0.5 opacity-60 hover:opacity-100">
          {I.close}
        </button>
      )}
    </span>
  );
}

/** What a cell shows in the table. */
export function CellView({ column, value, wrap, onOpenImage }: { column: Column; value: CellValue | undefined; wrap: boolean; onOpenImage?: (ids: string[], index: number) => void }) {
  if (value === null || value === undefined || value === "") return null;
  const lines = wrap ? "whitespace-pre-wrap break-words" : "truncate";
  switch (column.type) {
    case "title":
      return <span className={`font-medium ${lines}`}>{String(value)}</span>;
    case "text":
      return <span className={lines}>{String(value)}</span>;
    case "number":
      return <span className="ml-auto tabular-nums">{Number(value).toLocaleString(undefined, { maximumFractionDigits: 8 })}</span>;
    case "date":
      return <span className="truncate">{formatDay(String(value))}</span>;
    case "url": {
      const href = String(value);
      return (
        <a href={href} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()} className={`text-ex-text underline decoration-ex-faint underline-offset-2 hover:decoration-ex-text ${lines}`}>
          {href.replace(/^https?:\/\/(www\.)?/, "")}
        </a>
      );
    }
    case "checkbox":
      return null;
    case "select": {
      const option = optionOf(column, value);
      return option ? <Tag option={option} /> : null;
    }
    case "multi_select": {
      const options = (Array.isArray(value) ? value : []).map((v) => optionOf(column, v)).filter((o): o is SelectOption => !!o);
      return <span className={`flex gap-1 ${wrap ? "flex-wrap" : "overflow-hidden"}`}>{options.map((o) => <Tag key={o.id} option={o} />)}</span>;
    }
    case "images": {
      const ids = Array.isArray(value) ? value : [];
      return (
        <span className={`flex gap-1.5 ${wrap ? "flex-wrap" : "overflow-hidden"}`}>
          {ids.map((imageId, i) => (
            <button
              key={imageId}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenImage?.(ids, i);
              }}
              className="h-[26px] w-[46px] shrink-0 overflow-hidden rounded-[3px] bg-fg/[0.05] ring-1 ring-fg/[0.08] hover:ring-fg/30"
              aria-label={`Open picture ${i + 1}`}
            >
              <img src={imageUrl(imageId)} alt="" loading="lazy" className="size-full object-cover" />
            </button>
          ))}
        </span>
      );
    }
  }
}

export function Checkbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={`flex size-4 items-center justify-center rounded-[3px] transition-colors ${
        checked ? "bg-ex-accent text-ex-on-accent" : "ring-1 ring-inset ring-ex-field hover:bg-fg/[0.06]"
      }`}
    >
      {checked && (
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m2.5 6.2 2.3 2.3 4.7-5" />
        </svg>
      )}
    </button>
  );
}

// --- Editors ------------------------------------------------------------------------------------

type EditorProps = {
  column: Column;
  value: CellValue | undefined;
  anchor: HTMLElement;
  onChange: (value: CellValue) => void;
  onClose: () => void;
  /** Resolves once the column is saved. */
  onColumnChange: (column: Column) => Promise<unknown> | void;
  onAddImages: (files: Blob[]) => void;
  onOpenImage: (ids: string[], index: number) => void;
};

export function CellEditor(props: EditorProps) {
  switch (props.column.type) {
    case "title":
    case "text":
    case "number":
    case "url":
      return <TextEditor {...props} />;
    case "date":
      return <DateEditor {...props} />;
    case "select":
    case "multi_select":
      return <SelectEditor {...props} />;
    case "images":
      return <ImagesEditor {...props} />;
    case "checkbox":
      return null;
  }
}

/** Text, title, number and link: a box over the cell that grows with the text. */
function TextEditor({ column, value, anchor, onChange, onClose }: EditorProps) {
  const initial = value === null || value === undefined ? "" : String(value);
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const multiline = column.type === "text";

  const commit = () => {
    if (done.current) return;
    done.current = true;
    const next = text.trim() === "" ? null : column.type === "number" ? text.replace(/,/g, "").trim() : multiline ? text : text.trim();
    if ((next ?? "") !== initial) onChange(next);
    onClose();
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [text]);

  // A click outside saves through the popover's onClose (commit). No save-on-unmount effect: in
  // development StrictMode runs that cleanup at once and would close the box as it opens.

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      done.current = true;
      onClose();
    } else if (e.key === "Enter" && !(multiline && e.shiftKey)) {
      e.preventDefault();
      commit();
    }
  };

  const invalidNumber = column.type === "number" && text.trim() !== "" && !Number.isFinite(Number(text.replace(/,/g, "")));
  return (
    <Popover anchor={anchor} onClose={commit} cover width={Math.max(anchor.offsetWidth, multiline ? 320 : 200)} className="p-0" label={`Edit ${column.name}`}>
      <textarea
        ref={ref}
        value={text}
        rows={1}
        inputMode={column.type === "number" ? "decimal" : undefined}
        spellCheck={column.type !== "url" && column.type !== "number"}
        onChange={(e) => setText(column.type === "text" ? e.target.value : e.target.value.replace(/\n/g, " "))}
        onKeyDown={onKeyDown}
        placeholder={column.type === "url" ? "Paste a link" : column.type === "number" ? "0" : "Empty"}
        className={`block w-full resize-none bg-transparent px-2.5 py-[7px] text-body text-ex-text outline-none placeholder:text-ex-faint ${column.type === "title" ? "font-medium" : ""}`}
      />
      {invalidNumber && <div className="border-t border-ex-border px-2.5 py-1.5 text-micro text-ex-down">Not a number: it will be cleared.</div>}
      {multiline && <div className="border-t border-ex-border px-2.5 py-1 text-tiny text-ex-faint">Enter to save · Shift+Enter for a new line</div>}
    </Popover>
  );
}

function DateEditor({ column, value, anchor, onChange, onClose }: EditorProps) {
  const current = typeof value === "string" ? value : "";
  return (
    <Popover anchor={anchor} onClose={onClose} width={240} className="p-2" label={`Edit ${column.name}`}>
      <input
        type="date"
        autoFocus
        defaultValue={current}
        onChange={(e) => {
          if (e.target.value) onChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") onClose();
        }}
        className="h-8 w-full rounded-md border border-ex-border-strong bg-ex-panel-2 px-2 text-body text-ex-text outline-none focus:border-ex-accent [color-scheme:inherit]"
      />
      <div className="mt-1.5 flex gap-1">
        <PopItem
          label="Today"
          hint={formatDay(todayIso())}
          onClick={() => {
            onChange(todayIso());
            onClose();
          }}
        />
      </div>
      {current && (
        <PopItem
          label="Clear"
          danger
          onClick={() => {
            onChange(null);
            onClose();
          }}
        />
      )}
    </Popover>
  );
}

/** Select and multi-select: pick, search, create options; rename, recolour or delete one with "…". */
function SelectEditor({ column, value, anchor, onChange, onClose, onColumnChange }: EditorProps) {
  const multi = column.type === "multi_select";
  const options = column.options ?? [];
  const selected = multi ? (Array.isArray(value) ? value : []) : typeof value === "string" ? [value] : [];
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const q = query.trim().toLowerCase();
  const matches = options.filter((o) => !q || o.label.toLowerCase().includes(q));
  const exact = options.some((o) => o.label.toLowerCase() === q);
  const canCreate = q && !exact;
  const rows = canCreate ? matches.length + 1 : matches.length;

  useEffect(() => setCursor(0), [query]);

  const pick = (id: string) => {
    if (multi) {
      onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
    } else {
      onChange(selected[0] === id ? null : id);
      onClose();
    }
    setQuery("");
  };

  const create = async () => {
    const label = query.trim().slice(0, 60);
    if (!label) return;
    const option: SelectOption = { id: newKey(), label, color: nextColor(options) };
    setQuery("");
    // The column is saved first so the server knows the option when the cell arrives.
    await onColumnChange({ ...column, options: [...options, option] });
    if (multi) onChange([...selected, option.id]);
    else {
      onChange(option.id);
      onClose();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => (rows ? (c + 1) % rows : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => (rows ? (c - 1 + rows) % rows : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (cursor < matches.length) pick(matches[cursor]!.id);
      else if (canCreate) void create();
    } else if (e.key === "Backspace" && !query && selected.length) {
      onChange(multi ? selected.slice(0, -1) : null);
    }
  };

  const editingOption = options.find((o) => o.id === editing);
  if (editingOption) {
    return (
      <Popover anchor={anchor} onClose={() => setEditing(null)} width={240} className="p-1.5" label="Edit option">
        <OptionEditor
          option={editingOption}
          onChange={(next) => onColumnChange({ ...column, options: options.map((o) => (o.id === next.id ? next : o)) })}
          onDelete={() => {
            onColumnChange({ ...column, options: options.filter((o) => o.id !== editingOption.id) });
            setEditing(null);
          }}
          onBack={() => setEditing(null)}
        />
      </Popover>
    );
  }

  return (
    <Popover anchor={anchor} onClose={onClose} cover width={Math.max(anchor.offsetWidth, 260)} className="pb-1" label={`Edit ${column.name}`}>
      <div className="flex flex-wrap items-center gap-1 border-b border-ex-border bg-fg/[0.025] px-2 py-1.5">
        {selected.map((id) => {
          const o = optionOf(column, id);
          return o ? <Tag key={id} option={o} onRemove={() => (multi ? onChange(selected.filter((s) => s !== id)) : onChange(null))} /> : null;
        })}
        <input
          ref={inputRef}
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={selected.length ? "" : "Search for an option…"}
          className="h-6 min-w-[80px] flex-1 bg-transparent text-body text-ex-text outline-none placeholder:text-ex-faint"
        />
      </div>
      <div className="px-1 pt-1.5">
        <div className="px-2 pb-1 text-micro text-ex-muted">{options.length ? "Select an option or create one" : "Type to create an option"}</div>
        {matches.map((o, i) => (
          <div
            key={o.id}
            onMouseEnter={() => setCursor(i)}
            className={`group flex h-8 items-center gap-2 rounded-md px-2 ${cursor === i ? "bg-ex-hover" : ""}`}
          >
            <span className="text-ex-faint">{I.drag}</span>
            <button type="button" onClick={() => pick(o.id)} className="flex min-w-0 flex-1 items-center text-left">
              <Tag option={o} />
            </button>
            {selected.includes(o.id) && <span className="text-ex-accent">✓</span>}
            <button
              type="button"
              aria-label={`Edit ${o.label}`}
              onClick={() => setEditing(o.id)}
              className="rounded p-0.5 text-ex-muted opacity-0 hover:bg-fg/[0.08] hover:text-ex-text group-hover:opacity-100"
            >
              {I.more}
            </button>
          </div>
        ))}
        {canCreate && (
          <button
            type="button"
            onMouseEnter={() => setCursor(matches.length)}
            onClick={() => void create()}
            className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-body ${cursor === matches.length ? "bg-ex-hover" : ""}`}
          >
            <span className="text-ex-muted">Create</span>
            <Tag option={{ id: "new", label: query.trim(), color: nextColor(options) }} />
          </button>
        )}
      </div>
    </Popover>
  );
}

export function OptionEditor({
  option,
  onChange,
  onDelete,
  onBack,
}: {
  option: SelectOption;
  onChange: (option: SelectOption) => void;
  onDelete: () => void;
  onBack: () => void;
}) {
  const [label, setLabel] = useState(option.label);
  const save = () => {
    const next = label.trim().slice(0, 60);
    if (next && next !== option.label) onChange({ ...option, label: next });
  };
  return (
    <div>
      <input
        autoFocus
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            save();
            onBack();
          }
        }}
        className="mb-1 h-8 w-full rounded-md border border-ex-border-strong bg-ex-panel-2 px-2 text-body text-ex-text outline-none focus:border-ex-accent"
      />
      <PopItem icon={I.trash} label="Delete" danger onClick={onDelete} />
      <PopSeparator />
      <div className="px-2 pb-1 pt-1 text-micro text-ex-muted">Colors</div>
      {COLORS.map((c) => (
        <PopItem
          key={c}
          icon={<span className="jr-tag !h-[14px] !w-[14px] !p-0" data-color={c} />}
          label={COLOR_NAMES[c]}
          hint={option.color === c ? "✓" : undefined}
          onClick={() => {
            save();
            onChange({ ...option, label: label.trim() || option.label, color: c });
          }}
        />
      ))}
    </div>
  );
}

/** Screenshots: drop, paste or pick files; open one large; remove. */
function ImagesEditor({ column, value, anchor, onChange, onClose, onAddImages, onOpenImage }: EditorProps) {
  const ids = Array.isArray(value) ? value : [];
  const fileRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const zoneRef = useRef<HTMLDivElement>(null);

  useEffect(() => zoneRef.current?.focus(), []);

  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length) {
      e.preventDefault();
      onAddImages(files);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length) onAddImages(files);
  };

  return (
    <Popover anchor={anchor} onClose={onClose} width={340} className="p-2" label={`Edit ${column.name}`}>
      {ids.length > 0 && (
        <div className="mb-2 grid grid-cols-3 gap-1.5">
          {ids.map((imageId, i) => (
            <div key={imageId} className="group relative aspect-[16/10] overflow-hidden rounded-md bg-fg/[0.05] ring-1 ring-fg/[0.08]">
              <button type="button" className="size-full" onClick={() => onOpenImage(ids, i)} aria-label={`Open picture ${i + 1}`}>
                <img src={imageUrl(imageId)} alt="" className="size-full object-cover" />
              </button>
              <button
                type="button"
                aria-label="Remove picture"
                onClick={() => onChange(ids.filter((x) => x !== imageId))}
                className="absolute right-1 top-1 flex size-5 items-center justify-center rounded bg-black/60 text-white opacity-0 transition-opacity hover:bg-black/80 group-hover:opacity-100"
              >
                {I.close}
              </button>
            </div>
          ))}
        </div>
      )}
      <div
        ref={zoneRef}
        tabIndex={0}
        onPaste={onPaste}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`flex flex-col items-center gap-1.5 rounded-lg border border-dashed px-3 py-4 text-center outline-none transition-colors focus-visible:border-ex-accent ${
          over ? "border-ex-accent bg-ex-accent/10" : "border-ex-border-strong"
        }`}
      >
        <span className="text-ex-muted">{I.picture}</span>
        <div className="text-body text-ex-text">
          Paste a screenshot (Ctrl+V), drop pictures here, or{" "}
          <button type="button" className="text-ex-accent-soft hover:underline" onClick={() => fileRef.current?.click()}>
            choose files
          </button>
        </div>
        <div className="text-micro text-ex-muted">PNG, JPEG, WebP or GIF · up to 12 per cell</div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) onAddImages(files);
          }}
        />
      </div>
    </Popover>
  );
}

/** Pictures full size, with arrows between them. */
export function Lightbox({ ids, index, onClose }: { ids: string[]; index: number; onClose: () => void }) {
  const [i, setI] = useState(index);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(true, onClose, [ref]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "ArrowRight") setI((x) => Math.min(ids.length - 1, x + 1));
      if (e.key === "ArrowLeft") setI((x) => Math.max(0, x - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ids.length]);
  const id = ids[i];
  if (!id || typeof document === "undefined") return null;
  const nav = (label: string, dir: number, icon: ReactNode) => (
    <button
      type="button"
      aria-label={label}
      onClick={() => setI((x) => Math.max(0, Math.min(ids.length - 1, x + dir)))}
      className="flex size-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
    >
      {icon}
    </button>
  );
  return createPortal(
    <div className="fixed inset-0 z-(--z-modal) flex items-center justify-center bg-black/85 p-6" role="dialog" aria-label="Picture">
      <div ref={ref} className="flex max-h-full max-w-full items-center gap-4">
        {ids.length > 1 && nav("Previous picture", -1, I.left)}
        <div className="flex max-h-[calc(100vh-48px)] flex-col items-center gap-2">
          <img src={imageUrl(id)} alt="" className="max-h-[calc(100vh-96px)] max-w-[calc(100vw-160px)] rounded-lg object-contain shadow-2xl" />
          <div className="flex items-center gap-3 text-label text-white/70">
            {ids.length > 1 && <span>{i + 1} / {ids.length}</span>}
            <a href={imageUrl(id)} target="_blank" rel="noreferrer" className="hover:text-white">Open original</a>
            <button type="button" onClick={onClose} className="hover:text-white">Close</button>
          </div>
        </div>
        {ids.length > 1 && nav("Next picture", 1, I.right)}
      </div>
    </div>,
    document.body,
  );
}
