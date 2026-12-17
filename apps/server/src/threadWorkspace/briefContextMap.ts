import { ListLink, type ThreadWorkspace } from "@weave/contracts";
import * as Schema from "effect/Schema";

const MAX_WORK = 30;
const MAX_LINKS = 30;
const MAX_ARTIFACTS = 20;
const MAX_QUESTIONS = 10;
const MAX_TEXT = 200;

const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

const linkKey = (link: typeof ListLink.Type) => `${link.type}:${link.target}`;

/**
 * Where a thread's handoff context lives, derived on read from its saved workspace. Artifacts and
 * the list are this thread's own records; every other link is a label as saved, never fetched.
 */
export const BriefContextMap = Schema.Struct({
  basis: Schema.String,
  openWork: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      ref: Schema.optional(Schema.String),
      text: Schema.String,
      state: Schema.Literals(["open", "handed_off"]),
      owner: Schema.Literals(["agent", "you"]),
      links: Schema.Array(Schema.String),
    }),
  ),
  links: Schema.Array(
    Schema.Struct({
      ...ListLink.fields,
      status: Schema.Literals(["current", "missing", "unverified"]).annotate({
        description:
          "current: an artifact of this thread; missing: an artifact link with no such artifact; unverified: a saved label not checked live.",
      }),
      version: Schema.optional(Schema.Int),
      title: Schema.optional(Schema.String),
      citedBy: Schema.Array(Schema.String),
    }),
  ),
  artifacts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      format: Schema.Literals(["markdown", "html"]),
      version: Schema.Int,
      updatedAt: Schema.String,
      unansweredQuestions: Schema.Int,
    }),
  ),
  openQuestions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      prompt: Schema.String,
      state: Schema.Literals(["open", "deferred"]),
      goalId: Schema.optional(Schema.String),
    }),
  ),
  omitted: Schema.optional(
    Schema.Struct({
      openWork: Schema.Int,
      links: Schema.Int,
      artifacts: Schema.Int,
      openQuestions: Schema.Int,
    }),
  ),
});
export type BriefContextMap = typeof BriefContextMap.Type;

const BASIS =
  "Derived from this thread's saved list, artifacts and questions when read. Artifact versions are current. Ticket, thread, PR and URL links are labels as saved, not checked: read one before relying on its state. Sources named only in the brief, such as documents, are not listed here.";

/**
 * The context map for a thread's brief: its open work, the sources that work links, its artifacts
 * by version and the questions still waiting on the user. Deterministic for one saved revision,
 * and bounded, so a long list cannot crowd out the brief.
 */
export const briefContextMap = (
  workspace: Pick<ThreadWorkspace, "items" | "artifacts" | "questions">,
): BriefContextMap => {
  const active = workspace.items.flatMap((item) =>
    item.state === "open" || item.state === "handed_off" ? [{ ...item, state: item.state }] : [],
  );
  const work = active.map((item) => ({
    id: item.id,
    ...(item.ref === undefined ? {} : { ref: item.ref }),
    text: clip(item.text),
    state: item.state,
    owner: item.owner,
    links: item.links.map(linkKey),
  }));
  const artifacts = new Map(workspace.artifacts.map((artifact) => [artifact.id, artifact]));
  const linked = new Map<string, { link: typeof ListLink.Type; citedBy: Array<string> }>();
  for (const item of active) {
    for (const link of item.links) {
      const entry = linked.get(linkKey(link)) ?? { link, citedBy: [] };
      if (!entry.citedBy.includes(item.id)) entry.citedBy.push(item.id);
      linked.set(linkKey(link), entry);
    }
  }
  const links = [...linked.entries()]
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, { link, citedBy }]) => {
      if (link.type !== "artifact") return { ...link, status: "unverified" as const, citedBy };
      const artifact = artifacts.get(link.target);
      const latest = artifact?.versions.at(-1);
      return artifact === undefined || latest === undefined
        ? { ...link, status: "missing" as const, citedBy }
        : {
            ...link,
            status: "current" as const,
            version: latest.version,
            title: latest.title,
            citedBy,
          };
    });
  const artifactEntries = workspace.artifacts.flatMap((artifact) => {
    const latest = artifact.versions.at(-1);
    return latest === undefined
      ? []
      : [
          {
            id: artifact.id,
            title: latest.title,
            format: latest.format,
            version: latest.version,
            updatedAt: latest.createdAt,
            unansweredQuestions: latest.questions.filter(
              (question) => !latest.answers[question.id]?.submittedAt,
            ).length,
          },
        ];
  });
  const questions = workspace.questions.flatMap((question) =>
    question.state === "open" || question.state === "deferred"
      ? [
          {
            id: question.id,
            prompt: clip(question.prompt),
            state: question.state,
            ...(question.targetGroupId === undefined ? {} : { goalId: question.targetGroupId }),
          },
        ]
      : [],
  );
  const omitted = {
    openWork: Math.max(0, work.length - MAX_WORK),
    links: Math.max(0, links.length - MAX_LINKS),
    artifacts: Math.max(0, artifactEntries.length - MAX_ARTIFACTS),
    openQuestions: Math.max(0, questions.length - MAX_QUESTIONS),
  };
  return {
    basis: BASIS,
    openWork: work.slice(0, MAX_WORK),
    links: links.slice(0, MAX_LINKS),
    // The newest artifacts are the likeliest to matter to the next session.
    artifacts: artifactEntries.slice(-MAX_ARTIFACTS),
    openQuestions: questions.slice(0, MAX_QUESTIONS),
    ...(Object.values(omitted).some((count) => count > 0) ? { omitted } : {}),
  };
};
