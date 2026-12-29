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

/** The names of a PNG's blocks, as the number that their four letters make. */
const PNG_CHUNK = {
  IHDR: 0x49484452,
  IEND: 0x49454e44,
  acTL: 0x6163544c,
  fcTL: 0x6663544c,
  fdAT: 0x66644154,
};

/** Steps from block to block that remain. A long file made of tiny blocks would hold up the app. */
export interface PictureSteps {
  left: number;
}

/** All frames together: each is drawn onto the whole screen that the file names, or is larger. */
function gifPixels(byte: ReadByte, steps: PictureSteps): number | null {
  const short = (at: number) => byte(at) | (byte(at + 1) << 8);
  const colors = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const screen = short(6) * short(8);
  let pixels = 0;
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
      pixels += Math.max(screen, width * (short(at + 3) + short(at + 7)));
      at += 11 + colors(byte(at + 9));
      blocks = true;
    } else return kind === 0x3b ? pixels : null;
  }
  return null;
}

/** Null for an animated one: its frames are a stream, each as large as the picture. */
function pngPixels(byte: ReadByte, steps: PictureSteps): number | null {
  const long = (at: number) =>
    byte(at) * 2 ** 24 + ((byte(at + 1) << 16) | (byte(at + 2) << 8) | byte(at + 3));
  if (long(12) !== PNG_CHUNK.IHDR || byte(23) === -1) return null;
  for (let at = 8; steps.left > 0; steps.left -= 1) {
    const kind = byte(at + 7) === -1 ? PNG_CHUNK.IEND : long(at + 4);
    if (kind === PNG_CHUNK.IEND) return long(16) * long(20);
    // Four letters, or it is no block and the picture is broken.
    if ((kind & 0xc0c0c0c0) !== 0x40404040) return null;
    if (kind === PNG_CHUNK.acTL || kind === PNG_CHUNK.fcTL || kind === PNG_CHUNK.fdAT) return null;
    at += 12 + long(at);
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
  // The second bit says that it is animated, and then its frames count like a PNG's.
  if (kind === "VP8X")
    return byte(20) & 2
      ? null
      : (1 + short(24) + (byte(26) << 16)) * (1 + short(27) + (byte(29) << 16));
  if (kind === "VP8 ") return (short(26) & 0x3fff) * (short(28) & 0x3fff);
  if (kind !== "VP8L" || byte(20) !== 0x2f) return null;
  const width = 1 + (short(21) & 0x3fff);
  return width * (1 + (((short(22) >> 6) | (byte(24) << 10)) & 0x3fff));
}

/**
 * How many pixels a base64 PNG, JPEG, GIF or WebP file fills once it is drawn, read from its
 * headers without decoding it. A small file can hold a picture of gigabytes. It goes by what the
 * file is, not by what it is called, because browsers do too. Null when the size cannot be read,
 * also because no steps are left, and for an animated PNG or WebP.
 */
export function picturePixels(base64: string, steps: PictureSteps): number | null {
  const byte = byteReader(base64);
  const text = (at: number, length: number) =>
    Array.from({ length }, (_, index) => String.fromCharCode(Math.max(0, byte(at + index)))).join(
      "",
    );
  let pixels: number | null = null;
  if (text(0, 8) === "\x89PNG\r\n\x1a\n") pixels = pngPixels(byte, steps);
  else if (/^GIF8[79]a$/.test(text(0, 6))) pixels = gifPixels(byte, steps);
  else if (byte(0) === 0xff && byte(1) === 0xd8) pixels = jpegPixels(byte, steps);
  else if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP" && byte(29) !== -1)
    pixels = webpPixels(byte, text(12, 4));
  return pixels !== null && pixels > 0 ? pixels : null;
}
