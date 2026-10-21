import sharp from 'sharp';
import { differenceHash, hammingDistance } from '../uploads/images.js';
import { isPushEndpoint } from '../push/push.module.js';
import { findDuplicates } from './staff.module.js';
import { categoryLabel, formatWhen, t, zoneForCountry } from '../common/i18n.js';

/** A photo with a left-to-right gradient and a dark block, so it has structure to hash. */
async function picture(width: number, height: number, flip = false) {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const v = Math.round((255 * (flip ? width - x : x)) / width);
      const block = x > width / 3 && x < width / 2 && y > height / 4 && y < height / 2;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = block ? 20 : v;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}

describe('photo fingerprints', () => {
  it('match across resizing and recompression, and tell different pictures apart', async () => {
    const big = await picture(800, 600);
    const small = await sharp(await picture(800, 600)).resize(200).webp({ quality: 40 }).toBuffer();
    const other = await picture(800, 600, true);
    const [a, b, c] = await Promise.all([differenceHash(big), differenceHash(small), differenceHash(other)]);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(hammingDistance(a, b)).toBeLessThanOrEqual(4);
    expect(hammingDistance(a, c)).toBeGreaterThan(16);
    expect(hammingDistance(a, a)).toBe(0);
  });
});

describe('push endpoints', () => {
  it('accepts the browsers’ push services only', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
      'https://web.push.apple.com/QAbc',
    ]) {
      expect(isPushEndpoint(ok)).toBe(true);
    }
    for (const bad of [
      'http://fcm.googleapis.com/x',
      'https://fcm.googleapis.com.attacker.example/x',
      'https://notify.windows.com.attacker.example/x',
      'https://127.0.0.1/x',
      'https://fcm.googleapis.com:8443/x',
      'https://a:b@fcm.googleapis.com/x',
      'not a url',
    ]) {
      expect(isPushEndpoint(bad)).toBe(false);
    }
  });
});

describe('duplicate listings', () => {
  it('groups a shared photo across sellers and a seller’s repeated title, nothing else', () => {
    const hashes = new Map([
      ['/uploads/a.webp', 'f0f0f0f0f0f0f0f0'],
      ['/uploads/b.webp', 'f0f0f0f0f0f0f0f1'], // one bit off: the same picture
      ['/uploads/c.webp', '0f0f0f0f0f0f0f0f'],
    ]);
    const groups = findDuplicates(
      [
        { id: 'l1', sellerId: 's1', title: 'Red kettle', photos: ['/uploads/a.webp'] },
        { id: 'l2', sellerId: 's2', title: 'Kettle', photos: ['/uploads/b.webp'] },
        { id: 'l3', sellerId: 's3', title: 'Lamp', photos: ['/uploads/c.webp'] },
        { id: 'l4', sellerId: 's4', title: 'Phone charger!!', photos: [] },
        { id: 'l5', sellerId: 's4', title: 'phone  charger', photos: [] },
        { id: 'l6', sellerId: 's5', title: 'Phone charger', photos: [] },
      ],
      hashes,
    );
    expect(groups.map((g) => ({ reason: g.reason, ids: [...g.ids].sort() }))).toEqual([
      { reason: 'SAME_PHOTO', ids: ['l1', 'l2'] },
      { reason: 'SAME_TITLE', ids: ['l4', 'l5'] },
    ]);
  });
});

describe('server-written text', () => {
  it('fills placeholders in the reader’s language, falling back to English', () => {
    expect(t('fr', 'pushOffer', { name: 'Amara', amount: 'NGN 5,000' })).toBe('Amara propose NGN 5,000');
    expect(t('sw', 'pushTestTitle')).toBe('Arifa zimewashwa');
    expect(t('xx', 'pushTestTitle')).toBe('Notifications are on');
    expect(categoryLabel('fr', 'FOR_SALE')).toBe('À vendre');
    expect(zoneForCountry('Kenya')).toBe('Africa/Nairobi');
    expect(zoneForCountry(undefined)).toBe('Africa/Lagos');
    expect(formatWhen(new Date('2026-10-24T13:00:00Z'), 'en', 'Africa/Lagos')).toMatch(/Sat.*24 Oct.*14:00/);
  });
});
