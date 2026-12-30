// Customize AI: how TradingGurukul AI answers this user in every chat. Their own standing
// instructions plus answer length and level, saved in their AI preferences on the server.
// Four tabs: Instructions, Lessons (learned in chat), Facts (short facts from chats), and
// Noticed (patterns the app spotted in replay trades).
import { useEffect, useState } from "react";
import { aiErrorMessage, CUSTOM_INSTRUCTIONS_MAX, getAiPreferences, listInsights, saveAiPreferences, type AiPreferences } from "../../lib/api/ai";
import { LessonsPanel } from "./LessonsPanel";
import { FactsPanel } from "./FactsPanel";
import { NoticedPanel } from "./NoticedPanel";
import { IconButton } from "../ui/IconButton";
import { Modal } from "../ui/Modal";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";

type Draft = Pick<AiPreferences, "responseStyle" | "explanationLevel"> & { customInstructions: string; studentMode: boolean };

const LENGTHS: { id: AiPreferences["responseStyle"]; label: string }[] = [
  { id: "CONCISE", label: "Short" },
  { id: "BALANCED", label: "Balanced" },
  { id: "DETAILED", label: "Detailed" },
];
const LEVELS: { id: AiPreferences["explanationLevel"]; label: string }[] = [
  { id: "BEGINNER", label: "Beginner" },
  { id: "INTERMEDIATE", label: "Intermediate" },
  { id: "ADVANCED", label: "Advanced" },
];
const EXAMPLES = ["I trade Nifty and Bank Nifty options intraday.", "Reply in Hinglish.", "Always give the stop-loss and target levels.", "Keep it short, bullet points only."];

/** The sliders button for a chat header; opens the Customize AI dialog. */
export function CustomizeAiButton({ size }: { size?: "sm" | "md" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton label="Customize AI" size={size} active={open} onClick={() => setOpen(true)}>
        <SlidersIcon />
      </IconButton>
      <CustomizeAiDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function SlidersIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </svg>
  );
}

function Segmented<T extends string>({ label, options, value, onChange }: { label: string; options: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-body text-ex-text-2">{label}</span>
      <div role="radiogroup" aria-label={label} className="flex rounded-full bg-fg/[0.05] p-0.5">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={value === o.id}
            onClick={() => onChange(o.id)}
            className={`press h-7 rounded-full px-3 text-label transition-colors ${value === o.id ? "bg-ex-text font-medium text-ex-bg" : "text-ex-text-2 hover:text-ex-text"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function StudentModeSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0">
        <span id="student-mode-label" className="block text-body text-ex-text-2">Student mode</span>
        <span id="student-mode-hint" className="block text-micro text-ex-muted">You're the mentor. The AI learns your method and asks when a setup has a gap.</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby="student-mode-label"
        aria-describedby="student-mode-hint"
        onClick={() => onChange(!on)}
        className={`press relative h-6 w-10 shrink-0 rounded-full transition-colors ${on ? "bg-ex-text" : "bg-fg/[0.12]"}`}
      >
        <span className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-ex-bg transition-transform ${on ? "translate-x-4" : ""}`} />
      </button>
    </div>
  );
}

export type CustomizeTab = "instructions" | "learned" | "facts" | "noticed";

/** Fetches the new-insight count so the "Noticed" tab can show a badge when there are new ones. */
function useNewInsightCount(open: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    // Only while the dialog is open: it is mounted, closed, under every chat header and note.
    if (!open) return;
    let live = true;
    listInsights()
      .then((d) => { if (live) setCount(d.insights.filter((i) => i.status === "NEW").length); })
      .catch(() => {});
    return () => { live = false; };
  }, [open]);
  return [count, setCount] as const;
}

const TABS: { id: CustomizeTab; label: string }[] = [
  { id: "instructions", label: "Instructions" },
  { id: "learned", label: "Lessons" },
  { id: "facts", label: "Facts" },
  { id: "noticed", label: "Noticed" },
];

export function CustomizeAiDialog({ open, onClose, initialTab = "instructions" }: { open: boolean; onClose: () => void; initialTab?: CustomizeTab }) {
  const [tab, setTab] = useState<CustomizeTab>(initialTab);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();

  const [newInsights, setNewInsights] = useNewInsightCount(open);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setDraft(null);
    setLoadError(null);
    getAiPreferences().then(
      (p) => live && setDraft({ responseStyle: p.responseStyle, explanationLevel: p.explanationLevel, customInstructions: p.customInstructions ?? "", studentMode: p.studentMode ?? false }),
      (err) => live && setLoadError(aiErrorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, [open]);

  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    try {
      await saveAiPreferences({ responseStyle: draft.responseStyle, explanationLevel: draft.explanationLevel, customInstructions: draft.customInstructions.trim() || null, studentMode: draft.studentMode });
      toast({ tone: "success", title: "AI customized", description: "Your next answers follow these settings, in every chat." });
      onClose();
    } catch (err) {
      toast({ tone: "error", title: "Couldn't save", description: aiErrorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const left = draft ? CUSTOM_INSTRUCTIONS_MAX - draft.customInstructions.length : CUSTOM_INSTRUCTIONS_MAX;
  const addExample = (line: string) =>
    setDraft((d) => (d ? { ...d, customInstructions: (d.customInstructions.trim() ? `${d.customInstructions.trimEnd()}\n${line}` : line).slice(0, CUSTOM_INSTRUCTIONS_MAX) } : d));

  return (
    <Modal open={open} onClose={onClose} label="Customize AI" className="max-w-lg" position="center">
      <div className="flex h-11 items-center gap-2 border-b border-ex-border px-4">
        <SlidersIcon className="size-4 text-ex-muted" />
        <h2 className="text-control font-semibold text-ex-text">Customize AI</h2>
        <div role="tablist" aria-label="Customize AI" className="ml-auto flex overflow-x-auto rounded-full bg-fg/[0.05] p-0.5 no-scrollbar">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`press relative h-7 shrink-0 focus-visible:-outline-offset-2! rounded-full px-3 text-label transition-colors ${tab === id ? "bg-ex-text font-medium text-ex-bg" : "text-ex-text-2 hover:text-ex-text"}`}
            >
              {label}
              {id === "noticed" && newInsights > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-ex-accent px-1 font-mono text-[9px] font-bold leading-none text-ex-on-accent">
                  {newInsights}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
      {tab === "learned" ? (
        <>
          <LessonsPanel />
          <div className="flex items-center justify-end gap-2 border-t border-ex-border px-4 py-3">
            <button type="button" onClick={onClose} className="press h-8 rounded-full bg-ex-text px-4 text-label font-medium text-ex-bg hover:bg-fg">
              Done
            </button>
          </div>
        </>
      ) : tab === "facts" ? (
        <>
          <FactsPanel />
          <div className="flex items-center justify-end gap-2 border-t border-ex-border px-4 py-3">
            <button type="button" onClick={onClose} className="press h-8 rounded-full bg-ex-text px-4 text-label font-medium text-ex-bg hover:bg-fg">
              Done
            </button>
          </div>
        </>
      ) : tab === "noticed" ? (
        <>
          <NoticedPanel onNewCount={setNewInsights} />
          <div className="flex items-center justify-end gap-2 border-t border-ex-border px-4 py-3">
            <button type="button" onClick={onClose} className="press h-8 rounded-full bg-ex-text px-4 text-label font-medium text-ex-bg hover:bg-fg">
              Done
            </button>
          </div>
        </>
      ) : (
      <>
      <div className="space-y-4 p-4">
        {loadError && <p className="text-label text-ex-down">{loadError}</p>}
        {!draft && !loadError && (
          <div className="space-y-3" aria-label="Loading your settings">
            <Skeleton className="h-3 w-48" />
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-7 w-full" />
          </div>
        )}
        {draft && (
          <>
            <label className="block space-y-1.5">
              <span className="block text-body font-medium text-ex-text">What should TradingGurukul AI know or do in every answer?</span>
              <textarea
                data-autofocus
                value={draft.customInstructions}
                maxLength={CUSTOM_INSTRUCTIONS_MAX}
                rows={5}
                placeholder="e.g. I'm a swing trader in Indian stocks with ₹2 lakh capital. Explain simply and always mention the risk."
                onChange={(e) => setDraft({ ...draft, customInstructions: e.target.value })}
                className="block w-full resize-y rounded-xl bg-ex-panel-2 px-3 py-2 text-ex-text outline-none shadow-[inset_0_0_0_1px_rgba(44,47,54,0.52)] placeholder:text-ex-faint focus-visible:shadow-[inset_0_0_0_1px_var(--color-ex-accent)] light:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.1)]"
              />
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {EXAMPLES.map((x) => (
                <button key={x} type="button" onClick={() => addExample(x)} className="press rounded-full bg-fg/[0.05] px-2.5 py-1 text-micro text-ex-text-2 hover:bg-fg/[0.09] hover:text-ex-text">
                  + {x}
                </button>
              ))}
            </div>
            <p className={`text-micro ${left < 100 ? "text-ex-down" : "text-ex-muted"}`}>{left} characters left. Applies to every chat; the AI still never tells you to buy or sell.</p>
            <div className="space-y-2.5 border-t border-ex-border pt-4">
              <Segmented label="Answer length" options={LENGTHS} value={draft.responseStyle} onChange={(v) => setDraft({ ...draft, responseStyle: v })} />
              <Segmented label="Explain for" options={LEVELS} value={draft.explanationLevel} onChange={(v) => setDraft({ ...draft, explanationLevel: v })} />
              <StudentModeSwitch on={draft.studentMode} onChange={(v) => setDraft({ ...draft, studentMode: v })} />
            </div>
          </>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-ex-border px-4 py-3">
        <button type="button" onClick={onClose} className="press h-8 rounded-full px-4 text-label text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-text">
          Cancel
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!draft || saving}
          className="press h-8 rounded-full bg-ex-text px-4 text-label font-medium text-ex-bg hover:bg-fg disabled:bg-fg/[0.06] disabled:text-ex-muted"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      </>
      )}
    </Modal>
  );
}
