import { scopeThreadRef } from "@weave/client-runtime/environment";
import { ThreadId, type ChannelPost, type EnvironmentId } from "@weave/contracts";

import { AppText as Text } from "../../components/ui/AppText";
import { useThreadShell } from "../../state/entities";
import { feedRefusedText, feedTakenText } from "./feedLabels";

const useThreadTitle = (environmentId: EnvironmentId, threadId: string | undefined) => {
  const shell = useThreadShell(
    threadId === undefined ? null : scopeThreadRef(environmentId, ThreadId.make(threadId)),
  );
  return threadId === undefined ? undefined : (shell?.title ?? null);
};

/** Which thread a post or an answer reached, or the one that it did not wake and why. */
export function FeedWoke({
  environmentId,
  message,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: Pick<ChannelPost, "taken" | "refusedBy">;
}) {
  const taker = useThreadTitle(environmentId, message.taken?.threadId);
  const receiver = useThreadTitle(environmentId, message.taken?.passedTo);
  const refused = useThreadTitle(environmentId, message.refusedBy);
  return (
    <>
      {taker === undefined ? null : (
        <Text className="text-sm text-foreground-secondary">{feedTakenText(taker, receiver)}</Text>
      )}
      {refused === undefined ? null : (
        <Text className="text-sm text-foreground-secondary">{feedRefusedText(refused)}</Text>
      )}
    </>
  );
}
