/** Return only bounded, typed data from allowlisted HTTPS adapters. */
export interface InformationFailure {
  readonly status: 'invalid' | 'disabled' | 'unavailable' | 'no_data';
}

export function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

export function label(value: unknown, max: number): string {
  return typeof value === 'string'
    ? Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim())
        .slice(0, max)
        .join('')
    : '';
}

export async function fetchInformation(
  fetcher: typeof fetch,
  url: URL,
  signal: AbortSignal,
  headers: Record<string, string> = {},
): Promise<{ readonly json: unknown } | undefined> {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
  try {
    budget.throwIfAborted();
    const response = await fetcher(url, {
      redirect: 'error',
      headers: { accept: 'application/json', ...headers },
      signal: budget,
    });
    if (
      !response.ok ||
      !/\bapplication\/json\b/iu.test(
        response.headers.get('content-type') ?? '',
      )
    ) {
      await response.body?.cancel();
      return undefined;
    }
    const reader = response.body?.getReader();
    if (reader === undefined) return undefined;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let json = '';
    try {
      for (;;) {
        budget.throwIfAborted();
        const next = await reader.read();
        if (next.done) break;
        const chunk: unknown = next.value;
        if (!(chunk instanceof Uint8Array)) return undefined;
        bytes += chunk.byteLength;
        if (bytes > 96 * 1024) return undefined;
        json += decoder.decode(chunk, { stream: true });
      }
      budget.throwIfAborted();
      json += decoder.decode();
      return { json: JSON.parse(json) as unknown };
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  } catch {
    // Raw upstream bodies and errors can include the query or credentials.
    return undefined;
  }
}
