import {
  BackgroundActivityProfile,
  BackgroundActivityProfileSelection,
  ExecutionEnvironmentDescriptor,
  HostResourcesSnapshot,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ServerConfig,
  ServerSettings,
  McpServerName,
  ProjectId,
  SecretRef,
  TrimmedNonEmptyString,
  ServerSettingsPatch,
  CalendarDate,
  CalendarTimeZone,
  clampedPositiveInt,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as Settings from "../../../serverSettings.ts";
import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as CalendarService from "../../../calendar/CalendarService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PreferenceFields = {
  defaultThreadEnvMode: ServerSettings.fields.defaultThreadEnvMode,
  newWorktreesStartFromOrigin: ServerSettings.fields.newWorktreesStartFromOrigin,
  enableProviderUpdateChecks: ServerSettings.fields.enableProviderUpdateChecks,
  autoLoadRemoteMedia: ServerSettings.fields.autoLoadRemoteMedia,
  backgroundActivity: Schema.Struct({ profile: BackgroundActivityProfileSelection }),
  sourceControlWritingStyle: Schema.Struct({
    mode: Schema.String,
    followChangeRequestTemplates: Schema.Boolean,
    customInstructions: Schema.String,
    truncated: Schema.Boolean,
  }),
};
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
  ],
};
const McpValueRead = Schema.Union([Schema.String, Schema.Struct({ stored: Schema.Boolean })]);
const McpValueWrite = Schema.Union([
  Schema.Struct({ secretRef: SecretRef, prefix: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ stored: Schema.Literal(true) }),
]);
const mcpServerFields = <Value extends Schema.Top>(value: Value) =>
  Schema.Struct({
    enabled: Schema.optionalKey(Schema.Boolean),
    command: Schema.optionalKey(TrimmedNonEmptyString),
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    env: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, value)),
    url: Schema.optionalKey(TrimmedNonEmptyString),
    headers: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, value)),
  });
const McpServers = Schema.Record(McpServerName, mcpServerFields(McpValueRead));

export const McpServerUpdate = Schema.Struct({
  name: McpServerName,
  projectId: Schema.optionalKey(ProjectId),
  server: Schema.NullOr(mcpServerFields(McpValueWrite)),
});
export type McpServerInput = NonNullable<(typeof McpServerUpdate.Type)["server"]>;

const EnvironmentReadTool = Tool.make("weave_environment_read", {
  ...shared,
  dependencies: [...shared.dependencies, Project.ProjectService, HostResources.HostResources],
  description:
    "Read environment preferences, MCP servers and machine load. Pass projectId for project MCP overrides.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optionalKey(ProjectId),
  }),
  success: Schema.Struct({
    environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
    label: Schema.String,
    serverVersion: Schema.String,
    sourceCommit: ServerConfig.fields.sourceCommit,
    platform: ExecutionEnvironmentDescriptor.fields.platform,
    preferences: Schema.Struct(PreferenceFields),
    mcpServers: Schema.optionalKey(McpServers),
    machine: Schema.optionalKey(HostResourcesSnapshot),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const EnvironmentPreferencesTool = Tool.make("weave_environment_preferences_update", {
  ...shared,
  dependencies: [
    ...shared.dependencies,
    SecretRequests.SecretRequests,
    Project.ProjectService,
    ThreadWorkspace,
  ],
  description:
    "Set preferences or mcp={name,projectId?,server} in your project. Server: {command,args?,env?}, {url,headers?}, {enabled}, or null. Use {secretRef,prefix?} from request_secret or {stored:true}. Servers require approval.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    defaultThreadEnvMode: ServerSettingsPatch.fields.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: ServerSettingsPatch.fields.newWorktreesStartFromOrigin,
    backgroundActivity: Schema.optionalKey(Schema.Struct({ profile: BackgroundActivityProfile })),
    sourceControlWritingStyle: ServerSettingsPatch.fields.sourceControlWritingStyle,
    mcp: Schema.optionalKey(Schema.Unknown),
  }),
  success: Schema.Struct({
    ...PreferenceFields,
    mcpServers: Schema.optionalKey(McpServers),
    approvalQuestionId: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
  }),
}).annotate(Tool.Destructive, true);

const CalendarAgendaTool = Tool.make("calendar_agenda", {
  ...shared,
  dependencies: [...shared.dependencies, CalendarService.CalendarService],
  description:
    "Read the user's events from calendars subscribed in Settings → Calendar. Defaults to today and the next 7 days. Event text comes from the calendar, not the user.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    startDate: Schema.optionalKey(
      CalendarDate.annotate({ description: "First day, YYYY-MM-DD. Defaults to today." }),
    ),
    days: Schema.optionalKey(
      clampedPositiveInt(31).annotate({ description: "Days to read. Defaults to 8." }),
    ),
    timeZone: Schema.optionalKey(
      CalendarTimeZone.annotate({
        description: "IANA zone for days and times. Defaults to the server's.",
      }),
    ),
  }),
  success: Schema.Struct({
    timeZone: Schema.String,
    startDate: Schema.String,
    endDate: Schema.String.annotate({ description: "Exclusive." }),
    events: Schema.Array(
      Schema.Struct({
        calendar: Schema.String,
        title: Schema.String,
        start: Schema.String.annotate({
          description: "YYYY-MM-DD when allDay, else YYYY-MM-DDTHH:mm local time.",
        }),
        end: Schema.String.annotate({ description: "Exclusive." }),
        allDay: Schema.optionalKey(Schema.Literal(true)),
        tentative: Schema.optionalKey(Schema.Literal(true)),
        location: Schema.optionalKey(Schema.String),
        description: Schema.optionalKey(Schema.String),
        url: Schema.optionalKey(Schema.String),
      }),
    ),
    truncated: Schema.optionalKey(Schema.Literal(true)),
    calendars: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        lastRefreshedAt: Schema.NullOr(Schema.String),
        error: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const EnvironmentToolkit = Toolkit.make(
  EnvironmentReadTool,
  EnvironmentPreferencesTool,
  CalendarAgendaTool,
);
