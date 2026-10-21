import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** Where uploaded bytes live. Keys are generated names (see STORED_NAME), never client input. */
export interface ObjectStore {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  /** null when there's no such object. */
  get(key: string): Promise<{ data: Buffer; contentType?: string } | null>;
  /** Removes the object; a missing one is fine. */
  delete(key: string): Promise<void>;
}

/** A folder on this server: fine for one machine, lost with it. */
export class DiskStore implements ObjectStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = resolve(dir);
  }

  async put(key: string, data: Buffer): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, key), data);
  }

  async get(key: string) {
    try {
      return { data: await readFile(join(this.dir, key)) };
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(join(this.dir, key), { force: true });
  }
}

/**
 * Any S3-compatible bucket: AWS S3, Cloudflare R2, Supabase Storage, MinIO.
 * Objects are written private; the API serves public photos itself (with
 * its safety headers) and only ever streams documents to moderators. Keep
 * the bucket private, with no public access.
 */
export class S3Store implements ObjectStore {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
    private readonly prefix: string,
  ) {}

  static client(opts: { region: string; endpoint?: string; accessKeyId: string; secretAccessKey: string; forcePathStyle: boolean }) {
    return new S3Client({
      region: opts.region,
      endpoint: opts.endpoint || undefined,
      forcePathStyle: opts.forcePathStyle,
      credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    });
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.prefix + key,
        Body: data,
        ContentType: contentType,
        // Names are random and never reused.
        CacheControl: 'private, max-age=31536000, immutable',
      }),
    );
  }

  async get(key: string) {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.prefix + key }));
      if (!res.Body) return null;
      return { data: Buffer.from(await res.Body.transformToByteArray()), contentType: res.ContentType };
    } catch (error) {
      if (error instanceof NoSuchKey || (error as { name?: string }).name === 'NoSuchKey' || (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    // S3 answers 204 for a missing key too.
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.prefix + key }));
  }
}
