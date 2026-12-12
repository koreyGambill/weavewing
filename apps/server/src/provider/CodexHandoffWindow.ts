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
  catalogText: string,
  slug: string,
  configuredWindow: number | null | undefined,
  configuredCompactLimit: number | null | undefined,
): number | undefined {
  const model = Option.getOrUndefined(decodeCatalog(catalogText))?.models.find(
    (entry) => entry.slug === slug,
  );
  const percent = positiveInteger(model?.effective_context_window_percent);
  if (percent === undefined || percent > 100) return undefined;
  const defaultWindow = positiveInteger(model?.context_window);
  const maximum = positiveInteger(model?.max_context_window);
  const override = positiveInteger(configuredWindow);
  const rawWindow =
    override === undefined ? (defaultWindow ?? maximum) : Math.min(override, maximum ?? Infinity);
  if (rawWindow === undefined) return undefined;
  const usable = positiveInteger(Math.floor((rawWindow * percent) / 100));
  if (usable === undefined) return undefined;
  return Math.min(usable, positiveInteger(configuredCompactLimit) ?? Infinity);
}
