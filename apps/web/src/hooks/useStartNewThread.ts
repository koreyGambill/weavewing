import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { defaultPlaceEnvironmentId } from "~/lib/defaultPlace.logic";
import { askForStartFolder, needsStartFolder } from "~/lib/startFolder";
import { focusMessageBox } from "~/lib/focusMessageBox";
import { canUseComputer } from "~/profiles/otherComputers";
import { useEnvironments } from "~/state/environments";
import { canCreateThreadAtom } from "~/state/threadCreation";
import { useScratchProject } from "./useScratchProject";

export type NewThreadReadiness = "ready" | "pending" | "read-only" | "not-connected";

const readinessAtom = Atom.family((idsKey: string) =>
  Atom.make((get): NewThreadReadiness => {
    if (idsKey === "") return "not-connected";
    const answers = idsKey.split("\n").map((id) => get(canCreateThreadAtom(id as EnvironmentId)));
    if (answers.includes(true)) return "ready";
    return answers.includes("pending") ? "pending" : "read-only";
  }),
);

/**
 * "Start new thread" for somebody who has none: opens it in the default folder, or asks for one first
 * when there is none.
 */
export function useStartNewThread() {
  const { environments } = useEnvironments();
  const scratch = useScratchProject();
  const usable = environments.filter(
    ({ environmentId, connection }) =>
      connection.phase === "connected" && canUseComputer(environmentId),
  );
  const readiness = useAtomValue(
    readinessAtom(usable.map(({ environmentId }) => environmentId).join("\n")),
  );
  const place = scratch.defaultPlace();
  const asksForFolder = needsStartFolder(place, environments);
  return {
    readiness,
    /** The folder it opens in, or null while there is none to name. */
    folder: asksForFolder ? null : scratch.defaultPlaceLabel(place),
    start: () => {
      if (asksForFolder) askForStartFolder({ environmentId: defaultPlaceEnvironmentId(place) });
      else void scratch.startDefaultPlace().then((opened) => opened && focusMessageBox());
    },
  };
}
