import { expect, it } from "vite-plus/test";

import { picturePixels as readPixels } from "./pictureSize.ts";

const picturePixels = (base64: string) => readPixels(base64, { left: 1_000 });

const file = (...parts: readonly (string | readonly number[])[]) =>
  btoa(
    parts.map((part) => (typeof part === "string" ? part : String.fromCharCode(...part))).join(""),
  );
const zeros = (count: number) => Array.from({ length: count }, () => 0);

const PNG = "\x89PNG\r\n\x1a\n";
/** 300 x 200, low byte first and high byte first. */
const LOW = [44, 1, 200, 0];
const HIGH = [0, 200, 1, 44];

it("reads the size of each kind of picture from its headers", () => {
  const gif = (...blocks: readonly (readonly number[])[]) =>
    file("GIF89a", LOW, [0x80, 0, 0], zeros(6), blocks.flat());
  const frame = (left: number, size: readonly number[]) =>
    [0x2c, left, 0, 0, 0].concat(size, [0, 2, 2, 0x4c, 1, 0]);
  const sizes = {
    png: file(PNG, [0, 0, 0, 13], "IHDR", [0, 0, 1, 44, 0, 0, 0, 200]),
    gif: gif([0x21, 0xf9, 4, 0, 0, 0, 0, 0], frame(0, LOW), [0x3b]),
    // Tables and a thumbnail may stand before the size; the thumbnail's own size does not count.
    jpeg: file(
      [0xff, 0xd8, 0xff, 0xe1, 0, 13, 0xff, 0xd8, 0xff, 0xc0, 0, 9, 8, 0, 1, 0, 1],
      [0xff, 0xff, 0xc4, 0, 3, 0, 0xff, 0xc2, 0, 17, 8, ...HIGH, 3],
    ),
    webp: file("RIFF", zeros(4), "WEBPVP8 ", zeros(7), [0x9d, 1, 0x2a, ...LOW], zeros(4)),
    webpLossless: file(
      "RIFF",
      zeros(4),
      "WEBPVP8L",
      zeros(4),
      [0x2f, 0x2b, 0xc1, 0x31, 0],
      zeros(8),
    ),
    webpExtended: file("RIFF", zeros(4), "WEBPVP8X", zeros(8), [43, 1, 0, 199, 0, 0]),
  };
  for (const [kind, picture] of Object.entries(sizes))
    expect(picturePixels(picture), kind).toBe(60_000);
  // Every frame is drawn on the whole screen, and a later one can be larger than that.
  expect(picturePixels(gif(frame(0, LOW), frame(0, [1, 0, 1, 0]), [0x3b]))).toBe(120_000);
  expect(picturePixels(gif(frame(0, LOW), frame(100, [255, 255, 255, 255]), [0x3b]))).toBe(
    60_000 + 65_635 * 65_535,
  );
});

it("refuses an animated PNG or WebP, whose frames are a stream", () => {
  const size = [0, 0, 1, 44, 0, 0, 0, 200];
  const start = [PNG, [0, 0, 0, 13], "IHDR", size, zeros(9)] as const;
  const data = [[0, 0, 0, 2], "IDAT", zeros(6)] as const;
  expect(picturePixels(file(...start, ...data, zeros(4), "IEND", zeros(4)))).toBe(60_000);
  for (const kind of ["acTL", "fcTL", "fdAT"]) {
    const animation = [[0, 0, 0, 8], kind, zeros(12)] as const;
    expect(picturePixels(file(...start, ...animation, ...data)), kind).toBeNull();
    expect(picturePixels(file(...start, ...data, ...animation)), kind).toBeNull();
  }
  const extended = (flags: number) =>
    file("RIFF", zeros(4), "WEBPVP8X", zeros(4), [flags], zeros(3), [43, 1, 0, 199, 0, 0]);
  expect(picturePixels(extended(0x10))).toBe(60_000);
  expect(picturePixels(extended(0x12))).toBeNull();
});

it("reads no size from a picture that is cut off, broken or something else", () => {
  const jpeg = [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, ...HIGH];
  for (const [name, picture] of Object.entries({
    nothing: "",
    avif: file([0, 0, 0, 32], "ftypavif", zeros(40)),
    bmp: file("BM", zeros(60)),
    svg: file("<svg xmlns='http://www.w3.org/2000/svg'/>"),
    pngWithoutHeader: file(PNG, [0, 0, 0, 4], "CgBI", zeros(20)),
    pngCut: file(PNG, [0, 0, 0, 13], "IHDR", [0, 0, 1, 44, 0, 0]),
    pngEmpty: file(PNG, [0, 0, 0, 13], "IHDR", zeros(13)),
    jpegCut: file(jpeg.slice(0, -1)),
    jpegWithGarbage: file([0xff, 0xd8, 0, ...jpeg.slice(2)]),
    jpegWithoutSize: file([0xff, 0xd8, 0xff, 0xda, 0, 2], zeros(9)),
    gifCut: file("GIF89a", LOW, [0, 0, 0, 0x2c]),
    // Blocks without end, each a byte long, would hold up the reader.
    gifEndless: file(
      "GIF89a",
      LOW,
      [0, 0, 0, 0x21, 0xfe],
      zeros(0),
      ...Array.from({ length: 50 }, () => "\x01a".repeat(2_000)),
    ),
  }))
    expect(picturePixels(picture), name).toBeNull();
});

it("shares its steps between the pictures of a page", () => {
  const frame = [0x2c, 0, 0, 0, 0, ...LOW, 0, 2, 0];
  const gif = file("GIF89a", LOW, [0, 0, 0, 0x21, 0xfe], "\x01a".repeat(18), [0], frame, [0x3b]);
  const steps = { left: 50 };
  expect(readPixels(gif, steps)).toBe(60_000);
  expect(readPixels(gif, steps)).toBe(60_000);
  expect(readPixels(gif, steps)).toBeNull();
});
