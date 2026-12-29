import {
  ChannelList,
  ChannelPost,
  ChannelPostInput,
  ChannelPostsPage,
  MAX_CHANNEL_BODY_BYTES,
} from "@weave/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";

import { channelReportJson } from "../mcp/toolkits/thread/channelReportFrame.ts";
import { IgnoredAlert } from "../mcp/toolkits/thread/tools.ts";
import { projectLocationFlags } from "./config.ts";
import { reportThreadErrors, ThreadUsageError, withThreadTools } from "./thread.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const outputFlag = Flag.Literals("output", ["pretty", "json", "plain"]).pipe(
  Flag.withAlias("o"),
  Flag.optional,
  Flag.withDescription("Choose human-readable, newline-delimited JSON, or identifiers only."),
);
const currentOutput = (output: Option.Option<"pretty" | "json" | "plain">) =>
  Option.getOrElse(output, () => (process.stdout.isTTY ? "pretty" : "json"));
const print = Effect.fn("cli.channel.print")(function* (
  output: "pretty" | "json" | "plain",
  value: unknown,
  pretty: string,
  plain: string,
) {
  yield* Console.log(
    output === "json" ? yield* encodeJson(value) : output === "pretty" ? pretty : plain,
  );
});
const decodeChannelList = Schema.decodeUnknownEffect(Schema.fromJsonString(ChannelList));
const decodePostsPage = Schema.decodeUnknownEffect(Schema.fromJsonString(ChannelPostsPage));
const decodePostInput = Schema.decodeUnknownEffect(ChannelPostInput);

const list = Command.make("list", { ...projectLocationFlags, output: outputFlag }).pipe(
  Command.withDescription("List channels in the running Weavewing server."),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, json: true },
      Effect.fn("cli.channel.list")(function* (tools) {
        const { channels: framed } = yield* tools.call(
          "weave_channel_read",
          {},
          Schema.Struct({ channels: Schema.String }),
        );
        const channels = yield* decodeChannelList(channelReportJson(framed)).pipe(
          Effect.mapError(
            () => new ThreadUsageError({ detail: "The server returned an invalid channel list." }),
          ),
        );
        for (const channel of channels) {
          const { slug, name, unreadCount, unacknowledgedCount } = channel;
          const needsAcknowledgement = channel.settings.mustAcknowledge;
          yield* print(
            currentOutput(flags.output),
            { slug, name, unreadCount, ...(needsAcknowledgement ? { unacknowledgedCount } : {}) },
            `${slug}\t${name}\t${unreadCount} unread${needsAcknowledgement ? `\t${unacknowledgedCount} unacknowledged` : ""}`,
            slug,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const read = Command.make("read", {
  ...projectLocationFlags,
  name: Argument.String("name"),
  limit: Flag.Int("limit").pipe(
    Flag.withDescription("Maximum number of posts to show (1 to 10)."),
    Flag.optional,
  ),
  before: Flag.Int("before").pipe(
    Flag.withDescription("Page to posts older than this cursor."),
    Flag.optional,
  ),
  postId: Flag.Int("post-id").pipe(
    Flag.withDescription("Read one post with its full body."),
    Flag.optional,
  ),
  output: outputFlag,
  unacknowledged: Flag.Boolean("unacked").pipe(
    Flag.withDescription("Show unacknowledged posts only."),
    Flag.withDefault(false),
  ),
  flagged: Flag.Boolean("flagged").pipe(
    Flag.withDescription("Show flagged posts only."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Read up to 10 posts, newest first. For example, weavewing channel read builds --limit 5.",
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, json: true },
      Effect.fn("cli.channel.read")(function* (tools) {
        const { reports } = yield* tools.call(
          "weave_channel_read",
          {
            name: flags.name,
            ...(Option.isSome(flags.limit) ? { limit: flags.limit.value } : {}),
            ...(Option.isSome(flags.before) ? { before: flags.before.value } : {}),
            ...(Option.isSome(flags.postId) ? { postId: flags.postId.value } : {}),
            unacknowledged: flags.unacknowledged,
            flagged: flags.flagged,
          },
          Schema.Struct({ reports: Schema.String }),
        );
        const page = yield* decodePostsPage(channelReportJson(reports)).pipe(
          Effect.mapError(
            () =>
              new ThreadUsageError({ detail: "The server returned an invalid channel report." }),
          ),
        );
        const output = currentOutput(flags.output);
        for (const post of page.posts) {
          yield* print(output, post, `${post.id}  ${post.title}\n${post.body}`, String(post.id));
        }
        if (page.nextCursor !== null) {
          if (output === "json") {
            yield* Console.log(yield* encodeJson({ kind: "next", before: page.nextCursor }));
          } else {
            yield* Console.error(`Read older posts with --before ${page.nextCursor}.`);
          }
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const readBody = Effect.fn("cli.channel.readBody")(function* (path: string) {
  const source =
    path === "-"
      ? (yield* Stdio.Stdio).stdin
      : (yield* FileSystem.FileSystem).stream(path, { bytesToRead: MAX_CHANNEL_BODY_BYTES + 1 });
  const limited = source.pipe(
    Stream.scan(
      (): { total: number; chunk: Uint8Array } => ({ total: 0, chunk: new Uint8Array(0) }),
      ({ total }, chunk) => ({
        total: total + chunk.byteLength,
        chunk: chunk.subarray(0, Math.max(0, MAX_CHANNEL_BODY_BYTES + 1 - total)),
      }),
    ),
    Stream.takeUntil(({ total }) => total > MAX_CHANNEL_BODY_BYTES),
  );
  return yield* limited.pipe(
    Stream.map(({ chunk }) => chunk),
    Stream.decodeText(),
    Stream.mkString,
  );
});

const post = Command.make("post", {
  ...projectLocationFlags,
  name: Argument.String("name"),
  title: Flag.String("title").pipe(Flag.withDescription("Set the title of the report.")),
  output: outputFlag,
  body: Flag.String("body").pipe(
    Flag.withDescription("Set the Markdown body directly."),
    Flag.optional,
  ),
  bodyFile: Flag.String("body-file").pipe(
    Flag.optional,
    Flag.withDescription("Read the report body from a file, or use - for standard input."),
  ),
  outcome: Flag.Literals("outcome", ["none", "ok", "warn", "fail"]).pipe(
    Flag.withDescription("Set the outcome of an ordinary report."),
    Flag.optional,
  ),
  dedupeKey: Flag.String("dedupe-key").pipe(
    Flag.withDescription("Update this author's matching alert from the last day, or its open P0."),
    Flag.optional,
  ),
  priority: Flag.Literals("priority", ["P0", "P1"]).pipe(
    Flag.withDescription("Set the urgency when posting to Alerts."),
    Flag.optional,
  ),
  need: Flag.String("need").pipe(
    Flag.withDescription("Say in a few words what the user has to do about the alert."),
    Flag.optional,
  ),
  resolved: Flag.Boolean("resolved").pipe(
    Flag.withDescription(
      "Say that the P0 with this dedupe key is over. Does nothing when none is open.",
    ),
    Flag.withDefault(false),
  ),
  link: Flag.String("link").pipe(
    Flag.withDescription("Attach an HTTP or HTTPS source link."),
    Flag.optional,
  ),
  linkLabel: Flag.String("link-label").pipe(
    Flag.withDescription("Set the label for the source link."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    'Post a report, creating the feed if needed. For example, weavewing channel post builds --title "Build finished" --outcome ok.',
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (Option.isSome(flags.body) && Option.isSome(flags.bodyFile)) {
        return yield* new ThreadUsageError({ detail: "Use either --body or --body-file." });
      }
      if (
        Option.isSome(flags.priority) &&
        (flags.name.trim().toLowerCase() !== "alerts" || Option.isSome(flags.outcome))
      ) {
        return yield* new ThreadUsageError({
          detail: "--priority is for Alerts and cannot be combined with --outcome.",
        });
      }
      if (Option.isSome(flags.dedupeKey) && Option.isNone(flags.priority)) {
        return yield* new ThreadUsageError({ detail: "--dedupe-key requires an alert priority." });
      }
      if (Option.isSome(flags.need) && Option.isNone(flags.priority)) {
        return yield* new ThreadUsageError({ detail: "--need requires an alert priority." });
      }
      if (flags.resolved && (Option.isNone(flags.priority) || Option.isNone(flags.dedupeKey))) {
        return yield* new ThreadUsageError({
          detail: "--resolved requires an alert priority and --dedupe-key.",
        });
      }
      const body = Option.isSome(flags.body)
        ? flags.body.value
        : Option.isSome(flags.bodyFile)
          ? yield* readBody(flags.bodyFile.value).pipe(
              Effect.mapError(
                () => new ThreadUsageError({ detail: "Could not read the report body." }),
              ),
            )
          : "";
      const input = yield* decodePostInput({
        name: flags.name,
        title: flags.title,
        body,
        ...(Option.isSome(flags.outcome) ? { outcome: flags.outcome.value } : {}),
        ...(Option.isSome(flags.priority)
          ? { importance: flags.priority.value === "P0" ? "urgent" : "important" }
          : {}),
        ...(Option.isSome(flags.dedupeKey) ? { dedupeKey: flags.dedupeKey.value } : {}),
        ...(Option.isSome(flags.need) ? { need: flags.need.value } : {}),
        ...(Option.isSome(flags.link) ? { link: flags.link.value } : {}),
        ...(Option.isSome(flags.linkLabel) ? { linkLabel: flags.linkLabel.value } : {}),
      }).pipe(
        Effect.mapError(
          () =>
            new ThreadUsageError({
              detail: "Invalid channel post. Check the title, link, and 16 KiB body limit.",
            }),
        ),
      );
      yield* withThreadTools(
        { ...flags, json: true },
        Effect.fn("cli.channel.post")(function* (tools) {
          const { name, outcome: _outcome, ...alert } = input;
          const result = yield* input.importance === undefined
            ? tools.call("weave_channel_post", input, ChannelPost)
            : tools.call(
                "weave_channel_alert",
                flags.resolved ? { ...alert, resolved: true } : alert,
                Schema.Union([ChannelPost, IgnoredAlert]),
              );
          if ("ignored" in result) {
            yield* print(currentOutput(flags.output), result, "No open alert has that key.", "");
            return;
          }
          yield* print(
            currentOutput(flags.output),
            result,
            flags.resolved ? `Alert ${result.id} is over.` : `Posted ${result.id} to ${name}.`,
            String(result.id),
          );
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

export const channelCommand = Command.make("channel").pipe(
  Command.withDescription("Post and read reports on the running server."),
  Command.withSubcommands([post, list, read]),
);
