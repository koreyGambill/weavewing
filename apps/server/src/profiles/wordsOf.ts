import type {
  OrchestrationV2Command,
  OrchestrationV2CreationSource,
  OrchestrationV2ServerCommand,
  ProfileId,
  ThreadId,
} from "@weave/contracts";

/** Every place where the server words a text for an agent. `wordsOf.test.ts` holds a case for each. */
export type ServerWriter =
  | "automation"
  | "background continuation"
  | "collected replies"
  | "comment answer"
  | "comment check"
  | "context rewind"
  | "context rewind summary"
  | "delegated completion"
  | "goal look"
  | "goal news"
  | "linked reply"
  | "linked result"
  | "mcp server enabled"
  | "monitoring advisory"
  | "no reply"
  | "override"
  | "restart continuation"
  | "steer follow-up"
  | "subagent interim report"
  | "subagent question"
  | "subagent stall"
  | "thread reply"
  | "usage-limit recovery";

/**
 * Whose words a text of the server's holds, which decides whether its thread may read them: one
 * thread's, those of whatever a profile holds, or several sources that `whileUnmoved` has compared.
 */
export type WordsOf = { readonly by: ServerWriter } & (
  | { readonly threadId: ThreadId; readonly begunAt?: number }
  | { readonly homeProfileId: ProfileId | undefined; readonly begunAt?: number }
  | { readonly begunAt: number }
);

/** Where a message from outside the server can come from. */
export type OutsideSource = Exclude<OrchestrationV2CreationSource, "server">;

/** What a client says about its message. Only the server itself writes in the server's name. */
export const outsideSource = (claimed: OrchestrationV2CreationSource | undefined): OutsideSource =>
  claimed === undefined || claimed === "server" ? "web" : claimed;

type Sent = { readonly creationSource: OrchestrationV2CreationSource };

/** A message that names whose words it holds when the server wrote it, or it does not compile. */
export type Attributed<Message extends Sent> =
  | (Omit<Message, "creationSource"> & {
      readonly creationSource: OutsideSource;
      readonly wordsOf?: WordsOf | undefined;
    })
  | (Omit<Message, "creationSource"> & {
      readonly creationSource: "server";
      readonly wordsOf: WordsOf;
    });

type Of<Type extends OrchestrationV2ServerCommand["type"]> = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: Type }
>;
type Message = Of<"message.dispatch">;
type Create = Of<"thread.create">;
type RemoteResult = Of<"delegated_task.remote.complete">;

/** A command as it is dispatched. `wordsOf` stays in memory; nothing stores it. */
export type DispatchedCommand =
  | Exclude<OrchestrationV2ServerCommand, Message | Create | RemoteResult>
  | Attributed<Message>
  | (Omit<Create, "initialMessage"> & {
      readonly initialMessage?: undefined;
      readonly wordsOf?: undefined;
    })
  | Attributed<Create>
  | (RemoteResult & { readonly wordsOf: WordsOf });

/** A command of a client's own kind, which the server has taken over. */
export type ClientCommand = Extract<
  DispatchedCommand,
  { readonly type: OrchestrationV2Command["type"] }
>;

/** The two fields that belong together, for passing a message on. */
export const attribution = (message: Attributed<Sent>) =>
  message.creationSource === "server"
    ? { creationSource: message.creationSource, wordsOf: message.wordsOf }
    : { creationSource: message.creationSource, wordsOf: message.wordsOf };
