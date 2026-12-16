import { createHash } from 'node:crypto';

import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { OfficeEmbeddingUnavailable } from '@rax-digital/application';
import type { OfficePassage } from '@rax-digital/domain';

const splitter = new RecursiveCharacterTextSplitter({
  chunkSize: 1_000,
  chunkOverlap: 100,
  keepSeparator: true,
  separators: ['\n\n', '\n', '。', '．', '！', '？', '、', '，', ' ', ''],
});

export async function splitOfficeText(
  text: string,
): Promise<readonly OfficePassage[]> {
  const source = text.replaceAll(/\r\n?/gu, '\n');
  let previous = -1;
  return (await splitter.splitText(source)).map((chunk) => {
    const offset = source.indexOf(chunk, previous + 1);
    if (offset === -1) throw new Error('Office passage has no source location');
    previous = offset;
    // The splitter can reach its UTF-16 fallback on unbroken strings.
    // Keep any split surrogate pair within the same source passage.
    const end = offset + chunk.length;
    const startFix =
      source.charCodeAt(offset) >= 0xdc00 && source.charCodeAt(offset) <= 0xdfff
        ? 1
        : 0;
    const endFix =
      source.charCodeAt(end - 1) >= 0xd800 &&
      source.charCodeAt(end - 1) <= 0xdbff
        ? 1
        : 0;
    return {
      line: (source.slice(0, offset).match(/\n/gu)?.length ?? 0) + 1,
      text: source.slice(offset - startFix, end + endFix),
    };
  });
}

const maximumResponseBytes = 8 * 1024 * 1024;

async function readResponse(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (reader === undefined)
    throw new Error('Office embeddings returned no data');
  try {
    let bytes = 0;
    let body = '';
    const decoder = new TextDecoder();
    let part = await reader.read();
    while (!part.done) {
      const value: unknown = part.value;
      if (!(value instanceof Uint8Array))
        throw new Error('Office embeddings returned an invalid response');
      bytes += value.byteLength;
      if (bytes > maximumResponseBytes) {
        await reader.cancel();
        throw new Error('Office embeddings response exceeded the size limit');
      }
      body += decoder.decode(value, { stream: true });
      part = await reader.read();
    }
    try {
      return JSON.parse(body + decoder.decode()) as unknown;
    } catch {
      throw new Error('Office embeddings returned invalid JSON');
    }
  } finally {
    reader.releaseLock();
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export class OfficeEmbeddingClient {
  public readonly profile: string;
  public readonly host: string;
  public readonly dimensions: number;

  public constructor(
    private readonly config: {
      readonly url: string;
      readonly key: string;
      readonly model: string;
      readonly dimensions: number;
    },
    private readonly fetcher = fetch,
  ) {
    this.dimensions = config.dimensions;
    this.host = new URL(config.url).host;
    this.profile = createHash('sha256')
      .update(
        JSON.stringify([
          config.url,
          config.model,
          config.dimensions,
          'office-split-v1',
        ]),
      )
      .digest('hex');
  }

  public async embed(
    input: readonly string[],
  ): Promise<readonly (readonly number[])[]> {
    const response = await this.fetcher(this.config.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.config.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.config.model,
        input,
        encoding_format: 'float',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new OfficeEmbeddingUnavailable('connection');
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new OfficeEmbeddingUnavailable(
        response.status === 429
          ? 'rate_limit'
          : response.status >= 500 || response.status === 408
            ? 'provider_unavailable'
            : 'provider_rejected',
      );
    }
    const value = await readResponse(response).catch(() => {
      throw new OfficeEmbeddingUnavailable('invalid_response');
    });
    if (
      !record(value) ||
      !Array.isArray(value.data) ||
      value.data.length !== input.length
    ) {
      throw new OfficeEmbeddingUnavailable(
        'invalid_response',
        'Invalid Office embeddings response',
      );
    }
    const indexed = new Map<number, number[]>();
    for (const item of value.data as unknown[]) {
      if (
        !record(item) ||
        typeof item.index !== 'number' ||
        !Number.isInteger(item.index) ||
        item.index < 0 ||
        item.index >= input.length ||
        indexed.has(item.index) ||
        !Array.isArray(item.embedding) ||
        !item.embedding.every(
          (n: unknown): n is number => typeof n === 'number',
        )
      ) {
        throw new OfficeEmbeddingUnavailable(
          'invalid_response',
          'Invalid Office embedding vector',
        );
      }
      indexed.set(item.index, item.embedding);
    }
    return input.map((_, index) => indexed.get(index) ?? []);
  }
}
