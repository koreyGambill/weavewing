import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const TOOL_SEARCH = "tool_search";

/** What a deferring client lists before it searches. Pi's extension declares the same three. */
const DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  TOOL_SEARCH,
]);

const MAX_RESULTS = 10;
// Sessions that ended are never reported here, so keep only the newest.
const MAX_SESSIONS = 256;
// Keep direct + accumulated searched tool schemas well under Antigravity's ~52 KB total budget,
// leaving headroom for wire-level annotations/outputSchema metadata and user skills.
export const MAX_LISTED_BYTES = 32_000;
const DEFAULT_TOOL_BYTES = 1_500;

export interface ListedTool {
  readonly name: string;
  readonly description: string;
}

export interface CatalogTool extends ListedTool {
  /** Serialized UTF-8 size of the tool's MCP `tools/list` entry. */
  readonly schemaBytes?: number;
}

export class McpToolExposure extends Context.Service<
  McpToolExposure,
  {
    /** Finds tools for the query and lists them to the session from now on. */
    readonly search: (
      providerSessionId: string,
      query: string,
      /** Tools the session's capabilities hide, left out of the results. */
      hidden?: ReadonlySet<string>,
    ) => Effect.Effect<ReadonlyArray<ListedTool>>;
    readonly isListed: (providerSessionId: string, tool: string) => boolean;
  }
>()("t3/mcp/McpToolExposure") {}

const score = (tool: ListedTool, terms: ReadonlyArray<string>) => {
  const name = tool.name.toLowerCase();
  const description = tool.description.toLowerCase();
  let total = 0;
  for (const term of terms) {
    if (term === name) total += 100;
    else if (name.includes(term)) total += 3;
    else if (description.includes(term)) total += 1;
  }
  return total;
};

const toolBytes = (tool: CatalogTool) => tool.schemaBytes ?? DEFAULT_TOOL_BYTES;

export const make = (
  tools: () => ReadonlyArray<CatalogTool>,
  announceListChanged: () => Effect.Effect<void>,
) => {
  // Per-session LRU map of loaded optional tool name -> schema byte size.
  const loaded = new Map<string, Map<string, number>>();
  const load = (
    providerSessionId: string,
    catalog: ReadonlyArray<CatalogTool>,
    found: ReadonlyArray<CatalogTool>,
  ) => {
    const listed = loaded.get(providerSessionId) ?? new Map<string, number>();
    loaded.delete(providerSessionId);
    loaded.set(providerSessionId, listed);

    // Insert lowest-ranked matches first so top-ranked matches are newest in LRU order.
    for (let index = found.length - 1; index >= 0; index -= 1) {
      const tool = found[index];
      if (!tool || DIRECT_TOOLS.has(tool.name)) continue;
      listed.delete(tool.name);
      listed.set(tool.name, toolBytes(tool));
    }

    const directBytes = catalog.reduce(
      (total, tool) => (DIRECT_TOOLS.has(tool.name) ? total + toolBytes(tool) : total),
      0,
    );
    const optionalBudget = Math.max(0, MAX_LISTED_BYTES - directBytes);
    let optionalBytes = 0;
    for (const bytes of listed.values()) optionalBytes += bytes;

    for (const [oldestName, oldestBytes] of listed) {
      if (optionalBytes <= optionalBudget || listed.size <= 1) break;
      listed.delete(oldestName);
      optionalBytes -= oldestBytes;
    }

    for (const oldest of loaded.keys()) {
      if (loaded.size <= MAX_SESSIONS) break;
      loaded.delete(oldest);
    }
  };
  return McpToolExposure.of({
    search: Effect.fn("McpToolExposure.search")(function* (
      providerSessionId,
      query,
      hidden: ReadonlySet<string> = new Set(),
    ) {
      const terms = query
        .toLowerCase()
        .split(/[^a-z0-9_]+/u)
        .filter(Boolean);
      const catalog = tools();
      const found = catalog
        .filter((tool) => tool.name !== TOOL_SEARCH && !hidden.has(tool.name))
        .map((tool) => ({ tool, score: score(tool, terms) }))
        .filter((match) => match.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_RESULTS)
        .map((match) => match.tool);
      if (found.length > 0) {
        load(providerSessionId, catalog, found);
        yield* announceListChanged();
      }
      return found.map(({ name, description }) => ({ name, description }));
    }),
    isListed: (providerSessionId, tool) =>
      DIRECT_TOOLS.has(tool) || loaded.get(providerSessionId)?.has(tool) === true,
  });
};
