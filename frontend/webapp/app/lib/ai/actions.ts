// Next-step buttons from the assistant (`actions` blocks). The server validates every target; the web app
// maps only the screens it has, so an unknown screen from a newer server is dropped.
export type AiAction = { kind: "open"; label: string; href: string; external: boolean } | { kind: "ask"; label: string; prompt: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim().length > 0 && v.length <= max ? v.trim() : undefined);
const SYMBOL = /^[A-Z0-9][A-Z0-9/._-]{1,29}$/;

/** The terminal names an instrument "<EXCH>:<symbol>"; its forex exchange is called FX. */
export const terminalKey = (exchange: string, symbol: string) => `${exchange === "FOREX" ? "FX" : exchange}:${symbol}`;

/** Where an `open` target goes, or null when this app has no screen for it. `external` = full page load (the terminal). */
export function actionHref(target: { screen: string; symbol?: string; exchange?: string; id?: string }): { href: string; external: boolean } | null {
  const { screen, symbol, exchange } = target;
  switch (screen) {
    case "markets":
    case "market":
      return { href: "/terminal/", external: true };
    case "instrument":
      return symbol && SYMBOL.test(symbol) ? { href: `/terminal/?symbol=${encodeURIComponent(terminalKey(exchange ?? "BINANCE", symbol))}`, external: true } : null;
    case "backtests":
      return { href: "/backtests", external: false };
    default:
      return null;
  }
}

export function parseActions(items: unknown): AiAction[] {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 3).flatMap((item): AiAction[] => {
    if (!isObj(item)) return [];
    const label = str(item.label, 40);
    if (!label) return [];
    if (item.kind === "ask") {
      const prompt = str(item.prompt, 300);
      return prompt ? [{ kind: "ask", label, prompt }] : [];
    }
    if (item.kind === "open" && isObj(item.target) && typeof item.target.screen === "string") {
      const target = actionHref({
        screen: item.target.screen,
        symbol: str(item.target.symbol, 30),
        exchange: str(item.target.exchange, 20),
        id: str(item.target.id, 64),
      });
      return target ? [{ kind: "open", label, ...target }] : [];
    }
    return [];
  });
}
