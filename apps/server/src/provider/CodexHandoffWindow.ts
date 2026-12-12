import type { CodexCompactionOverride } from "@weave/contracts";
import { DEFAULT_HANDOFF_CONTEXT_WINDOW } from "@weave/provider-core/server/handoffBudget";
import type { V2ConfigReadResponse__Config } from "effect-codex-app-server/schema";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const catalog = Schema.fromJsonString(
  Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        slug: Schema.String,
        context_window: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        max_context_window: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        effective_context_window_percent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      }),
    ),
  }),
);
const decodeCatalog = Schema.decodeUnknownOption(catalog);

function positiveInteger(value: number | null | undefined): number | undefined {
  return value != null && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Apply Codex's configured override, model cap and usable percentage in native order. */
export function codexHandoffWindow(
  catalogText: string | undefined,
  slug: string,
  config: Pick<
    V2ConfigReadResponse__Config,
    | "model_context_window"
    | "model_auto_compact_token_limit"
    | "model_auto_compact_token_limit_scope"
  >,
  threadCompaction?: CodexCompactionOverride,
): number | undefined {
  const override = positiveInteger(config.model_context_window);
  const scope = threadCompaction?.scope ?? config.model_auto_compact_token_limit_scope;
  const compactLimit =
    scope == null || scope === "total"
      ? positiveInteger(threadCompaction?.limit ?? config.model_auto_compact_token_limit)
      : undefined;
  const model =
    catalogText === undefined
      ? undefined
      : Option.getOrUndefined(decodeCatalog(catalogText))?.models.find(
          (entry) => entry.slug === slug,
        );
  const percent = positiveInteger(model?.effective_context_window_percent);
  const defaultWindow = positiveInteger(model?.context_window);
  const maximum = positiveInteger(model?.max_context_window);
  const rawWindow =
    override === undefined ? defaultWindow : Math.min(override, maximum ?? Infinity);
  if (rawWindow === undefined || percent === undefined || percent > 100) {
    const configuredCap = Math.min(override ?? Infinity, compactLimit ?? Infinity);
    return configuredCap < DEFAULT_HANDOFF_CONTEXT_WINDOW ? configuredCap : undefined;
  }
  return Math.min(Math.floor((rawWindow * percent) / 100), compactLimit ?? Infinity);
}
