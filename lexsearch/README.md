# 🔍 LexSearch

**A RAG-powered legal document search engine built with TypeScript/Node.js, PostgreSQL + pgvector, and OpenAI.**

This project demonstrates a production-style AI/data pipeline for semantic search over legal documents — covering ingestion, chunking, embedding, hybrid retrieval, reranking, and LLM-powered Q&A with citations.

Built as a learning project to explore the same stack used in legal AI products: search systems, embeddings, RAG pipelines, and evaluation.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        INGESTION PIPELINE                        │
│                                                                  │
│  PDF/TXT  ──►  Parser  ──►  Chunker  ──►  Embedder  ──►  PG DB │
│  (parse)       (clean)      (overlap)     (OpenAI)    (pgvector) │
└─────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────┐
│                         RETRIEVAL (HYBRID)                       │
│                                                                  │
│  Query ──► [Semantic Search]  ──►  ┐                            │
│       └──► [Keyword FTS]      ──►  ├──► RRF Reranker ──► Top-K │
│                                    ┘                            │
└─────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────┐
│                          RAG / LLM LAYER                         │
│                                                                  │
│  Top-K Chunks ──► Prompt Builder ──► GPT-4o-mini ──► Answer    │
│                   (with citations)                  (cited)      │
└─────────────────────────────────────────────────────────────────┘
```

### Why hybrid search?

Legal text needs both retrieval modes:
- **Semantic search** (pgvector cosine similarity) catches paraphrases, concepts, and meaning
- **Keyword search** (PostgreSQL FTS / BM25-style) catches exact terms: case names, statute numbers, citations
- **Reciprocal Rank Fusion (RRF)** merges both ranked lists without requiring score normalisation

---

## Tech Stack

| Layer | Technology |
|---|---|
| Language | TypeScript / Node.js |
| Database | PostgreSQL + pgvector |
| Embeddings | OpenAI `text-embedding-3-small` |
| LLM | OpenAI `gpt-4o-mini` |
| Search | pgvector (ANN) + PostgreSQL FTS |
| Reranking | Reciprocal Rank Fusion (RRF) |
| PDF parsing | `pdf-parse` |
| API | Express.js |

---

## Project Structure

```
lexsearch/
├── src/
│   ├── ingestion/
│   │   ├── parser.ts        # PDF + text parsing, normalisation
│   │   ├── chunker.ts       # Sentence-aware chunking with overlap
│   │   └── pipeline.ts      # Orchestrates parse → chunk → embed → store
│   ├── embeddings/
│   │   └── embeddings.ts    # OpenAI embeddings, batching, retry logic
│   ├── search/
│   │   ├── search.ts        # Hybrid search: semantic + keyword + RRF
│   │   └── eval.ts          # Retrieval evaluation: Recall@K, MRR
│   ├── llm/
│   │   └── rag.ts           # RAG pipeline: retrieve → prompt → generate
│   ├── db.ts                # PostgreSQL connection pool + transaction helper
│   └── server.ts            # Express REST API
├── scripts/
│   ├── schema.sql           # DB schema with pgvector + FTS indexes
│   └── ingest.ts            # CLI ingestion script
├── data/
│   └── sample-docs/         # Sample legal documents for testing
├── .env.example
├── tsconfig.json
└── package.json
```

---

## Getting Started

### Prerequisites

- Node.js 18+
- PostgreSQL 15+ with `pgvector` extension
- OpenAI API key

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
# Edit .env and add your OPENAI_API_KEY and DATABASE_URL
```

### 3. Set up the database

```bash
# Create database
createdb lexsearch

# Run schema (creates tables + pgvector + FTS indexes)
npm run db:setup
```

### 4. Ingest a document

```bash
# Ingest a single file
npm run ingest -- ./data/sample-docs/sample-contract.txt

# Ingest an entire directory
npm run ingest -- ./data/sample-docs/
```

### 5. Start the API server

```bash
npm run dev
```

---

## API Reference

### `POST /ingest`
Ingest a document from a file path.
```json
{ "filePath": "./data/sample-docs/contract.pdf" }
```

### `POST /search`
Hybrid semantic + keyword search.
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
      "scoreBreakdown": { "semantic": 0.891, "keyword": 0.43, "rrf": 0.0156 }
    }
  ]
}
```

### `POST /ask`
RAG-powered Q&A with citations.
```json
{ "question": "What is the liability cap in the contract?", "topK": 5 }
```

**Response:**
```json
{
  "question": "What is the liability cap in the contract?",
  "answer": "Based on [Source 1], the Contractor's aggregate liability is capped at the total fees paid in the three months preceding the claim. [Source 1] also excludes indirect and consequential damages.",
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

### `GET /documents`
List all indexed documents with chunk counts.

### `POST /eval`
Run retrieval evaluation against the stored eval set. Returns Recall@1/3/5 and MRR.

---

## Evaluation

The project includes an offline evaluation module (`src/search/eval.ts`) that measures retrieval quality with standard IR metrics:

| Metric | Description |
|---|---|
| Recall@K | Was any relevant chunk in the top K results? |
| MRR | Mean Reciprocal Rank — how high does the first relevant result appear? |

To build an eval set, insert ground-truth question/chunk pairs into the `eval_set` table, then run:

```bash
npm run eval
```

---

## Key Design Decisions

**Sentence-aware chunking with overlap** — splits on sentence boundaries rather than fixed character counts to avoid cutting mid-thought. Overlap preserves context across chunk boundaries.

**Idempotent ingestion** — re-ingesting the same file deletes and replaces existing chunks, preventing duplicates without needing to track state externally.

**Transactional storage** — document + all its chunks are written in a single transaction. A failed embedding batch leaves no orphaned data.

**RRF reranking** — avoids the need to normalise scores from different retrieval systems (cosine similarity vs. ts_rank), making hybrid merging robust and tuneable.

**Query logging** — every search and Q&A request is logged to `query_log`, enabling offline analysis of failure cases and building eval sets from real usage.

---

## Possible Extensions

- Add **OpenSearch / Azure AI Search** as an alternative retrieval backend
- Implement **cross-encoder reranking** (e.g. Cohere Rerank) for better precision
- Add **OCR preprocessing** for scanned PDFs (e.g. via Tesseract)
- Build a **simple React frontend** for document upload + search UI
- Add **streaming responses** via SSE for the `/ask` endpoint
- Implement **metadata filtering** (by date, jurisdiction, document type)

---

## License

MIT
