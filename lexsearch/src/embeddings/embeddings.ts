/**
 * embeddings.ts
 *
 * Generates vector embeddings using OpenAI's text-embedding-3-small.
 * Handles batching, rate-limit retries, and cost logging.
 */

import axios, { AxiosError } from 'axios';
import * as dotenv from 'dotenv';

dotenv.config();

const OPENAI_API_URL = 'https://api.openai.com/v1/embeddings';
const EMBEDDING_MODEL = 'text-embedding-3-small'; // 1536 dims, cheap, fast
const BATCH_SIZE = 100;   // OpenAI allows up to 2048 inputs per request
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1000;

let totalTokensUsed = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Embed a single text string.
 */
export async function embedText(text: string): Promise<number[]> {
  const results = await embedBatch([text]);
  return results[0];
}

/**
 * Embed an array of strings in batches.
 * Returns embeddings in the same order as input.
 */
export async function embedBatch(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  const allEmbeddings: number[][] = [];

  // Process in batches to respect API limits
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    const embeddings = await embedWithRetry(batch);
    allEmbeddings.push(...embeddings);

    if (i + BATCH_SIZE < texts.length) {
      await sleep(200); // light rate-limit buffer between batches
    }
  }

  return allEmbeddings;
}

async function embedWithRetry(texts: string[]): Promise<number[][]> {
  // Pre-process: truncate very long texts (avoid API errors)
  const processed = texts.map((t) => t.slice(0, 8000).trim() || ' ');

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.post(
        OPENAI_API_URL,
        { input: processed, model: EMBEDDING_MODEL },
        {
          headers: {
            Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            'Content-Type': 'application/json',
          },
          timeout: 30000,
        }
      );

      const data = response.data;
      totalTokensUsed += data.usage?.total_tokens ?? 0;

      // Sort by index to maintain input order
      const sorted = data.data.sort((a: any, b: any) => a.index - b.index);
      return sorted.map((item: any) => item.embedding as number[]);
    } catch (err) {
      const axiosErr = err as AxiosError;
      const status = axiosErr.response?.status;

      if (status === 429 || status === 503) {
        // Rate limited or overloaded — exponential backoff
        const delay = RETRY_DELAY_MS * Math.pow(2, attempt - 1);
        console.warn(`[Embeddings] Rate limited (attempt ${attempt}/${MAX_RETRIES}). Retrying in ${delay}ms...`);
        await sleep(delay);
        continue;
      }

      if (status === 401) {
        throw new Error('[Embeddings] Invalid API key. Check OPENAI_API_KEY in .env');
      }

      throw new Error(`[Embeddings] API error (${status}): ${axiosErr.message}`);
    }
  }

  throw new Error(`[Embeddings] Failed after ${MAX_RETRIES} retries`);
}

export function getEmbeddingStats() {
  return {
    totalTokensUsed,
    estimatedCostUsd: (totalTokensUsed / 1_000_000) * 0.02, // $0.02 per 1M tokens
  };
}
