// Review attachments: the limits and the type check by first bytes, shared by review.ts and the import script.
// No imports, so a plain .mjs script can import this file on Node's type stripping.
//   FILE_BYTES         the most one file may hold
//   FILES_PER_COMMENT  the most files one comment may carry
//   PART_BYTES         the most one upload part may carry (a Vercel function refuses bodies over 4.5 MB)
//   SITE_FILE_BYTES    the most all of a site's review files may hold together
//   sniffType          the media type the first bytes say, or null when they are not an image or PDF we accept

export const FILE_BYTES = 10_000_000;
export const FILES_PER_COMMENT = 4;
export const PART_BYTES = 3_000_000;
export const SITE_FILE_BYTES = 500_000_000;

/** Every type sniffType can answer. A stored type outside this list is never served as itself. */
export const FILE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/heic', 'application/pdf'];

const ascii = (bytes: Uint8Array, at: number, s: string): boolean => {
  if (bytes.length < at + s.length) return false;
  for (let i = 0; i < s.length; i++) if (bytes[at + i] !== s.charCodeAt(i)) return false;
  return true;
};

/**
 * The type the first bytes say: png (89 50 4E 47), jpeg (FF D8 FF), gif (GIF8), webp (RIFF, then WEBP at byte 8),
 * heic (ftypheic, ftypheix or ftypmif1 at byte 4) or pdf (%PDF-). Null for anything else, a short buffer included.
 */
export function sniffType(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length < 3) return null;
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 'GIF8')) return 'image/gif';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp';
  if (ascii(bytes, 4, 'ftypheic') || ascii(bytes, 4, 'ftypheix') || ascii(bytes, 4, 'ftypmif1')) return 'image/heic';
  if (ascii(bytes, 0, '%PDF-')) return 'application/pdf';
  return null;
}
