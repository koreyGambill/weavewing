import * as Schema from "effect/Schema";
import { PositiveInt } from "./baseSchemas.ts";

export const CodexCompactionOverride = Schema.Struct({
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  scope: Schema.Literals(["total", "body_after_prefix"]),
});
export type CodexCompactionOverride = typeof CodexCompactionOverride.Type;

export const ProviderCompactionOverride = Schema.Union([
  Schema.Struct({ driver: Schema.Literal("codex"), ...CodexCompactionOverride.fields }),
  Schema.Struct({
    driver: Schema.Literal("claudeAgent"),
    window: PositiveInt.check(
      Schema.isGreaterThanOrEqualTo(100_000),
      Schema.isLessThanOrEqualTo(1_000_000),
    ),
  }),
]);
export type ProviderCompactionOverride = typeof ProviderCompactionOverride.Type;

const VersionedThreadCompaction = Schema.Struct({
  value: Schema.NullOr(ProviderCompactionOverride),
  generation: Schema.NullOr(Schema.String),
  revision: Schema.String,
});
export const StoredThreadCompaction = Schema.Union([
  VersionedThreadCompaction,
  ProviderCompactionOverride,
]);
export type StoredThreadCompaction = typeof StoredThreadCompaction.Type;

export function compactionOverrideAtGeneration(
  entry: StoredThreadCompaction | undefined,
  generation: string | null,
) {
  if (entry === undefined) return undefined;
  if ("revision" in entry) return entry.generation === generation ? entry : undefined;
  if (generation === null) return { value: entry, generation, revision: null };
  return undefined;
}

export function claudeCompactionSessionKey(
  window: string,
  source: "connection" | "thread",
): string {
  return `${source}:${window}`;
}
