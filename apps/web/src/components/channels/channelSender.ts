import { scopedThreadKey } from "@weave/client-runtime/environment";
import { ThreadId, type ChannelPost, type EnvironmentId } from "@weave/contracts";
import { cleanSenderName, recordedSenderName } from "@weave/shared/feedSender";

type Author = ChannelPost["author"];
type ChannelSender = {
  /** Outside: a program that signed in here. Unknown: a program whose origin was not recorded. */
  kind: "Agent" | "Automation" | "Script" | "User" | "System" | "Outside" | "Unknown";
  name: string;
  id: string | null;
  /** Written outside this machine, also by the thread of a linked one. */
  outside: boolean;
};

export function channelSenderThread(author: Author, environmentId: EnvironmentId) {
  if (author.kind !== "agent") return null;
  // Thread reports store the thread ID directly. Alerts prefix it with their source kind.
  const id = author.id.startsWith("agent:") ? author.id.slice("agent:".length) : author.id;
  return id ? { environmentId, threadId: ThreadId.make(id) } : null;
}

export function channelSender(
  author: Author,
  environmentId: EnvironmentId,
  threadTitles: ReadonlyMap<string, string>,
  taskTitles: ReadonlyMap<EnvironmentId, ReadonlyMap<string, string>>,
  { origin, postedThrough, script }: Pick<ChannelPost, "origin" | "postedThrough" | "script">,
): ChannelSender {
  if (script === true)
    return { kind: "Script", name: cleanSenderName(author.id), id: null, outside: false };
  const outside = origin === "outside" || postedThrough !== undefined;
  if (author.kind === "agent") {
    const thread = channelSenderThread(author, environmentId);
    return {
      kind: "Agent",
      name: (thread && threadTitles.get(scopedThreadKey(thread))) || "Unknown agent",
      id: author.id,
      outside,
    };
  }
  if (outside) {
    return {
      kind: "Outside",
      name:
        postedThrough === undefined
          ? recordedSenderName({ author, origin: "outside" })
          : cleanSenderName(postedThrough.name),
      id: null,
      outside,
    };
  }
  if (author.kind === "system" && origin === undefined) {
    return { kind: "Unknown", name: recordedSenderName({ author }), id: null, outside };
  }
  if (author.kind === "system" && author.id.startsWith("task:scheduled-task:")) {
    return {
      kind: "Automation",
      name:
        taskTitles.get(environmentId)?.get(author.id.slice("task:".length)) ?? "Unknown automation",
      id: author.id,
      outside,
    };
  }
  return {
    kind: author.kind === "user" ? "User" : "System",
    name:
      author.kind === "user" && author.id === "local-user"
        ? "Local user"
        : recordedSenderName({ author, ...(origin === undefined ? {} : { origin }) }),
    id: null,
    outside,
  };
}
