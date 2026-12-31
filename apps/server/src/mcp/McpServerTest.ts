import {
  McpServerTestError,
  type McpServerTestInput,
  type McpServerTestResult,
  type McpServerTestTool,
  type ResolvedMcpServer,
} from "@weave/contracts";
import { resolveThreadAgentTools } from "@weave/shared/projectSettings";
import { resolveSpawnCommand } from "@weave/shared/shell";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerSettings from "../serverSettings.ts";
import * as McpServerSignIn from "./McpServerSignIn.ts";
import { resolveAgentTools } from "./resolveAgentTools.ts";

/** Long enough for `npx` or `uvx` to fetch a package the first time. */
const TEST_TIMEOUT = "45 seconds";
const PROTOCOL_VERSION = "2025-06-18";
/** A server that keeps handing out cursors is cut off here. */
const MAX_TOOL_PAGES = 20;
/** Enough to recognize every tool without sending whole manuals to the client. */
const MAX_LISTED_TOOLS = 300;
const MAX_DESCRIPTION_LENGTH = 280;

const shorten = (description: string) => {
  const line = description.replace(/\s+/g, " ").trim();
  return line.length > MAX_DESCRIPTION_LENGTH
    ? `${line.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd()}…`
    : line;
};

export class McpServerTest extends Context.Service<
  McpServerTest,
  {
    /**
     * Connects the way an agent would, with the saved secrets and any sign-in, and lists the
     * server's tools. A command server is started for the test and stopped after it.
     */
    readonly test: (
      input: McpServerTestInput,
    ) => Effect.Effect<McpServerTestResult, McpServerTestError>;
  }
>()("weave/mcp/McpServerTest") {}

const Message = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
});
type Message = typeof Message.Type;
const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(Message));
const decodeInitialized = Schema.decodeUnknownOption(
  Schema.Struct({
    protocolVersion: Schema.optionalKey(Schema.String),
    serverInfo: Schema.optionalKey(
      Schema.Struct({
        name: Schema.optionalKey(Schema.String),
        version: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);
const decodeTools = Schema.decodeUnknownOption(
  Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
    nextCursor: Schema.optionalKey(Schema.String),
  }),
);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const unexpected = new McpServerTestError({ reason: "unexpectedAnswer" });

/** One open connection: `request` answers with the result of the call it sent. */
interface Connection {
  readonly request: (
    id: number,
    method: string,
    params: unknown,
  ) => Effect.Effect<unknown, McpServerTestError>;
  readonly notify: (method: string) => Effect.Effect<void, McpServerTestError>;
}

const resultOf = (message: Message) =>
  message.error !== undefined || message.result === undefined
    ? Effect.fail(unexpected)
    : Effect.succeed(message.result);

/** The handshake and tool listing, the same over either transport. */
const listTools = Effect.fnUntraced(function* (connection: Connection) {
  const initialized = decodeInitialized(
    yield* connection.request(1, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "weavewing-connection-test", version: "1" },
    }),
  );
  if (Option.isNone(initialized)) return yield* unexpected;
  yield* connection.notify("notifications/initialized");
  let toolCount = 0;
  const tools: Array<McpServerTestTool> = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
    const listed = decodeTools(
      yield* connection.request(2 + page, "tools/list", cursor === undefined ? {} : { cursor }),
    );
    if (Option.isNone(listed)) return yield* unexpected;
    toolCount += listed.value.tools.length;
    for (const tool of listed.value.tools) {
      if (tools.length >= MAX_LISTED_TOOLS) break;
      const description = tool.description ? shorten(tool.description) : "";
      tools.push({ name: tool.name, ...(description === "" ? {} : { description }) });
    }
    cursor = listed.value.nextCursor;
    if (cursor === undefined) break;
  }
  const { protocolVersion, serverInfo } = initialized.value;
  return {
    toolCount,
    tools: tools.toSorted((left, right) => left.name.localeCompare(right.name)),
    ...(serverInfo?.name === undefined ? {} : { serverName: serverInfo.name }),
    ...(serverInfo?.version === undefined ? {} : { serverVersion: serverInfo.version }),
    ...(protocolVersion === undefined ? {} : { protocolVersion }),
  };
});

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const signIn = yield* McpServerSignIn.McpServerSignIn;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const client = HttpClient.withScope(yield* HttpClient.HttpClient);

  const overHttp = (
    transport: Extract<ResolvedMcpServer["transport"], { type: "http" }>,
  ): Effect.Effect<Connection> =>
    Effect.sync(() => {
      let session: string | undefined;
      const post = Effect.fnUntraced(
        function* (body: Record<string, unknown>) {
          const response = yield* client
            .execute(
              HttpClientRequest.post(transport.url).pipe(
                HttpClientRequest.setHeaders({
                  ...Object.fromEntries(
                    transport.headers.map((header) => [header.name, header.value]),
                  ),
                  accept: "application/json, text/event-stream",
                  "mcp-protocol-version": PROTOCOL_VERSION,
                  ...(session === undefined ? {} : { "mcp-session-id": session }),
                }),
                HttpClientRequest.bodyText(
                  encodeJson({ jsonrpc: "2.0", ...body }),
                  "application/json",
                ),
              ),
            )
            .pipe(
              Effect.mapError((cause) => new McpServerTestError({ reason: "unreachable", cause })),
            );
          if (response.status === 401 || response.status === 403) {
            return yield* new McpServerTestError({ reason: "unauthorized" });
          }
          if (response.status < 200 || response.status >= 300) {
            return yield* new McpServerTestError({ reason: "http", code: response.status });
          }
          session = response.headers["mcp-session-id"] ?? session;
          return yield* response.text.pipe(
            Effect.mapError((cause) => new McpServerTestError({ reason: "unreachable", cause })),
          );
        },
        Effect.scoped,
        // Headers and bodies here can hold the server's credentials.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      );
      return {
        request: (id, method, params) =>
          post({ id, method, params }).pipe(
            Effect.flatMap((text) => {
              // A streamed answer arrives as server-sent events, one message per `data:` line.
              const candidates = text.trimStart().startsWith("{")
                ? [text]
                : text
                    .split(/\r?\n/)
                    .filter((line) => line.startsWith("data:"))
                    .map((line) => line.slice(5));
              const answer = candidates
                .map((candidate) => Option.getOrUndefined(decodeMessage(candidate)))
                .find((message) => message?.id === id);
              return answer === undefined ? Effect.fail(unexpected) : resultOf(answer);
            }),
          ),
        notify: (method) => Effect.asVoid(post({ method })),
      };
    });

  const overStdio = Effect.fnUntraced(function* (
    transport: Extract<ResolvedMcpServer["transport"], { type: "stdio" }>,
  ) {
    const env = {
      ...process.env,
      ...Object.fromEntries(transport.env.map((variable) => [variable.name, variable.value])),
    };
    const spawn = yield* resolveSpawnCommand(transport.command, transport.args, { env });
    const outgoing = yield* Queue.unbounded<string>();
    const child = yield* spawner
      .spawn(
        ChildProcess.make(spawn.command, spawn.args, {
          env,
          shell: spawn.shell,
          stdin: { stream: Stream.encodeText(Stream.fromQueue(outgoing)) },
          forceKillAfter: "1 second",
        }),
      )
      .pipe(Effect.mapError((cause) => new McpServerTestError({ reason: "couldNotStart", cause })));
    // None marks the end of the command's output: it exited or closed its side.
    const incoming = yield* Queue.unbounded<Option.Option<Message>>();
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      // Anything that is not a message is a log line the command should have sent elsewhere.
      Stream.runForEach((line) =>
        Option.match(decodeMessage(line), {
          onNone: () => Effect.void,
          onSome: (message) => Queue.offer(incoming, Option.some(message)),
        }),
      ),
      Effect.ignore,
      Effect.andThen(Queue.offer(incoming, Option.none())),
      Effect.forkScoped,
    );
    // An undrained pipe would stall a command that logs a lot.
    yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkScoped);
    const send = (body: Record<string, unknown>) =>
      Effect.asVoid(Queue.offer(outgoing, `${encodeJson({ jsonrpc: "2.0", ...body })}\n`));
    const connection: Connection = {
      request: Effect.fnUntraced(function* (id, method, params) {
        yield* send({ id, method, params });
        while (true) {
          const message = yield* Queue.take(incoming);
          if (Option.isNone(message)) {
            const code = yield* child.exitCode.pipe(
              Effect.map(Number),
              Effect.timeoutOption("2 seconds"),
              Effect.orElseSucceed(() => Option.none<number>()),
            );
            return yield* new McpServerTestError({
              reason: "exited",
              ...(Option.isSome(code) && Number.isInteger(code.value) ? { code: code.value } : {}),
            });
          }
          if (message.value.id === id) return yield* resultOf(message.value);
        }
      }),
      notify: (method) => send({ method }),
    };
    return connection;
  });

  const test = Effect.fn("McpServerTest.test")(
    function* (
      input: McpServerTestInput,
    ): Effect.fn.Return<McpServerTestResult, McpServerTestError, Scope.Scope> {
      const current = yield* settings.settingsOfCaller.pipe(
        Effect.mapError(() => new McpServerTestError({ reason: "serverNotFound" })),
      );
      const projectId = input.projectId ?? null;
      const servers = resolveThreadAgentTools(current, projectId).mcpServers;
      const configured = Object.hasOwn(servers, input.name) ? servers[input.name] : undefined;
      if (configured === undefined) {
        return yield* new McpServerTestError({ reason: "serverNotFound" });
      }
      // A server switched off is still worth testing before it is switched on.
      const resolved = resolveAgentTools(
        {
          ...current,
          mcpServers: { [input.name]: { ...configured, enabled: true } },
          projectSettingsOverrides: {},
        },
        null,
      );
      // A signed-in server is tested through the same proxy its agents use.
      const routed = yield* signIn.route(resolved);
      const server = routed.servers[0];
      if (server === undefined) return yield* new McpServerTestError({ reason: "missingValue" });
      const startedAt = yield* Clock.currentTimeMillis;
      const connection =
        server.transport.type === "http"
          ? yield* overHttp(server.transport)
          : yield* overStdio(server.transport);
      const listed = yield* listTools(connection);
      return {
        ...listed,
        durationMs: Math.round((yield* Clock.currentTimeMillis) - startedAt),
        signedIn: routed !== resolved,
      };
    },
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: TEST_TIMEOUT,
      orElse: () => Effect.fail(new McpServerTestError({ reason: "timeout" })),
    }),
  );

  return McpServerTest.of({ test });
});

export const layer = Layer.effect(McpServerTest, make);
