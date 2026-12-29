import { useEffect, useState } from "react";
import { humanizeApiError } from "../auth";

// Callers memoize load with their filters. Only show the response for that exact request.
export function useReplayQuery<T>(load: () => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: typeof load;
    attempt: number;
    data: T | null;
    error: string;
  }>();
  useEffect(() => {
    let active = true;
    load().then(
      (data) => active && setResult({ load, attempt, data, error: "" }),
      (e) => active && setResult({ load, attempt, data: null, error: humanizeApiError(e) }),
    );
    return () => { active = false; };
  }, [load, attempt]);

  const current = result?.load === load && result.attempt === attempt ? result : undefined;
  return {
    data: current?.data ?? null,
    error: current?.error ?? "",
    retry: () => setAttempt((n) => n + 1),
  };
}
