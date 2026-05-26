-- LexSearch Database Schema
-- Requires PostgreSQL with pgvector extension
-- Run: psql -d lexsearch -f scripts/schema.sql

-- Enable pgvector extension for semantic search
CREATE EXTENSION IF NOT EXISTS vector;

-- Documents table: stores raw ingested documents
CREATE TABLE IF NOT EXISTS documents (
  id          SERIAL PRIMARY KEY,
  title       TEXT NOT NULL,
  source      TEXT NOT NULL,           -- file path or URL
  doc_type    TEXT NOT NULL DEFAULT 'text', -- 'pdf' | 'text' | 'url'
  metadata    JSONB DEFAULT '{}',      -- flexible metadata (court, date, jurisdiction, etc.)
  raw_text    TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- Chunks table: stores chunked + embedded pieces of documents
CREATE TABLE IF NOT EXISTS chunks (
  id          SERIAL PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,        -- position within the document
  content     TEXT NOT NULL,           -- the actual text chunk
  token_count INTEGER,
  metadata    JSONB DEFAULT '{}',      -- e.g. { "page": 2, "section": "Introduction" }
  embedding   vector(1536),            -- OpenAI text-embedding-3-small dimension
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- Index for fast similarity search (IVFFlat for approximate nearest neighbour)
CREATE INDEX IF NOT EXISTS chunks_embedding_idx
  ON chunks USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 100);

-- Full-text search index for hybrid BM25-style keyword search
CREATE INDEX IF NOT EXISTS chunks_content_fts_idx
  ON chunks USING gin(to_tsvector('english', content));

-- Index on document_id for join performance
CREATE INDEX IF NOT EXISTS chunks_document_id_idx ON chunks(document_id);

-- Query log: store user queries and retrieved results for evaluation
CREATE TABLE IF NOT EXISTS query_log (
  id            SERIAL PRIMARY KEY,
  query         TEXT NOT NULL,
  retrieved_ids INTEGER[],             -- chunk IDs returned
  reranked_ids  INTEGER[],             -- chunk IDs after reranking
  llm_answer    TEXT,
  latency_ms    INTEGER,
  feedback      TEXT,                  -- 'good' | 'bad' | null (for eval sets)
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- Eval sets: ground truth question-answer pairs for measuring retrieval quality
CREATE TABLE IF NOT EXISTS eval_set (
  id              SERIAL PRIMARY KEY,
  question        TEXT NOT NULL,
  expected_answer TEXT,
  relevant_chunk_ids INTEGER[],
  notes           TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
