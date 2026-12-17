// Northern-lights background (styles: `.aurora*` in app.css; GPU-cheap: only transforms animate).
// Place inside a `relative` container;
// content above it needs `relative z-10` (or any positioned stacking context).
//   strong: hero pages (AI home, sign-in)        soft: behind the header of data pages
export function Aurora({ intensity = "strong", className = "" }: { intensity?: "strong" | "soft"; className?: string }) {
  return (
    <div aria-hidden className={`aurora ${intensity === "soft" ? "aurora--soft" : ""} ${className}`}>
      <span className="aurora__band aurora__band--1" />
      <span className="aurora__band aurora__band--2" />
      <span className="aurora__band aurora__band--3" />
      <span className="aurora__rays" />
      <span className="aurora__fade" />
    </div>
  );
}

/** The TradingGurukul mark: a small aurora-gradient orb. */
export function AuroraOrb({ className = "size-6" }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block shrink-0 rounded-full ${className}`}
      style={{
        background:
          "radial-gradient(circle at 30% 30%, #ffffff 0%, transparent 22%), conic-gradient(from 200deg, var(--color-aurora-green), var(--color-aurora-teal), var(--color-aurora-blue), var(--color-aurora-violet), var(--color-aurora-pink), var(--color-aurora-green))",
        boxShadow: "0 0 18px rgb(255 196 107 / 0.25), 0 0 32px rgb(232 54 79 / 0.2)",
      }}
    />
  );
}
