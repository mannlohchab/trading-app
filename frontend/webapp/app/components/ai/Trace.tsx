import { memo, useState } from "react";
import { formatDuration, stepDetails, stepTitle, visibleSteps, type ToolStep } from "../../lib/ai/trace";
import { ChevronIcon } from "../shell/icons";

function Mark({ status }: { status: ToolStep["status"] | "thinking" }) {
  if (status === "done") return <span className="w-3.5 text-center text-micro font-bold text-ex-muted">✓</span>;
  if (status === "error") return <span className="w-3.5 text-center text-micro font-bold text-ex-down">!</span>;
  return (
    <span className="flex w-3.5 justify-center">
      <span className="size-1.5 rounded-full bg-ex-accent pulse-soft" />
    </span>
  );
}

function Step({ step }: { step: ToolStep }) {
  const [open, setOpen] = useState(false);
  const details = stepDetails(step);
  const expandable = details.length > 0 || !!step.error;
  const duration = step.status === "running" ? "" : formatDuration(step.durationMs);
  const line = (
    <>
      <Mark status={step.status} />
      <span className={`truncate ${step.status === "running" ? "pulse-soft" : ""} ${step.status === "error" ? "text-ex-down" : ""}`}>
        {stepTitle(step)}
        {step.status === "running" ? "…" : ""}
      </span>
      {duration && <span className="tabular-nums text-micro text-ex-muted">{duration}</span>}
      {expandable && <ChevronIcon size={12} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />}
    </>
  );
  return (
    <div>
      {expandable ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex max-w-full items-center gap-2 rounded py-0.5 text-body text-ex-muted hover:text-ex-text">
          {line}
        </button>
      ) : (
        <div className="flex max-w-full items-center gap-2 py-0.5 text-body text-ex-muted">{line}</div>
      )}
      {open && (
        <div className="ml-1.5 mt-1 space-y-1 border-l border-ex-border pl-3.5 text-label">
          {details.map((d) => (
            <div key={d.label} className="flex gap-3">
              <span className="w-20 shrink-0 text-ex-muted">{d.label}</span>
              <span className="text-ex-text">{d.value}</span>
            </div>
          ))}
          {step.error && <div className="text-ex-down">{step.error}</div>}
        </div>
      )}
    </div>
  );
}

/** The assistant's tool calls while answering, then a "Thinking" line until text arrives. */
export const Trace = memo(function Trace({ steps, thinking }: { steps: ToolStep[]; thinking: boolean }) {
  const shown = visibleSteps(steps);
  if (!shown.length && !thinking) return null;
  return (
    <div className="mb-2 space-y-0.5" aria-live="polite">
      {shown.map((s) => (
        <Step key={s.id} step={s} />
      ))}
      {thinking && (
        <div className="flex items-center gap-2 py-0.5 text-body text-ex-muted">
          <Mark status="thinking" />
          <span className="pulse-soft">{shown.length ? "Putting it together…" : "Thinking…"}</span>
        </div>
      )}
    </div>
  );
});
