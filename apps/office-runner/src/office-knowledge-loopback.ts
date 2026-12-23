import { createServer, type IncomingMessage } from 'node:http';

import type { OfficeKnowledgeGrantRepository } from '@rax-digital/domain';

import {
  createOfficeKnowledgeHandler,
  officeKnowledgeMcpPath,
} from './office-knowledge-http.js';

async function readBody(request: IncomingMessage) {
  const body: Uint8Array[] = [];
  let bytes = 0;
  for await (const part of request as AsyncIterable<unknown>) {
    if (!(part instanceof Uint8Array)) return undefined;
    bytes += part.byteLength;
    if (bytes > 4_096) return undefined;
    body.push(part);
  }
  return Buffer.concat(body);
}

/** Only the disposable acceptance broker uses this HTTP listener. Hosted
 * traffic must go through a protected internal HTTPS endpoint, not loopback
 * forwarded through the public Caddy or a public tunnel. */
export async function listenOfficeKnowledgeLoopback(
  grants: Pick<OfficeKnowledgeGrantRepository, 'current' | 'search'>,
) {
  const bound: {
    endpoint?: URL;
    handler?: ReturnType<typeof createOfficeKnowledgeHandler>;
  } = {};
  const server = createServer(
    { maxHeaderSize: 8_192, requestTimeout: 10_000 },
    (request, reply) => {
      const handle = bound.handler;
      const local = bound.endpoint;
      void (async () => {
        const path = request.url ?? '';
        if (
          !handle ||
          !local ||
          request.headers.host !== local.host ||
          !path.startsWith('/') ||
          path.startsWith('//')
        ) {
          reply.writeHead(404).end();
          return;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (typeof value === 'string' && name !== 'content-length')
            headers.set(name, value);
        }
        const body =
          request.method === 'POST' ? await readBody(request) : undefined;
        if (request.method === 'POST' && body === undefined) {
          reply.writeHead(413).end();
          return;
        }
        const result = await handle(
          new Request(new URL(path, local), {
            method: request.method ?? 'GET',
            headers,
            ...(body === undefined ? {} : { body }),
          }),
        );
        reply.writeHead(result.status, Object.fromEntries(result.headers));
        reply.end(Buffer.from(await result.arrayBuffer()));
      })().catch(() => {
        if (!reply.headersSent) reply.writeHead(503);
        reply.end();
      });
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Could not bind the Office acceptance broker');
  const endpoint = new URL(
    'http://127.0.0.1:' + String(address.port) + officeKnowledgeMcpPath,
  );
  bound.endpoint = endpoint;
  bound.handler = createOfficeKnowledgeHandler({
    endpoint: endpoint.href,
    grants,
  });
  return {
    endpoint,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        }),
      ),
  };
}
