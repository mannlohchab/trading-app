// The sidebar's Journal: goes straight to the user's main journal. The server creates that one the
// first time and returns the same one ever after, so opening the page never makes another.
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import type { Route } from "./+types/journals";
import { Button } from "../components/ui/Button";
import { humanizeApiError } from "../lib/api/client";
import { openMainJournal } from "../lib/api/journal";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Journal — TradingGurukul" }, { name: "description", content: "Your trading journal, with screenshots" }];
}

export default function JournalsPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(
    (isCurrent: () => boolean) => {
      setError(null);
      openMainJournal().then(
        (journal) => isCurrent() && navigate(`/journals/${journal.id}`, { replace: true }),
        (err) => isCurrent() && setError(humanizeApiError(err)),
      );
    },
    [navigate],
  );
  useEffect(() => {
    let on = true;
    open(() => on);
    return () => {
      on = false;
    };
  }, [open]);

  if (!error) {
    return (
      <div role="status" aria-label="Opening your journal" className="mx-auto max-w-[1180px] px-[max(16px,4vw)] pt-28 mono:max-w-none mono:px-5 mono:pt-6">
        <div className="h-10 w-72 animate-pulse rounded-lg bg-fg/[0.06]" />
      </div>
    );
  }
  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 pt-32 text-center">
      <div className="text-control font-semibold text-ex-text">Your journal didn't open</div>
      <p className="text-body text-ex-muted">{error}</p>
      <Button onClick={() => open(() => true)}>Try again</Button>
    </div>
  );
}
