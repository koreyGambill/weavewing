import type { McpServerTestResult } from "@weave/contracts";
import { CircleCheckIcon, CircleXIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Spinner } from "../ui/spinner";

/** One run of Test connection, kept so the row and the dialog show the same outcome. */
export type McpServerTestRun =
  | { readonly status: "running" }
  | { readonly status: "connected"; readonly result: McpServerTestResult }
  | { readonly status: "failed"; readonly message: string };

/** Above this many tools a filter is worth its row. */
const FILTER_FROM = 9;

const formatDuration = (ms: number) =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;

const countTools = (count: number) => `${count} ${count === 1 ? "tool" : "tools"}`;

function Detail({ label, children }: { readonly label: string; readonly children: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right wrap-anywhere">{children}</dd>
    </div>
  );
}

function Connected({ result }: { readonly result: McpServerTestResult }) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const tools =
    needle === ""
      ? result.tools
      : result.tools.filter(
          (tool) =>
            tool.name.toLowerCase().includes(needle) ||
            tool.description?.toLowerCase().includes(needle),
        );
  const server = [result.serverName, result.serverVersion].filter(Boolean).join(" ");
  return (
    <>
      <dl className="divide-y rounded-lg border px-3 text-sm">
        {server ? <Detail label="Server">{server}</Detail> : null}
        <Detail label="Answered in">{formatDuration(result.durationMs)}</Detail>
        <Detail label="Credentials">
          {result.signedIn ? "Your sign-in, added by Weavewing" : "As saved on the server"}
        </Detail>
        {result.protocolVersion ? (
          <Detail label="MCP version">{result.protocolVersion}</Detail>
        ) : null}
      </dl>
      <section aria-label="Tools" className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium">{countTools(result.toolCount)}</h3>
          {result.toolCount > result.tools.length ? (
            <span className="text-xs text-muted-foreground">
              Showing the first {result.tools.length}
            </span>
          ) : null}
        </div>
        {result.tools.length >= FILTER_FROM ? (
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Filter tools"
              placeholder="Filter tools"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </InputGroup>
        ) : null}
        {result.tools.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            The server connected but offers no tools. It may only provide prompts or resources.
          </p>
        ) : tools.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tool matches “{query.trim()}”.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {tools.map((tool) => (
              <li key={tool.name} className="px-3 py-2">
                <div className="font-mono text-xs wrap-anywhere">{tool.name}</div>
                {tool.description ? (
                  <p className="mt-0.5 text-xs text-muted-foreground wrap-anywhere">
                    {tool.description}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** The outcome of testing one MCP server: its status, what answered, and the tools it lists. */
export function McpServerTestDialog({
  name,
  summary,
  run,
  onRetry,
  onClose,
}: {
  readonly name: string;
  /** The command or URL, as the row shows it. */
  readonly summary: string;
  readonly run: McpServerTestRun;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Test {name}</DialogTitle>
          <DialogDescription>
            <span className="font-mono text-xs wrap-anywhere">{summary}</span>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div role="status" className="flex items-start gap-3 rounded-lg border p-3">
            {run.status === "running" ? (
              <Spinner className="mt-0.5 size-5 shrink-0" />
            ) : run.status === "connected" ? (
              <CircleCheckIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-success" />
            ) : (
              <CircleXIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-destructive" />
            )}
            <div className="min-w-0 text-sm">
              <div className="font-medium">
                {run.status === "running"
                  ? "Connecting…"
                  : run.status === "connected"
                    ? "Connected"
                    : "Could not connect"}
              </div>
              <p className="text-muted-foreground wrap-anywhere">
                {run.status === "running"
                  ? "Connecting the way an agent would and asking for the tool list. A command that has to download first can take a little while."
                  : run.status === "connected"
                    ? `Agents on this environment can use ${countTools(run.result.toolCount)}.`
                    : run.message}
              </p>
            </div>
          </div>
          {run.status === "connected" ? <Connected result={run.result} /> : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={run.status === "running"} onClick={onRetry}>
            Test again
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
