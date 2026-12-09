import * as Schema from "effect/Schema";
import { useLocalStorage } from "./useLocalStorage";

export function useInitiatives() {
  return useLocalStorage("weave:settings:initiatives:v1", true, Schema.Boolean);
}
