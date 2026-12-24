// Reads a tool result back the way the model was given it: JSON, with repeated rows as tables
// (src/modules/ai/context/encode). Cells that look like numbers or booleans come back as such.

const HEADER = /^table "(.*)": (\d+) rows of (.*)$/;

const value = (cell: string): unknown => {
  if (cell.startsWith('"')) return JSON.parse(cell);
  if (cell === 'true' || cell === 'false') return cell === 'true';
  return /^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(cell) ? Number(cell) : cell;
};

/** Splits one row at its commas, leaving quoted text whole. */
const cells = (line: string): string[] => line.match(/("(?:\\.|[^"\\])*"|[^,]*)(,|$)/g)!.map(c => c.replace(/,$/, ''));

export function readToolResult(content: string): any {
  const lines = content.split('\n');
  if (!lines.some(line => HEADER.test(line))) return JSON.parse(content);
  let result: any = HEADER.test(lines[0]!) ? undefined : JSON.parse(lines.shift()!);
  while (lines.length) {
    const header = HEADER.exec(lines.shift()!);
    if (!header) continue;
    const [, path, count, names] = header;
    const columns = names!.split(',');
    const rows = lines.splice(0, Number(count)).map(line => {
      const found = cells(line);
      return Object.fromEntries(columns.flatMap((column, i) => (found[i] ? [[column, value(found[i]!)]] : [])));
    });
    if (!path) { result = rows; continue; }
    const keys = path.split('.');
    let at = result;
    for (const key of keys.slice(0, -1)) at = at[key];
    at[keys.at(-1)!] = rows;
  }
  return result;
}
