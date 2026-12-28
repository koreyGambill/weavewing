import { scopeThreadRef } from "@weave/client-runtime/environment";
import { ThreadId, type ChannelReply, type EnvironmentId } from "@weave/contracts";

import { AppText as Text } from "../../components/ui/AppText";
import { useThreadShell } from "../../state/entities";
import { feedAnswerSender } from "./feedLabels";

/** Who wrote an answer: the user, an agent by its thread's title, or a sender from outside. */
export function FeedAuthorName({
  environmentId,
  message,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: ChannelReply;
}) {
  const { author } = message;
  const title = useThreadShell(
    author.kind === "agent" ? scopeThreadRef(environmentId, ThreadId.make(author.id)) : null,
  )?.title;
  return (
    <Text className="font-weave-bold text-foreground">{feedAnswerSender(message, title)}</Text>
  );
}
