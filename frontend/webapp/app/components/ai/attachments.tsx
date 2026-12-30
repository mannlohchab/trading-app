// Files in the AI chat: the ones waiting in the message box (picked, pasted or dropped, uploaded at
// once), and the ones shown on a sent question.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { aiErrorMessage, ATTACHMENT_ACCEPT, ATTACHMENTS_PER_MESSAGE, attachmentUrl, uploadAttachment, type AttachmentRef } from "../../lib/api/ai";

/** A file in the message box. */
export type DraftFile = {
  key: string;
  name: string;
  picture: boolean;
  /** Object URL of the picture, for the thumbnail. */
  preview?: string;
  status: "uploading" | "ready" | "error";
  ref?: AttachmentRef;
  error?: string;
};

const PICTURE = /^image\//;

/** The files waiting to go with the next message. Each uploads as soon as it is added. */
export function useDraftFiles() {
  const [files, setFiles] = useState<DraftFile[]>([]);
  const filesRef = useRef(files);
  filesRef.current = files;
  const aborts = useRef(new Map<string, AbortController>());

  const patch = (key: string, change: Partial<DraftFile>) => setFiles((list) => list.map((f) => (f.key === key ? { ...f, ...change } : f)));

  const add = useCallback((incoming: File[]) => {
    const room = ATTACHMENTS_PER_MESSAGE - filesRef.current.length;
    const taken = incoming.slice(0, Math.max(0, room));
    const added: DraftFile[] = taken.map((file, i) => ({
      key: `${Date.now()}-${i}-${file.name}`,
      name: file.name || (PICTURE.test(file.type) ? "Pasted picture" : "File"),
      picture: PICTURE.test(file.type),
      ...(PICTURE.test(file.type) ? { preview: URL.createObjectURL(file) } : {}),
      status: "uploading" as const,
    }));
    if (incoming.length > taken.length) {
      added.push({ key: `limit-${Date.now()}`, name: `Only ${ATTACHMENTS_PER_MESSAGE} files per message`, picture: false, status: "error", error: "Send these first, then add more." });
    }
    setFiles((list) => [...list, ...added]);
    taken.forEach((file, i) => {
      const key = added[i]!.key;
      const abort = new AbortController();
      aborts.current.set(key, abort);
      uploadAttachment(file, abort.signal).then(
        (ref) => patch(key, { status: "ready", ref, name: ref.fileName }),
        (error) => {
          if (!abort.signal.aborted) patch(key, { status: "error", error: aiErrorMessage(error) });
        },
      ).finally(() => aborts.current.delete(key));
    });
  }, []);

  const remove = useCallback((key: string) => {
    aborts.current.get(key)?.abort();
    setFiles((list) => {
      const gone = list.find((f) => f.key === key);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return list.filter((f) => f.key !== key);
    });
  }, []);

  /** Empties the box after sending; the thumbnails' object URLs are freed. */
  const clear = useCallback(() => {
    for (const f of filesRef.current) if (f.preview) URL.revokeObjectURL(f.preview);
    setFiles([]);
  }, []);

  useEffect(() => () => {
    for (const a of aborts.current.values()) a.abort();
    for (const f of filesRef.current) if (f.preview) URL.revokeObjectURL(f.preview);
  }, []);

  const ready = files.filter((f) => f.status === "ready" && f.ref).map((f) => f.ref!);
  const uploading = files.some((f) => f.status === "uploading");
  return { files, ready, uploading, add, remove, clear };
}

/**
 * Pictures among pasted data (a screenshot copied to the clipboard). A paste that has text too
 * (cells from Excel, a paragraph from Word, which also carry a picture of themselves) stays text.
 */
export function pastedFiles(data: DataTransfer | null): File[] {
  if (!data || data.getData("text/plain").trim()) return [];
  return [...data.files].filter((f) => PICTURE.test(f.type) || f.type === "application/pdf");
}

function DocIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8L14 3.5Z" />
      <path d="M14 3.5V8h4.5M9 13h6M9 16.5h4" />
    </svg>
  );
}

export function PaperclipIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m20 11.5-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15 6.9" />
    </svg>
  );
}

/** The paperclip: picks pictures, PDFs and text files. */
export function AttachButton({ onFiles, disabled, className, icon }: { onFiles: (files: File[]) => void; disabled?: boolean; className: string; icon?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        title="Attach pictures, PDFs or text files"
        aria-label="Attach files"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className={`${className} text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text disabled:opacity-40`}
      >
        {icon ?? <PaperclipIcon />}
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept={ATTACHMENT_ACCEPT}
        hidden
        onChange={(e) => {
          const picked = [...(e.target.files ?? [])];
          e.target.value = "";
          if (picked.length) onFiles(picked);
        }}
      />
    </>
  );
}

/** The files in the message box, each with a way to take it out. */
export function DraftChips({ files, onRemove }: { files: DraftFile[]; onRemove: (key: string) => void }) {
  if (!files.length) return null;
  return (
    <ul className="mb-1.5 flex flex-wrap gap-1.5 px-0.5" aria-label="Files to send">
      {files.map((f) => (
        <li
          key={f.key}
          title={f.error ?? f.name}
          className={`group/chip relative flex h-12 max-w-[220px] items-center gap-2 rounded-xl bg-fg/[0.05] pr-7 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.04)] ${f.picture ? "pl-1" : "pl-2.5"} ${
            f.status === "error" ? "shadow-[inset_0_0_0_1px_rgba(239,68,68,0.45)]" : ""
          }`}
        >
          {f.picture && f.preview ? (
            <img src={f.preview} alt="" className={`size-10 shrink-0 rounded-lg object-cover ${f.status === "uploading" ? "opacity-50" : ""}`} />
          ) : (
            <DocIcon className="size-5 shrink-0 text-ex-text-2" />
          )}
          <span className="min-w-0">
            <span className="block truncate text-label text-ex-text">{f.name}</span>
            <span className={`block truncate text-micro ${f.status === "error" ? "text-ex-down" : "text-ex-muted"}`}>
              {f.status === "uploading" ? "Uploading…" : f.status === "error" ? f.error : f.picture ? "Picture" : "Document"}
            </span>
          </span>
          {f.status === "uploading" && (
            <span aria-hidden className="absolute left-1 top-1 grid size-10 place-items-center">
              <span className="size-4 animate-spin rounded-full border-2 border-ex-text-2 border-t-transparent" />
            </span>
          )}
          <button
            type="button"
            aria-label={`Remove ${f.name}`}
            onClick={() => onRemove(f.key)}
            className="absolute right-1 top-1 grid size-5 place-items-center rounded-full text-ex-muted hover:bg-fg/[0.1] hover:text-ex-text"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Files on a sent question: picture thumbnails that open full size, and document chips. */
export function SentAttachments({ files }: { files: AttachmentRef[] }) {
  const pictures = files.filter((f) => f.kind === "image");
  const documents = files.filter((f) => f.kind === "document");
  return (
    <div className="flex max-w-[85%] flex-col items-end gap-1.5">
      {pictures.length > 0 && (
        <div className="flex flex-wrap justify-end gap-1.5">
          {pictures.map((f) => (
            <a key={f.id} href={attachmentUrl(f.id)} target="_blank" rel="noreferrer" title={f.fileName} className="press block overflow-hidden rounded-2xl shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
              <img src={attachmentUrl(f.id)} alt={f.fileName} loading="lazy" className={`${pictures.length === 1 ? "max-h-56 max-w-[280px]" : "size-24"} object-cover`} />
            </a>
          ))}
        </div>
      )}
      {documents.map((f) => (
        <a
          key={f.id}
          href={attachmentUrl(f.id)}
          target="_blank"
          rel="noreferrer"
          title={`Open ${f.fileName}`}
          className="press flex max-w-full items-center gap-2 rounded-xl bg-fg/[0.05] px-3 py-2 text-label text-ex-text shadow-[inset_0_0_0_1px_rgba(255,255,255,0.04)] hover:bg-fg/[0.08]"
        >
          <DocIcon className="size-4 shrink-0 text-ex-text-2" />
          <span className="truncate">{f.fileName}</span>
          {f.contentType === "application/pdf" && f.pages ? <span className="shrink-0 text-micro text-ex-muted">{f.pages} p.</span> : null}
        </a>
      ))}
    </div>
  );
}
