import { useAtomValue } from "@effect/atom-react";
import {
  resolveThreadRowLayout,
  type ThreadRowLayout,
} from "@t3tools/client-runtime/state/sidebar-row-items";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";

import type { Preferences } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom } from "../../state/preferences";

const NO_PLACEMENTS: Readonly<Record<string, string>> = {};
const NO_ORDER: readonly string[] = [];

/** The details line is on unless turned off, since phone rows have always shown one. */
export function threadRowDetailsLineEnabled(preferences: Preferences | null): boolean {
  return preferences?.threadRowDetailsLine ?? true;
}

/** Where this device's thread rows show each item, and whether titles wrap in full. */
export function useThreadRowLayout(): {
  readonly layout: ThreadRowLayout;
  readonly wrapTitle: boolean;
  readonly placements: Readonly<Record<string, string>>;
} {
  const result = useAtomValue(mobilePreferencesAtom);
  const preferences = AsyncResult.isSuccess(result) ? result.value : null;
  const placements = preferences?.threadRowItems ?? NO_PLACEMENTS;
  const order = preferences?.threadRowItemOrder ?? NO_ORDER;
  const detailsLine = threadRowDetailsLineEnabled(preferences);
  const layout = useMemo(
    () => resolveThreadRowLayout({ placements, order }, detailsLine),
    [placements, order, detailsLine],
  );
  return { layout, placements, wrapTitle: preferences?.threadTitleWrap === true };
}
