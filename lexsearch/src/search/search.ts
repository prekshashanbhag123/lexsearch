/**
 * search.ts
 *
 * Hybrid retrieval: combines PostgreSQL full-text search (BM25-style)
 * with pgvector cosine similarity search, then reranks with RRF.
 *
 * Why hybrid? Semantic search catches paraphrases and concepts;
 * keyword search catches exact terms, case names, statutes, citations.
 * Legal text needs both.
 */

import db from '../db';
import { embedText } from '../embeddings/embeddings';

export interface SearchResult {
  chunkId: number;
  documentId: number;
  documentTitle: string;
  content: string;
  score: number;
  scoreBreakdown: {
    semantic: number;
    keyword: number;
    rrf: number;
  };
  metadata: Record<string, unknown>;
}

export interface SearchOptions {
  topK?: number;           // number of results to return (default: 5)
  semanticWeight?: number; // 0–1, weight for semantic vs keyword (default: 0.7)
  filter?: {
    docType?: string;
    metadata?: Record<string, unknown>;
  };
}

const RRF_K = 60; // Reciprocal Rank Fusion constant

/**
 * Main hybrid search entry point.
 * 1. Semantic search via pgvector cosine similarity
 * 2. Keyword search via PostgreSQL full-text search
 * 3. Merge results with Reciprocal Rank Fusion (RRF)
 */
export async function hybridSearch(
  query: string,
  options: SearchOptions = {}
): Promise<SearchResult[]> {
  const topK = options.topK ?? 5;
  const candidateCount = topK * 4; // fetch more candidates before reranking

  const [semanticResults, keywordResults] = await Promise.all([
    semanticSearch(query, candidateCount, options.filter),
    keywordSearch(query, candidateCount, options.filter),
  ]);

  return rerank(semanticResults, keywordResults, topK);
}

/**
 * Pure vector similarity search using pgvector.
 */
async function semanticSearch(
  query: string,
  limit: number,
  filter?: SearchOptions['filter']
): Promise<Array<{ chunkId: number; score: number; content: string; documentId: number; documentTitle: string; metadata: Record<string, unknown> }>> {
  const embedding = await embedText(query);
  const embeddingLiteral = `[${embedding.join(',')}]`;

  const rows = await db.query<{
    chunk_id: number;
    document_id: number;
    document_title: string;
    content: string;
    score: number;
    metadata: Record<string, unknown>;
  }>(
    `
    SELECT
      c.id          AS chunk_id,
      c.document_id,
      d.title       AS document_title,
      c.content,
      1 - (c.embedding <=> $1::vector) AS score,
      c.metadata
    FROM chunks c
    JOIN documents d ON d.id = c.document_id
    WHERE c.embedding IS NOT NULL
    ORDER BY c.embedding <=> $1::vector
    LIMIT $2
    `,
    [embeddingLiteral, limit]
  );

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    documentId: r.document_id,
    documentTitle: r.document_title,
    content: r.content,
    score: r.score,
    metadata: r.metadata,
  }));
}

/**
 * PostgreSQL full-text search (tsvector/tsquery).
 * Handles boolean operators and ranking via ts_rank_cd.
 */
async function keywordSearch(
  query: string,
  limit: number,
  filter?: SearchOptions['filter']
): Promise<Array<{ chunkId: number; score: number; content: string; documentId: number; documentTitle: string; metadata: Record<string, unknown> }>> {
  // Build tsquery — wrap multi-word queries with plainto_tsquery for safety
  const rows = await db.query<{
    chunk_id: number;
    document_id: number;
    document_title: string;
    content: string;
    score: number;
    metadata: Record<string, unknown>;
  }>(
    `
    SELECT
      c.id    AS chunk_id,
      c.document_id,
      d.title AS document_title,
      c.content,
      ts_rank_cd(to_tsvector('english', c.content), plainto_tsquery('english', $1)) AS score,
      c.metadata
    FROM chunks c
    JOIN documents d ON d.id = c.document_id
    WHERE to_tsvector('english', c.content) @@ plainto_tsquery('english', $1)
    ORDER BY score DESC
    LIMIT $2
    `,
    [query, limit]
  );

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    documentId: r.document_id,
    documentTitle: r.document_title,
    content: r.content,
    score: r.score,
    metadata: r.metadata,
  }));
}

/**
 * Reciprocal Rank Fusion — merges two ranked lists without needing
 * normalised scores. Each result's RRF score = 1/(k + rank).
 * Higher is better.
 */
function rerank(
  semanticResults: Array<{ chunkId: number; score: number; content: string; documentId: number; documentTitle: string; metadata: Record<string, unknown> }>,
  keywordResults: Array<{ chunkId: number; score: number; content: string; documentId: number; documentTitle: string; metadata: Record<string, unknown> }>,
  topK: number
): SearchResult[] {
  const scores = new Map<number, { rrf: number; semantic: number; keyword: number }>();
  const chunkData = new Map<number, { content: string; documentId: number; documentTitle: string; metadata: Record<string, unknown> }>();

  semanticResults.forEach((r, rank) => {
    const rrfScore = 1 / (RRF_K + rank + 1);
    scores.set(r.chunkId, { rrf: rrfScore, semantic: r.score, keyword: 0 });
    chunkData.set(r.chunkId, { content: r.content, documentId: r.documentId, documentTitle: r.documentTitle, metadata: r.metadata });
  });

  keywordResults.forEach((r, rank) => {
    const rrfScore = 1 / (RRF_K + rank + 1);
    const existing = scores.get(r.chunkId);
    if (existing) {
      existing.rrf += rrfScore;
      existing.keyword = r.score;
    } else {
      scores.set(r.chunkId, { rrf: rrfScore, semantic: 0, keyword: r.score });
      chunkData.set(r.chunkId, { content: r.content, documentId: r.documentId, documentTitle: r.documentTitle, metadata: r.metadata });
    }
  });

  return Array.from(scores.entries())
    .sort(([, a], [, b]) => b.rrf - a.rrf)
    .slice(0, topK)
    .map(([chunkId, scoreBreakdown]) => {
      const data = chunkData.get(chunkId)!;
      return {
        chunkId,
        documentId: data.documentId,
        documentTitle: data.documentTitle,
        content: data.content,
        score: scoreBreakdown.rrf,
        scoreBreakdown,
        metadata: data.metadata,
      };
    });
}
