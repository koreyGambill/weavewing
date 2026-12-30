import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ChannelId,
  ScheduledTaskId,
  type ScheduledTaskScriptAgent,
  ScriptError,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as ScriptAutomation from "./ScriptAutomation.ts";
import * as ScriptRunner from "./ScriptRunner.ts";

const channelId = ChannelId.make("00000000-0000-4000-8000-000000000002");
const task = { id: ScheduledTaskId.make("open-prs"), title: "Open pull requests" };
const script = {
  type: "script" as const,
  path: "/scripts/open-prs.sh",
  afterwards: [{ do: "post" as const, channelId, when: { type: "always" as const } }],
};
const printed = (text: string, cut = false, whole = true) => ({ text, cut, whole });

/** What reached the feed after a run that ended like this, and why the run failed. */
const after = Effect.fnUntraced(function* (
  ended: Partial<ScriptRunner.EndedScript>,
  what: ScheduledTaskScriptAgent = script,
  refusal?: ScriptError["reason"],
) {
  const said = yield* Ref.make<ReadonlyArray<unknown>>([]);
  const say = (thing: unknown) => Ref.update(said, (all) => [...all, thing]);
  const problem = yield* Effect.gen(function* () {
    const automation = yield* ScriptAutomation.ScriptAutomation;
    return yield* automation.start(task, what).pipe(
      Effect.flatMap(({ finished }) => finished),
      Effect.catch(({ message }) => Effect.succeed(message)),
    );
  }).pipe(
    Effect.provide(
      ScriptAutomation.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.mock(ScriptRunner.ScriptRunner)({
              start: (_path, automation) =>
                refusal === undefined
                  ? automation!
                      .publish({
                        name: "Open pull requests",
                        state: "succeeded",
                        exitCode: 0,
                        error: null,
                        outputFile: null,
                        printed: printed(""),
                        ...ended,
                      })
                      .pipe(Effect.as(Effect.void))
                  : Effect.fail(new ScriptError({ reason: refusal })),
            }),
            Layer.mock(HtmlRender.HtmlRender)({
              storeForFeed: () => Effect.succeed({ attachmentId: "page", height: 10 }),
            }),
            Layer.mock(NotificationService.NotificationService)({
              keepPost: ({ body, page }) =>
                say({ body, page: page?.attachmentId }).pipe(Effect.as(true)),
              keptPostFailed: (_task, problem) => say(problem),
            }),
          ),
        ),
      ),
    ),
  );
  return { problem, said: yield* Ref.get(said) };
});

it.effect("posts what the script printed, as text or as a page with its text", () =>
  Effect.gen(function* () {
    assert.deepEqual(yield* after({ printed: printed("2 open\n") }), {
      problem: null,
      said: [{ body: "2 open", page: undefined }],
    });
    const html = "<!doctype html><style>p{}</style><h1>2 open</h1><p>Fix &lt;a&gt; &amp; b</p>";
    assert.deepEqual(yield* after({ printed: printed(html) }), {
      problem: null,
      said: [{ body: "2 open\nFix <a> & b", page: "page" }],
    });
  }),
);

it.effect("leaves the post as it was after a failed or empty run, and says so there", () =>
  Effect.gen(function* () {
    const failed = yield* after({ state: "failed", exitCode: 2, printed: printed("half a list") });
    assert.deepEqual(failed, {
      problem: "It ended with exit code 2.",
      said: ["It ended with exit code 2."],
    });
    const empty = yield* after({ printed: printed(" \n") });
    assert.deepEqual(empty, {
      problem: "The script printed nothing.",
      said: ["The script printed nothing."],
    });
    // Only a post needs a result.
    const quiet = yield* after({ printed: printed("") }, { ...script, afterwards: [] });
    assert.deepEqual(quiet, { problem: null, said: [] });
  }),
);

it.effect("keeps the old post when the result is not whole or no file", () =>
  Effect.gen(function* () {
    for (const [ended, problem] of [
      [{ printed: printed("the end of a long list", true) }, "more than can be kept"],
      [{ printed: printed("ü".repeat(100_000)) }, "too long for a post"],
      [{ outputFile: "/dev/null" }, "not a file"],
      [{ printed: printed("half", false, false) }, "read to its end"],
    ] as const) {
      const { problem: said, said: told } = yield* after(ended);
      assert.include(said, problem);
      assert.deepEqual(told, [said]);
    }
  }),
);

it.effect("marks the post when the script cannot start, but not while it still runs", () =>
  Effect.gen(function* () {
    const gone = yield* after({}, script, "script-not-found");
    assert.deepEqual(gone.said, [gone.problem]);
    assert.deepEqual((yield* after({}, script, "already-running")).said, []);
  }),
);

it("reads the text of a hostile page of one megabyte without a noticeable wait", () => {
  const before = process.cpuUsage().user;
  for (const part of ["<", "<!--", "<style", "<style>", "</style", "<p>", "&lt;", " \t"]) {
    ScriptAutomation.textOfHtml(part.repeat(1_000_000 / part.length));
  }
  assert.isBelow(process.cpuUsage().user - before, 2_000_000);
  assert.equal(
    ScriptAutomation.textOfHtml("a<!-- <b> --><STYLE>p{}</STYLE><p>b &amp;lt; c</p><script>x"),
    "a\nb &lt; c",
  );
  // A letter that gets longer in lower case does not shift what is hidden.
  assert.equal(ScriptAutomation.textOfHtml("İİİ<STYLE>p{}</STYLE><p>ok"), "İİİ\nok");
});
