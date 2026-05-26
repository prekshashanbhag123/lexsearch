/**
 * chunker.ts
 *
 * Splits raw text into overlapping chunks for embedding.
 * Handles edge cases: very short docs, mid-sentence splits,
 * whitespace normalisation, and metadata propagation.
 */

export interface Chunk {
  content: string;
  chunkIndex: number;
  tokenCount: number;
  metadata: Record<string, unknown>;
}

export interface ChunkerOptions {
  chunkSize?: number;    // target tokens per chunk (default: 512)
  overlap?: number;      // overlap tokens between chunks (default: 64)
  minChunkSize?: number; // discard chunks shorter than this (default: 50)
}

/**
 * Rough token estimator — ~4 chars per token for English legal text.
 * Good enough for chunking; we don't need exact GPT tokenisation here.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Split text on sentence boundaries where possible, then aggregate
 * sentences into chunks respecting the target size + overlap.
 */
export function chunkText(
  text: string,
  options: ChunkerOptions = {},
  baseMetadata: Record<string, unknown> = {}
): Chunk[] {
  const chunkSize = options.chunkSize ?? 512;
  const overlap = options.overlap ?? 64;
  const minChunkSize = options.minChunkSize ?? 50;

  // Normalise whitespace but preserve paragraph structure
  const normalised = text
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();

  if (!normalised) return [];

  // Split into sentences (handles abbreviations crudely but well enough)
  const sentenceRegex = /(?<=[.!?])\s+(?=[A-Z"'])/g;
  const sentences = normalised.split(sentenceRegex).filter((s) => s.trim().length > 0);

  const chunks: Chunk[] = [];
  let buffer: string[] = [];
  let bufferTokens = 0;
  let chunkIndex = 0;

  const flush = (overlapSentences: string[]) => {
    const content = buffer.join(' ').trim();
    if (estimateTokens(content) >= minChunkSize) {
      chunks.push({
        content,
        chunkIndex,
        tokenCount: estimateTokens(content),
        metadata: { ...baseMetadata, chunkIndex },
      });
      chunkIndex++;
    }
    // Start next chunk with overlap sentences
    buffer = [...overlapSentences];
    bufferTokens = overlapSentences.reduce((sum, s) => sum + estimateTokens(s), 0);
  };

  for (const sentence of sentences) {
    const sentTokens = estimateTokens(sentence);

    // Single sentence exceeds chunk size — hard split it
    if (sentTokens > chunkSize) {
      if (buffer.length > 0) flush([]);
      const words = sentence.split(' ');
      let wordBuffer: string[] = [];
      let wordTokens = 0;
      for (const word of words) {
        wordBuffer.push(word);
        wordTokens += estimateTokens(word + ' ');
        if (wordTokens >= chunkSize) {
          const content = wordBuffer.join(' ').trim();
          chunks.push({
            content,
            chunkIndex,
            tokenCount: estimateTokens(content),
            metadata: { ...baseMetadata, chunkIndex, hardSplit: true },
          });
          chunkIndex++;
          wordBuffer = [];
          wordTokens = 0;
        }
      }
      if (wordBuffer.length > 0) {
        buffer = [wordBuffer.join(' ')];
        bufferTokens = estimateTokens(buffer[0]);
      }
      continue;
    }

    if (bufferTokens + sentTokens > chunkSize && buffer.length > 0) {
      // Calculate overlap: take sentences from end of buffer
      const overlapSentences: string[] = [];
      let overlapTokens = 0;
      for (let i = buffer.length - 1; i >= 0; i--) {
        const t = estimateTokens(buffer[i]);
        if (overlapTokens + t > overlap) break;
        overlapSentences.unshift(buffer[i]);
        overlapTokens += t;
      }
      flush(overlapSentences);
    }

    buffer.push(sentence);
    bufferTokens += sentTokens;
  }

  // Flush remaining
  if (buffer.length > 0) flush([]);

  return chunks;
}
