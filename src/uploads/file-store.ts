import { Injectable, NotFoundException, UnsupportedMediaTypeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { Env } from '../config/env.js';
import { processDocumentImage, processPhoto } from './images.js';
import { DiskStore, S3Store, type ObjectStore } from './object-store.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

type Kind = { ext: 'jpg' | 'png' | 'webp' | 'pdf'; mime: string };

/** Detect the real type from the file's first bytes; the client's Content-Type is not trusted. */
export function sniff(buf: Buffer): Kind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  if (buf.length >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') return { ext: 'pdf', mime: 'application/pdf' };
  return null;
}

const MIME_BY_EXT: Record<Kind['ext'], string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };

/** A stored file's name: a random UUID and its extension. Nothing a client chose. */
export const STORED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$/;
/** Public names also include each photo's thumbnail, `<uuid>-480.webp`. */
export const PUBLIC_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-480)?\.(jpg|png|webp)$/;

/**
 * Two kinds of file, kept apart:
 * - Public photos (listings, products, shops, avatars). Re-encoded on the way
 *   in (upright, metadata and GPS stripped, WebP at up to 1600px, plus a
 *   480px thumbnail) and served to anyone at /uploads/<name>.
 * - Private documents (ID cards, selfies): photos re-encoded the same way at
 *   a legible size, PDFs as sent. Only ever streamed to moderators.
 * PDFs are never public, so Sokoni's domain can't be used to host one.
 *
 * Where the bytes go is STORAGE_DRIVER: a folder on disk, or an S3-compatible bucket.
 */
@Injectable()
export class FileStore {
  private readonly publicStore: ObjectStore;
  private readonly privateStore: ObjectStore;

  constructor(config: ConfigService<Env, true>) {
    const get = <K extends keyof Env>(key: K) => config.get(key, { infer: true });
    if (get('STORAGE_DRIVER') === 's3') {
      const client = S3Store.client({
        region: get('S3_REGION'),
        endpoint: get('S3_ENDPOINT'),
        accessKeyId: get('S3_ACCESS_KEY_ID'),
        secretAccessKey: get('S3_SECRET_ACCESS_KEY'),
        forcePathStyle: get('S3_FORCE_PATH_STYLE'),
      });
      this.publicStore = new S3Store(client, get('S3_BUCKET'), 'public/');
      this.privateStore = new S3Store(client, get('S3_PRIVATE_BUCKET') || get('S3_BUCKET'), 'private/');
    } else {
      this.publicStore = new DiskStore(get('UPLOAD_DIR'));
      this.privateStore = new DiskStore(get('PRIVATE_UPLOAD_DIR'));
    }
  }

  /** For tests: swap in any stores. */
  static withStores(publicStore: ObjectStore, privateStore: ObjectStore): FileStore {
    const store = Object.create(FileStore.prototype) as FileStore;
    Object.assign(store, { publicStore, privateStore });
    return store;
  }

  private async decode<T>(work: () => Promise<T>, refusal: string): Promise<T> {
    try {
      return await work();
    } catch {
      // Corrupt, truncated, or too many pixels: not a photo we'll keep.
      throw new UnsupportedMediaTypeException(refusal);
    }
  }

  /** A listing, product, shop or profile photo. Returns its public path (and its thumbnail's). */
  async savePublicImage(buf: Buffer) {
    const refusal = 'Upload a JPEG, PNG or WebP photo';
    const kind = sniff(buf);
    if (!kind || kind.ext === 'pdf') throw new UnsupportedMediaTypeException(refusal);
    const { full, thumb, fingerprint } = await this.decode(() => processPhoto(buf), refusal);
    const id = randomUUID();
    await Promise.all([this.publicStore.put(`${id}.webp`, full, 'image/webp'), this.publicStore.put(`${id}-480.webp`, thumb, 'image/webp')]);
    return { path: `/uploads/${id}.webp`, thumbnailPath: `/uploads/${id}-480.webp`, mimeType: 'image/webp', size: full.length, fingerprint };
  }

  /** Deletes a public photo and its thumbnail, given its stored path (/uploads/<name>). Anything else is ignored. */
  async removePublic(path: string) {
    const name = path.replace(/^\/uploads\//, '');
    if (!PUBLIC_NAME.test(name)) return;
    const base = name.replace(/(-480)?\.(jpg|png|webp)$/, '');
    await Promise.all([this.publicStore.delete(name), this.publicStore.delete(`${base}-480.webp`)]);
  }

  /** Deletes a private document by its storage key. */
  async removePrivate(key: string) {
    if (STORED_NAME.test(key)) await this.privateStore.delete(key);
  }

  async readPublic(name: string): Promise<{ data: Buffer; mimeType: string }> {
    if (!PUBLIC_NAME.test(name)) throw new NotFoundException('File not found');
    const found = await this.publicStore.get(name);
    if (!found) throw new NotFoundException('File not found');
    return { data: found.data, mimeType: MIME_BY_EXT[name.split('.').pop() as Kind['ext']] };
  }

  /** An identity document (photo or PDF) or a selfie (photo). Returns a private storage key. */
  async savePrivateDocument(buf: Buffer, allowPdf: boolean) {
    const refusal = allowPdf ? 'Upload a JPEG, PNG or WebP photo, or a PDF' : 'Upload a JPEG, PNG or WebP photo';
    const kind = sniff(buf);
    if (!kind || (kind.ext === 'pdf' && !allowPdf)) throw new UnsupportedMediaTypeException(refusal);
    const id = randomUUID();
    if (kind.ext === 'pdf') {
      await this.privateStore.put(`${id}.pdf`, buf, 'application/pdf');
      return `${id}.pdf`;
    }
    const image = await this.decode(() => processDocumentImage(buf), refusal);
    await this.privateStore.put(`${id}.jpg`, image, 'image/jpeg');
    return `${id}.jpg`;
  }

  async readPrivate(key: string): Promise<{ data: Buffer; mimeType: string }> {
    if (!STORED_NAME.test(key)) throw new NotFoundException('File not found');
    const found = await this.privateStore.get(key);
    if (!found) throw new NotFoundException('File not found');
    return { data: found.data, mimeType: MIME_BY_EXT[key.split('.').pop() as Kind['ext']] };
  }
}
