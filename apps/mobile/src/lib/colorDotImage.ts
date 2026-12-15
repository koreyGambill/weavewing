import { Base64 } from "effect/encoding";

// Native menus tint SF Symbols with the label color, so a colored dot has to be an untinted image.

const POINT_SIZE = 14;
const SCALE = 3;
const PIXELS = POINT_SIZE * SCALE;
const SAMPLES = 4;

let crcTable: Uint32Array | undefined;

function crc32(bytes: Uint8Array) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    return value >>> 0;
  });
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function uint32(value: number) {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function chunk(type: string, data: Uint8Array) {
  const typed = Uint8Array.from([...type].map((char) => char.charCodeAt(0)));
  const body = new Uint8Array(typed.length + data.length);
  body.set(typed);
  body.set(data, typed.length);
  return [...uint32(data.length), ...body, ...uint32(crc32(body))];
}

/** Zlib with uncompressed blocks: the image is a few kilobytes, so compression buys nothing. */
function zlibStored(data: Uint8Array) {
  const out = [0x78, 0x01];
  for (let offset = 0; offset < data.length || offset === 0; offset += 0xffff) {
    const block = data.subarray(offset, offset + 0xffff);
    const last = offset + 0xffff >= data.length ? 1 : 0;
    out.push(last, block.length & 0xff, block.length >>> 8);
    out.push(~block.length & 0xff, (~block.length >>> 8) & 0xff, ...block);
  }
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  out.push(...uint32(((b << 16) | a) >>> 0));
  return Uint8Array.from(out);
}

function parseHexColor(color: string) {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (match === null) return null;
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff] as const;
}

/** A filled circle in `color` as an RGBA PNG, antialiased by supersampling each pixel. */
export function colorDotPng(color: string): Uint8Array | null {
  const rgb = parseHexColor(color);
  if (rgb === null) return null;
  const center = PIXELS / 2;
  const radius = PIXELS / 2 - SCALE;
  const rowLength = 1 + PIXELS * 4;
  const raw = new Uint8Array(rowLength * PIXELS);
  for (let y = 0; y < PIXELS; y += 1) {
    for (let x = 0; x < PIXELS; x += 1) {
      let inside = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const dx = x + (sx + 0.5) / SAMPLES - center;
          const dy = y + (sy + 0.5) / SAMPLES - center;
          if (dx * dx + dy * dy <= radius * radius) inside += 1;
        }
      }
      const at = y * rowLength + 1 + x * 4;
      raw.set([rgb[0], rgb[1], rgb[2], Math.round((inside / SAMPLES ** 2) * 255)], at);
    }
  }
  const header = Uint8Array.from([...uint32(PIXELS), ...uint32(PIXELS), 8, 6, 0, 0, 0]);
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk("IHDR", header),
    ...chunk("IDAT", zlibStored(raw)),
    ...chunk("IEND", new Uint8Array()),
  ]);
}

const sources = new Map<string, { uri: string; width: number; height: number; scale: number }>();

/** An image source for a dot in `color`, or null when the color is not `#rrggbb`. */
export function colorDotImageSource(color: string) {
  const cached = sources.get(color);
  if (cached) return cached;
  const png = colorDotPng(color);
  if (png === null) return null;
  const source = {
    uri: `data:image/png;base64,${Base64.encode(png)}`,
    width: POINT_SIZE,
    height: POINT_SIZE,
    scale: SCALE,
  };
  sources.set(color, source);
  return source;
}
