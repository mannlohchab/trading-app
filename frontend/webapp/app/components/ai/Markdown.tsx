// A small Markdown renderer for assistant replies: headings, paragraphs, lists, tables, code,
// bold/italic, inline code and links. It builds React elements (never HTML strings), so model text
// cannot inject markup.
import { Fragment, type ReactNode } from "react";

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\[[^\]]+\]\((?:https?:\/\/)[^)\s]+\)|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (!part) return null;
    if ((part.startsWith("**") && part.endsWith("**")) || (part.startsWith("__") && part.endsWith("__")))
      return <strong key={i} className="font-semibold text-ex-text">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`"))
      return <code key={i} className="rounded bg-ex-panel-2 px-1 py-px font-mono text-[0.92em]">{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (link)
      return (
        <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer" className="text-ex-accent-soft underline-offset-2 hover:underline">
          {link[1]}
        </a>
      );
    if ((part.startsWith("*") && part.endsWith("*")) || (part.startsWith("_") && part.endsWith("_")))
      return <em key={i}>{part.slice(1, -1)}</em>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const isTableRule = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.trimStart().startsWith("```")) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith("```"); i++) code.push(lines[i]!);
      i++;
      out.push(
        <pre key={out.length} className="overflow-x-auto rounded-md bg-ex-panel-2 p-2.5 font-mono text-label">
          {code.join("\n")}
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      out.push(
        <p key={out.length} className={`font-semibold text-ex-text ${heading[1]!.length <= 2 ? "text-control" : ""}`}>
          {inline(heading[2]!)}
        </p>,
      );
      i++;
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && isTableRule(lines[i + 1]!)) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) rows.push(cells(lines[i]!));
      out.push(
        <div key={out.length} className="overflow-x-auto rounded-md border border-ex-border">
          <table className="w-full text-label">
            <thead className="bg-ex-panel-2 text-ex-muted">
              <tr>{head.map((h, k) => <th key={k} className="px-2 py-1.5 text-left font-medium">{inline(h)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, k) => (
                <tr key={k} className="border-t border-ex-border">
                  {r.map((c, j) => <td key={j} className="px-2 py-1.5 font-mono">{inline(c)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const bullet = /^\s*[-*•]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const pattern = ordered ? numbered : bullet;
      const items: string[] = [];
      for (; i < lines.length && pattern.test(lines[i]!); i++) items.push(lines[i]!.replace(pattern, ""));
      const List = ordered ? "ol" : "ul";
      out.push(
        <List key={out.length} className={`space-y-1 pl-5 ${ordered ? "list-decimal" : "list-disc"} marker:text-ex-muted`}>
          {items.map((item, k) => <li key={k}>{inline(item)}</li>)}
        </List>,
      );
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i]!.trim() && !/^(#{1,4}\s|```|\s*[-*•]\s|\s*\d+[.)]\s)/.test(lines[i]!); i++)
      para.push(lines[i]!.trim());
    if (!para.length) {
      // A line the loop above can't start on (shouldn't happen); show it as-is.
      para.push(line.trim());
      i++;
    }
    out.push(<p key={out.length}>{inline(para.join(" "))}</p>);
  }
  return <div className="space-y-2.5 leading-relaxed">{out}</div>;
}
