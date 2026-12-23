import type * as Schema from "effect/Schema";

// Vitest reads a cached module's inline source map with a regex that can throw "Maximum call stack
// size exceeded" above about 4.19M base64 characters. A schema file's source map is about 1.9 times
// its source, so this keeps each part under half of that limit.
export const MAX_SCHEMA_PART_LENGTH = 1_100_000;

export function assertSchemaPartLength(fileName: string, source: string): void {
  if (source.length > MAX_SCHEMA_PART_LENGTH) {
    throw new Error(
      `${fileName} has ${source.length} characters, over the limit of ${MAX_SCHEMA_PART_LENGTH}. Raise SCHEMA_PART_COUNT.`,
    );
  }
}

const upstreamFile = (name: string) => name.split("__", 1)[0]!;

/**
 * Splits generated definitions into parts of similar size that import nothing from each other.
 * Definitions from one upstream file (`Export__Definition`) stay together, so a reference to
 * another file's definition is refused: it could be missing from the part or declared too late.
 */
export function splitSchemaEntries(
  entries: ReadonlyMap<string, string>,
  schemas: Readonly<Record<string, Schema.Json>>,
  partCount: number,
): ReadonlyArray<ReadonlyArray<string>> {
  for (const [name, schema] of Object.entries(schemas)) {
    const references = JSON.stringify(schema).matchAll(
      /"\$ref":"#\/components\/schemas\/([^"]+)"/g,
    );
    for (const [, target] of references) {
      if (upstreamFile(target!) !== upstreamFile(name)) {
        throw new Error(
          `${name} refers to ${target}, which comes from another upstream schema file. Split schema parts cannot import from each other.`,
        );
      }
    }
  }

  const groups = Map.groupBy(entries, ([name]) => upstreamFile(name));
  const totalLength = [...entries.values()].reduce((total, code) => total + code.length, 0);
  const parts = Array.from({ length: partCount }, (): Array<string> => []);
  let offset = 0;
  for (const group of groups.values()) {
    const part = parts[Math.floor((offset / totalLength) * partCount)]!;
    for (const [, code] of group) {
      part.push(code);
      offset += code.length;
    }
  }
  return parts;
}
