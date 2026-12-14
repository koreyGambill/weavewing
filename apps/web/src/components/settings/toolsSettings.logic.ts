import {
  isValidMcpServerName,
  type McpServerConfig,
  type McpServerProjectOverride,
  type McpServerTransport,
  type McpServerVariable,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderSkill,
  type WingToolLifecycleReason,
} from "@weave/contracts";
import type { WingToolsView } from "@weave/client-runtime/state/server";
import {
  resolveProviderSkillSourceKind,
  resolveProviderSkillsForCwd,
} from "@weave/client-runtime/providerSkills";

export type ToolsTab = "skills" | "mcp" | "wing";

export function validateToolsSearch(raw: Record<string, unknown>): { tab?: ToolsTab } {
  return raw.tab === "mcp" || raw.tab === "skills" || raw.tab === "wing" ? { tab: raw.tab } : {};
}

/** Where a skill lives, the groups the Skills tab shows in order. */
export type SkillGroupKind = "project" | "personal" | "plugin" | "system";

export const SKILL_GROUP_LABELS: Readonly<Record<SkillGroupKind, string>> = {
  project: "Repository",
  personal: "Personal",
  plugin: "Plugins",
  system: "Built in",
};

export interface SkillProviderRef {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
}

/**
 * One row of the Skills tab: every provider instance that loads a skill of
 * this name, merged. Skills are switched by name, so two folders holding a
 * skill of the same name are one row; their paths are listed as copies.
 */
export interface SkillRow {
  readonly name: string;
  readonly description: string | undefined;
  readonly group: SkillGroupKind;
  readonly paths: ReadonlyArray<string>;
  readonly providers: ReadonlyArray<SkillProviderRef>;
  /** Off in the provider's own settings (e.g. Claude's `skillOverrides`). */
  readonly disabledByProvider: boolean;
}

function skillGroup(skill: ServerProviderSkill): SkillGroupKind {
  switch (resolveProviderSkillSourceKind(skill)) {
    case "project":
    case "repo":
      return "project";
    case "personal":
      return "personal";
    case "app":
      return "plugin";
    case "system":
    case "other":
      // Some providers report plugin skills with no scope; their folder is the
      // only sign. A repository folder named `plugins` already has a scope.
      return skill.scope?.trim().toLowerCase() === "plugin" ||
        skill.path.replaceAll("\\", "/").includes("/plugins/")
        ? "plugin"
        : "system";
  }
}

const GROUP_ORDER: ReadonlyArray<SkillGroupKind> = ["project", "personal", "plugin", "system"];

const isFilePath = (path: string) => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);

/** A skill found at several scopes is grouped under its most specific location. */
export function collectSkillRows(
  providers: ReadonlyArray<ServerProvider>,
  cwd: string | null,
): ReadonlyArray<SkillRow> {
  const rows = new Map<
    string,
    {
      name: string;
      description: string | undefined;
      group: SkillGroupKind;
      paths: Set<string>;
      providers: Map<ProviderInstanceId, SkillProviderRef>;
      disabledByProvider: boolean;
    }
  >();
  for (const provider of providers) {
    if (!provider.enabled) continue;
    const skills = cwd === null ? provider.skills : resolveProviderSkillsForCwd(provider, cwd);
    for (const skill of skills) {
      const key = skill.name.trim().toLowerCase();
      if (key.length === 0) continue;
      const group = skillGroup(skill);
      const ref: SkillProviderRef = {
        instanceId: provider.instanceId,
        driver: provider.driver,
        displayName: provider.displayName ?? provider.instanceId,
      };
      // Pi reports a synthetic `pi:skill:<name>` id instead of a file.
      const path = isFilePath(skill.path) ? skill.path : null;
      const existing = rows.get(key);
      if (existing === undefined) {
        rows.set(key, {
          name: skill.name.trim(),
          description: skill.description ?? skill.shortDescription,
          group,
          paths: new Set(path === null ? [] : [path]),
          providers: new Map([[provider.instanceId, ref]]),
          disabledByProvider: !skill.enabled,
        });
        continue;
      }
      if (GROUP_ORDER.indexOf(group) < GROUP_ORDER.indexOf(existing.group)) existing.group = group;
      existing.description ??= skill.description ?? skill.shortDescription;
      if (path !== null) existing.paths.add(path);
      existing.providers.set(provider.instanceId, ref);
      // Off only when every provider that has it turned it off itself.
      existing.disabledByProvider &&= !skill.enabled;
    }
  }
  return [...rows.values()]
    .map((row) => ({
      name: row.name,
      description: row.description,
      group: row.group,
      paths: [...row.paths].toSorted(),
      providers: [...row.providers.values()].toSorted((left, right) =>
        left.displayName.localeCompare(right.displayName),
      ),
      disabledByProvider: row.disabledByProvider,
    }))
    .toSorted(
      (left, right) =>
        GROUP_ORDER.indexOf(left.group) - GROUP_ORDER.indexOf(right.group) ||
        left.name.localeCompare(right.name),
    );
}

export function groupSkillRows(
  rows: ReadonlyArray<SkillRow>,
): ReadonlyArray<{ readonly group: SkillGroupKind; readonly rows: ReadonlyArray<SkillRow> }> {
  return GROUP_ORDER.flatMap((group) => {
    const groupRows = rows.filter((row) => row.group === group);
    return groupRows.length === 0 ? [] : [{ group, rows: groupRows }];
  });
}

export function filterSkillRows(rows: ReadonlyArray<SkillRow>, query: string) {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return rows;
  return rows.filter(
    (row) =>
      row.name.toLowerCase().includes(needle) ||
      (row.description?.toLowerCase().includes(needle) ?? false),
  );
}

/** Whether `providers` covers only some of the enabled instances, so the row should name them. */
export function skillReachesSomeProviders(row: SkillRow, enabledProviderCount: number): boolean {
  return row.providers.length < enabledProviderCount;
}

/** The environment's list with one skill switched. Sorted so equal lists compare equal. */
export function withSkillDisabled(
  disabledSkills: ReadonlyArray<string>,
  name: string,
  disabled: boolean,
): ReadonlyArray<string> {
  const next = new Set(
    disabledSkills.filter((entry) => entry.toLowerCase() !== name.toLowerCase()),
  );
  if (disabled) next.add(name);
  return [...next].toSorted();
}

export function isSkillDisabled(disabledSkills: ReadonlyArray<string>, name: string): boolean {
  const lowered = name.toLowerCase();
  return disabledSkills.some((entry) => entry.toLowerCase() === lowered);
}

// ── MCP servers ────────────────────────────────────────────────────

/** Where a server in the effective list comes from at the current scope. */
export type McpServerOrigin =
  /** Defined on the environment; at project scope, inherited unchanged. */
  | "environment"
  /** Added by the project, or replacing the environment's server of that name. */
  | "project"
  /** The environment's server, switched on or off for the project. */
  | "project-switch";

export interface McpServerRow {
  readonly name: string;
  readonly config: McpServerConfig;
  readonly origin: McpServerOrigin;
  /** The project replaces an environment server of the same name. */
  readonly replacesEnvironment: boolean;
}

export function listMcpServerRows(input: {
  readonly environment: Readonly<Record<string, McpServerConfig>>;
  readonly project: Readonly<Record<string, McpServerProjectOverride>> | null;
}): ReadonlyArray<McpServerRow> {
  const rows = new Map<string, McpServerRow>();
  for (const [name, config] of Object.entries(input.environment)) {
    rows.set(name, { name, config, origin: "environment", replacesEnvironment: false });
  }
  for (const [name, entry] of Object.entries(input.project ?? {})) {
    const inherited = Object.hasOwn(input.environment, name) ? input.environment[name] : undefined;
    if (entry.transport !== undefined) {
      rows.set(name, {
        name,
        config: { enabled: entry.enabled, transport: entry.transport },
        origin: "project",
        replacesEnvironment: inherited !== undefined,
      });
    } else if (inherited !== undefined) {
      rows.set(name, {
        name,
        config: { ...inherited, enabled: entry.enabled },
        origin: "project-switch",
        replacesEnvironment: false,
      });
    }
  }
  return [...rows.values()].toSorted((left, right) => left.name.localeCompare(right.name));
}

// ── Server editor draft ────────────────────────────────────────────

export interface McpVariableDraft {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  /** A stored secret the user has not replaced. */
  readonly stored: boolean;
  /** The variable name its stored secret was saved under, kept through renames and toggles. */
  readonly storedName?: string;
}

export interface McpServerDraft {
  readonly name: string;
  readonly type: McpServerTransport["type"];
  readonly command: string;
  readonly args: string;
  readonly url: string;
  readonly env: ReadonlyArray<McpVariableDraft>;
  readonly headers: ReadonlyArray<McpVariableDraft>;
}

let variableDraftId = 0;
export const nextMcpVariableDraftId = () => `mcp-var-${variableDraftId++}`;

const variableDrafts = (variables: ReadonlyArray<McpServerVariable>) =>
  variables.map((variable) => ({
    id: nextMcpVariableDraftId(),
    name: variable.name,
    value: variable.valueRedacted ? "" : variable.value,
    sensitive: variable.sensitive,
    stored: variable.valueRedacted === true,
    ...(variable.valueRedacted ? { storedName: variable.name } : {}),
  }));

export const EMPTY_MCP_SERVER_DRAFT: McpServerDraft = {
  name: "",
  type: "stdio",
  command: "",
  args: "",
  url: "",
  env: [],
  headers: [],
};

export function mcpServerDraftFrom(name: string, config: McpServerConfig): McpServerDraft {
  const transport = config.transport;
  return transport.type === "stdio"
    ? {
        ...EMPTY_MCP_SERVER_DRAFT,
        name,
        type: "stdio",
        command: transport.command,
        args: formatArgs(transport.args),
        env: variableDrafts(transport.env),
      }
    : {
        ...EMPTY_MCP_SERVER_DRAFT,
        name,
        type: "http",
        url: transport.url,
        headers: variableDrafts(transport.headers),
      };
}

/** Arguments on one line; an argument with whitespace or quotes is double-quoted. */
function formatArgs(args: ReadonlyArray<string>): string {
  return args
    .map((arg) =>
      arg.length === 0 || /[\s"'\\]/.test(arg) ? `"${arg.replaceAll(/(["\\])/g, "\\$1")}"` : arg,
    )
    .join(" ");
}

/** Split an argument line on whitespace, honoring single and double quotes. */
function parseArgs(line: string): ReadonlyArray<string> {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (quote !== null) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && index + 1 < line.length) current += line[++index];
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

/**
 * A stored secret the user did not replace goes back redacted. When the server
 * or the variable was renamed, `storedAs` tells the server where the secret was
 * saved so it moves with the rename.
 */
function variablesFromDrafts(
  drafts: ReadonlyArray<McpVariableDraft>,
  server: { readonly name: string; readonly storedName: string | null },
): McpServerVariable[] {
  return drafts.flatMap((draft) => {
    const name = draft.name.trim();
    if (name.length === 0) return [];
    if (draft.sensitive && draft.stored && draft.value.length === 0) {
      const storedName = draft.storedName ?? name;
      const renamed = server.storedName !== null && server.storedName !== server.name;
      return [
        {
          name,
          value: "",
          sensitive: true,
          valueRedacted: true,
          ...(renamed || storedName !== name
            ? { storedAs: { server: server.storedName ?? server.name, variable: storedName } }
            : {}),
        },
      ];
    }
    return [{ name, value: draft.value, sensitive: draft.sensitive }];
  });
}

export function mcpServerForTarget(
  edited: McpServerConfig,
  initial: McpServerTransport | undefined,
  target: McpServerProjectOverride | undefined,
  renamedFrom?: string,
  destination?: {
    readonly name: string;
    readonly previousName?: string;
    readonly servers: Readonly<Record<string, McpServerProjectOverride>>;
  },
): McpServerConfig {
  if (
    destination &&
    destination.name !== destination.previousName &&
    destination.servers[destination.name]?.transport !== undefined
  ) {
    throw new Error("A server with this name already exists.");
  }
  const transport = mcpServerTransportForTarget(
    edited.transport,
    initial,
    target?.transport,
    renamedFrom,
  );
  return initial && target ? { ...target, transport } : { ...edited, transport };
}

// Keep destination credentials when the shared edit only changed the command or URL.
export function mcpServerTransportForTarget(
  edited: McpServerTransport,
  initial: McpServerTransport | undefined,
  target: McpServerTransport | undefined,
  renamedFrom?: string,
): McpServerTransport {
  if (initial && target && initial.type !== target.type) {
    throw new Error("Transports differ across environments. Edit this server in each environment.");
  }
  if (!initial || !target || initial.type !== edited.type || target.type !== edited.type)
    return edited;
  const variables = (transport: McpServerTransport) =>
    transport.type === "stdio" ? transport.env : transport.headers;
  const original = variables(initial);
  const next = variables(edited);
  const local = variables(target);
  const unchanged =
    next.length === original.length &&
    next.every((variable, index) => {
      const before = original[index]!;
      return (
        variable.name === before.name &&
        variable.value === before.value &&
        variable.sensitive === before.sensitive &&
        Boolean(variable.valueRedacted) === Boolean(before.valueRedacted)
      );
    });
  let mapped: ReadonlyArray<McpServerVariable>;
  if (unchanged) {
    const sourceServer =
      renamedFrom ?? next.find((variable) => variable.storedAs)?.storedAs?.server;
    mapped = local.map((variable) => ({
      ...variable,
      ...(sourceServer && variable.valueRedacted
        ? {
            storedAs: { server: sourceServer, variable: variable.name },
          }
        : {}),
    }));
  } else {
    if (
      original.length !== local.length ||
      original.some((variable, index) => variable.name !== local[index]?.name)
    ) {
      throw new Error(
        "Credentials differ across environments. Edit this server in each environment.",
      );
    }
    const before = new Map(original.map((variable) => [variable.name, variable]));
    const current = new Map(local.map((variable) => [variable.name, variable]));
    const removed = original.filter(
      (variable) =>
        !next.some((edited) => (edited.storedAs?.variable ?? edited.name) === variable.name),
    );
    if (
      next.some((variable) => !before.has(variable.storedAs?.variable ?? variable.name)) &&
      removed.some((variable) => {
        const destination = current.get(variable.name);
        return (
          destination?.value !== variable.value ||
          destination?.sensitive !== variable.sensitive ||
          Boolean(destination?.valueRedacted) !== Boolean(variable.valueRedacted)
        );
      })
    ) {
      throw new Error(
        "Variable renames differ across environments. Edit this server in each environment.",
      );
    }
    mapped = next.map((variable) => {
      const sourceName = variable.storedAs?.variable ?? variable.name;
      const previous = before.get(sourceName);
      const destination = current.get(sourceName);
      if (
        !previous ||
        !destination ||
        previous.value !== variable.value ||
        previous.sensitive !== variable.sensitive ||
        Boolean(previous.valueRedacted) !== Boolean(variable.valueRedacted)
      )
        return variable;
      const { valueRedacted: _redacted, storedAs, ...rest } = variable;
      return {
        ...rest,
        value: destination.value,
        sensitive: destination.sensitive,
        ...(destination.valueRedacted ? { valueRedacted: true } : {}),
        ...(destination.valueRedacted
          ? storedAs
            ? { storedAs }
            : renamedFrom
              ? { storedAs: { server: renamedFrom, variable: destination.name } }
              : {}
          : {}),
      };
    });
  }
  return edited.type === "stdio" ? { ...edited, env: mapped } : { ...edited, headers: mapped };
}

export type McpServerDraftResult =
  | { readonly ok: true; readonly name: string; readonly transport: McpServerTransport }
  | {
      readonly ok: false;
      readonly field: "name" | "command" | "url" | "variables";
      readonly message: string;
    };

/** `storedName` is the server's saved name when editing, so renames keep its secrets. */
export function mcpServerFromDraft(
  draft: McpServerDraft,
  takenNames: ReadonlySet<string>,
  storedName: string | null = null,
): McpServerDraftResult {
  const name = draft.name.trim();
  if (!isValidMcpServerName(name)) {
    return {
      ok: false,
      field: "name",
      message:
        name === "weave"
          ? "weave is reserved for Weavewing's own server."
          : "Use lowercase letters, digits, - or _, starting with a letter.",
    };
  }
  if (takenNames.has(name)) {
    return { ok: false, field: "name", message: "A server with this name already exists." };
  }
  const variableNames = new Set<string>();
  for (const variable of draft.type === "stdio" ? draft.env : draft.headers) {
    const name = variable.name.trim();
    if (name.length === 0) {
      if (variable.value.length > 0 || variable.stored) {
        return {
          ok: false,
          field: "variables",
          message: "Enter a variable name or remove the row.",
        };
      }
      continue;
    }
    const key = draft.type === "http" ? name.toLowerCase() : name;
    if (variableNames.has(key)) {
      return {
        ok: false,
        field: "variables",
        message: `Duplicate ${draft.type === "stdio" ? "environment variable" : "header"} name: ${name}.`,
      };
    }
    variableNames.add(key);
  }
  if (draft.type === "stdio") {
    const command = draft.command.trim();
    if (command.length === 0) {
      return { ok: false, field: "command", message: "Enter the command that starts the server." };
    }
    return {
      ok: true,
      name,
      transport: {
        type: "stdio",
        command,
        args: [...parseArgs(draft.args)],
        env: variablesFromDrafts(draft.env, { name, storedName }),
      },
    };
  }
  const url = draft.url.trim();
  if (!/^https?:\/\/\S+$/i.test(url)) {
    return { ok: false, field: "url", message: "Enter an http:// or https:// URL." };
  }
  return {
    ok: true,
    name,
    transport: {
      type: "http",
      url,
      headers: variablesFromDrafts(draft.headers, { name, storedName }),
    },
  };
}

/**
 * Read the JSON snippet MCP vendors publish (`{"mcpServers": {...}}`, a bare
 * `{"name": {...}}` map, or one server object) into a draft. Values in `env`
 * and `headers` are marked sensitive, since that is where keys go.
 */
export function parseMcpServerJson(text: string): McpServerDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  let record = parsed as Record<string, unknown>;
  for (const key of ["mcpServers", "servers", "mcp"]) {
    const nested = record[key];
    if (typeof nested === "object" && nested !== null && !Array.isArray(nested)) {
      record = nested as Record<string, unknown>;
      break;
    }
  }
  const isServer = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (("command" in value &&
      (typeof value.command === "string" ||
        (Array.isArray(value.command) &&
          value.command.length > 0 &&
          value.command.every((part) => typeof part === "string")))) ||
      ("url" in value && typeof value.url === "string") ||
      ("serverUrl" in value && typeof value.serverUrl === "string") ||
      ("httpUrl" in value && typeof value.httpUrl === "string"));
  const [name, server] = isServer(record)
    ? ["", record]
    : (Object.entries(record).find(([, value]) => isServer(value)) ?? ["", undefined]);
  if (server === undefined || !isServer(server)) return null;
  const toVariables = (value: unknown) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.entries(value as Record<string, unknown>).map(([key, entry]) => ({
          id: nextMcpVariableDraftId(),
          name: key,
          value: typeof entry === "string" ? entry : String(entry),
          sensitive: true,
          stored: false,
        }))
      : [];
  const url = [server.url, server.serverUrl, server.httpUrl].find(
    (value) => typeof value === "string",
  );
  if (typeof url === "string") {
    return {
      ...EMPTY_MCP_SERVER_DRAFT,
      name: name.toLowerCase(),
      type: "http",
      url,
      headers: toVariables(server.headers),
    };
  }
  const commandValue = server.command;
  const commandParts = Array.isArray(commandValue)
    ? commandValue.filter((part): part is string => typeof part === "string")
    : typeof commandValue === "string"
      ? [commandValue]
      : [];
  const [command = "", ...commandArgs] = commandParts;
  const args = Array.isArray(server.args)
    ? server.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  return {
    ...EMPTY_MCP_SERVER_DRAFT,
    name: name.toLowerCase(),
    type: "stdio",
    command,
    args: formatArgs([...commandArgs, ...args]),
    env: toVariables(server.env ?? server.environment),
  };
}

export interface BitwingRow {
  readonly badge: string | null;
  readonly description: string;
  readonly checked: boolean;
  readonly switchable: boolean;
  /** Whether "Check again" can run: the server serves wing tools and this connection may read them. */
  readonly recheckable: boolean;
  /** `install`: offer to build Weavewing's own copy. `remove`: offer to delete that copy. */
  readonly lifecycle: "install" | "installing" | "remove" | "removing" | null;
  /**
   * Asks before Weavewing's own copy first opens the ledger, or creates one where there is none;
   * `key` names what is shown.
   */
  readonly approval: {
    readonly key: string;
    readonly create: boolean;
    readonly prompt: string;
  } | null;
}

/** `project`: a project or checkout is selected, and this switch covers the whole machine. */
export type BitwingAccess = "write" | "read" | "project";

const LIFECYCLE_FAILURES: Readonly<Record<WingToolLifecycleReason, string>> = {
  "go-missing": "Weavewing could not install Bitwing because Go is not installed there.",
  "go-too-old": "Weavewing could not install Bitwing because it needs Go 1.25 or later there.",
  offline: "Weavewing could not reach the Go module proxy to download Bitwing.",
  provenance:
    "The downloaded Bitwing source did not match the reviewed build, so nothing was installed.",
  "build-failed": "Go could not build Bitwing, so nothing was installed.",
  "not-owned": "Weavewing cannot prove it installed this Bitwing, so it left it as it is.",
  busy: "Another Bitwing change is in progress. Try again when it finishes.",
  "still-on": "Turn Bitwing off before removing the copy Weavewing installed.",
  "not-managed": "This Bitwing was installed outside Weavewing, so Weavewing leaves it alone.",
  "ledger-changed": "The Bitwing ledger or build changed since it was shown. Review it again.",
  "ledger-unknown":
    "Weavewing cannot tell which Bitwing ledger its copy would open, so it will not open one.",
  "ledger-missing": "No Bitwing ledger exists there, and Weavewing's copy never creates one.",
  "ledger-create-failed": "Weavewing's Bitwing could not create the ledger, so nothing changed.",
  "ledger-approval-failed": "Weavewing could not save approval to use this ledger.",
};

/** Plain words for why installing, removing or allowing Bitwing failed, whatever the failure. */
export function bitwingFailureMessage(error: unknown, machine: string): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "EnvironmentAuthorizationError"
  ) {
    return `You don't have permission to change Bitwing on ${machine}.`;
  }
  const reason =
    typeof error === "object" && error !== null && "reason" in error ? error.reason : undefined;
  return typeof reason === "string" && Object.hasOwn(LIFECYCLE_FAILURES, reason)
    ? LIFECYCLE_FAILURES[reason as WingToolLifecycleReason]
    : `Weavewing could not reach ${machine} to change Bitwing. Check the connection and try again.`;
}

/** What this connection may do to Weavewing's own copy on that machine. */
export interface BitwingManage {
  readonly install: boolean;
  readonly remove: boolean;
  /** May allow Weavewing's own copy to open the machine's ledger. */
  readonly approve?: boolean;
}

/** What the Wing tools tab shows for Bitwing on one machine. */
export function bitwingRow(
  view: WingToolsView,
  machine: string,
  access: BitwingAccess,
  manage: BitwingManage = { install: false, remove: false },
): BitwingRow {
  const row = {
    badge: null,
    checked: false,
    switchable: false,
    recheckable: false,
    lifecycle: null,
    approval: null,
  };
  switch (view.kind) {
    case "loading":
      return { ...row, description: `Checking ${machine} for Bitwing…` };
    case "unsupported":
      return { ...row, description: `Update ${machine} to manage wing tools there.` };
    case "denied":
      return {
        ...row,
        description: `This connection lacks permission to read wing tools on ${machine}.`,
      };
    case "unreachable":
      return {
        ...row,
        description: `Could not get Bitwing's status from ${machine}. Reconnect it, then check again.`,
        recheckable: true,
      };
  }
  const { state, version, managed, install } = view.status.bitwing;
  // Installing and removing change the whole machine, like the switch, so a project scope cannot.
  const machineWide = view.installs && access !== "project";
  const canInstall = machineWide && manage.install;
  const canRemove = machineWide && manage.remove;
  const scopeNote =
    access === "project" ? ` This covers all of ${machine}; choose All projects to change it.` : "";
  const failure =
    install?.state === "failed" && install.reason ? ` ${LIFECYCLE_FAILURES[install.reason]}` : "";
  if (state === "missing") {
    const installing = install?.state === "installing";
    // A directory Weavewing cannot prove it made blocks the install until someone clears it.
    const blocked = install?.state === "failed" && install.reason === "not-owned";
    return {
      ...row,
      badge: "Not found",
      recheckable: !installing,
      lifecycle: installing ? "installing" : canInstall && !blocked ? "install" : null,
      description: installing
        ? `Weavewing is building its own copy of Bitwing on ${machine} with that machine's Go.`
        : canInstall && !blocked
          ? `Bitwing is not on ${machine}'s PATH. Weavewing can build its own copy there with that machine's Go, separate from any Bitwing you install yourself. That copy uses the same Bitwing ledger as any other Bitwing there.${failure}`
          : `Bitwing is not on ${machine}'s PATH. Install it there with Bitwing's own installer, then check again.${scopeNote}${failure}`,
    };
  }
  const readOnly =
    access === "write"
      ? ""
      : access === "project"
        ? ` This switch covers all of ${machine}; choose All projects to change it.`
        : ` This connection lacks permission to change it.`;
  const removing = install?.state === "removing";
  const origin =
    managed === "in-use"
      ? "Weavewing installed this copy and can remove it while Bitwing is off."
      : managed === "unused"
        ? "It was installed outside Weavewing. Weavewing's own copy is also there but unused, and can be removed."
        : "It was installed outside Weavewing, so Weavewing never updates or removes it.";
  const removable = managed === "unused" || (managed === "in-use" && state === "off");
  const { ledger } = view.status.bitwing;
  // Weavewing's own copy waits for a person before it first opens the ledger.
  const ledgerNote =
    ledger?.state === "blocked"
      ? " Weavewing cannot tell which Bitwing ledger it would open, so it stays unused."
      : ledger?.state === "missing"
        ? ` No Bitwing ledger exists at ${ledger.location} yet. Weavewing's copy creates one only when you ask, so it stays unused until then.`
        : ledger?.state === "needs-approval"
          ? ` It stays unused until you allow it to open the Bitwing ledger at ${ledger.location}.`
          : "";
  // What a person allows: one named file, nothing else of theirs, and no remote.
  const isolation =
    "Weavewing runs its copy against only that file, never a remote ledger your Bitwing may be set to use, and with a home folder of its own, so your Bitwing settings and other Bitwing files are not read or changed. Any Bitwing you installed yourself is not changed.";
  const approval =
    (ledger?.state === "needs-approval" || ledger?.state === "missing") &&
    ledger.key &&
    ledger.location &&
    manage.approve &&
    machineWide
      ? {
          key: ledger.key,
          create: ledger.state === "missing",
          prompt:
            ledger.state === "missing"
              ? `Weavewing's Bitwing${version ? ` ${version}` : ""} will create a new, empty Bitwing ledger at ${ledger.location} and use it from then on. ${isolation}`
              : `Weavewing's Bitwing${version ? ` ${version}` : ""} will open the existing Bitwing ledger at ${ledger.location}. This build may upgrade that ledger to its own format, and an older Bitwing may not read it afterwards. ${isolation}`,
        }
      : null;
  return {
    badge: version ?? null,
    checked: state === "on",
    switchable: access === "write" && !removing,
    recheckable: !removing,
    lifecycle: removing ? "removing" : removable && canRemove ? "remove" : null,
    approval,
    description:
      state === "on"
        ? `Weavewing asks the Bitwing CLI on ${machine} for the status of tickets linked to threads and groups. ${origin}${ledgerNote}${readOnly}${failure}`
        : `Bitwing is installed on ${machine} and turned off, so Weavewing does not ask it about tickets. Your tickets and links are kept.${managed ? ` ${origin}` : ""}${ledgerNote}${readOnly}${failure}`,
  };
}
