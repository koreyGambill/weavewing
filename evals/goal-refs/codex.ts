// Asks a Codex model on the local `codex` login. Eval-only Node plumbing.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class CodexRunError extends Schema.TaggedError<CodexRunError>()("CodexRunError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const run = async (input: {
  readonly model: string;
  readonly system: string;
  readonly prompt: string;
  readonly schema: object;
}) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "goal-refs-"));
  try {
    const schema = NodePath.join(root, "schema.json");
    const answer = NodePath.join(root, "answer.json");
    NodeFS.writeFileSync(schema, JSON.stringify(input.schema));
    const child = NodeChildProcess.spawn(
      "codex",
      [
        "exec",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--model",
        input.model,
        "--config",
        `developer_instructions=${JSON.stringify(input.system)}`,
        "--output-schema",
        schema,
        "--output-last-message",
        answer,
        "--cd",
        root,
        "-",
      ],
      { stdio: ["pipe", "ignore", "pipe"], timeout: 5 * 60_000 },
    );
    let err = "";
    child.stderr.on("data", (chunk) => (err = (err + chunk).slice(-500)));
    child.stdin.end(input.prompt);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0) throw new Error(`codex exited with ${code}: ${err}`);
    return NodeFS.readFileSync(answer, "utf8");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
};

/** The last message of one read-only turn, without this machine's config but with its `AGENTS.md`, held to `schema`. */
export const codexStructured = (input: Parameters<typeof run>[0]) =>
  Effect.tryPromise({
    try: () => run(input),
    catch: (error) => new CodexRunError({ detail: String(error) }),
  });
