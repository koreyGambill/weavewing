import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { MAX_CHANNEL_BODY_BYTES } from "@weave/contracts";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@weave/client-runtime/state/runtime";
import { Textarea } from "../ui/textarea";
import type { EnvironmentId } from "@weave/contracts";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

/** Confirms permanent deletion of a channel or post. */
export function ConfirmDelete({
  title,
  name,
  close,
  remove,
}: {
  title: string;
  name: string;
  close: () => void;
  remove: () => Promise<boolean>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            “{name}” will be deleted permanently.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={async () => {
              setPending(true);
              if (await remove()) close();
              else setPending(false);
            }}
          >
            Delete
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const channelBodyEncoder = new TextEncoder();

/** Creates an empty channel or publishes a post and displays the server's validation errors. */
export function ChannelWriteDialog(
  props: {
    alerts: boolean;
    close: () => void;
    /** Where it can go. With several, the user says which. */
    machines: readonly { environmentId: EnvironmentId; label: string }[];
    preferredMachine?: EnvironmentId | undefined;
  } & (
    | {
        mode: "create";
        submit: (
          name: string,
          environmentId: EnvironmentId,
        ) => Promise<AtomCommandResult<unknown, unknown>>;
      }
    | {
        mode: "post";
        submit: (
          title: string,
          body: string,
          importance: "urgent" | "important" | undefined,
          environmentId: EnvironmentId,
        ) => Promise<AtomCommandResult<unknown, unknown>>;
      }
  ),
) {
  const { mode, alerts, close, machines } = props;
  const machineLabel = useId();
  const [machine, setMachine] = useState(() => props.preferredMachine);
  const environmentId =
    machines.length === 1
      ? machines[0]?.environmentId
      : machines.find((item) => item.environmentId === machine)?.environmentId;
  const creating = mode === "create";
  const heading = creating ? "New channel" : alerts ? "New alert" : "New post";
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const bodyTooLong = channelBodyEncoder.encode(body).byteLength > MAX_CHANNEL_BODY_BYTES;
  const [urgent, setUrgent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-3"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!title.trim() || pending || bodyTooLong || !environmentId) return;
              setPending(true);
              setError(null);
              const result =
                props.mode === "create"
                  ? await props.submit(title.trim(), environmentId)
                  : await props.submit(
                      title.trim(),
                      body,
                      alerts ? (urgent ? "urgent" : "important") : undefined,
                      environmentId,
                    );
              if (result._tag === "Success") {
                close();
                return;
              }
              const failure = squashAtomCommandFailure(result);
              setError(failure instanceof Error ? failure.message : String(failure));
              setPending(false);
            }}
          >
            <label>
              {creating ? "Name" : "Title"}
              <Input
                value={title}
                required
                maxLength={creating ? 128 : 120}
                disabled={pending}
                onChange={(event) => {
                  setTitle(event.currentTarget.value);
                  if (creating) setError(null);
                }}
              />
            </label>
            {machines.length > 1 ? (
              <div>
                <div id={machineLabel}>Machine</div>
                <Select
                  value={environmentId ?? null}
                  items={machines.map(({ label, environmentId }) => ({
                    label,
                    value: environmentId,
                  }))}
                  onValueChange={(value) => setMachine(value ?? undefined)}
                  disabled={pending}
                >
                  <SelectTrigger aria-labelledby={machineLabel}>
                    <SelectValue placeholder="Choose a machine" />
                  </SelectTrigger>
                  <SelectPopup>
                    {machines.map(({ label, environmentId }) => (
                      <SelectItem key={environmentId} value={environmentId}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            {!creating ? (
              <label>
                Body
                <Textarea
                  value={body}
                  aria-invalid={bodyTooLong}
                  onChange={(event) => setBody(event.currentTarget.value)}
                />
              </label>
            ) : null}
            {bodyTooLong ? (
              <p role="alert" className="text-destructive-foreground">
                Use at most 16 KiB in the post body.
              </p>
            ) : null}
            {!creating && alerts ? (
              <label className="flex items-center gap-2">
                <Checkbox checked={urgent} onCheckedChange={setUrgent} />
                Urgent (P0)
              </label>
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive-foreground">
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              disabled={pending || !title.trim() || bodyTooLong || !environmentId}
            >
              {creating ? "Create channel" : "Publish post"}
            </Button>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
