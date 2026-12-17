// Drawings the assistant makes on our chart carry ids "ai-<mark>-…" (chart-control.ts aiDrawingId),
// so "remove what you drew" finds them and never touches the user's own.
export const isAiDrawingId = (id: string) => id.startsWith("ai-");
