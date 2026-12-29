import type { ScopedLibraryEntry } from "@weave/client-runtime/state/library";
import {
  type EnvironmentId,
  type LibraryPin,
  type LibraryPinKind,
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
  readonly away: Away | null;
}

/** Why a computer cannot be asked now, so its pins are only remembered: in a word, and with its name. */
interface Away {
  readonly short: string;
  readonly full: string;
}

/**
 * A computer's pins as it answers now, or as it last did. Like the threads saved from it, they stay
 * while it is offline, turns down the sign-in or refuses to be read, and say so.
 */
export function pinsNow(
  answer:
    | { readonly refused: boolean; readonly pins: ReadonlyArray<LibraryPin> | null }
    | undefined,
  kept: ReadonlyArray<LibraryPin>,
  label: string,
): { readonly pins: ReadonlyArray<LibraryPin>; readonly away: Away | null } {
  if (answer === undefined)
    return { pins: kept, away: { short: "Offline", full: `${label} is offline` } };
  if (answer.refused)
    return { pins: kept, away: { short: "No access", full: `No access to ${label}` } };
  return { pins: answer.pins ?? kept, away: null };
}

/** The computer's id and the thing's key, by which a pinned thing is not listed a second time. */
export const pinnedName = (environmentId: EnvironmentId, key: string) => `${environmentId} ${key}`;

/** One key for a thing, whether the thread lists it, the search found it, or both. */
function identityOf(
  kind: LibraryPinKind,
  key: string,
  target: string | undefined,
  pullRequestKey: (url: string) => string | null,
): string {
  if (target === undefined) return key;
  switch (kind) {
    case "ticket":
      return `ticket:${target}`;
    case "link":
    case "pull-request": {
      const request = pullRequestKey(target);
      if (request !== null) return `pull-request:${request}`;
      return `url:${(URL.parse(target)?.href ?? target).replace(/\/+$/u, "")}`;
    }
    default:
      return key;
  }
}

/** What a pin of this keeps, and the computer that keeps it. Its time is empty where none is known. */
export function pinnable<Own extends OwnThing>(
  { entry, own }: LibraryItem<Own>,
  here: ScopedThreadRef,
  title: string,
  pullRequestKey: (url: string) => string | null,
): { readonly environmentId: EnvironmentId; readonly thing: LibraryPinnedThing } {
  if (entry === undefined) {
    const shown = ownKind(own);
    const kind = shown === "document" ? "artifact" : shown;
    const target =
      kind === "thread" ? undefined : kind === "ticket" ? own.label : (own.copyValue ?? own.label);
    return {
      environmentId: here.environmentId,
      thing: {
        key: identityOf(kind, own.key, target, pullRequestKey),
        kind,
        title,
        at: own.added ?? "",
        threadId:
          kind === "thread" ? ThreadId.make(own.key.slice("thread:".length)) : here.threadId,
        ...(target === undefined ? {} : { target }),
      },
    };
  }
  const { key, kind, at, threadId, messageId, artifactId, attachmentId, target, range } = entry;
  return {
    environmentId: entry.environmentId,
    thing: {
      key: identityOf(kind, key, target, pullRequestKey),
      kind,
      title,
      at,
      threadId,
      messageId,
      artifactId,
      attachmentId,
      target,
      range,
    },
  };
}

export const pinKind = ({ kind }: Pick<LibraryPin, "kind">): ShownKind =>
  kind === "artifact" || kind === "page" ? "document" : kind;

export const entryOfPin = ({ environmentId, pin }: ShownPin): ScopedLibraryEntry | undefined => {
  const { kind } = pin;
  return kind === "thread" ? undefined : { ...pin, kind, environmentId };
};

/** The pins a search leaves: this thread's, then those everywhere, each with the last pinned first. */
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
      (left, right) =>
        Number(left.pin.pinnedIn === null) - Number(right.pin.pinnedIn === null) ||
        (left.pin.pinnedAt < right.pin.pinnedAt
          ? 1
          : left.pin.pinnedAt > right.pin.pinnedAt
            ? -1
            : 0),
    );
