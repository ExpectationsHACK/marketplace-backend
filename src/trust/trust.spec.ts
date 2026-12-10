import { localizeResponseTime, replyStats, responseTimeLabel, scoreTrust, type TrustInputs } from './trust.js';

const base: TrustInputs = { phoneVerified: true, idVerified: false, accountAgeDays: 0, reviewCount: 0, averageRating: 0, replyRate: null, takedowns: 0 };
const at = (minutes: number) => new Date(Date.UTC(2026, 9, 1, 12, 0) + minutes * 60_000);

describe('scoreTrust', () => {
  it('starts a brand-new account at 50 (base plus a confirmed phone)', () => {
    expect(scoreTrust(base).score).toBe(50);
  });

  it('adds up what happened, and every point is explained', () => {
    const { score, factors } = scoreTrust({ ...base, idVerified: true, accountAgeDays: 400, reviewCount: 10, averageRating: 5, replyRate: 1 });
    expect(score).toBe(40 + 10 + 20 + 10 + 10 + 10);
    expect(factors.reduce((s, f) => s + f.points, 0)).toBe(score);
    expect(factors.map((f) => f.label)).toContain('ID checked by Sokoni');
  });

  it('lets bad reviews and takedowns pull a score down, within 0–100', () => {
    expect(scoreTrust({ ...base, reviewCount: 10, averageRating: 1 }).score).toBe(40);
    expect(scoreTrust({ ...base, takedowns: 2 }).score).toBe(30);
    expect(scoreTrust({ ...base, phoneVerified: false, takedowns: 9, reviewCount: 10, averageRating: 1 }).score).toBe(0);
  });

  it("words every factor in the reader's language, with the same points", () => {
    const inputs = { ...base, idVerified: true, accountAgeDays: 100, reviewCount: 3, averageRating: 4.5, replyRate: 0.9, takedowns: 1 };
    const en = scoreTrust(inputs);
    const fr = scoreTrust(inputs, 'fr');
    const sw = scoreTrust(inputs, 'sw');
    expect(fr.factors.map((f) => [f.kind, f.points])).toEqual(en.factors.map((f) => [f.kind, f.points]));
    expect(fr.factors.map((f) => f.label)).toEqual([
      'Point de départ de chaque compte',
      'Numéro de téléphone confirmé',
      "Pièce d'identité vérifiée par Sokoni",
      'Sur Sokoni depuis 3 mois',
      '4.5★ sur 3 avis',
      'Répond à 90 % des messages en moins d’un jour',
      '1 annonce retirée par Sokoni',
    ]);
    expect(sw.factors.find((f) => f.kind === 'age')?.label).toBe('Yuko Sokoni kwa miezi 3');
    expect(en.factors.find((f) => f.kind === 'reviews')?.label).toBe('4.5★ from 3 reviews');
  });

  it('weighs a single review lightly', () => {
    expect(scoreTrust({ ...base, reviewCount: 1, averageRating: 5 }).score).toBe(51);
  });
});

describe('replyStats', () => {
  const now = at(60 * 24 * 10);
  it('measures each turn the other person starts, to this person\'s next message', () => {
    const thread = [
      { senderId: 'buyer', createdAt: at(0) },
      { senderId: 'buyer', createdAt: at(5) }, // same turn: not a new prompt
      { senderId: 'me', createdAt: at(30) },
      { senderId: 'buyer', createdAt: at(100) },
      { senderId: 'me', createdAt: at(110) },
      { senderId: 'buyer', createdAt: at(200) },
      { senderId: 'me', createdAt: at(200 + 60 * 30) }, // 30 hours later
    ];
    const stats = replyStats('me', [thread], now);
    expect(stats.replyRate).toBeCloseTo(2 / 3);
    expect(stats.medianMinutes).toBe(30);
  });

  it("doesn't judge on too few chats", () => {
    expect(replyStats('me', [[{ senderId: 'buyer', createdAt: at(0) }, { senderId: 'me', createdAt: at(1) }]], now)).toEqual({ replyRate: null, medianMinutes: null });
  });
});

describe('responseTimeLabel', () => {
  it('describes the median plainly', () => {
    expect(responseTimeLabel(20)).toBe('usually replies within an hour');
    expect(responseTimeLabel(300)).toBe('usually replies within a few hours');
    expect(responseTimeLabel(1000)).toBe('usually replies within a day');
    expect(responseTimeLabel(5000)).toBe('usually takes more than a day to reply');
    expect(responseTimeLabel(20, 'sw')).toBe('kwa kawaida hujibu ndani ya saa moja');
  });

  it('translates a stored (English) label for the reader, and leaves unknown text alone', () => {
    expect(localizeResponseTime('usually replies within a few hours', 'fr')).toBe('répond généralement en quelques heures');
    expect(localizeResponseTime('usually replies within a few hours', 'en')).toBe('usually replies within a few hours');
    expect(localizeResponseTime('something else', 'sw')).toBe('something else');
  });
});
