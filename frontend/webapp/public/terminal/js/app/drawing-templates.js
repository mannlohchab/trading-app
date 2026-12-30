// Saved drawing templates, under /api/docs/drawing_template: one drawing's look (colour, width, line, fib levels, ...)
// for its tool.
import { toast, menu, promptText, confirm } from './ui.js';
import { get, post, put, del } from './api.js';
import { TOOLS } from '../drawings/tools.js';
import { DEFAULT_STYLE, lookOf } from '../drawings/manager.js';

const API = '/api/docs/drawing_template';

// Explicit templates include words and timeframe visibility. Automatic style inheritance stays visual only.
export function templateData(d) {
  return { type: 'style', tool: d.tool, style: { ...lookOf(d.style, true), text: d.style.text ?? '' }, vis: structuredClone(d.vis ?? {}) };
}

export function withLook(style, look) {
  return { ...DEFAULT_STYLE, ...style, ...lookOf(look, false), text: look?.text ?? style.text ?? '' };
}

export function applyTemplate(d, { name, data }) {
  d.style = withLook(d.style, data.style);
  // Older templates saved only the look. An explicit empty label still clears the text.
  if (data.style?.text == null && TOOLS[d.tool]?.label && name) d.style.text = name;
  if (data.vis != null) d.vis = structuredClone(data.vis);
}

const run = f => (...a) => f(...a).catch(e => toast(e.message, 'error'));

export async function listTemplates() {
  const rows = await get(API + '?include=data');
  const named = rows.filter(t => t.data).sort((a, b) => a.name.localeCompare(b.name));
  return { styles: named.filter(t => t.data.type === 'style' && TOOLS[t.data.tool]) };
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
  const data = templateData(d), { styles } = await listTemplates(), T = TOOLS[d.tool];
  await save(`${T.name} template`, `My ${T.name.toLowerCase()}`, styles.filter(t => t.data.tool === d.tool), data);
});

export const removeTemplate = run(async t => {
  if (!await confirm('Delete template', `Delete the template “${t.name}”?`, true)) return;
  await del(`${API}/${t.id}`); toast('Template deleted', 'ok');
});

/** Restyles the selected drawing of that tool; with none selected, picks the tool up with the look. */
function applyStyle(app, cell, t, target) {
  const dm = cell.drawings, d = dm.selected(), { tool, style } = t.data;
  if (target && (d?.id !== target.id || d.tool !== tool)) return toast('Select the drawing again', 'warn');
  dm.remember(tool, style ?? {}, true);
  if (d?.tool !== tool) { dm.deselect(); dm.setTool(tool); return toast(`Draw your ${TOOLS[tool].name.toLowerCase()} now: it uses “${t.name}”`, 'ok'); }
  applyTemplate(d, t); dm.store.update(d, 'style'); dm.emit('commit');
  app.drawBar(cell, d);
}

const styleItem = (app, cell, t, d) => ({ label: t.name, action: () => applyStyle(app, cell, t, d), onDel: () => removeTemplate(t) });
/** The top bar's Templates menu. Styles are those of one tool: the one picked up to draw
 *  with, else the selected drawing's. */
export function templateMenuItems(app, cell, { styles }) {
  const dm = cell.drawings, sel = dm.selected(), tool = TOOLS[dm.tool] ? dm.tool : sel?.tool;
  const d = sel && sel.tool === tool ? sel : null, mine = styles.filter(t => t.data.tool === tool);
  return [
    { head: tool ? `${TOOLS[tool].name} templates` : 'Drawing styles' },
    ...(tool ? mine.map(t => styleItem(app, cell, t, d)) : [{ label: 'Select a drawing or tool to see its templates', disabled: true }]),
    ...(tool ? [{ label: 'Save as template…', icon: 'plus', disabled: !d, title: d ? '' : `Select a ${TOOLS[tool].name.toLowerCase()} on the chart first`, action: () => saveStyle(d) }] : []),
  ];
}

/** The Template button of the floating drawing toolbar. */
export const toolbarMenu = run(async (app, cell, d, anchor) => {
  const { styles } = await listTemplates(), mine = styles.filter(t => t.data.tool === d.tool);
  menu(anchor, [
    { head: `${TOOLS[d.tool].name} templates` },
    ...mine.map(t => styleItem(app, cell, t, d)),
    { label: 'Save as template…', icon: 'plus', action: () => saveStyle(d) },
  ]);
});
