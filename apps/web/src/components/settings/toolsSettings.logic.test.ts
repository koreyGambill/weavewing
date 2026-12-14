import { describe, expect, it } from "vite-plus/test";
import {
  bitwingFailureMessage,
  bitwingRow,
  validateToolsSearch,
  mcpServerDraftFrom,
  mcpServerFromDraft,
  mcpServerForTarget,
  mcpServerTransportForTarget,
  parseMcpServerJson,
} from "./toolsSettings.logic";

describe("MCP server editor", () => {
  it("saves a pasted command with quoted arguments and secret variables", () => {
    const args = ["--dir", "/work/My Projects", 'say "hi"', ""];
    const draft = parseMcpServerJson(
      JSON.stringify({
        mcpServers: {
          Docs: { command: "node", args, env: { API_TOKEN: "new-token" } },
        },
      }),
    );
    expect(draft).not.toBeNull();
    if (draft === null) throw new Error("Expected a server draft");
    expect(mcpServerFromDraft(draft, new Set())).toEqual({
      ok: true,
      name: "docs",
      transport: {
        type: "stdio",
        command: "node",
        args,
        env: [{ name: "API_TOKEN", value: "new-token", sensitive: true }],
      },
    });
    for (const name of ["command", "url", "serverUrl", "httpUrl"]) {
      for (const server of [
        { command: "npx", args: ["my-mcp"] },
        { command: ["npx", "my-mcp"] },
        ...["url", "serverUrl", "httpUrl"].map((key) => ({
          [key]: "https://example.com/mcp",
        })),
      ]) {
        const imported = parseMcpServerJson(JSON.stringify({ [name]: server }));
        expect(imported).not.toBeNull();
        if (!imported) throw new Error("Expected a named server draft");
        const transport =
          "command" in server
            ? { type: "stdio", command: "npx", args: ["my-mcp"], env: [] }
            : { type: "http", url: "https://example.com/mcp", headers: [] };
        expect(mcpServerFromDraft(imported, new Set())).toEqual({
          ok: true,
          name: name.toLowerCase(),
          transport,
        });
        const single = parseMcpServerJson(JSON.stringify(server));
        expect(single).not.toBeNull();
        if (!single) throw new Error("Expected a single server draft");
        expect(mcpServerFromDraft({ ...single, name: "single" }, new Set())).toEqual({
          ok: true,
          name: "single",
          transport,
        });
      }
    }
    for (const invalid of [
      null,
      [],
      { command: 42 },
      { command: {} },
      { command: [] },
      { command: ["npx", 42] },
      { url: false },
      { serverUrl: {} },
      { httpUrl: [] },
    ]) {
      expect(parseMcpServerJson(JSON.stringify({ invalid }))).toBeNull();
      const imported = parseMcpServerJson(
        JSON.stringify({ invalid, valid: { command: "npx", args: ["my-mcp"] } }),
      );
      expect(imported).toMatchObject({ name: "valid", command: "npx", args: "my-mcp" });
    }
    expect(mcpServerFromDraft(draft, new Set(["docs"]))).toMatchObject({
      ok: false,
      field: "name",
    });
    expect(
      mcpServerFromDraft(
        {
          ...draft,
          env: [...draft.env, { ...draft.env[0]!, id: "duplicate", name: " API_TOKEN " }],
        },
        new Set(),
      ),
    ).toMatchObject({
      ok: false,
      field: "variables",
      message: "Duplicate environment variable name: API_TOKEN.",
    });
    for (const transport of [
      {
        type: "stdio" as const,
        command: "node",
        args: [],
        env: [
          { name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true },
          { name: "REGION", value: "east", sensitive: false },
        ],
      },
      {
        type: "http" as const,
        url: "https://example.com/mcp",
        headers: [
          { name: "Authorization", value: "", sensitive: true, valueRedacted: true },
          { name: "X-Region", value: "east", sensitive: false },
        ],
      },
    ]) {
      const draft = mcpServerDraftFrom("docs", { enabled: true, transport });
      const key = draft.type === "stdio" ? "env" : "headers";
      for (const variable of draft[key]) {
        expect(
          mcpServerFromDraft({ ...draft, [key]: [{ ...variable, name: "  " }] }, new Set(), "docs"),
        ).toEqual({
          ok: false,
          field: "variables",
          message: "Enter a variable name or remove the row.",
        });
      }
      const empty = { id: "unused", name: "  ", value: "", sensitive: true, stored: false };
      expect(
        mcpServerFromDraft(
          {
            ...draft,
            [key]: [
              ...draft[key],
              empty,
              { ...empty, id: "plain", sensitive: false, storedName: draft[key][0]!.name },
            ],
            [draft.type === "stdio" ? "headers" : "env"]: [
              { ...empty, value: "inactive-transport-value", stored: true },
            ],
          },
          new Set(),
          "docs",
        ),
      ).toEqual({ ok: true, name: "docs", transport });
    }
  });

  it("preserves an untouched secret and its original identity through an editor rename", () => {
    const server = {
      enabled: true,
      transport: {
        type: "http" as const,
        url: "https://example.com/mcp",
        headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
      },
    };
    const draft = mcpServerDraftFrom("docs", server);
    const unchanged = mcpServerFromDraft(draft, new Set(), "docs");
    expect(unchanged).toEqual({
      ok: true,
      name: "docs",
      transport: server.transport,
    });
    if (!unchanged.ok) throw new Error("Expected an unchanged server");
    expect(
      mcpServerTransportForTarget(unchanged.transport, server.transport, server.transport),
    ).toEqual(server.transport);
    const renamed = {
      ...draft,
      name: "docs-work",
      headers: draft.headers.map((header) => ({ ...header, name: "X-Api-Key" })),
    };
    const moved = mcpServerFromDraft(renamed, new Set(), "docs");
    expect(moved).toEqual({
      ok: true,
      name: "docs-work",
      transport: {
        ...server.transport,
        headers: [
          {
            name: "X-Api-Key",
            value: "",
            sensitive: true,
            valueRedacted: true,
            storedAs: { server: "docs", variable: "Authorization" },
          },
        ],
      },
    });
    if (!moved.ok) throw new Error("Expected a valid secret rename");
    expect(
      mcpServerTransportForTarget(moved.transport, server.transport, server.transport, "docs"),
    ).toEqual(moved.transport);
    expect(
      mcpServerFromDraft(
        {
          ...draft,
          headers: [
            ...draft.headers,
            { ...draft.headers[0]!, id: "duplicate", name: " authorization " },
          ],
        },
        new Set(),
        "docs",
      ),
    ).toMatchObject({
      ok: false,
      field: "variables",
      message: "Duplicate header name: authorization.",
    });
    const replaced = {
      ...renamed,
      headers: renamed.headers.map((header) => ({
        ...header,
        value: "replacement-token",
        stored: false,
      })),
    };
    const result = mcpServerFromDraft(replaced, new Set(), "docs");
    expect(result.ok && result.transport.type === "http" && result.transport.headers).toEqual([
      { name: "X-Api-Key", value: "replacement-token", sensitive: true },
    ]);
    const cleared = mcpServerFromDraft(
      {
        ...draft,
        headers: [
          { id: "replacement", name: "Authorization", value: "", sensitive: true, stored: false },
        ],
      },
      new Set(),
      "docs",
    );
    if (!cleared.ok) throw new Error("Expected a valid empty replacement");
    const emptyTransport = {
      ...server.transport,
      headers: [{ name: "Authorization", value: "", sensitive: true }],
    };
    expect(cleared.transport).toEqual(emptyTransport);
    for (const renamedFrom of [undefined, "docs"]) {
      expect(
        mcpServerTransportForTarget(
          cleared.transport,
          server.transport,
          server.transport,
          renamedFrom,
        ),
      ).toEqual(emptyTransport);
    }
  });
});

it("preserves different destination headers in a URL-only bulk edit", () => {
  const initial = {
    type: "http" as const,
    url: "https://example.com/mcp",
    headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
  };
  const local = {
    ...initial,
    headers: [{ name: "X-Api-Key", value: "", sensitive: true, valueRedacted: true }],
  };
  const edited = { ...initial, url: "https://changed.example/mcp" };
  expect(mcpServerTransportForTarget(edited, initial, initial)).toEqual(edited);
  expect(mcpServerTransportForTarget(edited, initial, local)).toEqual({
    ...local,
    url: edited.url,
  });
  expect(mcpServerTransportForTarget(edited, initial, local, "docs")).toEqual({
    ...local,
    url: edited.url,
    headers: [{ ...local.headers[0], storedAs: { server: "docs", variable: "X-Api-Key" } }],
  });

  for (const enabled of [true, false]) {
    const destination = { enabled, transport: local };
    for (const renamedFrom of [undefined, "docs"]) {
      expect(
        mcpServerForTarget(
          { enabled: !enabled, transport: edited },
          initial,
          destination,
          renamedFrom,
        ).enabled,
      ).toBe(enabled);
    }
  }
  expect(
    mcpServerForTarget({ enabled: false, transport: edited }, undefined, undefined).enabled,
  ).toBe(false);
  expect(
    mcpServerForTarget({ enabled: true, transport: edited }, undefined, undefined).enabled,
  ).toBe(true);

  const imported = parseMcpServerJson(JSON.stringify({ docs: { url: "https://new.example/mcp" } }));
  if (!imported) throw new Error("Expected an added server draft");
  const added = mcpServerFromDraft(imported, new Set());
  if (!added.ok) throw new Error("Expected a valid added server");
  const addedConfig = { enabled: true, transport: added.transport };
  const remainingB = { docs: { enabled: false, transport: initial } };
  const beforeB = structuredClone(remainingB);
  // Retry maps the remaining destination against its latest snapshot.
  for (const previousName of [undefined, "old-docs"]) {
    const source = { enabled: false, transport: local };
    const beforeCollision = previousName ? { [previousName]: source } : {};
    const identity = { name: added.name, ...(previousName ? { previousName } : {}) };
    const initialTransport = previousName ? local : undefined;
    const mapped = mcpServerForTarget(
      addedConfig,
      initialTransport,
      previousName ? source : undefined,
      previousName,
      { ...identity, servers: beforeCollision },
    );
    expect(mapped).toEqual({
      ...addedConfig,
      enabled: previousName ? source.enabled : true,
    });
    const afterCollision = { ...beforeCollision, ...remainingB };
    expect(() =>
      mcpServerForTarget(
        addedConfig,
        initialTransport,
        previousName ? source : afterCollision.docs,
        previousName,
        { ...identity, servers: afterCollision },
      ),
    ).toThrow("A server with this name already exists.");
    expect(afterCollision.docs).toEqual(beforeB.docs);
  }
  expect(remainingB).toEqual(beforeB);
  expect(
    mcpServerForTarget({ enabled: true, transport: edited }, initial, remainingB.docs, undefined, {
      name: "docs",
      previousName: "docs",
      servers: remainingB,
    }),
  ).toEqual({ enabled: false, transport: edited });
  expect(
    mcpServerForTarget(addedConfig, undefined, { enabled: false }, undefined, {
      name: "docs",
      servers: { docs: { enabled: false } },
    }),
  ).toEqual(addedConfig);

  const sameHeader = {
    ...initial,
    headers: [{ name: "Authorization", value: "local-token", sensitive: false }],
  };
  expect(mcpServerTransportForTarget(edited, initial, sameHeader)).toEqual({
    ...sameHeader,
    url: edited.url,
  });

  expect(() =>
    mcpServerTransportForTarget(edited, initial, {
      type: "stdio",
      command: "native-tool",
      args: [],
      env: [{ name: "API_KEY", value: "", sensitive: true, valueRedacted: true }],
    }),
  ).toThrow("each environment");

  const replaced = {
    ...edited,
    headers: [{ name: "Authorization", value: "replacement", sensitive: true }],
  };
  expect(() => mcpServerTransportForTarget(replaced, initial, local)).toThrow("each environment");
  expect(mcpServerTransportForTarget(replaced, initial, initial)).toEqual(replaced);
  expect(mcpServerTransportForTarget({ ...edited, headers: [] }, initial, initial)).toEqual({
    ...edited,
    headers: [],
  });
  const renamed = {
    ...edited,
    headers: [
      {
        ...initial.headers[0]!,
        name: "New-Authorization",
        storedAs: { server: "docs", variable: "Authorization" },
      },
    ],
  };
  expect(mcpServerTransportForTarget(renamed, initial, initial)).toEqual(renamed);
  const mixedInitial = {
    ...initial,
    headers: [
      { name: "Authorization", value: "public-value", sensitive: false },
      { name: "X-Region", value: "east", sensitive: false },
    ],
  };
  const mixedTarget = {
    ...initial,
    headers: [
      { name: "Authorization", value: "", sensitive: true, valueRedacted: true },
      { name: "X-Region", value: "west", sensitive: false },
    ],
  };
  const mixedEdit = {
    ...mixedInitial,
    headers: [mixedInitial.headers[0]!, { ...mixedInitial.headers[1]!, value: "north" }],
  };
  expect(mcpServerTransportForTarget(mixedEdit, mixedInitial, mixedTarget, "docs")).toEqual({
    ...mixedEdit,
    headers: [
      {
        name: "Authorization",
        value: "",
        sensitive: true,
        valueRedacted: true,
        storedAs: { server: "docs", variable: "Authorization" },
      },
      { name: "X-Region", value: "north", sensitive: false },
    ],
  });
  const plainDraft = mcpServerDraftFrom("docs", { enabled: true, transport: mixedInitial });
  const plainRename = mcpServerFromDraft(
    {
      ...plainDraft,
      headers: plainDraft.headers.map((variable, index) =>
        index === 0 ? { ...variable, name: "X-Account" } : variable,
      ),
    },
    new Set(),
    "docs",
  );
  if (!plainRename.ok) throw new Error("Expected a valid plain variable rename");
  expect(
    mcpServerForTarget({ enabled: true, transport: plainRename.transport }, mixedInitial, {
      enabled: false,
      transport: mixedInitial,
    }).transport,
  ).toEqual(plainRename.transport);
  const differentPlainTarget = {
    ...mixedInitial,
    headers: mixedInitial.headers.map((variable, index) =>
      index === 0 ? { ...variable, value: "destination-value" } : variable,
    ),
  };
  expect(() =>
    mcpServerForTarget({ enabled: true, transport: plainRename.transport }, mixedInitial, {
      enabled: false,
      transport: differentPlainTarget,
    }),
  ).toThrow("each environment");
  expect(() =>
    mcpServerForTarget({ enabled: true, transport: plainRename.transport }, mixedInitial, {
      enabled: false,
      transport: mixedTarget,
    }),
  ).toThrow("each environment");

  const blankInitial = {
    ...initial,
    headers: [{ name: "Authorization", value: "", sensitive: true }],
  };
  const blankDraft = mcpServerDraftFrom("docs", { enabled: true, transport: blankInitial });
  const blankRename = mcpServerFromDraft(
    {
      ...blankDraft,
      headers: blankDraft.headers.map((variable) => ({ ...variable, name: "X-Auth" })),
    },
    new Set(),
    "docs",
  );
  if (!blankRename.ok) throw new Error("Expected a valid empty variable rename");
  for (const renamedFrom of [undefined, "docs"]) {
    expect(
      mcpServerTransportForTarget(blankRename.transport, blankInitial, blankInitial, renamedFrom),
    ).toEqual(blankRename.transport);
    expect(() =>
      mcpServerTransportForTarget(blankRename.transport, blankInitial, initial, renamedFrom),
    ).toThrow("each environment");
  }
});

describe("Wing tools", () => {
  it("opens the Wing tools tab from a link", () => {
    expect(validateToolsSearch({ tab: "wing" })).toEqual({ tab: "wing" });
    expect(validateToolsSearch({ tab: "other" })).toEqual({});
  });

  it("explains every state that leaves the Bitwing switch unusable", () => {
    const rows = (["loading", "unsupported", "denied", "unreachable"] as const).map((kind) =>
      bitwingRow({ kind }, "laptop", "write"),
    );
    expect(rows.map((row) => [row.switchable, row.checked])).toEqual([
      [false, false],
      [false, false],
      [false, false],
      [false, false],
    ]);
    expect(new Set(rows.map((row) => row.description)).size).toBe(4);
    expect(rows.map((row) => row.recheckable)).toEqual([false, false, false, true]);
    const missing = bitwingRow(
      { kind: "ready", installs: false, status: { bitwing: { state: "missing" } } },
      "laptop",
      "write",
    );
    expect(missing).toMatchObject({ badge: "Not found", switchable: false, recheckable: true });
  });

  it("lets only a connection with settings access switch a detected Bitwing", () => {
    const on = {
      kind: "ready",
      installs: false,
      status: { bitwing: { state: "on", version: "v1" } },
    } as const;
    expect(bitwingRow(on, "laptop", "write")).toMatchObject({
      badge: "v1",
      checked: true,
      switchable: true,
    });
    const readOnly = bitwingRow(on, "laptop", "read");
    expect(readOnly).toMatchObject({ checked: true, switchable: false });
    expect(readOnly.description).toContain("lacks permission to change it");
    expect(
      bitwingRow(
        { kind: "ready", installs: false, status: { bitwing: { state: "off" } } },
        "laptop",
        "write",
      ),
    ).toMatchObject({ checked: false, switchable: true });
    const project = bitwingRow(on, "laptop", "project");
    expect(project).toMatchObject({ switchable: false, recheckable: true });
    expect(project.description).toContain("choose All projects");
  });

  const both = { install: true, remove: true };
  const neither = { install: false, remove: false };

  it("offers Weavewing's own install only to a connection that may manage the whole machine", () => {
    const missing = {
      kind: "ready",
      installs: true,
      status: { bitwing: { state: "missing", install: { state: "available" } } },
    } as const;
    expect(bitwingRow(missing, "laptop", "write", both).lifecycle).toBe("install");
    expect(bitwingRow(missing, "laptop", "write", neither).lifecycle).toBeNull();
    expect(
      bitwingRow({ ...missing, installs: false }, "laptop", "write", both).lifecycle,
    ).toBeNull();
    const project = bitwingRow(missing, "laptop", "project", both);
    expect(project.lifecycle).toBeNull();
    expect(project.description).toContain("choose All projects");
    const failed = (reason: "go-missing" | "not-owned") =>
      bitwingRow(
        {
          ...missing,
          status: { bitwing: { state: "missing", install: { state: "failed", reason } } },
        },
        "laptop",
        "write",
        both,
      );
    expect(failed("go-missing")).toMatchObject({ lifecycle: "install" });
    expect(failed("go-missing").description).toContain("Go is not installed");
    // A directory Weavewing cannot prove it made blocks the install rather than inviting a retry.
    expect(failed("not-owned")).toMatchObject({ lifecycle: null });
    expect(failed("not-owned").description).toContain("cannot prove it installed");
    expect(bitwingRow(missing, "laptop", "write", both).description).toContain(
      "same Bitwing ledger",
    );
    expect(
      bitwingRow(
        { ...missing, status: { bitwing: { state: "missing", install: { state: "installing" } } } },
        "laptop",
        "write",
        both,
      ),
    ).toMatchObject({ lifecycle: "installing", recheckable: false });
  });

  it("offers removal of Weavewing's copy while unused, or in use and off", () => {
    const view = (state: "on" | "off", managed?: "in-use" | "unused") =>
      ({
        kind: "ready",
        installs: true,
        status: { bitwing: { state, ...(managed ? { managed } : {}) } },
      }) as const;
    expect(bitwingRow(view("off", "in-use"), "laptop", "write", both).lifecycle).toBe("remove");
    expect(bitwingRow(view("on", "in-use"), "laptop", "write", both).lifecycle).toBeNull();
    expect(bitwingRow(view("on", "unused"), "laptop", "write", both).lifecycle).toBe("remove");
    expect(bitwingRow(view("off"), "laptop", "write", both).lifecycle).toBeNull();
    expect(
      bitwingRow(view("off", "in-use"), "laptop", "write", { install: true, remove: false })
        .lifecycle,
    ).toBeNull();
    expect(bitwingRow(view("off", "in-use"), "laptop", "project", both).lifecycle).toBeNull();
    expect(bitwingRow(view("on"), "laptop", "write", both).description).toContain(
      "never updates or removes it",
    );
  });

  it("asks before Weavewing's copy first opens a ledger, and says what could change", () => {
    const view = (exists: boolean) =>
      ({
        kind: "ready",
        installs: true,
        status: {
          bitwing: {
            state: "on",
            version: "v2",
            managed: "in-use",
            ledger: {
              state: "needs-approval",
              location: "~/.bitwing/bitwing.db",
              exists,
              key: "k1",
            },
          },
        },
      }) as const;
    const allowed = { install: true, remove: true, approve: true };
    const existing = bitwingRow(view(true), "laptop", "write", allowed);
    expect(existing.approval?.key).toBe("k1");
    expect(existing.approval?.prompt).toContain("existing Bitwing ledger at ~/.bitwing/bitwing.db");
    expect(existing.approval?.prompt).toContain("may upgrade");
    expect(existing.description).toContain("stays unused until you allow it");
    expect(existing.approval?.prompt).toContain("never a remote ledger");
    expect(existing.approval?.prompt).toContain("a home folder of its own");
    expect(existing.approval?.create).toBe(false);
    const missing = bitwingRow(
      {
        kind: "ready",
        installs: true,
        status: {
          bitwing: {
            state: "on",
            managed: "in-use",
            ledger: {
              state: "missing",
              location: "~/.bitwing/bitwing.db",
              exists: false,
              key: "k2",
            },
          },
        },
      },
      "laptop",
      "write",
      allowed,
    );
    // A new machine can still get started, but only by a deliberate request.
    expect(missing.approval).toMatchObject({ key: "k2", create: true });
    expect(missing.approval?.prompt).toContain("create a new, empty Bitwing ledger");
    expect(missing.description).toContain("creates one only when you ask");
    expect(bitwingRow(view(true), "laptop", "write", both).approval).toBeNull();
    expect(bitwingRow(view(true), "laptop", "project", allowed).approval).toBeNull();
    const blocked = bitwingRow(
      {
        kind: "ready",
        installs: true,
        status: { bitwing: { state: "on", managed: "in-use", ledger: { state: "blocked" } } },
      },
      "laptop",
      "write",
      allowed,
    );
    expect(blocked.approval).toBeNull();
    expect(blocked.description).toContain("cannot tell which Bitwing ledger");
  });

  it("explains a failed change in plain words, typed or not", () => {
    expect(bitwingFailureMessage({ reason: "ledger-approval-failed" }, "laptop")).toContain(
      "save approval",
    );
    expect(bitwingFailureMessage({ _tag: "EnvironmentAuthorizationError" }, "laptop")).toContain(
      "permission",
    );
    expect(bitwingFailureMessage({ reason: "ledger-changed" }, "laptop")).toContain(
      "changed since it was shown",
    );
    expect(bitwingFailureMessage(new Error("socket closed"), "laptop")).toContain(
      "could not reach laptop",
    );
  });
});
