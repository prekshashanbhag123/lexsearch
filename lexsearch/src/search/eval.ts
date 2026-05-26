/**
 * eval.ts
 *
 * Offline evaluation of retrieval quality.
 * Metrics: Recall@K, Precision@K, MRR (Mean Reciprocal Rank)
 *
 * Why this matters: Omnilex cares about measurable quality.
 * This module lets you build a ground-truth eval set and track
 * how retrieval changes as you tune chunking, embeddings, or reranking.
 */

import db from '../db';
import { hybridSearch } from '../search/search';

export interface EvalCase {
  question: string;
  relevantChunkIds: number[];
  expectedAnswer?: string;
}

export interface EvalMetrics {
  recallAt1: number;
  recallAt3: number;
  recallAt5: number;
  mrr: number;       // Mean Reciprocal Rank
  avgLatencyMs: number;
  totalCases: number;
}

/**
 * Run evaluation against the stored eval set or a provided list of cases.
 */
export async function runEval(
  cases?: EvalCase[],
  topK = 5
): Promise<EvalMetrics> {
  const evalCases = cases ?? (await loadEvalSetFromDb());

  if (evalCases.length === 0) {
    console.warn('[Eval] No eval cases found. Add cases to the eval_set table or pass them directly.');
    return { recallAt1: 0, recallAt3: 0, recallAt5: 0, mrr: 0, avgLatencyMs: 0, totalCases: 0 };
  }

  console.log(`[Eval] Running evaluation on ${evalCases.length} cases (topK=${topK})...`);

  let totalMrr = 0;
  let hitsAt1 = 0, hitsAt3 = 0, hitsAt5 = 0;
  let totalLatency = 0;

  for (const evalCase of evalCases) {
    const start = Date.now();
    const results = await hybridSearch(evalCase.question, { topK });
    totalLatency += Date.now() - start;

    const retrievedIds = results.map((r) => r.chunkId);
    const relevantSet = new Set(evalCase.relevantChunkIds);

    // Recall@K: was any relevant chunk in top K?
    if (retrievedIds.slice(0, 1).some((id) => relevantSet.has(id))) hitsAt1++;
    if (retrievedIds.slice(0, 3).some((id) => relevantSet.has(id))) hitsAt3++;
    if (retrievedIds.slice(0, 5).some((id) => relevantSet.has(id))) hitsAt5++;

    // MRR: 1 / rank of first relevant result
    const firstRelevantRank = retrievedIds.findIndex((id) => relevantSet.has(id));
    totalMrr += firstRelevantRank >= 0 ? 1 / (firstRelevantRank + 1) : 0;
  }

  const n = evalCases.length;
  const metrics: EvalMetrics = {
    recallAt1: hitsAt1 / n,
    recallAt3: hitsAt3 / n,
    recallAt5: hitsAt5 / n,
    mrr: totalMrr / n,
    avgLatencyMs: totalLatency / n,
    totalCases: n,
  };

  printMetrics(metrics);
  return metrics;
}

async function loadEvalSetFromDb(): Promise<EvalCase[]> {
  const rows = await db.query<{
    question: string;
    relevant_chunk_ids: number[];
    expected_answer: string | null;
  }>('SELECT question, relevant_chunk_ids, expected_answer FROM eval_set');

  return rows.map((r) => ({
    question: r.question,
    relevantChunkIds: r.relevant_chunk_ids ?? [],
    expectedAnswer: r.expected_answer ?? undefined,
  }));
}

/**
 * Add a question + ground truth to the eval set.
 * Useful for building evals from user feedback.
 */
export async function addEvalCase(
  question: string,
  relevantChunkIds: number[],
  expectedAnswer?: string
): Promise<void> {
  await db.query(
    `INSERT INTO eval_set (question, relevant_chunk_ids, expected_answer)
     VALUES ($1, $2, $3)`,
    [question, relevantChunkIds, expectedAnswer ?? null]
  );
  console.log(`[Eval] Added eval case: "${question.slice(0, 60)}..."`);
}

function printMetrics(m: EvalMetrics): void {
  console.log('\n═══════════════════════════════════');
  console.log('       RETRIEVAL EVAL RESULTS       ');
  console.log('═══════════════════════════════════');
  console.log(`  Cases evaluated : ${m.totalCases}`);
  console.log(`  Recall@1        : ${(m.recallAt1 * 100).toFixed(1)}%`);
  console.log(`  Recall@3        : ${(m.recallAt3 * 100).toFixed(1)}%`);
  console.log(`  Recall@5        : ${(m.recallAt5 * 100).toFixed(1)}%`);
  console.log(`  MRR             : ${m.mrr.toFixed(3)}`);
  console.log(`  Avg latency     : ${m.avgLatencyMs.toFixed(0)}ms`);
  console.log('═══════════════════════════════════\n');
}
