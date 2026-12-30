// Saved drawing templates, two kinds, both under /api/docs/drawing_template:
//   style: one drawing's look (colour, width, line, fib levels, ...) for its tool
//   set:   the drawings of a chart, with their price and time positions
import { toast, menu, promptText, confirm } from './ui.js';
import { get, post, put, del } from './api.js';
import { TOOLS } from '../drawings/tools.js';
import { DEFAULT_STYLE, lookOf } from '../drawings/manager.js';
import { uid } from '../core/util.js';

const API = '/api/docs/drawing_template';

/** `style` under a saved look: the drawing keeps its own words and position size. */
export function withLook(style, look) {
  const own = Object.fromEntries(Object.entries(style).filter(([k]) => !(k in lookOf(style))));
  return JSON.parse(JSON.stringify({ ...DEFAULT_STYLE, ...look, ...own }));
}

/** A saved set as new drawings on `symbol`. */
export function copiesOf(drawings, symbol) {
  return drawings.map(d => { const c = JSON.parse(JSON.stringify(d)); c.id = uid('d'); c.symbol = symbol; c.created = Date.now(); delete c._fresh; return c; });
}

const run = f => (...a) => f(...a).catch(e => toast(e.message, 'error'));

export async function listTemplates() {
  const rows = await get(API + '?include=data');
  const named = rows.filter(t => t.data).sort((a, b) => a.name.localeCompare(b.name));
  return { styles: named.filter(t => t.data.type === 'style' && TOOLS[t.data.tool]), sets: named.filter(t => t.data.type === 'set') };
}

/** Asks for a name and saves `data`; a template of the same name in `list` is replaced once confirmed. */
async function save(title, suggested, list, data) {
  const name = (await promptText(title, 'Name', suggested))?.trim(); if (!name) return;
  const same = list.find(t => t.name === name);
  if (same && !await confirm('Replace template', `You already have a template named “${name}”. Replace it?`)) return;
  await (same ? put(`${API}/${same.id}`, { name, data }) : post(API, { name, data }));
  toast('Template saved', 'ok');
}

export const saveStyle = run(async d => {
  const { styles } = await listTemplates(), T = TOOLS[d.tool];
  await save(`${T.name} template`, `My ${T.name.toLowerCase()}`, styles.filter(t => t.data.tool === d.tool), { type: 'style', tool: d.tool, style: lookOf(d.style, true) });
});

export const saveSet = run(async cell => {
  const dm = cell.drawings, drawings = JSON.parse(JSON.stringify(dm.items));
  if (!drawings.length) return toast('Draw something on the chart first', 'warn');
  const { sets } = await listTemplates();
  await save('Drawings template', `${cell.ins.display} drawings`, sets, { type: 'set', symbol: dm.key, display: cell.ins.display, drawings });
});

export const removeTemplate = run(async t => {
  if (!await confirm('Delete template', `Delete the template “${t.name}”?`, true)) return;
  await del(`${API}/${t.id}`); toast('Template deleted', 'ok');
});

/** Restyles the selected drawing of that tool; with none selected, picks the tool up with the look. */
function applyStyle(app, cell, t) {
  const dm = cell.drawings, d = dm.selected(), { tool, style } = t.data;
  dm.remember(tool, style, true);
  if (d?.tool !== tool) { dm.deselect(); dm.setTool(tool); return toast(`Draw your ${TOOLS[tool].name.toLowerCase()} now: it uses “${t.name}”`, 'ok'); }
  d.style = withLook(d.style, style); dm.store.update(d, 'style'); dm.emit('commit');
  app.drawBar(cell, d);
}

/** Puts a saved set back on the chart, beside what is already drawn (one undo step). */
async function applySet(app, cell, t) {
  const dm = cell.drawings, { symbol, display, drawings } = t.data;
  if (symbol !== dm.key && !await confirm('Different symbol', `“${t.name}” was saved on ${display}. Its drawings go to the same prices and times on ${cell.ins.display}. Apply it?`)) return;
  app.history(cell);
  for (const d of copiesOf(drawings, dm.key)) dm.store.add(d);
  dm.emit('commit'); toast(`${t.name} applied`, 'ok');
}

const styleItem = (app, cell, t) => ({ label: t.name, action: () => applyStyle(app, cell, t), onDel: () => removeTemplate(t) });
const setItem = (app, cell, t) => ({ label: `${t.name} (${t.data.display}, ${t.data.drawings.length})`, action: () => run(applySet)(app, cell, t), onDel: () => removeTemplate(t) });
const saveSetItem = cell => ({ label: 'Save all drawings on this chart…', icon: 'plus', disabled: !cell.drawings.items.length, title: cell.drawings.items.length ? '' : 'Draw something on the chart first', action: () => saveSet(cell) });

/** The drawing sections of the top bar's Templates menu. Styles are those of one tool: the one picked up to draw
 *  with, else the selected drawing's. */
export function templateMenuItems(app, cell, { styles, sets }) {
  const dm = cell.drawings, sel = dm.selected(), tool = TOOLS[dm.tool] ? dm.tool : sel?.tool;
  const d = sel && sel.tool === tool ? sel : null, mine = styles.filter(t => t.data.tool === tool);
  return [
    { head: tool ? `${TOOLS[tool].name} templates` : 'Drawing styles' },
    ...(tool ? mine.map(t => styleItem(app, cell, t)) : [{ label: 'Select a drawing or tool to see its templates', disabled: true }]),
    ...(tool ? [{ label: 'Save as template…', icon: 'plus', disabled: !d, title: d ? '' : `Select a ${TOOLS[tool].name.toLowerCase()} on the chart first`, action: () => saveStyle(d) }] : []),
    { sep: 1 }, { head: 'Drawing sets' },
    ...sets.map(t => setItem(app, cell, t)),
    saveSetItem(cell),
  ];
}

/** The Template button of the floating drawing toolbar. */
export const toolbarMenu = run(async (app, cell, d, anchor) => {
  const { styles } = await listTemplates(), mine = styles.filter(t => t.data.tool === d.tool);
  menu(anchor, [
    { head: `${TOOLS[d.tool].name} templates` },
    ...mine.map(t => styleItem(app, cell, t)),
    { label: 'Save as template…', icon: 'plus', action: () => saveStyle(d) },
  ]);
});
