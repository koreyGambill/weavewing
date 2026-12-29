import { threadQuestionsInComposer } from "@weave/client-runtime/state/thread-questions";
import { waitingListShell } from "@weave/client-runtime/waiting-attention";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { composerQuestionRecords } from "../features/threads/questions/questionComposerDraft";
import {
  offlineEnvironmentLabels,
  sameWaitingThreadRows,
  waitingMachineLabels,
  waitingThreadRows,
  type WaitingThreadRow,
} from "../features/threads/waiting/waitingStrip.logic";
import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import { sameMap, sameSet } from "../lib/steady";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";
import { composerDraftsAtom } from "./use-composer-drafts";
import { workspaceConnections } from "./workspace";

const sameStrings = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Connected-or-not enabled environments whose server has waiting cards on. */
export const waitingCardsEnvironmentIdsAtom = Atom.make((get) => {
  const next = get(workspaceConnections.environmentsAtom)
    .filter(
      ({ environmentId, isEnabled }) =>
        isEnabled && get(serverEnvironment.settingsValueAtom(environmentId))?.waitingCardsEnabled,
    )
    .map(({ environmentId }) => environmentId);
  const previous = get.self<ReadonlyArray<EnvironmentId>>();
  return previous._tag === "Some" && sameStrings(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("mobile:waiting-cards-environment-ids"));

/** Enabled machines that are offline, whose threads count from their last known shells. */
export const offlineEnvironmentsAtom = Atom.make((get) => {
  const next = offlineEnvironmentLabels(get(workspaceConnections.environmentsAtom));
  const previous = get.self<ReadonlyArray<string>>();
  return previous._tag === "Some" && sameStrings(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("mobile:waiting-offline-environments"));

/** Machine names for waiting thread rows, or null while only one machine is enabled. */
export const waitingMachineLabelsAtom = Atom.make((get) => {
  const next = waitingMachineLabels(get(workspaceConnections.environmentsAtom));
  const previous = get.self<ReadonlyMap<EnvironmentId, string> | null>();
  return previous._tag === "Some" &&
    previous.value !== null &&
    next !== null &&
    previous.value.size === next.size &&
    [...next].every(([id, label]) => previous.value!.get(id) === label)
    ? previous.value
    : next;
}).pipe(Atom.withLabel("mobile:waiting-machine-labels"));

/**
 * The questions each thread's unsent message answers, by thread key. It keeps its last value while
 * they stay the same, so typing in a message does not build the waiting rows again.
 */
const answersInMessageAtom = Atom.make((get) => {
  const next = new Map<string, ReadonlySet<string>>();
  for (const [threadKey, draft] of Object.entries(get(composerDraftsAtom))) {
    const records = composerQuestionRecords(draft.context);
    const thread = records.length === 0 ? null : parseScopedThreadKey(threadKey);
    if (thread === null) continue;
    const held = threadQuestionsInComposer(records, thread.threadId);
    const answered = [...held].flatMap(([id, kind]) => (kind === "answer" ? [id] : []));
    if (answered.length > 0) next.set(threadKey, new Set(answered));
  }
  const previous = get.self<ReadonlyMap<string, ReadonlySet<string>>>();
  return previous._tag === "Some" && sameMap(previous.value, next, sameSet) ? previous.value : next;
}).pipe(Atom.withLabel("mobile:answers-in-message"));

/**
 * The threads with something waiting on the user, from the quiet shells the client already
 * streams, snoozed ones included for readers to split at their clock. It keeps its last value
 * while no row changed, so shell changes that leave them alone do not re-render the thread
 * list's entry.
 */
export const waitingThreadRowsAtom = Atom.make((get) => {
  const underParent = get(environmentThreadShells.delegatedUnderParentAtom);
  const next = waitingThreadRows(
    get(environmentThreadShells.quietThreadShellsAtom).map((shell) =>
      waitingListShell(shell, underParent),
    ),
    {
      waitingCardsEnvironmentIds: get(waitingCardsEnvironmentIdsAtom),
      answersInMessage: get(answersInMessageAtom),
    },
  );
  const previous = get.self<ReadonlyArray<WaitingThreadRow>>();
  return previous._tag === "Some" && sameWaitingThreadRows(previous.value, next)
    ? previous.value
    : next;
}).pipe(Atom.withLabel("mobile:waiting-thread-rows"));
