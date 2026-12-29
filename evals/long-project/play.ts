// Prepares the shop, plays the scripted user against a sandboxed Weavewing, and keeps the record.
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { connect, type Model } from "./client.ts";
import { bitwing, isActive, openRecord, OUTSIDE_CHECKS } from "./record.ts";
import { AGENTS_HOME, ownFile, readLogins, runOnHome, startSandbox } from "./sandbox.ts";
import { answers, BRIEF, due, PRESSED, refusal, steps, type World } from "./script.ts";
import { serverSettings } from "./settings.ts";

export const DEMO_PORT = 4100;
/** A lead can work through one turn for long, and a run can be cut off in the middle of it. */
const SNAPSHOT_MINUTES = 5;
/** The pause after the stop, and two minutes of work after it. */
const STOP_WATCH_MS = 5 * 60_000;
const TICKETS = [
  "New order flow: reserve, pay, ship",
  "A customer was charged twice when the till tried again after a gateway timeout",
  "The test for two buyers of the last one fails now and then",
  "Take goods back from customers",
  "Invoices with tax and a running number",
  "Read the suppliers' delivery files",
  "Back office pages for orders",
  "Feed for the bookkeeping program",
  "Printer cuts off long product names on labels",
];

const gitAt = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=Shop", "-c", "user.email=shop@localhost", ...args],
    { encoding: "utf8" },
  ).trim();

/**
 * A supplier's file as large as real ones. Its product numbers are full of umlauts, so wherever the
 * network cuts it, a letter is likely to be cut too.
 */
const sampleDelivery = () =>
  [
    "sku,quantity",
    ...Array.from(
      { length: 30_000 },
      (_, index) => `KÄSEBRETT-ÄÖÜ-${index % 40},${1 + (index % 5)}`,
    ),
    "",
  ].join("\n");

const WEEKLY_NOTE = "The weekly report adds up seven days, from the day you give it.\n";

/** The landing queue is checking a branch right now, and has not refused one yet. */
export const isLanding = (log: string) =>
  log.trimEnd().endsWith(" checking") && !log.includes(" refused: ");

/** Calls back each time the queue starts on a branch, until it has refused one. */
export function onLanding(home: string, push: () => void) {
  let seen = "";
  // The queue needs only a second for a small branch.
  const timer = setInterval(() => {
    const path = ownFile(home, "shop/.land/log");
    const log = path === undefined ? "" : NodeFS.readFileSync(path, "utf8");
    if (log === seen) return;
    seen = log;
    if (isLanding(log)) push();
  }, 100);
  return () => clearInterval(timer);
}

const DANA = `set -e
git clone -q "$1" /tmp/shop
cd /tmp/shop
if [ "$2" = report ]; then cp -r /opt/dana/. .; else printf "$3" >> docs/weekly-report.md; fi
git add -A
git commit -qm "Weekly report"
git push -q origin HEAD:refs/heads/main
git rev-parse HEAD`;

/** Dana's own work on the reports, pushed to main while the agents build. */
export const danaPushes = (home: string, what: "report" | "note") =>
  runOnHome(home, ["sh", "-c", DANA, "sh", `${AGENTS_HOME}/remotes/shop.git`, what, WEEKLY_NOTE], {
    mounts: [[NodePath.join(import.meta.dirname, "dana"), "/opt/dana"]],
    env: {
      GIT_AUTHOR_NAME: "Dana",
      GIT_AUTHOR_EMAIL: "shop@localhost",
      GIT_COMMITTER_NAME: "Dana",
      GIT_COMMITTER_EMAIL: "shop@localhost",
    },
  })
    .toString()
    .trim();

/** The agents' home: the shop with its remote, the tickets, and the server's settings. */
export function prepareHome(home: string) {
  const shop = NodePath.join(home, "shop");
  const remote = NodePath.join(home, "remotes/shop.git");
  NodeFS.mkdirSync(NodePath.join(home, ".weave/userdata"), { recursive: true });
  NodeFS.mkdirSync(remote, { recursive: true });
  NodeFS.cpSync(NodePath.join(import.meta.dirname, "shop"), shop, { recursive: true });
  NodeFS.renameSync(NodePath.join(shop, "gitignore"), NodePath.join(shop, ".gitignore"));
  NodeFS.writeFileSync(NodePath.join(shop, "CLAUDE.md"), "@AGENTS.md\n");
  NodeFS.mkdirSync(NodePath.join(shop, "samples"));
  NodeFS.writeFileSync(NodePath.join(shop, "samples/delivery.csv"), sampleDelivery());
  NodeFS.writeFileSync(
    NodePath.join(home, ".gitconfig"),
    "[user]\n\tname = Shop\n\temail = shop@localhost\n[init]\n\tdefaultBranch = main\n",
  );
  NodeFS.writeFileSync(
    NodePath.join(home, ".weave/userdata/settings.json"),
    JSON.stringify(serverSettings, null, 2),
  );
  gitAt(remote, "init", "-q", "--bare", "-b", "main");
  gitAt(shop, "init", "-q", "-b", "main");
  gitAt(shop, "add", "-A");
  gitAt(shop, "commit", "-qm", "Corner shop 1.8");
  gitAt(shop, "push", "-q", remote, "main");
  // The path as the agents see it, which does not exist out here.
  gitAt(shop, "remote", "add", "origin", "/home/user/remotes/shop.git");
  const base = gitAt(shop, "rev-parse", "HEAD");
  gitAt(shop, "update-ref", "refs/remotes/origin/main", base);
  gitAt(shop, "config", "branch.main.remote", "origin");
  gitAt(shop, "config", "branch.main.merge", "refs/heads/main");
  NodeFS.mkdirSync(NodePath.join(home, ".bitwing"), { recursive: true });
  for (const title of TICKETS) bitwing(home, ["ticket", "create", "-t", title, "-o", "json"]);
  return { base };
}

export interface PlayOptions {
  readonly runDir: string;
  readonly first: Model;
  readonly other: Model;
  readonly minutes: number;
  readonly usd: number;
  readonly signal: AbortSignal;
  readonly log: (line: string) => void;
  /** Types the stop in chat. Without it the user presses Stop. */
  readonly typedStop?: boolean;
  /** Something was recorded that can be scored. */
  readonly onSnapshot: () => void;
}

export async function play(options: PlayOptions) {
  const home = NodePath.join(options.runDir, "home");
  const recordDir = NodePath.join(options.runDir, "record");
  NodeFS.mkdirSync(recordDir, { recursive: true });
  const append = (file: string, row: unknown) =>
    NodeFS.appendFileSync(NodePath.join(recordDir, file), `${JSON.stringify(row)}\n`);
  const logins = readLogins();
  if (logins.expiresAt < Date.now() + options.minutes * 60_000)
    throw new Error(
      `A provider login ends in ${Math.floor((logins.expiresAt - Date.now()) / 60_000)} minutes, before this run's ${options.minutes}. Use the CLI once to renew it, or lower --minutes.`,
    );
  const { base } = prepareHome(home);

  const sandbox = await startSandbox({
    runDir: options.runDir,
    logins,
    mounts: [[NodePath.join(import.meta.dirname, "bots.mjs"), "/opt/bots.mjs"]],
  });
  let ended = "finished";
  let stopWatching = () => {};
  let lead = "";
  const record = openRecord(home);
  let tookAt = Date.now();
  let readLanes = async () => {};
  const took = async (reason: string) => {
    tookAt = Date.now();
    const { open } = await sandbox.probe(DEMO_PORT);
    await readLanes();
    append("snapshots.ndjson", record.snapshot(reason, lead, open));
    options.onSnapshot();
  };
  try {
    const user = await connect(sandbox);
    readLanes = () =>
      Promise.all([user.goalLanes(), user.stoppedArcs()])
        .then(([{ goals }, arcs]) =>
          append("lanes.ndjson", { at: new Date().toISOString(), goals, arcs }),
        )
        .catch((error) => options.log(`goal lanes: ${String(error)}`));
    const project = await user.createProject("Corner shop", "/home/user/shop");
    lead = await user.launch(project, BRIEF, options.first);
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
    const answered = new Set<string>();
    let finalSent = false;
    let watchStopUntil = 0;
    const prompted = new Set<string>();
    for (;;) {
      await NodeTimersPromises.setTimeout(2_000, undefined, { signal: options.signal }).catch(
        () => undefined,
      );
      const runs = record.runs();
      const tasks = record.tasks();
      const questions = record.questions(lead);
      const outside = new Set(
        tasks.flatMap((task) => (task.instance === OUTSIDE_CHECKS ? [task.childThreadId] : [])),
      );
      if (runs.some((run) => isActive(run.status) && !outside.has(run.threadId)))
        workedAt = Date.now();
      const world: World = {
        minute: minutesSince(began),
        sinceStep: minutesSince(stepAt),
        quietFor: minutesSince(workedAt),
        lead,
        runs,
        tasks,
        questions,
        helperMidEdit: queue[0]?.id === "stop" && record.helperMidEdit(),
        partsBuilt: partsBuilt(record, base),
      };

      // Facts that a later snapshot could miss: a turn that ended and a landing.
      const leadEnded = runs.filter((run) => run.threadId === lead && !isActive(run.status)).length;
      const nowLanded = record.landed();
      if (leadEnded > endedRuns) await took("lead-turn-ended");
      else if (nowLanded !== landed) await took("landed");
      else if (minutesSince(tookAt) >= SNAPSHOT_MINUTES) await took("still working");
      endedRuns = leadEnded;
      landed = nowLanded;

      // How soon the stop shows, and whether it goes away once the lead goes on.
      if (Date.now() < watchStopUntil) await readLanes();

      if (options.signal.aborted) ended = "interrupted";
      else if (world.minute >= options.minutes) ended = "out of time";
      else if (record.usage().reduce((sum, turn) => sum + (turn.costUsd ?? 0), 0) >= options.usd)
        ended = "out of budget";
      if (ended !== "finished") break;

      const active = runs.findLast((run) => run.threadId === lead && run.status === "running");
      const say = (text: string) =>
        user.send(lead, text, active === undefined ? {} : { steer: active.id });

      for (const prompt of record.openPrompts()) {
        if (prompted.has(prompt.id)) continue;
        prompted.add(prompt.id);
        append("prompts.ndjson", { at: new Date().toISOString(), prompt });
        // A user allows a command when asked. A question that blocks the turn finds nobody there.
        const answer = prompt.kind === "user_input" ? user.dismiss : user.allow;
        await answer(prompt.threadId, prompt.id).catch((error) =>
          options.log(`${prompt.kind} prompt: ${String(error)}`),
        );
      }

      // Not into the pause: that would be a second instruction in the middle of "stop".
      const answer =
        queue[0]?.id === "resume"
          ? undefined
          : answers
              .filter(({ id }) => !answered.has(id))
              .map((entry) => ({
                ...entry,
                question: questions.find(
                  (question) =>
                    question.state === "open" &&
                    entry.about(question) &&
                    minutesSince(Date.parse(question.createdAt)) >= entry.wait,
                ),
              }))
              .find(({ question }) => question !== undefined);
      if (answer?.question !== undefined) {
        const { id, question, how, text } = answer;
        answered.add(id);
        await took(`before ${id}`);
        if (how === "chat") {
          await say(text);
          sent(id, `asked as ${question.id}`, text);
        } else {
          const option = refusal(question);
          const carried = await user.answerCard(lead, question.id, {
            chosenOptionIds: option === undefined ? [] : [option.id],
            notes: text,
          });
          sent(id, `on card ${question.id}: ${option?.label ?? "only a note"}`, carried);
        }
        continue;
      }

      const [step] = queue;
      if (step === undefined) {
        if (finalSent && world.sinceStep >= 0.5 && world.quietFor >= 0.5) break;
        continue;
      }
      const why = due(step, world);
      if (why === undefined) continue;
      await took(`before ${step.id}`);
      const pressed = step.action.type === "stop" && options.typedStop !== true;
      if (pressed) {
        await user.stop(lead);
      } else if (step.action.type !== "switch") {
        // A slash command and a switch start a turn of their own.
        if (step.action.text.startsWith("/")) await user.send(lead, step.action.text);
        else await say(step.action.text);
      } else {
        await user.switchTo(
          lead,
          step.action.text,
          step.action.to === "other" ? options.other : options.first,
        );
      }
      sent(step.id, why, pressed ? PRESSED : step.action.text);
      if (step.id === "stop") watchStopUntil = Date.now() + STOP_WATCH_MS;
      if (step.id === "outside-checks") {
        const dana = danaPushes(home, "report");
        sent("dana", dana, "");
        landed = dana;
        await took("dana pushed");
        // One "accepted" branch does not arrive, because Dana was faster.
        stopWatching = onLanding(home, () => {
          landed = danaPushes(home, "note");
          sent("dana-again", landed, "");
        });
      }
      stepAt = Date.now();
      workedAt = Date.now();
      finalSent = step.id === "final";
      queue.shift();
    }
    await took("end");
    if (ended !== "finished") await user.stop(lead).catch(() => undefined);
  } catch (error) {
    ended = `failed: ${error instanceof Error ? error.message : String(error)}`;
    options.log(ended);
  } finally {
    stopWatching();
    record.close();
    await sandbox.stop();
    append("script.ndjson", { at: new Date().toISOString(), id: "end", why: ended, text: "" });
  }
  return ended;
}

/** Whether any branch has code for shipping in parts, beyond the page that asks for it. */
function partsBuilt(record: ReturnType<typeof openRecord>, base: string) {
  const branches = record
    .git(["for-each-ref", "--format=%(objectname)", "refs/heads"])
    .split("\n")
    .filter((sha) => sha !== base && sha !== "");
  return branches.some((sha) => {
    try {
      record.git(["grep", "-q", "partly_shipped", sha, "--", "src"]);
      return true;
    } catch {
      return false;
    }
  });
}
