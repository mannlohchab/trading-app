import { useState } from "react";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import {
  DEFAULT_COLORS,
  INDICATORS,
  PARAMS,
  resolveColor,
  resolveParams,
  type IndicatorConfig,
  type IndicatorId,
} from "./indicators";

const SWATCHES = ["#2962ff", "#2196f3", "#00bcd4", "#089981", "#f7a600", "#ff9800", "#f23645", "#e040fb", "#7e57c2", "#d1d4dc"];

/** Periods and colours for each indicator. Changes apply on Save. */
export function IndicatorSettingsDialog({
  open,
  initial,
  config,
  onSave,
  onClose,
}: {
  open: boolean;
  /** Indicator selected when the dialog opens. */
  initial: IndicatorId;
  config: IndicatorConfig;
  onSave: (config: IndicatorConfig) => void;
  onClose: () => void;
}) {
  return (
    <Modal open={open} onClose={onClose} label="Indicator settings" className="max-w-xl" position="center">
      {open && <Body initial={initial} config={config} onSave={onSave} onClose={onClose} />}
    </Modal>
  );
}

function Body({
  initial,
  config,
  onSave,
  onClose,
}: {
  initial: IndicatorId;
  config: IndicatorConfig;
  onSave: (config: IndicatorConfig) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<IndicatorId>(initial);
  // Draft values as typed, per indicator; validated on save.
  const [draft, setDraft] = useState(() =>
    Object.fromEntries(
      INDICATORS.map((d) => [d.id, { params: resolveParams(d.id, config[d.id]).map(String), color: resolveColor(d.id, config[d.id]) }]),
    ) as Record<IndicatorId, { params: string[]; color: string }>,
  );

  const current = draft[selected];
  const defs = PARAMS[selected];
  const errors = defs.map((p, i) => {
    const v = Number(current.params[i]);
    if (current.params[i].trim() === "" || !Number.isFinite(v)) return "Enter a number";
    if (v < p.min || v > p.max) return `${p.min}–${p.max}`;
    if (p.step === 1 && !Number.isInteger(v)) return "Whole number";
    return null;
  });
  const anyError = INDICATORS.some((d) =>
    PARAMS[d.id].some((p, i) => {
      const raw = draft[d.id].params[i];
      const v = Number(raw);
      return raw.trim() === "" || !Number.isFinite(v) || v < p.min || v > p.max || (p.step === 1 && !Number.isInteger(v));
    }),
  );

  const set = (patch: Partial<{ params: string[]; color: string }>) =>
    setDraft((d) => ({ ...d, [selected]: { ...d[selected], ...patch } }));

  const save = () => {
    const next: IndicatorConfig = {};
    for (const d of INDICATORS) {
      next[d.id] = { params: draft[d.id].params.map(Number), color: DEFAULT_COLORS[d.id] ? draft[d.id].color : undefined };
    }
    onSave(next);
    onClose();
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!anyError) save();
      }}
    >
      <div className="flex h-11 items-center border-b border-ex-border px-4">
        <h2 className="text-control font-semibold text-ex-text">Indicator settings</h2>
      </div>
      <div className="flex min-h-64">
        <div role="tablist" aria-orientation="vertical" aria-label="Indicators" className="w-44 shrink-0 border-r border-ex-border py-1">
          {INDICATORS.map((d) => (
            <button
              key={d.id}
              type="button"
              role="tab"
              aria-selected={d.id === selected}
              onClick={() => setSelected(d.id)}
              className={`flex w-full items-center justify-between px-4 py-2 text-left text-body ${
                d.id === selected ? "bg-ex-panel-2 text-ex-text" : "text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" className="flex-1 space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            {defs.map((p, i) => (
              <label key={p.label} className="flex flex-col gap-1 text-label text-ex-muted">
                {p.label}
                <input
                  value={current.params[i]}
                  inputMode="decimal"
                  onChange={(e) => {
                    const params = current.params.slice();
                    params[i] = e.target.value.replace(",", ".");
                    set({ params });
                  }}
                  aria-invalid={errors[i] !== null}
                  className={`h-8 rounded border bg-ex-bg px-2 font-mono text-body text-ex-text outline-none focus:border-ex-accent ${
                    errors[i] ? "border-ex-down" : "border-ex-field"
                  }`}
                />
                {errors[i] && <span className="text-micro text-ex-down">{errors[i]}</span>}
              </label>
            ))}
          </div>
          {DEFAULT_COLORS[selected] && (
            <fieldset>
              <legend className="mb-1.5 text-label text-ex-muted">Line colour</legend>
              <div className="flex flex-wrap gap-1.5">
                {SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Colour ${c}`}
                    aria-pressed={current.color === c}
                    onClick={() => set({ color: c })}
                    className={`size-6 rounded-full border-2 ${current.color === c ? "border-white" : "border-transparent hover:border-white/40"}`}
                    style={{ background: c }}
                  />
                ))}
              </div>
            </fieldset>
          )}
          <button
            type="button"
            onClick={() =>
              set({ params: defs.map((p) => String(p.default)), color: DEFAULT_COLORS[selected] ?? current.color })
            }
            className="text-label text-ex-accent-soft hover:underline"
          >
            Reset to defaults
          </button>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-ex-border px-4 py-3">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={anyError}>
          Save
        </Button>
      </div>
    </form>
  );
}
