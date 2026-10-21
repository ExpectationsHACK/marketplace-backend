import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Injectable, Logger, Module } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Equals, IsString } from 'class-validator';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FileStore } from '../uploads/file-store.js';
import { TrustService } from '../trust/trust.module.js';
import { RealtimeService } from '../realtime/realtime.module.js';
import { invalidateCategoryCounts } from '../search/category-counts.js';

export class DeleteAccountDto {
  /** The word DELETE, typed by the person: a deliberate step, not a stray tap. */
  @IsString()
  @Equals('DELETE', { message: 'Type DELETE to confirm' })
  confirm: string;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * A person's own data: a copy of everything Sokoni holds about them, and
 * deleting their account.
 *
 * Deleting erases everything personal: profile, phone, email, photo, ID
 * documents, listings and their photos, the shop and its products, reviews,
 * saved items, follows, saved searches, notifications, devices and sessions.
 * The account row stays as "Deleted account" (no phone, no name) so the people
 * they chatted with keep their side of the conversation, as in WhatsApp.
 * The phone number is free to sign up again, as a new account.
 */
@Injectable()
export class AccountService {
  private readonly logger = new Logger('Account');

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FileStore,
    private readonly trust: TrustService,
    private readonly realtime: RealtimeService,
  ) {}

  /** Everything about this person, as one JSON document (their messages included; other people's details are not). */
  async export(user: AuthUser) {
    const id = user.id;
    const me = await this.prisma.user.findUniqueOrThrow({
      where: { id },
      include: {
        storefront: { include: { products: { include: { images: { orderBy: { position: 'asc' } } } } } },
        listings: { include: { images: { orderBy: { position: 'asc' } } }, orderBy: { createdAt: 'desc' } },
        reviewsGiven: { select: { toUserId: true, rating: true, comment: true, verifiedPurchase: true, createdAt: true } },
        reviewsReceived: { select: { fromUserId: true, rating: true, comment: true, reply: true, verifiedPurchase: true, createdAt: true } },
        saved: { select: { listingId: true, createdAt: true } },
        follows: { select: { storefrontId: true, createdAt: true } },
        savedSearches: { select: { q: true, category: true, city: true, createdAt: true } },
        notifications: { select: { kind: true, title: true, body: true, href: true, readAt: true, createdAt: true }, orderBy: { createdAt: 'desc' } },
        sessions: { where: { revokedAt: null }, select: { device: true, createdAt: true, lastUsedAt: true } },
        blocks: { select: { blockedId: true, createdAt: true } },
        verification: { select: { status: true, submittedAt: true, reviewedAt: true, reviewNote: true } },
        reports: { select: { listingId: true, reason: true, details: true, status: true, createdAt: true } },
        participations: { select: { conversationId: true } },
      },
    });
    const messages = await this.prisma.message.findMany({
      where: { senderId: id },
      orderBy: { createdAt: 'asc' },
      select: { conversationId: true, body: true, createdAt: true, offerAmount: true, offerCurrency: true, offerStatus: true, meetupAt: true, meetupPlace: true, meetupStatus: true },
    });
    return {
      exportedAt: new Date().toISOString(),
      about: 'Everything Sokoni holds about you. Messages are the ones you sent; the people you chatted with appear by id only.',
      profile: {
        id: me.id,
        name: me.name,
        phone: me.phone,
        email: me.email,
        avatarUrl: me.avatarUrl,
        locale: me.locale,
        role: me.role,
        verified: me.verified,
        phoneVerified: me.phoneVerified,
        trustScore: me.trustScore,
        createdAt: iso(me.createdAt),
      },
      identityVerification: me.verification ? { ...me.verification, submittedAt: iso(me.verification.submittedAt), reviewedAt: iso(me.verification.reviewedAt) } : null,
      shop: me.storefront
        ? {
            name: me.storefront.name,
            slug: me.storefront.slug,
            bio: me.storefront.bio,
            category: me.storefront.category,
            city: me.storefront.city,
            whatsappNumber: me.storefront.whatsappNumber,
            logoUrl: me.storefront.logoUrl,
            coverUrl: me.storefront.coverUrl,
            createdAt: iso(me.storefront.createdAt),
            products: me.storefront.products.map((p) => ({
              title: p.title,
              price: p.price,
              currency: p.currency,
              inStock: p.inStock,
              category: p.category,
              description: p.description,
              images: p.images.map((i) => i.url),
              createdAt: iso(p.createdAt),
            })),
          }
        : null,
      listings: me.listings.map((l) => ({
        id: l.id,
        title: l.title,
        description: l.description,
        category: l.category,
        price: l.price,
        currency: l.currency,
        city: l.city,
        country: l.country,
        status: l.status,
        images: l.images.map((i) => i.url),
        createdAt: iso(l.createdAt),
        expiresAt: iso(l.expiresAt),
        soldAt: iso(l.soldAt),
      })),
      messagesSent: messages.map((m) => ({
        conversationId: m.conversationId,
        body: m.body,
        sentAt: iso(m.createdAt),
        ...(m.offerAmount !== null ? { offer: { amount: m.offerAmount, currency: m.offerCurrency, status: m.offerStatus } } : {}),
        ...(m.meetupAt ? { meetup: { at: iso(m.meetupAt), place: m.meetupPlace, status: m.meetupStatus } } : {}),
      })),
      conversations: me.participations.map((p) => p.conversationId),
      reviewsGiven: me.reviewsGiven.map((r) => ({ ...r, createdAt: iso(r.createdAt) })),
      reviewsReceived: me.reviewsReceived.map((r) => ({ ...r, createdAt: iso(r.createdAt) })),
      saved: me.saved.map((s) => ({ ...s, createdAt: iso(s.createdAt) })),
      following: me.follows.map((f) => ({ ...f, createdAt: iso(f.createdAt) })),
      savedSearches: me.savedSearches.map((s) => ({ ...s, createdAt: iso(s.createdAt) })),
      notifications: me.notifications.map((n) => ({ ...n, readAt: iso(n.readAt), createdAt: iso(n.createdAt) })),
      signedInDevices: me.sessions.map((s) => ({ ...s, createdAt: iso(s.createdAt), lastUsedAt: iso(s.lastUsedAt) })),
      blocked: me.blocks.map((b) => ({ ...b, createdAt: iso(b.createdAt) })),
      reportsMade: me.reports.map((r) => ({ ...r, createdAt: iso(r.createdAt) })),
    };
  }

  async delete(user: AuthUser) {
    const id = user.id;
    const me = await this.prisma.user.findUniqueOrThrow({
      where: { id },
      select: {
        role: true,
        phone: true,
        avatarUrl: true,
        verification: { select: { idDocumentKey: true, selfieKey: true } },
        storefront: { select: { logoUrl: true, coverUrl: true, products: { select: { images: { select: { url: true } } } } } },
        listings: { select: { images: { select: { url: true } } } },
        reviewsGiven: { select: { toUserId: true } },
        participations: { select: { conversation: { select: { participants: { select: { userId: true } } } } } },
      },
    });
    // Staff decisions are in the audit log under their name: an admin removes the role first.
    if (me.role !== 'USER') throw new ForbiddenException('Staff accounts can’t be deleted. Ask an admin to change your role to member first.');

    const photos = [
      me.avatarUrl,
      me.storefront?.logoUrl,
      me.storefront?.coverUrl,
      ...(me.storefront?.products.flatMap((p) => p.images.map((i) => i.url)) ?? []),
      ...me.listings.flatMap((l) => l.images.map((i) => i.url)),
    ].filter((p): p is string => Boolean(p));
    const documents = [me.verification?.idDocumentKey, me.verification?.selfieKey].filter((k): k is string => Boolean(k));
    const chatPartners = me.participations.flatMap((p) => p.conversation.participants.map((x) => x.userId)).filter((u) => u !== id);

    await this.prisma.$transaction([
      this.prisma.listing.deleteMany({ where: { sellerId: id } }),
      this.prisma.storefront.deleteMany({ where: { ownerId: id } }),
      this.prisma.review.deleteMany({ where: { OR: [{ fromUserId: id }, { toUserId: id }] } }),
      this.prisma.savedListing.deleteMany({ where: { userId: id } }),
      this.prisma.follow.deleteMany({ where: { userId: id } }),
      this.prisma.recentView.deleteMany({ where: { userId: id } }),
      this.prisma.savedSearch.deleteMany({ where: { userId: id } }),
      this.prisma.notification.deleteMany({ where: { userId: id } }),
      this.prisma.verification.deleteMany({ where: { userId: id } }),
      this.prisma.session.deleteMany({ where: { userId: id } }),
      this.prisma.pushSubscription.deleteMany({ where: { userId: id } }),
      this.prisma.block.deleteMany({ where: { OR: [{ blockerId: id }, { blockedId: id }] } }),
      this.prisma.report.deleteMany({ where: { reporterId: id } }),
      this.prisma.otpCode.deleteMany({ where: { OR: [{ phone: me.phone }, { requestedById: id }] } }),
      this.prisma.photoFingerprint.updateMany({ where: { uploaderId: id }, data: { uploaderId: null } }),
      this.prisma.user.update({
        where: { id },
        data: {
          name: 'Deleted account',
          // The number is released for a new sign-up; the placeholder keeps the column unique.
          phone: `deleted:${id}`,
          email: null,
          avatarUrl: null,
          verified: false,
          phoneVerified: false,
          responseTime: null,
          trustScore: 0,
          locale: 'en',
          tokenVersion: { increment: 1 },
          deletedAt: new Date(),
        },
      }),
    ]);

    this.realtime.endStreams(id);
    invalidateCategoryCounts();
    // Chat lists show "Deleted account" from now on; reviews they gave no longer count.
    this.realtime.notify(chatPartners, { type: 'notification' });
    void this.trust.refresh(...new Set(me.reviewsGiven.map((r) => r.toUserId)));
    // Files last: if a delete fails, the records are already gone and nothing links to the file.
    const results = await Promise.allSettled([...photos.map((p) => this.files.removePublic(p)), ...documents.map((k) => this.files.removePrivate(k))]);
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed) this.logger.warn(`Account ${id} deleted; ${failed} file(s) couldn't be removed from storage`);
  }
}

@ApiTags('me')
@ApiBearerAuth()
@RequireAuth()
@Controller('me')
export class AccountController {
  constructor(private readonly account: AccountService) {}

  /** Download a copy of everything Sokoni holds about you (JSON). */
  @Get('export')
  @Throttle({ default: { limit: 5, ttl: 60 * 60_000 } })
  @Header('Content-Disposition', 'attachment; filename="sokoni-my-data.json"')
  @Header('Cache-Control', 'no-store')
  export(@CurrentUser() user: AuthUser) {
    return this.account.export(user);
  }

  /** Delete your account and everything personal in it. Can't be undone. Body: { "confirm": "DELETE" }. */
  @Delete()
  @HttpCode(204)
  @Throttle({ default: { limit: 3, ttl: 60 * 60_000 } })
  async delete(@CurrentUser() user: AuthUser, @Body() dto: DeleteAccountDto) {
    if (dto.confirm !== 'DELETE') throw new BadRequestException('Type DELETE to confirm');
    await this.account.delete(user);
  }
}

@Module({
  controllers: [AccountController],
  providers: [AccountService],
})
export class AccountModule {}
