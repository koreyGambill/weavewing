/** Reads one byte out of base64 text, or -1 where there is none. */
type ReadByte = (index: number) => number;

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUES = new Map(Array.from(DIGITS, (digit, value) => [digit.charCodeAt(0), value]));

function byteReader(base64: string): ReadByte {
  const digit = (index: number) => VALUES.get(base64.charCodeAt(index)) ?? -1;
  return (index) => {
    const from = Math.floor(index / 3) * 4 + (index % 3);
    const high = digit(from);
    const low = digit(from + 1);
    if (high < 0 || low < 0) return -1;
    const shift = (index % 3) * 2;
    return ((high << (2 + shift)) | (low >> (4 - shift))) & 0xff;
  };
}

/** Steps from block to block that remain. A long file made of tiny blocks would hold up the app. */
export interface PictureSteps {
  left: number;
}

/** The largest area that a frame spans. A frame may be larger than the screen that the file names. */
function gifPixels(byte: ReadByte, steps: PictureSteps): number | null {
  const short = (at: number) => byte(at) | (byte(at + 1) << 8);
  const colors = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let pixels = short(6) * short(8);
  let at = 13 + colors(byte(10));
  let blocks = false;
  for (; steps.left > 0; steps.left -= 1) {
    const kind = byte(at);
    if (kind === -1) return null;
    if (blocks) {
      blocks = kind !== 0;
      at += kind + 1;
    } else if (kind === 0x21) {
      at += 2;
      blocks = true;
    } else if (kind === 0x2c) {
      const width = short(at + 1) + short(at + 5);
      pixels = Math.max(pixels, width * (short(at + 3) + short(at + 7)));
      at += 11 + colors(byte(at + 9));
      blocks = true;
    } else return kind === 0x3b ? pixels : null;
  }
  return null;
}

function jpegPixels(byte: ReadByte, steps: PictureSteps): number | null {
  const short = (at: number) => (byte(at) << 8) | byte(at + 1);
  let at = 2;
  for (; steps.left > 0; steps.left -= 1) {
    if (byte(at) !== 0xff) return null;
    const marker = byte(at + 1);
    if (marker === 0xff) at += 1;
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return byte(at + 8) === -1 ? null : short(at + 5) * short(at + 7);
    // Before the size only segments with a length may stand.
    else if (marker < 0xc4 || (marker >= 0xd0 && marker <= 0xda) || short(at + 2) < 2) return null;
    else at += 2 + short(at + 2);
  }
  return null;
}

function webpPixels(byte: ReadByte, kind: string): number | null {
  const short = (at: number) => byte(at) | (byte(at + 1) << 8);
  if (kind === "VP8X")
    return (1 + short(24) + (byte(26) << 16)) * (1 + short(27) + (byte(29) << 16));
  if (kind === "VP8 ") return (short(26) & 0x3fff) * (short(28) & 0x3fff);
  if (kind !== "VP8L" || byte(20) !== 0x2f) return null;
  const width = 1 + (short(21) & 0x3fff);
  return width * (1 + (((short(22) >> 6) | (byte(24) << 10)) & 0x3fff));
}

/**
 * How many pixels a base64 PNG, JPEG, GIF or WebP file fills once it is drawn, read from its
 * headers without decoding it. A small file can hold a picture of gigabytes. It goes by what the
 * file is, not by what it is called, because browsers do too. Null when the size cannot be read,
 * also because no steps are left.
 */
export function picturePixels(base64: string, steps: PictureSteps): number | null {
  const byte = byteReader(base64);
  const text = (at: number, length: number) =>
    Array.from({ length }, (_, index) => String.fromCharCode(Math.max(0, byte(at + index)))).join(
      "",
    );
  const long = (at: number) =>
    byte(at) * 2 ** 24 + ((byte(at + 1) << 16) | (byte(at + 2) << 8) | byte(at + 3));
  let pixels: number | null = null;
  if (text(0, 8) === "\x89PNG\r\n\x1a\n" && text(12, 4) === "IHDR")
    pixels = byte(23) === -1 ? null : long(16) * long(20);
  else if (/^GIF8[79]a$/.test(text(0, 6))) pixels = gifPixels(byte, steps);
  else if (byte(0) === 0xff && byte(1) === 0xd8) pixels = jpegPixels(byte, steps);
  else if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP" && byte(29) !== -1)
    pixels = webpPixels(byte, text(12, 4));
  return pixels !== null && pixels > 0 ? pixels : null;
}
