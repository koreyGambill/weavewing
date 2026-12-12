import * as Schema from "effect/Schema";
import { PositiveInt } from "./baseSchemas.ts";

export const CodexCompactionOverride = Schema.Struct({
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  scope: Schema.Literals(["total", "body_after_prefix"]),
});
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
