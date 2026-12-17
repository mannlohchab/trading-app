// The landing site's accent themes (landing/src/lib/theme.ts). The landing page and this app share
// one origin, so the sign-in pages read the theme the visitor picked there and wear the same accent.

export type LandingThemeName = "mono" | "ice" | "emerald";
type Triple = [number, number, number];

const THEMES: Record<LandingThemeName, { accent: Triple; hi: Triple }> = {
  mono: { accent: [246, 247, 249], hi: [188, 196, 210] },
  ice: { accent: [96, 198, 255], hi: [255, 132, 98] },
  emerald: { accent: [22, 224, 160], hi: [232, 179, 94] },
};

/** Same key the landing site writes. */
const KEY = "rivume-theme-v3";

export type LandingTheme = { name: LandingThemeName; accent: Triple; hi: Triple };

export function readLandingTheme(): LandingTheme {
  let name: LandingThemeName = "mono";
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && saved in THEMES) name = saved as LandingThemeName;
  } catch {
    /* storage blocked: the default theme */
  }
  return { name, ...THEMES[name] };
}

const hex = (t: number[]) => "#" + t.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
const csv = (t: number[]) => t.map((v) => Math.round(v)).join(",");

/** The CSS custom properties the landing site's theme engine sets, for a style attribute. */
export function themeVars(theme: LandingTheme): Record<string, string> {
  return {
    "--accent": hex(theme.accent),
    "--accent-rgb": csv(theme.accent),
    "--accent-ink": hex(theme.accent.map((v) => v * 0.06 + 2)),
    "--hi": hex(theme.hi),
    "--hi-rgb": csv(theme.hi),
  };
}
