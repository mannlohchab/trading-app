// Creates or revokes a session's public read-only link (analytics only; notes are never shared).
import { useRef, useState } from "react";
import { humanizeApiError } from "../../lib/auth";
import { shareSession, shareUrl, unshareSession } from "../../lib/backtests/insights";
import { useDismiss } from "../ui/dismiss";
import { glassButton, primary } from "./ui";

export function ShareButton({ sessionId, initialToken }: { sessionId: string; initialToken: string | null }) {
  const [token, setToken] = useState(initialToken);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useDismiss(open, () => setOpen(false), [panel, trigger]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(humanizeApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = () => {
    setOpen(!open);
    if (!open && !token) void run(async () => setToken((await shareSession(sessionId)).share_token));
  };
  const stop = () =>
    run(async () => {
      await unshareSession(sessionId);
      setToken(null);
      setOpen(false);
    });
  const url = token ? shareUrl(token) : "";
  return (
    <div className="relative">
      <button ref={trigger} type="button" onClick={toggle} aria-expanded={open} className={glassButton}>
        {token ? "Shared" : "Share"}
      </button>
      {open && (
        <div ref={panel} className="pop-in lg lg--strong lg-blur lg-rim absolute right-0 z-(--z-menu) mt-2 w-80 rounded-2xl p-4">
          <p className="text-body text-ex-text">Anyone with this link can see the analytics for this session. Trade notes and tags stay private.</p>
          {busy && <p className="mt-2 text-label text-ex-muted">Working…</p>}
          {error && <p role="alert" className="mt-2 text-label text-ex-down">{error}</p>}
          {token && (
            <>
              <input readOnly value={url} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} className="mt-3 w-full rounded-xl border border-ex-border bg-ex-panel-2 px-3 py-2 text-label text-ex-text" />
              <div className="mt-3 flex gap-2">
                <button type="button" onClick={() => navigator.clipboard.writeText(url).then(() => setCopied(true))} className={primary}>
                  {copied ? "Copied" : "Copy link"}
                </button>
                <button type="button" onClick={stop} disabled={busy} className={`${glassButton} !text-ex-down`}>
                  Stop sharing
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
