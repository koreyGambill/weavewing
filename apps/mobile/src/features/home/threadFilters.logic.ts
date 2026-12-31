import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  passesFilter,
  type SidebarFilterKindId,
  toggleFilterChoice,
  NO_FILTER_VALUES,
} from "@weave/client-runtime/state/sidebar-filters";
import { threadNeedsUser } from "@weave/client-runtime/thread-activity";
import type { EnvironmentId } from "@weave/contracts";

import type { ThreadListProvider } from "../../state/thread-list-environments";
import type { HomeListOptions } from "./home-list-options";

type Selection = Pick<
  HomeListOptions,
  | "selectedEnvironmentId"
  | "selectedProjectKey"
  | "selectedLabels"
  | "selectedProviders"
  | "selectedArcs"
>;

export const NO_THREAD_FILTERS: Selection = {
  selectedEnvironmentId: null,
  selectedProjectKey: null,
  selectedLabels: [],
  selectedProviders: [],
  selectedArcs: [],
};

/** The selection with one value turned on, or off where it is on. One project and one computer fit. */
export function toggleThreadFilter(
  selection: Selection,
  kind: SidebarFilterKindId,
  id: string,
): Partial<Selection> {
  if (kind === "computer")
    return {
      selectedEnvironmentId: selection.selectedEnvironmentId === id ? null : (id as EnvironmentId),
    };
  if (kind === "project")
    return { selectedProjectKey: selection.selectedProjectKey === id ? null : id };
  const { only } = toggleFilterChoice(
    {
      only: {
        ...NO_FILTER_VALUES,
        label: selection.selectedLabels,
        provider: selection.selectedProviders,
        arc: selection.selectedArcs,
      },
      hide: NO_FILTER_VALUES,
    },
    kind,
    id,
    "only",
  );
  return kind === "label"
    ? { selectedLabels: only.label }
    : kind === "provider"
      ? { selectedProviders: only.provider }
      : { selectedArcs: only.arc };
}

/** The provider a thread runs on, as the desktop's filter names it. */
export const threadProviderDriver = (
  thread: Pick<EnvironmentThreadShell, "environmentId" | "runtime" | "modelSelection">,
  providers: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadListProvider>>,
) => {
  const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  return providers.get(thread.environmentId)?.find((provider) => provider.instanceId === instanceId)
    ?.driver;
};

/**
 * The chosen arcs that can still be filtered by. One that is dropped, done or gone no longer
 * filters, as with a project that is gone. While its computer has not answered, it stays.
 */
export const liveArcFilters = (
  selected: readonly string[],
  arcs: ReadonlyMap<string, unknown>,
  answering: ReadonlyMap<string, unknown>,
) =>
  selected.filter(
    (key) => arcs.has(key) || !answering.has(key.slice(0, Math.max(0, key.lastIndexOf(":")))),
  );

/** Whether a thread passes the label, provider and arc filters; null while none of them is on. */
export function threadFilterOf(input: {
  readonly selection: Pick<Selection, "selectedLabels" | "selectedProviders" | "selectedArcs">;
  readonly providers: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadListProvider>>;
  readonly arcKeysByThread: ReadonlyMap<string, readonly string[]>;
}): ((thread: EnvironmentThreadShell) => boolean) | null {
  const { selectedLabels, selectedProviders, selectedArcs } = input.selection;
  if (selectedLabels.length + selectedProviders.length + selectedArcs.length === 0) return null;
  return (thread) =>
    passesFilter(selectedLabels, [], thread.tags ?? []) &&
    passesFilter(selectedProviders, [], [threadProviderDriver(thread, input.providers) ?? ""]) &&
    passesFilter(
      selectedArcs,
      [],
      input.arcKeysByThread.get(`${thread.environmentId}:${thread.id}`) ?? [],
    );
}

/** How many open threads the filters leave, and which of the hidden ones wait on the user. */
export function summarizeThreadFilter(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly isShown: (thread: EnvironmentThreadShell) => boolean;
  /** Whether the list keeps a thread among its pinned and active ones. */
  readonly isOpen: (thread: EnvironmentThreadShell) => boolean;
  readonly waitingCardsEnvironmentIds: readonly EnvironmentId[];
}) {
  const open = input.threads.filter(input.isOpen);
  const hidden = open.filter((thread) => !input.isShown(thread));
  return {
    total: open.length,
    shown: open.length - hidden.length,
    hiddenNeedingUser: hidden.filter((thread) =>
      threadNeedsUser(thread, input.waitingCardsEnvironmentIds.includes(thread.environmentId)),
    ),
  };
}
