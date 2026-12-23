import { goalFinished } from "@weave/client-runtime/goals";
import type { EnvironmentId } from "@weave/contracts";
import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShells } from "../../state/entities";
import { groupProjectionsAtom, knownGroupsAtom } from "../../state/groups";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { waitingCardsEnvironmentIdsAtom } from "../../state/threadQuestions";
import { arcView } from "./arcView.logic";
import { initiativeSections } from "./initiativeBrowser.logic";

const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** What closing an arc leaves undone, as a question; null when it leaves nothing. */
export function closeArcQuestion(
  name: string,
  { goals, asks, unsure }: { goals: number; asks: number; unsure: boolean },
) {
  const left = [
    goals > 0 ? `${counted(goals, "goal is", "goals are")} not finished` : null,
    asks > 0
      ? `${unsure ? "at least " : ""}${counted(asks, "thing needs", "things need")} you`
      : unsure
        ? "something may need you, because not every thread can be checked"
        : null,
  ].filter((part) => part !== null);
  return left.length === 0
    ? null
    : `Close "${name}"?\n${left.join(", and ").replace(/^./, (first) => first.toUpperCase())}. They stay in the arc, and you can reopen it.`;
}

/** Whether to close an arc: at once when it is finished, else once the user agrees. */
export async function confirmCloseArc(environmentId: EnvironmentId, groupId: string) {
  const projection = appAtomRegistry.get(groupProjectionsAtom).get(environmentId);
  const initiative = projection?.groups.find(({ id }) => id === groupId);
  if (!projection || !initiative) return true;
  const threads = readThreadShells();
  const scope = {
    live: appAtomRegistry.get(liveShellEnvironmentIdsAtom),
    questionsOn: appAtomRegistry.get(waitingCardsEnvironmentIdsAtom),
  };
  const section = initiativeSections(
    environmentId,
    projection,
    threads,
    scope,
    null,
    undefined,
  ).find((candidate) => candidate.initiative.id === groupId);
  if (!section) return true;
  const view = arcView(section, threads, scope, appAtomRegistry.get(knownGroupsAtom));
  const question = closeArcQuestion(initiative.name, {
    goals: section.rows.filter(({ goal }) => !goalFinished(goal.status)).length,
    asks: view.needsYou,
    unsure: view.unsure,
  });
  return question === null || (await ensureLocalApi().dialogs.confirm(question));
}
