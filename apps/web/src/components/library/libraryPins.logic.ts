import type { ScopedLibraryEntry } from "@weave/client-runtime/state/library";
import {
  type EnvironmentId,
  type LibraryPin,
  type LibraryPinnedThing,
  type ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";

import { matchesToolFilter } from "../threadToolFilters.logic";
import { type ChosenRange, withinRange } from "./indexedLinks.logic";
import { type LibraryItem, type OwnThing, ownKind, type ShownKind } from "./libraryItems.logic";

export interface ShownPin {
  readonly environmentId: EnvironmentId;
  readonly pin: LibraryPin;
  /** Its computer, while that cannot be reached. */
  readonly offline: string | null;
}

/** The computer's id and the thing's key, by which a pinned thing is not listed a second time. */
export const pinnedName = (environmentId: EnvironmentId, key: string) => `${environmentId} ${key}`;

const ownKey = (own: OwnThing, pullRequestKey: (url: string) => string | null) => {
  if (own.kind === "ticket") return `ticket:${own.label}`;
  if (own.kind === "thread") return own.key;
  const target = own.copyValue ?? own.label;
  const pullRequest = pullRequestKey(target);
  return pullRequest === null ? `url:${target}` : `pull-request:${pullRequest}`;
};

/** What a pin of this keeps, and the computer that keeps it. Its time is empty where none is known. */
export function pinnable<Own extends OwnThing>(
  { entry, own }: LibraryItem<Own>,
  here: ScopedThreadRef,
  title: string,
  pullRequestKey: (url: string) => string | null,
): { readonly environmentId: EnvironmentId; readonly thing: LibraryPinnedThing } {
  if (entry === undefined) {
    const kind = ownKind(own);
    return {
      environmentId: here.environmentId,
      thing: {
        key: ownKey(own, pullRequestKey),
        kind: kind === "document" ? "artifact" : kind,
        title,
        at: own.added ?? "",
        threadId:
          kind === "thread" ? ThreadId.make(own.key.slice("thread:".length)) : here.threadId,
        ...(kind === "thread" ? {} : { target: kind === "ticket" ? own.label : own.copyValue }),
      },
    };
  }
  const { key, kind, at, threadId, messageId, artifactId, attachmentId, target, range } = entry;
  return {
    environmentId: entry.environmentId,
    thing: { key, kind, title, at, threadId, messageId, artifactId, attachmentId, target, range },
  };
}

export const pinKind = ({ kind }: Pick<LibraryPin, "kind">): ShownKind =>
  kind === "artifact" || kind === "page" ? "document" : kind;

export const entryOfPin = ({ environmentId, pin }: ShownPin): ScopedLibraryEntry | undefined => {
  const { kind } = pin;
  return kind === "thread" ? undefined : { ...pin, kind, environmentId };
};

/** The pins a search leaves, this thread's before those everywhere. */
export const shownPins = (
  pins: ReadonlyArray<ShownPin>,
  {
    text,
    kinds,
    unanswered,
    range,
  }: {
    readonly text: string;
    readonly kinds: ReadonlyArray<ShownKind>;
    readonly unanswered: boolean;
    readonly range: ChosenRange;
  },
): ReadonlyArray<ShownPin> =>
  pins
    .filter(
      ({ pin }) =>
        (kinds.length === 0 || kinds.includes(pinKind(pin))) &&
        (!unanswered || (pin.unansweredQuestions ?? 0) > 0) &&
        withinRange(pin.at, range) &&
        matchesToolFilter([pin.title, pin.target, pin.threadTitle], text),
    )
    .toSorted(
      (left, right) => Number(left.pin.pinnedIn === null) - Number(right.pin.pinnedIn === null),
    );
