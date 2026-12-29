// "Facts": short facts the AI picked up from the user's chats — goals, markets, risk limits, how
// they like answers. The user can delete individual ones or clear them all.
import { useEffect, useState } from "react";
import { aiErrorMessage, deleteAllMemories, deleteMemory, listMemories, type Memory } from "../../lib/api/ai";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";

/** Empty when the memory service gave no date (it then reports 1970). */
function shortDate(iso: string): string {
  if (!(new Date(iso).getTime() > 0)) return "";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function FactsPanel() {
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { toast } = useToast();

  const load = () => {
    let live = true;
    setMemories(null);
    setLoadError(null);
    listMemories().then(
      (m) => live && setMemories([...m].reverse()),
      (err) => live && setLoadError(aiErrorMessage(err)),
    );
    return () => { live = false; };
  };

  useEffect(load, []);

  const remove = async (m: Memory) => {
    try {
      await deleteMemory(m.id);
      setMemories((ms) => (ms ?? []).filter((x) => x.id !== m.id));
      toast({ tone: "success", title: "Fact removed" });
    } catch (err) {
      toast({ tone: "error", title: "Couldn't remove", description: aiErrorMessage(err) });
    }
  };

  const removeAll = async () => {
    if (!window.confirm("Remove all facts? The AI will lose the information it picked up about you.")) return;
    try {
      await deleteAllMemories();
      setMemories([]);
      toast({ tone: "success", title: "All facts removed" });
    } catch (err) {
      toast({ tone: "error", title: "Couldn't remove", description: aiErrorMessage(err) });
    }
  };

  return (
    <div className="max-h-[min(70vh,560px)] space-y-3 overflow-y-auto p-4">
      <p className="text-label text-ex-text-2">
        Short facts the AI picked up from your chats: goals, markets, risk limits, how you like answers.
      </p>
      {loadError && (
        <div className="flex items-center gap-3">
          <p className="text-label text-ex-down">{loadError}</p>
          <button type="button" onClick={load} className="press h-7 rounded-full px-3 text-label text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-text">
            Retry
          </button>
        </div>
      )}
      {!memories && !loadError && (
        <div className="space-y-2" aria-label="Loading facts">
          <Skeleton className="h-10 w-full rounded-xl" />
          <Skeleton className="h-10 w-full rounded-xl" />
          <Skeleton className="h-10 w-3/4 rounded-xl" />
        </div>
      )}
      {memories && (
        <>
          {!memories.length ? (
            <p className="rounded-xl bg-fg/[0.04] px-3 py-4 text-center text-label text-ex-muted">
              Nothing yet. Tell the AI about your goals, markets or risk limits and it will remember.
            </p>
          ) : (
            <ul className="space-y-0.5">
              {memories.map((m) => (
                <li key={m.id} className="group flex items-start gap-2 rounded-xl px-3 py-2 hover:bg-fg/[0.03]">
                  <span className="min-w-0 flex-1">
                    <span className="block text-body text-ex-text">{m.content}</span>
                    <span className="mt-0.5 block text-micro text-ex-muted">{shortDate(m.createdAt)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => remove(m)}
                    aria-label={`Remove fact: ${m.content}`}
                    className="press shrink-0 h-7 rounded-full px-2.5 text-micro text-ex-text-2 opacity-70 hover:bg-fg/[0.06] hover:text-ex-down group-hover:opacity-100"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          {memories.length > 0 && (
            <button
              type="button"
              onClick={removeAll}
              className="press mt-2 w-full rounded-xl border border-dashed border-ex-border px-3 py-2 text-label text-ex-down hover:border-ex-down/60 hover:bg-ex-down/5"
            >
              Forget everything
            </button>
          )}
        </>
      )}
    </div>
  );
}
