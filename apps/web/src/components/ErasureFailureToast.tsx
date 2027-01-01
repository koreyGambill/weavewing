import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import {
  type ErasureFailure,
  erasureFailuresAtom,
  erasureFailureText,
} from "../state/erasureFailures";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { keepToasts } from "./lastingToasts";
import { Button } from "./ui/button";

function ErasureFailureActions(failure: ErasureFailure) {
  const { environmentId } = failure;
  const mayRetry = useAtomValue(serverEnvironment.retryThreadErasure.permissionAtom(environmentId));
  const retry = useAtomCommand(serverEnvironment.retryThreadErasure, { reportFailure: true });
  const [state, setState] = useState<"idle" | "erasing" | "failed">("idle");
  return (
    <>
      {erasureFailureText(failure).description}
      {state === "failed" ? (
        <span role="status" className="mt-1.5 block">
          That didn't work either. Weavewing tries again after its next start.
        </span>
      ) : null}
      {mayRetry ? (
        <span className="mt-2 flex justify-end">
          <Button
            size="xs"
            variant="outline"
            disabled={state === "erasing"}
            onClick={async () => {
              setState("erasing");
              const result = await retry({ environmentId, input: {} });
              // Once all are erased, the server's new number closes this notice.
              setState(result._tag === "Success" && result.value.failed > 0 ? "failed" : "idle");
            }}
          >
            {state === "erasing" ? "Erasing…" : "Try again"}
          </Button>
        </span>
      ) : null}
    </>
  );
}

/** Says when a computer has given up erasing deleted threads, as the question promised it. */
export const startErasureFailureToasts = () =>
  keepToasts(erasureFailuresAtom, (failure) => {
    const { title, description } = erasureFailureText(failure);
    return {
      key: failure.environmentId,
      says: `${title} ${description}`,
      title,
      description: <ErasureFailureActions {...failure} />,
    };
  });
