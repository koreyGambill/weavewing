import { EnvironmentId, GroupId } from "@weave/contracts";
import { safeDecodeURIComponent } from "@weave/shared/markdownLinks";
import * as Schema from "effect/Schema";

/** Names an arc, or a goal in it, as the side panel, a tile and the browser's history keep it. */
export type ArcSection = `initiative:${string}`;

/** What the arc page shows of an arc. A screen for one side at a time stays on the list for `list`. */
export type ArcView = { readonly kind: "list" | "summary" } | { readonly kind: "goal"; id: string };

export interface ArcPlace {
  /** Null when a link names only the arc; the first connected computer that holds it answers. */
  readonly environmentId: EnvironmentId | null;
  /** Null when the link holds no valid id. */
  readonly groupId: GroupId | null;
  readonly view: ArcView;
}

const isEnvironmentId = Schema.is(EnvironmentId);
const isGroupId = Schema.is(GroupId);
const SUMMARY = "summary";

export function arcSection(
  environmentId: EnvironmentId | null,
  groupId: string,
  view: ArcView = { kind: "list" },
  add = false,
): ArcSection {
  const shown = view.kind === "goal" ? view.id : view.kind === "summary" ? SUMMARY : "";
  const parts = [environmentId ?? "", groupId, String(add), shown].map(encodeURIComponent);
  return `initiative:${parts.join(":")}`;
}

/** The arc a side panel section names, without its request to add a goal, else null. */
export function arcOfSection(section: unknown): ArcSection | null {
  if (typeof section !== "string" || !section.startsWith("initiative:")) return null;
  const [, environment = "", group = "", , view = ""] = section.split(":");
  return group ? `initiative:${environment}:${group}:false:${view}` : null;
}

export function sectionAddsGoal(section: string | null) {
  return section?.startsWith("initiative:") === true && section.split(":")[3] === "true";
}

export function arcPlace(section: ArcSection): ArcPlace {
  const [, environment, group, , view] = section
    .split(":")
    .map((part) => safeDecodeURIComponent(part) ?? "");
  // A link whose computer is unreadable must not open an arc of the same id elsewhere.
  const valid = !environment || isEnvironmentId(environment);
  return {
    environmentId: isEnvironmentId(environment) ? environment : null,
    groupId: valid && isGroupId(group) ? group : null,
    view: !view
      ? { kind: "list" }
      : view === SUMMARY
        ? { kind: "summary" }
        : { kind: "goal", id: view },
  };
}
