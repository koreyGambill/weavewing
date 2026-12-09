import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type ScopedThreadRef,
  type ThreadRecordDraft,
  type ThreadRecordEntry,
} from "@weave/contracts";
import { PlusIcon } from "lucide-react";
import { Fragment, useDeferredValue, useState } from "react";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  SideToolCopyButton,
  SideToolEmpty,
  SideToolStrip,
  SideToolTable,
  SideToolTabs,
  SideToolTime,
  SideToolUtcToggle,
  useSideToolCopy,
  useSideToolPreferences,
} from "../SideToolFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MenuCheckboxItem, MenuItem } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { entryDraft, ThreadRecordEditor } from "./ThreadRecordEditor";
import { RecordBudget, RecordPreview } from "./ThreadRecordPreview";
import {
  pendingRecordAtom,
  threadRecordAdd,
  threadRecordPreview,
  threadRecordRead,
  threadRecordRetire,
  threadRecordRevise,
} from "./threadRecordState";

const filters = { current: "In force", expired: "Expired", retired: "Retired" } as const;
const groups = { instruction: "Standing instructions", decision: "Decisions" } as const;
const headings = {
  entry: "Entry",
  appliesTo: "Applies to",
  until: "Until",
  tokens: <span className="block text-right">Tokens</span>,
  actions: <span className="sr-only">Actions</span>,
};

export function ThreadRecordView({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  useEnvironmentQuery(canRead ? pendingRecordAtom(environmentId, threadId) : null);
  const canAdd = useAtomValue(threadRecordAdd.permissionAtom(environmentId));
  const canRevise = useAtomValue(threadRecordRevise.permissionAtom(environmentId));
  const canRetire = useAtomValue(threadRecordRetire.permissionAtom(environmentId));
  const add = useAtomCommand(threadRecordAdd);
  const revise = useAtomCommand(threadRecordRevise);
  const retire = useAtomCommand(threadRecordRetire);
  const [view, setView] = useState("entries");
  const [filter, setFilter] = useState<keyof typeof filters>("current");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const utc = useSideToolPreferences((state) => state.utc);
  const setUtc = useSideToolPreferences((state) => state.setUtc);
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const [editor, setEditor] = useState<ThreadRecordEntry | "add" | null>(null);
  const [busy, setBusy] = useState(false);
  const copy = useSideToolCopy();
  const after = cursors.at(-1);
  const query = useEnvironmentQuery(
    canRead && view === "entries"
      ? threadRecordRead({
          environmentId,
          input: {
            threadId,
            view: filter,
            ...(deferredSearch === "" ? {} : { search: deferredSearch }),
            ...(after === undefined ? {} : { after }),
          },
        })
      : null,
  );
  const preview = useEnvironmentQuery(
    canRead ? threadRecordPreview({ environmentId, input: { threadId } }) : null,
  );
  const entries = query.data?.entries ?? [];
  const tokens = new Map(
    preview.data?.entries.map(({ entry, estimatedTokens }) => [entry.id, estimatedTokens]),
  );

  function finishWrite(result: AtomCommandResult<ThreadRecordEntry, unknown>, title: string) {
    setBusy(false);
    query.refresh();
    if (result._tag === "Success") {
      setEditor(null);
      toastManager.add(stackedThreadToast({ type: "success", title }));
    } else {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not update thread record",
          description: formatEnvironmentQueryError(result.cause),
        }),
      );
    }
  }

  async function save(draft: ThreadRecordDraft, entry?: ThreadRecordEntry) {
    if (busy || (entry ? !canRevise : !canAdd)) return;
    setBusy(true);
    const result = entry
      ? await revise({
          environmentId,
          input: { threadId, id: entry.id, expectedRevision: entry.revision, entry: draft },
        })
      : await add({ environmentId, input: { threadId, entry: draft } });
    finishWrite(result, entry?.state === "proposed" ? "Draft confirmed" : "Entry saved");
  }

  async function retireEntry(entry: ThreadRecordEntry) {
    if (busy || !canRetire) return;
    setBusy(true);
    const result = await retire({
      environmentId,
      input: { threadId, id: entry.id, expectedRevision: entry.revision },
    });
    finishWrite(result, entry.state === "proposed" ? "Draft rejected" : "Entry retired");
  }

  const canOpenEditor = canRead && canAdd;
  const addDisabled = busy || editor !== null;
  const copyDisabled = preview.error !== null || !preview.data?.text;
  const previewCopied = copy.isCopied("preview");
  const copyPreview = () => {
    if (preview.data?.text) void copy.copy(preview.data.text, "preview");
  };

  return (
    <Tabs.Root value={view} onValueChange={setView} className="@container/side-tool min-w-0">
      <SideToolStrip
        name="Thread record"
        views={
          <SideToolTabs
            label="Thread record views"
            value={view}
            onChange={setView}
            tabs={[
              { value: "entries", label: "Entries", count: preview.data?.entries.length ?? 0 },
              { value: "preview", label: "Preview", count: preview.data?.estimatedTokens ?? 0 },
            ]}
          />
        }
        summary={preview.data ? <RecordBudget budget={preview.data.budget} /> : null}
        search={
          view === "entries"
            ? {
                label: "Search record entries",
                value: search,
                onChange: (value) => {
                  setSearch(value);
                  setCursors([]);
                },
              }
            : null
        }
        filter={
          view === "entries" ? (
            <Select
              value={filter}
              onValueChange={(value) => {
                if (value === null) return;
                setFilter(value);
                setCursors([]);
              }}
            >
              <SelectTrigger aria-label="Filter record entries" size="xs">
                <SelectValue>{filters[filter]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {Object.entries(filters).map(([value, label]) => (
                  <SelectItem value={value} key={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null
        }
        actions={
          view === "entries" ? (
            <>
              <fieldset disabled={editor !== null}>
                <SideToolUtcToggle utc={utc} onChange={setUtc} />
              </fieldset>
              {canOpenEditor ? (
                <Button size="xs" disabled={addDisabled} onClick={() => setEditor("add")}>
                  <PlusIcon /> Add
                </Button>
              ) : null}
            </>
          ) : (
            <SideToolCopyButton
              label="Copy delivered record"
              copied={previewCopied}
              disabled={copyDisabled}
              onCopy={copyPreview}
            />
          )
        }
        overflowActions={
          view === "entries" ? (
            <>
              <MenuCheckboxItem checked={utc} disabled={editor !== null} onCheckedChange={setUtc}>
                Show times in UTC
              </MenuCheckboxItem>
              {canOpenEditor ? (
                <MenuItem disabled={addDisabled} onClick={() => setEditor("add")}>
                  Add
                </MenuItem>
              ) : null}
            </>
          ) : (
            <MenuItem disabled={copyDisabled} onClick={copyPreview}>
              {previewCopied ? "Copied" : "Copy delivered record"}
            </MenuItem>
          )
        }
      />
      {!canRead ? (
        <SideToolEmpty>This connection can’t read the thread record.</SideToolEmpty>
      ) : (
        <>
          <Tabs.Panel value="entries">
            {editor !== null ? (
              <ThreadRecordEditor
                key={editor === "add" ? editor : editor.id}
                entry={editor === "add" ? null : editor}
                utc={utc}
                busy={busy}
                canSave={editor === "add" ? canAdd : canRevise}
                onSave={(draft) => void save(draft, editor === "add" ? undefined : editor)}
                onCancel={() => setEditor(null)}
              />
            ) : null}
            {query.error ? (
              <SideToolEmpty>
                {query.error}{" "}
                <Button size="xs" variant="ghost" onClick={query.refresh}>
                  Retry
                </Button>
              </SideToolEmpty>
            ) : query.data === null ? (
              <SideToolEmpty>Loading record entries…</SideToolEmpty>
            ) : entries.length === 0 ? (
              <SideToolEmpty>
                {search.trim() !== ""
                  ? "No entries match your search."
                  : filter === "current"
                    ? "No entries are in force. The agent receives no thread record."
                    : `No ${filters[filter].toLowerCase()} entries.`}
              </SideToolEmpty>
            ) : (
              <SideToolTable label="Record entries" headings={headings}>
                {Object.entries(groups).map(([kind, label]) => {
                  const rows = entries.filter((entry) => entry.kind === kind);
                  if (rows.length === 0) return null;
                  return (
                    <Fragment key={kind}>
                      <tr>
                        <td className="bg-muted/50 font-medium text-muted-foreground" colSpan={5}>
                          {label}
                        </td>
                      </tr>
                      {rows.map((entry) => {
                        const proposed = entry.state === "proposed";
                        const disabled = busy || editor !== null;
                        const key = `entry:${entry.id}`;
                        return (
                          <tr key={entry.id}>
                            <td className="w-full min-w-48 wrap-anywhere">
                              <div className="font-medium">{entry.label}</div>
                              <div className="whitespace-pre-wrap">{entry.text}</div>
                              {proposed ? <Badge variant="warning">Awaiting you</Badge> : null}
                              {entry.state !== "retired" && (canRevise || canRetire) ? (
                                <div className="flex flex-wrap items-center gap-1">
                                  {proposed && canRevise ? (
                                    <Button
                                      size="xs"
                                      disabled={disabled}
                                      onClick={() => void save(entryDraft(entry), entry)}
                                    >
                                      Confirm
                                    </Button>
                                  ) : null}
                                  {canRevise ? (
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      disabled={disabled}
                                      onClick={() => setEditor(entry)}
                                    >
                                      Edit
                                    </Button>
                                  ) : null}
                                  {canRetire ? (
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      disabled={disabled}
                                      onClick={() => void retireEntry(entry)}
                                    >
                                      {proposed ? "Reject" : "Retire"}
                                    </Button>
                                  ) : null}
                                </div>
                              ) : null}
                            </td>
                            <td className="min-w-20 wrap-anywhere text-muted-foreground">
                              {entry.appliesTo}
                            </td>
                            <td className="text-muted-foreground">
                              {entry.until ? (
                                <SideToolTime value={entry.until} utc={utc} />
                              ) : (
                                "Standing"
                              )}
                            </td>
                            <td className="text-right tabular-nums">
                              {tokens.get(entry.id) ??
                                query.data?.entryEstimates?.[entry.id] ??
                                "–"}
                            </td>
                            <td>
                              <SideToolCopyButton
                                label={`Copy ${entry.label}`}
                                copied={copy.isCopied(key)}
                                onCopy={() => void copy.copy(entry.text, key)}
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </SideToolTable>
            )}
            {cursors.length > 0 || query.data?.next != null ? (
              <div className="flex gap-1 p-2">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={cursors.length === 0 || busy}
                  onClick={() => setCursors(cursors.slice(0, -1))}
                >
                  Previous
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={query.data?.next == null || busy}
                  onClick={() => {
                    if (query.data?.next != null) setCursors([...cursors, query.data.next]);
                  }}
                >
                  Next
                </Button>
              </div>
            ) : null}
          </Tabs.Panel>
          <Tabs.Panel value="preview">
            {preview.error ? (
              <SideToolEmpty>
                {preview.error}{" "}
                <Button size="xs" variant="ghost" onClick={preview.refresh}>
                  Retry
                </Button>
              </SideToolEmpty>
            ) : preview.data ? (
              <RecordPreview preview={preview.data} />
            ) : (
              <SideToolEmpty>Loading delivery preview…</SideToolEmpty>
            )}
          </Tabs.Panel>
        </>
      )}
    </Tabs.Root>
  );
}
