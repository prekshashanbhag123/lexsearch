/**
 * server.ts
 *
 * Express REST API for LexSearch.
 * Endpoints:
 *   POST /ingest        - ingest a document file
 *   POST /search        - hybrid search
 *   POST /ask           - RAG Q&A
 *   GET  /documents     - list indexed documents
 *   GET  /health        - health check
 *   POST /eval          - run retrieval evaluation
 */

import express, { Request, Response, NextFunction } from 'express';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { ingestFile } from './ingestion/pipeline';
import { hybridSearch } from './search/search';
import { askQuestion } from './llm/rag';
import { runEval } from './search/eval';
import db from './db';

dotenv.config();

const app = express();
app.use(express.json({ limit: '10mb' }));

// ─── Health ───────────────────────────────────────────────────────────────────

app.get('/health', async (_req: Request, res: Response) => {
  try {
    await db.query('SELECT 1');
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'error', message: 'Database unavailable' });
  }
});

// ─── Ingest ───────────────────────────────────────────────────────────────────

app.post('/ingest', async (req: Request, res: Response) => {
  const { filePath } = req.body as { filePath?: string };

  if (!filePath) {
    res.status(400).json({ error: 'filePath is required' });
    return;
  }

  const absolutePath = path.isAbsolute(filePath)
    ? filePath
    : path.join(process.cwd(), filePath);

  try {
    const result = await ingestFile(absolutePath);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ─── Search ───────────────────────────────────────────────────────────────────

app.post('/search', async (req: Request, res: Response) => {
  const { query, topK = 5 } = req.body as { query?: string; topK?: number };

  if (!query || query.trim().length === 0) {
    res.status(400).json({ error: 'query is required' });
    return;
  }

  try {
    const results = await hybridSearch(query, { topK });
    res.json({
      query,
      count: results.length,
      results: results.map((r) => ({
        chunkId: r.chunkId,
        documentTitle: r.documentTitle,
        content: r.content,
        score: r.score,
        scoreBreakdown: r.scoreBreakdown,
        metadata: r.metadata,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ─── Ask (RAG) ────────────────────────────────────────────────────────────────

app.post('/ask', async (req: Request, res: Response) => {
  const { question, topK = 5 } = req.body as { question?: string; topK?: number };

  if (!question || question.trim().length === 0) {
    res.status(400).json({ error: 'question is required' });
    return;
  }

  try {
    const answer = await askQuestion(question, topK);
    res.json(answer);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ─── Documents ────────────────────────────────────────────────────────────────

app.get('/documents', async (_req: Request, res: Response) => {
  try {
    const docs = await db.query<{
      id: number;
      title: string;
      source: string;
      doc_type: string;
      chunk_count: string;
      created_at: string;
    }>(
      `SELECT d.id, d.title, d.source, d.doc_type,
              COUNT(c.id) AS chunk_count, d.created_at
       FROM documents d
       LEFT JOIN chunks c ON c.document_id = d.id
       GROUP BY d.id
       ORDER BY d.created_at DESC`
    );
    res.json({ count: docs.length, documents: docs });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ─── Eval ─────────────────────────────────────────────────────────────────────

app.post('/eval', async (_req: Request, res: Response) => {
  try {
    const metrics = await runEval();
    res.json(metrics);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ─── Error handler ────────────────────────────────────────────────────────────

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[Server] Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ─── Start ────────────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT ?? '3000', 10);
app.listen(PORT, () => {
  console.log(`\n🔍 LexSearch API running on http://localhost:${PORT}`);
  console.log('  POST /ingest     - ingest a document');
  console.log('  POST /search     - hybrid search');
  console.log('  POST /ask        - RAG Q&A');
  console.log('  GET  /documents  - list indexed documents');
  console.log('  GET  /health     - health check\n');
});

export default app;
