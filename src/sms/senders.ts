// SMS delivery. One small interface, one class per provider; SmsService picks
// one from SMS_PROVIDER at startup. Request shapes follow each provider's
// public REST API; check them against the provider's current docs (and send a
// test text from staging) before relying on them in production.

export interface SmsSender {
  readonly name: string;
  /** Resolves once the provider has accepted the message; throws otherwise. */
  send(to: string, text: string): Promise<void>;
}

type Fetch = typeof fetch;

/** Development: nothing is sent; SmsService writes the text to the server log instead. */
export class LogSender implements SmsSender {
  readonly name = 'log';
  async send(): Promise<void> {}
}

/**
 * Africa's Talking (Nigeria, Ghana, Kenya, Uganda and more). Bulk SMS endpoint;
 * `sandbox` uses their simulator, which never reaches a real phone.
 */
export class AfricasTalkingSender implements SmsSender {
  readonly name = 'africastalking';

  constructor(
    private readonly opts: { username: string; apiKey: string; from?: string; sandbox: boolean },
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async send(to: string, text: string): Promise<void> {
    const host = this.opts.sandbox ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
    const body = new URLSearchParams({ username: this.opts.username, to, message: text });
    if (this.opts.from) body.set('from', this.opts.from);
    const res = await this.fetchFn(`${host}/version1/messaging`, {
      method: 'POST',
      headers: { apiKey: this.opts.apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Africa's Talking answered ${res.status}`);
    const json = (await res.json()) as { SMSMessageData?: { Recipients?: { status?: string; statusCode?: number }[] } };
    const recipient = json.SMSMessageData?.Recipients?.[0];
    // 100 Processed, 101 Sent, 102 Queued; anything else is a refusal (bad number, no balance…).
    if (!recipient || recipient.statusCode === undefined || recipient.statusCode < 100 || recipient.statusCode > 102) {
      throw new Error(`Africa's Talking refused the message: ${recipient?.status ?? 'no recipient in the response'}`);
    }
  }
}

/** Twilio Programmable Messaging. `from` is a sender number or a Messaging Service SID (MG…). */
export class TwilioSender implements SmsSender {
  readonly name = 'twilio';

  constructor(
    private readonly opts: { accountSid: string; authToken: string; from: string },
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async send(to: string, text: string): Promise<void> {
    const body = new URLSearchParams({ To: to, Body: text });
    body.set(this.opts.from.startsWith('MG') ? 'MessagingServiceSid' : 'From', this.opts.from);
    const auth = Buffer.from(`${this.opts.accountSid}:${this.opts.authToken}`).toString('base64');
    const res = await this.fetchFn(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.opts.accountSid)}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const detail = ((await res.json().catch(() => ({}))) as { message?: string }).message;
      throw new Error(`Twilio answered ${res.status}${detail ? `: ${detail}` : ''}`);
    }
  }
}

/** "+2348023148890" → "+234•••••8890", for logs. */
export function maskPhone(phone: string): string {
  return phone.length <= 8 ? '•••' : `${phone.slice(0, 4)}${'•'.repeat(Math.max(3, phone.length - 8))}${phone.slice(-4)}`;
}
