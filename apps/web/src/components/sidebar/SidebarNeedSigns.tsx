import type { ScopedThreadRef, WaitingItemSummary } from "@weave/contracts";
import {
  CircleAlertIcon,
  CircleHelpIcon,
  CircleXIcon,
  type LucideIcon,
  ShieldCheckIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQueryData } from "../../state/query";
import { threadWorkspaceGet } from "../../state/threadWorkspace";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { SidebarNeedKind } from "./sidebarArcs.logic";

const SIGN: Record<
  SidebarNeedKind["kind"],
  { readonly Icon: LucideIcon; readonly text: (count: number) => string; readonly tone: string }
> = {
  approval: {
    Icon: ShieldCheckIcon,
    text: () => "Waits for your approval",
    tone: "text-warning-foreground",
  },
  held: {
    Icon: CircleAlertIcon,
    text: () => "Holds a message for you to send",
    tone: "text-warning-foreground",
  },
  question: {
    Icon: CircleHelpIcon,
    text: (count) => (count === 1 ? "1 question for you" : `${count} questions for you`),
    tone: "text-warning-foreground",
  },
  error: { Icon: CircleXIcon, text: () => "Stopped on an error", tone: "text-error-foreground" },
  limit: {
    Icon: CircleAlertIcon,
    text: () => "Hit a usage limit",
    tone: "text-warning-foreground",
  },
};

function RowSign({
  Icon,
  tone,
  name,
  count = 1,
  children,
}: {
  readonly Icon: LucideIcon;
  readonly tone: string;
  readonly name: string;
  readonly count?: number;
  readonly children?: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={name}
            className={cn(
              "inline-flex h-5 shrink-0 items-center gap-0.5 text-2xs font-medium tabular-nums",
              tone,
            )}
          />
        }
      >
        <Icon aria-hidden className="size-3.5" />
        {count > 1 ? count : null}
      </TooltipTrigger>
      <TooltipPopup>
        <p className="font-medium">{name}</p>
        {children}
      </TooltipPopup>
    </Tooltip>
  );
}

/** The pointer cannot scroll a tooltip, so a long text ends and the thread holds the rest. */
const Words = ({ children }: { readonly children: ReactNode }) => (
  <p className="mt-0.5 line-clamp-6">{children}</p>
);

const QUESTIONS_LISTED = 5;

/** Every open question. The list of threads holds short texts; the whole ones load on hover. */
function OpenQuestions({
  threadRef,
  waiting,
  asked,
  count,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly waiting: readonly WaitingItemSummary[];
  /** The question the thread has stopped on, which is not one of its cards. */
  readonly asked: string | null;
  readonly count: number;
}) {
  const open = waiting.filter((item) => item.state === "open" && item.sent !== true);
  const workspace = useEnvironmentQueryData(
    open.length === 0
      ? null
      : threadWorkspaceGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        }),
  );
  const prompts = new Map(workspace?.questions.map(({ id, prompt }) => [id, prompt]));
  const questions = [
    ...(asked === null ? [] : [{ key: "asked", text: asked }]),
    ...open.map(({ key, title }) => ({ key, text: prompts.get(key) ?? title })),
  ];
  const listed = questions.slice(0, QUESTIONS_LISTED);
  return (
    <>
      {listed.length === 1 ? (
        <Words>{listed[0]!.text}</Words>
      ) : (
        <ul className="mt-0.5 list-disc space-y-0.5 ps-3.5">
          {listed.map(({ key, text }) => (
            <li key={key}>
              <span className="line-clamp-4">{text}</span>
            </li>
          ))}
        </ul>
      )}
      {count > listed.length ? (
        <p className="mt-0.5 text-muted-foreground">and {count - listed.length} more</p>
      ) : null}
    </>
  );
}

/** What a row waits on the user for: one thin sign per kind, with a number where more than one waits. */
export function SidebarNeedSigns({
  kinds,
  detail,
  asked,
  error,
  threadRef,
  waiting,
}: {
  readonly kinds: readonly SidebarNeedKind[];
  /** The words of the first of them. */
  readonly detail: string;
  readonly asked: string | null;
  readonly error: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly waiting: readonly WaitingItemSummary[];
}) {
  return kinds.map(({ kind, count }) => {
    const { Icon, text, tone } = SIGN[kind];
    return (
      <RowSign key={kind} Icon={Icon} tone={tone} count={count} name={`Needs you: ${text(count)}`}>
        {kind === "question" ? (
          <OpenQuestions threadRef={threadRef} waiting={waiting} asked={asked} count={count} />
        ) : kind === "error" || kind === "limit" ? (
          error && <Words>{error}</Words>
        ) : (
          <Words>{detail}</Words>
        )}
      </RowSign>
    );
  });
}

/** A run that a restart ended, and that nothing continues. */
export function SidebarCutOffSign() {
  return (
    <RowSign Icon={CircleXIcon} tone="text-error-foreground" name="Cut off">
      <Words>A restart ended its last turn. Send a message to go on.</Words>
    </RowSign>
  );
}
