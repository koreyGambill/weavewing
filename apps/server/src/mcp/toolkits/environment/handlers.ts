import {
  OrchestratorMcpFailure,
  type ServerSettings,
  type McpServerConfig,
  type McpServerProjectOverride,
  type McpServerVariable,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as Settings from "../../../serverSettings.ts";
import * as StatusSources from "../../../statusSources/StatusSources.ts";
import { callerLinkOrigin } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { EnvironmentToolkit, type McpServerInput, McpServerUpdate } from "./tools.ts";

export function preferences(settings: ServerSettings) {
  const {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    autoLoadRemoteMedia,
    backgroundActivity,
    sourceControlWritingStyle,
  } = settings;
  const characters = Array.from(sourceControlWritingStyle.customInstructions);
  return {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    autoLoadRemoteMedia,
    backgroundActivity: { profile: backgroundActivity.profile },
    sourceControlWritingStyle: {
      ...sourceControlWritingStyle,
      customInstructions: characters.slice(0, 4000).join(""),
      truncated: characters.length > 4000,
    },
  };
}
type McpServerEntry = McpServerConfig | McpServerProjectOverride;

/** Represent a secret by its storage status. */
function mcpServersView(servers: { readonly [name: string]: McpServerEntry }) {
  const values = (variables: ReadonlyArray<McpServerVariable>) =>
    Object.fromEntries(
      variables.map((variable) => [
        variable.name,
        variable.sensitive ? { stored: variable.value !== "" } : variable.value,
      ]),
    );
  return Object.fromEntries(
    Object.entries(servers).map(([name, { enabled, transport }]) => [
      name,
      transport === undefined
        ? { enabled }
        : transport.type === "stdio"
          ? {
              enabled,
              command: transport.command,
              args: transport.args,
              env: values(transport.env),
            }
          : { enabled, url: transport.url, headers: values(transport.headers) },
    ]),
  );
}

const decodeMcpServerUpdate = Schema.decodeUnknownEffect(McpServerUpdate);
const encodeApproval = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const mcpServerConfig = Effect.fn("EnvironmentToolkit.mcpServerConfig")(function* (
  server: McpServerInput,
  existing: McpServerEntry | undefined,
  projectId: ProjectId | undefined,
) {
  if ((server.command === undefined) === (server.url === undefined)) {
    return yield* invalid("Give either `command` or `url`.");
  }
  if (server.command !== undefined && server.headers !== undefined) {
    return yield* invalid("`headers` go with `url`.");
  }
  if (server.url !== undefined && (server.args !== undefined || server.env !== undefined)) {
    return yield* invalid("`args` and `env` go with `command`.");
  }
  if (server.url !== undefined) {
    const url = URL.parse(server.url);
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return yield* invalid(
        "Use an HTTP or HTTPS URL without credentials, query parameters or a fragment. Pass credentials in headers.",
      );
    }
  }
  const entries = Object.entries(
    (server.command === undefined ? server.headers : server.env) ?? {},
  );
  // Keys are stored per transport (env or header), so one survives only on the same transport.
  const transport = existing?.transport;
  const sameTransport =
    transport !== undefined && (server.command !== undefined) === (transport.type === "stdio");
  const stored = new Set(
    (!sameTransport ? [] : transport.type === "stdio" ? transport.env : transport.headers).flatMap(
      (variable) => (variable.sensitive && variable.value !== "" ? [variable.name] : []),
    ),
  );
  // Checked before any secretRef is used: each one is good for a single save.
  for (const [name, value] of entries) {
    if ("stored" in value && !stored.has(name)) {
      return yield* invalid(`No secret is stored for ${name}.`);
    }
    if ("secretRef" in value && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const secretRequests = yield* SecretRequests.SecretRequests;
  const variables = yield* Effect.forEach(
    entries,
    ([name, value]): Effect.Effect<McpServerVariable, OrchestratorMcpFailure> =>
      "stored" in value
        ? Effect.succeed({ name, value: "", sensitive: true, valueRedacted: true })
        : secretRequests.consume({ ref: value.secretRef, projectId: projectId! }).pipe(
            Effect.mapError((error) => invalid(error.message)),
            Effect.map((secret) => ({
              name,
              value: (value.prefix ?? "") + secret,
              sensitive: true,
            })),
          ),
  );
  return {
    enabled: server.enabled ?? true,
    transport:
      server.command === undefined
        ? { type: "http" as const, url: server.url!, headers: variables }
        : {
            type: "stdio" as const,
            command: server.command,
            args: server.args ?? [],
            env: variables,
          },
  } satisfies McpServerConfig;
});

/** A project's entry: its own server, or with only `enabled`, a switch on the environment's. */
const projectServerEntry = Effect.fn("EnvironmentToolkit.projectServerEntry")(function* (
  server: McpServerInput,
  existing: McpServerProjectOverride | undefined,
  inherited: McpServerConfig | undefined,
  projectId: ProjectId | undefined,
) {
  if (server.command !== undefined || server.url !== undefined) {
    return yield* mcpServerConfig(server, existing, projectId);
  }
  if (server.args !== undefined || server.env !== undefined || server.headers !== undefined) {
    return yield* invalid(
      "Give `command` or `url`, or only `enabled` to switch the environment's.",
    );
  }
  if (inherited === undefined) {
    return yield* invalid("The environment has no server by that name to switch.");
  }
  return { enabled: server.enabled ?? true } satisfies McpServerProjectOverride;
});

const requireProject = Effect.fn("EnvironmentToolkit.requireProject")(function* (
  projectId: ProjectId,
) {
  const projects = yield* Project.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) return yield* invalid("The project was not found.");
});

const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { ...context, descriptor, settings: yield* Settings.ServerSettingsService };
});
const makeApprovals = () => {
  const pending = new Map<ThreadId, { configuration: string; questionId: string }>();
  return Effect.fn("EnvironmentToolkit.approveMcpCommand")(function* (
    threadId: ThreadId,
    projectId: ProjectId,
    name: string,
    server: McpServerInput | null,
    command: string,
    args: ReadonlyArray<string>,
  ) {
    const workspace = yield* ThreadWorkspace;
    const configuration = yield* encodeApproval({ projectId, name, server, command, args }).pipe(
      Effect.mapError(() => invalid("Could not encode the MCP command approval.")),
    );
    const request = pending.get(threadId);
    if (request?.configuration === configuration) {
      const current = yield* workspace.get({ threadId }).pipe(Effect.mapError(unavailable));
      const question = current.questions.find((entry) => entry.id === request.questionId);
      if (
        question?.answeredBy === "user" &&
        question.state === "answered" &&
        question.answer?.submittedAt
      ) {
        if (
          question.answer.chosenOptionIds.length !== 1 ||
          question.answer.chosenOptionIds[0] !== "approve"
        ) {
          pending.delete(threadId);
          return yield* invalid("The user declined this MCP command.");
        }
        pending.delete(threadId);
        return undefined;
      }
      return request.questionId;
    }

    const details = yield* encodeApproval([command, ...args]).pipe(
      Effect.mapError(() => invalid("Could not encode the MCP command.")),
    );
    const current = yield* workspace
      .questionAsk({
        threadId,
        questions: [
          {
            prompt: `Allow the ${name} MCP server to run a command in this project?`,
            details,
            options: [
              { id: "approve", label: "Allow this command" },
              { id: "decline", label: "Decline" },
            ],
          },
        ],
      })
      .pipe(Effect.mapError(unavailable));
    const questionId = current.questions.at(-1)?.id;
    if (questionId === undefined) return yield* invalid("Could not request MCP command approval.");
    if (!pending.has(threadId) && pending.size >= 128) {
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
    pending.set(threadId, { configuration, questionId });
    return questionId;
  });
};

export const layer = McpToolAccess.toLayer(
  EnvironmentToolkit,
  Effect.sync(() => {
    const approveMcpCommand = makeApprovals();
    return {
      t3_status_sources: McpToolAccess.reads(() =>
        Effect.gen(function* () {
          const caller = yield* readCaller();
          const linked = callerLinkOrigin(caller) !== undefined;
          const sources = yield* StatusSources.StatusSources;
          return yield* sources.list().pipe(
            Effect.map((entries) =>
              entries
                // A link sees only this machine's own shared sources, so mirrors never echo back.
                .filter((entry) => !linked || (entry.config.shared && entry.origin === undefined))
                .map(({ config, latest, lastTransition, origin }) => ({
                  config,
                  latest,
                  lastTransition,
                  ...(origin ? { origin } : {}),
                })),
            ),
            Effect.mapError(unavailable),
          );
        }),
      ),
      t3_environment_read: McpToolAccess.reads(({ projectId }) =>
        Effect.gen(function* () {
          const { descriptor, settings } = yield* access;
          const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
          if (projectId !== undefined) yield* requireProject(projectId);
          const servers =
            projectId === undefined
              ? current.mcpServers
              : (current.projectSettingsOverrides[projectId]?.mcpServers ?? {});
          return {
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            serverVersion: descriptor.serverVersion,
            platform: descriptor.platform,
            preferences: preferences(current),
            ...(Object.keys(servers).length === 0 ? {} : { mcpServers: mcpServersView(servers) }),
          };
        }),
      ),
      t3_environment_preferences_update: McpToolAccess.writesEnvironment(
        ({ mcp, environmentId: _target, ...patch }, check) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
            const update = Effect.gen(function* () {
              // Caller modes may change while the write waits for the lock.
              const { caller } = yield* check;
              const { settings } = yield* access;
              if (mcp === undefined) {
                return preferences(
                  yield* settings.updateSettings(patch).pipe(Effect.mapError(unavailable)),
                );
              }
              if (Object.values(patch).some((value) => value !== undefined)) {
                return yield* invalid("Update MCP and other preferences in separate calls.");
              }
              const {
                projectId: requestedProject,
                name,
                server,
              } = yield* decodeMcpServerUpdate(mcp, {
                onExcessProperty: "error",
              }).pipe(
                Effect.mapError(() =>
                  invalid("Use mcp={name, projectId?, server} and request_secret for credentials."),
                ),
              );
              if (
                !caller ||
                (requestedProject !== undefined && requestedProject !== caller.projectId)
              ) {
                return yield* new OrchestratorMcpFailure({
                  code: "capability_denied",
                  message: "Agents can manage MCP servers only in their own project.",
                });
              }
              const { projectId } = caller;
              yield* requireProject(projectId);
              const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
              const inherited = Object.hasOwn(current.mcpServers, name)
                ? current.mcpServers[name]
                : undefined;
              const existing = current.projectSettingsOverrides[projectId]?.mcpServers?.[name];
              const command =
                server?.command !== undefined
                  ? { command: server.command, args: server.args ?? [] }
                  : server !== null &&
                      server.url === undefined &&
                      server.enabled !== false &&
                      inherited?.transport?.type === "stdio"
                    ? inherited.transport
                    : null;
              if (command !== null) {
                const approvalQuestionId = yield* approveMcpCommand(
                  caller.id,
                  projectId,
                  name,
                  server,
                  command.command,
                  command.args,
                );
                if (approvalQuestionId !== undefined) {
                  return {
                    ...preferences(current),
                    approvalQuestionId,
                    message:
                      "Ask the user to approve the command on the question card. Retry the same change after approval.",
                  };
                }
              }
              const entry =
                server === null
                  ? null
                  : yield* projectServerEntry(server, existing, inherited, projectId);
              const saved = yield* settings
                .updateProjectMcpServer(projectId, name, entry)
                .pipe(Effect.mapError(unavailable));
              return {
                ...preferences(saved),
                mcpServers: mcpServersView(
                  saved.projectSettingsOverrides[projectId]?.mcpServers ?? {},
                ),
              };
            });
            return yield* scope.thread === undefined
              ? update
              : executor.withLock(scope.thread.threadId, update);
          }),
      ),
    };
  }),
);
