import { BadRequestException, Controller, Get, Global, Module, Param, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FileStore, MAX_UPLOAD_BYTES } from './file-store.js';

/** Multer settings shared by every upload route: one file, in memory, size-capped. */
export const singleFile = FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

@ApiTags('uploads')
@Controller('uploads')
export class UploadsController {
  constructor(
    private readonly files: FileStore,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Upload one public photo (JPEG, PNG or WebP, max 5 MB) as multipart field
   * "file". It's re-encoded (upright, metadata stripped, WebP up to 1600px)
   * with a 480px thumbnail beside it. Put the returned `path` in images[],
   * logoUrl, coverUrl or avatarUrl; `thumbnailPath` is derived, never stored.
   * ID documents don't come here: they go to /me/verification/*, privately.
   */
  @Post()
  @RequireAuth()
  @ApiBearerAuth()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'] } })
  @UseInterceptors(singleFile)
  async upload(@CurrentUser() user: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Attach the file as multipart field "file"');
    const { fingerprint, ...saved } = await this.files.savePublicImage(file.buffer);
    // Kept for staff tools (duplicate and spam listings); never returned.
    await this.prisma.photoFingerprint.create({ data: { path: saved.path, hash: fingerprint, uploaderId: user.id } });
    return saved;
  }
}

/**
 * Public photos at /uploads/<name> (outside the /api prefix), from disk or
 * the bucket. Served here rather than as static files so both stores get the
 * same safety headers.
 */
@ApiTags('uploads')
@Controller('uploads')
export class PublicFilesController {
  constructor(private readonly files: FileStore) {}

  @Get(':name')
  @SkipThrottle()
  async get(@Param('name') name: string, @Res() res: Response) {
    const { data, mimeType } = await this.files.readPublic(name);
    res.setHeader('Content-Type', mimeType);
    // Names are random and never reused, so a copy can be kept forever.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    // Photos only ever render as images: never sniffed into HTML, never able to run anything if opened directly.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.end(data);
  }
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** Liveness plus a database round-trip. */
  @Get()
  async health() {
    await this.prisma.$queryRawUnsafe('SELECT 1');
    return { status: 'ok', database: 'up', time: new Date().toISOString() };
  }
}

@Global()
@Module({
  controllers: [UploadsController, PublicFilesController, HealthController],
  providers: [FileStore],
  exports: [FileStore],
})
export class UploadsModule {}
