// @effect-diagnostics nodeBuiltinImport:off - The synchronous settings resolver uses Node's synchronous digest.
import * as NodeCrypto from "node:crypto";
import type {
  ProjectId,
  ResolvedMcpServer,
  ServerSettings,
  ThreadToolOverrides,
} from "@weave/contracts";
import { resolveThreadAgentTools } from "@weave/shared/projectSettings";

import { expandEnvironmentReferences } from "./mcpEnvironmentReferences.ts";
import type { McpProviderSessionTools } from "@weave/provider-core/server/mcpSession";

/**
 * A thread's tools from settings whose secrets are already materialized:
 * the project's overrides applied, disabled servers dropped. The fingerprint
 * covers the full config so a rotated secret also counts as a change; it
 * stays on the server and is only ever compared, never sent or logged.
 */
export function resolveAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
  overrides?: ThreadToolOverrides,
  /** Servers the thread keeps on request, from `onRequestMcpServerNames`. */
  onRequest: ReadonlyArray<string> = [],
): McpProviderSessionTools {
  const effective = resolveThreadAgentTools(settings, projectId, overrides);
  const requested = new Set(onRequest);
  const candidates: ResolvedMcpServer[] = Object.entries(effective.mcpServers)
    .filter(([name, server]) => server.enabled && !requested.has(name))
    .map(([name, server]) => ({ name, transport: server.transport }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const { servers } = expandEnvironmentReferences(
    candidates.filter(({ transport }) =>
      (transport.type === "stdio" ? transport.env : transport.headers).every(
        (variable) => variable.valueRedacted !== true || variable.value.length > 0,
      ),
    ),
    (name) => process.env[name],
  );
  // A managed server switched off stays off; on request applies only to one that is on.
  const onRequestMcpServers = onRequest.filter(
    (name) => !Object.hasOwn(effective.mcpServers, name) || effective.mcpServers[name]!.enabled,
  );
  const disabledSkills = [...new Set(effective.disabledSkills)].toSorted();
  const fingerprint =
    servers.length === 0 && disabledSkills.length === 0 && onRequestMcpServers.length === 0
      ? ""
      : NodeCrypto.createHash("sha256")
          .update(JSON.stringify({ servers, disabledSkills, onRequestMcpServers }))
          .digest("hex");
  return {
    servers,
    disabledSkills,
    fingerprint,
    ...(onRequestMcpServers.length === 0 ? {} : { onRequestMcpServers }),
  };
}
