// The toolbar's chart-layout picker: grid presets (1–8 charts) and layouts saved under a name in
// this browser. Reads and writes the chart-grid store directly.
import { useRef, useState, type FormEvent } from "react";
import {
  applyNamedLayout,
  deleteLayout,
  GRID_IDS,
  GRID_NAME,
  saveLayoutAs,
  setGrid,
  useChartGrid,
  useSavedLayouts,
  type GridId,
} from "../../lib/chart-grid";
import { Button } from "../ui/Button";
import { useDismiss } from "../ui/dismiss";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, MenuTitle } from "../ui/Menu";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/Toast";

export function LayoutMenu() {
  const { grid } = useChartGrid();
  const layouts = useSavedLayouts();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [ref]);

  const submitSave = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    saveLayoutAs(name);
    setSaveOpen(false);
    setName("");
    toast({ tone: "success", title: "Layout saved", description: name.trim() });
  };

  return (
    <div ref={ref} className="relative">
      <IconButton
        label={`Chart layout: ${GRID_NAME[grid]}`}
        active={open || grid !== "1"}
        tooltip={open ? false : "bottom"}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <GridIcon id={grid} />
      </IconButton>
      {open && (
        <Menu label="Chart layout" align="bottom-end" className="w-60">
          {GRID_IDS.map((id) => (
            <MenuItem
              key={id}
              label={GRID_NAME[id]}
              checked={grid === id}
              icon={
                <span className={grid === id ? "text-ex-accent" : "text-ex-muted"}>
                  <GridIcon id={id} />
                </span>
              }
              onSelect={() => {
                setGrid(id);
                setOpen(false);
              }}
            />
          ))}
          <MenuSeparator />
          {layouts.length > 0 && <MenuTitle>Saved layouts</MenuTitle>}
          {layouts.map((layout) => (
            <div key={layout.name} className="flex items-center">
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  applyNamedLayout(layout);
                  setOpen(false);
                }}
                className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left text-body text-ex-text outline-none hover:bg-ex-hover focus-visible:bg-ex-hover"
              >
                <span className="text-ex-muted">
                  <GridIcon id={layout.grid} />
                </span>
                <span className="truncate">{layout.name}</span>
              </button>
              <button
                type="button"
                aria-label={`Delete layout ${layout.name}`}
                title="Delete layout"
                onClick={() => deleteLayout(layout.name)}
                className="shrink-0 px-2.5 py-2 text-ex-muted hover:text-ex-down"
              >
                ×
              </button>
            </div>
          ))}
          <MenuItem
            label="Save layout as…"
            icon={
              <span className="text-ex-muted">
                <Icon size={14}>
                  <path d="M5 4h11l3 3v13H5V4z" />
                  <path d="M8 4v5h7V4M8 20v-6h8v6" />
                </Icon>
              </span>
            }
            onSelect={() => {
              setOpen(false);
              setSaveOpen(true);
            }}
          />
        </Menu>
      )}
      <Modal open={saveOpen} onClose={() => setSaveOpen(false)} label="Save layout">
        <form onSubmit={submitSave} className="w-72 space-y-3 p-4">
          <h2 className="text-body font-semibold text-ex-text">Save layout</h2>
          <p className="text-label text-ex-muted">The grid, and each chart's pair and timeframe.</p>
          <input
            type="text"
            data-autofocus
            aria-label="Layout name"
            placeholder="Layout name"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            className="h-8 w-full rounded border border-ex-border-strong bg-ex-panel px-2 text-body text-ex-text placeholder:text-ex-muted focus:border-ex-accent focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!name.trim()}>
              Save
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

function GridIcon({ id }: { id: GridId }) {
  return (
    <Icon size={16} strokeWidth={1.5}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1" />
      {id === "2h" && <path d="M12 4.5v15" />}
      {id === "2v" && <path d="M3.5 12h17" />}
      {id === "4" && <path d="M12 4.5v15M3.5 12h17" />}
      {id === "6" && <path d="M9.2 4.5v15M14.8 4.5v15M3.5 12h17" />}
      {id === "8" && <path d="M7.75 4.5v15M12 4.5v15M16.25 4.5v15M3.5 12h17" />}
    </Icon>
  );
}
