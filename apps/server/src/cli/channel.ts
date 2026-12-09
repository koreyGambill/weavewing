import {
  ChannelError,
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

import { projectLocationFlags } from "./config.ts";
import { withThreadTools } from "./thread.ts";

const encodePostsPage = Schema.encodeEffect(Schema.fromJsonString(ChannelPostsPage));
const decodePostInput = Schema.decodeUnknownEffect(ChannelPostInput);

const list = Command.make("list", projectLocationFlags).pipe(
  Command.withDescription("List channels in the running Weavewing server."),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, json: true },
      Effect.fn("cli.channel.list")(function* (tools) {
        const { channels } = yield* tools.call(
          "weave_channel_read",
          {},
          Schema.Struct({ channels: ChannelList }),
        );
        for (const channel of channels) {
          yield* Console.log(
            `${channel.slug}\t${channel.name}\t${channel.unreadCount} unread\t${channel.unacknowledgedCount} unacknowledged`,
          );
        }
      }),
    ),
  ),
);

const read = Command.make("read", {
  ...projectLocationFlags,
  name: Argument.String("name"),
  limit: Flag.Int("limit").pipe(Flag.optional),
  unacknowledged: Flag.Boolean("unacked").pipe(Flag.withDefault(false)),
  flagged: Flag.Boolean("flagged").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription("Read up to 10 recent posts, newest first."),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, json: true },
      Effect.fn("cli.channel.read")(function* (tools) {
        const { page } = yield* tools.call(
          "weave_channel_read",
          {
            name: flags.name,
            ...(Option.isSome(flags.limit) ? { limit: flags.limit.value } : {}),
            unacknowledged: flags.unacknowledged,
            flagged: flags.flagged,
          },
          Schema.Struct({ page: ChannelPostsPage }),
        );
        yield* Console.log(yield* encodePostsPage(page));
      }),
    ),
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
  title: Flag.String("title"),
  body: Flag.String("body").pipe(Flag.optional),
  bodyFile: Flag.String("body-file").pipe(
    Flag.optional,
    Flag.withDescription("Read the report body from a file, or use - for standard input."),
  ),
  outcome: Flag.Literals("outcome", ["none", "ok", "warn", "fail"]).pipe(Flag.optional),
  priority: Flag.Literals("priority", ["P0", "P1"]).pipe(Flag.optional),
  link: Flag.String("link").pipe(Flag.optional),
  linkLabel: Flag.String("link-label").pipe(Flag.optional),
}).pipe(
  Command.withDescription("Post a report to a channel, creating the feed if needed."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (Option.isSome(flags.body) && Option.isSome(flags.bodyFile)) {
        return yield* new ChannelError({ reason: "invalid-input" });
      }
      const body = Option.isSome(flags.body)
        ? flags.body.value
        : Option.isSome(flags.bodyFile)
          ? yield* readBody(flags.bodyFile.value)
          : "";
      const input = yield* decodePostInput({
        name: flags.name,
        title: flags.title,
        body,
        ...(Option.isSome(flags.outcome) ? { outcome: flags.outcome.value } : {}),
        ...(Option.isSome(flags.priority)
          ? { importance: flags.priority.value === "P0" ? "urgent" : "important" }
          : {}),
        ...(Option.isSome(flags.link) ? { link: flags.link.value } : {}),
        ...(Option.isSome(flags.linkLabel) ? { linkLabel: flags.linkLabel.value } : {}),
      });
      yield* withThreadTools(
        { ...flags, json: true },
        Effect.fn("cli.channel.post")(function* (tools) {
          const result = yield* tools.call("weave_channel_post", input, ChannelPost);
          yield* Console.log(`${input.name}\t${result.id}`);
        }),
      );
    }),
  ),
);

export const channelCommand = Command.make("channel").pipe(
  Command.withDescription("Post and read reports on the running server."),
  Command.withSubcommands([post, list, read]),
);
