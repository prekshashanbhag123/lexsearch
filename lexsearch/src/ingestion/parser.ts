/**
 * parser.ts
 *
 * Parses raw documents (PDF, plain text) into clean text + metadata.
 * Handles edge cases: encrypted PDFs, empty files, encoding issues.
 */

import * as fs from 'fs';
import * as path from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfParse = require('pdf-parse') as (buffer: Buffer) => Promise<{ text: string; numpages: number; info: Record<string, unknown> }>;

export interface ParsedDocument {
  title: string;
  source: string;
  docType: 'pdf' | 'text';
  rawText: string;
  metadata: Record<string, unknown>;
}

/**
 * Normalise extracted text:
 * - Remove hyphenation artefacts from PDF line breaks
 * - Collapse excessive blank lines
 * - Strip non-printable characters
 */
function normaliseText(text: string): string {
  return text
    .replace(/(\w)-\n(\w)/g, '$1$2')     // dehyphenate
    .replace(/\n{3,}/g, '\n\n')           // max two blank lines
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, '') // strip non-printable
    .trim();
}

/**
 * Parse a PDF file using pdf-parse.
 * Returns cleaned text and basic metadata.
 */
async function parsePdf(filePath: string): Promise<ParsedDocument> {
  const buffer = fs.readFileSync(filePath);

  let parsed;
  try {
    parsed = await pdfParse(buffer);
  } catch (err) {
    throw new Error(`Failed to parse PDF "${filePath}": ${(err as Error).message}`);
  }

  if (!parsed.text || parsed.text.trim().length < 10) {
    throw new Error(`PDF "${filePath}" appears to be empty or scanned (no extractable text). Consider running OCR first.`);
  }

  const title = path.basename(filePath, '.pdf');

  return {
    title,
    source: filePath,
    docType: 'pdf',
    rawText: normaliseText(parsed.text),
    metadata: {
      pages: parsed.numpages,
      pdfInfo: parsed.info ?? {},
      fileName: path.basename(filePath),
    },
  };
}

/**
 * Parse a plain text file.
 */
function parseTextFile(filePath: string): ParsedDocument {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    throw new Error(`Failed to read file "${filePath}": ${(err as Error).message}`);
  }

  if (!content.trim()) {
    throw new Error(`File "${filePath}" is empty.`);
  }

  const title = path.basename(filePath, path.extname(filePath));

  return {
    title,
    source: filePath,
    docType: 'text',
    rawText: normaliseText(content),
    metadata: {
      fileName: path.basename(filePath),
      sizeBytes: fs.statSync(filePath).size,
    },
  };
}

/**
 * Auto-detect file type and parse accordingly.
 */
export async function parseDocument(filePath: string): Promise<ParsedDocument> {
  const ext = path.extname(filePath).toLowerCase();

  switch (ext) {
    case '.pdf':
      return parsePdf(filePath);
    case '.txt':
    case '.md':
      return parseTextFile(filePath);
    default:
      throw new Error(`Unsupported file type: "${ext}". Supported: .pdf, .txt, .md`);
  }
}

/**
 * Parse all supported documents in a directory.
 */
export async function parseDirectory(dirPath: string): Promise<ParsedDocument[]> {
  const supportedExtensions = new Set(['.pdf', '.txt', '.md']);
  const files = fs.readdirSync(dirPath).filter((f) =>
    supportedExtensions.has(path.extname(f).toLowerCase())
  );

  if (files.length === 0) {
    console.warn(`[Parser] No supported files found in "${dirPath}"`);
    return [];
  }

  const results: ParsedDocument[] = [];
  for (const file of files) {
    try {
      const doc = await parseDocument(path.join(dirPath, file));
      results.push(doc);
      console.log(`[Parser] ✓ Parsed "${file}" (${doc.rawText.length} chars)`);
    } catch (err) {
      console.error(`[Parser] ✗ Skipped "${file}": ${(err as Error).message}`);
    }
  }

  return results;
}
