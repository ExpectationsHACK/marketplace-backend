import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TooManyRequestsException } from '../common/errors.js';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { OtpPurpose } from '../generated/prisma/enums.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SmsService } from '../sms/sms.module.js';
import { maskPhone } from '../sms/senders.js';

const CODE_TTL_SECONDS = 5 * 60;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 30;
const MAX_CODES_PER_HOUR = 5;
/**
 * Codes one account can have sent to numbers that aren't its own (a shop's new
 * WhatsApp number) per 24 hours. The per-number limits don't help when every
 * request names a different number: without this, one shop could text
 * premium-rate numbers on Sokoni's bill (SMS pumping).
 */
export const MAX_CODES_FOR_OTHERS_PER_DAY = 5;

/** Short, says who it's from, and warns against passing it on (the commonest takeover trick). */
export function otpText(purpose: OtpPurpose, code: string): string {
  const what = purpose === 'CONFIRM_WHATSAPP' ? 'code to confirm this number for your shop' : 'sign-in code';
  return `${code} is your Sokoni ${what}. It expires in 5 minutes. Never share it: Sokoni will never ask you for it.`;
}

/**
 * One-time codes for login and phone verification. Codes are HMAC'd with
 * the JWT secret before storage, expire after 5 minutes, allow 5 attempts,
 * and are single-use. They go out by text through SmsService (SMS_PROVIDER);
 * with the `log` provider (development) the code is written to the server
 * log instead, and echoed back in the API response when OTP_DEV_ECHO=true.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger('OTP');

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly sms: SmsService,
  ) {}

  private hash(code: string) {
    return createHmac('sha256', this.config.get('JWT_SECRET', { infer: true })).update(code).digest('hex');
  }

  /** `requestedBy`: the signed-in account asking, when the code goes to a number other than its own. */
  async issue(phone: string, purpose: OtpPurpose, requestedBy?: string): Promise<{ expiresInSeconds: number; devCode?: string }> {
    if (requestedBy) {
      const today = await this.prisma.otpCode.count({
        where: { requestedById: requestedBy, purpose, createdAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
      });
      if (today >= MAX_CODES_FOR_OTHERS_PER_DAY) {
        throw new TooManyRequestsException(`You've asked for ${MAX_CODES_FOR_OTHERS_PER_DAY} confirmation codes today. Try again tomorrow.`);
      }
    }
    const recent = await this.prisma.otpCode.findFirst({
      where: { phone, purpose, createdAt: { gt: new Date(Date.now() - RESEND_COOLDOWN_SECONDS * 1000) } },
    });
    if (recent) throw new TooManyRequestsException(`Wait ${RESEND_COOLDOWN_SECONDS} seconds before asking for another code`);
    // Per number, not per IP: caps guessing (5 tries a code) and texts to someone else's phone,
    // however many addresses a caller rotates through.
    const lastHour = await this.prisma.otpCode.count({
      where: { phone, purpose, createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) } },
    });
    if (lastHour >= MAX_CODES_PER_HOUR) throw new TooManyRequestsException('Too many codes for this number. Try again in an hour.');

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const row = await this.prisma.otpCode.create({
      data: { phone, purpose, codeHash: this.hash(code), expiresAt: new Date(Date.now() + CODE_TTL_SECONDS * 1000), requestedById: requestedBy },
    });

    try {
      await this.sms.send(phone, otpText(purpose, code));
    } catch (error) {
      // Not delivered: drop it, so the resend cooldown doesn't hold up a retry.
      await this.prisma.otpCode.delete({ where: { id: row.id } });
      throw error;
    }
    // A real provider means codes must stay out of the logs.
    if (this.sms.delivers) this.logger.log(`${purpose} code sent to ${maskPhone(phone)}`);
    else this.logger.log(`${purpose} code for ${phone}: ${code}`);
    return {
      expiresInSeconds: CODE_TTL_SECONDS,
      devCode: this.config.get('OTP_DEV_ECHO', { infer: true }) ? code : undefined,
    };
  }

  /** Consumes a valid code or throws. */
  async consume(phone: string, purpose: OtpPurpose, code: string): Promise<void> {
    const id = await this.check(phone, purpose, code);
    await this.prisma.otpCode.update({ where: { id }, data: { consumedAt: new Date() } });
  }

  /** Throws unless `code` is the live code for this phone, without using it up. A wrong guess still costs an attempt. */
  async check(phone: string, purpose: OtpPurpose, code: string): Promise<string> {
    const otp = await this.prisma.otpCode.findFirst({
      where: { phone, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!otp) throw new BadRequestException('Code expired or not requested. Ask for a new one.');
    if (otp.attempts >= MAX_ATTEMPTS) throw new TooManyRequestsException('Too many wrong codes. Ask for a new one.');

    const expected = Buffer.from(otp.codeHash, 'hex');
    const actual = Buffer.from(this.hash(code), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      await this.prisma.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      throw new BadRequestException('That code is not right');
    }
    return otp.id;
  }
}
