# 🔍 LexSearch

**A production-style RAG search engine for legal documents — TypeScript/Node.js, PostgreSQL + pgvector, OpenAI.**

LexSearch lets you ingest PDF and text documents and query them in plain English. It combines semantic vector search with keyword full-text search, reranks results using Reciprocal Rank Fusion, and generates cited answers via GPT-4o-mini — grounded strictly in the retrieved content.

Built to explore the same stack used in real legal AI products: ingestion pipelines, hybrid retrieval, RAG, and offline evaluation.

---

## Why hybrid search?

Legal text has a problem that neither search mode alone can solve:

| Query | Semantic search | Keyword search |
|---|---|---|
| "what happens if we end the contract early?" | ✅ Catches the concept even if the doc says "liquidated damages for premature exit" | ❌ Misses it — wrong words |
| "Section 14.2(b)" or "GDPR Article 6" | ❌ Doesn't know the exact reference | ✅ Finds it exactly |

LexSearch runs both in parallel and merges the results with **Reciprocal Rank Fusion (RRF)** — a rank-based fusion method that combines the two lists without needing to normalise their different score scales (cosine similarity vs. `ts_rank`).

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                        INGESTION PIPELINE                         │
│                                                                   │
│  PDF / TXT ──► Parser ──► Chunker ──► Embedder ──► PostgreSQL   │
│               (clean)  (sentence-   (OpenAI      (pgvector +    │
│                         aware +      batch +       FTS index)    │
│                         overlap)     retry)                      │
└──────────────────────────────────────────────────────────────────┘
                                  │
                                  ▼
┌──────────────────────────────────────────────────────────────────┐
│                        HYBRID RETRIEVAL                           │
│                                                                   │
│  Query ──► [pgvector cosine similarity]  ──► ┐                  │
│        └──► [PostgreSQL FTS / BM25-style] ──► ├──► RRF ──► Top-K│
│                                               ┘                  │
└──────────────────────────────────────────────────────────────────┘
                                  │
                                  ▼
┌──────────────────────────────────────────────────────────────────┐
│                          RAG / LLM LAYER                          │
│                                                                   │
│  Top-K Chunks ──► Prompt builder ──► GPT-4o-mini ──► Answer     │
│                   (numbered, cited)   (temp 0.1)    (with [Src]) │
└──────────────────────────────────────────────────────────────────┘
```

---

## Tech Stack

| Layer | Technology |
|---|---|
| Language | TypeScript / Node.js |
| Database | PostgreSQL 15+ with pgvector |
| Embeddings | OpenAI `text-embedding-3-small` (1536 dims) |
| LLM | OpenAI `gpt-4o-mini` |
| Semantic search | pgvector IVFFlat (approximate nearest neighbour) |
| Keyword search | PostgreSQL `tsvector` / `plainto_tsquery` |
| Reranking | Reciprocal Rank Fusion (RRF, k=60) |
| PDF parsing | `pdf-parse` |
| API | Express.js |

---

## Project Structure

```
lexsearch/
├── src/
│   ├── ingestion/
│   │   ├── parser.ts        # PDF + text parsing, text normalisation
│   │   ├── chunker.ts       # Sentence-aware chunking with overlap
│   │   └── pipeline.ts      # Orchestrates parse → chunk → embed → store
│   ├── embeddings/
│   │   └── embeddings.ts    # OpenAI embeddings: batching + exponential backoff
│   ├── search/
│   │   ├── search.ts        # Hybrid search: semantic + keyword + RRF
│   │   └── eval.ts          # Retrieval evaluation: Recall@K, MRR
│   ├── llm/
│   │   └── rag.ts           # RAG pipeline: retrieve → prompt → generate → log
│   ├── db.ts                # PostgreSQL connection pool + transaction helper
│   └── server.ts            # Express REST API (6 endpoints)
├── scripts/
│   ├── schema.sql           # DB schema: pgvector + FTS indexes
│   └── ingest.ts            # CLI ingestion script
├── data/
│   └── sample-docs/         # Sample legal contract for testing
├── .env.example
├── tsconfig.json
└── package.json
```

---

## Getting Started

### Prerequisites

- Node.js 18+
- PostgreSQL 15+ with the `pgvector` extension installed
- OpenAI API key

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env` and fill in your values:

```env
DATABASE_URL=postgresql://localhost:5432/lexsearch
OPENAI_API_KEY=your_openai_api_key_here
PORT=3000
CHUNK_SIZE=512
CHUNK_OVERLAP=64
TOP_K_RESULTS=5
```

### 3. Set up the database

```bash
# Create the database
createdb lexsearch

# Run schema — creates tables, pgvector extension, IVFFlat + GIN indexes
npm run db:setup
```

### 4. Ingest documents

```bash
# Ingest a single file (PDF or .txt)
npm run ingest -- ./data/sample-docs/sample-contract.txt

# The pipeline logs each stage:
# [Pipeline] Step 1/4: Parsing document...
# [Pipeline] Step 2/4: Chunking text...       → N chunks
# [Pipeline] Step 3/4: Generating embeddings... → Est. cost: $0.0002
# [Pipeline] Step 4/4: Storing in database...
# [Pipeline] ✓ Done! Document ID: 1, 24 chunks, 3421ms
```

### 5. Start the API server

```bash
npm run dev
# 🔍 LexSearch API running on http://localhost:3000
```

---

## API Reference

### `GET /health`
Database connectivity check.
```json
{ "status": "ok", "timestamp": "2026-05-26T18:00:00.000Z" }
```

---

### `POST /ingest`
Ingest a document from a file path on the server.
```json
{ "filePath": "./data/sample-docs/contract.pdf" }
```
**Response:**
```json
{
  "success": true,
  "documentId": 1,
  "title": "contract",
  "chunksCreated": 24,
  "tokensUsed": 8412,
  "durationMs": 3421
}
```

---

### `POST /search`
Hybrid semantic + keyword search. Returns chunks with score breakdowns.
```json
{ "query": "termination clause notice period", "topK": 5 }
```
**Response:**
```json
{
  "query": "termination clause notice period",
  "count": 5,
  "results": [
    {
      "chunkId": 42,
      "documentTitle": "sample-contract",
      "content": "Either party may terminate this Agreement with thirty (30) days' written notice...",
      "score": 0.0156,
      "scoreBreakdown": { "semantic": 0.891, "keyword": 0.43, "rrf": 0.0156 },
      "metadata": { "chunkIndex": 11 }
    }
  ]
}
```

---

### `POST /ask`
RAG-powered Q&A. Retrieves relevant chunks and generates a cited answer.
```json
{ "question": "What is the liability cap in the contract?", "topK": 5 }
```
**Response:**
```json
{
  "question": "What is the liability cap in the contract?",
  "answer": "Based on [Source 1], the Contractor's aggregate liability is capped at the total fees paid in the three months preceding the claim. [Source 1] also specifies that indirect and consequential damages are excluded.",
  "sources": [
    {
      "chunkId": 38,
      "documentTitle": "sample-contract",
      "excerpt": "The Contractor's aggregate liability under this Agreement shall not exceed...",
      "score": 0.0189
    }
  ],
  "tokensUsed": 412,
  "latencyMs": 1840
}
```

---

### `GET /documents`
List all indexed documents with their chunk counts.
```json
{
  "count": 2,
  "documents": [
    {
      "id": 1,
      "title": "sample-contract",
      "source": "./data/sample-docs/sample-contract.txt",
      "doc_type": "text",
      "chunk_count": "24",
      "created_at": "2026-05-26T18:00:00.000Z"
    }
  ]
}
```

---

### `POST /eval`
Run offline retrieval evaluation against the stored eval set. Returns Recall@1/3/5 and MRR.
```json
{
  "recallAt1": 0.72,
  "recallAt3": 0.88,
  "recallAt5": 0.94,
  "mrr": 0.81,
  "avgLatencyMs": 312,
  "totalCases": 25
}
```

To build an eval set, insert ground-truth question/chunk pairs into the `eval_set` table, then run:
```bash
npm run eval
```

---

## Key Design Decisions

### Sentence-aware chunking with overlap
Chunks split on sentence boundaries rather than fixed character counts — a sentence cut in half produces a degraded embedding. Overlap carries the last few sentences of one chunk into the start of the next, ensuring clauses that straddle a boundary are captured whole by at least one chunk.

### Reciprocal Rank Fusion (RRF)
pgvector returns cosine similarities (0–1); PostgreSQL `ts_rank` returns arbitrary floats. Combining them via a weighted average requires careful normalisation. RRF sidesteps this entirely: each result's score is `1 / (k + rank)`, where only the rank position matters. A chunk appearing in both lists gets contributions from both, boosting its combined score naturally.

### Transactional ingestion
The document row and all its chunk rows are inserted in a single database transaction. A failed embedding batch mid-document rolls back entirely — no orphaned chunks, no partial state. Re-running the ingestion is safe: the pipeline upserts the document by source path and deletes existing chunks before reinserting.

### Low LLM temperature (0.1)
For a factual legal Q&A system, creativity is a liability. Temperature 0.1 keeps outputs near-deterministic, reducing hallucination. Combined with a system prompt that instructs the model to use only provided context and say so explicitly if the answer isn't there, this is the primary hallucination mitigation strategy.

### Query logging
Every `/search` and `/ask` request is logged to the `query_log` table with the retrieved chunk IDs, the LLM answer, and latency. This enables offline failure analysis, regression tracking, and building eval sets from real usage patterns.

### Batched embeddings with exponential backoff
Embedding requests are batched in groups of 100 and retried on 429/503 errors with exponential backoff (1s → 2s → 4s). This makes ingestion robust to OpenAI rate limits even on large document sets.

---

## Database Schema

```sql
-- Vector + full-text search on the same table
chunks (
  id, document_id, chunk_index,
  content TEXT,
  token_count INT,
  embedding vector(1536),       -- pgvector: IVFFlat ANN index
  metadata JSONB,
  -- GIN index on to_tsvector(content) for keyword search
)

-- Evaluation ground truth
eval_set (question, relevant_chunk_ids INTEGER[], expected_answer)

-- Every query logged for analysis
query_log (query, retrieved_ids INTEGER[], llm_answer, latency_ms)
```

---

## Evaluation

LexSearch includes an offline evaluation module that measures retrieval quality — independent of the LLM — using standard information retrieval metrics:

| Metric | What it measures |
|---|---|
| **Recall@K** | Was any relevant chunk in the top K results? |
| **MRR** | Mean Reciprocal Rank — how high does the first relevant result appear? A system that always returns the right chunk at rank 1 scores 1.0; rank 5 scores 0.2. |

Retrieval evaluation matters because if `Recall@5` is low, the LLM has no chance of answering correctly regardless of its own quality — it never sees the right information.

---

## Possible Extensions

- **Cross-encoder reranking** — use Cohere Rerank or a bi-encoder to score candidates against the full query for better precision
- **Metadata filtering** — filter by date, jurisdiction, document type, or any JSONB field before retrieval
- **Streaming responses** — stream the `/ask` answer via Server-Sent Events instead of waiting for the full completion
- **OCR preprocessing** — add Tesseract for scanned PDF support (currently raises a clear error for scanned documents)
- **React frontend** — document upload UI + search interface
- **Azure OpenAI** — `.env.example` already includes the Azure config; swap the endpoint and key

---

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start dev server with ts-node |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run compiled production server |
| `npm run ingest -- <path>` | Ingest a file or directory |
| `npm run eval` | Run retrieval evaluation |
| `npm run db:setup` | Create tables and indexes |
| `npm run typecheck` | Type-check without emitting |

---

## License

MIT
