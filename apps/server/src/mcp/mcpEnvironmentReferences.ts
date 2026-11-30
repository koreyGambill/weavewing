import type { McpServerVariable, ResolvedMcpServer } from "@t3tools/contracts";

// `${NAME}` and `${NAME:-default}` as in Claude Code's .mcp.json, and `${env:NAME}` as in Cursor's.
const REFERENCE = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

export function namesEnvironmentVariables(value: string): boolean {
  const references = [...value.matchAll(REFERENCE)];
  return (
    references.length > 0 &&
    references.every((match) => !match[2]) &&
    /^(?:(?:Bearer|Basic|Token) )?$/i.test(value.replace(REFERENCE, ""))
  );
}

/**
 * The servers with each reference replaced by its variable's value. A server naming a variable
 * that isn't set, with no default, is left out: it would start without its credential.
 */
export function expandEnvironmentReferences(
  servers: ReadonlyArray<ResolvedMcpServer>,
  lookup: (name: string) => string | undefined,
): { readonly servers: ReadonlyArray<ResolvedMcpServer>; readonly missing: ReadonlyArray<string> } {
  const missing: string[] = [];
  const expanded = servers.flatMap((server): ReadonlyArray<ResolvedMcpServer> => {
    const unset = new Set<string>();
    const expand = (value: string) =>
      value.replace(REFERENCE, (_match, name: string, fallback: string | undefined) => {
        const variable = lookup(name);
        // As in a shell, a default also stands in for an empty variable.
        if (fallback !== undefined)
          return variable === undefined || variable === "" ? fallback : variable;
        if (variable === undefined) unset.add(name);
        return variable ?? "";
      });
    const variables = (list: ReadonlyArray<McpServerVariable>) =>
      list.map((variable) => ({
        ...variable,
        value: variable.sensitive ? variable.value : expand(variable.value),
      }));
    const transport =
      server.transport.type === "stdio"
        ? {
            ...server.transport,
            env: variables(server.transport.env),
          }
        : {
            ...server.transport,
            headers: variables(server.transport.headers),
          };
    if (unset.size > 0) {
      missing.push(...[...unset].map((name) => `${server.name} ${name}`));
      return [];
    }
    return [{ ...server, transport }];
  });
  return { servers: expanded, missing };
}
