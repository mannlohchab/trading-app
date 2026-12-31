// One trading journal, Notion-style: cover, icon, title and description over a table of trades
// whose columns, sorts, filters and screenshots the user shapes.
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Route } from "./+types/journal";
import { JournalHeader } from "../components/journal/JournalHeader";
import { JournalTable } from "../components/journal/JournalTable";
import { I } from "../components/journal/icons";
import { JournalMenu } from "../components/journal/JournalMenu";
import { useJournal } from "../components/journal/useJournal";
import { MonoFrame } from "../components/shell/MonoFrame";
import { Button } from "../components/ui/Button";
import { useToast } from "../components/ui/Toast";
import { humanizeApiError } from "../lib/api/client";
import { deleteJournal } from "../lib/api/journal";
import { useStyle } from "../lib/theme";
import "../components/journal/journal.css";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Journal — TradingGurukul" }];
}

export default function JournalPage() {
  const { id = "" } = useParams();
  const { state, reload, ...actions } = useJournal(id);
  const navigate = useNavigate();
  const { toast } = useToast();
  const mono = useStyle() === "mono";
  const [menu, setMenu] = useState<HTMLElement | null>(null);

  const isMain = state.status === "ready" && state.journal.isMain;

  const remove = async () => {
    if (state.status !== "ready") return;
    setMenu(null);
    if (!window.confirm(`Delete "${state.journal.title}" with all ${state.entries.length} rows and their pictures? This can't be undone.`)) return;
    try {
      await deleteJournal(id);
      toast({ tone: "success", title: "Journal deleted" });
      navigate("/journals");
    } catch (err) {
      toast({ tone: "error", title: "Couldn't delete the journal", description: humanizeApiError(err) });
    }
  };

  const body = (
    <>
      {state.status === "loading" && (
        <div className="mx-auto max-w-[1180px] px-[max(16px,4vw)] pt-28 mono:max-w-none mono:px-5 mono:pt-6">
          <div className="h-10 w-72 animate-pulse rounded-lg bg-fg/[0.06]" />
          <div className="mt-8 space-y-2">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="h-8 animate-pulse rounded bg-fg/[0.04]" />
            ))}
          </div>
        </div>
      )}

      {state.status === "error" && (
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 pt-32 text-center">
          <div className="text-control font-semibold text-ex-text">This journal didn't open</div>
          <p className="text-body text-ex-muted">{state.message}</p>
          <div className="flex gap-2">
            <Button onClick={() => void reload()}>Try again</Button>
            <Button variant="ghost" onClick={() => navigate("/journals")}>
              Open my main journal
            </Button>
          </div>
        </div>
      )}

      {state.status === "ready" && (
        <div className="pb-32">
          <JournalHeader journal={state.journal} onPage={actions.setPage} onUploadCover={actions.uploadCover} />
          <div className="mt-6 mono:mt-5">
            <JournalTable journal={state.journal} entries={state.entries} actions={actions} />
          </div>
        </div>
      )}

      {state.status === "ready" && (
        <JournalMenu anchor={menu} onClose={() => setMenu(null)} journal={state.journal} entries={state.entries} onMakeMain={actions.makeMain} onRestore={actions.restoreRow} onDelete={() => void remove()} />
      )}
    </>
  );

  if (mono) {
    return (
      <MonoFrame
        icon="journal"
        className="jr h-full"
        title={
          <span className="flex min-w-0 items-center gap-1.5">
            {isMain ? (
              "Journal"
            ) : (
              <Link to="/journals" className="text-ex-muted hover:text-ex-text">
                Journal
              </Link>
            )}
            {state.status === "ready" && !isMain && (
              <>
                <span aria-hidden className="text-ex-faint">/</span>
                <span className="truncate">{state.journal.title}</span>
              </>
            )}
          </span>
        }
        actions={
          state.status === "ready" && (
            <button type="button" aria-label="Journal menu" onClick={(e) => setMenu(e.currentTarget)} className="flex size-7 items-center justify-center text-ex-muted hover:text-ex-text">
              {I.more}
            </button>
          )
        }
      >
        {body}
      </MonoFrame>
    );
  }

  return (
    <div className="jr relative h-full overflow-y-auto bg-ex-bg/70">
      <div className="absolute left-0 right-0 top-0 z-20 flex items-center gap-1 px-4 py-2.5">
        {state.status !== "loading" && !isMain && (
          <Link
            to="/journals"
            className="flex items-center gap-1.5 rounded-md bg-ex-panel/60 px-2 py-1 text-label text-ex-muted backdrop-blur-md hover:bg-ex-panel hover:text-ex-text"
          >
            {I.left} Main journal
          </Link>
        )}
        {state.status === "ready" && (
          <>
            {!isMain && (
              <span className="truncate rounded-md bg-ex-panel/60 px-2 py-1 text-label text-ex-muted backdrop-blur-md max-md:hidden">
                {state.journal.icon ? `${state.journal.icon} ` : ""}
                {state.journal.title}
              </span>
            )}
            <button
              type="button"
              aria-label="Journal menu"
              onClick={(e) => setMenu(e.currentTarget)}
              className="ml-auto flex size-7 items-center justify-center rounded-md bg-ex-panel/60 text-ex-muted backdrop-blur-md hover:bg-ex-panel hover:text-ex-text"
            >
              {I.more}
            </button>
          </>
        )}
      </div>

      {body}
    </div>
  );
}
