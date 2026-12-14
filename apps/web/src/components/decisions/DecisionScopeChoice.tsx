import {
  decisionScopeLabel,
  decisionScopeWidens,
  type DecisionScope,
  type DecisionScopeOption,
} from "@weave/contracts";
import {
  decisionScopeKey,
  decisionScopeOptionLabel,
  decisionWidenWarning,
} from "@weave/client-runtime/decisions";
import { TriangleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

/**
 * A decision's scope, from `initial`. A wider scope waits as `pending` until the user accepts its
 * reach, whose thread count `wideningCount` sends. It stays accepted while that count holds; a
 * moved count or a refusal asks again, falling back to the widest scope that still holds.
 */
export function useDecisionScopeChoice(
  options: ReadonlyArray<DecisionScopeOption>,
  initial: DecisionScope,
) {
  const initialKey = decisionScopeKey(initial);
  const [key, setKey] = useState(initialKey);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<Readonly<Record<string, number>>>({});
  const optionFor = (value: string) =>
    options.find(({ scope }) => decisionScopeKey(scope) === value);
  const holds = (option: DecisionScopeOption) =>
    !decisionScopeWidens(initial, option.scope) ||
    accepted[decisionScopeKey(option.scope)] === option.threadCount;
  const start = optionFor(initialKey) ?? options[0]!;
  const wanted = optionFor(key) ?? start;
  // The widest scope, from `initial` up to the one wanted, that needs nothing more from the user.
  const fallback = options
    .filter(
      (option) =>
        holds(option) &&
        !decisionScopeWidens(option.scope, initial) &&
        !decisionScopeWidens(wanted.scope, option.scope),
    )
    .reduce(
      (widest, option) => (decisionScopeWidens(widest.scope, option.scope) ? option : widest),
      start,
    );
  const chosen = holds(wanted) ? wanted : fallback;
  const pendingAt = pendingKey ?? (holds(wanted) ? null : decisionScopeKey(wanted.scope));
  const pending = pendingAt === null ? undefined : optionFor(pendingAt);
  const chosenKey = decisionScopeKey(chosen.scope);
  return {
    options,
    chosen,
    pending,
    selectedKey: pendingAt ?? chosenKey,
    /** The thread count the user accepted for the chosen scope, while it still holds. */
    wideningCount: decisionScopeWidens(initial, chosen.scope) ? accepted[chosenKey] : undefined,
    select(value: string) {
      const next = optionFor(value);
      if (next === undefined) return;
      if (holds(next)) {
        setKey(value);
        setPendingKey(null);
      } else {
        setKey(chosenKey);
        setPendingKey(value);
      }
    },
    accept() {
      if (pending === undefined || pendingAt === null) return;
      setAccepted((current) => ({ ...current, [pendingAt]: pending.threadCount }));
      setKey(pendingAt);
      setPendingKey(null);
    },
    keep() {
      setKey(chosenKey);
      setPendingKey(null);
    },
    /** The server refused the chosen scope's reach as out of date: ask the user again. */
    reconfirm() {
      setAccepted((current) =>
        Object.fromEntries(Object.entries(current).filter(([key]) => key !== chosenKey)),
      );
    },
  };
}

export type DecisionScopeChoice = ReturnType<typeof useDecisionScopeChoice>;

/** The Applies to menu, each scope with the threads it reaches. */
export function DecisionScopeSelect({
  choice,
  disabled,
}: {
  readonly choice: DecisionScopeChoice;
  readonly disabled: boolean;
}) {
  return (
    <Select
      value={choice.selectedKey}
      disabled={disabled}
      onValueChange={(value) => {
        if (value !== null) choice.select(value);
      }}
      items={choice.options.map((option) => ({
        value: decisionScopeKey(option.scope),
        label: decisionScopeOptionLabel(option),
      }))}
    >
      <SelectTrigger size="xs" className="max-w-full" aria-label="Applies to">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {choice.options.map((option) => (
          <SelectItem key={decisionScopeKey(option.scope)} value={decisionScopeKey(option.scope)}>
            {decisionScopeOptionLabel(option)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** A warning in the decision's own words, such as what a scope change does to other threads. */
export function DecisionWarning({ children }: { readonly children: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-xs"
    >
      <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" />
      <div className="min-w-0 flex-1 space-y-1.5">{children}</div>
    </div>
  );
}

/** The reach a pending wider scope adds, with Widen and Keep; nothing while none is pending. */
export function DecisionWidenPrompt({ choice }: { readonly choice: DecisionScopeChoice }) {
  const { pending, chosen } = choice;
  const warning = pending ? decisionWidenWarning(chosen, pending) : null;
  if (pending === undefined || warning === null) return null;
  return (
    <DecisionWarning>
      <p>{warning}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="xs" variant="outline" onClick={choice.accept}>
          Widen to {decisionScopeLabel(pending.scope)}
        </Button>
        <Button size="xs" variant="ghost-muted" onClick={choice.keep}>
          Keep {decisionScopeLabel(chosen.scope)}
        </Button>
      </div>
    </DecisionWarning>
  );
}
