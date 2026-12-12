export function renderStaleGoalContext(names: ReadonlyArray<string>): string {
  if (names.length === 0) return "";
  const shown = names
    .slice(0, 3)
    .map((name) => JSON.stringify(name))
    .join(", ");
  const more = names.length > 3 ? `, and ${names.length - 3} more` : "";
  return `Refresh or confirm stale goal notes for ${shown}${more}.`;
}
