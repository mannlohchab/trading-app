// The terminal's keyboard, and who owns it. A field being typed in keeps every key; otherwise the chart does.
import { toast, closePop } from './ui.js';
import { latinKey, isTextEntry } from '../core/keyboard.js';

const PRESSABLE = 'button,a[href],summary,[role="button"]';
/** Controls that act on a key without being typed in: a focused radio changes with the arrows, a switch with Space. */
const HOLDS_FOCUS = 'button,input[type="checkbox"],input[type="radio"]';

/** After a mouse or touch click, hand the keyboard back to the chart. Tab focus (click detail 0) is left alone. */
export function releaseFocus(e, doc = document) {
  if (!e.detail) return;
  // A label focuses its control after this listener runs.
  setTimeout(() => {
    const el = doc.activeElement;
    if (el?.matches?.(HOLDS_FOCUS) && !el.closest('.modal-back')) el.blur();
  });
}

export function bindKeys(app) {
  document.addEventListener('click', e => releaseFocus(e), true);
  document.addEventListener('keydown', e => {
    if (e.target.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-back')) return;
    const c = app.activeCell; if (!c || e.defaultPrevented || isTextEntry(e)) return;
    // A button reached with Tab keeps its own Space / Enter (a clicked one has already let go of the keyboard).
    if ((e.key === ' ' || e.key === 'Enter') && e.target.closest?.(PRESSABLE)) return;
    if (e.key === 'Escape' && c.chart.cancelHostedTradeDrag()) { e.preventDefault(); return; }
    const mod = e.ctrlKey || e.metaKey, k = e.key, letter = latinKey(e);
    if (mod && letter === 'z') { e.preventDefault(); return e.shiftKey ? app.doRedo() : app.doUndo(); }
    if (mod && letter === 'y') { e.preventDefault(); return app.doRedo(); }
    if (mod && e.shiftKey && letter === 's') { e.preventDefault(); return app.snapshotAction('copy'); }
    if (mod && letter === 's') { e.preventDefault(); app._dirty = true; app.saveNow().then(() => toast('Workspace saved', 'ok')); return; }
    if (mod && letter === 'k') { e.preventDefault(); return app.dialogs.palette(); }
    if (e.altKey) {
      if (letter === 't') return app.setTool('trend'); if (letter === 'h') return app.setTool('hline'); if (letter === 'v') return app.setTool('vline'); if (letter === 'f') return app.setTool('fibret');
      if (letter === 'r' && e.shiftKey) return app.setTool('rect'); if (letter === 'r') return c.chart.fit(); if (letter === 'a') return app.dialogs.alert(c);
      if (letter === 's') { e.preventDefault(); return app.snapshotAction('download'); }
      if (letter === 'i') { c.chart.settings.inverted = !c.chart.settings.inverted; return c.chart.invalidate(); }
      if (letter === 'l') { c.chart.settings.scaleMode = c.chart.settings.scaleMode === 'log' ? 'normal' : 'log'; return c.chart.invalidate(); }
      return;
    }
    if (mod && letter === 'c' && !e.shiftKey && !String(getSelection?.() || '')) { if (c.drawings.copy()) { e.preventDefault(); toast('Drawing copied', 'ok', 1200); } return; }
    if (mod && letter === 'v' && !e.shiftKey) { if (c.drawings.paste()) e.preventDefault(); return; }
    if (k === 'Enter' && c.drawings.creating) { e.preventDefault(); c.drawings.finishPoly(); return; }
    if (k === 'Escape') { const busy = c.drawings.cancel(); if (!busy && c.drawings.tool === 'cursor') c.drawings.deselect(); app.setTool('cursor'); closePop(); return; }
    if (k === 'Delete' || k === 'Backspace') { if (c.drawings.selected()) { app.history(c); c.drawings.deleteSelected(); } return; }
    if (app.replay && (k === ' ' || (e.shiftKey && k === 'ArrowDown'))) { e.preventDefault(); return app.replay.togglePlay(); }
    if (app.replay && e.shiftKey && k === 'ArrowRight') { e.preventDefault(); return app.replay.stepForward(); }
    if (app.replay?.session && e.shiftKey && k === 'ArrowLeft') { e.preventDefault(); return app.replay.rewindBar(); }
    // Arrows only ever move the view: left / right scroll, up / down zoom. Prices and size are never touched.
    if (k.startsWith('Arrow')) {
      if (mod) return;
      e.preventDefault();
      if (k === 'ArrowLeft' || k === 'ArrowRight') c.chart.panBy((k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
      else c.chart.zoomBy(k === 'ArrowUp' ? 1.15 : 1 / 1.15);
      return;
    }
    if (k === '/') { e.preventDefault(); return app.dialogs.indicators(c); }
    if (letter === 'f' && e.shiftKey && !mod) { e.preventDefault(); return app.toggleFullscreen(); }   // Shift+F (TradingView); plain F opens symbol search
    if (/^[0-9]$/.test(k) && !mod) { e.preventDefault(); return app.dialogs.customTf(c, k); }
    if (letter && !mod) { e.preventDefault(); app.dialogs.symbolSearch(/^[a-z]$/i.test(k) ? k : letter).then(i => i && app.openSymbol(i)); }
  });
}
