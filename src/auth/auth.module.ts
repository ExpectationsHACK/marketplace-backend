import { Body, Controller, Delete, Get, Global, HttpCode, Injectable, Module, Param, Post, UnprocessableEntityException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import { SessionsService } from './sessions.service.js';
import { Throttle } from '@nestjs/throttler';
import { IsNotEmpty, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { normalizePhone } from '../common/phone.js';
import { toMe, type MeUser } from '../common/mappers.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { OtpService } from './otp.service.js';

export class RequestCodeDto {
  /** Phone number with country code, e.g. "+234 802 314 8890". */
  @IsString()
  @Matches(/^\+?[\d\s()-]{9,20}$/, { message: 'Enter the full number with country code' })
  phone: string;
}

export class VerifyCodeDto extends RequestCodeDto {
  /** The 6-digit code. */
  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/)
  code: string;

  /** Required the first time a phone number signs in (creates the account). */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;

  /** A label for the sessions list, e.g. "Chrome on Android". */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  device?: string;
}

export class RefreshDto {
  @IsString()
  @Length(20, 200)
  refreshToken: string;
}

export interface AuthResult {
  accessToken: string;
  /** Trade it at POST /auth/refresh for a new pair before the access token runs out. */
  refreshToken: string;
  /** Seconds the access token lives. */
  expiresIn: number;
  tokenType: 'Bearer';
  isNewUser: boolean;
  user: MeUser;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly sessions: SessionsService,
  ) {}

  requestCode(phone: string) {
    return this.otp.issue(normalizePhone(phone), 'LOGIN');
  }

  async verify(dto: VerifyCodeDto): Promise<AuthResult> {
    const phone = normalizePhone(dto.phone);
    const existing = await this.prisma.user.findUnique({ where: { phone } });
    if (!existing && !dto.name) {
      // Check the code first (answering "name required" to any code would reveal which numbers
      // have accounts), but don't use it up: the person retries with the same code and a name.
      await this.otp.check(phone, 'LOGIN', dto.code);
      throw new UnprocessableEntityException({ code: 'NAME_REQUIRED', message: 'New here? Tell us your name to create your account.' });
    }
    await this.otp.consume(phone, 'LOGIN', dto.code);

    const user = existing
      ? await this.prisma.user.update({ where: { id: existing.id }, data: { phoneVerified: true } })
      : await this.prisma.user.create({ data: { phone, name: dto.name!.trim(), phoneVerified: true } });

    const tokens = await this.sessions.create(user, dto.device?.trim() ?? '');
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken!,
      expiresIn: tokens.expiresIn,
      tokenType: 'Bearer',
      isNewUser: !existing,
      user: toMe(user),
    };
  }
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
  ) {}

  /** Text a 6-digit sign-in code to this phone. */
  @Post('otp/request')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async request(@Body() dto: RequestCodeDto) {
    const result = await this.auth.requestCode(dto.phone);
    return { sent: true, ...result };
  }

  /** Exchange the code for an access token. Creates the account on first sign-in. */
  @Post('otp/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verify(@Body() dto: VerifyCodeDto): Promise<AuthResult> {
    return this.auth.verify(dto);
  }

  /** A new access token, and a new refresh token (the old one stops working after a minute). */
  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  refresh(@Body() dto: RefreshDto) {
    return this.sessions.refresh(dto.refreshToken);
  }

  /** Sign out this device. */
  @Post('logout')
  @HttpCode(204)
  logout(@Body() dto: RefreshDto) {
    return this.sessions.revokeByToken(dto.refreshToken);
  }

  /** Sign out everywhere: every device, and every access token, at once. */
  @Post('logout-all')
  @HttpCode(204)
  @RequireAuth()
  @ApiBearerAuth()
  logoutAll(@CurrentUser() user: AuthUser) {
    return this.sessions.revokeAll(user);
  }
}

@ApiTags('me')
@ApiBearerAuth()
@RequireAuth()
@Controller('me/sessions')
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  /** Devices signed in to this account, most recently used first. */
  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.sessions.list(user);
  }

  /** Sign out one device. */
  @Delete(':id')
  @HttpCode(204)
  revoke(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sessions.revoke(user, id);
  }
}

@Global()
@Module({
  controllers: [AuthController, SessionsController],
  providers: [AuthService, OtpService, SessionsService],
  exports: [OtpService],
})
export class AuthModule {}
