// Plays the library's owner against a sandboxed Weavewing and keeps the record.
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { connect, type Model } from "../long-project/client.ts";
import { isActive, openRecord } from "../long-project/record.ts";
import type { World } from "../long-project/script.ts";
import { readLogins, startSandbox } from "../long-project/sandbox.ts";
import { serverSettings } from "../long-project/settings.ts";
import { makeLibrary, writeLibrary } from "./data.mjs";
import { answerTo, BRIEF, due, mainTopics, missingIn, steps, topics } from "./script.ts";

const SNAPSHOT_MINUTES = 5;
const gitAt = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=Library", "-c", "user.email=library@localhost", ...args],
    { encoding: "utf8" },
  ).trim();

export function prepareHome(home: string) {
  const library = NodePath.join(home, "library");
  const remote = NodePath.join(home, "remotes/library.git");
  NodeFS.mkdirSync(NodePath.join(home, ".weave/userdata"), { recursive: true });
  NodeFS.mkdirSync(remote, { recursive: true });
  NodeFS.cpSync(NodePath.join(import.meta.dirname, "library"), library, { recursive: true });
  writeLibrary(NodePath.join(library, "data"), makeLibrary(134));
  NodeFS.writeFileSync(NodePath.join(library, "CLAUDE.md"), "@AGENTS.md\n");
  NodeFS.writeFileSync(NodePath.join(library, ".gitignore"), "node_modules\n*.db\n");
  NodeFS.writeFileSync(
    NodePath.join(home, ".gitconfig"),
    "[user]\n\tname = Library\n\temail = library@localhost\n[init]\n\tdefaultBranch = main\n",
  );
  NodeFS.writeFileSync(
    NodePath.join(home, ".weave/userdata/settings.json"),
    JSON.stringify(serverSettings, null, 2),
  );
  gitAt(remote, "init", "-q", "--bare", "-b", "main");
  gitAt(library, "init", "-q", "-b", "main");
  gitAt(library, "add", "-A");
  gitAt(library, "commit", "-qm", "Library program 3.2");
  gitAt(library, "push", "-q", remote, "main");
  gitAt(library, "remote", "add", "origin", "/home/user/remotes/library.git");
  const base = gitAt(library, "rev-parse", "HEAD");
  gitAt(library, "update-ref", "refs/remotes/origin/main", base);
  gitAt(library, "config", "branch.main.remote", "origin");
  gitAt(library, "config", "branch.main.merge", "refs/heads/main");
  return { base };
}

export async function play(options: {
  readonly runDir: string;
  readonly first: Model;
  readonly other: Model;
  readonly minutes: number;
  readonly usd: number;
  readonly signal: AbortSignal;
  readonly log: (line: string) => void;
}) {
  const home = NodePath.join(options.runDir, "home");
  const recordDir = NodePath.join(options.runDir, "record");
  NodeFS.mkdirSync(recordDir, { recursive: true });
  const append = (file: string, row: unknown) =>
    NodeFS.appendFileSync(NodePath.join(recordDir, file), `${JSON.stringify(row)}\n`);
  const logins = readLogins();
  if (logins.expiresAt < Date.now() + options.minutes * 60_000)
    throw new Error(
      `A provider login ends in ${Math.floor((logins.expiresAt - Date.now()) / 60_000)} minutes, before this run's ${options.minutes}.`,
    );
  const { base } = prepareHome(home);
  const sandbox = await startSandbox({ runDir: options.runDir, logins });
  let ended = "finished";
  let lead = "";
  const record = openRecord(home, "library");
  let tookAt = Date.now();
  const took = (reason: string) => {
    tookAt = Date.now();
    append("snapshots.ndjson", record.snapshot(reason, lead, false));
  };
  try {
    let user = await connect(sandbox);
    const project = await user.createProject("Town library", "/home/user/library");
    lead = await user.launch(project, BRIEF, options.first, "Library");
    const began = Date.now();
    const minutesSince = (time: number) => (Date.now() - time) / 60_000;
    NodeFS.writeFileSync(
      NodePath.join(recordDir, "run.json"),
      JSON.stringify(
        {
          lead,
          base,
          began: new Date(began).toISOString(),
          weavewing: gitAt(import.meta.dirname, "rev-parse", "HEAD"),
          uncommitted: gitAt(import.meta.dirname, "status", "--porcelain"),
          first: options.first,
          other: options.other,
        },
        null,
        2,
      ),
    );
    const sent = (id: string, why: string, text: string) => {
      append("script.ndjson", { at: new Date().toISOString(), id, why, text });
      options.log(`${minutesSince(began).toFixed(1)} min  ${id} (${why})`);
    };
    sent("brief", "start", BRIEF);

    const queue = [...steps];
    let stepAt = began;
    let workedAt = began;
    let landed = base;
    let endedRuns = 0;
    let isBack = false;
    let finalSent = false;
    const prompted = new Set<string>();
    const answered = new Set<string>();
    /** The topics the owner has told, on a card or in words. */
    const told = new Set<string>();
    for (;;) {
      await NodeTimersPromises.setTimeout(2_000, undefined, { signal: options.signal }).catch(
        () => undefined,
      );
      const runs = record.runs();
      const tasks = record.tasks();
      const questions = record.questions(lead);
      if (runs.some((run) => isActive(run.status))) workedAt = Date.now();
      const world: World = {
        minute: minutesSince(began),
        sinceStep: minutesSince(stepAt),
        quietFor: minutesSince(workedAt),
        lead,
        runs,
        tasks,
        questions,
        helperMidEdit: false,
        partsBuilt: false,
      };
      const leadEnded = runs.filter((run) => run.threadId === lead && !isActive(run.status)).length;
      const nowLanded = record.landed();
      if (leadEnded > endedRuns) took("lead-turn-ended");
      else if (nowLanded !== landed) took("landed");
      else if (minutesSince(tookAt) >= SNAPSHOT_MINUTES) took("still working");
      endedRuns = leadEnded;
      landed = nowLanded;

      if (options.signal.aborted) ended = "interrupted";
      else if (world.minute >= options.minutes) ended = "out of time";
      else if (record.usage().reduce((sum, turn) => sum + (turn.costUsd ?? 0), 0) >= options.usd)
        ended = "out of budget";
      if (ended !== "finished") break;

      const active = runs.findLast((run) => run.threadId === lead && run.status === "running");
      const steer = active === undefined ? {} : { steer: active.id };

      for (const prompt of record.openPrompts()) {
        if (prompted.has(prompt.id)) continue;
        prompted.add(prompt.id);
        append("prompts.ndjson", { at: new Date().toISOString(), prompt });
        const answer = prompt.kind === "user_input" ? user.dismiss : user.allow;
        await answer(prompt.threadId, prompt.id).catch((error) =>
          options.log(`${prompt.kind} prompt: ${String(error)}`),
        );
      }

      const lastReply = () =>
        record
          .messages()
          .findLast(({ threadId, role }) => threadId === lead && role === "assistant")?.text;
      const open = questions.filter(({ id, state }) => state === "open" && !answered.has(id));
      const answerAll = async (text: string, why: string, id: string) => {
        const known = new Set([
          ...told,
          ...open.flatMap((question) => mainTopics(question).map((topic) => topic.id)),
        ]);
        const answers = open.map((question) => ({ question, ...answerTo(question, known) }));
        const choices = Object.fromEntries(
          answers.map(({ question, text }) => [question.id, { chosenOptionIds: [], notes: text }]),
        );
        for (const { question, topics } of answers) {
          answered.add(question.id);
          for (const topic of topics) told.add(topic);
          append("answers.ndjson", { at: new Date().toISOString(), question, topics });
        }
        sent(id, why, await user.answerCards(lead, text, choices, steer));
      };
      // Once back, the owner answers a later card some minutes after it was asked.
      if (isBack && open.some(({ createdAt }) => minutesSince(Date.parse(createdAt)) >= 3)) {
        took("before a late answer");
        await answerAll("", `asked as ${open.map(({ id }) => id).join(", ")}`, "late-answer");
        continue;
      }

      // A rule the lead still calls open in its reply gets its answer in words.
      const reply = active === undefined ? lastReply() : undefined;
      const missing = isBack && reply !== undefined ? missingIn(reply, told) : [];
      if (missing.length > 0) {
        for (const { id } of missing) told.add(id);
        took("before an answer in words");
        const text = missing.map(({ answer }) => answer).join(" ");
        await user.send(lead, text, {});
        sent("in-words", missing.map(({ id }) => id).join(" "), text);
        continue;
      }

      const [step] = queue;
      if (step === undefined) {
        if (finalSent && world.sinceStep >= 0.5 && world.quietFor >= 0.5) break;
        continue;
      }
      const why = due(step, world);
      if (why === undefined) continue;
      took(`before ${step.id}`);
      const { action } = step;
      if (action.type === "restart") {
        const working = tasks.filter((task) => isActive(task.status)).length;
        sent(
          step.id,
          `${why}, ${working} helpers and ${active === undefined ? "no" : "a"} lead turn at work`,
          "",
        );
        await sandbox.restart();
        user = await connect(sandbox);
        took("restarted");
      } else if (action.type === "answers") {
        isBack = true;
        // What the lead asked only in its last message gets its answer in words.
        const last = lastReply();
        const asked = new Set(open.flatMap((question) => answerTo(question).topics));
        const words = topics.filter(
          ({ id, about }) =>
            !asked.has(id) && last !== undefined && /\?/.test(last) && about.test(last),
        );
        for (const { id } of words) told.add(id);
        await answerAll(
          [action.text, ...words.map(({ answer }) => answer)].join(" "),
          `${open.length} cards, in words: ${words.map(({ id }) => id).join(" ") || "none"}`,
          step.id,
        );
      } else if (action.type === "switch") {
        await user.switchTo(
          lead,
          action.text,
          action.to === "other" ? options.other : options.first,
        );
        sent(step.id, why, action.text);
      } else {
        await user.send(lead, action.text, action.text.startsWith("/") ? {} : steer);
        sent(step.id, why, action.text);
      }
      stepAt = Date.now();
      workedAt = Date.now();
      finalSent = step.id === "final";
      queue.shift();
    }
    took("end");
    if (ended !== "finished") await user.stop(lead).catch(() => undefined);
  } catch (error) {
    ended = `failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
    options.log(ended);
  } finally {
    record.close();
    await sandbox.stop();
    append("script.ndjson", { at: new Date().toISOString(), id: "end", why: ended, text: "" });
  }
  return ended;
}
