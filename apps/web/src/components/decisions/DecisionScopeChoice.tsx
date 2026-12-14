import { decisionScopeLabel, type DecisionScope, type DecisionScopeOption } from "@weave/contracts";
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
 * A scope the user picks for a decision. A wider scope waits as `pending` until the user accepts
 * its reach, so a decision never widens on one click. The reach the user accepted is the one sent
 * as `wideningCount`; when the live count moves away from it, or the server refuses it, the scope
 * waits for the user's acceptance again.
 */
export function useDecisionScopeChoice(
  options: ReadonlyArray<DecisionScopeOption>,
  initial: DecisionScope,
) {
  const [key, setKey] = useState(decisionScopeKey(initial));
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<{
    readonly key: string;
    readonly from: string;
    readonly threadCount: number;
  } | null>(null);
  const optionFor = (value: string) =>
    options.find(({ scope }) => decisionScopeKey(scope) === value);
  const acceptedHere = accepted !== null && accepted.key === key ? accepted : null;
  // The reach changed since the user accepted it, so it waits on the user again.
  const moved = acceptedHere !== null && optionFor(key)?.threadCount !== acceptedHere.threadCount;
  const chosenKey = moved ? acceptedHere.from : key;
  const chosen = optionFor(chosenKey) ?? options[0]!;
  const pendingAt = pendingKey ?? (moved ? key : null);
  const pending = pendingAt === null ? undefined : optionFor(pendingAt);
  return {
    options,
    chosen,
    pending,
    selectedKey: pendingAt ?? chosenKey,
    /** The thread count the user accepted for the chosen scope, while it still holds. */
    wideningCount: acceptedHere !== null && !moved ? acceptedHere.threadCount : undefined,
    select(value: string) {
      const next = optionFor(value);
      if (next === undefined) return;
      if (decisionWidenWarning(chosen, next) === null) {
        setKey(value);
        setPendingKey(null);
        setAccepted(null);
      } else setPendingKey(value);
    },
    accept() {
      if (pending === undefined || pendingAt === null) return;
      setAccepted({ key: pendingAt, from: chosenKey, threadCount: pending.threadCount });
      setKey(pendingAt);
      setPendingKey(null);
    },
    keep() {
      setPendingKey(null);
      if (moved) {
        setKey(chosenKey);
        setAccepted(null);
      }
    },
    /** The server refused the accepted reach as out of date: ask the user again. */
    reconfirm() {
      if (acceptedHere === null) return;
      setKey(acceptedHere.from);
      setAccepted(null);
      setPendingKey(acceptedHere.key);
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
