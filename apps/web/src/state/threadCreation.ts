import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { orchestrationEnvironment } from "./orchestration";
import { environmentSession } from "./session";

/** Whether this connection may create a thread on a computer, once its session has settled. */
export const canCreateThreadAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean | "pending" => {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (session._tag === "Initial") return "pending";
    // A session that failed to load proves nothing, so the start is tried and reports its own error.
    if (session._tag === "Failure") return true;
    return get(
      orchestrationEnvironment.v2.dispatchCommand.permissionAtom(environmentId, {
        type: "thread.create",
      }),
    );
  }),
);
