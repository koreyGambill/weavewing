import {
  GroupTrackerLinkId,
  GroupTrackerLinkInput,
  MAX_GROUP_TRACKER_LINKS,
  type EnvironmentId,
  TrackerLinkUrl,
  type Group,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { TrackerLink } from "./TrackerLink";
import { InitiativeBlock } from "./InitiativeBlock";
import { useGoalMutation } from "./state";

const isTrackerLink = Schema.is(GroupTrackerLinkInput);
const isTrackerLinkUrl = Schema.is(TrackerLinkUrl);
const targets = [
  { value: "ticket", label: "Ticket" },
  { value: "project", label: "Project" },
  { value: "group", label: "Group" },
];

export function InitiativeTrackerLinks({
  environmentId,
  initiative,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
}) {
  const mutation = useGoalMutation(environmentId);
  const [adding, setAdding] = useState(false);
  const { trackerLinks, id: groupId } = initiative;
  if (!mutation.allowed && !trackerLinks.length) return null;
  return (
    <InitiativeBlock
      title="Tracker links"
      count={trackerLinks.length}
      className="order-6"
      action={
        mutation.allowed && (
          <Button
            size="xs"
            variant="outline"
            disabled={trackerLinks.length >= MAX_GROUP_TRACKER_LINKS}
            onClick={() => setAdding(true)}
          >
            Add tracker link
          </Button>
        )
      }
    >
      <ul className="space-y-1">
        {trackerLinks.map((link) => (
          <li key={link.id} className="flex min-h-6 items-center gap-2">
            <span className="flex min-w-0 items-baseline gap-1.5 text-xs">
              <span className="truncate text-muted-foreground">{link.tracker}</span>
              <TrackerLink link={link} />
            </span>
            {mutation.allowed ? (
              <Button
                size="xs"
                variant="ghost-muted"
                aria-label={`Remove tracker link ${link.key}`}
                disabled={mutation.pending}
                onClick={() =>
                  void mutation.change({
                    type: "group.remove-tracker-link",
                    groupId,
                    linkId: link.id,
                  })
                }
              >
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {adding && mutation.allowed && (
        <TrackerLinkEditor
          environmentId={environmentId}
          groupId={groupId}
          onClose={() => setAdding(false)}
        />
      )}
    </InitiativeBlock>
  );
}

type TrackerLinkField = "tracker" | "key" | "url";

function trackerLinkErrors(link: { tracker: string; key: string; url: string }) {
  const errors: Partial<Record<TrackerLinkField, string>> = {};
  if (!link.tracker) errors.tracker = "Enter the tracker's name.";
  if (!link.key) errors.key = "Enter the record's key.";
  if (link.url && !isTrackerLinkUrl(link.url)) {
    errors.url = "Enter an HTTP or HTTPS URL, or leave it empty.";
  }
  return errors;
}

function TrackerLinkEditor({
  environmentId,
  groupId,
  onClose,
}: {
  environmentId: EnvironmentId;
  groupId: Group["id"];
  onClose: () => void;
}) {
  const mutation = useGoalMutation(environmentId);
  const [tracker, setTracker] = useState("");
  const [key, setKey] = useState("");
  const [url, setUrl] = useState("");
  const [target, setTarget] = useState("ticket");
  const id = useId();
  const [errors, setErrors] = useState<Partial<Record<TrackerLinkField, string>>>({});
  const field = (name: TrackerLinkField) => ({
    id: `${id}-${name}`,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${id}-${name}-error` : undefined,
  });
  const fieldError = (name: TrackerLinkField) =>
    errors[name] ? (
      <p id={`${id}-${name}-error`} className="text-xs text-destructive-foreground">
        {errors[name]}
      </p>
    ) : null;
  const clearError = (name: TrackerLinkField) =>
    setErrors((current) => ({ ...current, [name]: undefined }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <form
          noValidate
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            const fields = { tracker: tracker.trim(), key: key.trim(), url: url.trim() };
            const found = trackerLinkErrors(fields);
            setErrors(found);
            if (Object.keys(found).length > 0) return;
            const link = {
              id: GroupTrackerLinkId.make(randomUUID()),
              tracker: fields.tracker,
              key: fields.key,
              target,
              ...(fields.url ? { url: new URL(fields.url).href } : {}),
            };
            if (!isTrackerLink(link)) return;
            if (await mutation.change({ type: "group.add-tracker-link", groupId, link })) onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Add tracker link</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor={`${id}-tracker`}>Tracker</label>
              <Input
                {...field("tracker")}
                maxLength={512}
                placeholder="bitwing"
                value={tracker}
                onChange={(event) => {
                  setTracker(event.target.value);
                  clearError("tracker");
                }}
              />
              {fieldError("tracker")}
            </div>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor={`${id}-key`}>Key</label>
              <Input
                {...field("key")}
                maxLength={512}
                placeholder="BW-123"
                value={key}
                onChange={(event) => {
                  setKey(event.target.value);
                  clearError("key");
                }}
              />
              {fieldError("key")}
            </div>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor={`${id}-target`}>Link type</label>
              <Select
                items={targets}
                value={target}
                onValueChange={(value) => setTarget(value ?? "ticket")}
              >
                <SelectTrigger id={`${id}-target`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {targets.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor={`${id}-url`}>URL (optional)</label>
              <Input
                {...field("url")}
                type="url"
                maxLength={512}
                placeholder="https://linear.app/acme/issue/ENG-42"
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  clearError("url");
                }}
              />
              {fieldError("url")}
            </div>
            {mutation.error && <p role="alert">{mutation.error}</p>}
          </DialogPanel>
          <DialogFooter>
            <Button type="submit" disabled={!mutation.allowed || mutation.pending}>
              Add link
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
