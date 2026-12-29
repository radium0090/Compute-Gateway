import type { CustomerUserId, TenantId } from '@rax-digital/domain';

const summaryFields = ['order-summary', 'inventory-summary'] as const;

/** Pinned by the trusted Office scheduler, never by a model or the page. */
export interface BrowserReadGrant {
  readonly tenant: TenantId;
  readonly owner: CustomerUserId;
  readonly task: string;
  readonly step: number;
  readonly lease: string;
  readonly target: string;
  readonly field: (typeof summaryFields)[number];
  readonly expiresAt: number;
}

/** One disposable context. No navigation, cookie, screenshot or script API is exposed to the agent. */
export interface BrowserReadPort {
  /** Read only the approved field. Check the URL in the same document as the read. */
  readSummary(
    target: string,
    field: BrowserReadGrant['field'],
    signal: AbortSignal,
  ): Promise<{ url: string; text: string } | null>;
  close(): Promise<void>;
}

interface Options {
  readonly browser: BrowserReadPort;
  readonly now: () => number;
  readonly allowed: (
    grant: BrowserReadGrant,
    signal: AbortSignal,
  ) => Promise<boolean>;
  readonly revoked: AbortSignal;
}

type Outcome =
  | { status: 'waiting_for_owner' | 'denied' | 'unavailable' }
  | { status: 'completed'; evidence: { kind: 'untrusted_text'; text: string } };

function validTarget(target: string) {
  const url = URL.parse(target);
  return (
    url?.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    target === url.origin + url.pathname
  );
}

/**
 * One short-lived read capability. Keep confirm() on the authenticated owner
 * side; the worker receives only read(). Never persist or replay a handoff.
 */
export function createBrowserHandoff(
  input: BrowserReadGrant,
  options: Options,
) {
  const grant = Object.freeze({ ...input });
  const start = options.now();
  const expiresAt = Math.min(grant.expiresAt, start + 300_000);
  const lifetime = expiresAt - start;
  const controller = new AbortController();
  const { signal } = controller;
  let state: 'waiting' | 'ready' | 'reading' | 'closed' = 'waiting';
  let closing: Promise<boolean> | undefined;
  const deadline = setTimeout(revoke, Math.max(0, lifetime));
  deadline.unref();

  function close(): Promise<boolean> {
    if (closing) return closing;
    state = 'closed';
    clearTimeout(deadline);
    options.revoked.removeEventListener('abort', revoke);
    closing = Promise.resolve()
      .then(() => options.browser.close())
      .then(
        () => true,
        () => false,
      );
    controller.abort();
    return closing;
  }

  function revoke() {
    void close();
  }
  options.revoked.addEventListener('abort', revoke, { once: true });
  const active = () => !signal.aborted && options.now() < expiresAt;
  if (
    options.revoked.aborted ||
    !Number.isSafeInteger(grant.expiresAt) ||
    lifetime <= 0 ||
    !grant.task.trim() ||
    !grant.lease.trim() ||
    !Number.isSafeInteger(grant.step) ||
    grant.step < 0 ||
    !summaryFields.includes(grant.field) ||
    !validTarget(grant.target)
  )
    revoke();

  function confirm(actor: BrowserReadGrant) {
    if (
      state !== 'waiting' ||
      !active() ||
      actor.tenant !== grant.tenant ||
      actor.owner !== grant.owner ||
      actor.task !== grant.task ||
      actor.step !== grant.step ||
      actor.lease !== grant.lease ||
      actor.target !== grant.target ||
      actor.field !== grant.field ||
      actor.expiresAt !== grant.expiresAt
    )
      return false;
    state = 'ready';
    return true;
  }

  const permitted = async () =>
    active() && (await options.allowed(grant, signal)) && active();

  async function read(): Promise<Outcome> {
    if (state === 'waiting' && active()) return { status: 'waiting_for_owner' };
    if (state !== 'ready') return { status: 'denied' };
    state = 'reading';
    try {
      if (!(await permitted())) return { status: 'denied' };
      const result = await options.browser.readSummary(
        grant.target,
        grant.field,
        signal,
      );
      if (result?.url !== grant.target || !(await permitted()))
        return { status: 'denied' };
      const text = result.text.trim();
      if (
        !text ||
        Buffer.byteLength(text) > 2048 ||
        /[\p{Cc}\p{Cf}]/u.test(text)
      )
        return { status: 'unavailable' };
      if (!(await close())) return { status: 'unavailable' };
      if (options.revoked.aborted || options.now() >= expiresAt)
        return { status: 'denied' };
      return {
        status: 'completed',
        evidence: { kind: 'untrusted_text', text },
      };
    } catch {
      return { status: 'unavailable' };
    } finally {
      await close();
    }
  }

  return { confirm, read, close };
}
