import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";

import { useThreadShell } from "../../state/entities";
import { ThreadPicker } from "../ThreadPicker";
import { ThreadTitle } from "../ThreadTitle";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import type { FeedListen } from "./feedListener";

export type ListenerDraft = {
  readonly threadId: ThreadId;
  readonly listen: FeedListen;
  /** Messages from outside this machine may wake it. */
  readonly outside: boolean;
};

/** Chooses the one thread that listens to a feed, and what it hears. */
export function ChannelListener({
  environmentId,
  value,
  feedName,
  nameDraft,
  nameInvalid,
  disabled,
  canAllowOutside,
  onChange,
  onNameChange,
}: {
  environmentId: EnvironmentId;
  value: ListenerDraft | null;
  /** The owner's saved name in feeds, or empty. */
  feedName: string;
  nameDraft: string;
  nameInvalid: boolean;
  disabled: boolean;
  /** Only the machine's owner decides who outside it may wake a thread. */
  canAllowOutside: boolean;
  onChange: (next: ListenerDraft | null) => void;
  onNameChange: (name: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const nameId = useId();
  const thread = value ? scopeThreadRef(environmentId, value.threadId) : null;
  const title = useThreadShell(thread)?.title ?? "A thread that was archived or deleted";
  const shownName = feedName || nameDraft.trim().replace(/^@/, "") || "your name";
  const hears = [
    { value: "addressed", label: `Only @${shownName}` },
    { value: "every", label: "Every post" },
  ] as const;
  return (
    <div className="grid gap-1">
      <span>Who listens here?</span>
      <p className="text-xs text-muted-foreground">
        A listening thread gets the message, then answers it or passes it on. Nobody else hears
        about it.
      </p>
      {value ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border px-2 py-1.5">
          <div className="min-w-24 flex-1">
            <ThreadTitle thread={thread} className="max-w-full">
              {title}
            </ThreadTitle>
          </div>
          <div className="w-44 max-w-full">
            <Select
              items={hears}
              value={value.listen}
              disabled={disabled}
              onValueChange={(listen) => {
                if (listen) onChange({ ...value, listen });
              }}
            >
              <SelectTrigger aria-label="What it hears">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {hears.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={disabled}
            aria-label={`Stop ${title} from listening`}
            onClick={() => onChange(null)}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      ) : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => setPicking(true)}
          >
            Choose a thread
          </Button>
        </div>
      )}
      {value?.listen === "addressed" && feedName === "" ? (
        <div className="grid gap-1">
          <p role="status" className="text-xs text-warning-foreground">
            Without your name this thread hears nothing.
          </p>
          <label htmlFor={nameId}>Your name in feeds</label>
          <Input
            id={nameId}
            required
            aria-invalid={nameInvalid}
            autoCapitalize="none"
            spellCheck={false}
            maxLength={33}
            disabled={disabled}
            value={nameDraft}
            onChange={(event) => onNameChange(event.currentTarget.value)}
          />
          <p className="text-xs text-muted-foreground">
            Small letters, digits and hyphens. It counts in every feed on this machine.
          </p>
        </div>
      ) : null}
      {value ? (
        <div className="grid gap-1">
          <label className="flex items-center gap-2">
            <Checkbox
              checked={value.outside}
              disabled={disabled || !canAllowOutside}
              aria-describedby={`${nameId}-outside`}
              onCheckedChange={(outside) => onChange({ ...value, outside })}
            />
            Let messages from outside wake it
          </label>
          <p id={`${nameId}-outside`} className="text-xs text-muted-foreground">
            Outside means other people’s sign-ins and other computers. They could then start work in
            this thread, and it can do there whatever its permissions allow, such as run commands,
            change files or answer with private details.
            {canAllowOutside ? "" : " Only this machine’s owner can change this."}
          </p>
        </div>
      ) : null}
      {picking ? (
        <Dialog open onOpenChange={setPicking}>
          <DialogPopup className="max-w-md" showCloseButton={false}>
            <DialogTitle className="sr-only">Choose the thread that listens</DialogTitle>
            <ThreadPicker
              environmentId={environmentId}
              unavailableReason={(candidate) =>
                candidate.linkOrigin !== null || candidate.delegatedFrom !== null
                  ? "Works for another machine"
                  : candidate.lineage.relationshipToParent === "subagent"
                    ? "Subagent"
                    : undefined
              }
              onSelect={(threadId) => {
                setPicking(false);
                onChange({ threadId, listen: "addressed", outside: false });
              }}
            />
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}
