// News panel: headlines from the backend news module (/api/v1/news). By default it follows the chart:
// the active instrument is mapped to the asset codes news is tagged with (BTC/USDT → BTC, EUR/USD →
// EURUSD, EUR, USD) and only matching stories are shown; "All news" shows everything.
// All text is set with textContent; links open in a new tab with rel=noopener.

const ICON = '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="2" y="3" width="11" height="12" rx="1"/><path d="M13 6h2.5v8a1 1 0 0 1-2 0"/><path d="M4.5 6h6M4.5 9h6M4.5 12h4"/></svg>';
const REFRESH_MS = 60_000;

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}

async function getJson(path) {
  const r = await fetch(path, { credentials: 'same-origin', headers: { 'X-Requested-With': 'terminal' } });
  if (!r.ok) throw new Error(r.status === 401 ? 'Sign in to see the news.' : `News unavailable (HTTP ${r.status}).`);
  return r.json();
}

function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

const safeHref = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch (_) { return null; } };
const FIAT = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD', 'CNY', 'INR']);

/** What news about this instrument is tagged with: { codes: [...], label, text } (text = fallback search). */
export function relevanceFor(ins) {
  if (!ins) return null;
  const parts = String(ins.name || '').split('/').map(s => s.trim().toUpperCase()).filter(Boolean);
  const [base, quote] = parts.length === 2 ? parts : [String(ins.symbol || ins.display || '').toUpperCase(), ''];
  if (ins.type === 'FOREX' || (FIAT.has(base) || ['XAU', 'XAG'].includes(base)) && quote) {
    const codes = [...new Set([base + quote, base, quote].filter(c => /^[A-Z0-9]{2,10}$/.test(c)))];
    return { codes, label: `${base}/${quote}` };
  }
  if (ins.type === 'CRYPTO' || quote) return { codes: /^[A-Z0-9]{2,10}$/.test(base) ? [base] : [], label: `${base}/${quote}` };
  // Equities and others: no tag vocabulary, so search the headline text for the company or ticker.
  const word = String(ins.display || ins.symbol || '').toUpperCase();
  return { codes: [], label: word, text: word.length >= 2 ? word : null };
}

export default {
  id: 'news',
  title: 'News',
  area: 'right',
  icon: ICON,
  mount(el, app) {
    el.classList.add('news');
    let scope = 'chart', cursor = null, timer = null, visible = false, token = 0, debounce = null, rel = null, relKey = null;

    const tabs = h('div', { class: 'news-tabs', role: 'tablist' },
      ...[['chart', 'This chart'], ['all', 'All news']].map(([id, label]) => h('button', { class: 'news-tab', type: 'button', role: 'tab', 'data-scope': id, text: label })));
    const chip = h('div', { class: 'news-focus muted' });
    const search = h('input', { class: 'news-search', type: 'search', placeholder: 'Search headlines', 'aria-label': 'Search headlines', maxlength: '100' });
    const status = h('div', { class: 'news-status', hidden: '' });
    const list = h('div', { class: 'news-items' });
    const more = h('button', { class: 'btn news-more', type: 'button', text: 'Load more', hidden: '' });
    el.append(h('div', { class: 'news-head' }, tabs, chip, search), status, list, more);

    function card(a) {
      const href = safeHref(a.url);
      const img = safeHref(a.imageUrl);
      const tag = href ? 'a' : 'div';
      const body = h('div', { class: 'news-body' },
        h('div', { class: 'news-meta' },
          a.breaking ? h('span', { class: 'news-breaking', text: 'BREAKING' }) : null,
          h('span', { class: 'news-pub', text: a.publisher?.name || '' }),
          h('span', { class: 'news-dot', text: '·' }),
          h('span', { class: 'news-time', text: ago(a.publishedAt), title: new Date(a.publishedAt).toLocaleString() })),
        h('div', { class: 'news-title', text: a.title }),
        a.summary ? h('div', { class: 'news-summary', text: a.summary }) : null,
        (a.assets || []).length ? h('div', { class: 'news-chips' }, ...a.assets.slice(0, 4).map(s => h('span', { class: 'news-chip', text: s }))) : null);
      const thumb = img ? h('img', { class: 'news-thumb', src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null;
      thumb?.addEventListener('error', () => thumb.remove());
      return h(tag, { class: 'news-item', ...(href ? { href, target: '_blank', rel: 'noopener noreferrer' } : {}) }, body, thumb);
    }

    function updateHead() {
      for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.scope === scope));
      chip.textContent = scope === 'chart' ? (rel ? `Showing news for ${rel.label}` : 'Open a chart to filter news') : 'Latest from every source';
    }

    const emptyMessage = (term) => {
      status.replaceChildren();
      status.hidden = false;
      if (scope === 'chart' && rel && !term) {
        status.append(h('div', { text: `No recent stories tagged ${rel.label}.` }));
        const b = h('button', { class: 'btn', type: 'button', text: 'Show all news' });
        b.addEventListener('click', () => { scope = 'all'; load(false); });
        status.append(b);
      } else status.textContent = term ? 'No headlines match your search.' : 'No headlines yet. Sources are still being polled.';
    };

    async function load(append) {
      const my = ++token;
      const ins = app?.active?.()?.ins;
      if (ins && (ins.key !== relKey)) { relKey = ins.key; rel = relevanceFor(ins); }
      updateHead();
      const q = new URLSearchParams({ limit: '20' });
      if (append && cursor) q.set('cursor', cursor);
      const term = search.value.trim();
      if (term.length >= 2) q.set('q', term);
      else if (scope === 'chart' && rel) { if (rel.codes.length) q.set('assets', rel.codes.join(',')); else if (rel.text) q.set('q', rel.text); }
      try {
        const page = await getJson('/api/v1/news?' + q);
        if (my !== token) return;
        if (!append) list.replaceChildren();
        for (const a of page.articles) list.append(card(a));
        cursor = page.nextCursor;
        more.hidden = !cursor;
        if (list.children.length) status.hidden = true; else emptyMessage(term);
      } catch (e) {
        if (my !== token) return;
        status.hidden = false; status.textContent = e.message;
      }
    }

    tabs.addEventListener('click', (ev) => { const b = ev.target.closest('[data-scope]'); if (b && b.dataset.scope !== scope) { scope = b.dataset.scope; load(false); } });
    search.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => load(false), 350); });
    more.addEventListener('click', () => load(true));
    const offs = [app?.on?.('symbol', () => { if (visible) load(false); }), app?.on?.('active', () => { if (visible) load(false); })].filter(Boolean);
    return {
      show() { visible = true; load(false); clearInterval(timer); timer = setInterval(() => { if (visible && !search.value.trim() && !document.hidden) load(false); }, REFRESH_MS); },
      hide() { visible = false; clearInterval(timer); },
      destroy() { visible = false; clearInterval(timer); clearTimeout(debounce); offs.forEach(o => typeof o === 'function' && o()); el.replaceChildren(); },
    };
  },
};
