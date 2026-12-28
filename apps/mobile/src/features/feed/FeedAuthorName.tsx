import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { ChannelReply, EnvironmentId } from "@weave/contracts";

import { AppText as Text } from "../../components/ui/AppText";
import { useThreadShell } from "../../state/entities";
import { feedAuthorName, feedAuthorThread } from "./feedLabels";

/** Who wrote an answer: the user, an agent by its thread's title, or a sender from outside. */
export function FeedAuthorName({
  environmentId,
  message,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: ChannelReply;
}) {
  const threadId = feedAuthorThread(message.author);
  const title = useThreadShell(
    threadId === null ? null : scopeThreadRef(environmentId, threadId),
  )?.title;
  return <Text className="font-weave-bold text-foreground">{feedAuthorName(message, title)}</Text>;
}
