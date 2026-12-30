// The AI home background: React Bits Threads in the app's sunset colours, quieter once a chat starts.
import { useSyncExternalStore } from "react";
import { currentTheme, onThemeChange, useStyle } from "../../lib/theme";
import Threads from "./Threads";

function useResolvedTheme() {
  return useSyncExternalStore(onThemeChange, currentTheme, () => "dark" as const);
}

export function HomeThreads({ soft = false }: { soft?: boolean }) {
  const theme = useResolvedTheme();
  const light = theme === "light";
  if (useStyle() === "mono") return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-0">
      <Threads
        color={light ? "#5c4033" : "#ffc46b"}
        accentColor={light ? "#c2410c" : "#ff3d7f"}
        enableMouseInteraction={false}
        parting={0}
        fade={0.35}
        opacity={soft ? 0.45 : 0.88}
        brightness={light ? 1.05 : 1.35}
        amplitude={1.55}
        speed={0.55}
      />
    </div>
  );
}
