import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "./useLocalStorage";

const flag = (value: boolean) =>
  Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(value)));

/** What the designed thread lists show, apart from the switches the Custom view follows. */
const QuietRowOptions = Schema.Struct({
  time: flag(true),
  need: flag(true),
  project: flag(false),
  provider: flag(false),
  numbers: flag(false),
  wrapTitles: flag(false),
  smallTitles: flag(false),
  summary: flag(true),
  symbols: flag(true),
});
export type QuietRowOptions = typeof QuietRowOptions.Type;

export const DEFAULT_QUIET_ROW_OPTIONS: QuietRowOptions = {
  time: true,
  need: true,
  project: false,
  provider: false,
  numbers: false,
  wrapTitles: false,
  smallTitles: false,
  summary: true,
  symbols: true,
};

export function useQuietRowOptions() {
  return useLocalStorage("weave:sidebar:row-options", DEFAULT_QUIET_ROW_OPTIONS, QuietRowOptions);
}
