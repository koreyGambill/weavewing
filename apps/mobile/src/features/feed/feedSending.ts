import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { ChannelError, type Channel, type ChannelPost, type EnvironmentId } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Schema } from "effect";
import { Atom } from "effect/reactivity";

import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  flushComposerDrafts,
  getComposerDraftSnapshot,
  setComposerDraftFeedRequest,
  setComposerDraftText,
  useComposerDraft,
  type FeedRequest,
} from "../../state/use-composer-drafts";

/**
 * How the last try to send a draft went. It outlives the sheet, so one closed and opened again
 * while a message is on its way does not offer to send it a second time.
 */
type FeedAttempt =
  | { readonly status: "sending" }
  /** Tried without a connection. */
  | { readonly status: "offline" }
  | { readonly status: "refused"; readonly message: string };

export type FeedSending =
  | FeedAttempt
  /** The connection ended, or the app did, before an answer came: it may have arrived. */
  | {
      readonly status: "unknown";
      /** The server tells a repeat of the same text by its id, so sending again is safe. */
      readonly safe: boolean;
    };

export const feedAttemptAtom = Atom.family((_draftKey: string) =>
  Atom.make<FeedAttempt | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mobile:feed:sending")),
);

type DraftKeys = readonly [string, ...string[]];

const sameTexts = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((text, index) => text === b[index]);

/**
 * Whether sending these texts repeats the request. The first try decides it: one that went to an
 * older server may stand there without its id, whatever that server has learned since.
 */
const repeats = (request: FeedRequest, texts: readonly string[]) =>
  request.remembered === true && sameTexts(request.texts, texts);

const draftTexts = (draftKeys: DraftKeys) =>
  draftKeys.map((key) => getComposerDraftSnapshot(key).text);

/** A send that broke off may have arrived, also one before a restart: its request stays stored. */
const feedMayHaveArrived = (request: FeedRequest | undefined, texts: readonly string[]) =>
  request === undefined ? null : { safe: repeats(request, texts) };

export function feedSending(input: {
  readonly attempt: FeedAttempt | null;
  readonly request: FeedRequest | undefined;
  readonly texts: readonly string[];
  readonly connected: boolean;
  readonly knowsRepeats: boolean;
}): FeedSending | null {
  const { attempt, request } = input;
  // Once the computer is back, there is nothing left to say about a try without it.
  if (attempt !== null && !(attempt.status === "offline" && input.connected)) return attempt;
  const unsure = feedMayHaveArrived(request, input.texts);
  return unsure && { status: "unknown", safe: input.knowsRepeats && unsure.safe };
}

/** The drafts' texts and how their last send went. The first draft holds the request. */
export function useFeedDraft(
  draftKeys: readonly [string, string?],
  server: { readonly connected: boolean; readonly knowsRepeats: boolean },
) {
  const first = useComposerDraft(draftKeys[0]);
  const second = useComposerDraft(draftKeys[1] ?? null);
  const attempt = useAtomValue(feedAttemptAtom(draftKeys[0]));
  const texts = draftKeys[1] === undefined ? [first.text] : [first.text, second.text];
  return {
    texts,
    mayHaveArrived: feedMayHaveArrived(first.feedRequest, texts),
    sending: feedSending({ ...server, attempt, request: first.feedRequest, texts }),
  };
}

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

const isChannelError = Schema.is(ChannelError);

/** Whether a send was told that the post it stored is gone again. */
export const feedPostDeleted = (result: AtomCommandResult<unknown, unknown>) => {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return false;
  const error = squashAtomCommandFailure(result);
  return isChannelError(error) && error.reason === "post-not-found";
};

/** Sets a draft's text. Emptied by hand, the drafts forget a send that may have arrived. */
export function typeFeedDraft(draftKeys: DraftKeys, key: string, text: string) {
  setComposerDraftText(key, text);
  const attempt = appAtomRegistry.get(feedAttemptAtom(draftKeys[0]));
  if (attempt?.status !== "sending" && draftTexts(draftKeys).every((other) => other === ""))
    setComposerDraftFeedRequest(draftKeys[0], null);
}

/**
 * Sends the drafts once. The texts stay until the server says that it has them, and the id of the
 * send is stored first, so a repeat after a lost connection or a restart can be told from a new one.
 */
export async function sendFeedDrafts(input: {
  readonly draftKeys: DraftKeys;
  readonly connected: boolean;
  readonly knowsRepeats: boolean;
  readonly send: (
    texts: readonly string[],
    requestId: string,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<boolean> {
  const { draftKeys } = input;
  const attempt = feedAttemptAtom(draftKeys[0]);
  if (appAtomRegistry.get(attempt)?.status === "sending") return false;
  if (!input.connected) {
    appAtomRegistry.set(attempt, { status: "offline" });
    return false;
  }
  const texts = draftTexts(draftKeys);
  const earlier = getComposerDraftSnapshot(draftKeys[0]).feedRequest;
  const request =
    earlier !== undefined && repeats(earlier, texts)
      ? earlier
      : { id: uuidv4(), texts, remembered: input.knowsRepeats };
  appAtomRegistry.set(attempt, { status: "sending" });
  setComposerDraftFeedRequest(draftKeys[0], request);
  // A phone that cannot store it still sends; only a restart in between then loses the warning.
  await flushComposerDrafts().catch(() => undefined);
  const result = await input.send(texts, request.id);
  if (result._tag === "Success") {
    // Only the very text that was sent goes. Anything typed or changed since is left alone.
    const unchanged = sameTexts(draftTexts(draftKeys), texts);
    if (unchanged) for (const key of draftKeys) setComposerDraftText(key, "");
    setComposerDraftFeedRequest(draftKeys[0], null);
    appAtomRegistry.set(attempt, null);
    return true;
  }
  const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
  const tag = tagOf(error);
  if (isChannelError(error) && error.reason === "request-mismatch") {
    // The id stands for something else there, so the next try asks first and takes a new one.
    setComposerDraftFeedRequest(draftKeys[0], { ...request, remembered: false });
    appAtomRegistry.set(attempt, null);
  } else if (NOT_SENT.has(tag)) {
    // This try never left, so an earlier one is all that may have arrived.
    setComposerDraftFeedRequest(draftKeys[0], earlier ?? null);
    appAtomRegistry.set(attempt, { status: "offline" });
  } else if (REFUSED.has(tag) && error instanceof Error) {
    // A server that knows repeats refuses only what it does not have.
    const known = input.knowsRepeats && request === earlier;
    setComposerDraftFeedRequest(draftKeys[0], known ? null : (earlier ?? null));
    appAtomRegistry.set(attempt, { status: "refused", message: `Not sent. ${error.message}` });
  } else {
    appAtomRegistry.set(attempt, null);
  }
  return false;
}
