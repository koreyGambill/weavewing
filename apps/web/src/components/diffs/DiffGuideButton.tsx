import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import type {
  DiffReviewGuide,
  GenerateDiffReviewGuideInput,
  ScopedThreadRef,
} from "@weave/contracts";
import { letterStopNotes } from "@weave/client-runtime/review-guide-tour";
import { ScrollTextIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getRenderablePatch, resolveFileDiffPath } from "~/lib/diffRendering";
import { reviewEnvironment } from "~/state/review";
import { useAtomCommand } from "~/state/use-atom-command";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { GuideExcerpt } from "../pullRequest/guide/GuideExcerpt";
import { GuideNotes } from "../pullRequest/guide/GuideNotes";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function DiffGuideButton({
  thread,
  source,
}: {
  thread: ScopedThreadRef;
  source: GenerateDiffReviewGuideInput["source"];
}) {
  const enabled = useEnvironmentSettings(
    thread.environmentId,
    (settings) => settings.reviewGuidesEnabled,
  );
  const permitted = useAtomValue(
    reviewEnvironment.generateDiffGuide.permissionAtom(thread.environmentId),
  );
  const generate = useAtomCommand(reviewEnvironment.generateDiffGuide, { reportFailure: false });
  const [base, setBase] = useState("");
  const [head, setHead] = useState("");
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [guide, setGuide] = useState<DiffReviewGuide | null>(null);

  if (!enabled || !permitted) return null;
  const write = async () => {
    if (running) return;
    const baseRef = base.trim();
    const headRef = head.trim();
    const selected = headRef
      ? baseRef
        ? { _tag: "CommitRange" as const, baseRef, headRef }
        : { _tag: "Commit" as const, commitSha: headRef }
      : source;
    setRunning(true);
    setFailure(null);
    const result = await generate({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, source: selected },
    });
    setRunning(false);
    if (result._tag === "Success") setGuide(result.value);
    else if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setFailure(error instanceof Error ? error.message : "Could not write a review guide.");
    }
  };

  return (
    <Dialog>
      <Tooltip>
        <TooltipTrigger
          render={
            <DialogTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label="Review guide" />}
            />
          }
        >
          <ScrollTextIcon className="size-3.5" aria-hidden />
        </TooltipTrigger>
        <TooltipPopup side="top">Review guide</TooltipPopup>
      </Tooltip>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Review guide</DialogTitle>
          <DialogDescription>Leave both fields empty to use the selected diff.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void write();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-xs">
                Base ref
                <Input
                  value={base}
                  onValueChange={setBase}
                  placeholder="Optional"
                  disabled={running}
                />
              </label>
              <label className="grid gap-1 text-xs">
                Head ref
                <Input
                  value={head}
                  onValueChange={setHead}
                  placeholder="Commit, branch, or tag"
                  disabled={running}
                />
              </label>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="submit"
                disabled={running || (base.trim() !== "" && head.trim() === "")}
              >
                {running ? (
                  <>
                    <Spinner /> Writing guide…
                  </>
                ) : (
                  "Write guide"
                )}
              </Button>
              {failure === null ? null : (
                <p role="alert" className="text-sm text-destructive">
                  {failure}
                </p>
              )}
            </div>
          </form>
          {guide === null ? null : <DiffGuideResult guide={guide} />}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function DiffGuideResult({ guide }: { guide: DiffReviewGuide }) {
  const patch = getRenderablePatch(guide.patch, "diff-review-guide");
  const files = new Map(
    patch?.kind === "files" ? patch.files.map((file) => [resolveFileDiffPath(file), file]) : [],
  );
  return (
    <DiffWorkerPoolProvider>
      <div className="space-y-4">
        <p className="text-sm font-medium">{guide.title}</p>
        {guide.stops.map((stop) => {
          const { byExcerpt, lettered } = letterStopNotes(stop);
          return (
            <section key={stop.title} className="space-y-2 border-t border-border pt-3">
              <h3 className="text-sm font-semibold">{stop.title}</h3>
              <p className="text-sm">{stop.summary}</p>
              {stop.attention ? (
                <p className="text-sm text-muted-foreground">{stop.attention.note}</p>
              ) : null}
              {stop.excerpts.map((excerpt, excerptIndex) => (
                <GuideExcerpt
                  key={`${excerpt.path}:${excerpt.side}:${excerpt.start}:${excerpt.end}`}
                  excerpt={excerpt}
                  file={files.get(excerpt.path) ?? null}
                  loading={false}
                  notes={byExcerpt[excerptIndex] ?? []}
                  commenting={null}
                  diffComments={null}
                />
              ))}
              {stop.files.map(({ path, note }) => (
                <p className="break-words text-sm" key={path}>
                  <code>{path}</code>
                  {note ? `  ${note}` : ""}
                </p>
              ))}
              <GuideNotes notes={lettered} />
            </section>
          );
        })}
      </div>
    </DiffWorkerPoolProvider>
  );
}
