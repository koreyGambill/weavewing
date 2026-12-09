import { ThreadRecordDraft, type ThreadRecordEntry } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { useId, useState, type FormEvent } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

const decodeDraft = Schema.decodeUnknownOption(ThreadRecordDraft);

export function entryDraft(entry: ThreadRecordEntry): ThreadRecordDraft {
  const { kind, label, text, appliesTo, until, source } = entry;
  return {
    kind,
    label,
    text,
    appliesTo,
    ...(until === undefined ? {} : { until }),
    ...(source === undefined ? {} : { source }),
  };
}

function localDateTime(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 23);
}

export function ThreadRecordEditor({
  entry,
  utc,
  busy,
  canSave,
  onSave,
  onCancel,
}: {
  entry: ThreadRecordEntry | null;
  utc: boolean;
  busy: boolean;
  canSave: boolean;
  onSave: (draft: ThreadRecordDraft) => void;
  onCancel: () => void;
}) {
  const id = useId();
  // Other tools can change the shared preference while this form holds a wall-clock value.
  const [editorUtc] = useState(utc);
  const [kind, setKind] = useState<ThreadRecordDraft["kind"]>(entry?.kind ?? "instruction");
  const [untilChanged, setUntilChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title =
    entry === null ? "Add entry" : entry.state === "proposed" ? "Edit draft" : "Edit entry";
  const originalUntil =
    entry?.until === undefined
      ? ""
      : editorUtc
        ? new Date(entry.until).toISOString().slice(0, 23)
        : localDateTime(entry.until);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || busy) return;
    const data = new FormData(event.currentTarget);
    const untilInput = String(data.get("until") ?? "");
    const until =
      untilChanged && untilInput !== ""
        ? new Date(editorUtc ? untilInput + "Z" : untilInput)
        : null;
    if (until !== null && Number.isNaN(until.getTime())) {
      setError("Enter a valid expiration date and time.");
      return;
    }
    const expiration = untilChanged ? until?.toISOString() : entry?.until;
    const decoded = decodeDraft({
      kind,
      label: data.get("label"),
      text: data.get("text"),
      appliesTo: data.get("appliesTo"),
      ...(expiration === undefined ? {} : { until: expiration }),
      ...(entry?.source === undefined ? {} : { source: entry.source }),
    });
    if (decoded._tag === "None") {
      setError("Enter a label, entry text, and what the entry applies to.");
      return;
    }
    setError(null);
    onSave(decoded.value);
  }

  return (
    <form
      aria-labelledby={id}
      className="grid max-w-xl gap-2 border-b p-2 text-xs"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (!busy) onCancel();
        }
      }}
    >
      <h4 className="font-medium" id={id}>
        {title}
      </h4>
      <div className="grid gap-1">
        <label htmlFor={id + "-kind"}>Kind</label>
        <Select value={kind} onValueChange={(value) => value !== null && setKind(value)}>
          <SelectTrigger id={id + "-kind"} size="sm">
            <SelectValue>
              {kind === "instruction" ? "Standing instruction" : "Decision"}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="instruction">Standing instruction</SelectItem>
            <SelectItem value="decision">Decision</SelectItem>
          </SelectPopup>
        </Select>
      </div>
      <label className="grid gap-1">
        Label
        <Input
          ref={(node) => node?.focus()}
          name="label"
          defaultValue={entry?.label}
          maxLength={120}
          required
          size="compact"
        />
      </label>
      <label className="grid gap-1">
        Entry text
        <Textarea name="text" defaultValue={entry?.text} maxLength={4_000} required size="sm" />
      </label>
      <label className="grid gap-1">
        Applies to
        <Input
          name="appliesTo"
          defaultValue={entry?.appliesTo}
          maxLength={160}
          required
          size="compact"
        />
      </label>
      <label className="grid gap-1">
        Until ({editorUtc ? "UTC" : "local time"})
        <Input
          name="until"
          type="datetime-local"
          defaultValue={originalUntil}
          onChange={() => setUntilChanged(true)}
          step="0.001"
          size="compact"
        />
      </label>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-1">
        <Button type="submit" size="xs" disabled={!canSave || busy}>
          {entry?.state === "proposed" ? "Save and confirm" : "Save"}
        </Button>
        <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
