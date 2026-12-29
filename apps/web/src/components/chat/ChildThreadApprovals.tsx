import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@weave/contracts";
import type { ChildThreadApproval } from "@weave/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ApprovalCard } from "./ApprovalCard";

function ChildApproval({ entry, title }: { entry: ChildThreadApproval; title: string }) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { approval } = entry;
  return (
    <div>
      <ApprovalCard
        approval={approval}
        status={entry.status}
        source={title}
        disabled={!canRespond}
        isResponding={responding}
        onRespond={async (decision, feedback, repeat) => {
          if (!canRespond || responding) return;
          setResponding(true);
          setError(null);
          const result = await respond({
            environmentId: entry.thread.environmentId,
            input: {
              threadId: entry.thread.threadId,
              requestId: approval.requestId,
              decision,
              ...(feedback === undefined ? {} : { feedback }),
              ...(repeat ? { repeat } : {}),
            },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const failure = squashAtomCommandFailure(result);
            setError(
              failure instanceof Error ? failure.message : "Failed to submit approval decision.",
            );
          }
          setResponding(false);
          return result;
        }}
      />
      {error !== null ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function ChildThreadApprovals({
  threadRef,
  titles,
}: {
  threadRef: ScopedThreadRef | null;
  titles: ReadonlyMap<string, string>;
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  if (approvals.length === 0) return null;
  return (
    <div className="mb-2 flex max-h-80 flex-col gap-2 overflow-auto">
      {approvals.map((entry) => (
        <ChildApproval
          key={JSON.stringify([
            entry.thread.environmentId,
            entry.thread.threadId,
            entry.approval.requestId,
          ])}
          entry={entry}
          title={titles.get(scopedThreadKey(entry.thread)) ?? entry.title}
        />
      ))}
    </div>
  );
}
