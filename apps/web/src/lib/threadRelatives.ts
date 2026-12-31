import { scopeThreadShell, type EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@weave/contracts";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { threadFamilyCommand } from "../state/orchestration";

/** The threads of one family, also finished helpers the shell leaves out; none if the read fails. */
export async function readThreadRelatives({
  environmentId,
  threadId,
}: ScopedThreadRef): Promise<ReadonlyArray<EnvironmentThreadShell>> {
  const family = await runAtomCommand(
    appAtomRegistry,
    threadFamilyCommand,
    { environmentId, input: { threadId } },
    { reportFailure: false },
  );
  return family._tag === "Success"
    ? family.value.threads.map((thread) => scopeThreadShell(environmentId, thread))
    : [];
}
