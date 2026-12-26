// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import { emptyCodexHome, runCodexTurn } from "./codex-cli.ts";

it("gives a run a home with nothing but a link to the login", () => {
  const login = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "codex-login-"));
  for (const name of ["auth.json", "AGENTS.md", "config.toml"])
    NodeFS.writeFileSync(NodePath.join(login, name), name);
  const { home, remove } = emptyCodexHome(login);
  assert.deepEqual(NodeFS.readdirSync(home), ["auth.json"]);
  assert.isTrue(NodeFS.lstatSync(NodePath.join(home, "auth.json")).isSymbolicLink());
  remove();
  assert.isFalse(NodeFS.existsSync(home));
  assert.isTrue(NodeFS.existsSync(NodePath.join(login, "auth.json")));
  NodeFS.rmSync(login, { recursive: true });
});

it("ends a run whose server never answers", async () => {
  const run = runCodexTurn({
    cwd: NodeOS.tmpdir(),
    model: "test",
    effort: "medium",
    mcpServers: {},
    additionalContext: {},
    history: [],
    input: "Go on.",
    stop: new AbortController().signal,
    timeoutMs: 200,
    command: [process.execPath, "-e", "process.stdin.resume()"],
  });
  assert.equal(
    await run.then(
      () => "answered",
      (error: Error) => error.message,
    ),
    "timed out",
  );
});
