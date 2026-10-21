import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Delete,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { randomBytes } from 'node:crypto';
import { CurrentUser, RequireAuth, type AuthUser } from '../common/auth.js';
import {
  listingInclude,
  sellerIdsAmong,
  sellerSelect,
  toListing,
  toMessage,
  toPublicUser,
  toSeller,
  type SellerSummary,
  type ListingDto,
  type MessageDto,
  type PublicUser,
} from '../common/mappers.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TrustService } from '../trust/trust.module.js';
import { RealtimeService } from '../realtime/realtime.module.js';
import { isRecordGone } from '../common/errors.js';
import { PushService, type PushPayload } from '../push/push.module.js';
import { formatWhen, t, zoneForCountry } from '../common/i18n.js';

export class OpenConversationDto {
  /** The other person (usually the seller). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  withUserId: string;

  /** The listing the chat is about, if any. It must be one of yours or theirs. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  listingId?: string;
}

export class SendMessageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  body: string;
}

export class MakeOfferDto {
  /** A price for the chat's listing, in the listing's currency (whole units, like listing prices). */
  @IsInt()
  @Min(1)
  @Max(1_000_000_000)
  amount: number;
}

export class AnswerOfferDto {
  /** ACCEPTED or DECLINED by the other person; WITHDRAWN by whoever made it. */
  @IsIn(['ACCEPTED', 'DECLINED', 'WITHDRAWN'])
  status: 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN';
}

export class ProposeMeetupDto {
  /** When, as an ISO date-time: at least 15 minutes from now, within 60 days. */
  @IsDateString()
  at: string;

  /** Where: a public place both people can find ("Ikeja City Mall, main entrance"). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  place: string;
}

export class AnswerMeetupDto {
  /** ACCEPTED or DECLINED by the other person; CANCELLED by either, before or after it was accepted. */
  @IsIn(['ACCEPTED', 'DECLINED', 'CANCELLED'])
  status: 'ACCEPTED' | 'DECLINED' | 'CANCELLED';
}

const MEETUP_MIN_LEAD_MS = 15 * 60 * 1000;
const MEETUP_MAX_AHEAD_MS = 60 * 24 * 60 * 60 * 1000;

/** A message id chosen up front, so one batch can write the message and point its chat at it. */
const newMessageId = () => `m${randomBytes(12).toString('hex')}`;

const money = (amount: number, currency: string) => `${currency} ${amount.toLocaleString('en')}`;

export class MessagesQueryDto {
  /** Return messages sent before this ISO timestamp (for loading older history). */
  @IsOptional()
  @IsDateString()
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 50;
}

export interface ConversationSummary {
  id: string;
  listingId?: string;
  listing?: ListingDto;
  /** The other person, with what the chat UI shows about them (trust, response time). */
  withUser: PublicUser;
  /**
   * Where "Continue on WhatsApp" goes: their shop's number, else their own if
   * they sell. Absent for buyers, whose numbers are never shared.
   */
  whatsappNumber?: string;
  lastMessage?: MessageDto;
  lastMessageAt: string;
  /** True when the latest message is from the other person and newer than my last read. */
  unread: boolean;
  /** False while either person has blocked the other. */
  canReply: boolean;
  /** I blocked them (so I can offer "Unblock"). A block against me is never revealed beyond canReply. */
  blockedByMe: boolean;
}

type ConversationRow = {
  id: string;
  listingId: string | null;
  lastMessageAt: Date;
  listing: Parameters<typeof toListing>[0] | null;
  lastMessage: Parameters<typeof toMessage>[0] | null;
  participants: {
    userId: string;
    lastReadAt: Date | null;
    user: Parameters<typeof toPublicUser>[0] & { storefront: { whatsappNumber: string } | null };
  }[];
};

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trust: TrustService,
    private readonly realtime: RealtimeService,
    private readonly push: PushService,
  ) {}

  /**
   * Push to the other person in the chat (never the one who acted), in their language.
   * Tapping it opens the chat. Fire and forget.
   */
  private async pushToOther(conversationId: string, actorId: string, build: (locale: string, actorName: string) => Omit<PushPayload, 'href' | 'tag'>) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { listingId: true, participants: { select: { userId: true, user: { select: { name: true } } } } },
    });
    if (!conversation) return;
    const actor = conversation.participants.find((p) => p.userId === actorId);
    const others = conversation.participants.filter((p) => p.userId !== actorId).map((p) => p.userId);
    const query = new URLSearchParams({ with: actorId, ...(conversation.listingId ? { listing: conversation.listingId } : {}) });
    await this.push.send(others, (person) => ({ ...build(person.locale, actor?.user.name ?? ''), href: `/messages?${query}`, tag: `chat-${conversationId}` }));
  }

  /** Both people (the sender's other tabs and devices too) hear that this chat changed. */
  private async announce(conversationId: string) {
    const people = await this.prisma.conversationParticipant.findMany({ where: { conversationId }, select: { userId: true } });
    this.realtime.notify(people.map((p) => p.userId), { type: 'chat', conversationId });
    return people.map((p) => p.userId);
  }

  private summaryInclude() {
    return {
      listing: { include: listingInclude },
      lastMessage: true,
      participants: { include: { user: { include: { storefront: { select: { whatsappNumber: true } } } } } },
    };
  }

  /** Summaries for these rows from `userId`'s side; one query decides whose numbers are public. */
  private async toSummaries(userId: string, rows: ConversationRow[]): Promise<ConversationSummary[]> {
    const others = rows.map((c) => c.participants.find((p) => p.userId !== userId)!);
    const otherIds = [...new Set(others.map((o) => o.userId))];
    const [sellers, blocks] = await Promise.all([
      sellerIdsAmong(this.prisma, otherIds),
      this.prisma.block.findMany({
        where: { OR: [{ blockerId: userId, blockedId: { in: otherIds } }, { blockedId: userId, blockerId: { in: otherIds } }] },
      }),
    ]);
    const iBlocked = new Set(blocks.filter((b) => b.blockerId === userId).map((b) => b.blockedId));
    const blockedMe = new Set(blocks.filter((b) => b.blockedId === userId).map((b) => b.blockerId));
    return rows.map((c, i) => {
      const me = c.participants.find((p) => p.userId === userId);
      const other = others[i];
      const last = c.lastMessage;
      const sells = sellers.has(other.userId);
      return {
        id: c.id,
        listingId: c.listingId ?? undefined,
        listing: c.listing ? toListing(c.listing) : undefined,
        withUser: toPublicUser(other.user, sells),
        whatsappNumber: other.user.storefront?.whatsappNumber ?? (sells ? other.user.phone : undefined),
        lastMessage: last ? toMessage(last) : undefined,
        lastMessageAt: c.lastMessageAt.toISOString(),
        unread: Boolean(last && last.senderId !== userId && (!me?.lastReadAt || me.lastReadAt < last.createdAt)),
        canReply: !iBlocked.has(other.userId) && !blockedMe.has(other.userId) && !other.user.deletedAt,
        blockedByMe: iBlocked.has(other.userId),
      };
    });
  }

  /** Either way round: a block stops the conversation for both. */
  private async assertNotBlocked(a: string, b: string) {
    const other = await this.prisma.user.findUnique({ where: { id: b }, select: { deletedAt: true } });
    if (other?.deletedAt) throw new ForbiddenException('This person deleted their account');
    const block = await this.prisma.block.findFirst({
      where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
      select: { blockerId: true },
    });
    if (!block) return;
    throw new ForbiddenException(block.blockerId === a ? 'You blocked this person. Unblock them to send messages.' : "You can't message this person");
  }

  async list(user: AuthUser): Promise<ConversationSummary[]> {
    const rows = await this.prisma.conversation.findMany({
      where: { participants: { some: { userId: user.id } } },
      include: this.summaryInclude(),
      orderBy: { lastMessageAt: 'desc' },
    });
    return this.toSummaries(user.id, rows);
  }

  /** Returns the existing thread between these two people about this listing, or opens one. */
  async open(user: AuthUser, dto: OpenConversationDto): Promise<ConversationSummary> {
    if (dto.withUserId === user.id) throw new BadRequestException("You can't message yourself");
    const other = await this.prisma.user.count({ where: { id: dto.withUserId } });
    if (!other) throw new NotFoundException('User not found');
    await this.assertNotBlocked(user.id, dto.withUserId);
    if (dto.listingId) {
      const listing = await this.prisma.listing.findUnique({ where: { id: dto.listingId }, select: { sellerId: true } });
      if (!listing) throw new NotFoundException('Listing not found');
      // A chat shows the listing as its subject; it can't borrow someone else's (a scammer "about" a trusted seller's item).
      if (listing.sellerId !== dto.withUserId && listing.sellerId !== user.id) {
        throw new BadRequestException('That listing belongs to someone else');
      }
    }

    const existing = await this.prisma.conversation.findFirst({
      where: {
        listingId: dto.listingId ?? null,
        AND: [{ participants: { some: { userId: user.id } } }, { participants: { some: { userId: dto.withUserId } } }],
      },
      include: this.summaryInclude(),
    });
    if (existing) return (await this.toSummaries(user.id, [existing]))[0];

    const created = await this.prisma.conversation.create({
      data: {
        listingId: dto.listingId,
        participants: { create: [{ userId: user.id, lastReadAt: new Date() }, { userId: dto.withUserId }] },
      },
      include: this.summaryInclude(),
    });
    return (await this.toSummaries(user.id, [created]))[0];
  }

  private async assertParticipant(user: AuthUser, conversationId: string) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { participants: { select: { userId: true } } },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    if (!conversation.participants.some((p) => p.userId === user.id)) throw new ForbiddenException('Not your conversation');
  }

  async get(user: AuthUser, id: string) {
    await this.assertParticipant(user, id);
    const row = await this.prisma.conversation.findUniqueOrThrow({ where: { id }, include: this.summaryInclude() });
    const [summary] = await this.toSummaries(user.id, [row]);
    return { ...summary, messages: await this.messages(user, id, { limit: 50 }) };
  }

  /** Oldest first, so a client can append in order. */
  async messages(user: AuthUser, id: string, q: MessagesQueryDto): Promise<MessageDto[]> {
    await this.assertParticipant(user, id);
    const rows = await this.prisma.message.findMany({
      where: { conversationId: id, ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}) },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
    });
    return rows.reverse().map(toMessage);
  }

  async send(user: AuthUser, id: string, dto: SendMessageDto): Promise<MessageDto> {
    await this.assertParticipant(user, id);
    const other = await this.prisma.conversationParticipant.findFirst({ where: { conversationId: id, userId: { not: user.id } }, select: { userId: true } });
    if (other) await this.assertNotBlocked(user.id, other.userId);
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('Write a message first');
    const now = new Date();
    const messageId = newMessageId();
    const [message] = await this.prisma.$transaction([
      this.prisma.message.create({ data: { id: messageId, conversationId: id, senderId: user.id, body, createdAt: now } }),
      this.prisma.conversation.update({ where: { id }, data: { lastMessageAt: now, lastMessageId: messageId } }),
      this.prisma.conversationParticipant.update({
        where: { conversationId_userId: { conversationId: id, userId: user.id } },
        data: { lastReadAt: now },
      }),
    ]);
    // A reply moves the sender's reply speed; a new prompt moves the other person's.
    const people = await this.announce(id);
    void this.trust.refresh(...people);
    void this.pushToOther(id, user.id, (_, name) => ({ title: name, body }));
    return toMessage(message);
  }

  /**
   * An offer on the chat's listing (from either side, so a seller's counter is
   * just another offer). The newest offer is the live one: any still pending is
   * withdrawn. No money moves; accepting is a promise to meet and buy.
   */
  async offer(user: AuthUser, id: string, dto: MakeOfferDto): Promise<MessageDto> {
    await this.assertParticipant(user, id);
    const conversation = await this.prisma.conversation.findUniqueOrThrow({
      where: { id },
      select: { listing: { select: { title: true, currency: true, status: true } } },
    });
    const listing = conversation.listing;
    if (!listing) throw new BadRequestException('Offers are for chats about a listing');
    if (listing.status !== 'ACTIVE') throw new BadRequestException("This listing isn't available any more");
    const other = await this.prisma.conversationParticipant.findFirst({ where: { conversationId: id, userId: { not: user.id } }, select: { userId: true } });
    if (other) await this.assertNotBlocked(user.id, other.userId);

    const now = new Date();
    const messageId = newMessageId();
    const [, message] = await this.prisma.$transaction([
      this.prisma.message.updateMany({ where: { conversationId: id, offerStatus: 'PENDING' }, data: { offerStatus: 'WITHDRAWN' } }),
      this.prisma.message.create({
        data: {
          id: messageId,
          conversationId: id,
          senderId: user.id,
          body: `Offered ${money(dto.amount, listing.currency)} for "${listing.title}"`,
          offerAmount: dto.amount,
          offerCurrency: listing.currency,
          offerStatus: 'PENDING',
          createdAt: now,
        },
      }),
      this.prisma.conversation.update({ where: { id }, data: { lastMessageAt: now, lastMessageId: messageId } }),
      this.prisma.conversationParticipant.update({
        where: { conversationId_userId: { conversationId: id, userId: user.id } },
        data: { lastReadAt: now },
      }),
    ]);
    await this.announce(id);
    void this.pushToOther(id, user.id, (locale, name) => ({ title: t(locale, 'pushOffer', { name, amount: money(dto.amount, listing.currency) }), body: listing.title }));
    return toMessage(message);
  }

  /**
   * Accept or decline (the other person) or withdraw (the offerer) a pending
   * offer. Accepting or declining also posts a message, so the offerer sees it
   * in their inbox. Returns the updated offer message.
   */
  async answerOffer(user: AuthUser, id: string, messageId: string, dto: AnswerOfferDto): Promise<MessageDto> {
    await this.assertParticipant(user, id);
    const offer = await this.prisma.message.findFirst({ where: { id: messageId, conversationId: id, offerAmount: { not: null } } });
    if (!offer) throw new NotFoundException('Offer not found');
    if (offer.offerStatus !== 'PENDING') throw new BadRequestException('This offer has already been answered');
    const mine = offer.senderId === user.id;
    if (dto.status === 'WITHDRAWN' && !mine) throw new ForbiddenException('Only the person who made an offer can withdraw it');
    if (dto.status !== 'WITHDRAWN' && mine) throw new ForbiddenException("You can't answer your own offer");
    if (dto.status !== 'WITHDRAWN') await this.assertNotBlocked(user.id, offer.senderId);

    const now = new Date();
    const replyId = newMessageId();
    const amount = money(offer.offerAmount!, offer.offerCurrency ?? '');
    const answer = this.prisma.$transaction([
      // Only if still pending: two answers racing can't both win.
      this.prisma.message.update({ where: { id: messageId, offerStatus: 'PENDING' }, data: { offerStatus: dto.status } }),
      ...(dto.status === 'WITHDRAWN'
        ? []
        : [
            this.prisma.message.create({
              data: {
                id: replyId,
                conversationId: id,
                senderId: user.id,
                body: dto.status === 'ACCEPTED' ? `Accepted your offer of ${amount}. Let's arrange where to meet.` : `Declined your offer of ${amount}.`,
                createdAt: now,
              },
            }),
            this.prisma.conversation.update({ where: { id }, data: { lastMessageAt: now, lastMessageId: replyId } }),
            this.prisma.conversationParticipant.update({
              where: { conversationId_userId: { conversationId: id, userId: user.id } },
              data: { lastReadAt: now },
            }),
          ]),
    ]);
    // The loser of a race finds the offer no longer pending: the same answer as the check above, not a 500.
    const [updated] = await answer.catch((error: unknown) => {
      if (isRecordGone(error)) throw new BadRequestException('This offer has already been answered');
      throw error;
    });
    if (dto.status !== 'WITHDRAWN') void this.trust.refresh(user.id, offer.senderId);
    await this.announce(id);
    if (dto.status !== 'WITHDRAWN') {
      const key = dto.status === 'ACCEPTED' ? 'pushOfferAccepted' : 'pushOfferDeclined';
      void this.pushToOther(id, user.id, (locale, name) => ({ title: t(locale, key, { name, amount }), body: '' }));
    }
    return toMessage(updated);
  }

  /**
   * Suggest a time and a public place to meet. Either person can; a new
   * suggestion cancels one still waiting for an answer. Sokoni doesn't verify
   * the place: the chat shows safety tips beside every meet-up.
   */
  async proposeMeetup(user: AuthUser, id: string, dto: ProposeMeetupDto): Promise<MessageDto> {
    await this.assertParticipant(user, id);
    const at = new Date(dto.at);
    const ahead = at.getTime() - Date.now();
    if (ahead < MEETUP_MIN_LEAD_MS) throw new BadRequestException('Pick a time at least 15 minutes from now');
    if (ahead > MEETUP_MAX_AHEAD_MS) throw new BadRequestException('Pick a time within the next 60 days');
    const place = dto.place.trim().replace(/\s+/g, ' ');
    if (place.length < 3) throw new BadRequestException('Say where to meet');
    const other = await this.prisma.conversationParticipant.findFirst({ where: { conversationId: id, userId: { not: user.id } }, select: { userId: true } });
    if (other) await this.assertNotBlocked(user.id, other.userId);
    const zone = await this.zoneOf(id);

    const now = new Date();
    const messageId = newMessageId();
    const [, message] = await this.prisma.$transaction([
      this.prisma.message.updateMany({ where: { conversationId: id, meetupStatus: 'PROPOSED' }, data: { meetupStatus: 'CANCELLED' } }),
      this.prisma.message.create({
        data: {
          id: messageId,
          conversationId: id,
          senderId: user.id,
          body: `Suggested meeting: ${formatWhen(at, 'en', zone)}, ${place}`,
          meetupAt: at,
          meetupPlace: place,
          meetupStatus: 'PROPOSED',
          createdAt: now,
        },
      }),
      this.prisma.conversation.update({ where: { id }, data: { lastMessageAt: now, lastMessageId: messageId } }),
      this.prisma.conversationParticipant.update({
        where: { conversationId_userId: { conversationId: id, userId: user.id } },
        data: { lastReadAt: now },
      }),
    ]);
    await this.announce(id);
    void this.pushToOther(id, user.id, (locale, name) => ({ title: t(locale, 'pushMeetup', { name, when: formatWhen(at, locale, zone), place }), body: '' }));
    return toMessage(message);
  }

  /**
   * The other person accepts or declines a suggested meet-up; either person can
   * cancel one (proposed or accepted). Each answer also posts a message.
   */
  async answerMeetup(user: AuthUser, id: string, messageId: string, dto: AnswerMeetupDto): Promise<MessageDto> {
    await this.assertParticipant(user, id);
    const meetup = await this.prisma.message.findFirst({ where: { id: messageId, conversationId: id, meetupAt: { not: null } } });
    if (!meetup || !meetup.meetupAt || !meetup.meetupStatus) throw new NotFoundException('Meet-up not found');
    const meetupAt = meetup.meetupAt;
    const from = meetup.meetupStatus;
    if (dto.status === 'CANCELLED') {
      if (from !== 'PROPOSED' && from !== 'ACCEPTED') throw new BadRequestException('This meet-up is no longer on');
    } else {
      if (meetup.senderId === user.id) throw new ForbiddenException("You can't answer your own suggestion");
      if (from !== 'PROPOSED') throw new BadRequestException('This meet-up has already been answered');
      await this.assertNotBlocked(user.id, meetup.senderId);
    }
    const zone = await this.zoneOf(id);
    const place = meetup.meetupPlace ?? '';
    const bodies = { ACCEPTED: `Agreed to meet: ${formatWhen(meetupAt, 'en', zone)}, ${place}`, DECLINED: "Can't make that meet-up.", CANCELLED: 'Cancelled the meet-up.' };
    const body = bodies[dto.status];

    const now = new Date();
    const replyId = newMessageId();
    const [updated] = await this.prisma
      .$transaction([
        // Only from the state checked above: two answers racing can't both win.
        this.prisma.message.update({ where: { id: messageId, meetupStatus: from }, data: { meetupStatus: dto.status } }),
        this.prisma.message.create({ data: { id: replyId, conversationId: id, senderId: user.id, body, createdAt: now } }),
        this.prisma.conversation.update({ where: { id }, data: { lastMessageAt: now, lastMessageId: replyId } }),
        this.prisma.conversationParticipant.update({
          where: { conversationId_userId: { conversationId: id, userId: user.id } },
          data: { lastReadAt: now },
        }),
      ])
      .catch((error: unknown) => {
        if (isRecordGone(error)) throw new BadRequestException('This meet-up has already been answered');
        throw error;
      });
    await this.announce(id);
    const key = dto.status === 'ACCEPTED' ? 'pushMeetupAccepted' : 'pushMeetupDeclined';
    void this.pushToOther(id, user.id, (locale, name) => ({ title: t(locale, key, { name, when: formatWhen(meetupAt, locale, zone), place }), body: '' }));
    return toMessage(updated);
  }

  /** Meet-up times read in the chat's listing's country (else West Africa Time). */
  private async zoneOf(conversationId: string) {
    const row = await this.prisma.conversation.findUnique({ where: { id: conversationId }, select: { listing: { select: { country: true } } } });
    return zoneForCountry(row?.listing?.country);
  }

  async markRead(user: AuthUser, id: string) {
    await this.assertParticipant(user, id);
    await this.prisma.conversationParticipant.update({
      where: { conversationId_userId: { conversationId: id, userId: user.id } },
      data: { lastReadAt: new Date() },
    });
  }
}

@ApiTags('conversations')
@ApiBearerAuth()
@RequireAuth()
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  /** My chats, most recent activity first (drives the inbox and the chat bar). */
  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.conversations.list(user);
  }

  /** Open (or reopen) a chat with a person, optionally about one of their listings or yours. */
  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  open(@CurrentUser() user: AuthUser, @Body() dto: OpenConversationDto) {
    return this.conversations.open(user, dto);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.conversations.get(user, id);
  }

  @Get(':id/messages')
  messages(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query() q: MessagesQueryDto) {
    return this.conversations.messages(user, id, q);
  }

  @Post(':id/messages')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  send(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: SendMessageDto) {
    return this.conversations.send(user, id, dto);
  }

  /** Make an offer (or a counter-offer) on the chat's listing. */
  @Post(':id/offers')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  offer(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: MakeOfferDto) {
    return this.conversations.offer(user, id, dto);
  }

  /** Accept, decline or withdraw a pending offer. */
  @Put(':id/offers/:messageId')
  answerOffer(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('messageId') messageId: string, @Body() dto: AnswerOfferDto) {
    return this.conversations.answerOffer(user, id, messageId, dto);
  }

  /** Suggest a time and a public place to meet. */
  @Post(':id/meetups')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  proposeMeetup(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ProposeMeetupDto) {
    return this.conversations.proposeMeetup(user, id, dto);
  }

  /** Accept, decline or cancel a meet-up. */
  @Put(':id/meetups/:messageId')
  answerMeetup(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('messageId') messageId: string, @Body() dto: AnswerMeetupDto) {
    return this.conversations.answerMeetup(user, id, messageId, dto);
  }

  @Post(':id/read')
  @HttpCode(204)
  read(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.conversations.markRead(user, id);
  }
}

@Injectable()
export class BlocksService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: AuthUser): Promise<{ user: SellerSummary; at: string }[]> {
    const rows = await this.prisma.block.findMany({
      where: { blockerId: user.id },
      include: { blocked: { select: sellerSelect } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((b) => ({ user: toSeller(b.blocked), at: b.createdAt.toISOString() }));
  }

  async block(user: AuthUser, userId: string) {
    if (userId === user.id) throw new BadRequestException("You can't block yourself");
    if (!(await this.prisma.user.count({ where: { id: userId } }))) throw new NotFoundException('User not found');
    await this.prisma.block.upsert({
      where: { blockerId_blockedId: { blockerId: user.id, blockedId: userId } },
      create: { blockerId: user.id, blockedId: userId },
      update: {},
    });
  }

  async unblock(user: AuthUser, userId: string) {
    await this.prisma.block.deleteMany({ where: { blockerId: user.id, blockedId: userId } });
  }
}

@ApiTags('conversations')
@ApiBearerAuth()
@RequireAuth()
@Controller('me/blocks')
export class BlocksController {
  constructor(private readonly blocks: BlocksService) {}

  /** People I've blocked, most recent first. */
  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.blocks.list(user);
  }

  /** Stop messages both ways with this person. Idempotent. */
  @Put(':userId')
  @HttpCode(204)
  block(@CurrentUser() user: AuthUser, @Param('userId') userId: string) {
    return this.blocks.block(user, userId);
  }

  @Delete(':userId')
  @HttpCode(204)
  unblock(@CurrentUser() user: AuthUser, @Param('userId') userId: string) {
    return this.blocks.unblock(user, userId);
  }
}

@Module({
  controllers: [ConversationsController, BlocksController],
  providers: [ConversationsService, BlocksService],
})
export class ConversationsModule {}
