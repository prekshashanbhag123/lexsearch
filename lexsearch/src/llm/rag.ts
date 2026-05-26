/**
 * rag.ts
 *
 * RAG (Retrieval-Augmented Generation) pipeline.
 * Retrieves relevant chunks, builds a prompt, calls the LLM,
 * and returns a cited answer.
 *
 * Design principles:
 * - Grounded: LLM is instructed to only use retrieved context
 * - Cited: every answer references source chunks
 * - Transparent: returns retrieved chunks alongside the answer
 * - Cost-aware: tracks token usage
 */

import axios from 'axios';
import * as dotenv from 'dotenv';
import { hybridSearch, SearchResult } from '../search/search';
import db from '../db';

dotenv.config();

export interface RagAnswer {
  question: string;
  answer: string;
  sources: Array<{
    chunkId: number;
    documentTitle: string;
    excerpt: string;
    score: number;
  }>;
  tokensUsed: number;
  latencyMs: number;
}

const SYSTEM_PROMPT = `You are LexSearch, an AI legal research assistant. 
You answer questions strictly based on the provided context excerpts from legal documents.

Rules:
1. Only use information from the provided context. Do not use prior knowledge.
2. If the context doesn't contain enough information, say so explicitly.
3. Cite sources by referencing [Source N] inline.
4. Be precise and use legal language where appropriate.
5. If asked about a case or statute not in the context, say it was not found in the indexed documents.`;

/**
 * Full RAG pipeline: retrieve → prompt → generate → log
 */
export async function askQuestion(
  question: string,
  topK = 5
): Promise<RagAnswer> {
  const start = Date.now();

  // Step 1: Retrieve relevant chunks via hybrid search
  const chunks = await hybridSearch(question, { topK });

  if (chunks.length === 0) {
    return {
      question,
      answer: 'No relevant documents found in the index for this query. Please ingest relevant documents first.',
      sources: [],
      tokensUsed: 0,
      latencyMs: Date.now() - start,
    };
  }

  // Step 2: Build context from retrieved chunks
  const context = buildContext(chunks);

  // Step 3: Call LLM
  const { answer, tokensUsed } = await callLlm(question, context);

  const latencyMs = Date.now() - start;

  // Step 4: Log query for evaluation
  await logQuery(question, chunks, answer, latencyMs);

  return {
    question,
    answer,
    sources: chunks.map((c) => ({
      chunkId: c.chunkId,
      documentTitle: c.documentTitle,
      excerpt: c.content.slice(0, 200) + (c.content.length > 200 ? '...' : ''),
      score: c.score,
    })),
    tokensUsed,
    latencyMs,
  };
}

function buildContext(chunks: SearchResult[]): string {
  return chunks
    .map(
      (c, i) =>
        `[Source ${i + 1}] From "${c.documentTitle}":\n${c.content}`
    )
    .join('\n\n---\n\n');
}

async function callLlm(
  question: string,
  context: string
): Promise<{ answer: string; tokensUsed: number }> {
  const userMessage = `Context:\n${context}\n\nQuestion: ${question}`;

  const response = await axios.post(
    'https://api.openai.com/v1/chat/completions',
    {
      model: 'gpt-4o-mini', // cheap, fast, good enough for RAG
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userMessage },
      ],
      temperature: 0.1, // low temperature for factual legal answers
      max_tokens: 1024,
    },
    {
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      timeout: 30000,
    }
  );

  const data = response.data;
  return {
    answer: data.choices[0].message.content as string,
    tokensUsed: data.usage?.total_tokens ?? 0,
  };
}

async function logQuery(
  query: string,
  chunks: SearchResult[],
  answer: string,
  latencyMs: number
): Promise<void> {
  try {
    await db.query(
      `INSERT INTO query_log (query, retrieved_ids, llm_answer, latency_ms)
       VALUES ($1, $2, $3, $4)`,
      [
        query,
        chunks.map((c) => c.chunkId),
        answer,
        latencyMs,
      ]
    );
  } catch {
    // Non-fatal: don't break the response if logging fails
    console.warn('[RAG] Failed to log query to DB');
  }
}
