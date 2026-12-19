// The portfolio background: React Bits Line Waves, faded so the tables stay readable, and still under the cursor.
import { useSyncExternalStore } from "react";
import { currentTheme, onThemeChange } from "../../lib/theme";
import LineWaves from "./LineWaves";

function useResolvedTheme() {
  return useSyncExternalStore(onThemeChange, currentTheme, () => "dark" as const);
}

export function PortfolioWaves() {
  const light = useResolvedTheme() === "light";
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-0">
      <LineWaves
        color1={light ? "#c2410c" : "#ffc46b"}
        color2={light ? "#9a3412" : "#ff8a3d"}
        color3={light ? "#be123c" : "#ff3d7f"}
        enableMouseInteraction={false}
        mouseInfluence={0}
        clickRipple={false}
        edgeFade={0.28}
        opacity={light ? 0.62 : 0.7}
        brightness={light ? 0.9 : 1}
        lightMode={light}
        speed={0.28}
      />
    </div>
  );
}
