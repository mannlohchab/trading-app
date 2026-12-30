// Loads something for the panel and keeps the last answer on screen while a newer one is fetched.
import { useCallback, useEffect, useRef, useState } from "react";
import { humanizeApiError } from "../../lib/api/client";

export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const latest = useRef(load);
  latest.current = load;

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    latest
      .current(abort.signal)
      .then((next) => {
        if (abort.signal.aborted) return;
        setData(next);
        setError(undefined);
        setLoading(false);
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        setError(humanizeApiError(err));
        setLoading(false);
      });
    return () => abort.abort();
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, set: setData };
}
