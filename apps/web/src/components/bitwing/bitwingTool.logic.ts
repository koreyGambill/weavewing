import type { BitwingGroup } from "@weave/contracts";
import type { WingToolsView } from "@weave/client-runtime/state/server";

export type BitwingTab = "thread" | "groups" | "tickets";

const CLOSED = new Set(["done", "cancelled"]);

function isClosedStatus(status: string): boolean {
  return CLOSED.has(status);
}

/** One badge color per Bitwing status, matching the Links view's open and closed colors. */
export function statusBadge(status: string) {
  const label = status.replaceAll("_", " ");
  switch (status) {
    case "in_flight":
      return { label, variant: "info" as const };
    case "ready":
      return { label, variant: "info-outline" as const };
    case "done":
      return { label, variant: "success" as const };
    case "cancelled":
      return { label, variant: "secondary" as const };
    default:
      return { label, variant: "outline" as const };
  }
}

function matches(search: string, ...values: ReadonlyArray<string | undefined>): boolean {
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = values.filter(Boolean).join(" ").toLowerCase();
  return terms.every((term) => text.includes(term));
}

export interface GroupRow {
  readonly group: BitwingGroup;
  readonly depth: number;
}

/**
 * Groups in tree order with their depth. Closed groups are left out unless asked for, and their
 * shown descendants move up a level. A search shows only matching groups, flat.
 */
export function groupRows(
  groups: ReadonlyArray<BitwingGroup>,
  options: { readonly includeClosed: boolean; readonly search: string },
): ReadonlyArray<GroupRow> {
  const shown = (group: BitwingGroup) => options.includeClosed || !isClosedStatus(group.status);
  if (options.search.trim()) {
    return groups
      .filter((group) => shown(group) && matches(options.search, group.key, group.title))
      .map((group) => ({ group, depth: 0 }));
  }
  const keys = new Set(groups.map((group) => group.key));
  const children = new Map<string | undefined, BitwingGroup[]>();
  for (const group of groups) {
    const parent = group.parent && keys.has(group.parent) ? group.parent : undefined;
    children.set(parent, [...(children.get(parent) ?? []), group]);
  }
  const rows: GroupRow[] = [];
  const visit = (parent: string | undefined, depth: number) => {
    for (const group of children.get(parent) ?? []) {
      if (shown(group)) rows.push({ group, depth });
      visit(group.key, shown(group) ? depth + 1 : depth);
    }
  };
  visit(undefined, 0);
  return rows;
}

/** Whether a ticket's key or title contains every search term. */
export function ticketMatches(
  ticket: { readonly key: string; readonly title?: string | undefined },
  search: string,
): boolean {
  return matches(search, ticket.key, ticket.title);
}

/**
 * Why the panel cannot show this environment's Bitwing, or null when it can. Every state but
 * Bitwing found and on stops the panel from reading.
 */
export function bitwingUnavailableReason(view: WingToolsView, permitted: boolean): string | null {
  if (!permitted || view.kind === "denied") {
    return "This connection cannot read Bitwing on this environment.";
  }
  switch (view.kind) {
    case "loading":
      return "Checking Bitwing on this environment…";
    case "unsupported":
      return "This environment's server is too old for the Bitwing panel. Update it to use Bitwing here.";
    case "unreachable":
      return "Could not check Bitwing on this environment. Check the connection and try again.";
    case "ready":
      switch (view.status.bitwing.state) {
        case "on":
          switch (view.status.bitwing.ledger?.state) {
            case undefined:
            case "approved":
              return null;
            case "needs-approval":
              return "Weavewing's own Bitwing waits for you to allow it to open this computer's ledger. Allow it in Settings, Tools, Wing tools.";
            case "blocked":
              return "Weavewing's own Bitwing cannot tell which ledger it would open, so it stays unused.";
            case "missing":
              return "Weavewing's own Bitwing has no ledger on this computer yet. Create one in Settings, Tools, Wing tools.";
          }
        case "off":
          return "Bitwing is turned off on this environment. Turn it on in Settings, Tools, Wing tools.";
        case "missing":
          return "Bitwing is not installed on this environment's computer.";
      }
  }
}
