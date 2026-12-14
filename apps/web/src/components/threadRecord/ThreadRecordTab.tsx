import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type ScopedThreadRef,
  type ThreadRecordDraft,
  type ThreadRecordEntry,
} from "@weave/contracts";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Fragment, useDeferredValue, useState, type ReactNode } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  SideToolCopyButton,
  SideToolEmpty,
  type SideToolSearchProps,
  SideToolTable,
  SideToolTime,
  SideToolUtcToggle,
  useSideToolCopy,
  useSideToolPreferences,
} from "../SideToolFrame";
import { CheckedLabel, ToolFilterMenuTrigger } from "../ToolFilterMenuTrigger";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
} from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { entryDraft, ThreadRecordEditor } from "./ThreadRecordEditor";
import { RecordBudget, RecordPreview } from "./ThreadRecordPreview";
import {
  threadRecordPreview,
  threadRecordRead,
  threadRecordRetire,
  threadRecordRevise,
} from "./threadRecordState";

const filters = { current: "In force", expired: "Expired", retired: "Retired" } as const;
/** The record's two kinds, named as the Decisions panel names them. */
const RECORD_KIND_LABELS = {
  instruction: "Standing instructions",
  decision: "Decisions",
} as const;
const headings = {
  entry: "Entry",
  appliesTo: "Covers",
  until: "Until",
  tokens: <span className="block text-right">Tokens</span>,
  actions: <span className="sr-only">Actions</span>,
};

/** What the Decisions panel's strip and body show while its Thread record tab is open. */
export interface ThreadRecordTab {
  readonly count: number;
  /** Reads the record's entries again after a write elsewhere in the panel. */
  readonly refresh: () => void;
  readonly search: SideToolSearchProps;
  readonly filter: ReactNode;
  readonly actions: ReactNode;
  readonly overflowActions: ReactNode;
  readonly body: ReactNode;
}

/**
 * The thread record's entries, kept in their own store: agent drafts to confirm or reject, entries
 * in force to edit or retire, and the text the agent receives after compaction.
 */
export function useThreadRecordTab({
  threadRef,
  focusEntryId,
  onFocused,
  onChanged,
}: {
  readonly threadRef: ScopedThreadRef;
  /** The entry another surface asked to show: scrolled to and focused once. */
  readonly focusEntryId: string | null;
  readonly onFocused: () => void;
  /** A write here changed the record, so views beside it read it again. */
  readonly onChanged: () => void;
}): ThreadRecordTab {
  const { environmentId, threadId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canRevise = useAtomValue(threadRecordRevise.permissionAtom(environmentId));
  const canRetire = useAtomValue(threadRecordRetire.permissionAtom(environmentId));
  const revise = useAtomCommand(threadRecordRevise);
  const retire = useAtomCommand(threadRecordRetire);
  const [filter, setFilter] = useState<keyof typeof filters>("current");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const utc = useSideToolPreferences((state) => state.utc);
  const setUtc = useSideToolPreferences((state) => state.setUtc);
  const [cursors, setCursors] = useState<readonly number[]>([]);
  const [editor, setEditor] = useState<ThreadRecordEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [delivered, setDelivered] = useState(false);
  const copy = useSideToolCopy();
  // A link to one entry shows it among the entries in force, from the first page.
  const [focusSeen, setFocusSeen] = useState<string | null>(null);
  if (focusEntryId !== null && focusEntryId !== focusSeen) {
    setFocusSeen(focusEntryId);
    setFilter("current");
    setSearch("");
    setCursors([]);
  }
  const after = cursors.at(-1);
  const query = useEnvironmentQuery(
    canRead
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
    onChanged();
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

  async function save(draft: ThreadRecordDraft, entry: ThreadRecordEntry) {
    if (busy || !canRevise) return;
    setBusy(true);
    const result = await revise({
      environmentId,
      input: { threadId, id: entry.id, expectedRevision: entry.revision, entry: draft },
    });
    finishWrite(result, entry.state === "proposed" ? "Draft confirmed" : "Entry saved");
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

  const copyDisabled = preview.error !== null || !preview.data?.text;
  const previewCopied = copy.isCopied("preview");
  const copyPreview = () => {
    if (preview.data?.text) void copy.copy(preview.data.text, "preview");
  };

  const body = !canRead ? (
    <SideToolEmpty>This connection can’t read the thread record.</SideToolEmpty>
  ) : (
    <div className="text-xs">
      <p className="border-b px-2.5 py-1.5 text-muted-foreground">
        Every thread record entry, including expired and retired ones. Agents receive the ones in
        force whole, from their next turn.
      </p>
      {preview.data ? (
        <div className="border-b px-2.5 py-1">
          <RecordBudget budget={preview.data.budget} />
        </div>
      ) : null}
      {editor !== null ? (
        <ThreadRecordEditor
          key={editor.id}
          entry={editor}
          busy={busy}
          canSave={canRevise}
          onSave={(draft) => void save(draft, editor)}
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
              ? "No thread record entries are in force."
              : `No ${filters[filter].toLowerCase()} entries.`}
        </SideToolEmpty>
      ) : (
        <SideToolTable
          label="Record entries"
          headings={headings}
          className="@max-[520px]/side-tool:table-fixed @max-[520px]/side-tool:[&_[data-column=appliesTo]]:hidden @max-[520px]/side-tool:[&_[data-column=until]]:hidden [&_[data-column=tokens]]:w-14 [&_[data-column=actions]]:w-10"
        >
          {Object.entries(RECORD_KIND_LABELS).map(([kind, label]) => {
            const rows = entries.filter((entry) => entry.kind === kind);
            if (rows.length === 0) return null;
            return (
              <Fragment key={kind}>
                <tr>
                  <td
                    className="bg-muted/50 font-medium text-muted-foreground @min-[520px]/side-tool:hidden"
                    colSpan={3}
                  >
                    {label}
                  </td>
                  <td
                    className="hidden bg-muted/50 font-medium text-muted-foreground @min-[520px]/side-tool:table-cell"
                    colSpan={5}
                  >
                    {label}
                  </td>
                </tr>
                {rows.map((entry) => {
                  const proposed = entry.state === "proposed";
                  const disabled = busy || editor !== null;
                  const key = `entry:${entry.id}`;
                  const until = entry.until ? (
                    <SideToolTime value={entry.until} utc={utc} />
                  ) : (
                    "Standing"
                  );
                  return (
                    <tr
                      key={entry.id}
                      tabIndex={-1}
                      className="outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      ref={
                        entry.id === focusEntryId
                          ? (node) => {
                              if (node === null) return;
                              node.scrollIntoView({ block: "nearest" });
                              node.focus({ preventScroll: true });
                              onFocused();
                            }
                          : undefined
                      }
                    >
                      <td className="wrap-anywhere @min-[520px]/side-tool:min-w-48">
                        <div className="font-medium">{entry.label}</div>
                        <div className="whitespace-pre-wrap">{entry.text}</div>
                        <dl className="mt-0.5 text-muted-foreground @min-[520px]/side-tool:hidden">
                          <div className="flex flex-wrap gap-x-1.5">
                            <dt>Covers</dt>
                            <dd className="min-w-0">{entry.appliesTo}</dd>
                          </div>
                          <div className="flex flex-wrap gap-x-1.5">
                            <dt>Until</dt>
                            <dd>{until}</dd>
                          </div>
                        </dl>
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
                      <td
                        data-column="appliesTo"
                        className="min-w-20 wrap-anywhere text-muted-foreground"
                      >
                        {entry.appliesTo}
                      </td>
                      <td data-column="until" className="text-muted-foreground">
                        {until}
                      </td>
                      <td className="text-right tabular-nums">
                        {tokens.get(entry.id) ?? query.data?.entryEstimates?.[entry.id] ?? "–"}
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
      <section aria-label="What the agent receives" className="border-t">
        <Button
          variant="ghost-muted"
          size="xs"
          className="m-1"
          aria-expanded={delivered}
          onClick={() => setDelivered(!delivered)}
        >
          {delivered ? <ChevronDownIcon /> : <ChevronRightIcon />}
          What the agent receives
          {preview.data ? (
            <span className="tabular-nums opacity-75">
              {preview.data.estimatedTokens.toLocaleString()} tokens
            </span>
          ) : null}
        </Button>
        {!delivered ? null : preview.error ? (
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
      </section>
    </div>
  );

  return {
    count: entries.length,
    refresh: query.refresh,
    search: {
      label: "Search record entries",
      value: search,
      onChange: (value) => {
        setSearch(value);
        setCursors([]);
      },
    },
    filter: (
      <Menu>
        <ToolFilterMenuTrigger
          label="Filter record entries"
          tooltip={filters[filter]}
          active={filter !== "current"}
        />
        <MenuPopup align="end">
          <MenuRadioGroup
            value={filter}
            onValueChange={(value) => {
              if (value !== "current" && value !== "expired" && value !== "retired") return;
              setFilter(value);
              setCursors([]);
            }}
          >
            {Object.entries(filters).map(([value, label]) => (
              <MenuRadioItem value={value} key={value}>
                <CheckedLabel>{label}</CheckedLabel>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    ),
    actions: (
      <>
        <fieldset disabled={editor !== null}>
          <SideToolUtcToggle utc={utc} onChange={setUtc} />
        </fieldset>
        <SideToolCopyButton
          label="Copy delivered record"
          copied={previewCopied}
          disabled={copyDisabled}
          onCopy={copyPreview}
        />
      </>
    ),
    overflowActions: (
      <>
        <MenuCheckboxItem checked={utc} disabled={editor !== null} onCheckedChange={setUtc}>
          Show times in UTC
        </MenuCheckboxItem>
        <MenuItem disabled={copyDisabled} onClick={copyPreview}>
          {previewCopied ? "Copied" : "Copy delivered record"}
        </MenuItem>
      </>
    ),
    body,
  };
}
