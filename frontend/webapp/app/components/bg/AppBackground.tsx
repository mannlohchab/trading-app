// The landing site's particle field behind every signed-in page. Each page has its own formation,
// as each section of the landing page does, and moving between pages morphs one into the next.
// Data pages run it dimmer so tables stay easy to read; the chart covers the whole screen, so the
// field fades out and stops rendering there.
import { useMemo, useSyncExternalStore } from "react";
import { useLocation } from "react-router";
import { readLandingTheme } from "../auth/landing-theme";
import { currentTheme, onThemeChange, useStyle } from "../../lib/theme";
import { ParticleField, type FieldColors, type FieldScene } from "./ParticleField";
import "./bg.css";

const PAGES: Record<string, { scene: FieldScene; dim: number }> = {
  "/home": { scene: "terrain", dim: 0.9 },
  "/market": { scene: "stream", dim: 0.42 },
  "/chart": { scene: "candles", dim: 0 },
  "/backtest": { scene: "stream", dim: 0.3 },
  "/backtests": { scene: "stream", dim: 0.3 },
  "/portfolio": { scene: "candles", dim: 0.36 },
  "/news": { scene: "deep", dim: 0.5 },
  "/calendar": { scene: "deep", dim: 0.45 },
  "/journals": { scene: "deep", dim: 0.3 },
  "/community": { scene: "vortex", dim: 0.5 },
};
const FALLBACK = { scene: "deep" as FieldScene, dim: 0.45 };

/** Dark particles for the light theme; the landing accent (as picked there) for the dark one. */
const LIGHT_COLORS: FieldColors = { accent: [29, 29, 31], hi: [96, 104, 118], light: true };

function useResolvedTheme() {
  return useSyncExternalStore(onThemeChange, currentTheme, () => "dark" as const);
}

export function AppBackground() {
  const { pathname } = useLocation();
  const theme = useResolvedTheme();
  const style = useStyle();
  const path = pathname.replace(/\/+$/, "");
  // A journal page (/journals/:id) keeps the list's field.
  const page = PAGES[path] ?? PAGES[`/${path.split("/")[1]}`] ?? FALLBACK;
  const colors = useMemo<FieldColors>(() => (theme === "light" ? LIGHT_COLORS : readLandingTheme()), [theme]);
  // /home and /portfolio draw their own backgrounds instead of the particle field. Mono is flat.
  if (style === "mono" || path === "/home" || path === "/portfolio" || path === "/portfolio/analytics") return null;

  return (
    <>
      <ParticleField scene={page.scene} dim={theme === "light" ? page.dim * 0.7 : page.dim} colors={colors} maxDpr={1.5} className="app-field" />
      {/* the landing hero's veil: keeps the top of each page calm behind the titles */}
      <div aria-hidden className="app-field-veil" />
    </>
  );
}
