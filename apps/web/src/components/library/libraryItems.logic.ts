import { type ScopedLibraryEntry } from "@weave/client-runtime/state/library";
import type { LibraryCountsInput, LibraryKind } from "@weave/contracts";

import { matchesToolFilter } from "../threadToolFilters.logic";
import { type ChosenRange, withinRange } from "./indexedLinks.logic";

/** The kinds the Library names. A rendered page counts as a document. */
export type ShownKind =
  | "document"
  | "picture"
  | "file"
  | "link"
  | "pull-request"
  | "ticket"
  | "thread";

const LIBRARY_KINDS: { readonly [Kind in ShownKind]: ReadonlyArray<LibraryKind> } = {
  document: ["artifact", "page"],
  picture: ["picture"],
  file: ["file"],
  link: ["link"],
  "pull-request": ["pull-request"],
  ticket: ["ticket"],
  // Related threads come from the thread itself, not from the search.
  thread: [],
};
export const SHOWN_KINDS = Object.keys(LIBRARY_KINDS) as ReadonlyArray<ShownKind>;

/** What to ask the servers for, with none chosen meaning every kind. */
export const searchedKinds = (kinds: ReadonlyArray<ShownKind>) =>
  (kinds.length === 0 ? SHOWN_KINDS : kinds).flatMap((kind) => LIBRARY_KINDS[kind]);

export const countOf = (counts: { readonly [Kind in LibraryKind]: number }, kind: ShownKind) =>
  LIBRARY_KINDS[kind].reduce((total, one) => total + counts[one], 0);

/** Something a thread itself lists, whether or not a message names it. */
export interface OwnThing {
  readonly key: string;
  readonly kind: "ticket" | "pull-request" | "mark" | "file" | "thread";
  readonly label: string;
  readonly added?: string | undefined;
  readonly search: ReadonlyArray<string | null | undefined>;
  readonly copyValue?: string | undefined;
}

export type LibraryItem<Own extends OwnThing> =
  | { readonly id: string; readonly entry: ScopedLibraryEntry; readonly own: Own | undefined }
  | { readonly id: string; readonly entry: undefined; readonly own: Own };

const OWN_KIND: { readonly [Kind in OwnThing["kind"]]: ShownKind } = {
  ticket: "ticket",
  "pull-request": "pull-request",
  mark: "link",
  file: "file",
  thread: "thread",
};
export const ownKind = (own: OwnThing) => OWN_KIND[own.kind];

/** What the servers count beside the mentions, each once however it is known. */
export const countedToo = (own: ReadonlyArray<OwnThing>): NonNullable<LibraryCountsInput["also"]> =>
  own.flatMap((thing) => {
    const kind = ownKind(thing);
    const target = kind === "ticket" ? thing.label : thing.copyValue;
    return target !== undefined && (kind === "ticket" || kind === "pull-request" || kind === "link")
      ? [{ kind, target }]
      : [];
  });

const withoutSlash = (url: string) => url.replace(/\/+$/u, "");

const entryNames = ({ kind, target, pullRequest }: ScopedLibraryEntry): ReadonlyArray<string> =>
  pullRequest
    ? [`${pullRequest.host}/${pullRequest.repository}#${pullRequest.number}`.toLowerCase()]
    : target === undefined
      ? []
      : [kind === "ticket" ? `ticket:${target}` : withoutSlash(target)];

/**
 * The search's rows with what the thread itself lists. A thing in both is one row, which keeps the
 * search's place. The rest goes in by its time, as far down as the search has come: past that point a
 * later page may still name it. What has no time ends the list.
 */
export function libraryItems<Own extends OwnThing>(
  rows: ReadonlyArray<ScopedLibraryEntry>,
  own: ReadonlyArray<Own>,
  {
    rowId,
    pullRequestKey,
    text,
    kinds,
    range,
    oldest,
    complete,
  }: {
    readonly rowId: (entry: ScopedLibraryEntry) => string;
    readonly pullRequestKey: (url: string) => string | null;
    readonly text: string;
    readonly kinds: ReadonlyArray<ShownKind>;
    readonly range: ChosenRange;
    readonly oldest: boolean;
    /** Every row the search finds is in `rows`. */
    readonly complete: boolean;
  },
): ReadonlyArray<LibraryItem<Own>> {
  const ownNames = (thing: Own): ReadonlyArray<string> => {
    if (thing.kind === "ticket") return [`ticket:${thing.label}`];
    if (thing.copyValue === undefined) return [];
    const pullRequest = pullRequestKey(thing.copyValue);
    return [...(pullRequest === null ? [] : [pullRequest]), withoutSlash(thing.copyValue)];
  };
  const byName = new Map(own.flatMap((thing) => ownNames(thing).map((name) => [name, thing])));
  const used = new Set<Own>();
  const items: LibraryItem<Own>[] = rows.map((entry) => {
    const known = entryNames(entry).flatMap((name) => byName.get(name) ?? [])[0];
    if (known) used.add(known);
    return { id: rowId(entry), entry, own: known };
  });
  const alone = own.filter(
    (thing) =>
      !used.has(thing) &&
      (kinds.length === 0 || kinds.includes(ownKind(thing))) &&
      withinRange(thing.added, range) &&
      matchesToolFilter([thing.label, thing.copyValue, ...thing.search], text),
  );
  for (const thing of alone) {
    const { added } = thing;
    const place =
      added === undefined
        ? -1
        : items.findIndex(({ entry, own }) => {
            const at = entry?.at ?? own?.added;
            return at === undefined || (oldest ? at > added : at < added);
          });
    const item = { id: `own:${thing.key}`, entry: undefined, own: thing };
    if (place !== -1) items.splice(place, 0, item);
    else if (complete) items.push(item);
  }
  return items;
}

const isWebUrl = (value: string) => /^https?:/i.test(value);

/**
 * Where a thing is: its site, repository or folder, and its whole address or path. Null where its
 * title says so already.
 */
export function placeOf(
  kind: ShownKind,
  title: string,
  target: string | undefined,
  repository?: string | undefined,
): { readonly short: string; readonly full: string } | null {
  if (target === undefined || kind === "ticket" || kind === "thread") return null;
  const short = isWebUrl(target)
    ? (repository ?? URL.parse(target)?.hostname.replace(/^www\./u, ""))
    : kind === "file" || kind === "picture"
      ? /^(.*)[\\/]/u.exec(target)?.[1]?.replace(/^$/u, "/")
      : undefined;
  return short === undefined || title.startsWith(short) ? null : { short, full: target };
}

/**
 * A thing as one line: a Markdown link for what is on the web, a ticket's ID with its title, or a
 * name with its path.
 */
export function copyLine(title: string, target: string | undefined, ticketTitle?: string): string {
  const name = title.replace(/\s+/gu, " ").trim();
  if (target === undefined) return name;
  if (isWebUrl(target)) {
    const address = target.replace(
      /[()<>\s]/gu,
      (char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
    );
    return `[${name.replace(/[\\[\]]/gu, "\\$&")}](${address})`;
  }
  if (ticketTitle !== undefined) return `${target}: ${ticketTitle}`;
  return target.endsWith(name) ? target : `${name}: ${target}`;
}
