// News panel: headlines from the backend news module (/api/v1/news), which aggregates publisher feeds,
// CryptoPanic, Alpha Vantage and Marketaux and serves them from its own database.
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
  if (s < 60) return 'now';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}

const safeHref = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch (_) { return null; } };

export default {
  id: 'news',
  title: 'News',
  area: 'right',
  icon: ICON,
  mount(el) {
    el.classList.add('news');
    const search = h('input', { class: 'news-search', type: 'search', placeholder: 'Search headlines', 'aria-label': 'Search headlines', maxlength: '100' });
    const status = h('div', { class: 'muted news-status', hidden: '' });
    const list = h('div', { class: 'news-items' });
    const more = h('button', { class: 'btn news-more', type: 'button', text: 'Load more', hidden: '' });
    el.append(search, status, list, more);

    let cursor = null, timer = null, visible = false, token = 0, debounce = null;

    function card(a) {
      const href = safeHref(a.url);
      const meta = h('div', { class: 'news-meta muted' },
        h('span', { text: a.publisher?.name || '' }), h('span', { text: ago(a.publishedAt) }),
        ...(a.assets || []).slice(0, 3).map(s => h('span', { class: 'news-chip', text: s })));
      if (a.breaking) meta.prepend(h('span', { class: 'news-breaking', text: 'BREAKING' }));
      const head = h(href ? 'a' : 'div', { class: 'news-title', text: a.title, ...(href ? { href, target: '_blank', rel: 'noopener noreferrer' } : {}) });
      return h('article', { class: 'news-item' }, head, meta, a.summary ? h('div', { class: 'news-summary muted', text: a.summary }) : null);
    }

    async function load(append) {
      const my = ++token;
      const q = new URLSearchParams({ limit: '20' });
      if (append && cursor) q.set('cursor', cursor);
      const term = search.value.trim();
      if (term.length >= 2) q.set('q', term);
      try {
        const page = await getJson('/api/v1/news?' + q);
        if (my !== token) return;
        if (!append) list.replaceChildren();
        for (const a of page.articles) list.append(card(a));
        cursor = page.nextCursor;
        more.hidden = !cursor;
        status.hidden = list.children.length > 0;
        if (!list.children.length) status.textContent = term ? 'No headlines match your search.' : 'No headlines yet. Sources are still being polled.';
      } catch (e) {
        if (my !== token) return;
        status.hidden = false; status.textContent = e.message;
      }
    }

    search.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => load(false), 350); });
    more.addEventListener('click', () => load(true));
    return {
      show() { visible = true; load(false); clearInterval(timer); timer = setInterval(() => { if (visible && !search.value.trim() && !document.hidden) load(false); }, REFRESH_MS); },
      hide() { visible = false; clearInterval(timer); },
      destroy() { visible = false; clearInterval(timer); clearTimeout(debounce); el.replaceChildren(); },
    };
  },
};
