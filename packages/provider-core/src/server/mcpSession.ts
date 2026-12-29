import type {
  EnvironmentId,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
} from "@weave/contracts";

/**
 * The user's tools for one thread, resolved from Settings → Tools when the
 * session is prepared. Adapters add the servers next to `weave` and hide
 * the skills where their provider can.
 */
export interface McpProviderSessionTools {
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /**
   * MCP servers and claude.ai connectors left out of the session until the agent asks for one
   * by name, sorted; absent when there are none. Only Claude threads have any.
   */
  readonly onRequestMcpServers?: ReadonlyArray<string>;
  /**
   * Changes whenever `servers`, `disabledSkills` or `onRequestMcpServers` do, without exposing
   * a secret. Adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};
import type * as Effect from "effect/Effect";
import type { PromptSections } from "./orchestrationInstructions.ts";

/**
 * Sent by MCP clients that cannot defer tools themselves. The Weave MCP server then
 * lists only a core set plus `tool_search`, which lists the rest on demand.
 */
export const MCP_TOOL_EXPOSURE_HEADER = "weave-tool-exposure";

export interface McpProviderSessionConfig {
  /** Fixed while the session is open; absent means Weavewing's suggestions. */
  readonly promptSections?: PromptSections;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  /** Set when the thread may look but not touch: its workspace, and what else it may read. */
  readonly looksOnly?: {
    readonly cwd: string | null;
    readonly readablePaths: ReadonlyArray<string>;
  };
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** Servers and skill switches from Settings → Tools; absent means none. */
  readonly tools?: McpProviderSessionTools;
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
