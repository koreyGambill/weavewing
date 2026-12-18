import type { ListItem } from "@weave/contracts";

/** Skip historical agent ancestors for display, leaving stored links and depth limits intact. */
export function personalTodos(items: readonly ListItem[]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  return items
    .filter((item) => item.owner === "you")
    .map((item) => {
      const seen = new Set([item.id]);
      let parent = item.parentId ? byId.get(item.parentId) : undefined;
      while (parent?.owner === "agent" && !seen.has(parent.id)) {
        seen.add(parent.id);
        parent = parent.parentId ? byId.get(parent.parentId) : undefined;
      }
      const parentId = parent && !seen.has(parent.id) ? parent.id : null;
      return parentId === item.parentId ? item : { ...item, parentId };
    });
}
