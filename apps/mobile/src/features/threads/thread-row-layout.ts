import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";

import type { Preferences } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom } from "../../state/preferences";

/**
 * What a thread row can show, in the order it shows it. Ids are stored in the preferences, so never
 * rename one.
 */
export const THREAD_ROW_ITEMS = [
  { id: "glyph", label: "Thread glyph", shown: true },
  { id: "project", label: "Project", shown: true },
  { id: "pullRequests", label: "Pull requests", shown: true },
  { id: "agents", label: "Agents working", shown: true },
  { id: "changes", label: "Changes", shown: false },
  { id: "branch", label: "Branch and worktree", shown: false },
  { id: "terminal", label: "Running terminals", shown: false },
  { id: "automation", label: "Automation", shown: true },
  { id: "waiting", label: "Waiting on you", shown: true },
  { id: "arc", label: "Arc", shown: true },
  { id: "labels", label: "Labels", shown: true },
  { id: "provider", label: "Provider", shown: true },
  { id: "machine", label: "Computer", shown: true },
  { id: "activityTime", label: "Activity time", shown: true },
] as const;

export type ThreadRowItem = (typeof THREAD_ROW_ITEMS)[number];
export type ThreadRowItemId = ThreadRowItem["id"];

const NO_CHOICES: Readonly<Record<string, string>> = {};

/** The details line is on unless turned off, since phone rows have always shown one. */
export function threadRowDetailsLineEnabled(preferences: Preferences | null): boolean {
  return preferences?.threadRowDetailsLine ?? true;
}

/** Older versions stored which line an item was on; either line means that it shows. */
export function isThreadRowItemShown(preferences: Preferences | null, item: ThreadRowItem) {
  const choice = preferences?.threadRowItems?.[item.id];
  return choice === undefined ? item.shown : choice !== "hidden";
}

/** Stores only what differs from the default, so a later default change reaches everyone else. */
export function setThreadRowItemShown(
  choices: Readonly<Record<string, string>> = NO_CHOICES,
  item: ThreadRowItem,
  shown: boolean,
): Record<string, string> {
  const { [item.id]: _previous, ...rest } = choices;
  return shown === item.shown ? rest : { ...rest, [item.id]: shown ? "details" : "hidden" };
}

/** What this device's thread rows show, and whether their titles wrap in full. */
export function useThreadRowLayout(): {
  readonly shown: ReadonlySet<ThreadRowItemId>;
  readonly detailsLine: boolean;
  readonly wrapTitle: boolean;
} {
  const result = useAtomValue(mobilePreferencesAtom);
  const preferences = AsyncResult.isSuccess(result) ? result.value : null;
  const shown = useMemo(
    () =>
      new Set(
        THREAD_ROW_ITEMS.filter((item) => isThreadRowItemShown(preferences, item)).map(
          ({ id }) => id,
        ),
      ),
    [preferences],
  );
  return {
    shown,
    detailsLine: threadRowDetailsLineEnabled(preferences),
    wrapTitle: preferences?.threadTitleWrap === true,
  };
}
