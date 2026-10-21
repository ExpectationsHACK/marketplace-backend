import { describe, expect, it, vi } from 'vitest';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { FileStore } from './file-store.js';
import { PHOTO_EDGE, THUMB_EDGE, processPhoto } from './images.js';
import { S3Store, type ObjectStore } from './object-store.js';

const photo = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#1e3264' } })
    // A phone-style photo: GPS position in its EXIF.
    .withExifMerge({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '6/1 31/1 0/1' } })
    .jpeg()
    .toBuffer();

describe('processPhoto', () => {
  it('shrinks big photos, never enlarges small ones, and strips metadata', async () => {
    const original = await photo(4000, 3000);
    expect((await sharp(original).metadata()).exif).toBeDefined();

    const { full, thumb } = await processPhoto(original);
    const fullMeta = await sharp(full).metadata();
    expect([fullMeta.format, fullMeta.width, fullMeta.height]).toEqual(['webp', PHOTO_EDGE, 1200]);
    expect(fullMeta.exif).toBeUndefined();
    expect((await sharp(thumb).metadata()).width).toBe(THUMB_EDGE);

    const small = await processPhoto(await photo(300, 200));
    expect((await sharp(small.full).metadata()).width).toBe(300);
  });
});

/** A store in memory, to watch what FileStore writes. */
function memoryStore(): ObjectStore & { keys: () => string[] } {
  const objects = new Map<string, Buffer>();
  return {
    put: async (key, data) => void objects.set(key, data),
    get: async (key) => (objects.has(key) ? { data: objects.get(key)! } : null),
    delete: async (key) => void objects.delete(key),
    keys: () => [...objects.keys()],
  };
}

describe('FileStore', () => {
  it('stores a photo and its thumbnail under fresh names, and reads them back', async () => {
    const pub = memoryStore();
    const files = FileStore.withStores(pub, memoryStore());
    const saved = await files.savePublicImage(await photo(800, 600));
    expect(saved.path).toMatch(/^\/uploads\/[0-9a-f-]{36}\.webp$/);
    expect(pub.keys().sort()).toEqual([saved.path.slice(9), saved.thumbnailPath.slice(9)].sort());
    expect((await files.readPublic(saved.thumbnailPath.slice(9))).mimeType).toBe('image/webp');
    await expect(files.readPublic('../secret.webp')).rejects.toThrow('File not found');
  });

  it('refuses things that only look like photos, and pixel bombs', async () => {
    const files = FileStore.withStores(memoryStore(), memoryStore());
    const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100)]);
    await expect(files.savePublicImage(fake)).rejects.toThrow(/JPEG, PNG or WebP/);
    // A tiny PNG whose header claims 10000 x 10000 (100 megapixels, over the 40 MP limit).
    const bomb = Buffer.from(await sharp({ create: { width: 2, height: 2, channels: 3, background: '#000' } }).png().toBuffer());
    bomb.writeUInt32BE(10_000, 16);
    bomb.writeUInt32BE(10_000, 20);
    bomb.writeUInt32BE(crc32(bomb.subarray(12, 29)), 29); // a valid IHDR checksum, so only the size is wrong
    await expect(sharp(bomb).metadata()).resolves.toMatchObject({ width: 10_000, height: 10_000 });
    await expect(files.savePublicImage(bomb)).rejects.toThrow(/JPEG, PNG or WebP/);
  });

  it('re-encodes document photos privately, and keeps PDFs as sent', async () => {
    const priv = memoryStore();
    const files = FileStore.withStores(memoryStore(), priv);
    const key = await files.savePrivateDocument(await photo(1000, 700), true);
    expect(key).toMatch(/\.jpg$/);
    expect((await sharp((await files.readPrivate(key)).data).metadata()).exif).toBeUndefined();
    const pdf = await files.savePrivateDocument(Buffer.from('%PDF-1.4\n'), true);
    expect((await files.readPrivate(pdf)).data.toString()).toBe('%PDF-1.4\n');
  });
});

describe('S3Store', () => {
  it('writes under its prefix and maps a missing key to null', async () => {
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof GetObjectCommand) throw Object.assign(new Error('gone'), { name: 'NoSuchKey' });
      return {};
    });
    const store = new S3Store({ send } as unknown as S3Client, 'sokoni-uploads', 'public/');
    await store.put('a.webp', Buffer.from('x'), 'image/webp');
    const put = send.mock.calls[0][0] as PutObjectCommand;
    expect(put).toBeInstanceOf(PutObjectCommand);
    expect(put.input).toMatchObject({ Bucket: 'sokoni-uploads', Key: 'public/a.webp', ContentType: 'image/webp' });
    expect(await store.get('missing.webp')).toBeNull();
  });
});
