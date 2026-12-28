import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { Channel, ChannelPost, EnvironmentId } from "@weave/contracts";
import { listenerWithoutFolderText } from "@weave/shared/feedListenerNotice";
import { truncate } from "@weave/shared/String";

import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentServerConfig, useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { feedListenerThread, feedReach, feedReachText, feedReleaseText } from "./feedReach";
import { useFeedWriting } from "./useFeedWriting";

/** Which thread the message being written wakes, before it is sent. Silent while that is unknown. */
export function FeedReachLine({
  environmentId,
  channel,
  text,
  answerTo,
}: {
  readonly environmentId: EnvironmentId;
  readonly channel: Channel;
  readonly text: string;
  readonly answerTo?: ChannelPost;
}) {
  const summaries = serverEnvironment.scheduledTaskSummariesLive;
  const canRead = useAtomValue(summaries.permissionAtom(environmentId));
  const { data } = useEnvironmentQuery(canRead ? summaries({ environmentId, input: {} }) : null);
  const feedName = useEnvironmentServerConfig(environmentId)?.settings.feedName ?? "";
  const answersWakeListener = useFeedWriting(environmentId);
  const reach =
    data === null
      ? null
      : feedReach({ channel, tasks: data.tasks, feedName, text, answerTo, answersWakeListener });
  const paused =
    data === null || channel.listenerPausedAfter === undefined
      ? null
      : feedListenerThread(channel.id, data.tasks);
  const pausedTitle = useThreadShell(
    paused === null ? null : scopeThreadRef(environmentId, paused),
  )?.title;
  const threadId = reach !== null && "threadId" in reach ? reach.threadId : null;
  const title = useThreadShell(
    threadId === null ? null : scopeThreadRef(environmentId, threadId),
  )?.title;
  if (reach === null) return null;
  const thread = title === undefined ? undefined : truncate(title, 40);
  return (
    <Text className="text-sm text-foreground-secondary" accessibilityLiveRegion="polite">
      {reach.kind === "wakes" && channel.listenerWithoutFolder === threadId
        ? listenerWithoutFolderText(thread)
        : feedReachText(reach, thread)}
      {paused === null
        ? null
        : ` ${feedReleaseText(pausedTitle === undefined ? undefined : truncate(pausedTitle, 40))}`}
    </Text>
  );
}
