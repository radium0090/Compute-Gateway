import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

import {
  ProviderStreamFailure,
  providerSupportsChatRequest,
} from '@rax-digital/domain';
import type {
  CanonicalChatChunk,
  CanonicalChatRequest,
  CanonicalFinishReason,
  ProviderAdapter,
  ProviderCallContext,
  ProviderCallResult,
  ProviderCapabilities,
  ProviderError,
  ProviderStreamCallResult,
} from '@rax-digital/domain';

const UsageSchema = Type.Object({
  promptTokenCount: Type.Integer({ minimum: 0 }),
  candidatesTokenCount: Type.Optional(Type.Integer({ minimum: 0 })),
  totalTokenCount: Type.Integer({ minimum: 0 }),
});

const ContentSchema = Type.Object({
  role: Type.Optional(Type.Literal('model')),
  parts: Type.Optional(
    Type.Array(
      Type.Union([
        Type.Object({ text: Type.String() }),
        Type.Object({
          functionCall: Type.Object({
            id: Type.Optional(Type.String()),
            name: Type.String(),
            args: Type.Record(Type.String(), Type.Unknown()),
          }),
        }),
      ]),
    ),
  ),
});

const CandidateSchema = Type.Object({
  content: Type.Optional(ContentSchema),
  finishReason: Type.Optional(Type.String()),
});

const ResponseSchema = Type.Object({
  candidates: Type.Optional(Type.Array(CandidateSchema, { maxItems: 1 })),
  usageMetadata: UsageSchema,
  promptFeedback: Type.Optional(
    Type.Object({ blockReason: Type.Optional(Type.String()) }),
  ),
});

const StreamResponseSchema = Type.Object({
  candidates: Type.Optional(Type.Array(CandidateSchema, { maxItems: 1 })),
  usageMetadata: Type.Optional(UsageSchema),
  promptFeedback: Type.Optional(
    Type.Object({ blockReason: Type.Optional(Type.String()) }),
  ),
});

const apiKeyFailureReasons = new Set([
  'API_KEY_ANDROID_APP_BLOCKED',
  'API_KEY_HTTP_REFERRER_BLOCKED',
  'API_KEY_INVALID',
  'API_KEY_IOS_APP_BLOCKED',
  'API_KEY_IP_ADDRESS_BLOCKED',
  'API_KEY_SERVICE_BLOCKED',
]);

const apiKeyFailureMessages = new Set([
  'API key not valid. Please pass a valid API key.',
  'Your API key was reported as leaked. Please use another API key.',
]);

const maxErrorResponseBytes = 16_384;
const smallFlashOutputBudget = 256;

export interface GeminiAdapterOptions {
  readonly id: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly models: Readonly<Record<string, ProviderCapabilities>>;
  readonly fetchImplementation?: typeof fetch;
  readonly maxResponseBytes?: number;
  readonly maxStreamEventBytes?: number;
}

const invalidBody = Symbol('invalid-provider-body');

async function readJsonBounded(
  response: Response,
  maxBytes: number,
): Promise<unknown> {
  if (response.body === null) return invalidBody;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const read = await reader.read();
      if (read.done) break;
      const value: unknown = read.value;
      if (!(value instanceof Uint8Array)) return invalidBody;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        return invalidBody;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    ) as unknown;
  } catch {
    return invalidBody;
  } finally {
    reader.releaseLock();
  }
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (value === null || !/^\d+$/.test(value)) return undefined;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type GoogleErrorKind = 'authentication' | 'precondition' | null;

function googleErrorKind(value: unknown): GoogleErrorKind {
  if (!isRecord(value) || !isRecord(value.error)) return null;
  const message = value.error.message;
  if (
    typeof message === 'string' &&
    apiKeyFailureMessages.has(message.trim())
  ) {
    return 'authentication';
  }
  const details = value.error.details;
  if (
    Array.isArray(details) &&
    details.some((detail: unknown) => {
      if (!isRecord(detail)) return false;
      const reason = detail.reason;
      return (
        detail['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo' &&
        typeof reason === 'string' &&
        apiKeyFailureReasons.has(reason)
      );
    })
  ) {
    return 'authentication';
  }
  return value.error.status === 'FAILED_PRECONDITION' ? 'precondition' : null;
}

async function statusError(response: Response): Promise<ProviderError> {
  const googleError =
    response.status === 400
      ? googleErrorKind(await readJsonBounded(response, maxErrorResponseBytes))
      : null;
  if (response.status !== 400) await cancelResponse(response);
  if (
    response.status === 401 ||
    response.status === 403 ||
    googleError === 'authentication'
  ) {
    return {
      class: 'authentication',
      code: 'provider_authentication_failed',
      retryable: false,
    };
  }
  if (googleError === 'precondition') {
    return {
      class: 'authentication',
      code: 'provider_configuration_failed',
      retryable: false,
    };
  }
  if (response.status === 408 || response.status === 504) {
    return { class: 'timeout', code: 'provider_timeout', retryable: true };
  }
  if (response.status === 429) {
    const retryAfter = retryAfterSeconds(response);
    return {
      class: 'rate_limit',
      code: 'provider_rate_limited',
      retryable: true,
      ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }),
    };
  }
  if (response.status >= 500) {
    return {
      class: 'unavailable',
      code: 'provider_unavailable',
      retryable: true,
    };
  }
  return {
    class: 'request',
    code: 'provider_rejected_request',
    retryable: false,
  };
}

function connectionError(signal: AbortSignal): ProviderError {
  return signal.aborted
    ? { class: 'timeout', code: 'provider_timeout', retryable: true }
    : {
        class: 'unavailable',
        code: 'provider_connection_failed',
        retryable: true,
      };
}

class ProviderConnectTimeoutError extends Error {}

async function fetchWithConnectTimeout(
  implementation: typeof fetch,
  input: string,
  init: RequestInit,
  context: ProviderCallContext,
): Promise<Response> {
  if (context.connectTimeoutMs === undefined) {
    return implementation(input, { ...init, signal: context.signal });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new ProviderConnectTimeoutError());
  }, context.connectTimeoutMs);
  timer.unref();
  try {
    return await implementation(input, {
      ...init,
      signal: AbortSignal.any([context.signal, controller.signal]),
    });
  } catch (error: unknown) {
    if (controller.signal.reason instanceof ProviderConnectTimeoutError) {
      throw controller.signal.reason;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function connectTimeoutError(): ProviderError {
  return {
    class: 'timeout',
    code: 'provider_connect_timeout',
    retryable: true,
  };
}

function requestError(code: string): ProviderError {
  return { class: 'request', code, retryable: false };
}

async function cancelResponse(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Cleanup is best-effort and must not replace the classified error.
  }
}

function finishReason(value: string | undefined): CanonicalFinishReason {
  switch (value) {
    case 'STOP':
      return 'stop';
    case 'MAX_TOKENS':
      return 'length';
    case 'SAFETY':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
    case 'IMAGE_SAFETY':
    case 'IMAGE_PROHIBITED_CONTENT':
    case 'IMAGE_RECITATION':
    case 'RECITATION':
    case 'LANGUAGE':
    case 'ESCALATION':
      return 'content_filter';
    case 'MALFORMED_FUNCTION_CALL':
    case 'UNEXPECTED_TOOL_CALL':
    case 'TOO_MANY_TOOL_CALLS':
      return 'tool_calls';
    case undefined:
      return null;
    default:
      return null;
  }
}

function contentText(candidate: typeof CandidateSchema.static): string | null {
  const parts = candidate.content?.parts;
  if (parts === undefined || parts.length === 0) {
    const normalizedFinish = finishReason(candidate.finishReason);
    return normalizedFinish === 'content_filter' ||
      normalizedFinish === 'length'
      ? ''
      : null;
  }
  return parts
    .filter((part) => 'text' in part)
    .map((part) => part.text)
    .join('');
}

function toolCalls(candidate: typeof CandidateSchema.static) {
  return (candidate.content?.parts ?? [])
    .filter((part) => 'functionCall' in part)
    .map((part, index) => ({
      id: part.functionCall.id ?? `call_rcg_${String(index)}`,
      type: 'function' as const,
      function: {
        name: part.functionCall.name,
        arguments: JSON.stringify(part.functionCall.args),
      },
    }));
}

function normalizedUsage(usage: typeof UsageSchema.static) {
  return {
    promptTokens: usage.promptTokenCount,
    completionTokens: usage.candidatesTokenCount ?? 0,
    totalTokens: usage.totalTokenCount,
  };
}

function thinkingConfig(maxTokens: number | undefined, providerModel: string) {
  if (maxTokens === undefined) return undefined;
  // Gemini 2.5 Flash uses a numerical budget and supports disabling thinking.
  if (/^gemini-2\.5-flash(?:$|-)/.test(providerModel)) {
    return { thinkingBudget: 0 };
  }
  // Gemini 3.5 Flash is served by 3.6 Flash upstream. With a small explicit
  // cap, default thinking can consume the budget before any visible text or
  // tool call. Keep the cap; leave larger and uncapped requests at Google's
  // default so the fast path does not change their reasoning depth.
  if (
    maxTokens <= smallFlashOutputBudget &&
    (providerModel === 'gemini-3.5-flash' ||
      providerModel === 'gemini-3.6-flash')
  ) {
    return { thinkingLevel: 'MINIMAL' };
  }
  return undefined;
}

function buildRequestBody(
  request: CanonicalChatRequest,
  providerModel: string,
): { readonly ok: true; readonly body: string } | { readonly ok: false } {
  const system: string[] = [];
  const contents: {
    role: 'user' | 'model';
    parts: readonly Record<string, unknown>[];
  }[] = [];
  const functionNames = new Map<string, string>();
  let conversationStarted = false;
  for (const message of request.messages) {
    if (message.role === 'system' || message.role === 'developer') {
      if (conversationStarted) return { ok: false };
      system.push(message.content);
    } else if (message.role === 'tool') {
      conversationStarted = true;
      const name = functionNames.get(message.toolCallId);
      if (name === undefined) return { ok: false };
      let response: unknown;
      try {
        response = JSON.parse(message.content) as unknown;
      } catch {
        response = { result: message.content };
      }
      if (!isRecord(response)) response = { result: response };
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: message.toolCallId,
              name,
              response,
            },
          },
        ],
      });
    } else if (message.role === 'assistant') {
      conversationStarted = true;
      const parts: Record<string, unknown>[] = [];
      if (message.content !== null && message.content.length > 0) {
        parts.push({ text: message.content });
      }
      for (const toolCall of message.toolCalls ?? []) {
        let args: unknown;
        try {
          args = JSON.parse(toolCall.function.arguments) as unknown;
        } catch {
          return { ok: false };
        }
        if (!isRecord(args)) return { ok: false };
        functionNames.set(toolCall.id, toolCall.function.name);
        parts.push({
          functionCall: {
            id: toolCall.id,
            name: toolCall.function.name,
            args,
          },
        });
      }
      if (parts.length === 0) return { ok: false };
      contents.push({ role: 'model', parts });
    } else {
      conversationStarted = true;
      contents.push({
        role: 'user',
        parts: [{ text: message.content }],
      });
    }
  }
  if (contents.length === 0) return { ok: false };
  const thinking = thinkingConfig(request.maxTokens, providerModel);
  const generationConfig = {
    candidateCount: 1,
    ...(request.temperature === undefined
      ? {}
      : { temperature: request.temperature }),
    ...(request.topP === undefined ? {} : { topP: request.topP }),
    ...(request.maxTokens === undefined
      ? {}
      : { maxOutputTokens: request.maxTokens }),
    ...(thinking === undefined ? {} : { thinkingConfig: thinking }),
    ...(request.stop === undefined
      ? {}
      : {
          stopSequences:
            typeof request.stop === 'string' ? [request.stop] : request.stop,
        }),
    ...(request.responseFormat?.type === 'json_object'
      ? { responseMimeType: 'application/json' }
      : {}),
    ...(request.responseFormat?.type === 'json_schema'
      ? {
          responseMimeType: 'application/json',
          responseJsonSchema: request.responseFormat.jsonSchema.schema,
        }
      : {}),
  };
  // Gemini permits parallel calls by default but has no equivalent for the
  // OpenAI request's explicit disable switch.
  if (request.parallelToolCalls === false) return { ok: false };
  return {
    ok: true,
    body: JSON.stringify({
      contents,
      ...(system.length === 0
        ? {}
        : { systemInstruction: { parts: [{ text: system.join('\n\n') }] } }),
      generationConfig,
      ...(request.tools === undefined
        ? {}
        : {
            tools: [
              {
                functionDeclarations: request.tools.map((tool) => ({
                  name: tool.function.name,
                  ...(tool.function.description === undefined
                    ? {}
                    : { description: tool.function.description }),
                  // The public contract accepts JSON Schema. Gemini's
                  // `parameters` field is its narrower OpenAPI Schema type,
                  // while `parametersJsonSchema` preserves fields commonly
                  // emitted by Agent SDKs, including additionalProperties.
                  parametersJsonSchema: tool.function.parameters ?? {
                    type: 'object',
                    properties: {},
                  },
                })),
              },
            ],
          }),
      ...(request.toolChoice === undefined
        ? {}
        : {
            toolConfig: {
              functionCallingConfig:
                typeof request.toolChoice === 'string'
                  ? {
                      mode:
                        request.toolChoice === 'required'
                          ? 'ANY'
                          : request.toolChoice.toUpperCase(),
                    }
                  : {
                      mode: 'ANY',
                      allowedFunctionNames: [request.toolChoice.function.name],
                    },
            },
          }),
    }),
  };
}

function streamFailure(
  error: ProviderError = {
    class: 'protocol',
    code: 'provider_invalid_stream',
    retryable: true,
  },
): ProviderStreamFailure {
  return new ProviderStreamFailure(error);
}

function parseSseData(
  event: string,
): typeof StreamResponseSchema.static | null {
  const data = event
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n');
  if (data.length === 0) return null;
  let value: unknown;
  try {
    value = JSON.parse(data) as unknown;
  } catch {
    throw streamFailure();
  }
  if (!Value.Check(StreamResponseSchema, value)) throw streamFailure();
  return value;
}

interface StreamState {
  roleSent: boolean;
  terminalSeen: boolean;
  toolCallSeen: boolean;
}

function handleStreamEvent(
  event: string,
  state: StreamState,
): readonly CanonicalChatChunk[] {
  const value = parseSseData(event);
  if (value === null) return [];
  if (
    value.promptFeedback?.blockReason !== undefined &&
    (value.candidates === undefined || value.candidates.length === 0)
  ) {
    throw streamFailure({
      class: 'policy',
      code: 'provider_content_blocked',
      retryable: false,
    });
  }
  const candidate = value.candidates?.[0];
  const chunks: CanonicalChatChunk[] = [];
  if (candidate !== undefined) {
    const calls = toolCalls(candidate);
    state.toolCallSeen ||= calls.length > 0;
    // Gemini can send STOP separately from the function call, with no content.
    const finishedToolCalls =
      candidate.finishReason === 'STOP' && state.toolCallSeen;
    const text = contentText(candidate) ?? (finishedToolCalls ? '' : null);
    if (text === null) throw streamFailure();
    const delta = {
      ...(!state.roleSent ? { role: 'assistant' as const } : {}),
      ...(text.length === 0 ? {} : { content: text }),
      ...(calls.length === 0
        ? {}
        : {
            toolCalls: calls.map((call, index) => ({
              index,
              id: call.id,
              type: call.type,
              function: call.function,
            })),
          }),
    };
    state.roleSent = true;
    if (candidate.finishReason !== undefined) state.terminalSeen = true;
    chunks.push({
      choice: {
        delta,
        finishReason: finishedToolCalls
          ? 'tool_calls'
          : finishReason(candidate.finishReason),
      },
      ...(value.usageMetadata === undefined
        ? {}
        : {
            usage: {
              ...normalizedUsage(value.usageMetadata),
            },
          }),
    });
  } else if (value.usageMetadata !== undefined) {
    chunks.push({
      usage: {
        ...normalizedUsage(value.usageMetadata),
      },
    });
  } else {
    throw streamFailure();
  }
  return chunks;
}

/** Direct HTTP adapter for Gemini's GenerateContent API. */
export class GeminiAdapter implements ProviderAdapter {
  public readonly id: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly models: Readonly<Record<string, ProviderCapabilities>>;
  private readonly fetchImplementation: typeof fetch;
  private readonly maxResponseBytes: number;
  private readonly maxStreamEventBytes: number;

  public constructor(options: GeminiAdapterOptions) {
    this.id = options.id;
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.apiKey = options.apiKey;
    this.models = options.models;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.maxResponseBytes = options.maxResponseBytes ?? 2_097_152;
    this.maxStreamEventBytes = options.maxStreamEventBytes ?? 1_048_576;
  }

  public capabilities(model: string): ProviderCapabilities | null {
    return this.models[model] ?? null;
  }

  public async createChatCompletion(
    request: CanonicalChatRequest,
    context: ProviderCallContext,
  ): Promise<ProviderCallResult> {
    const capabilities = this.capabilities(context.providerModel);
    if (capabilities === null) {
      return {
        ok: false,
        error: requestError('provider_model_not_configured'),
      };
    }
    if (!providerSupportsChatRequest(capabilities, request, false)) {
      return {
        ok: false,
        error: requestError('provider_parameter_unsupported'),
      };
    }
    const translated = buildRequestBody(request, context.providerModel);
    if (!translated.ok) {
      return {
        ok: false,
        error: requestError('provider_parameter_unsupported'),
      };
    }
    let response: Response;
    try {
      response = await fetchWithConnectTimeout(
        this.fetchImplementation,
        `${this.baseUrl}/models/${encodeURIComponent(context.providerModel)}:generateContent`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: translated.body,
        },
        context,
      );
    } catch (error: unknown) {
      return {
        ok: false,
        error:
          error instanceof ProviderConnectTimeoutError
            ? connectTimeoutError()
            : connectionError(context.signal),
      };
    }
    if (!response.ok) {
      return { ok: false, error: await statusError(response) };
    }
    const body = await readJsonBounded(response, this.maxResponseBytes);
    if (body === invalidBody || !Value.Check(ResponseSchema, body)) {
      return this.protocolError();
    }
    const candidate = body.candidates?.[0];
    if (
      candidate === undefined &&
      body.promptFeedback?.blockReason !== undefined
    ) {
      return {
        ok: true,
        response: {
          content: '',
          finishReason: 'content_filter',
          usage: {
            ...normalizedUsage(body.usageMetadata),
          },
        },
      };
    }
    if (candidate === undefined) return this.protocolError();
    const text = contentText(candidate);
    if (text === null) return this.protocolError();
    const calls = toolCalls(candidate);
    return {
      ok: true,
      response: {
        content: text.length === 0 && calls.length > 0 ? null : text,
        ...(calls.length === 0 ? {} : { toolCalls: calls }),
        finishReason:
          calls.length > 0
            ? 'tool_calls'
            : finishReason(candidate.finishReason),
        usage: {
          ...normalizedUsage(body.usageMetadata),
        },
      },
    };
  }

  public async streamChatCompletion(
    request: CanonicalChatRequest,
    context: ProviderCallContext,
  ): Promise<ProviderStreamCallResult> {
    const capabilities = this.capabilities(context.providerModel);
    if (
      capabilities === null ||
      !providerSupportsChatRequest(capabilities, request, true)
    ) {
      return {
        ok: false,
        error: requestError('provider_streaming_not_configured'),
      };
    }
    const translated = buildRequestBody(request, context.providerModel);
    if (!translated.ok) {
      return {
        ok: false,
        error: requestError('provider_parameter_unsupported'),
      };
    }
    let response: Response;
    try {
      response = await fetchWithConnectTimeout(
        this.fetchImplementation,
        `${this.baseUrl}/models/${encodeURIComponent(context.providerModel)}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: {
            accept: 'text/event-stream',
            'content-type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: translated.body,
        },
        context,
      );
    } catch (error: unknown) {
      return {
        ok: false,
        error:
          error instanceof ProviderConnectTimeoutError
            ? connectTimeoutError()
            : connectionError(context.signal),
      };
    }
    if (!response.ok) {
      return { ok: false, error: await statusError(response) };
    }
    if (
      response.body === null ||
      !response.headers
        .get('content-type')
        ?.toLowerCase()
        .includes('text/event-stream')
    ) {
      await cancelResponse(response);
      return this.streamProtocolError();
    }
    return {
      ok: true,
      stream: this.parseEventStream(response.body, context.signal),
    };
  }

  private async *parseEventStream(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
  ): AsyncIterable<CanonicalChatChunk> {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const state: StreamState = {
      roleSent: false,
      terminalSeen: false,
      toolCallSeen: false,
    };
    let buffer = '';
    let sourceEnded = false;
    try {
      for (;;) {
        const read = await reader.read().catch(() => {
          throw streamFailure(connectionError(signal));
        });
        if (read.done) {
          sourceEnded = true;
          try {
            buffer += decoder.decode();
          } catch {
            throw streamFailure();
          }
          break;
        }
        try {
          buffer += decoder.decode(read.value, { stream: true });
        } catch {
          throw streamFailure();
        }
        for (;;) {
          const separator = /\r?\n\r?\n/.exec(buffer);
          if (separator?.index === undefined) break;
          const event = buffer.slice(0, separator.index);
          buffer = buffer.slice(separator.index + separator[0].length);
          if (Buffer.byteLength(event, 'utf8') > this.maxStreamEventBytes) {
            throw streamFailure();
          }
          for (const chunk of handleStreamEvent(event, state)) yield chunk;
          if (state.terminalSeen) return;
        }
        if (Buffer.byteLength(buffer, 'utf8') > this.maxStreamEventBytes) {
          throw streamFailure();
        }
      }
      if (buffer.trim().length > 0) {
        for (const chunk of handleStreamEvent(buffer, state)) yield chunk;
      }
      if (!state.terminalSeen) throw streamFailure();
    } finally {
      if (!sourceEnded) {
        try {
          await reader.cancel();
        } catch {
          // Cancellation is best-effort after completion or typed failure.
        }
      }
      reader.releaseLock();
    }
  }

  private protocolError(): ProviderCallResult {
    return {
      ok: false,
      error: {
        class: 'protocol',
        code: 'provider_invalid_response',
        retryable: true,
      },
    };
  }

  private streamProtocolError(): ProviderStreamCallResult {
    return {
      ok: false,
      error: {
        class: 'protocol',
        code: 'provider_invalid_stream',
        retryable: true,
      },
    };
  }
}
