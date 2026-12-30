import {
  ChannelBody,
  type ScheduledTask,
  ScheduledTaskError,
  type ScheduledTaskScriptAgent,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as ScriptRunner from "./ScriptRunner.ts";

const MAX_RESULT_BYTES = 1024 * 1024;
const MAX_TITLE_CHARS = 120;
/** Runs an automation's script and does with its result what the automation says. */
export class ScriptAutomation extends Context.Service<
  ScriptAutomation,
  {
    /**
     * Returns once the script runs. `finished` waits for its end and the post, and gives why the run
     * counts as failed, or null.
     */
    readonly start: (
      task: Pick<ScheduledTask, "id" | "title">,
      script: ScheduledTaskScriptAgent,
    ) => Effect.Effect<{ readonly finished: Effect.Effect<string | null> }, ScheduledTaskError>;
  }
>()("weave/scripts/ScriptAutomation") {}

const looksLikeHtml = (text: string) => /^\s*<(?:!doctype\s+html|[a-z][\w-]*[\s>])/i.test(text);

const HIDDEN = new Set(["script", "style", "title"]);
const LINE_ENDS = new Set("br p div li tr h1 h2 h3 h4 h5 h6 section header".split(" "));
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" };

/**
 * The text a page says, for search and for places that show no pages. One pass forward that ends at
 * the first unclosed tag, because a strange page must not slow the server.
 */
export function textOfHtml(html: string): string {
  // Only A to Z: some letters get longer in lower case, which would shift every position.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  let text = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    text += html.slice(at, open === -1 ? undefined : open);
    if (open === -1) break;
    const comment = html.startsWith("<!--", open);
    const close = html.indexOf(comment ? "-->" : ">", open);
    if (close === -1) break;
    at = close + (comment ? 3 : 1);
    const name = /^<\/?([a-z][a-z0-9]*)/.exec(lower.slice(open, open + 32))?.[1] ?? "";
    text += LINE_ENDS.has(name) ? "\n" : " ";
    if (!HIDDEN.has(name) || lower[open + 1] === "/") continue;
    at = lower.indexOf(`</${name}`, at);
    if (at === -1) break;
  }
  return text
    .replace(/&(?:nbsp|#160);/gi, " ")
    .replace(/&(lt|gt|quot|#39|amp);/g, (_, name: string) => ENTITIES[name]!)
    .split("\n")
    .map((line) => line.trim().split(/\s+/).join(" "))
    .filter((line) => line !== "")
    .join("\n");
}

const isChannelBody = Schema.is(ChannelBody);
const fitsBody = (text: string): boolean => isChannelBody(text);
/** A page says everything itself, so the text beside it may be shortened. */
const shortened = (text: string) => {
  let end = Math.min(text.length, 16 * 1024);
  while (!fitsBody(text.slice(0, end))) end = Math.floor(end * 0.8);
  return text.slice(0, end);
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ScriptRunner.ScriptRunner;
  const htmlRender = yield* HtmlRender.HtmlRender;
  const notifications = yield* NotificationService.NotificationService;

  /** The whole result, or why there is none. */
  const readResult = Effect.fnUntraced(function* ({
    outputFile,
    printed,
  }: ScriptRunner.EndedScript) {
    if (outputFile === null) {
      if (!printed.whole)
        return { problem: "What the script printed could not be read to its end." };
      if (printed.cut) return { problem: "The script printed more than can be kept." };
      return printed.text.trim() === ""
        ? { problem: "The script printed nothing." }
        : { text: printed.text };
    }
    const info = yield* fs.stat(outputFile);
    // Reading anything else, such as a pipe, may never end.
    if (info.type !== "File") return { problem: "Its result is not a file." };
    if (info.size > MAX_RESULT_BYTES) return { problem: "The file with its result is too large." };
    const text = yield* fs.readFileString(outputFile);
    return text.trim() === "" ? { problem: "The file with its result is empty." } : { text };
  });

  /** Renews the kept post, or says why it stays as it was. */
  const post = Effect.fn("ScriptAutomation.post")(
    function* (
      task: Pick<ScheduledTask, "id" | "title">,
      channelId: string,
      ended: ScriptRunner.EndedScript,
    ) {
      const result = yield* readResult(ended);
      if (result.problem !== undefined) return result.problem;
      const html = looksLikeHtml(result.text) || /\.html?$/i.test(ended.outputFile ?? "");
      const title = task.title.slice(0, MAX_TITLE_CHARS);
      const kept = { taskId: task.id, channelId, scriptName: ended.name, title };
      if (!html) {
        const body = result.text.trim();
        if (!fitsBody(body)) return "Its text is too long for a post. An HTML page can be longer.";
        yield* notifications.keepPost({ ...kept, body });
        return null;
      }
      const body = shortened(textOfHtml(result.text)) || title;
      // The page may come from outside, so it gets no files of this computer.
      const page = yield* htmlRender.storeForFeed({ html: result.text, localImages: false });
      const discard = htmlRender.discard([page.attachmentId]);
      const stored = yield* notifications
        .keepPost({ ...kept, body, page })
        .pipe(Effect.onError(() => discard));
      if (!stored) yield* discard;
      return null;
    },
    Effect.catch((error) =>
      Effect.succeed(
        `The post could not be updated. ${"message" in error ? error.message : ""}`.trim(),
      ),
    ),
  );

  const start = Effect.fn("ScriptAutomation.start")(function* (
    task: Pick<ScheduledTask, "id" | "title">,
    script: ScheduledTaskScriptAgent,
  ) {
    const tellPost = (problem: string) =>
      script.afterwards.length === 0
        ? Effect.void
        : notifications.keptPostFailed(task.id, problem).pipe(Effect.ignore);
    let problem: string | null = "Its result could not be recorded.";
    const over = yield* runner
      .start(script.path, {
        id: task.id,
        publish: Effect.fnUntraced(function* (ended: ScriptRunner.EndedScript) {
          const { state, exitCode, error } = ended;
          problem =
            state === "succeeded"
              ? null
              : (error ??
                (state === "stopped" ? "It was stopped." : `It ended with exit code ${exitCode}.`));
          for (const { channelId } of script.afterwards)
            problem ??= yield* post(task, channelId, ended);
          if (problem !== null) yield* tellPost(problem);
        }),
      })
      .pipe(
        // A post must not look current when its script cannot even start.
        Effect.tapError(({ reason, message }) =>
          reason === "already-running" || reason === "still-ending"
            ? Effect.void
            : tellPost(message),
        ),
        Effect.mapError(
          (cause) => new ScheduledTaskError({ taskId: task.id, message: cause.message, cause }),
        ),
      );
    return { finished: Effect.map(over, () => problem) };
  });

  return ScriptAutomation.of({ start });
});

export const layer = Layer.effect(ScriptAutomation, make);
