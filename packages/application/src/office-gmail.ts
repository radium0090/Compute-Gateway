import type {
  GmailGrantStore,
  GmailOwner,
  TenantId,
  GmailGrant,
} from '@rax-digital/domain';
import type { OfficeTaskCipher } from './office-tasks.js';

type Session = GmailOwner & { readonly sessionHash: string };
interface OAuth {
  begin(session: Session): string;
  complete(
    session: Session,
    state: string,
    code: string | undefined,
  ): Promise<string>;
  cancelPending(owner: GmailOwner): void;
  revoke(owner: GmailOwner, token: string): Promise<boolean>;
  refresh(token: string): Promise<string>;
}
export interface MailPreview {
  readonly from: string;
  readonly subject: string;
  readonly date: string;
}
export interface GmailReader {
  matches(token: string, query: string, signal: AbortSignal): Promise<string[]>;
  preview(
    token: string,
    query: string,
    signal: AbortSignal,
  ): Promise<MailPreview[]>;
}

/** Explicit Console consent only. The saved-task and model paths have no grant access. */
export class OfficeGmail {
  constructor(
    readonly tenant: TenantId,
    private readonly store: GmailGrantStore,
    private readonly cipher: OfficeTaskCipher,
    private readonly oauth: OAuth,
    private readonly reader: GmailReader,
    private readonly digest: (state: string) => string,
  ) {}
  private assertOwner(owner: GmailOwner) {
    if (owner.tenantId !== this.tenant) throw new Error('Office unavailable');
  }
  async connected(owner: GmailOwner) {
    this.assertOwner(owner);
    return (await this.store.read(owner)) !== null;
  }
  async begin(session: Session) {
    this.assertOwner(session);
    const url = this.oauth.begin(session);
    const state = new URL(url).searchParams.get('state');
    if (!state || !(await this.store.begin(session, this.digest(state))))
      return null;
    return url;
  }
  async complete(session: Session, state: string, code: string | undefined) {
    this.assertOwner(session);
    const token = await this.oauth.complete(session, state, code);
    const attempt = this.digest(state);
    const sealed = this.cipher.seal(
      this.tenant,
      session.userId + ':' + attempt,
      'request',
      token,
    );
    return this.store.commit(session, { attempt, sealed });
  }
  private open(owner: GmailOwner, grant: GmailGrant) {
    return this.cipher.open(
      this.tenant,
      owner.userId + ':' + grant.attempt,
      'request',
      grant.sealed,
    );
  }
  async disconnect(owner: GmailOwner) {
    this.assertOwner(owner);
    this.oauth.cancelPending(owner);
    const old = await this.store.remove(owner);
    if (!old) return 'absent';
    try {
      if (await this.oauth.revoke(owner, this.open(owner, old)))
        return 'revoked';
    } catch {
      // Local deletion has committed even if the operator key was lost.
    }
    return 'local_only';
  }
  preview(owner: GmailOwner, query: string, signal: AbortSignal) {
    return this.search(
      owner,
      query,
      signal,
      () => Promise.resolve(true),
      (token) => this.reader.preview(token, query.trim(), signal),
    );
  }
  matches(
    owner: GmailOwner,
    query: string,
    signal: AbortSignal,
    attempt: string,
    current: () => Promise<boolean>,
  ) {
    return this.search(
      owner,
      query,
      signal,
      current,
      (token) => this.reader.matches(token, query, signal),
      attempt,
    );
  }
  private async search<T>(
    owner: GmailOwner,
    query: string,
    signal: AbortSignal,
    current: () => Promise<boolean>,
    read: (token: string) => Promise<T>,
    attempt?: string,
  ) {
    this.assertOwner(owner);
    const grant = await this.store.read(owner);
    if (!grant || !query.trim() || query.length > 256) return null;
    if (attempt !== undefined && grant.attempt !== attempt) return null;
    const valid = async () =>
      (await this.store.active(owner, grant.attempt)) &&
      (await current()) &&
      !signal.aborted;
    if (!(await valid())) return null;
    const token = await this.oauth.refresh(this.open(owner, grant));
    if (!(await valid())) return null;
    const result = await read(token);
    // A concurrent unlink or re-link invalidates even a successful response.
    return (await valid()) ? result : null;
  }
}
