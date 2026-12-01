/** Thin divider between groups of controls. */
export function Separator({ orientation = "vertical", className = "" }: { orientation?: "vertical" | "horizontal"; className?: string }) {
  return orientation === "vertical" ? (
    <div role="separator" aria-orientation="vertical" className={`mx-1 h-4 w-px shrink-0 bg-ex-border ${className}`} />
  ) : (
    <div role="separator" className={`my-1 h-px w-full bg-ex-border ${className}`} />
  );
}
