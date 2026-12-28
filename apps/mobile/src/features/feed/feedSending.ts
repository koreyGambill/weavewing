import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import type { Channel, ChannelPost, EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";
import { getComposerDraftSnapshot, setComposerDraftText } from "../../state/use-composer-drafts";

/**
 * What is being sent from a draft. It outlives the sheet, so one closed and opened again while a
 * message is on its way does not offer to send it a second time.
 */
export type FeedSending =
  | { readonly status: "sending" }
  | { readonly status: "refused"; readonly message: string }
  /** The connection ended before an answer came, so it may have arrived. */
  | { readonly status: "unknown"; readonly texts: readonly string[]; readonly after: number };

export const feedSendingAtom = Atom.family((_draftKey: string) =>
  Atom.make<FeedSending | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mobile:feed:sending")),
);

/** Kept with the message drafts, so it is saved, counted and deleted with them. */
export const feedAnswerDraftKey = (
  environmentId: EnvironmentId,
  channelId: Channel["id"],
  postId: ChannelPost["id"],
) => `${environmentId}:feed-answer:${channelId}:${postId}`;

/** The title and the text of the channel's new post. */
export const feedPostDraftKeys = (environmentId: EnvironmentId, channelId: Channel["id"]) =>
  [
    `${environmentId}:feed-post-title:${channelId}`,
    `${environmentId}:feed-post-text:${channelId}`,
  ] as const;

const NOT_SENT = new Set(["EnvironmentRpcUnavailableError", "EnvironmentNotRegisteredError"]);
const REFUSED = new Set(["ChannelError", "EnvironmentAuthorizationError"]);

const tagOf = (error: unknown) =>
  typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "";

export const FEED_OFFLINE_TEXT =
  "Not sent, because the computer is not connected. Your text is kept here.";

/** Takes what was sent out of the drafts and leaves what was typed since. */
export function settleFeedSending(draftKeys: readonly string[], texts: readonly string[]) {
  draftKeys.forEach((key, index) => {
    const sent = texts[index] ?? "";
    const current = getComposerDraftSnapshot(key).text;
    if (sent !== "" && current.startsWith(sent))
      setComposerDraftText(key, current.slice(sent.length));
  });
  appAtomRegistry.set(feedSendingAtom(draftKeys[0]!), null);
}

/** Sends the drafts once. The texts stay until the server says that it has them. */
export async function sendFeedDrafts(input: {
  readonly draftKeys: readonly [string, ...string[]];
  readonly connected: boolean;
  /** The newest message already there, so one that arrived without an answer can be told. */
  readonly after: number;
  readonly send: (texts: readonly string[]) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<boolean> {
  const sending = feedSendingAtom(input.draftKeys[0]);
  if (appAtomRegistry.get(sending)?.status === "sending") return false;
  if (!input.connected) {
    appAtomRegistry.set(sending, { status: "refused", message: FEED_OFFLINE_TEXT });
    return false;
  }
  const texts = input.draftKeys.map((key) => getComposerDraftSnapshot(key).text);
  appAtomRegistry.set(sending, { status: "sending" });
  const result = await input.send(texts);
  if (result._tag === "Success") {
    settleFeedSending(input.draftKeys, texts);
    return true;
  }
  const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
  const tag = tagOf(error);
  appAtomRegistry.set(
    sending,
    NOT_SENT.has(tag)
      ? { status: "refused", message: FEED_OFFLINE_TEXT }
      : REFUSED.has(tag) && error instanceof Error
        ? { status: "refused", message: `Not sent. ${error.message}` }
        : { status: "unknown", texts, after: input.after },
  );
  return false;
}
