// Light/dark theme. Shares the terminal's `terminal.theme` key so both sides agree.
import { useCallback, useEffect, useState } from "react";

export type Theme = "dark" | "light";
const KEY = "terminal.theme";

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>("dark");
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
  }, []);
  const toggle = useCallback(() => {
    setTheme((current) => {
      const next: Theme = current === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem(KEY, next);
      } catch {
        /* storage unavailable: the theme still changes for this visit */
      }
      return next;
    });
  }, []);
  return [theme, toggle];
}
