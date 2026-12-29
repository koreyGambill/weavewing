// @effect-diagnostics-next-line nodeBuiltinImport:off -- A stable digest compares guidance across restarts.
import * as NodeCrypto from "node:crypto";
import type { ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import type { NotificationService } from "../notifications/NotificationService.ts";

const INTRO =
  "Owner's notes on when to post to each channel. Use weave_channel_post for feeds and weave_notify for Alerts.";
const MORE = "More channels have guidance. Use weave_channel_read to list them.";
const MAX_CHANNELS = 20;
const MAX_BYTES = 2000;
const encoder = new TextEncoder();

/** Render owner notes in the supplied recency order, with each note quoted on one line. */
export function renderChannelGuidance(
  entries: ReadonlyArray<{ readonly slug: string; readonly guidance: string }>,
): string {
  if (entries.length === 0) return "";
  const lines = [INTRO];
  let bytes = encoder.encode(INTRO + "\n" + MORE).byteLength;
  for (const { slug, guidance } of entries.slice(0, MAX_CHANNELS)) {
    const quoted = JSON.stringify(guidance)
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e")
      .replaceAll("\u2028", "\\u2028")
      .replaceAll("\u2029", "\\u2029");
    const destination =
      slug === "alerts" ? "alerts (weave_notify, urgent for P0 and important for P1)" : slug;
    const line = `${destination} ${quoted}`;
    bytes += encoder.encode(line).byteLength + 1;
    if (bytes > MAX_BYTES) break;
    lines.push(line);
  }
  if (lines.length - 1 < entries.length) lines.push(MORE);
  return lines.join("\n");
}

/** Read the current notes without making a provider turn depend on a working inbox. */
export const readChannelGuidance = Effect.fn("ChannelGuidance.read")(function* (
  notifications: NotificationService["Service"] | undefined,
  /** The thread it is for, whose profile decides which channels it hears of. */
  threadId: ThreadId,
) {
  if (notifications === undefined) return "";
  return yield* notifications.channelGuidance(threadId).pipe(
    Effect.map(renderChannelGuidance),
    Effect.orElseSucceed(() => ""),
  );
});

/**
 * Identifies the guidance a conversation received, so a changed note is sent again. Lines are
 * sorted first because a new post only reorders the channels, which is no reason to resend.
 * That holds while every note fits the cap; past it, a post can change which notes are sent.
 */
export const channelGuidanceDigest = (guidance: string): string =>
  NodeCrypto.createHash("sha256").update(guidance.split("\n").toSorted().join("\n")).digest("hex");
