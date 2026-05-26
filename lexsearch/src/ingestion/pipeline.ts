/**
 * pipeline.ts
 *
 * Orchestrates the full ingestion pipeline:
 * Parse → Chunk → Embed → Store
 *
 * Designed for reliability on messy real-world documents:
 * - Idempotent: re-ingesting the same file replaces existing data
 * - Transactional: if embedding fails, nothing is partially stored
 * - Observable: logs progress at each stage
 */

import db from '../db';
import { parseDocument, ParsedDocument } from './parser';
import { chunkText, Chunk } from './chunker';
import { embedBatch, getEmbeddingStats } from '../embeddings/embeddings';
import * as dotenv from 'dotenv';

dotenv.config();

export interface IngestResult {
  documentId: number;
  title: string;
  chunksCreated: number;
  tokensUsed: number;
  durationMs: number;
}

/**
 * Ingest a single file: parse → chunk → embed → store.
 */
export async function ingestFile(filePath: string): Promise<IngestResult> {
  const start = Date.now();
  console.log(`\n[Pipeline] Starting ingestion: ${filePath}`);

  // 1. Parse
  console.log('[Pipeline] Step 1/4: Parsing document...');
  const parsed = await parseDocument(filePath);
  console.log(`[Pipeline] Parsed "${parsed.title}" (${parsed.rawText.length} chars)`);

  return ingestParsed(parsed, start);
}

/**
 * Ingest from an already-parsed document (useful for testing / bulk imports).
 */
export async function ingestParsed(
  parsed: ParsedDocument,
  startTime = Date.now()
): Promise<IngestResult> {
  const chunkSize = parseInt(process.env.CHUNK_SIZE ?? '512', 10);
  const overlap = parseInt(process.env.CHUNK_OVERLAP ?? '64', 10);

  // 2. Chunk
  console.log('[Pipeline] Step 2/4: Chunking text...');
  const chunks = chunkText(parsed.rawText, { chunkSize, overlap }, {
    source: parsed.source,
    docType: parsed.docType,
  });
  console.log(`[Pipeline] Created ${chunks.length} chunks`);

  if (chunks.length === 0) {
    throw new Error(`Document "${parsed.title}" produced no chunks. It may be too short or empty.`);
  }

  // 3. Embed (in batch — single API call for whole document)
  console.log('[Pipeline] Step 3/4: Generating embeddings...');
  const texts = chunks.map((c) => c.content);
  const embeddings = await embedBatch(texts);
  const stats = getEmbeddingStats();
  console.log(`[Pipeline] Embedded ${embeddings.length} chunks. Est. cost: $${stats.estimatedCostUsd.toFixed(4)}`);

  // 4. Store (transactional)
  console.log('[Pipeline] Step 4/4: Storing in database...');
  const documentId = await db.transaction(async (client) => {
    // Upsert document (idempotent by source path)
    const docResult = await client.query(
      `INSERT INTO documents (title, source, doc_type, metadata, raw_text)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (source) DO UPDATE
         SET title = EXCLUDED.title,
             metadata = EXCLUDED.metadata,
             raw_text = EXCLUDED.raw_text,
             updated_at = NOW()
       RETURNING id`,
      [parsed.title, parsed.source, parsed.docType, JSON.stringify(parsed.metadata), parsed.rawText]
    );
    const docId = docResult.rows[0].id as number;

    // Delete existing chunks for this document (clean re-ingest)
    await client.query('DELETE FROM chunks WHERE document_id = $1', [docId]);

    // Bulk insert chunks with embeddings
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const embedding = embeddings[i];
      const embeddingLiteral = `[${embedding.join(',')}]`;

      await client.query(
        `INSERT INTO chunks (document_id, chunk_index, content, token_count, metadata, embedding)
         VALUES ($1, $2, $3, $4, $5, $6::vector)`,
        [
          docId,
          chunk.chunkIndex,
          chunk.content,
          chunk.tokenCount,
          JSON.stringify(chunk.metadata),
          embeddingLiteral,
        ]
      );
    }

    return docId;
  });

  const durationMs = Date.now() - startTime;
  console.log(`[Pipeline] ✓ Done! Document ID: ${documentId}, ${chunks.length} chunks, ${durationMs}ms\n`);

  return {
    documentId,
    title: parsed.title,
    chunksCreated: chunks.length,
    tokensUsed: getEmbeddingStats().totalTokensUsed,
    durationMs,
  };
}
