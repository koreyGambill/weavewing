import * as Schema from "effect/Schema";
import type { EnvironmentThreadShell } from "./models.ts";

/** How the sidebar sections its active threads. Pinned, Snoozed and Settled never change. */
export const SidebarGroupBy = Schema.Literals([
  "none",
  "named",
  "project",
  "computer",
  "provider",
  "model",
  "label",
]);
export type SidebarGroupBy = typeof SidebarGroupBy.Type;

export const SIDEBAR_GROUP_BY_LABEL: Record<SidebarGroupBy, string> = {
  none: "Ungrouped",
  named: "Folders",
  project: "Project",
  computer: "Computer",
  provider: "Provider",
  model: "Model",
  label: "Label",
};

/** How Active orders its threads: latest send first, or fixed in the order they arrived. */
export const SidebarThreadOrder = Schema.Literals(["recency", "fixed"]);
export type SidebarThreadOrder = typeof SidebarThreadOrder.Type;

export const SIDEBAR_THREAD_ORDER_LABEL: Record<SidebarThreadOrder, string> = {
  recency: "Recency",
  fixed: "Fixed",
};

export interface SidebarDerivedSection<T, Label extends string | null = string> {
  readonly key: string;
  readonly label: Label;
  readonly items: T[];
}

/**
 * Sections thread families by a key read from each family's head, so a fork stays under the
 * thread it came from. Sections and the families in them keep the order given.
 */
export function sectionSidebarFamilies<T, Label extends string | null>(
  families: ReadonlyArray<readonly T[]>,
  sectionOf: (head: T) => { readonly key: string; readonly label: Label },
): SidebarDerivedSection<T, Label>[] {
  const sections = new Map<string, SidebarDerivedSection<T, Label>>();
  for (const family of families) {
    const head = family[0];
    if (head === undefined) continue;
    const { key, label } = sectionOf(head);
    let section = sections.get(key);
    if (section === undefined) {
      section = { key, label, items: [] };
      sections.set(key, section);
    }
    section.items.push(...family);
  }
  return [...sections.values()];
}

/** Keeps visible forks beside their parent, with the newest family first. */
export function groupSidebarThreadFamilies<
  T extends Pick<EnvironmentThreadShell, "id" | "environmentId" | "projectId" | "lineage">,
>(threads: readonly T[]): Array<{ thread: T; depth: number }> {
  const keyOf = (thread: T) => `${thread.environmentId}:${thread.id}`;
  const byKey = new Map(threads.map((thread) => [keyOf(thread), thread]));
  const children = new Map<string, T[]>();
  const parentKeyOf = (thread: T): string | null => {
    if (thread.lineage.relationshipToParent !== "fork" || thread.lineage.parentThreadId === null)
      return null;
    const key = `${thread.environmentId}:${thread.lineage.parentThreadId}`;
    return byKey.get(key)?.projectId === thread.projectId ? key : null;
  };
  for (const thread of threads) {
    const parent = parentKeyOf(thread);
    if (parent === null) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(thread);
    children.set(parent, siblings);
  }
  const rows: Array<{ thread: T; depth: number }> = [];
  const emitted = new Set<string>();
  const append = (thread: T, depth: number) => {
    const key = keyOf(thread);
    if (emitted.has(key)) return;
    emitted.add(key);
    rows.push({ thread, depth });
    for (const child of children.get(key) ?? []) append(child, depth + 1);
  };
  // Input order carries recency (or pin order), so a recent fork raises its whole family.
  for (const thread of threads) {
    let root = thread;
    const visited = new Set<string>();
    for (;;) {
      const key = keyOf(root);
      if (visited.has(key)) break;
      visited.add(key);
      const parent = parentKeyOf(root);
      if (parent === null) break;
      root = byKey.get(parent)!;
    }
    append(root, 0);
  }
  return rows;
}

/** Lists the distinct labels in the thread catalog for a filter picker. */
export function sidebarThreadLabels(
  threads: readonly { readonly tags?: readonly string[] | undefined }[],
) {
  return [...new Set(threads.flatMap((thread) => thread.tags ?? []))].sort((a, b) =>
    a.localeCompare(b),
  );
}

export interface SidebarLabelSection<T> extends SidebarDerivedSection<T> {
  /** The label the section stands for; null where none of the threads' labels is a heading. */
  readonly heading: string | null;
}

/**
 * Sections each thread once, under the first heading it has, in the headings' order. Without any
 * chosen, every label is a heading, from A to Z. The rest come last, in the order given.
 */
export function sectionSidebarThreadLabels<T>(
  items: readonly T[],
  tagsOf: (item: T) => readonly string[] | undefined,
  chosen: readonly string[] = [],
): SidebarLabelSection<T>[] {
  const headings =
    chosen.length > 0
      ? [...new Set(chosen)]
      : sidebarThreadLabels(items.map((item) => ({ tags: tagsOf(item) })));
  const sections = new Map<string | null, T[]>(
    [...headings, null].map((heading) => [heading, []] as const),
  );
  const ranks = new Map(headings.map((heading, rank) => [heading, rank]));
  for (const item of items) {
    let first = headings.length;
    for (const tag of tagsOf(item) ?? []) first = Math.min(first, ranks.get(tag) ?? first);
    sections.get(headings[first] ?? null)!.push(item);
  }
  return [...sections].flatMap(([heading, items]) =>
    items.length === 0
      ? []
      : {
          key: heading === null ? "unlabeled" : `label:${heading}`,
          label: heading ?? (chosen.length > 0 ? "Other" : "Unlabeled"),
          heading,
          items,
        },
  );
}

/** Whether the user adding a label does something: the thread lacks it, or has it from an agent. */
export function canAddThreadLabel(
  thread: Pick<EnvironmentThreadShell, "tags" | "agentTags">,
  label: string,
) {
  return (
    thread.tags?.includes(label) !== true ||
    thread.agentTags?.some(({ tag }) => tag === label) === true
  );
}

/** The labels agents put on a thread, each with the name of the thread that did. */
export function agentThreadLabels(
  thread: Pick<EnvironmentThreadShell, "agentTags" | "environmentId">,
  threads: readonly Pick<EnvironmentThreadShell, "id" | "environmentId" | "title">[],
) {
  return (thread.agentTags ?? []).map(({ tag, threadId, at }) => ({
    label: tag,
    at,
    by:
      threads.find(
        ({ id, environmentId }) => id === threadId && environmentId === thread.environmentId,
      )?.title ?? "an agent",
  }));
}
