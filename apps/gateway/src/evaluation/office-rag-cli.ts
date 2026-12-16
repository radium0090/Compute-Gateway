import { readOfficeEmbeddingTarget } from '@rax-digital/config';

import { OfficeEmbeddingClient } from '../office-semantic-adapters.js';
import { probeOfficeRag } from './office-rag-probe.js';

const target = readOfficeEmbeddingTarget(process.env, true);
const url = URL.parse(target.officeEmbeddingUrl ?? '');
const key = process.env.RCG_OFFICE_EMBEDDING_API_KEY;
const model = target.officeEmbeddingModel;
const dimensions = target.officeEmbeddingDimensions;

if (
  process.argv.length !== 3 ||
  process.argv[2] !== '--live' ||
  url?.protocol !== 'https:' ||
  url.username ||
  url.password ||
  url.search ||
  url.hash ||
  !url.pathname.endsWith('/embeddings') ||
  !key ||
  !model ||
  dimensions === undefined ||
  !Number.isInteger(dimensions) ||
  dimensions < 2 ||
  dimensions > 3_072
) {
  process.stderr.write(
    'Requires --live and a dedicated Office embedding API key. Custom profiles require an endpoint, model and dimensions. Only synthetic fixtures are sent.\n',
  );
  process.exitCode = 2;
} else {
  try {
    const report = await probeOfficeRag(
      new OfficeEmbeddingClient({ url: url.href, key, model, dimensions }),
    );
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.passed ? 0 : 1;
  } catch {
    process.stderr.write(
      'Office semantic probe failed; provider data and credentials were not printed.\n',
    );
    process.exitCode = 1;
  }
}
