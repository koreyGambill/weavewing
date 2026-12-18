import {
  THREAD_QUESTION_LIST_LIMIT,
  GroupMembershipRelation,
  ListLink,
  type Group,
  type GroupTrackerLink,
  type GroupId,
  type GroupProjection,
  type ScopedThreadRef,
  type ThreadWorkspace,
} from "@weave/contracts";
import { questionTargetIsInactive } from "../waitingItems/waitingContext.ts";
import * as Schema from "effect/Schema";

/** The most UTF-8 bytes the serialized map may take, so a long list cannot crowd out the brief. */
export const BRIEF_CONTEXT_MAP_MAX_BYTES = 16_000;
const MAX_WORK = 30;
const MAX_LINKS = 30;
const MAX_ITEM_LINKS = 8;
const MAX_ARTIFACTS = 20;
const MAX_QUESTIONS = 10;
const MAX_TEXT = 200;
// IDs and link targets are never shortened, since a cut one names nothing; longer ones are left out.
const MAX_REF_BYTES = 512;
// Room kept for `omitted`, whose counts are known only once every section is placed.
const OMITTED_RESERVE_BYTES = 256;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Shortens text to MAX_TEXT code points, never splitting a surrogate pair. */
const clip = (text: string) => {
  const head = Array.from(text.slice(0, MAX_TEXT * 2));
  return head.length > MAX_TEXT || head.join("").length < text.length
    ? `${head.slice(0, MAX_TEXT - 1).join("")}…`
    : text;
};

const listable = (ref: string) => Buffer.byteLength(ref) <= MAX_REF_BYTES;

const linkKey = (link: typeof ListLink.Type) => `${link.type}:${link.target}`;

const OpenWork = Schema.Struct({
  id: Schema.String,
  ref: Schema.optional(Schema.String),
  text: Schema.String,
  state: Schema.Literals(["open", "handed_off"]),
  owner: Schema.Literals(["agent", "you"]),
  links: Schema.Array(Schema.String),
  moreLinks: Schema.optional(Schema.Int).annotate({
    description: "How many of this item's links are not listed; list_read returns them.",
  }),
});
const LinkEntry = Schema.Struct({
  ...ListLink.fields,
  status: Schema.Literals(["current", "missing", "unverified"]).annotate({
    description:
      "current: an artifact of this thread; missing: an artifact link with no such artifact; unverified: a saved label not checked live.",
  }),
  version: Schema.optional(Schema.Int),
  title: Schema.optional(Schema.String),
  citedBy: Schema.Array(Schema.String),
});
const ArtifactEntry = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  format: Schema.Literals(["markdown", "html"]),
  version: Schema.Int,
  updatedAt: Schema.String,
  unansweredQuestions: Schema.Int,
});
const QuestionEntry = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  targetGroupId: Schema.optional(Schema.String),
});
const GoalEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["goal", "initiative"]),
  lead: Schema.Boolean,
  relation: Schema.optional(GroupMembershipRelation),
  status: Schema.NullOr(Schema.String),
  detail: Schema.optional(Schema.String),
  tickets: Schema.Array(
    Schema.Struct({
      tracker: Schema.String,
      key: Schema.String,
      url: Schema.optional(Schema.String),
    }),
  ),
});
type SourceGoal = Pick<Group, "id" | "name" | "status" | "statusReason" | "notes"> & {
  readonly kind: "goal" | "initiative";
  readonly trackerLinks: ReadonlyArray<
    Pick<GroupTrackerLink, "tracker" | "target" | "key" | "url">
  >;
};

type SourceRelationship = SourceGoal & {
  readonly lead: boolean;
  readonly relation?: GroupMembershipRelation;
};

export function sourceGroupContext(projection: GroupProjection, source: ScopedThreadRef) {
  const matches = (thread: ScopedThreadRef) =>
    thread.threadId === source.threadId && thread.environmentId === source.environmentId;
  const memberships = new Map(
    projection.memberships
      .filter(({ thread }) => matches(thread))
      .map(({ groupId, relation }) => [groupId, relation]),
  );
  const index = new Map(projection.groups.map((group) => [group.id, group]));
  const relationships: SourceRelationship[] = [];
  for (const group of projection.groups) {
    const lead = group.leadThread !== null && matches(group.leadThread);
    const relation = memberships.get(group.id);
    if (group.kind !== "group" && (lead || relation !== undefined)) {
      const { id, kind, name, status, statusReason, notes, trackerLinks } = group;
      relationships.push({
        id,
        kind,
        name,
        status,
        ...(statusReason === undefined ? {} : { statusReason }),
        notes,
        trackerLinks,
        lead,
        ...(relation === undefined ? {} : { relation }),
      });
    }
  }
  return {
    relationships,
    questionTargetIsActive: (id: GroupId) => {
      const target = index.get(id);
      return (
        target !== undefined && target.kind !== "group" && !questionTargetIsInactive(target, index)
      );
    },
  };
}

export type SourceGroupContext = ReturnType<typeof sourceGroupContext>;

const Omitted = Schema.Struct({
  openWork: Schema.Int,
  links: Schema.Int,
  artifacts: Schema.Int,
  openQuestions: Schema.Int,
  goals: Schema.optional(Schema.Int),
  readWith: Schema.Array(Schema.String),
}).annotate({
  description:
    "Entries left out to keep the map within its size budget, or whose ID or link is too long to list whole. readWith suggests follow-up tools. Their own result limits still apply.",
});

/**
 * Where a thread's handoff context lives, derived on read from its saved workspace. Artifacts and
 * the list are this thread's own records; every other link is a label as saved, never fetched.
 */
export const BriefContextMap = Schema.Struct({
  basis: Schema.String,
  openWork: Schema.Array(OpenWork),
  links: Schema.Array(LinkEntry),
  artifacts: Schema.Array(ArtifactEntry),
  openQuestions: Schema.Array(QuestionEntry),
  goals: Schema.optional(Schema.Array(GoalEntry)),
  omitted: Schema.optional(Omitted),
});
export type BriefContextMap = typeof BriefContextMap.Type;

const LINK_GUIDANCE =
  "Keep each link's target exactly as saved, including any prefix such as thread: in the ID. Open and recent work first. Artifact versions are current. Ticket, thread, PR and URL links are not checked. Read the source before relying on its state.";
const BASIS = `${LINK_GUIDANCE} targetGroupId is a saved initiative or goal reference. Snoozed questions and sources named only in the brief are omitted. question_list shows at most the newest ${THREAD_QUESTION_LIST_LIMIT} open or deferred questions and may miss older ones.`;
const BASIS_WITHOUT_QUESTIONS = `${LINK_GUIDANCE} Questions require question access on the calling thread. Sources named only in the brief are not listed.`;

type Work = typeof OpenWork.Type;
type Link = Omit<typeof LinkEntry.Type, "citedBy"> & { citedBy: Array<string> };
const newestFirst = (left: string, right: string) => (left < right ? 1 : left > right ? -1 : 0);

/** Takes entries in order while each fits what is left of `budget`; returns them and the bytes used. */
const fill = <A>(entries: ReadonlyArray<A>, max: number, budget: number) => {
  const kept: Array<A> = [];
  let used = 0;
  for (const entry of entries) {
    if (kept.length === max) break;
    const cost = bytes(entry) + 1;
    if (used + cost > budget) continue;
    kept.push(entry);
    used += cost;
  }
  return { kept, used };
};

/**
 * The context map for a thread's brief: its open work, the sources that work links, its artifacts
 * by version and, for the thread's own read, the questions waiting on the user. Deterministic for
 * one saved revision, and its JSON stays within BRIEF_CONTEXT_MAP_MAX_BYTES. Questions are left
 * out unless `includeQuestions`, which requires the same access as question_list.
 */
export const briefContextMap = (
  workspace: Pick<ThreadWorkspace, "items" | "artifacts" | "questions">,
  {
    includeQuestions,
    groups = null,
  }: { readonly includeQuestions: boolean; readonly groups?: SourceGroupContext | null },
): BriefContextMap => {
  const basis = [
    includeQuestions ? BASIS : BASIS_WITHOUT_QUESTIONS,
    groups === null
      ? "Initiative and goal information could not be read."
      : "Initiative and goal relationships and statuses are saved values. Member and watches describe membership. Lead is recorded separately. Tickets are saved references.",
    ...(includeQuestions
      ? ["Questions with paused, closed, missing or unavailable targets are omitted."]
      : []),
  ].join(" ");
  let budget =
    BRIEF_CONTEXT_MAP_MAX_BYTES -
    bytes({ basis, openWork: [], links: [], artifacts: [], openQuestions: [] }) -
    OMITTED_RESERVE_BYTES;

  const relationships = groups?.relationships ?? [];
  const goalEntries = relationships
    .filter(({ id }) => listable(id))
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .map(({ id, name, status, statusReason, notes, trackerLinks, kind, lead, relation }) => {
      const detail =
        status === "paused" || status === "blocked"
          ? statusReason
          : status === "done"
            ? notes.trim()
            : undefined;
      return {
        id,
        name: clip(name),
        kind,
        lead,
        ...(relation === undefined ? {} : { relation }),
        status,
        ...(detail ? { detail: clip(detail) } : {}),
        tickets: trackerLinks.flatMap(({ target, tracker, key, url }) =>
          target === "ticket" && listable(key) && listable(tracker)
            ? [{ tracker, key, ...(url !== undefined && listable(url) ? { url } : {}) }]
            : [],
        ),
      };
    });
  const indexedGoals = fill(goalEntries, MAX_LINKS, BRIEF_CONTEXT_MAP_MAX_BYTES / 4);
  budget -= indexedGoals.used + bytes({ goals: [] });
  const waiting = includeQuestions
    ? workspace.questions
        .filter(
          (question) =>
            question.state === "open" &&
            (question.targetGroupId === undefined ||
              groups?.questionTargetIsActive(question.targetGroupId) === true),
        )
        .toReversed()
    : [];
  const questions = fill(
    waiting.flatMap((question) =>
      listable(question.id) &&
      (question.targetGroupId === undefined || listable(question.targetGroupId))
        ? [
            {
              id: question.id,
              prompt: clip(question.prompt),
              ...(question.targetGroupId === undefined
                ? {}
                : { targetGroupId: question.targetGroupId }),
            },
          ]
        : [],
    ),
    MAX_QUESTIONS,
    Math.min(budget, BRIEF_CONTEXT_MAP_MAX_BYTES / 4),
  );
  budget -= questions.used;

  const byArtifact = new Map(workspace.artifacts.map((artifact) => [artifact.id, artifact]));
  // Newest edit first. A write moves the artifact it versions to the end, so a later place breaks ties.
  const artifactEntries = workspace.artifacts
    .flatMap((artifact, index) => {
      const latest = artifact.versions.at(-1);
      return latest === undefined || !listable(artifact.id)
        ? []
        : [
            {
              index,
              entry: {
                id: artifact.id,
                title: clip(latest.title),
                format: latest.format,
                version: latest.version,
                updatedAt: latest.createdAt,
                unansweredQuestions: latest.questions.filter(
                  (question) => !latest.answers[question.id]?.submittedAt,
                ).length,
              },
            },
          ];
    })
    .toSorted(
      (left, right) =>
        newestFirst(left.entry.updatedAt, right.entry.updatedAt) || right.index - left.index,
    )
    .map(({ entry }) => entry);
  const unlistedArtifacts = workspace.artifacts.filter(
    (artifact) => artifact.versions.length > 0 && !listable(artifact.id),
  ).length;
  const artifacts = fill(
    artifactEntries,
    MAX_ARTIFACTS,
    Math.min(budget, BRIEF_CONTEXT_MAP_MAX_BYTES / 4),
  );
  budget -= artifacts.used;

  const linkEntry = (link: typeof ListLink.Type, citer: string): Link => {
    if (link.type !== "artifact") return { ...link, status: "unverified", citedBy: [citer] };
    const latest = byArtifact.get(link.target)?.versions.at(-1);
    return latest === undefined
      ? { ...link, status: "missing", citedBy: [citer] }
      : {
          ...link,
          status: "current",
          version: latest.version,
          title: clip(latest.title),
          citedBy: [citer],
        };
  };
  const recency = (item: ThreadWorkspace["items"][number]) =>
    item.userChangedAt !== undefined && item.userChangedAt > item.createdAt
      ? item.userChangedAt
      : item.createdAt;
  // Open work before handed-off work, then the most recently created or changed.
  const active = workspace.items
    .flatMap((item, index) =>
      item.state === "open" || item.state === "handed_off"
        ? [{ item, state: item.state, index, at: recency(item) }]
        : [],
    )
    .toSorted(
      (left, right) =>
        (left.state === "open" ? 0 : 1) - (right.state === "open" ? 0 : 1) ||
        newestFirst(left.at, right.at) ||
        left.index - right.index,
    );
  const allLinks = new Set(active.flatMap(({ item }) => item.links.map(linkKey)));
  const links = new Map<string, Link>();
  const work: Array<Work> = [];
  let skippedWork = 0;
  for (const { item, state } of active) {
    if (
      work.length === MAX_WORK ||
      !listable(item.id) ||
      (item.ref !== undefined && !listable(item.ref))
    ) {
      skippedWork += 1;
      continue;
    }
    const keys = new Map(item.links.map((link) => [linkKey(link), link]));
    const base = {
      id: item.id,
      ...(item.ref === undefined ? {} : { ref: item.ref }),
      text: clip(item.text),
      state,
      owner: item.owner,
    };
    const citation = bytes(item.id) + 1;
    let cost = bytes({ ...base, links: [], moreLinks: keys.size }) + 1;
    if (cost > budget) {
      skippedWork += 1;
      continue;
    }
    const listed: Array<string> = [];
    const added: Array<Link> = [];
    for (const [key, link] of keys) {
      if (listed.length === MAX_ITEM_LINKS || !listable(link.target)) continue;
      const existing = links.has(key);
      if (!existing && links.size + added.length === MAX_LINKS) continue;
      const entry = existing ? undefined : linkEntry(link, item.id);
      const extra = bytes(key) + 1 + (entry === undefined ? citation : bytes(entry) + 1);
      if (cost + extra > budget) continue;
      cost += extra;
      listed.push(key);
      if (entry !== undefined) added.push(entry);
    }
    budget -= cost;
    for (const key of listed) links.get(key)?.citedBy.push(item.id);
    for (const entry of added) links.set(linkKey(entry), entry);
    work.push({
      ...base,
      links: listed,
      ...(listed.length < keys.size ? { moreLinks: keys.size - listed.length } : {}),
    });
  }

  const counts = {
    openWork: skippedWork,
    links: allLinks.size - links.size,
    artifacts: artifactEntries.length - artifacts.kept.length + unlistedArtifacts,
    openQuestions: waiting.length - questions.kept.length,
  };
  const omittedGoals = relationships.length - indexedGoals.kept.length;
  const readWith = [
    ...(omittedGoals > 0 ? ["weave_thread_read"] : []),
    ...(counts.openWork > 0 || counts.links > 0 || work.some((entry) => entry.moreLinks)
      ? ["list_read"]
      : []),
    ...(counts.artifacts > 0 ? ["artifact_list"] : []),
    ...(counts.openQuestions > 0 ? ["question_list"] : []),
  ];
  return {
    basis,
    openWork: work,
    links: [...links.values()],
    artifacts: artifacts.kept,
    openQuestions: questions.kept,
    ...(indexedGoals.kept.length > 0 ? { goals: indexedGoals.kept } : {}),
    ...(readWith.length > 0
      ? { omitted: { ...counts, ...(omittedGoals > 0 ? { goals: omittedGoals } : {}), readWith } }
      : {}),
  };
};
