import type { EnvironmentId, PullRequestRef, ThreadId } from "@weave/contracts";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState } from "react";

import { ensureLocalApi } from "~/localApi";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../../ui/toast";
import { readableFailure } from "../pullRequestDetail.logic";
import { useGuideRunStore } from "./guideRunStore";

export function useReviewGuideWriter({
  environmentId,
  reference,
  title,
  threadId,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  title: string | null;
  /** The thread this pull request is open beside: its model writes the guide. */
  threadId?: ThreadId | null | undefined;
}) {
  const query = useEnvironmentQuery(
    pullRequestEnvironment.reviewGuide({ environmentId, input: reference }),
  );
  const canWrite = useAtomValue(
    pullRequestEnvironment.generateReviewGuide.permissionAtom(environmentId),
  );
  const generate = useAtomCommand(pullRequestEnvironment.generateReviewGuide, {
    reportFailure: false,
  });
  const pending = useRef(false);
  const [starting, setStarting] = useState(false);
  const data = query.data;
  const running = starting || data?.run?._tag === "Running";

  // A run reported by the server is watched where its answer lands (state/pullRequests.ts).
  const write = async () => {
    if (running || pending.current) return;
    pending.current = true;
    setStarting(true);
    const input = threadId ? { ...reference, threadId } : reference;
    let result = await generate({ environmentId, input });
    if (result._tag === "Success" && result.value.confirmHistoricalHeadSha !== undefined) {
      setStarting(false);
      const confirmedHistoricalHeadSha = result.value.confirmHistoricalHeadSha;
      const confirmed = await ensureLocalApi().dialogs.confirm(
        "This pull request is closed or merged. Write a guide for its original diff?",
        { initialFocus: "cancel" },
      );
      if (!confirmed) {
        pending.current = false;
        return;
      }
      setStarting(true);
      result = await generate({ environmentId, input: { ...input, confirmedHistoricalHeadSha } });
    }
    pending.current = false;
    setStarting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: "Could not start a review guide",
        description: readableFailure(
          squashAtomCommandFailure(result),
          "Check the review guide model in Settings → Source control.",
        ),
      });
    } else if (result._tag === "Success") {
      if (result.value.confirmHistoricalHeadSha !== undefined) {
        toastManager.add({
          type: "error",
          title: "The pull request changed. Try writing the guide again.",
        });
        return;
      }
      useGuideRunStore.getState().watch({
        environmentId,
        reference,
        title,
        previousGuideAt: data?.guide?.generatedAt ?? null,
        previousFailedAt: data?.run?._tag === "Failed" ? data.run.failedAt : null,
        since: Date.now(),
      });
    }
  };

  return { query, data, running, canWrite, write };
}
