import assert from "node:assert/strict";
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { test } from "node:test";

import { appendReport, confirmNight, landingsSince, lastNight, likelyCommit, listFlaky, markdownCell, type Night, postToFeed, readTested, redOnMain, wakeThread } from "./confirm.ts";

test("the failure report is appended only at an absolute path that is not a symlink", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "confirm-report-"));
  try {
    const file = Path.join(dir, "reports/known.md");
    appendReport(file, "one\n");
    appendReport(file, "two\n");
    assert.equal(FS.readFileSync(file, "utf8"), "one\ntwo\n");
    assert.throws(() => appendReport("relative.md", "x"), /must be absolute/);
    const target = Path.join(dir, "target.md");
    FS.writeFileSync(target, "kept\n");
    FS.symlinkSync(target, Path.join(dir, "link.md"));
    assert.throws(() => appendReport(Path.join(dir, "link.md"), "x"));
    assert.equal(FS.readFileSync(target, "utf8"), "kept\n");
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("table cells escape pipes, backticks and line breaks", () => {
  assert.equal(markdownCell("a|b`c\\d\ne"), "a\\|b\\`c\\\\d e");
});

type Suites = Record<string, string>;
const PASSED: Suites = { web: "passed", server: "passed", packages: "passed" };
const WEB_FAILED: Suites = { ...PASSED, web: "failed" };

/** A night whose suite runs take their outcome from `runs`, one entry per try. */
function nights(dir: string) {
  const report = Path.join(dir, "known.md");
  const posts: Array<{ title: string; body: string }> = [];
  const woken: string[] = [];
  const warnings: string[] = [];
  const pauses: number[] = [];
  let count = 0;
  const run = async (
    commit: string,
    runs: ReadonlyArray<Error | { results: Suites; files?: readonly string[] }>,
    options: Partial<Night> & { passed?: boolean } = {},
  ) => {
    const { passed = false, ...overrides } = options;
    const tries = [...runs];
    const id = `run-${++count}`;
    await confirmNight({
      branch: "origin/main",
      runId: id,
      report,
      logs: Path.join(dir, id),
      head: async () => ({ commit: commit.repeat(40), passed }),
      runSuites: async (logs) => {
        const next = tries.shift();
        if (!next) throw new Error("no suite run expected");
        if (next instanceof Error) throw next;
        FS.mkdirSync(logs);
        FS.writeFileSync(Path.join(logs, "results.json"), JSON.stringify({ commit: commit.repeat(40), results: next.results }));
        FS.writeFileSync(Path.join(logs, "test-web.log"), (next.files ?? []).map((file) => ` FAIL  ${file} > case\n`).join(""));
        if (Object.values(next.results).some((result) => result !== "passed")) throw new Error("Suites failed");
      },
      landings: (since) => [`landed after ${since}`],
      post: (title, body) => void posts.push({ title, body }),
      wake: (text) => void woken.push(text),
      likely: (since, until, row) => `${since}..${until} near ${row}`,
      pause: async () => void pauses.push(1),
      cancelled: () => false,
      info: () => {},
      warn: (text) => void warnings.push(text),
      ...overrides,
    });
    assert.deepEqual(tries, [], "every planned suite run happened");
  };
  return { report, posts, woken, warnings, pauses, run };
}

async function withNights(body: (night: ReturnType<typeof nights>) => Promise<void>) {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "confirm-night-"));
  try {
    await body(nights(dir));
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
}

test("only files that did not fail the night before are posted, with the landings since", () =>
  withNights(async ({ report, posts, run }) => {
    // The report's older rows have no Feed column.
    FS.writeFileSync(
      report,
      "## 2026-01-01T00:00:00.000Z: daily confirmation of origin/main aaaaaaaaaa\n\n| Log | File |\n| --- | --- |\n| test-web | src/old.test.ts |\n",
    );
    await assert.rejects(run("b", [{ results: WEB_FAILED, files: ["src/old.test.ts", "src/new.test.ts"] }]), /not confirmed: web failed, with 2 failing files, 1 of them new/);
    assert.equal(posts.length, 1);
    assert.match(posts[0]!.title, /1 test file started failing/);
    assert.match(posts[0]!.body, /test-web: src\/new\.test\.ts/);
    assert.match(posts[0]!.body, /landed after aaaaaaaaaa/);
    assert.doesNotMatch(posts[0]!.body, /old\.test/);
    await assert.rejects(run("c", [{ results: WEB_FAILED, files: ["src/old.test.ts", "src/new.test.ts"] }]), /0 of them new/);
    assert.equal(posts.length, 1, "known failures cause no post");
    await run("d", [{ results: PASSED }]);
    await assert.rejects(run("e", [{ results: WEB_FAILED, files: ["src/old.test.ts"] }]), /1 of them new/);
    assert.equal(posts.length, 2, "a file that passed in between is new again");
  }));

test("a commit counts as confirmed only when its last full run passed", () =>
  withNights(async ({ report, run }) => {
    await assert.rejects(run("a", [{ results: WEB_FAILED, files: ["src/a.test.ts"] }]), /not confirmed/);
    await assert.rejects(run("a", [{ results: WEB_FAILED, files: ["src/a.test.ts"] }]), /not confirmed/);
    await run("a", [], { passed: true });
    assert.deepEqual(lastNight(report), { commit: "aaaaaaaaaa", known: new Set() });
  }));

test("a run that stops on an error is tried once more, and says so when both stop", () =>
  withNights(async ({ report, warnings, pauses, run }) => {
    await run("a", [new Error("Could not resolve host"), { results: PASSED }]);
    assert.equal(pauses.length, 1);
    assert.match(warnings[0]!, /not confirmed; trying once more later: Could not resolve host/);
    const before = FS.readFileSync(report, "utf8");
    const crashed = { results: { ...WEB_FAILED, server: "not-run" }, files: ["src/a.test.ts"] };
    await assert.rejects(run("b", [crashed, new Error("no host")]), /both tries stopped on an error. The last: no host/);
    assert.equal(FS.readFileSync(report, "utf8"), before, "a stopped run records no finding");
    await assert.rejects(run("c", [new Error("cancelled")], { cancelled: () => true }), /^Error: cancelled$/);
    assert.equal(pauses.length, 2, "a cancelled run is not tried again");
    await assert.rejects(run("d", [{ results: WEB_FAILED, files: ["src/a.test.ts"] }]), /not confirmed: web failed/);
    assert.equal(pauses.length, 2, "failing tests are not an error to try again");
  }));

test("files whose post did not go out are posted the next night", () =>
  withNights(async ({ posts, run }) => {
    const failing = [{ results: WEB_FAILED, files: ["src/a.test.ts"] }];
    const post = () => {
      throw new Error("no running server");
    };
    await assert.rejects(run("a", failing, { post }), /Feed post failed, .*no running server/);
    await assert.rejects(run("b", failing), /1 of them new/);
    assert.equal(posts.length, 1);
  }));

test("a post carries the title and body as separate arguments, and a refused one throws", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "confirm-post-"));
  try {
    const command = Path.join(dir, "weavewing");
    FS.writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\n`, { mode: 0o755 });
    postToFeed("a title", "two\nlines", command);
    assert.equal(
      FS.readFileSync(Path.join(dir, "args"), "utf8"),
      "channel\npost\nweavewing-nightly\n--title\na title\n--outcome\nfail\n--body\ntwo\nlines\n",
    );
    FS.writeFileSync(command, "#!/bin/sh\necho 'no running server' >&2\nexit 1\n", { mode: 0o755 });
    assert.throws(() => postToFeed("t", "b", command), /no running server/);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("landings are the heads origin/main moved through, and a lost starting point is named", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "confirm-landings-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    const git = (...args: string[]) =>
      ChildProcess.execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8", env }).trim();
    git("init", "-q");
    const land = (...subjects: string[]) => {
      for (const subject of subjects) git("commit", "-q", "--allow-empty", "-m", subject);
      git("update-ref", "--create-reflog", "refs/remotes/origin/main", "HEAD");
      return git("rev-parse", "HEAD");
    };
    const first = land("first");
    land("part of second", "second");
    land("third");
    assert.deepEqual(landingsSince(dir, first.slice(0, 10)).map((line) => line.replace(/^\S+ /, "")), ["third", "second"]);
    assert.match(landingsSince(dir, "0123456789")[0]!, /no longer reaches 0123456789/);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("evidence without a complete result says nothing, and a failed suite is never silent", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "confirm-evidence-"));
  try {
    assert.equal(readTested(dir), undefined);
    FS.writeFileSync(Path.join(dir, "results.json"), JSON.stringify({ commit: "c", results: {} }));
    assert.equal(readTested(dir), undefined);
    FS.writeFileSync(Path.join(dir, "results.json"), JSON.stringify({ commit: "c", results: WEB_FAILED }));
    assert.deepEqual(readTested(dir)?.failures, ["web | failed without naming a test file"]);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("the lead hears of every red or broken-off night, with new and lasting failures, and of no green one", () =>
  withNights(async ({ posts, woken, run }) => {
    await run("a", [{ results: PASSED }]);
    assert.deepEqual(woken, []);
    await assert.rejects(run("b", [{ results: WEB_FAILED, files: ["src/new.test.ts"] }]));
    assert.match(woken[0]!, /New since a{10}:\n- test-web: src\/new\.test\.ts, likely a{10}\.\.b{10} near/);
    assert.match(woken[0]!, /landed after a{10}/);
    await assert.rejects(run("c", [{ results: WEB_FAILED, files: ["src/new.test.ts"] }]));
    assert.match(woken[1]!, /Still failing from earlier nights:\n- test-web: src\/new\.test\.ts/);
    assert.doesNotMatch(woken[1]!, /New since/);
    await assert.rejects(run("d", [new Error("one"), new Error("no host")]), /both tries stopped/);
    assert.match(woken[2]!, /broke off twice[^]*no host/);
    assert.match(posts.at(-1)!.title, /broke off twice/);
    const refused = () => {
      throw new Error("no running server");
    };
    await assert.rejects(run("e", [{ results: WEB_FAILED, files: ["src/x.test.ts"] }], { wake: refused }), /web failed/);
  }));

test("the thread and the ticket come from the contacts file, and a missing one says so", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "confirm-contacts-"));
  try {
    const contacts = Path.join(dir, "nightly.json");
    const command = Path.join(dir, "command");
    FS.writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\n`, { mode: 0o755 });
    assert.throws(() => wakeThread(contacts, "text", command), /names no thread/);
    FS.writeFileSync(contacts, JSON.stringify({ thread: "a-thread", ticket: "T-1" }));
    wakeThread(contacts, "two\nlines", command);
    assert.equal(FS.readFileSync(Path.join(dir, "args"), "utf8"), "thread\nsend\na-thread\ntwo\nlines\n");
    listFlaky(contacts, "c".repeat(40), [{ log: "test-web", file: "src/a.test.ts" }], command);
    assert.match(FS.readFileSync(Path.join(dir, "args"), "utf8"), /^ticket\ncomment\n-i\nT-1\n-m\n- test-web: src\/a\.test\.ts failed in the complete run on c{10} /);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("the likely commit is the newest one that touched the test or the file it sits beside", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "confirm-likely-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    const git = (...args: string[]) =>
      ChildProcess.execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8", env }).trim();
    git("init", "-q");
    const change = (file: string, subject: string) => {
      FS.mkdirSync(Path.dirname(Path.join(dir, file)), { recursive: true });
      FS.writeFileSync(Path.join(dir, file), subject);
      git("add", ".");
      git("commit", "-q", "-m", subject);
      return git("rev-parse", "HEAD");
    };
    const since = change("apps/web/src/Panel.browser.test.tsx", "the test");
    change("apps/web/src/Panel.tsx", "the panel");
    const until = change("apps/web/src/Other.tsx", "something else");
    const near = (row: string) => likelyCommit(dir, since, until, row);
    assert.match(near("test-web | src/Panel.browser.test.tsx")!, / the panel$/);
    assert.equal(near("test-web | src/Untouched.test.ts"), undefined);
    assert.equal(near("web | failed without naming a test file"), undefined);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});

test("the newest night says which web tests are red on main", () => {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "red-on-main-"));
  const report = Path.join(dir, "report.md");
  const night = (...rows: readonly string[]) =>
    FS.appendFileSync(
      report,
      `\n## 2026-12-30T10:00:00.000Z: daily confirmation of origin/main abc\n\n| Log | File | Feed |\n| --- | --- | --- |\n${rows.map((row) => `| ${row} |\n`).join("")}`,
    );
  try {
    assert.deepEqual(redOnMain(report), []);
    night("test-web | src/A.browser.test.tsx | posted", "test-server | src/b.test.ts | known", "test-web | src/C.browser.test.tsx | not posted");
    assert.deepEqual(redOnMain(report), ["apps/web/src/A.browser.test.tsx", "apps/web/src/C.browser.test.tsx"]);
    night("web | failed without naming a test file | posted");
    assert.deepEqual(redOnMain(report), ["apps/web/"]);
    night();
    assert.deepEqual(redOnMain(report), []);
  } finally {
    FS.rmSync(dir, { recursive: true, force: true });
  }
});
