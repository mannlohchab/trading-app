// Text of a PDF, page by page, with unpdf (pdf.js without a canvas). Scans have no text layer and
// come back empty; password-protected or broken files throw.
import { extractText, getDocumentProxy } from 'unpdf';

export async function pdfText(bytes: Uint8Array): Promise<{ text: string; pages: number }> {
  // pdf.js takes ownership of the buffer it is given; keep the caller's bytes intact.
  const doc = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  try {
    const { totalPages, text } = await extractText(doc, { mergePages: false });
    const pages = (text as string[]).map((page, i) => (page.trim() ? `[Page ${i + 1}]\n${page.trim()}` : ''));
    return { text: pages.filter(Boolean).join('\n\n'), pages: totalPages };
  } finally {
    await doc.cleanup().catch(() => undefined);
  }
}
