import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { EnvironmentId, GroupId, ScopedThreadRef } from "@weave/contracts";

import type { ViewSectionId } from "../../components/ToolSidebar.logic";
import { useToolSidebarStore } from "../../toolSidebarStore";

const THREAD_SECTION = "thread-map:thread:";
const INITIATIVE_SECTION = "thread-map:initiative:";
// Builds before thread targets named an initiative `thread-map:<environment>:<group>`.
const LEGACY_INITIATIVE_SECTION = "thread-map:";

/** What the Workmap panel should focus: an initiative's row or one thread on the map. */
export type WorkmapTarget =
  | { readonly kind: "initiative"; readonly key: string }
  | { readonly kind: "thread"; readonly key: string };

function showWorkmap(section: ViewSectionId) {
  useToolSidebarStore.getState().dispatch({ type: "show", view: "thread-map", section });
}

/** The side panel section that targets an initiative's row. */
export function initiativeSection(
  environmentId: EnvironmentId,
  initiativeId: GroupId,
): ViewSectionId {
  return `${INITIATIVE_SECTION}${environmentId}:${initiativeId}`;
}

/** The side panel section that selects one thread on the map. */
export function threadSection(ref: ScopedThreadRef): ViewSectionId {
  return `${THREAD_SECTION}${scopedThreadKey(ref)}`;
}

/** Opens the Workmap beside the current page, scrolled to an initiative's row. */
export function openInitiativeInWorkmap(environmentId: EnvironmentId, initiativeId: GroupId) {
  showWorkmap(initiativeSection(environmentId, initiativeId));
}

/** Opens the Workmap beside the current page with one thread selected and scrolled into view. */
export function openThreadInWorkmap(ref: ScopedThreadRef) {
  showWorkmap(threadSection(ref));
}

/** Archived, deleted and side-chat threads never appear on the Workmap, so nothing offers them. */
export function canOpenThreadInWorkmap(
  thread: Pick<EnvironmentThreadShell, "archivedAt" | "deletedAt" | "lineage">,
): boolean {
  return (
    thread.archivedAt === null && thread.deletedAt === null && thread.lineage.sideChat !== true
  );
}

/** The target a Workmap side panel section names, or undefined for any other section. */
export function workmapTarget(section: ViewSectionId | null): WorkmapTarget | undefined {
  if (section?.startsWith(THREAD_SECTION)) {
    return { kind: "thread", key: section.slice(THREAD_SECTION.length) };
  }
  if (section?.startsWith(INITIATIVE_SECTION)) {
    return { kind: "initiative", key: section.slice(INITIATIVE_SECTION.length) };
  }
  if (section?.startsWith(LEGACY_INITIATIVE_SECTION)) {
    return { kind: "initiative", key: section.slice(LEGACY_INITIATIVE_SECTION.length) };
  }
  return undefined;
}
