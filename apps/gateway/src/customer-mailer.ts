import type { CustomerMailerPort } from '@rax-digital/application';

export interface ResendCustomerMailerOptions {
  readonly apiKey: string;
  readonly from: string;
  readonly origin: string;
  readonly fetch?: typeof fetch;
}

function emailText(
  greetingName: string,
  action: string,
  url: string,
  expiry: string,
): string {
  return [
    `Hello ${greetingName},`,
    '',
    `${action}:`,
    url,
    '',
    `This link ${expiry}. If you did not request it, you can ignore this email.`,
    '',
    'RAX Compute Gateway',
  ].join('\n');
}

/** Minimal transactional-email adapter; response bodies are never logged. */
export class ResendCustomerMailer implements CustomerMailerPort {
  private readonly request: typeof fetch;

  public constructor(private readonly options: ResendCustomerMailerOptions) {
    if (options.apiKey.trim() === '' || options.from.trim() === '') {
      throw new TypeError('Customer mail configuration is incomplete');
    }
    this.request = options.fetch ?? fetch;
  }

  public sendEmailVerification(input: {
    readonly email: string;
    readonly displayName: string;
    readonly verificationToken: string;
    readonly office?: true;
  }): Promise<void> {
    const url = `${this.options.origin}/console/verify?token=${encodeURIComponent(input.verificationToken)}`;
    if (input.office === true) {
      return this.send({
        to: input.email,
        subject: 'RAX AI Office：メールアドレスを確認してください',
        text: `${input.displayName} 様\n\n以下のリンクでメールアドレスを確認してください。有効期限は24時間です。\n\n${url}&product=office\n\nお申し込みに心当たりがない場合は、このメールを破棄してください。\n\nRAX AI Office`,
      });
    }
    return this.send({
      to: input.email,
      subject: 'Verify your RAX Compute Gateway account',
      text: emailText(
        input.displayName,
        'Verify your email address by opening this link',
        url,
        'expires in 24 hours',
      ),
    });
  }

  public sendPasswordReset(input: {
    readonly email: string;
    readonly displayName: string;
    readonly resetToken: string;
    readonly office?: true;
  }): Promise<void> {
    const url = `${this.options.origin}/console/reset-password?token=${encodeURIComponent(input.resetToken)}`;
    if (input.office === true) {
      return this.send({
        to: input.email,
        subject: 'RAX AI Office：パスワードの再設定',
        text: `${input.displayName} 様\n\n以下のリンクでパスワードを再設定してください。有効期限は1時間です。\n\n${url}&product=office\n\n再設定に心当たりがない場合は、このメールを破棄してください。\n\nRAX AI Office`,
      });
    }
    return this.send({
      to: input.email,
      subject: 'Reset your RAX Compute Gateway password',
      text: emailText(
        input.displayName,
        'Reset your password by opening this link',
        url,
        'expires in one hour',
      ),
    });
  }

  /** An operator-initiated response to a single persisted inquiry, never a list. */
  public async reply(email: string, text: string, id: string) {
    if (!/^[^\s,;<>@]+@[^\s,;<>@]+$/u.test(email)) return 'failed' as const;
    const response = await this.deliver(
      { to: email, text, subject: 'RAX Digital · お問い合わせへの回答' },
      id,
    );
    if (response.ok) return 'accepted' as const;
    return response.status >= 500 ? ('unknown' as const) : ('failed' as const);
  }
  private async send(input: { to: string; subject: string; text: string }) {
    if (!(await this.deliver(input)).ok)
      throw new Error('Transactional email delivery failed');
  }
  private async deliver(
    input: {
      readonly to: string;
      readonly subject: string;
      readonly text: string;
    },
    id?: string,
  ): Promise<Response> {
    return this.request('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        ...(id ? { 'Idempotency-Key': 'inquiry-' + id } : {}),
        authorization: `Bearer ${this.options.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: this.options.from,
        to: [input.to],
        subject: input.subject,
        text: input.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  }
}
