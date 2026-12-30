// Embed mode: the terminal inside the web app's Chart page (an iframe at /terminal/?embed=1).
// The page owns the panels around the chart (order ticket, AI, watchlist, alerts, objects, order
// book, the paper-trading blotter), so here those panels are handed to the page instead of opening
// inside the terminal, the right-hand strip is hidden (the page has its own), and the page's
// panel shortcuts work while the chart has the keyboard. Opened on its own (/terminal/, replay
// sessions) the terminal is unchanged: nothing here runs.

import { latinKey, isTextEntry } from '../core/keyboard.js';

/** Read once at start-up: openFromUrl strips the query string afterwards. */
export const EMBEDDED = (() => {
  try { return window.top !== window && new URLSearchParams(location.search).get('embed') === '1'; } catch (_) { return false; }
})();

/** Terminal panels the page shows instead (terminal id -> what the page opens). */
export const HOST_PANELS = new Set(['trade', 'ai', 'watchlist', 'alerts', 'objects', 'depth', 'paper']);
/** The Chart page has no bottom bar. Screener and Script editor open in the terminal's right panel. */
export const HIDDEN_BOTTOM = new Set(['paper', 'broker', 'screener', 'builder', 'tester', 'options', 'heatmap', 'script', 'journal', 'portfolio', 'console']);
/** Bottom tools the Chart page opens from its right rail, inside the terminal's right panel. */
export const RIGHT_DOCK_TOOLS = new Set(['screener', 'script']);

/** Shift+letter panel shortcuts of the page (and ? for its shortcut list). */
const HOST_KEYS = new Set(['T', 'B', 'S', 'A', 'W', 'D', 'L', 'R', 'O', 'J', 'P']);
const typing = el => !!el?.closest?.('input,textarea,select,[contenteditable]');

export function setupEmbed(app) {
  document.documentElement.classList.add('embedded');
  document.getElementById('toasts')?.setAttribute('aria-live', 'polite');
  // Capture phase: runs before the terminal's own keys (where a letter opens symbol search).
  document.addEventListener('keydown', e => {
    if (typing(e.target) || document.querySelector('.modal-back') || e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTextEntry(e)) return;
    const letter = latinKey(e).toUpperCase();
    const panelKey = e.shiftKey && HOST_KEYS.has(letter);
    if (!panelKey && e.key !== '?') return;
    e.preventDefault(); e.stopImmediatePropagation();
    app.emit('hostkey', { key: e.key, code: e.code, shiftKey: e.shiftKey });
  }, true);
  // A click on the chart closes menus open on the page, as a click anywhere else on it would.
  document.addEventListener('pointerdown', () => app.emit('hostpointer'), true);
}
