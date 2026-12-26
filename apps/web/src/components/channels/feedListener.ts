import {
  ScheduledTaskId,
  type Channel,
  type EnvironmentId,
  type ScheduledTask,
  type ScheduledTaskEventSchedule,
  type ScheduledTaskUpsertInput,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { FEED_LISTENER_PROMPT, feedListenerTitle } from "@weave/shared/feedListenerPrompt";
import { Atom } from "effect/reactivity";

import { serverEnvironment } from "../../state/server";

export type FeedListen = NonNullable<ScheduledTaskEventSchedule["listen"]>;

/** The owner's name in an environment's feeds, or empty. */
export const feedNameAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) => get(serverEnvironment.configValueAtom(environmentId))?.settings.feedName ?? "",
  ),
);

/** A typed name as it is stored, without its `@`; null when it holds anything else. */
export function feedNameFromText(text: string): string | null {
  const name = text.trim().replace(/^@/, "").toLowerCase();
  return name === "" || /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(name) ? name : null;
}

/** The task behind a feed's listening thread: an ordinary one that a new post in the feed runs. */
export function feedListenerTask(tasks: ReadonlyArray<ScheduledTask>, channelId: Channel["id"]) {
  for (const task of tasks) {
    const { schedule } = task;
    if (
      schedule.type === "event" &&
      schedule.channelId === channelId &&
      schedule.listen !== undefined
    )
      return { task, schedule, listen: schedule.listen };
  }
  return null;
}

/** Saves `thread` as the feed's listener. One id per feed, so a second listener replaces the first. */
export function feedListenerInput(
  channel: Pick<Channel, "id" | "name">,
  thread: Pick<
    EnvironmentThreadShell,
    "id" | "projectId" | "modelSelection" | "runtimeMode" | "interactionMode"
  >,
  listen: FeedListen,
  existing: ReturnType<typeof feedListenerTask>,
): ScheduledTaskUpsertInput {
  return {
    id: existing?.task.id ?? ScheduledTaskId.make(`feed-listener:${channel.id}`),
    title: existing?.task.title ?? feedListenerTitle(channel.name),
    prompt: existing?.task.prompt ?? FEED_LISTENER_PROMPT,
    enabled: true,
    schedule: {
      type: "event",
      event: "channel_post",
      channelId: channel.id,
      listen,
      coalesceSeconds: existing?.schedule.coalesceSeconds ?? 5,
      ...(existing?.schedule.cooldownSeconds === undefined
        ? {}
        : { cooldownSeconds: existing.schedule.cooldownSeconds }),
    },
    projectId: thread.projectId,
    threadId: thread.id,
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection: thread.modelSelection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
  };
}
