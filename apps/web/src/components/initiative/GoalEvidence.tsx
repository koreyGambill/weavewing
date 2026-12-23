import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import {
  CommandId,
  TrackerLinkUrl,
  type EnvironmentId,
  type GoalCompletionRef,
  type GoalEvidenceReport,
  type GroupId,
} from "@weave/contracts";
import { Schema } from "effect";
import { useId, useState } from "react";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useSideToolPreferences } from "../SideToolFrame";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { Textarea } from "../ui/textarea";
import { ThreadLink } from "./GoalAssignments";
import { recordingTurnTarget } from "./goalHistory.logic";
import { RecordingTurnLink } from "./RecordingTurnLink";
import { RunningBuilds } from "./RunningBuilds";
import { groupHistory, useGoalMutation } from "./state";

const kinds = {
  implementation: "Implementation",
  review: "Review",
  test: "Test",
  landing: "Landing",
  release: "Release",
  install: "Install",
  other: "Other",
};
const results = {
  none: "No result",
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
  partial: "Partial",
};
const fields = [
  ["revision", "Revision"],
  ["destination", "Destination"],
  ["url", "Source link"],
] as const;

const isSourceUrl = Schema.is(TrackerLinkUrl);

function focusSummary(element: HTMLTextAreaElement | null) {
  element?.focus();
}

export function GoalEvidence({
  environmentId,
  initiativeId,
  evidenceFor,
  threads,
}: {
  environmentId: EnvironmentId;
  initiativeId: GroupId;
  evidenceFor: GoalCompletionRef;
  threads: readonly EnvironmentThreadShell[];
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const [form, setForm] = useState<{ draft: GoalEvidenceReport; commandId: CommandId } | null>(
    null,
  );
  const draft = form?.draft;
  function setDraft(value: GoalEvidenceReport | null) {
    setForm(value ? { draft: value, commandId: CommandId.make(randomUUID()) } : null);
  }
  const utc = useSideToolPreferences((state) => state.utc);
  const canRead = useAtomValue(groupHistory.permissionAtom(environmentId));
  const mutation = useGoalMutation(environmentId, form?.commandId);
  const beforeSequence = cursors.at(-1);
  const query = useEnvironmentQuery(
    open && canRead
      ? groupHistory({
          environmentId,
          input: {
            initiativeId,
            evidenceFor,
            limit: 20,
            ...(beforeSequence === undefined ? {} : { beforeSequence }),
          },
        })
      : null,
  );
  const page = query.error ? null : query.data;
  function matchesCompletion(ref: Partial<GoalCompletionRef> | undefined) {
    return (
      ref?.goalId === evidenceFor.goalId &&
      ref.completionSequence === evidenceFor.completionSequence
    );
  }
  const supported = canRead && matchesCompletion(page?.evidenceFor);
  const entries = supported
    ? (page?.entries.flatMap((entry) =>
        entry.evidence &&
        matchesCompletion(entry.evidence) &&
        entry.sequence > evidenceFor.completionSequence
          ? [{ ...entry, report: entry.evidence.report }]
          : [],
      ) ?? [])
    : [];
  const canWrite = supported && mutation.allowed && !query.isPending;
  const canStart = canWrite && !draft && !mutation.pending;

  const superseded =
    draft?.correctsSequence !== undefined &&
    supported &&
    entries.some(
      (entry) => entry.sequence === draft.correctsSequence && entry.correctedBySequence != null,
    );
  const invalidLink = draft?.url?.trim() && !isSourceUrl(draft.url.trim());
  const canSave =
    open && canWrite && !mutation.pending && !superseded && !invalidLink && !!draft?.summary.trim();
  async function save() {
    if (!canSave || !draft) return;
    const { correctsSequence, kind, result } = draft;
    const saved = await mutation.change({
      type: "group.add-evidence",
      groupId: evidenceFor.goalId,
      initiativeId,
      completionSequence: evidenceFor.completionSequence,
      report: {
        kind,
        ...(result ? { result } : {}),
        ...(draft.revision?.trim() ? { revision: draft.revision.trim() } : {}),
        ...(draft.destination?.trim() ? { destination: draft.destination.trim() } : {}),
        ...(draft.url?.trim() ? { url: draft.url.trim() } : {}),
        summary: draft.summary.trim(),
        ...(correctsSequence === undefined ? {} : { correctsSequence }),
      },
    });
    if (!saved) return;
    setDraft(null);
    if (beforeSequence === undefined) query.refresh();
    else setCursors([]);
  }

  return (
    <div className="space-y-1">
      <Button
        size="xs"
        variant="ghost"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        Evidence
      </Button>
      <section id={id} aria-label="Evidence" hidden={!open} className="space-y-1">
        {open && (
          <>
            <RunningBuilds
              reports={entries.flatMap(({ sequence, occurredAt, report, correctedBySequence }) =>
                report.revision
                  ? [{ sequence, occurredAt, revision: report.revision, correctedBySequence }]
                  : [],
              )}
            />
            {!canRead ? (
              <p>Evidence requires history read access.</p>
            ) : query.error ? (
              <p role="alert">Could not load evidence.</p>
            ) : !page ? (
              <p role="status">Loading evidence…</p>
            ) : !supported ? (
              <p>Evidence is unavailable on this server.</p>
            ) : entries.length === 0 ? (
              <p>No evidence reported.</p>
            ) : null}
            {canRead && (
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={query.isPending || mutation.pending}
                  onClick={query.refresh}
                >
                  Refresh evidence
                </Button>
                {supported && mutation.allowed && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canStart}
                    onClick={() => setDraft({ kind: "other", summary: "" })}
                  >
                    Add evidence
                  </Button>
                )}
              </div>
            )}
            {draft && (
              <form
                className="space-y-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void save();
                }}
              >
                <label className="block" htmlFor={`${id}-summary`}>
                  {draft.correctsSequence === undefined
                    ? "Evidence summary"
                    : `Correction to entry #${draft.correctsSequence}`}
                </label>
                <Textarea
                  id={`${id}-summary`}
                  ref={focusSummary}
                  size="sm"
                  rows={2}
                  maxLength={2000}
                  required
                  disabled={mutation.pending}
                  value={draft.summary}
                  onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
                />
                <details className="space-y-1">
                  <summary className="cursor-pointer">Details (optional)</summary>
                  <fieldset disabled={mutation.pending} className="space-y-1">
                    <div className="flex flex-wrap gap-1">
                      <Select
                        items={kinds}
                        value={draft.kind}
                        onValueChange={(kind) => kind && setDraft({ ...draft, kind })}
                      >
                        <SelectTrigger aria-label="Evidence type">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          {Object.entries(kinds).map(([key, label]) => (
                            <SelectItem key={key} value={key}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      <Select<keyof typeof results>
                        items={results}
                        value={draft.result ?? "none"}
                        onValueChange={(result) => {
                          if (!result) return;
                          const { result: _previous, ...rest } = draft;
                          setDraft(result === "none" ? rest : { ...rest, result });
                        }}
                      >
                        <SelectTrigger aria-label="Reported result">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          {Object.entries(results).map(([key, label]) => (
                            <SelectItem key={key} value={key}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    {fields.map(([key, label]) => (
                      <label key={key} className="block">
                        {label}
                        <Input
                          size="compact"
                          maxLength={key === "url" ? 512 : 256}
                          value={draft[key] ?? ""}
                          onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                        />
                      </label>
                    ))}
                  </fieldset>
                </details>
                {invalidLink && <p role="alert">Use an HTTP or HTTPS source link.</p>}
                {superseded && (
                  <p role="alert">
                    This entry changed. Check the latest evidence before correcting it.
                  </p>
                )}
                <div className="flex flex-wrap gap-1">
                  <Button size="xs" type="submit" disabled={!canSave}>
                    {mutation.pending ? "Saving…" : "Save evidence"}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={mutation.pending}
                    onClick={() => {
                      setDraft(null);
                      mutation.clearError();
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                {mutation.error && <p role="alert">{mutation.error}</p>}
              </form>
            )}
            {entries.length > 0 && (
              <ol className="divide-y divide-border">
                {entries.map((entry) => {
                  const { sequence, occurredAt, actor, report, correctedBySequence } = entry;
                  const turn = recordingTurnTarget(entry, threads);
                  const source =
                    actor.kind === "thread"
                      ? threads.find(
                          (thread) =>
                            thread.environmentId === actor.environmentId &&
                            thread.id === actor.threadId,
                        )
                      : undefined;
                  return (
                    <li key={sequence} className="space-y-1 py-2 wrap-anywhere">
                      <div className="flex flex-wrap items-baseline gap-x-1">
                        <span>#{sequence} · Reported by</span>
                        {actor.kind === "thread" && source ? (
                          <ThreadLink thread={actor} title={source.title} />
                        ) : (
                          <span>
                            {actor.kind === "thread"
                              ? "an agent"
                              : actor.kind === "user"
                                ? "a user"
                                : "the system"}
                          </span>
                        )}
                        {turn && (
                          <>
                            <span aria-hidden>·</span>
                            <RecordingTurnLink {...turn} />
                          </>
                        )}
                        <span aria-hidden>·</span>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <time dateTime={occurredAt}>
                                {new Date(occurredAt).toLocaleString(
                                  undefined,
                                  utc ? { timeZone: "UTC", timeZoneName: "short" } : undefined,
                                )}
                              </time>
                            }
                          />
                          <TooltipPopup>{new Date(occurredAt).toISOString()}</TooltipPopup>
                        </Tooltip>
                      </div>
                      <p className="whitespace-pre-wrap text-foreground">{report.summary}</p>
                      <p className="capitalize">
                        {report.kind}
                        {report.result && ` · ${report.result}`}
                      </p>
                      {report.revision && <p>Revision {report.revision}</p>}
                      {report.destination && <p>Destination {report.destination}</p>}
                      {report.url && isSourceUrl(report.url) && (
                        <a
                          className="underline"
                          href={new URL(report.url).href}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {report.url}
                        </a>
                      )}
                      {report.correctsSequence !== undefined && (
                        <p>Corrects entry #{report.correctsSequence}</p>
                      )}
                      {correctedBySequence != null && (
                        <p>Corrected by entry #{correctedBySequence}</p>
                      )}
                      {mutation.allowed && correctedBySequence == null && (
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={`Correct entry #${sequence}`}
                          disabled={!canStart}
                          onClick={() => setDraft({ ...report, correctsSequence: sequence })}
                        >
                          Correct entry
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
            {(beforeSequence !== undefined || (supported && page?.nextBeforeSequence != null)) && (
              <div className="flex flex-wrap gap-1">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={beforeSequence === undefined || !!draft || query.isPending}
                  onClick={() => setCursors(cursors.slice(0, -1))}
                >
                  Newer evidence
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={
                    !supported || page?.nextBeforeSequence == null || !!draft || query.isPending
                  }
                  onClick={() => {
                    if (page?.nextBeforeSequence != null)
                      setCursors([...cursors, page.nextBeforeSequence]);
                  }}
                >
                  Older evidence
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
