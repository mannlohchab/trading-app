// Names a new journal and picks its layout before anything is created, so none is made by accident.
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { humanizeApiError } from "../../lib/api/client";
import { createJournal } from "../../lib/api/journal";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

const LAYOUTS = [
  { id: "live" as const, title: "Trade by trade", blurb: "Date, bias, news, result, P&L, screenshots, theory and lesson." },
  { id: "blank" as const, title: "Blank", blurb: "Name, date, tags and notes. Add the columns you want." },
];

export function NewJournalDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState<"live" | "blank">("live");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { journal } = await createJournal({ template, title: title.trim() });
      onClose();
      navigate(`/journals/${journal.id}`);
    } catch (err) {
      setError(humanizeApiError(err));
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} label="New journal" position="center" className="max-w-md">
      <form onSubmit={(e) => void submit(e)} className="space-y-4 p-5">
        <h2 className="text-control font-semibold text-ex-text">New journal</h2>
        <label className="block">
          <span className="mb-1.5 block text-label text-ex-muted">Name</span>
          <input
            data-autofocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            placeholder="For example: Swing trades"
            className="h-10 w-full rounded-lg border border-ex-border-strong bg-transparent px-3 text-body text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent"
          />
        </label>
        <div role="radiogroup" aria-label="Layout" className="grid grid-cols-2 gap-2">
          {LAYOUTS.map((l) => (
            <button
              key={l.id}
              type="button"
              role="radio"
              aria-checked={template === l.id}
              onClick={() => setTemplate(l.id)}
              className={`rounded-lg border p-3 text-left ${template === l.id ? "border-ex-accent bg-ex-accent/10" : "border-ex-border-strong hover:bg-ex-hover"}`}
            >
              <span className="block text-body font-medium text-ex-text">{l.title}</span>
              <span className="mt-0.5 block text-label leading-snug text-ex-muted">{l.blurb}</span>
            </button>
          ))}
        </div>
        {error && <p role="alert" className="text-label text-ex-down">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !title.trim()}>
            {busy ? "Creating…" : "Create journal"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
