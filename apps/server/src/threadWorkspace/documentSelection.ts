import type { GroupId, GroupProjection, ScopedThreadRef } from "@weave/contracts";

export type Mode = "reference" | "summary" | "full";
export type Link = {
  groupId: GroupId;
  documentId: string;
  choice?: Mode | "detach";
  userPinned?: boolean;
  userChoice?: Mode | "detach";
};

export interface AuthorizedDocument {
  revision: string;
  text?: string;
  summary?: { revision: string; summaryRevision?: number; text: string };
}

export type RetainedDelivery = {
  documentId: string;
  revision: string;
  mode: Mode;
  summaryRevision?: number;
};
type Selection = {
  documentId: string;
  groups: GroupId[];
  requested: Mode;
  revision?: string;
  summaryRevision?: number;
  delivery?: "retained" | Mode;
  gap?: "missing" | "stale" | "oversized";
  text?: string;
};

const strength = { reference: 0, summary: 1, full: 2 };
const preference = { agent: 0, user: 1, pin: 2 };
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function eligibleGroups(projection: GroupProjection, source: ScopedThreadRef) {
  const groups = new Map(projection.groups.map((group) => [group.id, group]));
  const eligible = new Set<GroupId>();
  for (const { groupId, relation, thread } of projection.memberships) {
    if (
      relation !== "member" ||
      thread.threadId !== source.threadId ||
      thread.environmentId !== source.environmentId
    )
      continue;
    const member = groups.get(groupId);
    if (!member || member.kind === "group") continue;
    const path = new Set<GroupId>();
    const scopes = new Set([member.id]);
    let current = member;
    for (;;) {
      if (
        path.has(current.id) ||
        current.status === "paused" ||
        current.status === "done" ||
        current.status === "dropped"
      )
        break;
      path.add(current.id);
      if (current.kind === "initiative") scopes.add(current.id);
      if (current.parentId === null) {
        for (const scope of scopes) eligible.add(scope);
        break;
      }
      const parent = groups.get(current.parentId);
      if (!parent) break;
      current = parent;
    }
  }
  return eligible;
}

export function documentCandidates(input: {
  projection: GroupProjection;
  thread: ScopedThreadRef;
  links: readonly Link[];
}) {
  const eligible = eligibleGroups(input.projection, input.thread);
  const candidates = new Map<string, { groups: Set<GroupId>; priority: number; mode: Mode }>();
  for (const link of input.links) {
    const choice = link.userChoice ?? link.choice;
    if (!eligible.has(link.groupId) || (choice === "detach" && !link.userPinned)) continue;
    const mode = link.userPinned || !choice || choice === "detach" ? "full" : choice;
    const priority = link.userPinned
      ? preference.pin
      : link.userChoice === undefined
        ? preference.agent
        : preference.user;
    const entry = candidates.get(link.documentId) ?? {
      groups: new Set<GroupId>(),
      priority,
      mode,
    };
    entry.groups.add(link.groupId);
    if (
      priority > entry.priority ||
      (priority === entry.priority && strength[mode] > strength[entry.mode])
    ) {
      entry.priority = priority;
      entry.mode = mode;
    }
    candidates.set(link.documentId, entry);
  }

  return [...candidates]
    .sort(
      ([a, left], [b, right]) =>
        Number(right.priority === preference.pin) - Number(left.priority === preference.pin) ||
        strength[right.mode] - strength[left.mode] ||
        compare(a, b),
    )
    .map(([documentId, { groups, mode, priority }]) => ({
      documentId,
      groups: [...groups].sort(compare),
      requested: mode,
      pinned: priority === preference.pin,
    }));
}

type Candidate = ReturnType<typeof documentCandidates>[number];

export function deliverDocuments(
  candidates: readonly Candidate[],
  input: {
    documents: ReadonlyMap<string, AuthorizedDocument | "oversized">;
    retained: readonly RetainedDelivery[];
    bodyBudgetBytes: number;
  },
): Selection[] {
  let budget = Math.max(0, input.bodyBudgetBytes || 0);
  return candidates.map(({ pinned: _pinned, ...base }): Selection => {
    const { documentId, requested: mode } = base;
    const document = input.documents.get(documentId);
    if (!document) return { ...base, gap: "missing" };
    if (document === "oversized") return { ...base, gap: "oversized" };
    const summaryRevision = mode === "summary" ? document.summary?.summaryRevision : undefined;
    const current = {
      ...base,
      revision: document.revision,
      ...(summaryRevision === undefined ? {} : { summaryRevision }),
    };
    if (
      input.retained.some(
        (receipt) =>
          receipt.documentId === documentId &&
          receipt.revision === document.revision &&
          strength[receipt.mode] >= strength[mode] &&
          (mode !== "summary" ||
            (document.summary?.revision === document.revision &&
              receipt.summaryRevision === summaryRevision)),
      )
    ) {
      return { ...current, delivery: "retained" };
    }
    if (mode === "reference") return { ...current, delivery: mode };
    if (mode === "summary" && document.summary && document.summary.revision !== document.revision) {
      return { ...current, gap: "stale" };
    }
    const body = mode === "full" ? document.text : document.summary?.text;
    if (body === undefined) return { ...current, gap: "missing" };
    const bytes = Buffer.byteLength(body);
    if (bytes > budget) return { ...current, gap: "oversized" };
    budget -= bytes;
    return { ...current, delivery: mode, text: body };
  });
}

/** Select deliveries from authorized inputs. Supply receipts only for context retained by this session. */
export function selectDocuments(
  input: Parameters<typeof documentCandidates>[0] & Parameters<typeof deliverDocuments>[1],
): Selection[] {
  return deliverDocuments(documentCandidates(input), input);
}
