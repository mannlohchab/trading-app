// Edit a session: name and description any time; costs and risk only before it starts (once it is
// running the terminal keeps the values it started with).
import { useState } from "react";
import { humanizeApiError } from "../../lib/auth";
import { patchSession } from "../../lib/backtests/history";
import type { ReplaySession } from "../../lib/backtests/stats";
import { Modal } from "../ui/Modal";
import { field, glassButton, primary } from "./ui";

export function SessionSettings({ session, onClose, onSaved }: { session: ReplaySession; onClose: () => void; onSaved: (s: ReplaySession) => void }) {
  const ready = session.phase === "ready";
  const str = (v: number | undefined) => (v == null ? "" : String(v));
  const [name, setName] = useState(session.name);
  const [description, setDescription] = useState(session.description ?? "");
  const [spread, setSpread] = useState(str(session.costs?.spread));
  const [commission, setCommission] = useState(str(session.costs?.commissionPct));
  const [risk, setRisk] = useState(str(session.risk?.defaultRiskPct));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const save = async (archive = false) => {
    setBusy(true);
    setError("");
    const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
    try {
      const saved = await patchSession(session.id, {
        name: name.trim(),
        description: description.trim() || null,
        ...(ready
          ? {
              costs: { ...session.costs, spread: num(spread), commissionPct: num(commission) },
              risk: { ...session.risk, defaultRiskPct: num(risk) },
            }
          : {}),
        ...(archive ? { status: "ARCHIVED" as const } : {}),
      });
      onSaved({ ...session, ...saved });
      onClose();
    } catch (e) {
      setError(humanizeApiError(e));
      setBusy(false);
    }
  };
  const input = (label: string, value: string, onChange: (v: string) => void) => (
    <label className="block text-label text-ex-muted">
      {label}
      <input type="number" step="any" min="0" value={value} onChange={(e) => onChange(e.target.value)} className={`${field} mt-1`} />
    </label>
  );

  return (
    <Modal open onClose={onClose} label="Session settings" position="center">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-3 p-5"
      >
        <h2 className="text-control font-semibold text-ex-text">Session settings</h2>
        <label className="block text-label text-ex-muted">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required className={`${field} mt-1`} />
        </label>
        <label className="block text-label text-ex-muted">
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={4} placeholder="What are you testing in this session?" className={`${field} mt-1 resize-y`} />
        </label>
        {ready && (
          <div className="grid grid-cols-3 gap-3">
            {input("Spread", spread, setSpread)}
            {input("Commission %", commission, setCommission)}
            {input("Default risk %", risk, setRisk)}
          </div>
        )}
        {error && <p role="alert" className="text-label text-ex-down">{error}</p>}
        <div className="flex items-center gap-2 pt-1">
          {session.status !== "ARCHIVED" && (
            <button type="button" disabled={busy || !name.trim()} onClick={() => void save(true)} className={glassButton}>
              Archive
            </button>
          )}
          <button type="button" onClick={onClose} className={`${glassButton} ml-auto`}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={primary}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
