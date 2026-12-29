import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerSettings from "../serverSettings.ts";
import * as McpServerSignIn from "./McpServerSignIn.ts";
import * as McpServerTest from "./McpServerTest.ts";

/** A stdio MCP server in one line of Node: two tools over two pages. */
const SERVER_SCRIPT = `
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
console.log("starting up");
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") reply(message.id, { protocolVersion: "2025-06-18", serverInfo: { name: process.env.GREETING, version: "1.2.3" } });
  if (message.method === "tools/list")
    reply(message.id, message.params.cursor ? { tools: [{ name: "alpha" }] } : { tools: [{ name: "beta", description: "Second\\n  tool." }], nextCursor: "2" });
});
`;

const layer = (replies: Array<{ status: number; body?: string; type?: string }>) =>
  McpServerTest.layer.pipe(
    Layer.provide(
      ServerSettings.layerTest({
        mcpServers: {
          local: {
            enabled: false,
            transport: {
              type: "stdio",
              command: process.execPath,
              args: ["-e", SERVER_SCRIPT],
              env: [{ name: "GREETING", value: "local-server", sensitive: false }],
            },
          },
          broken: {
            enabled: true,
            transport: {
              type: "stdio",
              command: process.execPath,
              args: ["-e", "process.exit(3)"],
            },
          },
          remote: {
            enabled: true,
            transport: { type: "http", url: "https://mcp.example.com/mcp" },
          },
        },
      }),
    ),
    Layer.provide(
      Layer.mock(McpServerSignIn.McpServerSignIn)({ route: (tools) => Effect.succeed(tools) }),
    ),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => {
            const reply = replies.shift() ?? { status: 500 };
            return HttpClientResponse.fromWeb(
              request,
              new Response(reply.body ?? null, {
                status: reply.status,
                headers: { "content-type": reply.type ?? "application/json" },
              }),
            );
          }),
        ),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );

const run = (name: string, replies: Parameters<typeof layer>[0] = []) =>
  Effect.gen(function* () {
    const service = yield* McpServerTest.McpServerTest;
    return yield* service.test({ name });
  }).pipe(Effect.provide(layer(replies)));

describe("McpServerTest", () => {
  it.live("starts a command server, even one switched off, and counts its tools", () =>
    Effect.gen(function* () {
      expect(yield* run("local")).toMatchObject({
        toolCount: 2,
        tools: [{ name: "alpha" }, { name: "beta", description: "Second tool." }],
        serverName: "local-server",
        serverVersion: "1.2.3",
        protocolVersion: "2025-06-18",
        signedIn: false,
      });
    }),
  );

  it.live("says when the command stops before answering", () =>
    Effect.gen(function* () {
      const error = yield* run("broken").pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "exited", code: 3 });
    }),
  );

  it.effect("reads a URL server's plain and streamed answers, and its refusals", () =>
    Effect.gen(function* () {
      const listed = yield* run("remote", [
        { status: 200, body: '{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"remote"}}}' },
        { status: 202 },
        {
          status: 200,
          type: "text/event-stream",
          body: 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"one"},{"name":"two"},{"name":"three"}]}}\n\n',
        },
      ]);
      expect(listed).toMatchObject({ toolCount: 3, serverName: "remote" });
      expect(yield* run("remote", [{ status: 401 }]).pipe(Effect.flip)).toMatchObject({
        reason: "unauthorized",
      });
      expect(yield* run("missing").pipe(Effect.flip)).toMatchObject({ reason: "serverNotFound" });
    }),
  );
});
