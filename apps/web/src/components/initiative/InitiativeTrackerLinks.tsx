import {
  GroupTrackerLinkId,
  GroupTrackerLinkInput,
  MAX_GROUP_TRACKER_LINKS,
  type EnvironmentId,
  type Group,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { TrackerLink, TrackerLinks } from "./GoalRows";
import { useGoalMutation } from "./state";

const isTrackerLink = Schema.is(GroupTrackerLinkInput);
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
    <section className="space-y-2" aria-label="Tracker links">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">Tracker links</h2>
        {mutation.allowed && (
          <Button
            size="sm"
            variant="outline"
            disabled={trackerLinks.length >= MAX_GROUP_TRACKER_LINKS}
            onClick={() => setAdding(true)}
          >
            Add tracker link
          </Button>
        )}
      </div>
      {mutation.allowed ? (
        <ul className="space-y-1">
          {trackerLinks.map((link) => (
            <li key={link.id} className="flex items-center gap-2">
              <span className="text-xs">
                <TrackerLink link={link} />
              </span>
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
            </li>
          ))}
        </ul>
      ) : (
        <TrackerLinks links={trackerLinks} />
      )}
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {adding && mutation.allowed && (
        <TrackerLinkEditor
          environmentId={environmentId}
          groupId={groupId}
          onClose={() => setAdding(false)}
        />
      )}
    </section>
  );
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
  const [invalid, setInvalid] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogTitle>Add tracker link</DialogTitle>
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const link = {
              id: GroupTrackerLinkId.make(randomUUID()),
              tracker: tracker.trim(),
              key: key.trim(),
              target,
              url: url.trim(),
            };
            if (!isTrackerLink(link)) {
              setInvalid(true);
              return;
            }
            setInvalid(false);
            if (
              await mutation.change({
                type: "group.add-tracker-link",
                groupId,
                link: { ...link, url: new URL(link.url).href },
              })
            )
              onClose();
          }}
        >
          <label className="block text-sm">
            Tracker
            <Input
              required
              maxLength={512}
              value={tracker}
              onChange={(event) => setTracker(event.target.value)}
            />
          </label>
          <label className="block text-sm">
            Key
            <Input
              required
              maxLength={512}
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <Select
            items={targets}
            value={target}
            onValueChange={(value) => setTarget(value ?? "ticket")}
          >
            <SelectTrigger aria-label="Link type">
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
          <label className="block text-sm">
            URL
            <Input
              type="url"
              required
              maxLength={512}
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                setInvalid(false);
              }}
            />
          </label>
          {invalid && <p role="alert">Enter a tracker, a key, and an HTTP or HTTPS URL.</p>}
          {mutation.error && <p role="alert">{mutation.error}</p>}
          <DialogFooter>
            <Button
              type="submit"
              disabled={!mutation.allowed || mutation.pending || !tracker.trim() || !key.trim()}
            >
              Add link
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
