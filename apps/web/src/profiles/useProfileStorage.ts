import { useAtomValue } from "@effect/atom-react";
import type * as Schema from "effect/Schema";

import { useLocalStorage } from "../hooks/useLocalStorage";
import { furtherProfileAtom } from "./openProfileOfWindow";
import { profileKeyOf } from "./profileStorage";

/** `useLocalStorage` for what each profile keeps apart, such as the filters of its thread list. */
export const useProfileStorage = <T, E>(key: string, initialValue: T, schema: Schema.Codec<T, E>) =>
  useLocalStorage(profileKeyOf(key, useAtomValue(furtherProfileAtom)), initialValue, schema);
