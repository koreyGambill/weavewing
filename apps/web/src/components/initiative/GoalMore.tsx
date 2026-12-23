import { goalCheckDetail, goalTimeline, type GoalStep } from "@weave/client-runtime/goal-brief";
import type { InitiativeGoalRow } from "@weave/client-runtime/goals";
import type { EnvironmentId, GroupId } from "@weave/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleIcon,
  GitCommitHorizontalIcon,
  MinusIcon,
  XIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { CheckEvidenceLink, GoalAge } from "./GoalAnswers";
import { groupTimeline } from "./state";

export interface GoalMoreSection {
  readonly key: string;
  readonly label: string;
  readonly count?: number;
  readonly content: ReactNode;
}

/**
 * Everything about a goal beyond its three answers, one section at a time behind one control.
 * `open` names the section showing, null while closed.
 */
export function GoalMore({
  goalName,
  sections,
  open,
  onOpen,
  actions,
}: {
  goalName: string;
  sections: readonly GoalMoreSection[];
  open: string | null;
  onOpen: (key: string | null) => void;
  actions: ReactNode;
}) {
  const panelId = useId();
  // Closing remembers the section, so opening again returns to it.
  const [last, setLast] = useState(sections[0]?.key ?? null);
  // A section can leave while it shows, such as Threads once the last one is unlinked.
  const current = open === null ? null : (sections.find(({ key }) => key === open) ?? sections[0]);
  const toggle = useRef<HTMLButtonElement | null>(null);
  // Escape closes the innermost thing. Leaving a field first keeps what was typed in it.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const { target, currentTarget } = event;
    if (!(target instanceof HTMLElement) || !currentTarget.contains(target)) return;
    event.preventDefault();
    if (!target.matches("input, textarea, [contenteditable]")) onOpen(null);
    toggle.current?.focus();
  };
  return (
    <div className="min-w-0">
      <div className="-ms-2 flex items-center justify-between gap-2">
        <Button
          ref={toggle}
          size="xs"
          variant="ghost-muted"
          aria-label={`More about ${goalName}`}
          aria-expanded={open !== null}
          aria-controls={current ? panelId : undefined}
          onKeyDown={open === null ? undefined : onKeyDown}
          onClick={() => {
            if (current) setLast(current.key);
            onOpen(open === null ? last : null);
          }}
        >
          More
          <ChevronDownIcon aria-hidden className={cn(open !== null && "rotate-180")} />
        </Button>
        {actions}
      </div>
      {current && (
        <section
          id={panelId}
          aria-label={`More about ${goalName}`}
          className="space-y-2 pt-1"
          onKeyDown={onKeyDown}
        >
          <div role="group" aria-label="Sections" className="-ms-2.5 flex flex-wrap gap-0.5">
            {sections.map(({ key, label, count }) => (
              <Toggle
                key={key}
                size="segmented"
                variant="segmented"
                pressed={key === current.key}
                onPressedChange={() => onOpen(key)}
              >
                {label}
                {count ? (
                  <span className="-ms-1 tabular-nums text-muted-foreground">{count}</span>
                ) : null}
              </Toggle>
            ))}
          </div>
          <div className="min-w-0 text-xs">{current.content}</div>
        </section>
      )}
    </div>
  );
}

const STEP_MARK = {
  passed: { label: "Passed", icon: CheckIcon, tone: "text-success" },
  failed: { label: "Failed", icon: XIcon, tone: "text-destructive" },
  waived: { label: "Waived", icon: MinusIcon, tone: "text-muted-foreground" },
  part: { label: "Part done", icon: GitCommitHorizontalIcon, tone: "text-success" },
  plain: { label: null, icon: CircleIcon, tone: "text-muted-foreground" },
} as const;

/** Steps shown before the earlier ones are asked for. */
const STEP_LIMIT = 6;

function Step({ step, last }: { step: GoalStep; last: boolean }) {
  const { label, icon: Icon, tone } = STEP_MARK[step.tone];
  const { proof } = step;
  const detail = proof && goalCheckDetail(proof, true);
  return (
    <li className="relative flex min-w-0 items-start gap-2.5 pb-2 leading-5">
      {!last && <span aria-hidden className="absolute start-[7px] top-5 bottom-0 w-px bg-border" />}
      <span className="flex h-5 w-[15px] shrink-0 items-center justify-center">
        <Icon
          {...(label === null ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
          className={cn("size-3", tone)}
        />
      </span>
      <div className="min-w-0 flex-1 wrap-anywhere">
        <span className={step.tone === "plain" ? "text-muted-foreground" : "text-foreground"}>
          {step.text}
        </span>
        {proof && (detail || proof.url || proof.revision) && (
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-muted-foreground">
            {detail && <span className="min-w-0">{detail}</span>}
            <CheckEvidenceLink check={proof} />
          </span>
        )}
      </div>
      <span className="flex h-5 items-center">
        <GoalAge at={step.at} />
      </span>
    </li>
  );
}

/** A goal's own changes of state, newest first, each step with what proves it. */
export function GoalTimeline({
  row,
  environmentId,
  initiativeId,
}: {
  row: InitiativeGoalRow;
  environmentId: EnvironmentId;
  initiativeId: GroupId;
}) {
  const canRead = useAtomValue(groupTimeline.permissionAtom(environmentId));
  const { data: history } = useEnvironmentQuery(
    canRead ? groupTimeline({ environmentId, input: { initiativeId, limit: 100 } }) : null,
  );
  const [all, setAll] = useState(false);
  const steps = goalTimeline(row, history?.entries);
  const hidden = steps.length - STEP_LIMIT;
  const shown = all ? steps : steps.slice(0, STEP_LIMIT);
  return (
    <div>
      <ol aria-label="Timeline">
        {shown.map((step, index) => (
          <Step key={step.id} step={step} last={index === shown.length - 1} />
        ))}
      </ol>
      {hidden > 0 && (
        <Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `${hidden} earlier ${hidden === 1 ? "step" : "steps"}`}
        </Button>
      )}
      {history?.nextBeforeSequence != null && (
        <p className="text-muted-foreground">Older status changes are under Every change.</p>
      )}
    </div>
  );
}
