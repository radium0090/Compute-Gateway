import { createHash, randomBytes } from 'node:crypto';

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import type {
  OfficeKnowledgeGrantRepository,
  OfficeKnowledgeScope,
} from '@rax-digital/domain';

import { createOfficeMcpSession } from './office-tools.js';

export const officeKnowledgeMcpPath = '/internal/office-knowledge';
export const officeKnowledgeCredential =
  /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;

function digest(credential: string) {
  return createHash('sha256').update(credential).digest('hex');
}

/** Issuance is not a network route. Only an authenticated control-plane
 * caller may supply the confirmed owner/project and live step lease. */
export async function issueOfficeKnowledgeCredential(
  store: OfficeKnowledgeGrantRepository,
  input: OfficeKnowledgeScope & { readonly lease: string },
) {
  const credential = randomBytes(32).toString('base64url');
  const fingerprint = digest(credential);
  if (!(await store.issue({ ...input, digest: fingerprint }))) return undefined;
  return { credential, fingerprint };
}

export function parseOfficeKnowledgeEndpoint(raw: string): URL | undefined {
  const url = URL.parse(raw);
  if (
    url?.pathname !== officeKnowledgeMcpPath ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  )
    return undefined;
  return url;
}

function reject(status: number) {
  return new Response(null, {
    status,
    headers: {
      'cache-control': 'no-store',
      ...(status === 405 ? { allow: 'POST' } : {}),
    },
  });
}

/** For a private broker only: never mount this in the public Gateway routes.
 * The standard HTTP MCP transport is stateless; the PostgreSQL task grant
 * enforces credentials, expiry, revocation and a shared tool-read budget. */
export function createOfficeKnowledgeHandler(options: {
  readonly endpoint: string;
  readonly grants: Pick<OfficeKnowledgeGrantRepository, 'current' | 'search'>;
}) {
  const endpoint = parseOfficeKnowledgeEndpoint(options.endpoint);
  if (!endpoint) throw new Error('Invalid private Office MCP endpoint');
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (
      url.origin !== endpoint.origin ||
      url.pathname !== endpoint.pathname ||
      url.search
    )
      return reject(404);
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== endpoint.origin) return reject(403);
    if (request.method !== 'POST') return reject(405);
    const header = request.headers.get('authorization');
    const credential = header?.startsWith('Bearer ') ? header.slice(7) : '';
    if (!officeKnowledgeCredential.test(credential)) return reject(401);
    const key = digest(credential);
    try {
      const scope = await options.grants.current(key);
      if (!scope) return reject(401);
      const session = createOfficeMcpSession({
        binding: {
          tenant: scope.tenant,
          owner: scope.owner,
          task: scope.task,
          step: scope.step,
          role: scope.role,
          library: scope.project,
          expiresAt: scope.expiresAt.getTime(),
        },
        async allowed(binding, name, signal) {
          if (name !== 'search_knowledge' || signal.aborted) return false;
          const active = await options.grants.current(key);
          return (
            active !== null &&
            active.tenant === binding.tenant &&
            active.owner === binding.owner &&
            active.task === binding.task &&
            active.step === binding.step &&
            active.role === binding.role &&
            active.project === binding.library
          );
        },
        async knowledgeSearch(_tenant, _owner, _project, query, signal) {
          signal.throwIfAborted();
          const hits = await options.grants.search(key, query);
          if (!hits)
            throw new Error('Read authorization or allowance exhausted');
          signal.throwIfAborted();
          return hits;
        },
      });
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
        maxRequestBodySize: 4_096,
      });
      try {
        await session.connect(transport);
        const result = await transport.handleRequest(request);
        const headers = new Headers(result.headers);
        headers.set('cache-control', 'no-store');
        return new Response(result.body, { status: result.status, headers });
      } finally {
        await session.close();
      }
    } catch {
      // Do not return a database error, project name, credential or query.
      return reject(503);
    }
  };
}
