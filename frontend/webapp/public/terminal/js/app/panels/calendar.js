// Economic calendar panel: scheduled releases from the backend (/api/v1/calendar) and company earnings
// dates (/api/v1/calendar/earnings, Alpha Vantage). Times are shown in IST. Nothing is invented: when a
// feed is unavailable the panel says so.

const ICON = '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3.5" width="13" height="12" rx="1"/><path d="M2.5 7h13M6 2v3M12 2v3"/></svg>';
const IMPACT = { 3: 'high', 2: 'medium', 1: 'low' };
const REFRESH_MS = 5 * 60_000;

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
  if (!r.ok) throw new Error(r.status === 401 ? 'Sign in to see the calendar.' : r.status === 503 ? 'This calendar is temporarily unavailable.' : `Calendar unavailable (HTTP ${r.status}).`);
  return r.json();
}

const IST = 19800000;
const istDay = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
const fmtDay = (day) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const istTime = (iso) => new Date(Date.parse(iso) + IST).toISOString().slice(11, 16);

function group(rows, dayOf) {
  const m = new Map();
  for (const r of rows) { const d = dayOf(r) || 'Undated'; if (!m.has(d)) m.set(d, []); m.get(d).push(r); }
  return [...m.entries()];
}

export default {
  id: 'calendar',
  title: 'Calendar',
  area: 'right',
  icon: ICON,
  mount(el) {
    el.classList.add('calendar');
    let tab = 'economic', market = 'forex', impact = 0, visible = false, timer = null, token = 0;
    const tabs = h('div', { class: 'calendar-tabs' },
      ...[['economic', 'Economic'], ['earnings', 'Earnings'], ['news', 'News']].map(([id, label]) => h('button', { class: 'btn calendar-tab', type: 'button', 'data-tab': id, text: label })));
    const filter = h('select', { class: 'calendar-impact', 'aria-label': 'Minimum impact' },
      h('option', { value: '0', text: 'All impact' }), h('option', { value: '2', text: 'Medium + high' }), h('option', { value: '3', text: 'High only' }));
    const symbol = h('input', { class: 'calendar-symbol', type: 'search', placeholder: 'Symbol, e.g. AAPL', 'aria-label': 'Earnings symbol', maxlength: '20', hidden: '' });
    const marketSel = h('select', { class: 'calendar-impact', 'aria-label': 'Market', hidden: '' },
      h('option', { value: 'forex', text: 'Forex' }), h('option', { value: 'indian', text: 'Indian' }), h('option', { value: 'crypto', text: 'Crypto' }));
    const status = h('div', { class: 'muted calendar-status', hidden: '' });
    const body = h('div', { class: 'calendar-body' });
    el.append(h('div', { class: 'calendar-bar' }, tabs, filter, symbol, marketSel), status, body);

    const say = (t) => { status.hidden = !t; status.textContent = t || ''; };

    function renderEconomic(feed) {
      body.replaceChildren();
      const rows = feed.items.filter(e => (e.importance || 0) >= impact);
      const today = istDay(Date.now());
      for (const [day, items] of group(rows, e => (e.date ? istDay(Date.parse(e.date)) : e.day))) {
        body.append(h('div', { class: 'calendar-day' + (day === today ? ' today' : ''), text: day === 'Undated' ? day : fmtDay(day) + (day === today ? ' · Today' : '') }));
        for (const e of items) {
          const imp = IMPACT[e.importance] || 'none';
          const nums = [['Act', e.actual], ['Fcst', e.forecast], ['Prev', e.previous]].filter(([, v]) => v != null);
          body.append(h('div', { class: 'calendar-ev' + (e.status === 'holiday' ? ' holiday' : '') },
            h('span', { class: 'calendar-dot imp-' + imp, title: imp + ' impact' }),
            h('span', { class: 'calendar-time muted', text: e.date ? istTime(e.date) : 'All day' }),
            h('span', { class: 'calendar-cur', text: e.currency || e.country }),
            h('span', { class: 'calendar-name', text: e.event }),
            nums.length ? h('span', { class: 'calendar-nums muted', text: nums.map(([k, v]) => `${k} ${v}`).join(' · ') }) : null));
        }
      }
      if (!rows.length) say('No events for this filter this week.'); else say('');
      body.append(h('div', { class: 'muted calendar-note', text: `${feed.source}. Times in IST and may change.${feed.stale ? ' Showing the last saved copy.' : ''}` }));
    }

    function renderEarnings(feed) {
      body.replaceChildren();
      const today = istDay(Date.now());
      const rows = feed.items.filter(e => e.reportDate >= today).slice(0, 300);
      for (const [day, items] of group(rows, e => e.reportDate)) {
        body.append(h('div', { class: 'calendar-day' + (day === today ? ' today' : ''), text: fmtDay(day) + (day === today ? ' · Today' : '') }));
        for (const e of items) {
          body.append(h('div', { class: 'calendar-ev' },
            h('span', { class: 'calendar-cur', text: e.symbol }),
            h('span', { class: 'calendar-name', text: e.name || '' }),
            e.epsEstimate != null ? h('span', { class: 'calendar-nums muted', text: `EPS est ${e.epsEstimate}${e.currency ? ' ' + e.currency : ''}` }) : null));
        }
      }
      say(rows.length ? '' : 'No upcoming earnings match.');
      body.append(h('div', { class: 'muted calendar-note', text: `${feed.source}. Report dates are company-announced and may change.${feed.stale ? ' Showing the last saved copy.' : ''}` }));
    }

    function renderNews(n) {
      body.replaceChildren();
      const list = n.groups[market] || [];
      body.append(h('div', { class: 'calendar-day today', text: `Today's news · ${n.counts.forex} forex · ${n.counts.indian} Indian · ${n.counts.crypto} crypto` }));
      for (const a of list) {
        let href = null; try { const u = new URL(a.url); if (u.protocol === 'https:' || u.protocol === 'http:') href = u.href; } catch (_) { /* */ }
        body.append(h(href ? 'a' : 'div', { class: 'calendar-ev calendar-news', ...(href ? { href, target: '_blank', rel: 'noopener noreferrer' } : {}) },
          h('span', { class: 'calendar-time muted', text: istTime(a.publishedAt) }),
          h('span', { class: 'calendar-name', text: a.title }),
          h('span', { class: 'calendar-nums muted', text: a.publisher?.name || '' })));
      }
      say(list.length ? '' : 'No news in this market today.');
    }

    async function load() {
      const my = ++token;
      for (const b of tabs.children) b.classList.toggle('active', b.dataset.tab === tab);
      filter.hidden = tab !== 'economic'; symbol.hidden = tab !== 'earnings'; marketSel.hidden = tab !== 'news';
      try {
        if (tab === 'economic') { const f = await getJson('/api/v1/calendar'); if (my === token) renderEconomic(f); }
        else if (tab === 'news') { const n = await getJson('/api/v1/news/day?date=' + istDay(Date.now())); if (my === token) renderNews(n); }
        else {
          const q = new URLSearchParams(); const s = symbol.value.trim(); if (s) q.set('symbol', s);
          const f = await getJson('/api/v1/calendar/earnings' + (q.size ? '?' + q : '')); if (my === token) renderEarnings(f);
        }
      } catch (e) { if (my === token) { body.replaceChildren(); say(e.message); } }
    }

    tabs.addEventListener('click', (ev) => { const b = ev.target.closest('[data-tab]'); if (b && b.dataset.tab !== tab) { tab = b.dataset.tab; load(); } });
    marketSel.addEventListener('change', () => { market = marketSel.value; load(); });
    filter.addEventListener('change', () => { impact = Number(filter.value); load(); });
    let deb = null;
    symbol.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(load, 400); });
    return {
      show() { visible = true; load(); clearInterval(timer); timer = setInterval(() => { if (visible && !document.hidden) load(); }, REFRESH_MS); },
      hide() { visible = false; clearInterval(timer); },
      destroy() { visible = false; clearInterval(timer); clearTimeout(deb); el.replaceChildren(); },
    };
  },
};
