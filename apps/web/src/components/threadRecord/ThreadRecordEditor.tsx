import { type DecisionExpiry, ThreadRecordDraft, type ThreadRecordEntry } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { ExpiryPicker } from "../decisions/ExpiryPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

const decodeDraft = Schema.decodeUnknownOption(ThreadRecordDraft);

// A stable callback runs once when the field mounts, so later edits elsewhere in the form keep
// their focus.
const focusOnMount = (node: HTMLInputElement | null) => node?.focus();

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

/**
 * Writes a thread record entry. A new one is always a standing instruction; an existing one keeps
 * its kind unless the user changes it.
 */
export function ThreadRecordEditor({
  entry,
  busy,
  canSave,
  onSave,
  onCancel,
  children,
}: {
  entry: ThreadRecordEntry | null;
  /** Fields shown above the save button, such as a scope for a new entry. */
  children?: ReactNode;
  busy: boolean;
  canSave: boolean;
  onSave: (draft: ThreadRecordDraft) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [kind, setKind] = useState<ThreadRecordDraft["kind"]>(entry?.kind ?? "instruction");
  const original: DecisionExpiry | undefined =
    entry?.until === undefined ? undefined : { kind: "date", at: entry.until };
  // An entry's end date stays exactly as it was unless the user picks another.
  const [expiry, setExpiry] = useState<DecisionExpiry | null>(original ?? { kind: "replaced" });
  const [error, setError] = useState<string | null>(null);
  const title =
    entry === null
      ? "Add standing instruction"
      : entry.state === "proposed"
        ? "Edit draft"
        : "Edit entry";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || busy || expiry === null) return;
    const data = new FormData(event.currentTarget);
    const expiration = expiry.kind === "date" ? expiry.at : undefined;
    const decoded = decodeDraft({
      kind,
      label: data.get("label"),
      text: data.get("text"),
      appliesTo: data.get("appliesTo"),
      ...(expiration === undefined ? {} : { until: expiration }),
      ...(entry?.source === undefined ? {} : { source: entry.source }),
    });
    if (decoded._tag === "None") {
      setError("Enter a label, entry text, and what the entry covers.");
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
      {entry === null ? null : (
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
      )}
      <label className="grid gap-1">
        Label
        <Input
          ref={focusOnMount}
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
        Covers
        <Input
          name="appliesTo"
          defaultValue={entry?.appliesTo}
          maxLength={160}
          required
          size="compact"
        />
      </label>
      <div className="grid gap-1">
        <span>Until</span>
        <ExpiryPicker
          original={original}
          openLabel="No end date"
          disabled={busy}
          onChange={setExpiry}
        />
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-1">
        <Button type="submit" size="xs" disabled={!canSave || busy || expiry === null}>
          {entry?.state === "proposed" ? "Save and confirm" : "Save"}
        </Button>
        <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
