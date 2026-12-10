import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { useAccountLocale } from './request-locale.js';

export interface AuthUser {
  id: string;
  role: Role;
  /** The device session behind this token (absent on tokens issued before sessions existed). */
  sessionId?: string;
}

export interface JwtPayload {
  sub: string;
  role: Role;
  /** Session id: signing that device out ends this token too. */
  sid?: string;
  /** The user's tokenVersion when issued; "sign out everywhere" bumps it. */
  ver?: number;
}

type AuthedRequest = Request & { user?: AuthUser };

const AUTH_KEY = 'sokoni:auth';
const ROLES_KEY = 'sokoni:roles';

/** The route needs a signed-in user. */
export const RequireAuth = () => SetMetadata(AUTH_KEY, true);

/** The route needs a signed-in user with one of these roles (implies RequireAuth). */
export const RequireRoles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

/** The signed-in user, or undefined on a public route visited anonymously. */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<AuthedRequest>().user;
});

/**
 * Global guard. Reads are public by default; a bearer token, when sent,
 * is always verified (a bad token is a 401, never silently anonymous) and
 * the user is re-read so deleted accounts and role changes take effect
 * immediately. Routes opt into requiring auth with @RequireAuth / @RequireRoles.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const targets = [ctx.getHandler(), ctx.getClass()];
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, targets);
    const required = Boolean(roles?.length) || Boolean(this.reflector.getAllAndOverride<boolean>(AUTH_KEY, targets));

    const header = req.headers.authorization;
    if (header) {
      const [scheme, token] = header.split(' ');
      if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Use "Authorization: Bearer <token>"');
      let payload: JwtPayload;
      try {
        payload = await this.jwt.verifyAsync<JwtPayload>(token);
      } catch {
        throw new UnauthorizedException('Invalid or expired token');
      }
      // One query: the account, its token version, and whether this device is still signed in.
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          role: true,
          locale: true,
          tokenVersion: true,
          deletedAt: true,
          ...(payload.sid ? { sessions: { where: { id: payload.sid, revokedAt: null }, select: { id: true } } } : {}),
        },
      });
      if (!user || user.deletedAt) throw new UnauthorizedException('Account no longer exists');
      if ((payload.ver ?? 0) !== user.tokenVersion) throw new UnauthorizedException('Signed out everywhere. Sign in again.');
      if (payload.sid && !user.sessions?.length) throw new UnauthorizedException('This device was signed out. Sign in again.');
      req.user = { id: user.id, role: user.role, sessionId: payload.sid };
      // What the API writes back (errors, trust factors) follows the account's language.
      useAccountLocale(user.locale);
    }

    if (required && !req.user) throw new UnauthorizedException('Sign in to do this');
    if (roles?.length && !roles.includes(req.user!.role)) throw new ForbiddenException('Not allowed');
    return true;
  }
}
