// "What I've learned": everything the user taught TradingGurukul AI (their strategies, corrections
// of its mistakes, how they want answers, their terms). The AI saves these from the chat; here the
// user reads, edits, deletes or writes them. Every lesson is followed in every chat.
import { useEffect, useState } from "react";
import {
  aiErrorMessage, createLesson, deleteLesson, LESSON_KIND_LABEL, LESSON_LIMITS, listLessons, updateLesson,
  type Lesson, type LessonInput, type LessonKind,
} from "../../lib/api/ai";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";

const KINDS: LessonKind[] = ["STRATEGY", "CORRECTION", "STYLE", "TERM"];
const PLACEHOLDER: Record<LessonKind, { title: string; content: string }> = {
  STRATEGY: { title: "e.g. London breakout retest", content: "e.g. Mark the Asian session range. After London breaks it, wait for a 15m close back at the broken level. Stop beyond the retest wick, target 2R. Skip Fridays." },
  CORRECTION: { title: "e.g. Levels from daily closes", content: "e.g. Draw support and resistance from daily candle closes, not from wicks." },
  STYLE: { title: "e.g. Hinglish, short", content: "e.g. Reply in Hinglish. Lead with the levels, then at most three bullets." },
  TERM: { title: "e.g. Clean break", content: "e.g. A 1h candle that closes beyond the level by more than half its body." },
};

const field =
  "block w-full rounded-xl bg-ex-panel-2 px-3 py-2 text-ex-text outline-none shadow-[inset_0_0_0_1px_rgba(44,47,54,0.52)] placeholder:text-ex-faint focus-visible:shadow-[inset_0_0_0_1px_var(--color-ex-accent)] light:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.1)]";

function LessonEditor({ initial, onSave, onCancel }: { initial: LessonInput; onSave: (l: LessonInput) => Promise<void>; onCancel: () => void }) {
  const [draft, setDraft] = useState<LessonInput>(initial);
  const [saving, setSaving] = useState(false);
  const ready = draft.title.trim().length >= 2 && draft.content.trim().length >= 3;
  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    try {
      await onSave({ kind: draft.kind, title: draft.title.trim(), content: draft.content.trim() });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-2 rounded-xl border border-ex-border p-3">
      <div role="radiogroup" aria-label="Kind" className="flex flex-wrap gap-1">
        {KINDS.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={draft.kind === k}
            onClick={() => setDraft({ ...draft, kind: k })}
            className={`press h-7 rounded-full px-3 text-label ${draft.kind === k ? "bg-ex-text font-medium text-ex-bg" : "bg-fg/[0.05] text-ex-text-2 hover:text-ex-text"}`}
          >
            {LESSON_KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <input
        data-autofocus
        value={draft.title}
        maxLength={LESSON_LIMITS.titleMax}
        placeholder={PLACEHOLDER[draft.kind].title}
        aria-label="Title"
        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        className={`${field} h-9`}
      />
      <textarea
        value={draft.content}
        maxLength={LESSON_LIMITS.contentMax}
        rows={5}
        placeholder={PLACEHOLDER[draft.kind].content}
        aria-label="What the AI should follow"
        onChange={(e) => setDraft({ ...draft, content: e.target.value })}
        className={`${field} resize-y`}
      />
      <div className="flex items-center gap-2">
        <span className="text-micro text-ex-muted">{LESSON_LIMITS.contentMax - draft.content.length} characters left</span>
        <button type="button" onClick={onCancel} className="press ml-auto h-7 rounded-full px-3 text-label text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-text">
          Cancel
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!ready || saving}
          className="press h-7 rounded-full bg-ex-text px-3 text-label font-medium text-ex-bg hover:bg-fg disabled:bg-fg/[0.06] disabled:text-ex-muted"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

function LessonRow({ lesson, onEdit, onDelete }: { lesson: Lesson; onEdit: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="group rounded-xl px-3 py-2 hover:bg-fg/[0.03]">
      <div className="flex items-start gap-2">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="min-w-0 flex-1 text-left">
          <span className="block truncate text-body font-medium text-ex-text">{lesson.title}</span>
          <span className={`block whitespace-pre-line text-label text-ex-text-2 ${open ? "" : "line-clamp-2"}`}>{lesson.content}</span>
          <span className="mt-0.5 block text-micro text-ex-muted">{lesson.source === "USER" ? "Written by you" : "Learned in chat"}</span>
        </button>
        <div className="flex shrink-0 gap-1 opacity-70 group-hover:opacity-100">
          <button type="button" onClick={onEdit} className="press h-7 rounded-full px-2.5 text-micro text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-text">
            Edit
          </button>
          <button type="button" onClick={onDelete} className="press h-7 rounded-full px-2.5 text-micro text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-down">
            Delete
          </button>
        </div>
      </div>
    </li>
  );
}

export function LessonsPanel() {
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The lesson being edited, "new" for a new one, or null. */
  const [editing, setEditing] = useState<string | null>(null);
  const { toast } = useToast();

  useEffect(() => {
    let live = true;
    listLessons().then(
      (l) => live && setLessons(l),
      (err) => live && setLoadError(aiErrorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  const failed = (title: string) => (err: unknown) => {
    toast({ tone: "error", title, description: aiErrorMessage(err) });
    throw err;
  };
  const add = async (input: LessonInput) => {
    const saved = await createLesson(input).catch(failed("Couldn't save"));
    setLessons((l) => [...(l ?? []), saved]);
    setEditing(null);
  };
  const edit = (id: string) => async (input: LessonInput) => {
    const saved = await updateLesson(id, input).catch(failed("Couldn't save"));
    setLessons((l) => (l ?? []).map((x) => (x.id === id ? saved : x)));
    setEditing(null);
  };
  const remove = async (lesson: Lesson) => {
    if (!window.confirm(`Delete "${lesson.title}"? The AI stops following it.`)) return;
    try {
      await deleteLesson(lesson.id);
      setLessons((l) => (l ?? []).filter((x) => x.id !== lesson.id));
    } catch (err) {
      toast({ tone: "error", title: "Couldn't delete", description: aiErrorMessage(err) });
    }
  };

  return (
    <div className="max-h-[min(70vh,560px)] space-y-3 overflow-y-auto p-4">
      <p className="text-label text-ex-text-2">
        Teach the AI in any chat: explain your setups, correct it when it's wrong, or tell it how you like answers. It saves the lesson and works your way from then on, in every chat.
      </p>
      {loadError && <p className="text-label text-ex-down">{loadError}</p>}
      {!lessons && !loadError && (
        <div className="space-y-2" aria-label="Loading what the AI learned">
          <Skeleton className="h-10 w-full rounded-xl" />
          <Skeleton className="h-10 w-full rounded-xl" />
        </div>
      )}
      {lessons && (
        <>
          {!lessons.length && editing !== "new" && <p className="rounded-xl bg-fg/[0.04] px-3 py-4 text-center text-label text-ex-muted">Nothing learned yet.</p>}
          {KINDS.map((kind) => {
            const group = lessons.filter((l) => l.kind === kind);
            if (!group.length) return null;
            return (
              <section key={kind} className="space-y-1">
                <h3 className="px-3 text-micro font-medium uppercase tracking-wide text-ex-muted">{LESSON_KIND_LABEL[kind]}</h3>
                <ul className="space-y-0.5">
                  {group.map((l) =>
                    editing === l.id ? (
                      <li key={l.id}>
                        <LessonEditor initial={{ kind: l.kind, title: l.title, content: l.content }} onSave={edit(l.id)} onCancel={() => setEditing(null)} />
                      </li>
                    ) : (
                      <LessonRow key={l.id} lesson={l} onEdit={() => setEditing(l.id)} onDelete={() => remove(l)} />
                    ),
                  )}
                </ul>
              </section>
            );
          })}
          {editing === "new" ? (
            <LessonEditor initial={{ kind: "STRATEGY", title: "", content: "" }} onSave={add} onCancel={() => setEditing(null)} />
          ) : (
            <button
              type="button"
              onClick={() => setEditing("new")}
              className="press w-full rounded-xl border border-dashed border-ex-border-strong px-3 py-2 text-label text-ex-text-2 hover:border-ex-accent hover:text-ex-text"
            >
              + Teach it something
            </button>
          )}
        </>
      )}
    </div>
  );
}
