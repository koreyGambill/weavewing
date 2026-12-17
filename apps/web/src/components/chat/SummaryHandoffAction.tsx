import { useDeadlinePassed } from "../../hooks/useDeadline";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { getTextGenerationModelOptionsByInstance } from "../../modelSelection";
import { useQuietThreadProjection } from "../../state/entities";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type OrchestrationV2RpcSchemas,
  type ScopedThreadRef,
  type ThreadId,
  type RunId,
  type ModelSelection,
} from "@weave/contracts";
import { FileOutputIcon } from "lucide-react";
import { type Ref, type RefObject, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { focusThreadDraft, resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { readThreadShell, useServerConfigs, useThreadShell } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadPicker } from "../ThreadPicker";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";

type Handoff = typeof OrchestrationV2RpcSchemas.prepareSummaryHandoff.output.Type;
/** Native fork, a model over saved messages, or saved records with no model at all. */
type Strategy = "native" | "portable" | "saved_context";

/** Opens the handoff dialog from another control, such as a menu item. */
export type SummaryHandoffHandle = { readonly open: () => void };

/** Whether the thread's environment can prepare a summary handoff and this client may ask it to. */
export function useSummaryHandoffAvailable(source: ScopedThreadRef | null): boolean {
  const environmentId = source?.environmentId ?? null;
  const configs = useServerConfigs();
  const supported =
    environmentId !== null && configs.get(environmentId)?.environment.capabilities.summaryHandoff;
  const canPrepare = useAtomValue(
    threadEnvironment.prepareSummaryHandoff.permissionAtom(environmentId),
  );
  return source !== null && supported === true && canPrepare;
}

export function SummaryHandoffAction({
  source,
  compact = false,
  handle,
  finalFocus,
  throughRunId,
}: {
  readonly source: ScopedThreadRef;
  readonly compact?: boolean;
  /**
   * Renders the dialog without its own trigger; the caller opens it through this handle and
   * names where focus returns when it closes.
   */
  readonly handle?: Ref<SummaryHandoffHandle>;
  readonly finalFocus?: RefObject<HTMLElement | null>;
  readonly throughRunId?: RunId;
}) {
  const { environmentId, threadId } = source;
  const [open, setOpen] = useState(false);
  const projection = useQuietThreadProjection(open ? source : null)?.projection;
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const [modelOverride, setModelOverride] = useState<ModelSelection | null>(null);
  const selection = modelOverride ?? projection?.thread.modelSelection;
  const boundary = projection?.runs.findLast(
    (run) => run.status === "completed" && (throughRunId === undefined || run.id === throughRunId),
  );
  const turn = projection?.providerTurns.findLast(
    (turn) => turn.runAttemptId === boundary?.activeAttemptId,
  );
  const usage = turn?.tokenUsage;
  const expiresAt =
    usage?.promptCacheExpiresAt !== undefined
      ? Date.parse(usage.promptCacheExpiresAt)
      : usage?.promptCacheTtlMs !== undefined && turn
        ? Date.parse(usage.updatedAt) + usage.promptCacheTtlMs
        : null;
  const cacheCold = useDeadlinePassed(
    expiresAt !== null && Number.isFinite(expiresAt) ? expiresAt : null,
  );
  const available = useSummaryHandoffAvailable(source);
  const capabilities = useServerConfigs().get(environmentId)?.environment.capabilities;
  const supportsOptions = capabilities?.summaryHandoffOptions;
  // An older server would reject the strategy, so the choice is offered only where it is served.
  const savedContextAvailable = capabilities?.summaryHandoffSavedContext === true;
  const prepare = useAtomCommand(threadEnvironment.prepareSummaryHandoff, { reportFailure: false });
  const navigate = useNavigate();
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- cancel the in-flight summary RPC when the action unmounts
  useEffect(() => () => request.current?.abort(), []);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [pending, setPending] = useState(false);
  const [preparedWith, setPreparedWith] = useState<ModelSelection | null>(null);
  const [strategy, setStrategy] = useState<Strategy>("native");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [destination, setDestination] = useState<ThreadId | null>(null);
  const targetRef = destination === null ? null : scopeThreadRef(environmentId, destination);
  const targetShell = useThreadShell(targetRef);

  const prepareHandoff = async (next: Strategy) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setHandoff(null);
    setText("");
    setStrategy(next);
    setPending(true);
    setPreparedWith(next === "saved_context" ? null : modelOverride);
    const result = await prepare(
      {
        environmentId,
        input: {
          threadId,
          ...(throughRunId ? { throughRunId } : {}),
          ...(next === "native" ? {} : { strategy: next }),
          ...(modelOverride && next !== "saved_context" ? { modelSelection: modelOverride } : {}),
        },
      },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    request.current = null;
    setPending(false);
    if (result._tag === "Success") {
      setHandoff(result.value);
      setText(result.value.kind === "native_unavailable" ? "" : result.value.text);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error ? failure.message : "Could not prepare a handoff. Try again.",
    );
  };

  // Opening only shows the choices; a summary is requested when the person asks for one.
  const changeOpen = (next: boolean) => {
    setOpen(next);
    request.current?.abort();
    request.current = null;
    setPending(false);
    if (next) {
      setHandoff(null);
      setText("");
      setError(null);
      setStrategy("native");
      setDestination(null);
      setModelOverride(null);
    }
  };
  useImperativeHandle(handle, () => ({ open: () => changeOpen(true) }));

  if (!available || (throughRunId !== undefined && !supportsOptions)) return null;

  const stage = async () => {
    const edited = text.trim();
    if (!targetRef || !edited) return;
    const target = readThreadShell(targetRef);
    if (target === null || target.archivedAt !== null) {
      setError("The destination is no longer available. Choose another thread.");
      setDestination(null);
      return;
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      setError("You need permission to operate the destination thread.");
      return;
    }
    const draft = useComposerDraftStore.getState();
    const existing = draft.getComposerDraft(targetRef)?.prompt ?? "";
    draft.setPrompt(targetRef, existing ? `${existing}\n\n${edited}` : edited);
    changeOpen(false);
    const route = resolveThreadOpenRoute(targetRef, target);
    await navigate({ to: "/$environmentId/$threadId", params: route });
    focusThreadDraft(targetRef);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {handle ? null : (
        <DialogTrigger
          render={
            <Button
              variant="ghost"
              type="button"
              size={compact ? "icon-xs" : "xs"}
              aria-label={throughRunId ? "Hand off from here" : "Hand off"}
              title={compact ? (throughRunId ? "Hand off from here" : "Hand off") : undefined}
            />
          }
        >
          <FileOutputIcon />
          {compact ? null : throughRunId ? "Hand off from here" : "Hand off"}
        </DialogTrigger>
      )}
      <DialogPopup {...(finalFocus ? { finalFocus } : {})}>
        <DialogHeader>
          <DialogTitle>Hand off summary</DialogTitle>
          <DialogDescription>
            Generate a summary, review it, and add it to another thread’s draft.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {selection && supportsOptions ? (
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={selection.instanceId}
                model={selection.model}
                lockedProvider={null}
                instanceEntries={providerInstanceEntriesFor(
                  providers,
                  settings,
                  projection?.thread.projectId ?? null,
                )}
                modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
                  settings,
                  providers,
                  selection.instanceId,
                  selection.model,
                )}
                triggerAriaLabel="Summary model"
                onInstanceModelChange={(instanceId, model) => {
                  const own = projection?.thread.modelSelection;
                  const override =
                    own?.instanceId === instanceId && own.model === model
                      ? null
                      : { instanceId, model };
                  setModelOverride(override);
                }}
              />
            ) : null}
            {modelOverride !== null ? (
              <p className="text-xs text-muted-foreground">
                A different model summarizes saved messages.
              </p>
            ) : cacheCold ? (
              <p role="status" className="text-xs text-muted-foreground">
                The prompt cache has expired. The first summary request will not be cached.
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {handoff === null ? (
              pending ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {strategy === "saved_context"
                    ? "Building from saved records…"
                    : strategy === "portable"
                      ? "Preparing from saved messages…"
                      : "Preparing from native history…"}
                </p>
              ) : error ? null : (
                <div className="grid gap-1.5 text-sm text-muted-foreground">
                  <p>
                    {modelOverride === null
                      ? `Generate summary asks the source model to summarize its own conversation${throughRunId ? " through this reply" : ""} and uses that model’s tokens.`
                      : `Generate summary sends the latest saved messages${throughRunId ? " through this reply" : ""} to the selected model and uses its tokens. The source model is not called.`}
                  </p>
                  {savedContextAvailable ? (
                    <p>
                      Build without a model uses the saved brief, questions, standing instructions
                      and latest messages{throughRunId ? " up to this reply" : ""}. It sends nothing
                      to a provider and uses no tokens.
                    </p>
                  ) : null}
                  <p>
                    Nothing reaches another thread until you review the text and add it to a draft.
                  </p>
                </div>
              )
            ) : handoff.kind !== "native_unavailable" &&
              handoff.kind !== "saved_context" &&
              (modelOverride?.instanceId !== preparedWith?.instanceId ||
                modelOverride?.model !== preparedWith?.model) ? (
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">You changed the summary model.</p>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    void prepareHandoff(modelOverride !== null ? "portable" : "native")
                  }
                >
                  Generate again
                </Button>
              </div>
            ) : null}
            {handoff === null ? null : handoff.kind === "native_unavailable" ? (
              <>
                <p role="status" className="text-sm text-muted-foreground">
                  {handoff.reason}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void prepareHandoff("portable")}
                  >
                    Use saved conversation
                  </Button>
                  {savedContextAvailable ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void prepareHandoff("saved_context")}
                    >
                      Build without a model
                    </Button>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  {handoff.kind === "saved_context"
                    ? "Built from saved records without a model. Its Limits section says what it leaves out."
                    : handoff.kind === "native_summary"
                      ? "Prepared in a native fork using the source model."
                      : handoff.kind === "summary"
                        ? "Model summary of saved conversation messages."
                        : handoff.kind === "excerpt"
                          ? "Summary generation is unavailable. This is an excerpt of saved messages you can edit."
                          : "There are no saved messages to summarize. You can write the handoff yourself."}
                  {handoff.kind !== "saved_context" && handoff.truncated
                    ? " Only the most recent text fit."
                    : ""}
                  {handoff.kind !== "native_summary" &&
                    handoff.kind !== "saved_context" &&
                    " Provider-only history and attachments are outside this handoff."}
                </p>
                <Textarea
                  aria-label="Handoff text"
                  rows={6}
                  value={text}
                  onChange={(event) => setText(event.currentTarget.value)}
                />
                {targetShell ? (
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <p className="truncate text-sm">Destination: {targetShell.title}</p>
                    <Button size="xs" variant="ghost" onClick={() => setDestination(null)}>
                      Change
                    </Button>
                  </div>
                ) : null}
                <div hidden={targetShell !== null}>
                  <ThreadPicker
                    environmentId={environmentId}
                    excludeThreadId={threadId}
                    unavailableReason={(thread) =>
                      thread.lineage.sideChat ? "Side chat" : undefined
                    }
                    onSelect={setDestination}
                  />
                </div>
              </>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          {handoff === null && error !== null && strategy === "saved_context" ? (
            <DialogAction disabled={pending} onClick={() => void prepareHandoff("saved_context")}>
              Retry without a model
            </DialogAction>
          ) : handoff === null ? (
            <>
              {savedContextAvailable ? (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => void prepareHandoff("saved_context")}
                >
                  Build without a model
                </Button>
              ) : null}
              <DialogAction
                disabled={pending}
                onClick={() =>
                  void prepareHandoff(
                    (error !== null && strategy === "portable" && preparedWith === null) ||
                      modelOverride !== null
                      ? "portable"
                      : "native",
                  )
                }
              >
                {error ? "Retry" : "Generate summary"}
              </DialogAction>
            </>
          ) : (
            <DialogAction
              disabled={!text.trim() || targetShell === null || targetShell.archivedAt !== null}
              onClick={() => void stage()}
            >
              Add to draft
            </DialogAction>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
