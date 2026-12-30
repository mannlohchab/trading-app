// Session links describe the current screen. Only symbol links are one-shot commands.
export async function openFromUrl(app, linked, url = new URL(location.href)) {
  const q = url.searchParams;
  if (q.get('session')) {
    if (linked) await app.startSessionReplay(linked, { review: q.get('review') === '1' });
    return;
  }
  const symbol = q.get('symbol'), tf = q.get('tf');
  if (!symbol) return;
  q.delete('symbol');
  q.delete('tf');
  history.replaceState(history.state, '', url);
  app.openSymbol(symbol, tf || undefined);
}

function sidebarKey(replay) {
  return 'terminal.sidebar.' + (replay.review ? 'review.' : 'session.') + replay.session.id;
}

export function rememberSidebar(app) {
  const r = app.replay;
  if (!r?.session) return;
  const panel = r.ticketUI?.visible ? 'order' : app.rightOpen === 'objects' ? 'objects' : '';
  try { sessionStorage.setItem(sidebarKey(r), panel); } catch { /* storage disabled */ }
}

export function restoreSidebar(app) {
  let panel;
  try { panel = sessionStorage.getItem(sidebarKey(app.replay)); } catch { return; }
  if (panel === 'order') app.replay.ticketUI?.show(true);
  if (panel === 'objects') app.openRight('objects');
}
