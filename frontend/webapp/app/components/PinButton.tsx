import { toggleFavoriteSymbol } from "../lib/symbol-prefs";
import { Icon } from "./ui/Icon";

/**
 * Pins a market to the top of the Market page. Pins are the starred pairs of the chart's watchlist,
 * where the button is drawn as a star.
 */
export function PinButton({
  symbol,
  pinned,
  star = false,
  className = "",
  tabIndex,
}: {
  symbol: string;
  pinned: boolean;
  star?: boolean;
  className?: string;
  tabIndex?: number;
}) {
  const label = star ? `${pinned ? "Unstar" : "Star"} ${symbol}` : `${pinned ? "Unpin" : "Pin"} ${symbol}`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      tabIndex={tabIndex}
      onClick={(e) => {
        e.stopPropagation(); // The row itself opens the chart.
        toggleFavoriteSymbol(symbol);
      }}
      className={`grid shrink-0 place-items-center hover:bg-fg/[0.08] ${pinned ? "text-ex-star" : "text-ex-muted hover:text-ex-text"} ${className}`}
    >
      <Icon size={15}>
        {star ? (
          <path d="M12 3.6 14.6 9l5.9.6-4.4 4 1.2 5.8L12 16.4l-5.3 3-1.2-5.8-4.4-4L7.4 9 12 3.6z" fill={pinned ? "currentColor" : "none"} />
        ) : (
          <>
            <path d="M9 3h6l-.8 6.2L18 13v2H6v-2l3.8-3.8z" fill={pinned ? "currentColor" : "none"} />
            <path d="M12 15v6" />
          </>
        )}
      </Icon>
    </button>
  );
}
