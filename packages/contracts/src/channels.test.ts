import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { ChannelDispatchInput, ChannelError, MAX_CHANNEL_SUBSCRIPTIONS } from "./channels.ts";

const decode = Schema.decodeUnknownOption(ChannelDispatchInput);
const create = (guidance: string) => ({
  type: "channel.create",
  name: "Builds",
  settings: {
    unreadDot: "list-only",
    notify: "never",
    historyDays: 90,
    raiseBell: false,
    mustAcknowledge: false,
    guidance,
  },
});

it("trims bounded guidance and refuses controls even at the edges", () => {
  expect(Option.getOrThrow(decode(create("  Post finished builds here.  ")))).toMatchObject({
    settings: { guidance: "Post finished builds here." },
  });
  for (const invalid of ["", " ", "x".repeat(281), "line\n", "\tline", "a\u0000b", "a\u2028b"]) {
    expect(Option.isNone(decode(create(invalid)))).toBe(true);
  }
});

class OlderChannelError extends Schema.TaggedError<OlderChannelError>()("ChannelError", {
  reason: Schema.Literals(["rate-limited"]),
}) {}
const encodeError = Schema.encodeSync(ChannelError);
const decodeError = Schema.decodeUnknownSync(ChannelError);
const encodeOlderError = Schema.encodeSync(OlderChannelError);
const decodeOlderError = Schema.decodeUnknownSync(OlderChannelError);

it("names the channel and its hourly limit while older error shapes still decode both ways", () => {
  const limited = new ChannelError({
    reason: "rate-limited",
    channel: "Builds",
    postsPerHour: 100,
  });
  expect(limited.message).toBe("Builds takes at most 100 posts an hour. Try again later.");
  const timed = (retryInMinutes: number) =>
    new ChannelError({ ...limited, retryInMinutes }).message;
  expect(timed(12)).toBe("Builds takes at most 100 posts an hour. Try again in 12 minutes.");
  expect(timed(1)).toBe("Builds takes at most 100 posts an hour. Try again in 1 minute.");
  expect(decodeOlderError(encodeError(limited)).reason).toBe("rate-limited");
  const older = encodeOlderError(new OlderChannelError({ reason: "rate-limited" }));
  expect(decodeError(older).message).toBe(
    "This channel has reached its hourly post limit. Try again later.",
  );
});

it("accepts event subscriptions narrowed to a project or initiative, up to the cap", () => {
  const withSubscriptions = (subscriptions: unknown) => ({
    ...create("Finished goals."),
    settings: { ...create("Finished goals.").settings, subscriptions },
  });
  const initiative = "6f1f3c1e-6c55-4f4e-9d0e-0d6f2c1b9a11";
  expect(
    Option.getOrThrow(
      decode(
        withSubscriptions([
          { event: "goal-finished" },
          { event: "initiative-done", from: { kind: "initiative", groupId: initiative } },
          { event: "goal-finished", from: { kind: "project", projectId: "project-1" } },
        ]),
      ),
    ),
  ).toMatchObject({ settings: { subscriptions: { length: 3 } } });
  for (const invalid of [
    [{ event: "turn-started" }],
    [{ event: "goal-finished", from: { kind: "initiative", groupId: "not-a-uuid" } }],
    Array.from({ length: MAX_CHANNEL_SUBSCRIPTIONS + 1 }, () => ({ event: "goal-finished" })),
  ]) {
    expect(Option.isNone(decode(withSubscriptions(invalid)))).toBe(true);
  }
});
