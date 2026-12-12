import { withoutInvisibleCharacters } from "@weave/contracts";

const MAX_GOAL_NAME_CHARS = 80;

function formatGoalName(name: string): string {
  const singleLine = withoutInvisibleCharacters(name).replaceAll(/\s+/g, " ").trim();
  const chars = Array.from(singleLine);
  const capped =
    chars.length > MAX_GOAL_NAME_CHARS
      ? `${chars
          .slice(0, MAX_GOAL_NAME_CHARS - 1)
          .join("")
          .trimEnd()}…`
      : singleLine;
  return JSON.stringify(capped);
}

export function renderStaleGoalContext(names: ReadonlyArray<string>): string {
  if (names.length === 0) return "";
  const shown = names.slice(0, 3).map(formatGoalName).join(", ");
  const more = names.length > 3 ? `, and ${names.length - 3} more` : "";
  return `Refresh or confirm stale goal notes for ${shown}${more}.`;
}
