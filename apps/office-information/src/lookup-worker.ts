import { runPublicLookup } from './public-lookup.js';

/** Run one fixed-capability request. Never receive conversation history,
 * tenant identifiers, provider credentials, or user files over stdin. */
async function main() {
  try {
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      if (typeof chunk !== 'string' || input.length + chunk.length > 2_000)
        throw new Error('invalid input envelope');
      input += chunk;
    }
    const call: unknown = JSON.parse(input);
    const authorizedSearchKey = process.env.RCG_OFFICE_PUBLIC_SEARCH_KEY;
    const result = await runPublicLookup(call, {
      signal: AbortSignal.timeout(4_500),
      ...(authorizedSearchKey === undefined ? {} : { authorizedSearchKey }),
    });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch {
    process.stdout.write('{"status":"invalid"}\n');
  }
}

await main();
