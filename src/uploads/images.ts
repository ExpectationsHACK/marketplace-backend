import sharp from 'sharp';

/** Big enough for any phone screen, small enough for mobile data. */
export const PHOTO_EDGE = 1600;
/** Cards and shelves: a 4:3 tile is under 300px wide on most screens, so 480 covers 2x. */
export const THUMB_EDGE = 480;
/** ID documents keep their small print legible. */
export const DOCUMENT_EDGE = 2400;
/** Refuses decompression bombs: a 5 MB file that unpacks to billions of pixels. */
const MAX_INPUT_PIXELS = 40_000_000;

function load(buf: Buffer) {
  // rotate() applies the camera's orientation; every output below drops all
  // metadata (sharp's default), including the GPS position phones embed.
  return sharp(buf, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS }).rotate();
}

/** A public photo: WebP at up to PHOTO_EDGE, plus a THUMB_EDGE thumbnail (never enlarged), and its fingerprint. */
export async function processPhoto(buf: Buffer): Promise<{ full: Buffer; thumb: Buffer; fingerprint: string }> {
  const fit = (edge: number) => ({ width: edge, height: edge, fit: 'inside' as const, withoutEnlargement: true });
  const [full, thumb, fingerprint] = await Promise.all([
    load(buf).resize(fit(PHOTO_EDGE)).webp({ quality: 80 }).toBuffer(),
    load(buf).resize(fit(THUMB_EDGE)).webp({ quality: 75 }).toBuffer(),
    differenceHash(buf),
  ]);
  return { full, thumb, fingerprint };
}

/**
 * A 64-bit difference hash: shrink to 9x8 grey pixels and record, for each
 * row, whether each pixel is brighter than the next. Resizing, recompressing
 * or small edits change few bits, so the same photo posted twice hashes the
 * same or within a few bits (see hammingDistance). 16 hex characters.
 */
export async function differenceHash(buf: Buffer): Promise<string> {
  const pixels = await load(buf).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits = (bits << 1n) | (pixels[y * 9 + x] > pixels[y * 9 + x + 1] ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, '0');
}

/** Bits that differ between two hashes from differenceHash (0 = the same picture, as far as it can tell). */
export function hammingDistance(a: string, b: string): number {
  let diff = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (diff) {
    count += Number(diff & 1n);
    diff >>= 1n;
  }
  return count;
}

/** A document photo: upright, metadata gone, JPEG at up to DOCUMENT_EDGE. */
export async function processDocumentImage(buf: Buffer): Promise<Buffer> {
  return load(buf).resize({ width: DOCUMENT_EDGE, height: DOCUMENT_EDGE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
}
