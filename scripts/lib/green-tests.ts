// @effect-diagnostics nodeBuiltinImport:off - a Vitest reporter and check:changed share these synchronous reads.
// Remembers which test files passed, by the content of everything they read, so another checkout with
// the same content need not run them again. Only lib/green-tests-reporter.ts records a pass.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

/** A file's content, the names in a folder, or the names in a folder and all below it. */
export type InputKind = "file" | "list" | "tree";

interface GreenTest {
  readonly test: string;
  /** Milliseconds since 1970. */
  readonly passedAt: number;
  readonly inputs: Readonly<Record<string, readonly [kind: InputKind, content: string]>>;
}

/**
 * Set by the pipelines that run tests: the folder of remembered passes, and a digest of the environment
 * they started with, since the Vite configs add variables of their own. Without both, nothing is
 * recorded or taken over.
 */
export const GREEN_TESTS_DIR = "CHECK_CHANGED_GREEN_TESTS";
export const GREEN_TESTS_ENV = "CHECK_CHANGED_GREEN_TESTS_ENV";
const PASSES_PER_TEST = 8;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const digest = (data: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex").slice(0, 32);

const names = (directory: string, recursive: boolean): Array<string> =>
  NodeFS.readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) =>
      entry.name === "node_modules"
        ? []
        : [
            entry.name,
            ...(recursive && entry.isDirectory()
              ? names(NodePath.join(directory, entry.name), true).map(
                  (name) => `${entry.name}/${name}`,
                )
              : []),
          ],
    )
    .toSorted();

/** Describes an input's present content, reading each at most once. */
export const contentReader = (root: string) => {
  const seen = new Map<string, string>();
  return (path: string, kind: InputKind) => {
    const key = `${kind}\0${path}`;
    let content = seen.get(key);
    if (content === undefined) {
      const absolute = NodePath.join(root, path);
      const stat = NodeFS.statSync(absolute, { throwIfNoEntry: false });
      if (stat === undefined) content = "missing";
      else if (stat.isFile()) content = digest(NodeFS.readFileSync(absolute));
      else if (!stat.isDirectory()) content = "other";
      else
        content = kind === "file" ? "folder" : digest(names(absolute, kind === "tree").join("\0"));
      seen.set(key, content);
    }
    return content;
  };
};

/** What every test depends on besides its inputs. */
const surroundings = (root: string, environment: string) => {
  const read = contentReader(root);
  return digest(
    JSON.stringify([
      process.version,
      ...["test-inputs.ts", "green-tests.ts", "green-tests-reporter.ts"].map((file) =>
        read(`scripts/lib/${file}`, "file"),
      ),
      // What is installed, which stands for every file in node_modules.
      read("node_modules/.pnpm/lock.yaml", "file"),
      environment,
    ]),
  );
};

const folderOf = (store: string, root: string, test: string, environment: string) =>
  NodePath.join(store, digest(`${surroundings(root, environment)}\0${test}`));

const readPasses = (folder: string) => {
  let files: Array<string>;
  try {
    files = NodeFS.readdirSync(folder).filter((file) => file.endsWith(".json.gz"));
  } catch {
    return [];
  }
  return files
    .flatMap((file) => {
      const path = NodePath.join(folder, file);
      try {
        const pass: GreenTest = JSON.parse(
          NodeZlib.gunzipSync(NodeFS.readFileSync(path)).toString(),
        );
        return [{ path, pass }];
      } catch {
        // Damaged, or removed by another run.
        return [];
      }
    })
    .toSorted((a, b) => b.pass.passedAt - a.pass.passedAt);
};

/** The tests that already passed with exactly the content they would read now, and when. */
export const greenTests = (input: {
  readonly store: string;
  readonly root: string;
  readonly tests: Iterable<string>;
  readonly environment: string;
  readonly now: number;
}) => {
  const { store, root, environment, now } = input;
  const content = contentReader(root);
  const green = new Map<string, number>();
  for (const test of input.tests) {
    const match = readPasses(folderOf(store, root, test, environment)).find(
      ({ pass }) =>
        pass.test === test &&
        now - pass.passedAt < MAX_AGE_MS &&
        pass.inputs[test] !== undefined &&
        Object.entries(pass.inputs).every(([path, [kind, was]]) => content(path, kind) === was),
    );
    if (match) green.set(test, match.pass.passedAt);
  }
  return green;
};

/** Records a pass. Refuses one whose inputs changed after `startedAt`, since the test read the old ones. */
export const recordGreenTest = (input: {
  readonly store: string;
  readonly root: string;
  readonly test: string;
  readonly inputs: ReadonlyMap<string, InputKind>;
  readonly environment: string;
  readonly startedAt: number;
  readonly now: number;
  readonly content?: ReturnType<typeof contentReader>;
}) => {
  const { store, root, test, inputs, environment, now, content = contentReader(root) } = input;
  const recorded: Record<string, readonly [InputKind, string]> = {};
  for (const [path, kind] of [...inputs].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    const stat = NodeFS.statSync(NodePath.join(root, path), { throwIfNoEntry: false });
    if (stat && (kind !== "file" || stat.isFile()) && stat.ctimeMs >= input.startedAt) return false;
    recorded[path] = [kind, content(path, kind)];
  }
  if (recorded[test] === undefined) return false;
  const pass: GreenTest = { test, passedAt: now, inputs: recorded };
  const folder = folderOf(store, root, test, environment);
  NodeFS.mkdirSync(folder, { recursive: true });
  const path = NodePath.join(folder, `${digest(JSON.stringify(recorded))}.json.gz`);
  // Write then rename, so another run never reads half a pass.
  const temp = `${path}.${process.pid}`;
  NodeFS.writeFileSync(temp, NodeZlib.gzipSync(JSON.stringify(pass)));
  NodeFS.renameSync(temp, path);
  for (const old of readPasses(folder).slice(PASSES_PER_TEST))
    NodeFS.rmSync(old.path, { force: true });
  return true;
};
