import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Assistant text. No raw HTML; links open in a new tab; code blocks are hidden (the assistant explains in words). */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md text-control text-ex-text">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
          table: ({ node: _n, ...props }) => (
            <div className="table-wrap">
              <table {...props} />
            </div>
          ),
          pre: () => null,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
