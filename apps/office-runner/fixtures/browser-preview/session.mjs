import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createBrowserHandoff } from '../../dist/browser-handoff.js';
import { createSummaryReader } from '../../dist/browser-summary-reader.js';
import { createOfficeMcpSession } from '../../dist/office-tools.js';
import { openStore, dashboard } from './store.mjs';

// Local fixture, never linked into the public Gateway. Consent is scoped to
// this single mock task. The MCP client never sees the owner view or controls.
export async function createSession(browser, field) {
  if (!['order-summary', 'inventory-summary'].includes(field))
    throw new Error('Unsupported task');
  const page = await openStore(browser);
  const id = randomUUID();
  const expiresAt = Date.now() + 300_000;
  const grant = Object.freeze({
    tenant: randomUUID(),
    owner: randomUUID(),
    task: id,
    step: 0,
    lease: randomUUID(),
    expiresAt,
    target: dashboard,
    field,
  });
  const stop = new AbortController();
  const allowed = async () => !stop.signal.aborted && Date.now() < expiresAt;
  const handoff = createBrowserHandoff(grant, {
    now: Date.now,
    allowed,
    revoked: stop.signal,
    browser: createSummaryReader(page),
  });
  const server = createOfficeMcpSession({
    binding: { ...grant, role: 'researcher', browser: grant },
    browserWorker: handoff.worker,
    allowed,
  });
  const client = new Client({ name: 'office-read-preview', version: '0.1.0' });
  const [incoming, outgoing] = InMemoryTransport.createLinkedPair();
  let state = 'login';
  let closing;
  function close() {
    if (!closing) {
      state = 'closed';
      stop.abort();
      closing = Promise.allSettled([
        client.close(),
        server.close(),
        handoff.close(),
      ]);
    }
    return closing;
  }
  async function view() {
    // A fixed synthetic screen for the owner only, never part of MCP evidence.
    if (!(await allowed()) || page.isClosed()) throw new Error('Expired');
    const image = await page.screenshot({ type: 'png', timeout: 3000 });
    return { id, field, expiresAt, state, image: image.toString('base64') };
  }
  async function signIn() {
    if (state !== 'login') throw new Error('Not at login');
    state = 'opening';
    await page
      .getByRole('link', { name: '以店主身份进入 →' })
      .click({ timeout: 3000 });
    if (page.url() !== dashboard || (await client.listTools()).tools.length)
      throw new Error('Unexpected access');
    state = 'review';
    return view();
  }
  async function approve() {
    if (state !== 'review' || !handoff.confirm(grant))
      throw new Error('No consent');
    state = 'reading';
    const name = 'read_browser_summary';
    const { tools } = await client.listTools();
    if (tools.length !== 1 || tools[0].name !== name)
      throw new Error('Invalid scope');
    const result = await client.callTool({ name });
    if (
      result.isError ||
      result.content?.[0]?.type !== 'text' ||
      !page.isClosed() ||
      !(await allowed())
    )
      throw new Error('Read refused');
    const { evidence } = JSON.parse(result.content[0].text);
    if (
      evidence?.kind !== 'untrusted_text' ||
      typeof evidence.text !== 'string'
    )
      throw new Error('Invalid result');
    return { state: 'done', field, text: evidence.text };
  }
  try {
    await server.connect(outgoing);
    await client.connect(incoming);
    if ((await client.listTools()).tools.length)
      throw new Error('Unexpected access');
    return { id, expiresAt, view, signIn, approve, close };
  } catch (error) {
    await close();
    throw error;
  }
}
