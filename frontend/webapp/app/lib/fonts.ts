// Loads Inter, Space Grotesk and JetBrains Mono from Google Fonts after first paint. Injected from an effect
// rather than a <link> in the document head so a slow or blocked font server can never delay rendering.
import { useEffect } from "react";

const HREF = "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&display=swap";

export function useDisplayFonts() {
  useEffect(() => {
    if (document.querySelector(`link[href="${HREF}"]`)) return;
    const pre = document.createElement("link");
    pre.rel = "preconnect";
    pre.href = "https://fonts.gstatic.com";
    pre.crossOrigin = "anonymous";
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = HREF;
    document.head.append(pre, css);
  }, []);
}
