import * as Equal from "effect/Equal";
import { useState } from "react";

/**
 * Hands out the same object while its content stays equal, for a derived value that the compiler
 * cannot cache because its input reaches plain functions on both sides of a hook.
 */
export function useKeptWhileEqual<Value>(value: Value): Value {
  const [kept, setKept] = useState(value);
  if (kept === value || Equal.equals(kept, value)) return kept;
  setKept(value);
  return value;
}
