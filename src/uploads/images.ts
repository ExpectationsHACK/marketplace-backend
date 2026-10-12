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

/** A public photo: WebP at up to PHOTO_EDGE, plus a THUMB_EDGE thumbnail. Never enlarged. */
export async function processPhoto(buf: Buffer): Promise<{ full: Buffer; thumb: Buffer }> {
  const fit = (edge: number) => ({ width: edge, height: edge, fit: 'inside' as const, withoutEnlargement: true });
  const [full, thumb] = await Promise.all([
    load(buf).resize(fit(PHOTO_EDGE)).webp({ quality: 80 }).toBuffer(),
    load(buf).resize(fit(THUMB_EDGE)).webp({ quality: 75 }).toBuffer(),
  ]);
  return { full, thumb };
}

/** A document photo: upright, metadata gone, JPEG at up to DOCUMENT_EDGE. */
export async function processDocumentImage(buf: Buffer): Promise<Buffer> {
  return load(buf).resize({ width: DOCUMENT_EDGE, height: DOCUMENT_EDGE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
}
