import { runPublicLookup } from './public-lookup.js';

/**
 * Live public-source probe only. No LLM credential, customer chat, or stored
 * conversation is used. Does not represent a Console acceptance test.
 */
async function main(): Promise<void> {
  const signal = AbortSignal.timeout(10_000);
  const first = await runPublicLookup(
    { name: 'weather_forecast', args: { location: 'osaka', day: 'tomorrow' } },
    { signal },
  );
  if (first.status !== 'ok' || !('areaContext' in first)) {
    process.exitCode = 1;
    process.stdout.write('Could not verify the initial Osaka forecast.\n');
    return;
  }
  // Simulate a follow-up tool call for “today” with no repeated location.
  const followUp = await runPublicLookup(
    { name: 'weather_forecast', args: { day: 'today' } },
    { signal, priorWeather: first.areaContext },
  );
  const pair = [first, followUp];
  const receipt = pair.map((result) => {
    if (result.status !== 'ok' || !('forecast' in result)) {
      process.exitCode = 1;
      return { status: result.status };
    }
    const { date, area, issuedAt, rain, source } = result.forecast;
    return {
      status: result.status,
      date,
      area,
      issuedAt,
      rainWindows: rain.length,
      source: source.url,
    };
  });
  process.stdout.write(JSON.stringify(receipt) + '\n');
}

await main();
