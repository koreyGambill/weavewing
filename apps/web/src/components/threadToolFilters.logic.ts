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
