import { scopedThreadKey } from "@weave/client-runtime/environment";
import { ThreadId, type ChannelPost, type EnvironmentId } from "@weave/contracts";

type Author = ChannelPost["author"];
type ChannelSender = {
  /** Outside: someone off this machine posting through a Post to feeds grant. */
  kind: "Agent" | "Scheduled task" | "User" | "System" | "Outside";
  name: string;
  id: string | null;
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
  postedThrough?: ChannelPost["postedThrough"],
): ChannelSender {
  if (postedThrough !== undefined) {
    return { kind: "Outside", name: postedThrough.name, id: null };
  }
  if (author.kind === "agent") {
    const thread = channelSenderThread(author, environmentId);
    return {
      kind: "Agent",
      name: (thread && threadTitles.get(scopedThreadKey(thread))) || "Unknown agent",
      id: author.id,
    };
  }
  if (author.kind === "system" && author.id.startsWith("task:scheduled-task:")) {
    return {
      kind: "Scheduled task",
      name:
        taskTitles.get(environmentId)?.get(author.id.slice("task:".length)) ??
        "Unknown scheduled task",
      id: author.id,
    };
  }
  return {
    kind: author.kind === "user" ? "User" : "System",
    name: author.kind === "user" && author.id === "local-user" ? "Local user" : author.id,
    id: null,
  };
}
