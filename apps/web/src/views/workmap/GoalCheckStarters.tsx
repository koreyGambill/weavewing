import { GoalCheckInput, MAX_GOAL_CHECKS, type EnvironmentId } from "@weave/contracts";
import { Schema } from "effect";
import { ArrowDownIcon, ArrowUpIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { getLocalStorageItem, useLocalStorage } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";

const Step = Schema.Struct({
  title: GoalCheckInput.fields.title,
  kind: GoalCheckInput.fields.kind,
});
type Step = typeof Step.Type;
const Starter = Schema.Struct({
  enabled: Schema.Boolean,
  steps: Schema.Array(Step).check(Schema.isMaxLength(MAX_GOAL_CHECKS)),
});
const Preferences = Schema.Struct({ code: Starter, security: Starter });
type Preferences = typeof Preferences.Type;
const isPreferences = Schema.is(Preferences);
const isKind = Schema.is(Step.fields.kind);
type StarterId = keyof Preferences;
const starterIds = ["code", "security"] as const;
const names = { code: "Code checks", security: "Security checks" };
const kindLabels = {
  implementation: "Implementation",
  test: "Testing",
  review: "Code review",
  security: "Security review",
  docs: "Documentation",
  landing: "Landing",
  verification: "Verification",
  other: "Custom",
} satisfies Record<Step["kind"], string>;
const kindItems = Object.entries(kindLabels).map(([value, label]) => ({ value, label }));
const codeKinds = ["implementation", "test", "review", "docs", "landing", "verification"] as const;
const securityKinds = [
  "implementation",
  "test",
  "review",
  "security",
  "docs",
  "landing",
  "verification",
] as const;

function defaultStarter(kinds: readonly Step["kind"][]) {
  return { enabled: true, steps: kinds.map((kind) => ({ kind, title: kindLabels[kind] })) };
}

const defaults: Preferences = {
  code: defaultStarter(codeKinds),
  security: defaultStarter(securityKinds),
};

type DraftRow = { id: string; title: string; kind: Step["kind"] };
type Draft = Record<StarterId, { enabled: boolean; steps: DraftRow[] }>;

function makeDraft(preferences: Preferences): Draft {
  const rows = (id: StarterId) => ({
    enabled: preferences[id].enabled,
    steps: preferences[id].steps.map((step) => ({ ...step, id: randomUUID() })),
  });
  return { code: rows("code"), security: rows("security") };
}

function toPreferences(draft: Draft): Preferences {
  const starter = (id: StarterId) => ({
    enabled: draft[id].enabled,
    steps: draft[id].steps.map(({ title, kind }) => ({ title: title.trim(), kind })),
  });
  return { code: starter("code"), security: starter("security") };
}

type Props = {
  environmentId: EnvironmentId;
  projectId?: string | null | undefined;
  remaining: number;
  busy: boolean;
  onApply: (steps: readonly Step[]) => void | Promise<void>;
};

export function GoalCheckStarters({ environmentId, projectId, ...props }: Props) {
  if (!projectId) return <StarterButtons {...props} preferences={defaults} />;
  const storageKey = starterStorageKey(environmentId, projectId);
  return <ProjectStarters key={storageKey} storageKey={storageKey} {...props} />;
}

function starterStorageKey(environmentId: EnvironmentId, projectId: Props["projectId"]) {
  return "weave:workmap-checklist-starters:v1:" + JSON.stringify([environmentId, projectId]);
}

export function GoalCheckStarterCue({
  environmentId,
  projectId,
  remaining,
}: Pick<Props, "environmentId" | "projectId" | "remaining">) {
  const [preferences] = useLocalStorage(
    starterStorageKey(environmentId, projectId),
    defaults,
    Preferences,
  );
  const available = starterIds.some((id) => {
    const { enabled, steps } = projectId ? preferences[id] : defaults[id];
    return enabled && steps.length > 0 && steps.length <= remaining;
  });
  return available ? <span className="text-muted-foreground">Start checklist</span> : null;
}

type Actions = Pick<Props, "remaining" | "busy" | "onApply">;

function StarterButtons({
  preferences,
  remaining,
  busy,
  onApply,
}: Actions & { preferences: Preferences }) {
  return starterIds.map((id) => {
    const { enabled, steps } = preferences[id];
    if (!enabled || steps.length === 0) return null;
    return (
      <Button
        key={id}
        size="sm"
        variant="ghost"
        disabled={busy || steps.length > remaining}
        onClick={() => void onApply(steps)}
      >
        {id === "code" ? "Start with code checks" : "Start with security checks"}
      </Button>
    );
  });
}

function ProjectStarters({ storageKey, ...actions }: Actions & { storageKey: string }) {
  const [preferences, setPreferences] = useLocalStorage(storageKey, defaults, Preferences);
  const [draft, setDraft] = useState<Draft | null>(null);

  return (
    <>
      <StarterButtons {...actions} preferences={preferences} />
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => setDraft(open ? makeDraft(preferences) : null)}
      >
        <DialogTrigger render={<Button size="sm" variant="ghost" disabled={actions.busy} />}>
          Customize starters
        </DialogTrigger>
        <DialogPopup>
          {draft && (
            <StarterEditor
              draft={draft}
              setDraft={setDraft}
              onSave={(next) => {
                setPreferences(next);
                try {
                  if (
                    JSON.stringify(getLocalStorageItem(storageKey, Preferences)) ===
                    JSON.stringify(next)
                  ) {
                    setDraft(null);
                    return true;
                  }
                } catch {
                  return false;
                }
                return false;
              }}
              onCancel={() => setDraft(null)}
            />
          )}
        </DialogPopup>
      </Dialog>
    </>
  );
}

function StarterEditor({
  draft,
  setDraft,
  onSave,
  onCancel,
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  onSave: (preferences: Preferences) => boolean;
  onCancel: () => void;
}) {
  const [id, setId] = useState<StarterId>("code");
  const [error, setError] = useState(false);
  const current = draft[id];
  const next = toPreferences(draft);
  const valid =
    isPreferences(next) &&
    starterIds.every((key) => !next[key].enabled || next[key].steps.length > 0);

  function setSteps(steps: DraftRow[]) {
    setDraft({ ...draft, [id]: { ...current, steps } });
  }

  function edit(index: number, update: Partial<Step>) {
    setSteps(
      current.steps.map((row, position) => (position === index ? { ...row, ...update } : row)),
    );
  }

  function move(index: number, offset: number) {
    const steps = [...current.steps];
    const [row] = steps.splice(index, 1);
    if (!row) return;
    steps.splice(index + offset, 0, row);
    setSteps(steps);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Checklist starters</DialogTitle>
        <DialogDescription>
          Saved for this project and environment in this app or browser only. Existing goal checks
          stay as recorded.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-wrap gap-2" aria-label="Starters" role="group">
          {starterIds.map((key) => (
            <Button
              key={key}
              size="sm"
              variant={id === key ? "secondary" : "ghost"}
              aria-pressed={id === key}
              onClick={() => setId(key)}
            >
              {names[key]}
            </Button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={current.enabled}
            onCheckedChange={(enabled) => setDraft({ ...draft, [id]: { ...current, enabled } })}
          />
          Enable {id} starter
        </label>
        <ol className="space-y-2">
          {current.steps.map((row, index) => (
            <li key={row.id} className="flex flex-wrap items-center gap-1">
              <div className="min-w-32 flex-1">
                <Input
                  aria-label={`Step ${index + 1} name`}
                  value={row.title}
                  maxLength={160}
                  onChange={(event) => edit(index, { title: event.target.value })}
                />
              </div>
              <div className="w-36">
                <Select
                  items={kindItems}
                  value={row.kind}
                  onValueChange={(kind) => {
                    if (isKind(kind)) edit(index, { kind });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={`Step ${index + 1} kind`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {kindItems.map(({ value, label }) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Move step ${index + 1} up`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUpIcon aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Move step ${index + 1} down`}
                disabled={index === current.steps.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDownIcon aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove step ${index + 1}`}
                onClick={() => setSteps(current.steps.filter((step) => step.id !== row.id))}
              >
                <XIcon aria-hidden />
              </Button>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={current.steps.length >= MAX_GOAL_CHECKS}
            onClick={() =>
              setSteps([...current.steps, { id: randomUUID(), title: "", kind: "other" }])
            }
          >
            Add step
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft(makeDraft(defaults))}>
            Restore defaults
          </Button>
        </div>
        {!valid && (
          <p className="text-sm text-muted-foreground">
            Name every step and keep at least one step in each enabled starter.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            Could not save checklist starters.
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={!valid} onClick={() => setError(!onSave(next))}>
          Save starters
        </Button>
      </DialogFooter>
    </>
  );
}
