/** Every word of the filter appears somewhere in the row's fields, ignoring case. */
export function matchesToolFilter(
  fields: ReadonlyArray<string | null | undefined>,
  filter: string,
): boolean {
  const haystack = fields.filter(Boolean).join(" ").toLowerCase();
  return filter
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

export type LinkSort = "newest" | "oldest" | "service" | "link";
export type LinksTab = "all" | "ticket" | "pull-request" | "file";

interface LinkFields {
  readonly kind: Exclude<LinksTab, "all"> | "mark" | "thread";
  readonly service: string;
  readonly label: string;
  readonly added?: string | undefined;
  readonly search: ReadonlyArray<string | null | undefined>;
}

/** Search and filter intersect with the tab, then sort the visible rows together. */
export function selectLinks<Row extends LinkFields>(
  rows: ReadonlyArray<Row>,
  options: { tab: LinksTab; service: string; search: string; sort: LinkSort },
): Row[] {
  return rows
    .filter(
      (row) =>
        (options.tab === "all" || row.kind === options.tab) &&
        (options.service === "all" || row.service === options.service) &&
        matchesToolFilter([row.label, row.service, row.added, ...row.search], options.search),
    )
    .toSorted((left, right) => {
      switch (options.sort) {
        case "link":
          return left.label.localeCompare(right.label);
        case "service":
          return left.service.localeCompare(right.service) || left.label.localeCompare(right.label);
        case "newest":
        case "oldest":
          if (!left.added || !right.added) return Number(!left.added) - Number(!right.added);
          return (
            (Date.parse(right.added) - Date.parse(left.added)) *
            (options.sort === "newest" ? 1 : -1)
          );
      }
    });
}

export type ArtifactSort = "attention" | "updated" | "oldest" | "title";
export type ArtifactShow = "all" | "unanswered";

interface ArtifactFields {
  readonly id: string;
  readonly title: string;
  /** The latest version's body. */
  readonly content: string | undefined;
  /** When the latest version was written. */
  readonly updatedAt: string | undefined;
  readonly unanswered: number;
}

/**
 * The artifacts whose title, ID or latest body holds every word of the search, narrowed to those
 * with questions to answer when `show` asks, in the chosen order.
 */
export function selectArtifacts<Row extends ArtifactFields>(
  rows: ReadonlyArray<Row>,
  options: { search: string; show: ArtifactShow; sort: ArtifactSort },
): Row[] {
  const newestFirst = (left: Row, right: Row) =>
    (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "");
  return rows
    .filter(
      (row) =>
        (options.show === "all" || row.unanswered > 0) &&
        matchesToolFilter([row.title, row.id, row.content], options.search),
    )
    .toSorted((left, right) => {
      switch (options.sort) {
        case "attention":
          return right.unanswered - left.unanswered || newestFirst(left, right);
        case "updated":
          return newestFirst(left, right);
        case "oldest":
          return newestFirst(right, left);
        case "title":
          return left.title.localeCompare(right.title) || left.id.localeCompare(right.id);
      }
    });
}
