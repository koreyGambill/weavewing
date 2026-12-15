#!/usr/bin/env node

// Native iOS menus tint SF Symbols and ignore data: URI images, so each environment accent needs a
// bundled dot image. Run after changing the palette: vp run --filter @weave/mobile sync:accent-dots

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { ENVIRONMENT_ACCENTS } from "../../../packages/client-runtime/src/environmentAccents.ts";

const POINT_SIZE = 14;
const SCALES = [1, 2, 3] as const;
const APPEARANCES = ["light", "dark"] as const;
const SAMPLES = 4;

const mobileRoot = NodePath.resolve(import.meta.dirname, "..");
const outputDirectory = NodePath.join(mobileRoot, "assets/environment-accents");
const generatedModulePath = NodePath.join(mobileRoot, "src/lib/environmentAccentDots.generated.ts");

function uint32(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value >>> 0);
  return bytes;
}

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  return Buffer.concat([uint32(data.length), body, uint32(NodeZlib.crc32(body))]);
}

function dotPng(color: string, scale: number) {
  const value = Number.parseInt(color.slice(1), 16);
  const rgb = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
  const pixels = POINT_SIZE * scale;
  const center = pixels / 2;
  const radius = pixels / 2 - scale;
  const rowLength = 1 + pixels * 4;
  const raw = Buffer.alloc(rowLength * pixels);
  for (let y = 0; y < pixels; y += 1) {
    for (let x = 0; x < pixels; x += 1) {
      let inside = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const dx = x + (sx + 0.5) / SAMPLES - center;
          const dy = y + (sy + 0.5) / SAMPLES - center;
          if (dx * dx + dy * dy <= radius * radius) inside += 1;
        }
      }
      const alpha = Math.round((inside / SAMPLES ** 2) * 255);
      raw.set(alpha === 0 ? [0, 0, 0, 0] : [...rgb, alpha], y * rowLength + 1 + x * 4);
    }
  }
  const header = Buffer.concat([uint32(pixels), uint32(pixels), Buffer.from([8, 6, 0, 0, 0])]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

NodeFS.rmSync(outputDirectory, { recursive: true, force: true });
NodeFS.mkdirSync(outputDirectory, { recursive: true });

const entries: string[] = [];
for (const accent of ENVIRONMENT_ACCENTS) {
  const sources: string[] = [];
  for (const appearance of APPEARANCES) {
    const base = `${accent.name.toLowerCase()}-${appearance}`;
    for (const scale of SCALES) {
      const suffix = scale === 1 ? "" : `@${scale}x`;
      NodeFS.writeFileSync(
        NodePath.join(outputDirectory, `${base}${suffix}.png`),
        dotPng(accent[appearance], scale),
      );
    }
    sources.push(`    ${appearance}: require("../../assets/environment-accents/${base}.png"),`);
  }
  entries.push(`  ${accent.name}: {\n${sources.join("\n")}\n  },`);
}

NodeFS.writeFileSync(
  generatedModulePath,
  `import type { EnvironmentAccentName } from "@weave/client-runtime/environment-accents";
import type { ImageSourcePropType } from "react-native";

export const ENVIRONMENT_ACCENT_DOT_SOURCES = {
${entries.join("\n")}
} satisfies Record<EnvironmentAccentName, Record<"light" | "dark", ImageSourcePropType>>;
`,
);
