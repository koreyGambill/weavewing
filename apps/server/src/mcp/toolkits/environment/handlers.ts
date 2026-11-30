import {
  OrchestratorMcpFailure,
  type ServerSettings,
  type McpServerConfig,
  type McpServerProjectOverride,
  type McpServerVariable,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import { namesEnvironmentVariables } from "../../mcpEnvironmentReferences.ts";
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
    if (typeof value === "string") {
      if (!namesEnvironmentVariables(value)) {
        return yield* invalid(
          "Use an environment variable reference or request_secret for MCP credentials.",
        );
      }
      continue;
    }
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
      typeof value === "string"
        ? Effect.succeed({ name, value, sensitive: false })
        : "stored" in value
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
export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {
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
          const { projectId, name, server } = yield* decodeMcpServerUpdate(mcp, {
            onExcessProperty: "error",
          }).pipe(Effect.mapError(() => invalid("Use mcp={name, projectId?, server}.")));
          const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
          if (projectId !== undefined) {
            yield* requireProject(projectId);
            const entry =
              server === null
                ? null
                : yield* projectServerEntry(
                    server,
                    current.projectSettingsOverrides[projectId]?.mcpServers?.[name],
                    current.mcpServers[name],
                    caller?.projectId,
                  );
            const saved = yield* settings
              .updateProjectMcpServer(projectId, name, entry)
              .pipe(Effect.mapError(unavailable));
            return {
              ...preferences(saved),
              mcpServers: mcpServersView(
                saved.projectSettingsOverrides[projectId]?.mcpServers ?? {},
              ),
            };
          }
          const config =
            server === null
              ? null
              : yield* mcpServerConfig(server, current.mcpServers[name], caller?.projectId);
          const saved = yield* settings
            .updateSettings({ mcpServers: { [name]: config } })
            .pipe(Effect.mapError(unavailable));
          return { ...preferences(saved), mcpServers: mcpServersView(saved.mcpServers) };
        });
        return yield* scope.thread === undefined
          ? update
          : executor.withLock(scope.thread.threadId, update);
      }),
  ),
});
