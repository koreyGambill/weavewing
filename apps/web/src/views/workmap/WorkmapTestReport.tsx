import { GoalCheckTestReport, type GoalCheck } from "@weave/contracts";
import { Schema } from "effect";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { compareTestRevision } from "@weave/client-runtime/goal-brief";

const labels = {
  selection: {
    selected: "Selected",
    skipped: "Skipped",
    "no-match": "No match",
    unknown: "Unknown",
  },
  outcome: { passed: "Passed", failed: "Failed", unknown: "Unknown" },
  relevance: {
    partial: "Partial",
    relevant: "Relevant",
    unknown: "Unknown",
    unrelated: "Unrelated",
  },
};
const isReport = Schema.is(GoalCheckTestReport);

export function TestReportDetails({
  report,
  currentRevision,
}: {
  report: GoalCheckTestReport;
  currentRevision: string | undefined;
}) {
  const comparison = compareTestRevision(report.testedRevision, currentRevision);
  return (
    <section aria-label="Reported test evidence" className="space-y-1 text-xs wrap-anywhere">
      <h5 className="font-medium">Reported test evidence</h5>
      <p>
        Selection · {labels.selection[report.selection]} · Result · {labels.outcome[report.outcome]}
      </p>
      {report.executed.length > 0 ? (
        <ul aria-label="Reported executed tests" className="list-disc ps-5">
          {[...new Set(report.executed)].map((test) => (
            <li key={test}>{test}</li>
          ))}
        </ul>
      ) : (
        <p>No executed test names reported.</p>
      )}
      <p>
        Tested revision · <code>{report.testedRevision ?? "Unknown"}</code>
      </p>
      {comparison === "different" && (
        <p>
          Stale for check revision <code>{currentRevision}</code>
        </p>
      )}
      {comparison === "unknown" && <p>Revision comparison unavailable.</p>}
      <p>Criterion · {report.criterion}</p>
      <p className="whitespace-pre-wrap">
        Relevance · {labels.relevance[report.relevance]} · {report.rationale}
      </p>
      <p>
        Attached in version {report.attachmentVersion}
        {report.supersedesVersion !== undefined &&
          ` · Supersedes report from version ${report.supersedesVersion}`}
      </p>
    </section>
  );
}

export function TestReportEditor({
  check,
  busy,
  stale,
  onSave,
  onCancel,
}: {
  check: GoalCheck;
  busy: boolean;
  stale: boolean;
  onSave: (report: GoalCheckTestReport) => Promise<void>;
  onCancel: () => void;
}) {
  const prior = check.testReport;
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      aria-label="Attach test report"
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || stale) return;
        const data = new FormData(event.currentTarget);
        const read = (name: string) => String(data.get(name) ?? "").trim();
        const testedRevision = read("testedRevision");
        const report = {
          attachmentVersion: check.version + 1,
          ...(prior && { supersedesVersion: prior.attachmentVersion }),
          selection: read("selection"),
          outcome: read("outcome"),
          relevance: read("relevance"),
          executed: read("executed")
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
          ...(testedRevision && { testedRevision }),
          criterion: read("criterion"),
          rationale: read("rationale"),
        };
        if (!isReport(report)) {
          setError(
            "Enter a criterion and reason, up to 12 test names of 200 characters each, and a commit ID of 7–64 hexadecimal characters if known.",
          );
          return;
        }
        if (
          (report.selection === "skipped" || report.selection === "no-match") &&
          (report.executed.length || report.outcome !== "unknown")
        ) {
          setError(
            "Clear the executed test names and set the result to Unknown for skipped or unmatched selections.",
          );
          return;
        }
        setError(null);
        void onSave(report);
      }}
    >
      {stale && (
        <p role="alert">This check changed. Copy anything you need before canceling this draft.</p>
      )}
      <fieldset disabled={busy} className="grid gap-2 @lg/side-tool:grid-cols-2">
        {(
          [
            ["selection", "Selection"],
            ["outcome", "Reported result"],
            ["relevance", "Relevance"],
          ] as const
        ).map(([name, label]) => (
          <label key={name} className="relative grid gap-1">
            {label}
            <Select name={name} defaultValue={prior?.[name] ?? "unknown"} disabled={busy || stale}>
              <SelectTrigger aria-label={label}>
                <SelectValue>
                  {(value: string) =>
                    Object.entries(labels[name]).find(([key]) => key === value)?.[1]
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {Object.entries(labels[name]).map(([value, text]) => (
                  <SelectItem key={value} value={value}>
                    {text}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </label>
        ))}
        <label className="grid gap-1">
          Tested commit (if known)
          <Input
            readOnly={stale}
            name="testedRevision"
            defaultValue={prior?.testedRevision}
            maxLength={64}
          />
        </label>
        <label className="grid gap-1 @lg/side-tool:col-span-2">
          Executed test names (one per line)
          <Textarea
            readOnly={stale}
            name="executed"
            defaultValue={prior?.executed.join("\n")}
            rows={2}
            maxLength={2411}
          />
        </label>
        <label className="grid gap-1 @lg/side-tool:col-span-2">
          Criterion exercised
          <Input
            readOnly={stale}
            name="criterion"
            defaultValue={prior?.criterion ?? check.title}
            required
            maxLength={200}
          />
        </label>
        <label className="grid gap-1 @lg/side-tool:col-span-2">
          Why the tests relate to the criterion
          <Textarea
            readOnly={stale}
            name="rationale"
            defaultValue={prior?.rationale}
            required
            maxLength={500}
            rows={2}
          />
        </label>
      </fieldset>
      <p className="text-xs text-muted-foreground">
        Use test names and a short explanation. Leave out logs, local paths and secrets.
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || stale}>
          {prior ? "Save replacement report" : "Save test report"}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
