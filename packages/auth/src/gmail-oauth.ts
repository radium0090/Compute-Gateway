import { createHash, randomBytes } from 'node:crypto';
import type { TenantId, CustomerUserId } from '@rax-digital/domain';

export interface GmailOAuthOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly consoleOrigin: string;
  readonly fetchImpl?: typeof fetch;
}
export interface GmailSession {
  readonly tenantId: TenantId;
  readonly userId: CustomerUserId;
  /** Server-derived session fingerprint, never a cookie or request field. */
  readonly sessionHash: string;
}
interface Challenge extends GmailSession {
  readonly verifier: string;
  readonly expires: number;
  exchange?: AbortController;
}
type GmailOwner = Pick<GmailSession, 'tenantId' | 'userId'>;
const scope = 'https://www.googleapis.com/auth/gmail.readonly';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const revokeEndpoint = 'https://oauth2.googleapis.com/revoke';
function validToken(input: unknown): input is string {
  return typeof input === 'string' && /^[!-~]{1,4096}$/u.test(input);
}

/**
 * Pending authorizations are intentionally process-local on the single Gateway.
 * Restarting invalidates unfinished challenges. Only the authorization URL goes
 * to the browser. Grants and verifier material never belong in a Console DTO.
 */
export class GmailOAuthClient {
  private readonly callback: string;
  private readonly pending = new Map<string, Challenge>();
  private readonly transport: typeof fetch;
  public constructor(private readonly options: GmailOAuthOptions) {
    const origin = new URL(options.consoleOrigin);
    if (
      origin.protocol !== 'https:' ||
      origin.origin !== options.consoleOrigin ||
      !options.clientId ||
      !options.clientSecret
    )
      throw new Error('Invalid Gmail configuration');
    this.callback = origin.origin + '/console/api/office/gmail/callback';
    this.transport = options.fetchImpl ?? fetch;
  }
  /** Disconnect invalidates pending consent on all devices, even before a grant exists. */
  public cancelPending(owner: GmailOwner): void {
    const now = Date.now();
    for (const [key, entry] of this.pending) {
      if (
        entry.expires <= now ||
        (entry.tenantId === owner.tenantId && entry.userId === owner.userId)
      ) {
        this.pending.delete(key);
        entry.exchange?.abort();
      }
    }
  }

  /** The newest consent attempt supersedes older tabs for the same Office user. */
  public begin(session: GmailSession): string {
    if (!session.sessionHash) throw new Error('Missing session binding');
    this.cancelPending(session);
    if (this.pending.size >= 256)
      throw new Error('Too many pending authorizations');
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    this.pending.set(state, {
      ...session,
      verifier,
      expires: Date.now() + 600000,
    });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: this.options.clientId,
      redirect_uri: this.callback,
      response_type: 'code',
      scope,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'false',
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    return url.href;
  }

  public async complete(
    session: GmailSession,
    state: string,
    code: string | undefined,
  ): Promise<string> {
    const entry = this.pending.get(state);
    if (
      !entry ||
      entry.exchange ||
      entry.tenantId !== session.tenantId ||
      entry.userId !== session.userId ||
      entry.sessionHash !== session.sessionHash
    )
      throw new Error('Invalid Gmail authorization');
    // Mark consumed before I/O but keep the exchange cancellable until it settles.
    entry.exchange = new AbortController();
    try {
      if (entry.expires <= Date.now() || !validToken(code))
        throw new Error('Invalid Gmail authorization');
      const grant = await this.exchange(
        {
          code,
          redirect_uri: this.callback,
          grant_type: 'authorization_code',
          code_verifier: entry.verifier,
        },
        entry.exchange.signal,
      );
      // Even a transport that ignores abort must not return stale credentials.
      if (this.pending.get(state) !== entry || entry.expires <= Date.now())
        throw new Error('Invalid Gmail authorization');
      if (!validToken(grant.refresh_token))
        throw new Error('Gmail offline consent required');
      return grant.refresh_token;
    } finally {
      this.pending.delete(state);
    }
  }

  public async refresh(token: string): Promise<string> {
    if (!validToken(token)) throw new Error('Invalid Gmail credential');
    return (
      await this.exchange({ grant_type: 'refresh_token', refresh_token: token })
    ).access_token;
  }
  /** Local cancellation must not depend on the remote revocation succeeding. */
  public async revoke(owner: GmailOwner, token: string): Promise<boolean> {
    this.cancelPending(owner);
    if (!validToken(token)) return false;
    try {
      const response = await this.transport(revokeEndpoint, {
        method: 'POST',
        body: new URLSearchParams({ token }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  }
  private async exchange(
    values: Record<string, string>,
    cancellation?: AbortSignal,
  ): Promise<{ access_token: string; refresh_token: unknown }> {
    try {
      const timeout = AbortSignal.timeout(5000);
      const response = await this.transport(tokenEndpoint, {
        method: 'POST',
        redirect: 'error',
        signal: cancellation
          ? AbortSignal.any([timeout, cancellation])
          : timeout,
        body: new URLSearchParams({
          ...values,
          client_id: this.options.clientId,
          client_secret: this.options.clientSecret,
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error();
      }
      const grant = (await response.json()) as Record<string, unknown>;
      if (
        grant.scope !== scope ||
        grant.token_type !== 'Bearer' ||
        !validToken(grant.access_token)
      )
        throw new Error();
      return {
        access_token: grant.access_token,
        refresh_token: grant.refresh_token,
      };
    } catch {
      // Do not expose transport exceptions, response bodies or provider descriptions.
      throw new Error('Gmail authorization failed');
    }
  }
}
