// "Go to date" (Alt+G): jumps the chart to a past moment, loading older history if needed.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

const pad = (n: number) => String(n).padStart(2, "0");

/** Local-time value for <input type="datetime-local">. */
function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function GoToDateDialog({
  open,
  onClose,
  onGo,
}: {
  open: boolean;
  onClose: () => void;
  /** Unix ms of the chosen moment. */
  onGo: (ms: number) => void;
}) {
  const [value, setValue] = useState(() => toLocalInput(new Date()));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(toLocalInput(new Date()));
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ms = new Date(value).getTime();
    if (!Number.isFinite(ms)) return;
    onClose();
    onGo(Math.min(ms, Date.now()));
  };

  return (
    <Modal open={open} onClose={onClose} label="Go to date">
      <form onSubmit={submit} className="w-72 space-y-3 p-4">
        <h2 className="text-body font-semibold text-ex-text">Go to date</h2>
        <input
          ref={inputRef}
          type="datetime-local"
          aria-label="Date and time"
          value={value}
          max={toLocalInput(new Date())}
          onChange={(e) => setValue(e.target.value)}
          className="h-8 w-full rounded border border-ex-border-strong bg-ex-panel px-2 font-mono text-body text-ex-text [color-scheme:dark] focus:border-ex-accent focus:outline-none"
        />
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm">
            Go
          </Button>
        </div>
      </form>
    </Modal>
  );
}
