import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { validateEnv, type Env } from '../config/env.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.module.js';
import { AfricasTalkingSender, TwilioSender, maskPhone, type SmsSender } from './senders.js';
import { SmsService } from './sms.module.js';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('AfricasTalkingSender', () => {
  it("posts the form Africa's Talking expects and accepts a sent status", async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(201, { SMSMessageData: { Recipients: [{ status: 'Success', statusCode: 101 }] } }));
    await new AfricasTalkingSender({ username: 'sokoni', apiKey: 'k3y', from: 'SOKONI', sandbox: true }, fetchFn).send('+254711000005', 'hi');
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://api.sandbox.africastalking.com/version1/messaging');
    expect(init.headers).toMatchObject({ apiKey: 'k3y', Accept: 'application/json' });
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ username: 'sokoni', to: '+254711000005', message: 'hi', from: 'SOKONI' });
  });

  it('throws on a refused recipient or an HTTP error', async () => {
    const refused = vi.fn().mockResolvedValue(json(201, { SMSMessageData: { Recipients: [{ status: 'InsufficientBalance', statusCode: 405 }] } }));
    await expect(new AfricasTalkingSender({ username: 'u', apiKey: 'k', sandbox: false }, refused).send('+1', 'x')).rejects.toThrow(/InsufficientBalance/);
    const down = vi.fn().mockResolvedValue(json(500, {}));
    await expect(new AfricasTalkingSender({ username: 'u', apiKey: 'k', sandbox: false }, down).send('+1', 'x')).rejects.toThrow(/500/);
  });
});

describe('TwilioSender', () => {
  it('uses basic auth, and a Messaging Service SID when given one', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(201, { sid: 'SM1' }));
    await new TwilioSender({ accountSid: 'AC1', authToken: 'tok', from: 'MG99' }, fetchFn).send('+233200000002', 'code');
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json');
    expect(init.headers.Authorization).toBe(`Basic ${Buffer.from('AC1:tok').toString('base64')}`);
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ To: '+233200000002', Body: 'code', MessagingServiceSid: 'MG99' });
  });

  it("surfaces Twilio's error message", async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(400, { message: "The 'To' number is not a valid phone number." }));
    await expect(new TwilioSender({ accountSid: 'AC1', authToken: 't', from: '+15550001' }, fetchFn).send('+0', 'x')).rejects.toThrow(/not a valid phone number/);
  });
});

describe('maskPhone', () => {
  it('keeps the country code and last four digits', () => {
    expect(maskPhone('+2348023148890')).toBe('+234••••••8890');
  });
});

describe('SMS settings', () => {
  const base = { DATABASE_URL: 'postgresql://sokoni:x@localhost:5433/sokoni', JWT_SECRET: 'x'.repeat(32) };

  it('defaults to the log provider, and refuses it in production', () => {
    expect(validateEnv(base).SMS_PROVIDER).toBe('log');
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/SMS_PROVIDER must be a real provider/);
  });

  it("needs a provider's credentials once it's chosen", () => {
    expect(() => validateEnv({ ...base, SMS_PROVIDER: 'twilio' })).toThrow(/TWILIO_ACCOUNT_SID is required[\s\S]*TWILIO_FROM is required/);
    expect(validateEnv({ ...base, SMS_PROVIDER: 'africastalking', AT_USERNAME: 'u', AT_API_KEY: 'k' }).AT_USERNAME).toBe('u');
  });

  it('checks the spend settings, and reads a proxy hop count as a number', () => {
    expect(() => validateEnv({ ...base, SMS_DAILY_CAP: '-1' })).toThrow(/SMS_DAILY_CAP/);
    expect(() => validateEnv({ ...base, SMS_ALERT_WEBHOOK_URL: 'http://hooks.example' })).toThrow(/https/);
    expect(validateEnv({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
  });
});

/** Just enough Prisma for SmsService: the daily counter, admins and notifications. */
function fakePrisma() {
  const days = new Map<string, { day: string; sent: number; failed: number; alertedAt: Date | null }>();
  const notifications: { userId: string; kind: string; title: string }[] = [];
  const prisma = {
    smsDailyCount: {
      findUnique: async ({ where }: { where: { day: string } }) => days.get(where.day) ?? null,
      findMany: async () => [...days.values()],
      upsert: async ({ where, create, update }: { where: { day: string }; create: { day: string; sent?: number; failed?: number }; update: Record<string, { increment: number }> }) => {
        const row = days.get(where.day) ?? { day: where.day, sent: 0, failed: 0, alertedAt: null };
        if (!days.has(where.day)) Object.assign(row, { sent: create.sent ?? 0, failed: create.failed ?? 0 });
        else for (const [k, v] of Object.entries(update)) (row as Record<string, unknown>)[k] = (row as unknown as Record<string, number>)[k] + v.increment;
        days.set(where.day, row);
        return row;
      },
      updateMany: async ({ where, data }: { where: { day: string }; data: { alertedAt: Date } }) => {
        const row = days.get(where.day);
        if (!row || row.alertedAt) return { count: 0 };
        row.alertedAt = data.alertedAt;
        return { count: 1 };
      },
    },
    user: { findMany: async () => [{ id: 'staff1' }] },
    notification: { createMany: async ({ data }: { data: typeof notifications }) => void notifications.push(...data) },
  };
  return { prisma: prisma as unknown as PrismaService, days, notifications };
}

function service(settings: Partial<Env>, sender: SmsSender) {
  const env = { SMS_DAILY_ALERT_AT: 0, SMS_DAILY_CAP: 0, SMS_UNIT_COST: 0, SMS_COST_CURRENCY: 'USD', SMS_ALERT_WEBHOOK_URL: '', ...settings };
  const config = { get: (key: keyof Env) => env[key as keyof typeof env] } as unknown as ConfigService<Env, true>;
  const fake = fakePrisma();
  return { sms: new SmsService(fake.prisma, config, new RealtimeService(), sender), ...fake };
}

describe('SmsService', () => {
  const ok: SmsSender = { name: 'test', send: async () => {} };

  it('counts texts, alerts admins once when volume crosses the line, and estimates cost', async () => {
    const { sms, notifications } = service({ SMS_DAILY_ALERT_AT: 2, SMS_UNIT_COST: 0.03 }, ok);
    await sms.send('+1', 'a');
    expect(notifications).toHaveLength(0);
    await sms.send('+1', 'b');
    await sms.send('+1', 'c');
    expect(notifications).toEqual([expect.objectContaining({ userId: 'staff1', kind: 'SYSTEM', title: 'SMS volume is high' })]);
    const usage = await sms.usage({ days: 7 });
    expect(usage.days.at(-1)).toMatchObject({ sent: 3, failed: 0, estimatedCost: 0.09 });
  });

  it('stops at the daily cap, and counts failures without sending them', async () => {
    const { sms } = service({ SMS_DAILY_CAP: 1 }, ok);
    await sms.send('+1', 'a');
    await expect(sms.send('+1', 'b')).rejects.toThrow(/can’t send codes right now/);

    const failing = service({}, { name: 'test', send: async () => Promise.reject(new Error('no balance')) });
    await expect(failing.sms.send('+1', 'x')).rejects.toThrow(/couldn't send a text/);
    expect((await failing.sms.usage({ days: 1 })).days[0]).toMatchObject({ sent: 0, failed: 1 });
  });
});
