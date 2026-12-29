// The microphone in the message box: tap to record, tap again to get the words typed in for you.
import { useDictation } from "../../lib/dictation";
import { useToast } from "../ui/Toast";

export function MicButton({ onText, className }: { onText: (text: string) => void; className: string }) {
  const { toast } = useToast();
  const { supported, phase, seconds, toggle } = useDictation(onText, (message) =>
    toast({ tone: "error", title: "Voice typing", description: message }),
  );
  if (!supported) return null;
  const recording = phase === "recording";
  const waiting = phase === "starting" || phase === "transcribing";
  const label = recording ? "Stop recording" : phase === "transcribing" ? "Writing down what you said" : "Speak your question";
  return (
    <>
      {recording && (
        <span className="text-label tabular-nums text-ex-down" aria-hidden>
          0:{String(Math.min(seconds, 59)).padStart(2, "0")}
        </span>
      )}
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={recording}
        disabled={waiting}
        onClick={() => void toggle()}
        className={`${className} ${recording ? "bg-ex-down/15 text-ex-down" : "text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text"}`}
      >
        {waiting ? (
          <span aria-hidden className="size-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
        ) : recording ? (
          <span aria-hidden className="size-2.5 animate-pulse rounded-[3px] bg-current" />
        ) : (
          <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
          </svg>
        )}
      </button>
    </>
  );
}
