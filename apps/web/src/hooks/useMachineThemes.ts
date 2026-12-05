import * as Schema from "effect/Schema";

import { useLocalStorage } from "./useLocalStorage";

const MachineThemes = Schema.Record(Schema.String, Schema.String);
const EMPTY_MACHINE_THEMES: typeof MachineThemes.Type = {};

export function useMachineThemes() {
  return useLocalStorage("t3code:machine-themes", EMPTY_MACHINE_THEMES, MachineThemes);
}
