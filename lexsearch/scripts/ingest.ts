#!/usr/bin/env ts-node
/**
 * ingest.ts — CLI script to ingest documents into LexSearch
 *
 * Usage:
 *   npx ts-node scripts/ingest.ts ./data/sample-docs/contract.pdf
 *   npx ts-node scripts/ingest.ts ./data/sample-docs/   # ingest entire directory
 */

import * as path from 'path';
import * as fs from 'fs';
import * as dotenv from 'dotenv';

dotenv.config();

// Need to add src to path for imports
process.chdir(path.join(__dirname, '..'));

async function main() {
  const { ingestFile } = await import('../src/ingestion/pipeline');
  const { parseDirectory } = await import('../src/ingestion/parser');

  const target = process.argv[2];
  if (!target) {
    console.error('Usage: npx ts-node scripts/ingest.ts <file-or-directory>');
    process.exit(1);
  }

  const absolutePath = path.resolve(target);

  if (!fs.existsSync(absolutePath)) {
    console.error(`Path not found: ${absolutePath}`);
    process.exit(1);
  }

  const stat = fs.statSync(absolutePath);

  if (stat.isDirectory()) {
    console.log(`Ingesting directory: ${absolutePath}`);
    const { ingestParsed } = await import('../src/ingestion/pipeline');
    const docs = await parseDirectory(absolutePath);
    let success = 0;
    for (const doc of docs) {
      try {
        await ingestParsed(doc);
        success++;
      } catch (err) {
        console.error(`Failed to ingest "${doc.title}": ${(err as Error).message}`);
      }
    }
    console.log(`\n✓ Ingested ${success}/${docs.length} documents`);
  } else {
    await ingestFile(absolutePath);
  }

  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
