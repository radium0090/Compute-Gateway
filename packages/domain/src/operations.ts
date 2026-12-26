/** Operator-only commands. Credits have no payment or authorization semantics. */
export interface SponsorDraft {
  advertiser: string;
  headline: string;
  destination: string;
  locale: 'ja' | 'zh' | 'en';
  startsAt: string;
  endsAt: string;
}
export type OperatorCommand =
  | {
      kind: 'credits';
      id: string;
      tenant: string;
      expected: number;
      delta: number;
      reason: 'grant' | 'correction';
    }
  | {
      kind: 'trial';
      id: string;
      tenant: string;
      expected: number;
      limit: number;
    }
  | { kind: 'reply'; id: string; inquiry: string; text: string }
  | { kind: 'sponsor'; id: string; draft: SponsorDraft }
  | { kind: 'placement'; id: string; campaign: string; enabled: boolean };
export type Delivery = 'accepted' | 'failed' | 'unknown';
export interface OfficeMetrics {
  tenant: string;
  used: number;
  ceiling: number | null;
  expires: Date | null;
  bytes: number;
  files: number;
  jobs: number;
  failed: number;
  linked: boolean;
  credits: number;
}
export interface OperationsReport {
  offices: OfficeMetrics[];
  campaigns: (SponsorDraft & { id: string; enabled: boolean })[];
  replies: { inquiry: string; status: string; created: Date }[];
  ledger: {
    tenant: string;
    delta: number;
    balance: number;
    reason: string;
    created: Date;
  }[];
  events: { action: string; created: Date; target: string | null }[];
}
export interface OperatorContext {
  actor: string;
  request: string;
}
export type MutationResult =
  'ok' | 'conflict' | 'unavailable' | 'failed' | 'unknown';
/** No access to prompts, attachments, chat messages or payment credentials. */
export interface OperationsRepository {
  report(): Promise<OperationsReport>;
  change(
    context: OperatorContext,
    command: Exclude<OperatorCommand, { kind: 'reply' }>,
  ): Promise<boolean>;
  reserveReply(
    context: OperatorContext,
    id: string,
    inquiry: string,
  ): Promise<string | null>;
  settleReply(id: string, status: Delivery): Promise<void>;
  placement(
    tenant: string,
    locale: string,
  ): Promise<Pick<
    SponsorDraft,
    'advertiser' | 'headline' | 'destination'
  > | null>;
}
