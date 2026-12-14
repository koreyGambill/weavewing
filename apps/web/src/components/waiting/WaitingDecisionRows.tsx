import { withoutInvisibleCharacters, type Decision, type ScopedThreadRef } from "@weave/contracts";

import { openDecisionInPanel } from "../decisions/decisionReveal";
import { Button } from "../ui/button";
import { WaitingDecisionIcon } from "./waitingKindIcon";

/** Decisions awaiting confirmation; each opens its card in the Decisions panel. */
export function WaitingDecisionRows({
  threadRef,
  decisions,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly decisions: ReadonlyArray<Decision>;
}) {
  if (decisions.length === 0) return null;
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
      </ul>
    </section>
  );
}
