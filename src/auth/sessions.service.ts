import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';
import type { Role } from '../generated/prisma/enums.js';
import type { AuthUser, JwtPayload } from '../common/auth.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.module.js';
import { PushService } from '../push/push.module.js';

/** Two tabs refreshing with the same token at once both succeed; after this, the old token is a red flag. */
const ROTATION_GRACE_MS = 60_000;

export interface TokenPair {
  accessToken: string;
  /** Absent when a request inside the grace window refreshed with the token that was just replaced: keep the newer one. */
  refreshToken?: string;
  /** Seconds the access token lives. */
  expiresIn: number;
}

export interface SessionDto {
  id: string;
  device: string;
  createdAt: string;
  lastUsedAt: string;
  /** The session making this request. */
  current: boolean;
}

const sha256 = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

/**
 * Device sessions. Sign-in creates one: a short-lived JWT access token plus a
 * long-lived, opaque refresh token stored only as a hash. Every refresh
 * rotates the refresh token; the previous one keeps working for a minute (so
 * parallel requests don't trip over each other), after which presenting it
 * means someone copied it, and the session ends.
 */
@Injectable()
export class SessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
    private readonly realtime: RealtimeService,
    private readonly push: PushService,
  ) {}

  private refreshLifetimeMs() {
    return this.config.get('REFRESH_TOKEN_DAYS', { infer: true }) * 86_400_000;
  }

  private async accessToken(user: { id: string; role: Role; tokenVersion: number }, sid: string) {
    const payload: JwtPayload = { sub: user.id, role: user.role, sid, ver: user.tokenVersion };
    const accessToken = await this.jwt.signAsync(payload);
    const { exp, iat } = this.jwt.decode<{ exp: number; iat: number }>(accessToken);
    return { accessToken, expiresIn: exp - iat };
  }

  async create(user: { id: string; role: Role; tokenVersion: number }, device: string): Promise<TokenPair> {
    const refreshToken = newToken();
    const session = await this.prisma.session.create({
      data: { userId: user.id, tokenHash: sha256(refreshToken), device: device.slice(0, 60), expiresAt: new Date(Date.now() + this.refreshLifetimeMs()) },
    });
    return { ...(await this.accessToken(user, session.id)), refreshToken };
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    const hash = sha256(refreshToken);
    const now = new Date();
    const include = { user: { select: { id: true, role: true, tokenVersion: true } } };

    const session = await this.prisma.session.findUnique({ where: { tokenHash: hash }, include });
    if (session) {
      if (session.revokedAt || session.expiresAt <= now) throw new UnauthorizedException('Signed out. Sign in again.');
      const next = newToken();
      // Only if nobody rotated it in the meantime: two refreshes with one token can't both mint new ones.
      const rotated = await this.prisma.session.updateMany({
        where: { id: session.id, tokenHash: hash },
        data: { tokenHash: sha256(next), previousHash: hash, rotatedAt: now, lastUsedAt: now, expiresAt: new Date(now.getTime() + this.refreshLifetimeMs()) },
      });
      if (rotated.count === 1) return { ...(await this.accessToken(session.user, session.id)), refreshToken: next };
      // Lost the race: fall through and treat it as the just-replaced token.
    }

    const previous = await this.prisma.session.findUnique({ where: { previousHash: hash }, include });
    if (!previous || previous.revokedAt || previous.expiresAt <= now) throw new UnauthorizedException('Signed out. Sign in again.');
    if (previous.rotatedAt && now.getTime() - previous.rotatedAt.getTime() <= ROTATION_GRACE_MS) {
      return this.accessToken(previous.user, previous.id);
    }
    // An old token after the grace window: it was copied. End the session for whoever holds it.
    await this.prisma.session.update({ where: { id: previous.id }, data: { revokedAt: now } });
    await this.ended(previous.userId, previous.id);
    throw new UnauthorizedException('This sign-in was used somewhere else, so we signed it out. Sign in again.');
  }

  /** Signing out this device. Unknown or already-ended tokens are fine: the result is the same. */
  async revokeByToken(refreshToken: string): Promise<void> {
    const hash = sha256(refreshToken);
    const where = { OR: [{ tokenHash: hash }, { previousHash: hash }], revokedAt: null };
    const ending = await this.prisma.session.findMany({ where, select: { id: true, userId: true } });
    await this.prisma.session.updateMany({ where, data: { revokedAt: new Date() } });
    for (const s of ending) await this.ended(s.userId, s.id);
  }

  /** "Sign out everywhere": every session ends and every access token stops working on its next request. */
  async revokeAll(user: AuthUser): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.prisma.user.update({ where: { id: user.id }, data: { tokenVersion: { increment: 1 } } }),
    ]);
    await this.ended(user.id);
  }

  async list(user: AuthUser): Promise<SessionDto[]> {
    const rows = await this.prisma.session.findMany({
      where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return rows.map((s) => ({
      id: s.id,
      device: s.device || 'Unknown device',
      createdAt: s.createdAt.toISOString(),
      lastUsedAt: s.lastUsedAt.toISOString(),
      current: s.id === user.sessionId,
    }));
  }

  async revoke(user: AuthUser, id: string): Promise<void> {
    const { count } = await this.prisma.session.updateMany({ where: { id, userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!count) throw new NotFoundException('Session not found');
    await this.ended(user.id, id);
  }

  /** A session (or, without an id, every session) ended: its live streams close and its devices stop getting push. */
  private async ended(userId: string, sessionId?: string) {
    this.realtime.endStreams(userId, sessionId);
    await this.push.forgetSession(userId, sessionId);
  }
}
