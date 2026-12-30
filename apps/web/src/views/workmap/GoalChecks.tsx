import { ExactTime } from "~/components/ExactTime";
import {
  GoalCheckId,
  GoalCheckKind,
  GoalCheckStatus,
  MAX_GOAL_CHECKS,
  MAX_SOURCE_CHECK_SNAPSHOTS,
  TrackerLinkUrl,
  type EnvironmentId,
  type GoalCheck,
  type GoalCheckInput,
  type GoalCheckRecordInput,
  type Group,
  type GroupId,
  type SourceCheckSnapshot,
} from "@weave/contracts";
import { Schema } from "effect";
import { CheckIcon, CircleIcon, ClockIcon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { ThreadLink } from "../../components/initiative/GoalAssignments";
import { useGoalMutation } from "../../components/initiative/state";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { randomUUID } from "../../lib/utils";
import { GoalCheckStarters } from "./GoalCheckStarters";
import { WorkmapEvidence } from "./WorkmapEvidence";
import { TestReportDetails, TestReportEditor } from "./WorkmapTestReport";

const kinds = {
  implementation: "Implementation",
  test: "Testing",
  review: "Code review",
  security: "Security review",
  docs: "Documentation",
  landing: "Landing",
  verification: "Verification",
  other: "Custom",
};
const outcomes = {
  pending: { label: "Pending", icon: CircleIcon, color: "text-muted-foreground" },
  running: { label: "In progress", icon: ClockIcon, color: "text-primary" },
  passed: { label: "Passed", icon: CheckIcon, color: "text-success" },
  failed: { label: "Failed", icon: XIcon, color: "text-destructive" },
  waived: { label: "Waived", icon: MinusIcon, color: "text-warning" },
  skipped: { label: "Skipped", icon: MinusIcon, color: "text-muted-foreground" },
};
const isEvidenceUrl = Schema.is(TrackerLinkUrl);
type Draft = { record?: GoalCheck; id: GoalCheckId };

function Outcome({ status }: { status: GoalCheckStatus }) {
  const { icon: Icon, label, color } = outcomes[status];
  return (
    <span className={`inline-flex items-center gap-1.5 ${color}`}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {label}
    </span>
  );
}

function Recorder({
  label,
  actor,
  at,
  source = false,
}: {
  label: string;
  actor: GoalCheck["recordedBy"];
  at: string;
  source?: boolean;
}) {
  return (
    <p className="text-xs text-muted-foreground">
      {label}{" "}
      {actor.kind === "thread" ? (
        source ? (
          <>
            agent thread <code>{actor.threadId}</code> ({actor.environmentId})
          </>
        ) : (
          <ThreadLink thread={actor} title="Agent thread" />
        )
      ) : actor.kind === "user" ? (
        "a user"
      ) : (
        "the system"
      )}{" "}
      ·{" "}
      <Tooltip>
        <TooltipTrigger render={<time dateTime={at}>{formatRelativeTimeLabel(at)}</time>} />
        <TooltipPopup>
          <ExactTime at={at} />
        </TooltipPopup>
      </Tooltip>
    </p>
  );
}

function CheckFacts({ check, source = false }: { check: GoalCheck; source?: boolean }) {
  return (
    <>
      {check.attemptOutcome === "inconclusive" && (
        <div>
          <p className="font-medium">Last attempt · Inconclusive</p>
          <p className="whitespace-pre-wrap">{check.attemptReason}</p>
          {source && check.attemptVersion !== undefined && (
            <p className="text-xs text-muted-foreground">Attempt version {check.attemptVersion}</p>
          )}
          {check.attemptRecording && (
            <Recorder label="Attempt recorded by" {...check.attemptRecording} source={source} />
          )}
        </div>
      )}
      {check.summary && <p className="whitespace-pre-wrap">{check.summary}</p>}
      {check.reason && (
        <p className="whitespace-pre-wrap">
          <strong>{check.status === "waived" ? "Waiver reason" : "Reason"}</strong> · {check.reason}
        </p>
      )}
      {!!check.findings?.length && (
        <div>
          <h5 className="font-medium">Reported findings</h5>
          <ul className="list-disc space-y-1 ps-5">
            {check.findings.map((finding, index, findings) => (
              <li
                key={JSON.stringify([
                  finding,
                  findings.slice(0, index).filter((prior) => prior === finding).length,
                ])}
              >
                {finding}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(check.revision || check.url) && (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {check.revision && (
            <span>
              Revision <code className="text-xs">{check.revision}</code>
            </span>
          )}
          {check.url &&
            (source ? (
              <span>Evidence URL · {check.url}</span>
            ) : (
              <a
                className="text-primary underline"
                href={check.url}
                target="_blank"
                rel="noreferrer"
              >
                Open evidence
              </a>
            ))}
        </div>
      )}
    </>
  );
}

function CheckRecording({ check, source = false }: { check: GoalCheck; source?: boolean }) {
  return (
    <>
      <Recorder
        label={check.attemptOutcome || check.testReport ? "Requirement recorded by" : "Recorded by"}
        actor={check.recordedBy}
        at={check.recordedAt}
        source={source}
      />
      {check.testReport && (
        <div className="space-y-1">
          <TestReportDetails report={check.testReport} currentRevision={check.revision} />
          {check.reportRecording && (
            <Recorder label="Report attached by" {...check.reportRecording} source={source} />
          )}
        </div>
      )}
    </>
  );
}

function SourceChecks({ snapshot }: { snapshot: SourceCheckSnapshot }) {
  const [open, setOpen] = useState(false);
  const relay = snapshot.relayedBy;
  const sameLabel =
    relay?.label === snapshot.sourceLabel && relay.environmentId !== snapshot.sourceEnvironmentId;
  const suffix = (id: string) => {
    if (!sameLabel) return "";
    const length =
      relay.environmentId.slice(-8) === snapshot.sourceEnvironmentId.slice(-8) ? id.length : 8;
    return " (" + id.slice(-length) + ")";
  };
  return (
    <details
      className="min-w-0 rounded-md border p-2 text-xs wrap-anywhere"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
        Checks from {snapshot.sourceLabel}
        {suffix(snapshot.sourceEnvironmentId)}
        <span className="font-normal text-muted-foreground">
          {" · "}
          <time dateTime={snapshot.capturedAt}>{formatRelativeTimeLabel(snapshot.capturedAt)}</time>
        </span>
        {relay && (
          <span className="block font-normal">
            Relayed by {relay.label}
            {suffix(relay.environmentId)}
          </span>
        )}
      </summary>
      {open && (
        <>
          <p className="mt-1 text-muted-foreground">
            Captured{" "}
            <time dateTime={snapshot.capturedAt}>
              <ExactTime at={snapshot.capturedAt} />
            </time>
            {" · Source only · Verify separately here"}
          </p>
          <ul className="mt-2 divide-y">
            {snapshot.checks.map((check) => (
              <li key={check.id} className="py-2">
                <details>
                  <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
                    <span className="font-medium">{check.title}</span>
                    {" · "}
                    <Outcome status={check.status} />
                    {check.withdrawn && " · Withdrawn"}
                  </summary>
                  <div className="mt-2 space-y-2">
                    <p className="text-muted-foreground">
                      {kinds[check.kind]} · Version {check.version}
                    </p>
                    <CheckFacts check={check} source />
                    <CheckRecording check={check} source />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}

/** Shows the goal’s recorded checks and edits them through the goal command boundary. */
export function GoalChecks({
  environmentId,
  initiativeId,
  goal,
  allowCheckStarters = true,
}: {
  environmentId: EnvironmentId;
  initiativeId: GroupId;
  goal: Group;
  allowCheckStarters?: boolean;
}) {
  const mutation = useGoalMutation(environmentId);
  const panelId = useId();
  const [selected, setSelected] = useState<GoalCheckId | null>(null);
  const [reportDraft, setReportDraft] = useState<GoalCheck | null>(null);
  const [attemptDraft, setAttemptDraft] = useState<GoalCheck | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const checks = (goal.checks ?? []).filter((check) => !check.withdrawn);
  const withdrawn = (goal.checks ?? []).filter((check) => check.withdrawn);
  const currentCheck = checks.find((item) => item.id === selected);
  const check = currentCheck ?? attemptDraft ?? reportDraft;
  const staleReport =
    reportDraft !== null && (!mutation.allowed || currentCheck?.version !== reportDraft.version);
  const eligibleForAttempt =
    (goal.status === null || goal.status === "active") &&
    check?.status === "pending" &&
    (check.kind === "review" || check.kind === "security");
  const staleAttempt =
    attemptDraft !== null &&
    (!mutation.allowed || !eligibleForAttempt || currentCheck?.version !== attemptDraft.version);
  const decisions = goal.decisions ?? [];
  const busy = mutation.pending;
  const remaining = MAX_GOAL_CHECKS - (goal.checks?.length ?? 0);
  const canAdd = mutation.allowed && remaining > 0;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [withdrawnHistory, setWithdrawnHistory] = useState<GoalCheckId | null>(null);
  const editing =
    (mutation.allowed && draft !== null) || attemptDraft !== null || reportDraft !== null;
  const currentDraft = goal.checks?.find((item) => item.id === draft?.id);
  const stale = draft !== null && (currentDraft?.version ?? 0) !== (draft.record?.version ?? 0);

  function select(id: GoalCheckId | null) {
    setHistoryOpen(false);
    setReportDraft(null);
    setAttemptDraft(null);
    mutation.clearError();
    setDraft(null);
    setSelected(id);
  }

  function record(id: GoalCheckId, version: number, input: typeof GoalCheckRecordInput.Type) {
    return mutation.change({
      type: "group.record-check",
      groupId: goal.id,
      checkId: id,
      expectedVersion: version,
      check: input,
    });
  }

  async function addTemplate(steps: readonly Pick<GoalCheckInput, "title" | "kind">[]) {
    await mutation.change(
      ...steps.map((step) => ({
        type: "group.record-check" as const,
        groupId: goal.id,
        checkId: GoalCheckId.make(randomUUID()),
        expectedVersion: 0,
        check: { ...step, status: "pending" as const },
      })),
    );
  }

  return (
    <section aria-label="Goal checks" aria-busy={busy} className="min-w-0 space-y-2">
      {checks.length > 0 && (
        <ol aria-label="Recorded checks" className="flex flex-wrap gap-y-1">
          {checks.map((item) => {
            const step = outcomes[item.status];
            const active = selected === item.id && !draft;
            return (
              <li key={item.id} className="group/step relative min-w-0 max-w-40 grow basis-24">
                <button
                  type="button"
                  className="flex w-full min-w-0 flex-col items-center gap-1 rounded-md px-1 py-1.5 text-center text-xs hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
                  aria-label={item.title + " " + step.label}
                  aria-expanded={active}
                  aria-controls={active ? panelId : undefined}
                  disabled={busy || editing}
                  onClick={() => select(selected === item.id ? null : item.id)}
                >
                  <span
                    aria-hidden
                    className="absolute inset-x-0 top-5 h-px bg-border group-first/step:left-1/2 group-last/step:right-1/2"
                  />
                  <span
                    className={
                      "relative z-10 flex size-7 items-center justify-center rounded-full border bg-card " +
                      step.color +
                      (active ? " ring-2 ring-ring ring-offset-1" : "")
                    }
                  >
                    <step.icon aria-hidden className="size-4" />
                  </span>
                  <span className="max-w-full truncate font-medium">{item.title}</span>
                  <span className="text-2xs text-muted-foreground">{step.label}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {checks.length === 0 && (
          <p className="me-2 text-xs text-muted-foreground">
            {goal.sourceCheckSnapshots?.length ? "No local checks yet" : "No checks yet"}
          </p>
        )}
        {canAdd && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || editing}
            onClick={() => {
              select(null);
              setDraft({ id: GoalCheckId.make(randomUUID()) });
            }}
          >
            <PlusIcon aria-hidden />
            Add check
          </Button>
        )}
        {allowCheckStarters && checks.length === 0 && !editing && mutation.allowed && (
          <GoalCheckStarters
            environmentId={goal.homeProject?.environmentId ?? environmentId}
            projectId={goal.homeProject?.projectId}
            remaining={remaining}
            busy={busy}
            onApply={addTemplate}
          />
        )}
      </div>
      {withdrawn.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            Withdrawn checks ({withdrawn.length})
          </summary>
          <ul className="divide-y">
            {withdrawn.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-2 py-1">
                <span className="min-w-0 flex-1 wrap-anywhere">{item.title}</span>
                <Outcome status={item.status} />
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`History of ${item.title}`}
                  aria-expanded={withdrawnHistory === item.id}
                  onClick={() => setWithdrawnHistory(withdrawnHistory === item.id ? null : item.id)}
                >
                  History
                </Button>
                {mutation.allowed && (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`Restore ${item.title}`}
                    disabled={busy || editing}
                    onClick={async () => {
                      if (await record(item.id, item.version, checkInput(item))) select(item.id);
                    }}
                  >
                    Restore
                  </Button>
                )}
                {withdrawnHistory === item.id && (
                  <div className="min-w-0 basis-full">
                    <WorkmapEvidence
                      environmentId={environmentId}
                      initiativeId={initiativeId}
                      goal={goal}
                      check={item}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {mutation.error && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.error}
        </p>
      )}
      {draft && mutation.allowed ? (
        <CheckEditor
          key={draft.id}
          record={draft.record}
          decisions={decisions}
          busy={busy}
          stale={stale}
          cancel={() => {
            mutation.clearError();
            setDraft(null);
          }}
          save={async (input) => {
            if (await record(draft.id, draft.record?.version ?? 0, input)) select(draft.id);
          }}
        />
      ) : (
        check && (
          <div
            id={panelId}
            className="min-w-0 space-y-3 rounded-lg border bg-card p-3 text-sm wrap-anywhere"
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h4 className="font-medium">{check.title}</h4>
              <Outcome status={check.status} />
              <span className="text-xs text-muted-foreground">{kinds[check.kind]}</span>
            </div>
            <CheckFacts check={check} />
            {!!check.decisionIds?.length && (
              <div>
                <h5 className="font-medium">Linked decisions</h5>
                <ul className="space-y-1">
                  {check.decisionIds.map((id) => {
                    const decision = decisions.find((item) => item.id === id);
                    return (
                      <li key={id}>
                        {decision ? (
                          <>
                            <span className="capitalize text-muted-foreground">
                              {decision.kind}
                            </span>{" "}
                            · {decision.choice}
                            {decision.withdrawn && " (withdrawn)"}
                            <p className="whitespace-pre-wrap text-muted-foreground">
                              {decision.rationale}
                            </p>
                          </>
                        ) : (
                          "Decision unavailable"
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <CheckRecording check={check} />
            {(mutation.allowed || reportDraft) &&
              attemptDraft === null &&
              (reportDraft === null ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    mutation.clearError();
                    setReportDraft(check);
                  }}
                >
                  {check.testReport ? "Replace test report" : "Attach test report"}
                </Button>
              ) : (
                <TestReportEditor
                  check={reportDraft}
                  stale={staleReport}
                  busy={busy}
                  onCancel={() => setReportDraft(null)}
                  onSave={async (testReport) => {
                    if (
                      !staleReport &&
                      (await record(reportDraft.id, reportDraft.version, {
                        ...checkInput(reportDraft),
                        testReport,
                      }))
                    )
                      setReportDraft(null);
                  }}
                />
              ))}
            <Button
              size="xs"
              variant="outline"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen(!historyOpen)}
            >
              History and token usage
            </Button>
            {historyOpen && (
              <WorkmapEvidence
                environmentId={environmentId}
                initiativeId={initiativeId}
                goal={goal}
                check={check}
              />
            )}
            {attemptDraft && (
              <form
                className="space-y-2"
                onSubmit={async (event) => {
                  event.preventDefault();
                  const { id, version, title, kind, revision } = attemptDraft;
                  if (busy || staleAttempt || !revision) return;
                  const reason = String(
                    new FormData(event.currentTarget).get("reason") ?? "",
                  ).trim();
                  if (!reason) return;
                  if (
                    await record(id, version, {
                      title,
                      kind,
                      status: "pending",
                      revision,
                      attemptOutcome: "inconclusive",
                      reason,
                    })
                  )
                    setAttemptDraft(null);
                }}
              >
                {staleAttempt && (
                  <p role="alert">
                    This check changed. Reopen the attempt form to use the latest version.
                  </p>
                )}
                <label className="grid gap-1">
                  Attempt reason
                  <Textarea
                    name="reason"
                    required
                    maxLength={1000}
                    rows={2}
                    disabled={busy}
                    readOnly={staleAttempt}
                    onChange={(event) => {
                      const input = event.currentTarget;
                      input.setCustomValidity(
                        input.value.trim() ? "" : "Enter a reason for the attempt.",
                      );
                    }}
                  />
                </label>
                <div className="flex flex-wrap gap-1.5">
                  <Button type="submit" size="sm" disabled={busy || staleAttempt}>
                    Save attempt
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      mutation.clearError();
                      setAttemptDraft(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
            {mutation.allowed &&
              reportDraft === null &&
              attemptDraft === null &&
              eligibleForAttempt &&
              !check.revision && (
                <p className="text-xs text-muted-foreground">
                  Add a revision in Edit details to record an inconclusive attempt.
                </p>
              )}
            {mutation.allowed && reportDraft === null && attemptDraft === null && (
              <div className="flex flex-wrap gap-1.5">
                {eligibleForAttempt && check.revision && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      mutation.clearError();
                      setAttemptDraft(check);
                    }}
                  >
                    Record inconclusive attempt
                  </Button>
                )}
                {check.kind !== "review" &&
                  check.kind !== "security" &&
                  (check.status === "pending" || check.status === "passed") && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        const input = checkInput(check);
                        void record(check.id, check.version, {
                          ...input,
                          status: check.status === "passed" ? "pending" : "passed",
                        });
                      }}
                    >
                      {check.status === "passed" ? "Reopen check" : "Mark passed"}
                    </Button>
                  )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    mutation.clearError();
                    setDraft({ id: check.id, record: check });
                  }}
                >
                  Edit details
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await mutation.change({
                        type: "group.withdraw-check",
                        groupId: goal.id,
                        checkId: check.id,
                        expectedVersion: check.version,
                      })
                    )
                      select(null);
                  }}
                >
                  Withdraw check
                </Button>
              </div>
            )}
          </div>
        )
      )}
      {goal.sourceCheckSnapshots?.length === MAX_SOURCE_CHECK_SNAPSHOTS && (
        <p className="text-xs text-muted-foreground">
          Transfers carry the latest {MAX_SOURCE_CHECK_SNAPSHOTS} snapshots. Earlier evidence stays
          on the source.
        </p>
      )}
      {goal.sourceCheckSnapshots?.map((snapshot) => (
        <SourceChecks
          key={JSON.stringify([
            snapshot.sourceEnvironmentId,
            snapshot.sourceGoalId,
            snapshot.sourceLabel,
            snapshot.capturedAt,
          ])}
          snapshot={snapshot}
        />
      ))}
    </section>
  );
}

const textFields = [
  ["summary", "Summary", 1000],
  ["reason", "Reason", 1000],
  ["revision", "Revision", 256],
  ["url", "Evidence URL", 512],
] as const;

function checkInput(check: GoalCheck): GoalCheckInput {
  const { title, kind, status, summary, reason, revision, url, findings, decisionIds } = check;
  return {
    title,
    kind,
    status,
    ...(summary === undefined ? {} : { summary }),
    ...(reason === undefined ? {} : { reason }),
    ...(revision === undefined ? {} : { revision }),
    ...(url === undefined ? {} : { url }),
    ...(findings === undefined ? {} : { findings }),
    ...(decisionIds === undefined ? {} : { decisionIds }),
    ...(check.testReport === undefined ? {} : { testReport: check.testReport }),
  };
}

function CheckEditor({
  record,
  decisions,
  busy,
  stale,
  cancel,
  save,
}: {
  record?: GoalCheck | undefined;
  decisions: NonNullable<Group["decisions"]>;
  busy: boolean;
  stale: boolean;
  cancel: () => void;
  save: (input: GoalCheckInput) => Promise<void>;
}) {
  const [showDetails, setShowDetails] = useState(record !== undefined);
  const [kind, setKind] = useState<GoalCheckKind>(record?.kind ?? "other");
  const [status, setStatus] = useState<GoalCheckStatus>(record?.status ?? "pending");
  const [decisionIds, setDecisionIds] = useState(record?.decisionIds ?? []);
  const [validation, setValidation] = useState<string | null>(null);

  return (
    <form
      className="max-w-2xl space-y-3 rounded-lg border bg-card p-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || stale) return;
        const data = new FormData(event.currentTarget);
        const read = (name: string) => String(data.get(name) ?? "").trim();
        const title = read("title");
        const reason = read("reason");
        const url = read("url");
        const findings = read("findings")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        if (!title || (status === "waived" && !reason) || (url && !isEvidenceUrl(url))) {
          setValidation(
            !title
              ? "Enter a check name."
              : status === "waived" && !reason
                ? "Enter a reason for the waiver."
                : "Use an HTTP or HTTPS evidence URL.",
          );
          return;
        }
        if (findings.length > 12 || findings.some((finding) => finding.length > 1000)) {
          setValidation("Enter up to 12 findings, with up to 1,000 characters each.");
          return;
        }
        setValidation(null);
        const summary = read("summary");
        const revision = read("revision");
        void save({
          title,
          kind,
          status,
          ...(summary ? { summary } : {}),
          ...(reason ? { reason } : {}),
          ...(revision ? { revision } : {}),
          ...(url ? { url } : {}),
          ...(findings.length ? { findings } : {}),
          ...(decisionIds.length ? { decisionIds } : {}),
          ...(record?.testReport === undefined ? {} : { testReport: record.testReport }),
        });
      }}
    >
      <fieldset disabled={busy || stale} className="grid gap-3 @lg/side-tool:grid-cols-2">
        <label className="grid gap-1 @lg/side-tool:col-span-2">
          Check name
          <Input name="title" defaultValue={record?.title} maxLength={160} required />
        </label>
        <label className="grid gap-1">
          Kind
          <Select
            value={kind}
            onValueChange={(value) => {
              if (value) setKind(value);
            }}
          >
            <SelectTrigger aria-label="Kind">
              <SelectValue>{kinds[kind]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {GoalCheckKind.literals.map((value) => (
                <SelectItem key={value} value={value}>
                  {kinds[value]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </label>
        <label className="grid gap-1">
          Outcome
          <Select
            value={status}
            onValueChange={(value) => {
              if (value) {
                setStatus(value);
                if (value !== "pending") setShowDetails(true);
              }
            }}
          >
            <SelectTrigger aria-label="Outcome">
              <SelectValue>{outcomes[status].label}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {GoalCheckStatus.literals.map((value) => (
                <SelectItem key={value} value={value}>
                  {outcomes[value].label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </label>
        {!showDetails && (
          <div className="@lg/side-tool:col-span-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setShowDetails(true)}>
              Add details
            </Button>
          </div>
        )}
        {showDetails && (
          <>
            {textFields.map(([name, label, maxLength]) => (
              <label
                key={name}
                className={
                  name === "summary" || name === "reason"
                    ? "grid gap-1 @lg/side-tool:col-span-2"
                    : "grid gap-1"
                }
              >
                {name === "reason" && status === "waived" ? "Waiver reason (required)" : label}
                {name === "summary" || name === "reason" ? (
                  <Textarea
                    name={name}
                    defaultValue={record?.[name]}
                    maxLength={maxLength}
                    rows={2}
                  />
                ) : (
                  <Input name={name} defaultValue={record?.[name]} maxLength={maxLength} />
                )}
              </label>
            ))}
            <label className="grid gap-1 @lg/side-tool:col-span-2">
              Findings (one per line)
              <Textarea name="findings" defaultValue={record?.findings?.join("\n")} rows={2} />
            </label>
            {decisions.some(
              (decision) => !decision.withdrawn || decisionIds.includes(decision.id),
            ) && (
              <fieldset className="space-y-1 @lg/side-tool:col-span-2">
                <legend>Link decisions</legend>
                {decisions
                  .filter((decision) => !decision.withdrawn || decisionIds.includes(decision.id))
                  .map((decision) => (
                    <label key={decision.id} className="flex items-start gap-2">
                      <Checkbox
                        checked={decisionIds.includes(decision.id)}
                        onCheckedChange={(checked) =>
                          setDecisionIds((ids) =>
                            checked
                              ? [...ids, decision.id]
                              : ids.filter((id) => id !== decision.id),
                          )
                        }
                      />
                      <span>
                        {decision.choice}{" "}
                        <span className="capitalize text-muted-foreground">
                          · {decision.kind}
                          {decision.withdrawn && " (withdrawn)"}
                        </span>
                      </span>
                    </label>
                  ))}
              </fieldset>
            )}
          </>
        )}
      </fieldset>
      {(validation || stale) && (
        <p role="alert" className="text-destructive">
          {stale
            ? "This check changed while you were editing. Cancel and reopen it to use the latest version."
            : validation}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || stale}>
          {busy ? "Saving…" : "Save check"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
