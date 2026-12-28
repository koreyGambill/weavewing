// Acts as the user against the sandboxed server, over the same RPC the app uses.
// @effect-diagnostics nodeBuiltinImport:off globalFetch:off
import * as NodeCrypto from "node:crypto";
import {
  CommandId,
  MessageId,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  WsRpcGroup,
  type OrchestrationV2MessageDispatchCommand,
} from "@weave/contracts";
import { formatComposerContextReference } from "@weave/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { Socket } from "effect/socket";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { arcStop } from "../../packages/client-runtime/src/goals/threadActivity.ts";
import { scopeThreadShell } from "../../packages/client-runtime/src/state/models.ts";
import { threadQuestionAnswerRecord } from "../../packages/client-runtime/src/state/threadQuestions.ts";
import type { Sandbox } from "./sandbox.ts";

export interface Model {
  readonly instanceId: string;
  readonly model: string;
}

interface Choice {
  readonly chosenOptionIds: ReadonlyArray<string>;
  readonly notes: string;
}

const id = () => NodeCrypto.randomUUID();
const selection = ({ instanceId, model }: Model) => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});

export async function connect({ origin, token }: Pick<Sandbox, "origin" | "token">) {
  const post = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${origin}${path}`, {
      method: "POST",
      headers,
      ...(body === undefined
        ? {}
        : { body: body instanceof URLSearchParams ? body : JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as Record<string, string>;
  };
  const session = await post(
    "/oauth/token",
    new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: token,
      subject_token_type: "urn:weave:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    }),
  );
  const headers = {
    Authorization: `Bearer ${session.access_token}`,
    "Content-Type": "application/json",
    [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
  };

  const makeClient = RpcClient.make(WsRpcGroup);
  type Client = Effect.Success<typeof makeClient>;
  /** One connection per action, so a run of hours never depends on one socket. */
  const withClient = async <A, E>(use: (client: Client) => Effect.Effect<A, E>) => {
    const { ticket } = await post("/api/auth/websocket-ticket", undefined, headers);
    const protocol = RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `${origin.replace("http:", "ws:")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket!)}`,
        ).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
      ),
      Layer.provide(RpcSerialization.layerJson),
    );
    return Effect.runPromise(
      makeClient.pipe(
        Effect.flatMap(use),
        Effect.scoped,
        Effect.provide(protocol),
        Effect.timeout("60 seconds"),
      ),
    );
  };

  const message = (
    threadId: string,
    text: string,
    options: { readonly model?: Model; readonly steer?: string },
  ): OrchestrationV2MessageDispatchCommand => ({
    type: "message.dispatch",
    createdBy: "user",
    creationSource: "web",
    origin: { kind: "user" },
    commandId: CommandId.make(id()),
    threadId: ThreadId.make(threadId),
    messageId: MessageId.make(id()),
    text,
    attachments: [],
    ...(options.model === undefined ? {} : { modelSelection: selection(options.model) }),
    ...(options.steer === undefined ? {} : { deliveryIntent: "steer" as const }),
    dispatchMode:
      options.steer === undefined
        ? { type: "queue_after_active" }
        : { type: "steer_active", targetRunId: options.steer as never },
  });

  return {
    createProject: async (title: string, workspaceRoot: string) => {
      const projectId = id();
      await post(
        "/api/projects/mutate",
        { type: "project.create", commandId: id(), projectId, title, workspaceRoot },
        headers,
      );
      return projectId;
    },
    launch: async (projectId: string, text: string, model: Model, title = "Shop") => {
      const threadId = id();
      await withClient((client) =>
        client["orchestration.launchThread"]({
          commandId: CommandId.make(id()),
          threadId: ThreadId.make(threadId),
          projectId: ProjectId.make(projectId),
          title,
          modelSelection: selection(model),
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: { origin: { kind: "user" }, text, attachments: [] },
        }),
      );
      return threadId;
    },
    /** Sends as the composer does: into a running turn when `steer` names it, else as the next one. */
    send: async (threadId: string, text: string, options: { readonly steer?: string } = {}) => {
      const command = message(threadId, text, options);
      await withClient((client) => client["orchestration.dispatchCommand"](command));
      return command.messageId;
    },
    /** Sends to another provider, approving the handoff Weavewing previews. */
    switchTo: async (threadId: string, text: string, model: Model) => {
      const command = message(threadId, text, { model });
      const planId = id();
      const outcome = await withClient((client) =>
        Effect.gen(function* () {
          const preview = yield* client["orchestration.previewProviderSwitch"]({ command, planId });
          if (preview.type === "awaiting_consent")
            return yield* client["orchestration.sendApprovedProviderSwitch"]({
              command,
              planId,
              revisedPlanId: id(),
            });
          if (preview.type === "no_switch") yield* client["orchestration.dispatchCommand"](command);
          return preview;
        }),
      );
      if (outcome.type !== "sent" && outcome.type !== "no_switch")
        throw new Error(`The provider switch was not sent: ${JSON.stringify(outcome)}`);
      return command.messageId;
    },
    /** Answers on a question's card, as the app does: the draft first, then a message that carries it. */
    answerCard: async (threadId: string, questionId: string, choice: Choice) => {
      const thread = ThreadId.make(threadId);
      const drafted = await withClient((client) =>
        client["threadWorkspace.questionDraft"]({
          threadId: thread,
          answers: { [questionId]: choice },
        }),
      );
      const question = drafted.questions.find((entry) => entry.id === questionId);
      const record = question === undefined ? null : threadQuestionAnswerRecord(threadId, question);
      if (record === null) throw new Error(`The card ${questionId} took no answer.`);
      const text = formatComposerContextReference(record);
      const command = {
        ...message(threadId, text, {}),
        context: { version: 1 as const, records: [record] },
      };
      await withClient((client) => client["orchestration.dispatchCommand"](command));
      return text;
    },
    /** Answers several cards and sends them as one message, with a line of text before them. */
    answerCards: async (
      threadId: string,
      text: string,
      choices: Readonly<Record<string, Choice>>,
      options: { readonly steer?: string } = {},
    ) => {
      const thread = ThreadId.make(threadId);
      const drafted = await withClient((client) =>
        client["threadWorkspace.questionDraft"]({ threadId: thread, answers: choices }),
      );
      const records = Object.keys(choices).flatMap((questionId) => {
        const question = drafted.questions.find((entry) => entry.id === questionId);
        const record =
          question === undefined ? null : threadQuestionAnswerRecord(threadId, question);
        return record === null ? [] : [record];
      });
      const full = [text, ...records.map(formatComposerContextReference)].join("\n");
      const command = {
        ...message(threadId, full, options),
        ...(records.length === 0 ? {} : { context: { version: 1 as const, records } }),
      };
      await withClient((client) => client["orchestration.dispatchCommand"](command));
      return full;
    },
    /** Allows one command or edit that a provider asks about. */
    allow: (threadId: string, requestId: string) =>
      withClient((client) =>
        client["orchestration.dispatchCommand"]({
          type: "runtime-request.respond",
          commandId: CommandId.make(id()),
          threadId: ThreadId.make(threadId),
          requestId: RuntimeRequestId.make(requestId),
          decision: "accept",
        }),
      ),
    /** Closes a prompt without answering it. */
    dismiss: (threadId: string, requestId: string) =>
      withClient((client) =>
        client["orchestration.dispatchCommand"]({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(id()),
          threadId: ThreadId.make(threadId),
          requestId: RuntimeRequestId.make(requestId),
        }),
      ),
    /** Where the server says each goal stands, and whether the user stopped it. */
    goalLanes: () => withClient((client) => client["groups.goalLanes"]({})),
    /** The arcs that read "Stopped by you". The app works that out itself, so this uses its rule. */
    stoppedArcs: () =>
      withClient((client) =>
        Effect.gen(function* () {
          const [shells, groups] = yield* Effect.all(
            [
              client["orchestration.subscribeShell"]({}).pipe(
                Stream.filter((item) => item.kind === "snapshot"),
                Stream.runHead,
              ),
              client["groups.subscribe"]({}).pipe(
                Stream.filter((item) => !("kind" in item)),
                Stream.runHead,
              ),
            ],
            { concurrency: 2 },
          );
          const { snapshot } = Option.getOrThrow(shells);
          const projection = Option.getOrThrow(groups);
          return projection.groups.flatMap((arc) => {
            if (arc.kind !== "initiative" || !arc.leadThread) return [];
            const { environmentId } = arc.leadThread;
            const threads = snapshot.threads.map((shell) => scopeThreadShell(environmentId, shell));
            const stop = arcStop(projection, environmentId, arc, threads, new Set([environmentId]));
            return stop === null ? [] : [{ goalId: String(arc.id), stoppedAt: stop.at }];
          });
        }),
      ),
    /** The Stop button: ends the turn and the tasks under it. */
    stop: (threadId: string) =>
      withClient((client) =>
        client["orchestration.dispatchCommand"]({
          type: "thread.stop",
          commandId: CommandId.make(id()),
          threadId: ThreadId.make(threadId),
        }),
      ),
  };
}

export type UserClient = Awaited<ReturnType<typeof connect>>;
