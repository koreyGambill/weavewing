import { AuthOrchestrationOperateScope, ThreadTag, type ScopedThreadRef } from "@weave/contracts";
import * as Schema from "effect/Schema";
import {
  agentThreadLabels,
  canAddThreadLabel,
  sidebarThreadLabels,
} from "@weave/client-runtime/state/sidebar-grouping";
import { BotIcon, CheckIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadLabelDot } from "./threadLabelAccent";

const isLabel = Schema.is(ThreadTag);

export function ThreadLabelsDialog(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const { threadRef } = props;
  const thread = useThreadShell(threadRef);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const setTag = useOrchestrationCommand(threadEnvironment.setTag);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const tag = value.trim();
  const attached = thread?.tags ?? [];
  const threads = useThreadShells();
  const byAgents = thread ? agentThreadLabels(thread, threads) : [];
  const available = [...new Set([...attached, ...sidebarThreadLabels(threads)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const canEdit = canOperate && thread !== null && !saving;
  // Adding a label an agent put here makes it the user's own.
  const canAdd = canEdit && isLabel(tag) && canAddThreadLabel(thread, tag);
  const changeLabel = async (label: string, tagged: boolean) => {
    if (!canEdit) return;
    setSaving(true);
    const result = await setTag({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, tag: label, tagged },
    }).finally(() => setSaving(false));
    if (result._tag === "Success" && tagged) {
      setValue((current) => (current.trim() === label ? "" : current));
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup initialFocus={inputRef}>
        <DialogHeader>
          <DialogTitle>Edit labels</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            aria-busy={saving}
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (canAdd) void changeLabel(tag, true);
            }}
          >
            <Input
              ref={inputRef}
              aria-label="New label"
              placeholder="New label"
              value={value}
              maxLength={64}
              onChange={(event) => setValue(event.target.value)}
              readOnly={!canOperate}
            />
            <Button type="submit" disabled={!canAdd}>
              Add
            </Button>
          </form>
          {available.length > 0 ? (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Available labels">
              {available.map((label) => {
                const active = attached.includes(label);
                const applied = byAgents.find((entry) => entry.label === label);
                return (
                  <Tooltip key={label}>
                    <TooltipTrigger
                      render={
                        <Button
                          size="sm"
                          variant={active ? "contrast-outline" : "outline"}
                          aria-pressed={active}
                          aria-description={applied && `Added by ${applied.by}`}
                          disabled={!canEdit}
                          onClick={() => void changeLabel(label, !active)}
                        />
                      }
                    >
                      {active ? <CheckIcon aria-hidden /> : <PlusIcon aria-hidden />}
                      <ThreadLabelDot label={label} />
                      <span className="max-w-48 truncate">{label}</span>
                      {applied ? <BotIcon aria-hidden className="text-muted-foreground" /> : null}
                    </TooltipTrigger>
                    <TooltipPopup className="max-w-80 break-words">
                      {label}
                      {applied ? (
                        <p className="text-muted-foreground">
                          Added by {applied.by}, <RelativeTime timestamp={applied.at} />
                        </p>
                      ) : null}
                    </TooltipPopup>
                  </Tooltip>
                );
              })}
            </div>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
