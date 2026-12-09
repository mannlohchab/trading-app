// Symbol badges for the the terminal watchlist. We store no company logos, so every symbol gets a
// coloured circle with its first letters, the colour derived from the symbol. Pure function.

const PALETTE = ['#2962ff', '#089981', '#f23645', '#ff9800', '#9c27b0', '#00bcd4', '#795548', '#607d8b'];

/** An SVG badge for a terminal key such as "NSE:RELIANCE" or "BINANCE:BTCUSDT". */
export function logoSvg(key: string): string {
  const token = (key.split(':').pop() ?? key).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const letters = (token.slice(0, 2) || '?').replace(/[<>&"']/g, '');
  let hash = 0;
  for (const ch of token) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const fill = PALETTE[hash % PALETTE.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">`
    + `<circle cx="16" cy="16" r="16" fill="${fill}"/>`
    + `<text x="16" y="21" text-anchor="middle" font-family="Arial,sans-serif" font-size="13" font-weight="700" fill="#fff">${letters}</text>`
    + `</svg>`;
}
