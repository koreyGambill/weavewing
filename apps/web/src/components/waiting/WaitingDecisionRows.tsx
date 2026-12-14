import { withoutInvisibleCharacters, type Decision, type ScopedThreadRef } from "@weave/contracts";

import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { openDecisionInPanel } from "../decisions/decisionReveal";
import { Button } from "../ui/button";
import { WaitingDecisionIcon, WaitingProposalIcon } from "./waitingKindIcon";
import { decisionCountLabel, proposalCountLabel } from "./waitingStrip.logic";

/**
 * Decisions awaiting confirmation; each opens its card in the Decisions panel. `count` is the
 * thread's exact number, so decisions this client cannot list, while they load or without read
 * access, still say they wait and where.
 */
export function WaitingDecisionRows({
  threadRef,
  decisions,
  count,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly decisions: ReadonlyArray<Decision>;
  readonly count: number;
}) {
  const unlisted = count - decisions.length;
  if (count === 0) return null;
  return (
    <section aria-label="Decisions" className="min-w-0">
      <h4 className="px-2 pb-0.5 text-xs font-medium text-muted-foreground">Decisions</h4>
      <ul className="min-w-0 space-y-0.5">
        {decisions.map((decision) => {
          const text = withoutInvisibleCharacters(decision.text);
          return (
            <li key={decision.id} data-waiting-row className="min-w-0">
              <div className="min-w-0 [&>button]:max-w-full">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-label={`Confirm ${decision.id} in Decisions: ${text}`}
                  title={text}
                  onClick={() => openDecisionInPanel(threadRef, decision.id)}
                >
                  <WaitingDecisionIcon aria-hidden="true" />
                  <strong>{decision.id}</strong>
                  <span className="min-w-0 truncate text-left">{text}</span>
                </Button>
              </div>
            </li>
          );
        })}
        {unlisted > 0 ? (
          <li data-waiting-row className="min-w-0">
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() =>
                useThreadContextSidebarStore.getState().show("decisions", { thread: threadRef })
              }
            >
              <WaitingDecisionIcon aria-hidden="true" />
              {decisions.length === 0
                ? `${decisionCountLabel(unlisted)} in Decisions`
                : `${unlisted} more to confirm in Decisions`}
            </Button>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

/** The thread record's proposals awaiting review, as one row that opens them in Decisions. */
export function WaitingProposalRow({
  threadRef,
  count,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly count: number;
}) {
  if (count === 0) return null;
  return (
    <section aria-label="Record proposals" className="min-w-0">
      <h4 className="px-2 pb-0.5 text-xs font-medium text-muted-foreground">Record proposals</h4>
      <div data-waiting-row className="min-w-0">
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() =>
            useThreadContextSidebarStore.getState().show("decisions", { thread: threadRef })
          }
        >
          <WaitingProposalIcon aria-hidden="true" />
          {proposalCountLabel(count)} in Decisions
        </Button>
      </div>
    </section>
  );
}
