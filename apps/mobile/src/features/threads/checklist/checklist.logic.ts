import {
  EnvironmentAuthorizationError,
  LIST_MAX_DEPTH,
  ThreadWorkspaceError,
  type ListItem,
  type ThreadListUpdateInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

type ListItemChange = ThreadListUpdateInput["changes"][number];

export type ChecklistOwnerFilter = "all" | "mine" | "agents";

export const CHECKLIST_FILTERS: ReadonlyArray<{
  readonly value: ChecklistOwnerFilter;
  readonly label: string;
  readonly accessibilityLabel: string;
}> = [
  { value: "all", label: "All", accessibilityLabel: "Show every item" },
  { value: "mine", label: "Mine", accessibilityLabel: "Show items you're responsible for" },
  { value: "agents", label: "Agents", accessibilityLabel: "Show items agents are responsible for" },
];

export interface ChecklistNode {
  readonly item: ListItem;
  readonly depth: number;
  /** Shown only because a descendant matches the filter. */
  readonly context: boolean;
  readonly children: ReadonlyArray<ChecklistNode>;
}

export const isClosedChecklistItem = (item: ListItem) =>
  item.state === "done" || item.state === "dropped";

export const CHECKLIST_STATE_LABEL: Record<ListItem["state"], string> = {
  open: "Open",
  done: "Done",
  dropped: "Dropped",
  handed_off: "Handed off",
};

export const checklistOwnerLabel = (owner: ListItem["owner"]) =>
  owner === "you" ? "You" : "Agent";

/** True when another level fits below an item at `depth`, counting roots as depth 0. */
export const canNestUnder = (depth: number) => depth < LIST_MAX_DEPTH - 1;

/**
 * The items as a tree in list order, keeping each item that passes the owner and closed filters
 * plus the ancestors that lead to one. An item whose parent is missing shows as a root.
 */
export function checklistTree(
  items: ReadonlyArray<ListItem>,
  options: { readonly filter: ChecklistOwnerFilter; readonly showClosed: boolean },
): ReadonlyArray<ChecklistNode> {
  const ids = new Set(items.map((item) => item.id));
  const childrenOf = new Map<string | null, ListItem[]>();
  for (const item of items) {
    const parentId =
      item.parentId !== null && item.parentId !== item.id && ids.has(item.parentId)
        ? item.parentId
        : null;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(item);
    else childrenOf.set(parentId, [item]);
  }
  const matches = (item: ListItem) =>
    (options.showClosed || !isClosedChecklistItem(item)) &&
    (options.filter === "all" || (options.filter === "mine") === (item.owner === "you"));
  const build = (
    parentId: string | null,
    depth: number,
    path: ReadonlySet<string>,
  ): ChecklistNode[] =>
    (childrenOf.get(parentId) ?? []).flatMap((item) => {
      if (path.has(item.id)) return [];
      const children = build(item.id, depth + 1, new Set(path).add(item.id));
      const matched = matches(item);
      return matched || children.length > 0
        ? [{ item, depth, context: !matched, children }]
        : [];
    });
  return build(null, 0, new Set());
}

/** "2 of 5 done", counting dropped items as finished too. */
export function checklistProgressLabel(items: ReadonlyArray<ListItem>): string | null {
  if (items.length === 0) return null;
  const closed = items.filter(isClosedChecklistItem).length;
  return `${closed} of ${items.length} done`;
}

/** Item text is one line on the server, so a pasted line break becomes a space. */
export const singleLineText = (text: string) => text.replace(/[\r\n]+/g, " ");

export type ChecklistSaveError = {
  readonly kind: "conflict" | "denied" | "failed";
  readonly message: string;
};

const isWorkspaceError = Schema.is(ThreadWorkspaceError);
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

/** Why a checklist write was refused, in words the sheet can show. */
export function classifyChecklistError(cause: unknown): ChecklistSaveError {
  if (isAuthorizationError(cause))
    return { kind: "denied", message: "This device can no longer edit this checklist." };
  if (isWorkspaceError(cause) && cause.code === "conflict")
    return {
      kind: "conflict",
      message: "The checklist changed while saving. It has been refreshed, so try again.",
    };
  const message =
    cause instanceof Error && cause.message.trim() !== ""
      ? cause.message
      : "Could not save the checklist.";
  return { kind: "failed", message };
}

export type ChecklistDraftTarget =
  | { readonly kind: "add"; readonly parent: ListItem | null }
  | { readonly kind: "edit"; readonly item: ListItem };

export interface ChecklistDraftFields {
  readonly text: string;
  readonly details: string;
  readonly owner: ListItem["owner"];
}

/** The change a draft writes, or null when an edit changes nothing. */
export function checklistDraftChange(
  target: ChecklistDraftTarget,
  fields: ChecklistDraftFields,
): ListItemChange | null {
  const text = singleLineText(fields.text).trim();
  if (target.kind === "add")
    return {
      text,
      owner: fields.owner,
      parentId: target.parent?.id ?? null,
      ...(fields.details.trim() === "" ? {} : { details: fields.details }),
    };
  const { item } = target;
  const change: ListItemChange = {
    id: item.id,
    ...(text === item.text ? {} : { text }),
    ...(fields.details === item.details ? {} : { details: fields.details }),
    ...(fields.owner === item.owner ? {} : { owner: fields.owner }),
  };
  return Object.keys(change).length > 1 ? change : null;
}

/**
 * Why the latest checklist makes a draft unsafe to save, or null. The workspace revision moves
 * with every write, such as an agent closing another item, so a save is refused only when the
 * item it edits, or the parent it adds under, changed since the draft began.
 */
export function checklistDraftBlocked(
  target: ChecklistDraftTarget,
  latest: ReadonlyArray<ListItem>,
): string | null {
  if (target.kind === "add") {
    if (target.parent === null) return null;
    const parentId = target.parent.id;
    return latest.some((item) => item.id === parentId)
      ? null
      : "The item you were adding under was removed elsewhere.";
  }
  const { item } = target;
  const current = latest.find((entry) => entry.id === item.id);
  if (current === undefined) return "This item was removed elsewhere after you started editing.";
  return current.text !== item.text ||
    current.details !== item.details ||
    current.owner !== item.owner
    ? "This item changed elsewhere after you started editing."
    : null;
}
