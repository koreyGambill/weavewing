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
