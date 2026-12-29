import { useAtomValue } from "@effect/atom-react";
import { ChannelId, EnvironmentId, type Channel } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { composerDraftsAtom, ensureComposerDraftsLoaded } from "../../state/use-composer-drafts";
import {
  feedAnswerDraftKey,
  feedAttemptAtom,
  feedPostDraftKeys,
  typeFeedDraft,
  useFeedDraft,
} from "./feedSending";

/** A text that waits in a channel: a new post, or an answer to the post of that id. */
export interface UnsentFeedText {
  readonly environmentId: EnvironmentId;
  readonly channelId: Channel["id"];
  readonly page: "new" | number;
  readonly text: string;
}

const KEY = /^(.+):feed-(answer|post-title|post-text):([^:]+)(?::(\d+))?$/;

/** What was typed for channels and has not arrived, read from the drafts it is kept in. */
export function unsentFeedTexts(
  drafts: Readonly<Record<string, { readonly text: string }>>,
): readonly UnsentFeedText[] {
  const found = new Map<string, UnsentFeedText>();
  for (const [key, { text }] of Object.entries(drafts)) {
    const [, environment, kind, channel, post] = KEY.exec(key) ?? [];
    if (environment === undefined || channel === undefined || text.trim() === "") continue;
    const page = kind === "answer" ? Number(post) : "new";
    const place = `${environment}:${channel}:${page}`;
    const other = found.get(place)?.text;
    found.set(place, {
      environmentId: EnvironmentId.make(environment),
      channelId: ChannelId.make(channel),
      page,
      text:
        other === undefined
          ? text
          : (kind === "post-title" ? [text, other] : [other, text]).join("\n\n"),
    });
  }
  return [...found.values()];
}

/** The drafts of a waiting text; the first one stands for its sending. */
const draftKeysOf = ({ environmentId, channelId, page }: UnsentFeedText) =>
  page === "new"
    ? feedPostDraftKeys(environmentId, channelId)
    : ([feedAnswerDraftKey(environmentId, channelId, page)] as const);

const unsentFeedTextsAtom = Atom.make((get) =>
  // One on its way is neither sent nor left behind.
  unsentFeedTexts(get(composerDraftsAtom)).filter(
    (unsent) => get(feedAttemptAtom(draftKeysOf(unsent)[0]))?.status !== "sending",
  ),
).pipe(Atom.withLabel("mobile:feed:unsent"));

export function useUnsentFeedTexts() {
  const unsent = useAtomValue(unsentFeedTextsAtom);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts loading the stored drafts on first use
  useEffect(() => {
    ensureComposerDraftsLoaded();
  }, []);
  return unsent;
}

/** Null for a text that surely has not arrived; `safe` when a repeat cannot appear twice. */
export const useMayHaveArrived = (unsent: UnsentFeedText) =>
  useFeedDraft(draftKeysOf(unsent), { connected: false, knowsRepeats: true }).mayHaveArrived;

export function deleteUnsentFeedText(unsent: UnsentFeedText) {
  const keys = draftKeysOf(unsent);
  for (const key of keys) typeFeedDraft(keys, key, "");
}
