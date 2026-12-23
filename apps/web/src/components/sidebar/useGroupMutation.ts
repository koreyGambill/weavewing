import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";

import { groupEnvironment } from "../../state/groups";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

export function reportGroupMutation<A, E>(result: AtomCommandResult<A, E>, title: string) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : String(error),
    }),
  );
}

export function useGroupMutation(title = "Could not update the folder or arc") {
  const dispatch = useAtomCommand(groupEnvironment.dispatch);
  return async (request: Parameters<typeof dispatch>[0]) => {
    const result = await dispatch(request);
    reportGroupMutation(result, title);
    return result;
  };
}
