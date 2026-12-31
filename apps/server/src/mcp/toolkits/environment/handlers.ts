import {
  OrchestratorMcpFailure,
  type ServerSettings,
  type McpServerConfig,
  type McpServerProjectOverride,
  type McpServerVariable,
  type ProjectId,
  type ThreadId,
} from "@weave/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../../../config.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as Settings from "../../../serverSettings.ts";
import { callerLinkOrigin } from "../../linkOrigin.ts";
import * as CalendarService from "../../../calendar/CalendarService.ts";
import {
  addDays,
  defaultTimeZone,
  formatWallTime,
  isKnownTimeZone,
} from "../../../calendar/icsCalendar.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, requireFirstProfile, unavailable } from "../../threadAccess.ts";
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

const mcpApprovalDestination = Effect.fn("EnvironmentToolkit.mcpApprovalDestination")(function* (
  server: McpServerInput | null,
  inherited: McpServerConfig | undefined,
) {
  if (server === null) return undefined;
  if (server.command !== undefined) {
    if (server.url !== undefined || server.headers !== undefined)
      return yield* invalid("Give command with args or env, or url with headers.");
    return [server.command, ...(server.args ?? [])];
  }
  if (server.args !== undefined || server.env !== undefined)
    return yield* invalid("Args and env require a command.");
  if (server.url === undefined && server.headers !== undefined)
    return yield* invalid("Headers require a URL.");
  const transport = server.enabled === false ? undefined : inherited?.transport;
  const destination =
    server.url ??
    (transport?.type === "stdio" ? [transport.command, ...transport.args] : transport?.url);
  if (typeof destination === "string") {
    const url = URL.parse(destination);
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
  return destination;
});

const serverVariables = (server: McpServerInput) =>
  Object.entries((server.command === undefined ? server.headers : server.env) ?? {});

function retainedCredentialNames(
  server: McpServerInput | null,
  inherited: McpServerConfig | undefined,
) {
  if (server === null) return [];
  if (server.command !== undefined || server.url !== undefined) {
    return serverVariables(server)
      .filter(([, value]) => "stored" in value)
      .map(([name]) => name)
      .toSorted();
  }
  const transport = inherited?.transport;
  if (transport === undefined) return [];
  return (transport.type === "stdio" ? transport.env : transport.headers)
    .filter((variable) => variable.sensitive && variable.value !== "")
    .map((variable) => variable.name)
    .toSorted();
}

const mcpServerConfig = Effect.fn("EnvironmentToolkit.mcpServerConfig")(function* (
  server: McpServerInput,
  existing: McpServerEntry | undefined,
  projectId: ProjectId | undefined,
) {
  const entries = serverVariables(server);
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
  return Effect.fn("EnvironmentToolkit.approveMcpServer")(function* (
    threadId: ThreadId,
    projectId: ProjectId,
    name: string,
    server: McpServerInput | null,
    destination: string | ReadonlyArray<string>,
    retainedCredentials: ReadonlyArray<string>,
  ) {
    const workspace = yield* ThreadWorkspace;
    const configuration = yield* encodeApproval({
      projectId,
      name,
      server,
      destination,
      retainedCredentials,
    }).pipe(Effect.mapError(() => invalid("Could not encode the MCP server approval.")));
    const request = pending.get(threadId);
    const question =
      request === undefined
        ? undefined
        : (yield* workspace.get({ threadId }).pipe(Effect.mapError(unavailable))).questions.find(
            (entry) => entry.id === request.questionId,
          );
    if (request?.configuration === configuration) {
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
          return yield* invalid("The user declined this MCP server.");
        }
        pending.delete(threadId);
        return undefined;
      }
      return request.questionId;
    }

    const targetDetails =
      typeof destination === "string"
        ? destination
        : yield* encodeApproval(destination).pipe(
            Effect.mapError(() => invalid("Could not encode the MCP command.")),
          );
    const credentials =
      retainedCredentials.length === 0
        ? undefined
        : yield* encodeApproval(retainedCredentials).pipe(
            Effect.mapError(() => invalid("Could not encode the stored credential names.")),
          );
    const details =
      credentials === undefined
        ? targetDetails
        : `${targetDetails}\n\nStored credentials kept: ${credentials}`;
    const replaces =
      question?.state === "open" || question?.state === "deferred" ? question.id : undefined;
    const current = yield* workspace
      .questionAsk({
        threadId,
        questions: [
          {
            prompt: `Allow the ${name} MCP server in this project?`,
            details,
            ...(replaces === undefined ? {} : { replaces }),
            options: [
              { id: "approve", label: "Allow this server" },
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
    const approveMcpServer = makeApprovals();
    return {
      calendar_agenda: McpToolAccess.reads(({ startDate, days, timeZone }) =>
        Effect.gen(function* () {
          const caller = yield* readCaller();
          // Calendars are personal; an agent reaching this machine through a link reads its own.
          if (callerLinkOrigin(caller) !== undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Calendars are readable only by agents on their own environment.",
            });
          }
          // The calendars belong to the first profile until each can have its own.
          if (caller.caller?.homeProfileId !== undefined)
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "This thread's profile has no calendars.",
            });
          const zone = timeZone ?? defaultTimeZone();
          if (!isKnownTimeZone(zone)) return yield* invalid(`Unknown time zone: ${zone}.`);
          const now = yield* Clock.currentTimeMillis;
          const first = startDate ?? formatWallTime(now, zone).slice(0, 10);
          const calendar = yield* CalendarService.CalendarService;
          const agenda = yield* calendar
            .agenda({ startDate: first, endDate: addDays(first, days ?? 8), timeZone: zone })
            .pipe(
              Effect.catchTags({
                CalendarError: (error) =>
                  Effect.fail(
                    error.reason === "invalid-range" || error.reason === "invalid-time-zone"
                      ? invalid(error.message)
                      : unavailable(),
                  ),
              }),
            );
          const names = new Map(agenda.subscriptions.map((entry) => [entry.id, entry.name]));
          const local = (value: string, allDay: boolean) =>
            allDay ? value : formatWallTime(Date.parse(value), zone);
          return {
            timeZone: agenda.timeZone,
            startDate: agenda.startDate,
            endDate: agenda.endDate,
            events: agenda.events.map((event) => ({
              calendar: names.get(event.subscriptionId) ?? "",
              title: event.title,
              start: local(event.start, event.allDay),
              end: local(event.end, event.allDay),
              ...(event.allDay ? { allDay: true as const } : {}),
              ...(event.status === "tentative" ? { tentative: true as const } : {}),
              ...(event.location === undefined ? {} : { location: event.location }),
              ...(event.description === undefined
                ? {}
                : { description: event.description.slice(0, 500) }),
              ...(event.url === undefined ? {} : { url: event.url }),
            })),
            ...(agenda.truncated ? { truncated: true as const } : {}),
            calendars: agenda.subscriptions.map((entry) => ({
              name: entry.name,
              lastRefreshedAt: entry.status.lastRefreshedAt,
              ...(entry.status.error === null ? {} : { error: entry.status.error.message }),
            })),
          };
        }),
      ),
      weave_environment_read: McpToolAccess.reads(({ projectId }) =>
        Effect.gen(function* () {
          const { descriptor, settings } = yield* access;
          const current = yield* settings.settingsOfCaller.pipe(Effect.mapError(unavailable));
          const host = yield* HostResources.HostResources;
          if (projectId !== undefined) yield* requireProject(projectId);
          const servers =
            projectId === undefined
              ? current.mcpServers
              : (current.projectSettingsOverrides[projectId]?.mcpServers ?? {});
          const sourceCommit = yield* ServerConfig.SourceCommit;
          return {
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            serverVersion: descriptor.serverVersion,
            ...(sourceCommit === undefined ? {} : { sourceCommit }),
            platform: descriptor.platform,
            preferences: preferences(current),
            machine: yield* host.read,
            ...(Object.keys(servers).length === 0 ? {} : { mcpServers: mcpServersView(servers) }),
          };
        }),
      ),
      weave_environment_preferences_update: McpToolAccess.writesEnvironment(
        ({ mcp, environmentId: _target, ...patch }, check) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
            const update = Effect.gen(function* () {
              // Caller modes may change while the write waits for the lock.
              const { caller } = yield* check;
              const { settings } = yield* access;
              if (mcp === undefined) {
                yield* requireFirstProfile();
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
              const projects = yield* Project.ProjectService;
              yield* projects
                .requireOnlyHere(projectId)
                .pipe(
                  Effect.mapError((error) =>
                    error._tag === "ProjectInvalidError" ? invalid(error.detail) : unavailable(),
                  ),
                );
              const current = yield* settings.settingsOfCaller.pipe(Effect.mapError(unavailable));
              const inherited = Object.hasOwn(current.mcpServers, name)
                ? current.mcpServers[name]
                : undefined;
              const existing = current.projectSettingsOverrides[projectId]?.mcpServers?.[name];
              const destination = yield* mcpApprovalDestination(server, inherited);
              if (destination !== undefined) {
                const approvalQuestionId = yield* approveMcpServer(
                  caller.id,
                  projectId,
                  name,
                  server,
                  destination,
                  retainedCredentialNames(server, inherited),
                );
                if (approvalQuestionId !== undefined) {
                  return {
                    ...preferences(current),
                    approvalQuestionId,
                    message:
                      "Ask the user to approve this MCP server on the question card. Retry the same change after approval.",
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
