import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { ENVIRONMENT_ACCENTS } from "@weave/client-runtime/environment-accents";
import { describe, expect, it } from "vite-plus/test";

const GENERATED = NodePath.join(__dirname, "environmentAccentDots.generated.ts");

function readPng(path: string) {
  const png = NodeFS.readFileSync(path);
  const width = png.readUInt32BE(16);
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") {
      chunks.push(png.subarray(at + 8, at + 8 + length));
    }
    at += 12 + length;
  }
  const raw = NodeZlib.inflateSync(Buffer.concat(chunks));
  const rowLength = 1 + width * 4;
  const center = Math.floor(width / 2);
  return {
    width,
    filter: raw[center * rowLength],
    centerRgba: [...raw.subarray(center * rowLength + 1 + center * 4).subarray(0, 4)],
    cornerAlpha: raw[1 + 3],
  };
}

function hexRgba(color: string) {
  const value = Number.parseInt(color.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff, 255];
}

describe("environment accent dot images", () => {
  it("bundles a dot for every palette color and appearance, drawn in that color", () => {
    const generated = NodeFS.readFileSync(GENERATED, "utf8");
    const mapped = [...generated.matchAll(/^ {2}(\w+): \{$/gm)].map((match) => match[1]);
    expect(mapped.sort()).toEqual(ENVIRONMENT_ACCENTS.map((accent) => accent.name).sort());
    for (const accent of ENVIRONMENT_ACCENTS) {
      const block = new RegExp(
        `^ {2}${accent.name}: \\{\\n {4}light: require\\("([^"]+)"\\),\\n {4}dark: require\\("([^"]+)"\\),`,
        "m",
      ).exec(generated);
      expect(block, `${accent.name} has no light and dark dot`).not.toBeNull();
      for (const [appearance, path] of [
        ["light", block![1]!],
        ["dark", block![2]!],
      ] as const) {
        const base = NodePath.resolve(__dirname, path).replace(/\.png$/, "");
        for (const [suffix, width] of [
          ["", 14],
          ["@2x", 28],
          ["@3x", 42],
        ] as const) {
          const name = `${NodePath.basename(base)}${suffix}`;
          expect({ name, ...readPng(`${base}${suffix}.png`) }).toEqual({
            name,
            width,
            filter: 0,
            centerRgba: hexRgba(accent[appearance]),
            cornerAlpha: 0,
          });
        }
      }
    }
  });
});
