import {
  BadGatewayException,
  Controller,
  Get,
  Global,
  Injectable,
  Logger,
  Module,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { RequireRoles } from '../common/auth.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.module.js';
import { AfricasTalkingSender, LogSender, TwilioSender, maskPhone, type SmsSender } from './senders.js';

const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

type EnvGet = <K extends keyof Env>(key: K) => Env[K];

export function createSender(get: EnvGet): SmsSender {
  switch (get('SMS_PROVIDER')) {
    case 'africastalking':
      return new AfricasTalkingSender({ username: get('AT_USERNAME'), apiKey: get('AT_API_KEY'), from: get('AT_SENDER_ID') || undefined, sandbox: get('AT_SANDBOX') });
    case 'twilio':
      return new TwilioSender({ accountSid: get('TWILIO_ACCOUNT_SID'), authToken: get('TWILIO_AUTH_TOKEN'), from: get('TWILIO_FROM') });
    default:
      return new LogSender();
  }
}

export interface SmsUsageDto {
  provider: string;
  /** Alert threshold (texts a day); 0 = off. */
  alertAt: number;
  /** Hard daily cap; 0 = none. */
  cap: number;
  /** Per-text price from SMS_UNIT_COST, if set; costs are estimates from it. */
  unitCost: number | null;
  currency: string;
  days: { day: string; sent: number; failed: number; estimatedCost: number | null }[];
}

export class SmsUsageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days: number = 14;
}

/**
 * Sends texts and keeps a daily count, because SMS is the one thing here that
 * costs money per request. A daily alert threshold tells admins (and an
 * optional webhook) when volume jumps, and an optional hard cap stops sending
 * outright: the defence against SMS pumping, where bots request codes to
 * premium numbers to run up the bill.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger('SMS');
  private readonly sender: SmsSender;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly realtime: RealtimeService,
    sender?: SmsSender,
  ) {
    this.sender = sender ?? createSender((key) => this.config.get(key, { infer: true }));
  }

  /** True when texts really go out (so codes must never be logged). */
  get delivers(): boolean {
    return this.sender.name !== 'log';
  }

  async send(to: string, text: string): Promise<void> {
    const day = utcDay();
    const cap = this.config.get('SMS_DAILY_CAP', { infer: true });
    if (cap > 0) {
      const today = await this.prisma.smsDailyCount.findUnique({ where: { day } });
      if (today && today.sent >= cap) {
        this.logger.error(`Daily SMS cap of ${cap} reached; refusing a text to ${maskPhone(to)}`);
        throw new ServiceUnavailableException('We can’t send codes right now. Try again later.');
      }
    }

    try {
      await this.sender.send(to, text);
    } catch (error) {
      await this.prisma.smsDailyCount.upsert({ where: { day }, create: { day, failed: 1 }, update: { failed: { increment: 1 } } });
      this.logger.error(`Text to ${maskPhone(to)} failed via ${this.sender.name}: ${(error as Error).message}`);
      throw new BadGatewayException("We couldn't send a text to that number. Check it and try again.");
    }
    const row = await this.prisma.smsDailyCount.upsert({ where: { day }, create: { day, sent: 1 }, update: { sent: { increment: 1 } } });
    await this.maybeAlert(day, row.sent);
  }

  /** Once a day, the first time volume crosses SMS_DAILY_ALERT_AT. */
  private async maybeAlert(day: string, sent: number) {
    const at = this.config.get('SMS_DAILY_ALERT_AT', { infer: true });
    if (!at || sent < at) return;
    // Claim the alert: only one request (and one process) sends it.
    const claimed = await this.prisma.smsDailyCount.updateMany({ where: { day, alertedAt: null }, data: { alertedAt: new Date() } });
    if (claimed.count === 0) return;

    const unit = this.config.get('SMS_UNIT_COST', { infer: true });
    const currency = this.config.get('SMS_COST_CURRENCY', { infer: true });
    const cost = unit > 0 ? ` (about ${currency} ${(sent * unit).toFixed(2)})` : '';
    const body = `${sent} texts sent today${cost}, past the alert level of ${at}. Check for a spike in sign-ins from unusual numbers.`;
    this.logger.warn(body);

    try {
      const admins = await this.prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
      if (admins.length) {
        await this.prisma.notification.createMany({
          data: admins.map((a) => ({ userId: a.id, kind: 'SYSTEM' as const, title: 'SMS volume is high', body, href: '/admin/sms' })),
        });
        this.realtime.notify(admins.map((a) => a.id), { type: 'notification' });
      }
      const webhook = this.config.get('SMS_ALERT_WEBHOOK_URL', { infer: true });
      if (webhook) {
        await fetch(webhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: `Sokoni: ${body}`, sent, day }),
          signal: AbortSignal.timeout(5_000),
        });
      }
    } catch (error) {
      // An alert that fails must not fail the sign-in that triggered it.
      this.logger.error(`SMS alert delivery failed: ${(error as Error).message}`);
    }
  }

  async usage(q: SmsUsageQueryDto): Promise<SmsUsageDto> {
    const unit = this.config.get('SMS_UNIT_COST', { infer: true });
    const keys = Array.from({ length: q.days }, (_, i) => utcDay(new Date(Date.now() - (q.days - 1 - i) * 86_400_000)));
    const rows = await this.prisma.smsDailyCount.findMany({ where: { day: { gte: keys[0] } } });
    const byDay = new Map(rows.map((r) => [r.day, r]));
    return {
      provider: this.sender.name,
      alertAt: this.config.get('SMS_DAILY_ALERT_AT', { infer: true }),
      cap: this.config.get('SMS_DAILY_CAP', { infer: true }),
      unitCost: unit > 0 ? unit : null,
      currency: this.config.get('SMS_COST_CURRENCY', { infer: true }),
      days: keys.map((day) => {
        const sent = byDay.get(day)?.sent ?? 0;
        return { day, sent, failed: byDay.get(day)?.failed ?? 0, estimatedCost: unit > 0 ? Math.round(sent * unit * 100) / 100 : null };
      }),
    };
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@RequireRoles('ADMIN')
@Controller('admin/sms')
export class SmsController {
  constructor(private readonly sms: SmsService) {}

  /** Texts sent and failed per day, with estimated cost when SMS_UNIT_COST is set. Admins only. */
  @Get('usage')
  usage(@Query() q: SmsUsageQueryDto) {
    return this.sms.usage(q);
  }
}

@Global()
@Module({
  controllers: [SmsController],
  providers: [{ provide: SmsService, useFactory: (p: PrismaService, c: ConfigService<Env, true>, r: RealtimeService) => new SmsService(p, c, r), inject: [PrismaService, ConfigService, RealtimeService] }],
  exports: [SmsService],
})
export class SmsModule {}
