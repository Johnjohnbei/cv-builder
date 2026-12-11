/**
 * Client-side PDF text extraction using pdf.js
 * Extracts raw text from PDF files without any API call.
 * Works for 95%+ of CVs (Word, Google Docs, LinkedIn exports).
 */
import * as pdfjsLib from 'pdfjs-dist';
import type { CVData } from '../shared/types';
import { profileFromTokens, type Token } from './linkedin-parser';

// Use the bundled worker
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url
).toString();

type PDFDocument = Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;

/** Opens a PDF, runs `read` on it, then frees the worker-side document (pdf.js 6 frees it through the loading task). */
async function withPDF<T>(data: Uint8Array, read: (pdf: PDFDocument) => Promise<T>): Promise<T> {
  const task = pdfjsLib.getDocument({ data });
  try {
    return await read(await task.promise);
  } finally {
    // Without it every import kept its PDF in memory
    await task.destroy();
  }
}

/**
 * Extract text content from a PDF file.
 * @param file - PDF File object from file input / drag-and-drop
 * @returns Full text content of the PDF, pages separated by newlines
 */
export async function extractTextFromPDF(file: File): Promise<string> {
  const pages = await withPDF(new Uint8Array(await file.arrayBuffer()), async (pdf) => {
    const out: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const content = await (await pdf.getPage(i)).getTextContent();
      out.push(content.items.flatMap((item) => ('str' in item ? [item.str] : [])).join(' '));
    }
    return out;
  });

  const fullText = pages.join('\n\n');

  // If we got very little text, the PDF is probably a scanned image
  if (fullText.trim().length < 50) {
    throw new Error('PDF_NO_TEXT');
  }

  // Return ALL text — no truncation.
  // LinkedIn PDFs can be 18+ pages but every experience matters.
  return fullText;
}

/** Raw PDF words in paint order, shared by imports and the final export check. */
export async function extractPDFItems(file: Blob): Promise<string[]> {
  return withPDF(new Uint8Array(await file.arrayBuffer()), async (pdf) => {
    const items: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const content = await (await pdf.getPage(n)).getTextContent();
      items.push(...content.items.flatMap(item => 'str' in item ? [item.str] : []));
    }
    return items;
  });
}

/** The text items of every page, with the font size and position the LinkedIn parser reads */
async function extractTokens(file: File): Promise<Token[]> {
  return withPDF(new Uint8Array(await file.arrayBuffer()), async (pdf) => {
    const tokens: Token[] = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const content = await (await pdf.getPage(p)).getTextContent();
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        tokens.push({
          text:     item.str.trim(),
          fontSize: Math.round(item.transform[0] * 100) / 100,
          x:        Math.round(item.transform[4]),
          y:        Math.round(item.transform[5]),
          page:     p,
        });
      }
    }
    return tokens;
  });
}

/**
 * A LinkedIn export read locally: instant, no API call. Null for any other PDF,
 * or when the parser fails, so the caller falls back to the AI extraction.
 */
export async function parseLinkedInPDF(file: File): Promise<CVData | null> {
  try {
    return profileFromTokens(await extractTokens(file));
  } catch (err) {
    console.warn('[Calibre] LinkedIn parser failed, falling back to AI:', err);
    return null;
  }
}
